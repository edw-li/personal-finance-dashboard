from datetime import date
from decimal import Decimal

from sqlalchemy import func, select

from app.importer.__main__ import build_parser
from app.importer.report import SHEET_KEYS
from app.importer.service import run_import
from app.models import (
    Account,
    CompEvent,
    PortfolioValueHistory,
    PositionTransaction,
    Security,
    TaxInput,
    TaxStatusFigure,
)
from tests.workbook_builder import build_workbook, default_focal_rows, default_taxes_rows


async def _count(db, model) -> int:
    return (await db.execute(select(func.count()).select_from(model))).scalar_one()


async def test_dry_run_reports_without_writing(db):
    report = await run_import(build_workbook(), db, dry_run=True)
    assert report.dry_run is True and report.applied is False
    assert not report.has_errors
    assert report.sheets["net_worth"].entities["accounts"].creates == 3
    # 31 ENTERED keys x 2 years: the nine computed totals are parsed and skipped
    # (2026-09-11 taxes spec §1.5), and the three per-status figures are the years' Single
    # figures (2026-12-07 filing-status spec §13).
    assert report.sheets["taxes"].entities["tax_inputs"].creates == 62
    assert report.sheets["taxes"].entities["tax_status_figures"].creates == 6
    assert report.sheets["portfolio"].entities["portfolio_value_history"].creates == 3
    assert await _count(db, Account) == 0
    assert await _count(db, Security) == 0
    assert await _count(db, TaxInput) == 0
    assert await _count(db, TaxStatusFigure) == 0


async def test_dry_run_reports_deletes_without_deleting(db):
    # Deletes are the one verb dry-run most needs to be provably safe on (the history
    # override contract is the importer's only sweep besides the positions sync): a live
    # row inside the sheet's range is REPORTED as a delete and survives the run.
    db.add(
        PortfolioValueHistory(
            snapshot_date=date(2023, 11, 1),  # mid-week stray inside the sheet's range
            market_value=Decimal("60000.00"),
            cost_basis=Decimal("55000.00"),
            sp500_value=Decimal("53100.00"),
        )
    )
    await db.commit()

    report = await run_import(build_workbook(), db, dry_run=True)
    assert report.dry_run is True and report.applied is False
    assert report.sheets["portfolio"].entities["portfolio_value_history"].deletes == 1
    assert await _count(db, PortfolioValueHistory) == 1  # the seeded row alone, untouched


async def test_apply_then_reapply_is_all_skips(db):
    first = await run_import(build_workbook(), db, dry_run=False)
    assert first.applied is True and not first.has_errors
    assert await _count(db, Account) == 3
    assert await _count(db, Security) == 4  # 3 ReferenceData + Mystery Fund auto-create
    assert await _count(db, PositionTransaction) == 3

    second = await run_import(build_workbook(), db, dry_run=False)
    assert second.applied is True
    for key in SHEET_KEYS:
        for entity, counts in second.sheets[key].entities.items():
            assert counts.creates == 0, (key, entity)
            assert counts.updates == 0, (key, entity)
            assert counts.deletes == 0, (key, entity)
    # And a dry-run after apply shows a clean no-op diff (spec: import twice -> no diff)
    third = await run_import(build_workbook(), db, dry_run=True)
    assert third.sheets["net_worth"].entities["account_balances"].skips == 6


async def test_dry_run_after_apply_reports_no_tax_drift(db):
    # Guard rail for the P0 sweep scoping: a clean DB that was built by this very workbook
    # must diff as pure skips. Both tax sync-delete sweeps are allowed to become narrower,
    # never wider, and must never start sparing rows the sheet DOES carry.
    from app.importer.report import EntityCounts

    applied = await run_import(build_workbook(), db, dry_run=False)
    assert applied.applied is True and not applied.has_errors

    diff = await run_import(build_workbook(), db, dry_run=True)
    taxes = diff.sheets["taxes"].entities
    assert taxes["tax_inputs"] == EntityCounts(creates=0, updates=0, skips=62, deletes=0)
    assert taxes["tax_status_figures"] == EntityCounts(creates=0, updates=0, skips=6, deletes=0)
    assert taxes["tax_brackets"] == EntityCounts(creates=0, updates=0, skips=14, deletes=0)
    assert taxes["tax_years"] == EntityCounts(creates=0, updates=0, skips=2, deletes=0)
    # The one sample is not drift, it is a standing statement about the sheet's grey cells:
    # the parser reads all nine of them in both year columns and the importer writes none
    # (2026-09-11 taxes spec §1.5). Anything else appearing here still means drift.
    assert diff.sheets["taxes"].samples == [
        "tax_inputs: 18 computed cells skipped (derived totals are computed, never stored)"
    ]


async def test_parse_errors_block_apply_entirely(db):
    rows = default_taxes_rows()
    rows[3][1] = "Pay Cadence"  # label drift -> Taxes parser aborts with error
    report = await run_import(build_workbook(taxes=rows), db, dry_run=False)
    assert report.has_errors and report.applied is False
    # Strict contract: NOTHING is written, not even clean sheets
    assert await _count(db, Account) == 0
    assert await _count(db, Security) == 0


async def test_an_unvested_value_too_large_to_store_blocks_the_apply(db):
    # 20,000,000 RSUs x 50,000 = 10^12 overflows the review's Numeric(14, 2) unvested value: a
    # parse error that blocks the run, never a database error at flush (a 500).
    rows = default_focal_rows()
    rows[2][6], rows[2][7] = 20_000_000.0, 50_000.0
    report = await run_import(build_workbook(focal=rows), db, dry_run=False)
    assert report.has_errors and report.applied is False
    assert any("NUMERIC(12 integer digits)" in e for e in report.sheets["focal_history"].errors)
    assert await _count(db, CompEvent) == 0
    assert await _count(db, Account) == 0


async def test_missing_sheet_is_error(db):
    report = await run_import(build_workbook(portfolio=None), db, dry_run=True)
    assert any("Portfolio" in e for e in report.sheets["portfolio"].errors)
    assert report.has_errors


async def test_parser_crash_is_captured_as_sheet_error(db):
    # A present-but-empty sheet makes parse_taxes hit rows[0] on an empty list
    report = await run_import(build_workbook(taxes=[]), db, dry_run=True)
    assert any("parser crashed" in e for e in report.sheets["taxes"].errors)
    assert report.has_errors and report.applied is False


def test_cli_parser_flags():
    args = build_parser().parse_args(["book.xlsx", "--dry-run"])
    assert args.workbook.name == "book.xlsx" and args.dry_run is True
    args = build_parser().parse_args(["book.xlsx"])
    assert args.dry_run is False


async def test_apply_phase_error_rolls_back_everything(db):
    # Parse-clean workbook whose APPLY phase errors (duplicate account slug detected in
    # apply_net_worth): the orchestrator must roll back the entire run, not half-land it.
    from tests.workbook_builder import default_net_worth_rows

    rows = default_net_worth_rows()
    rows[1][4] = "Checking!"  # slugs to 'checking', colliding with column 3's account
    report = await run_import(build_workbook(net_worth=rows), db, dry_run=False)
    assert report.has_errors and report.applied is False
    assert await _count(db, Account) == 0
    assert await _count(db, Security) == 0
    assert await _count(db, TaxInput) == 0
