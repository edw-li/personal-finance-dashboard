from datetime import date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.importer.apply import (
    apply_net_worth,
    apply_portfolio_history,
    apply_positions,
    apply_reference_data,
    apply_spending,
)
from app.importer.parsers import (
    parse_net_worth,
    parse_portfolio,
    parse_positions,
    parse_reference_data,
    parse_spending,
)
from app.importer.report import SheetReport
from app.models import (
    Account,
    AccountBalance,
    CalendarEventOverride,
    CalendarFeedToken,
    CardCredit,
    CategoryBudget,
    ContributionLimit,
    CreditCard,
    CreditLimitEvent,
    CustomEvent,
    DividendPayment,
    EsppOffering,
    LatestPrice,
    MonthlyCashflow,
    MonthlySpending,
    NetWorthSnapshot,
    Person,
    PortfolioAccount,
    PortfolioLink,
    PortfolioValueHistory,
    PositionTransaction,
    RewardCategory,
    RewardRate,
    RsuGrant,
    Security,
    SecurityDividendEvent,
    SpendingCategory,
    User,
)
from app.schemas.connections import PortfolioLinkIn
from app.security import hash_password
from app.services import clock
from app.services.connections.position_link import save_link
from app.services.portfolio_calc import fold_transactions
from app.tax_keys import DERIVED_KEYS, STATUS_FIGURE_KEYS
from tests import connections_factories as cf
from tests.portfolio_factories import acct
from tests.test_position_store import held, read
from tests.workbook_builder import (
    build_workbook,
    default_net_worth_rows,
    default_portfolio_rows,
    default_positions_rows,
    load_readonly,
)


def sheets(**overrides):
    return load_readonly(build_workbook(**overrides))


async def test_apply_reference_data_creates_then_skips(db):
    wb = sheets()
    parsed = parse_reference_data(wb["ReferenceData"])
    report = SheetReport()
    by_name = await apply_reference_data(db, parsed, report)
    await db.commit()
    assert report.entities["securities"].creates == 3
    assert report.entities["latest_prices"].creates == 2  # DIVC '#N/A' price skipped
    assert set(by_name) == {"Acme ETF", "Div Corp", "Mut Fund"}
    acme = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one()
    assert acme.holding_type == "etf" and acme.is_manual_priced is False
    price = await db.get(LatestPrice, acme.id)
    assert price.price == Decimal("100.5000") and price.source == "manual"
    assert price.quoted_at is not None

    report2 = SheetReport()
    await apply_reference_data(db, parse_reference_data(sheets()["ReferenceData"]), report2)
    await db.commit()
    assert report2.entities["securities"].creates == 0
    assert report2.entities["securities"].skips == 3
    assert report2.entities["latest_prices"].skips == 2  # insert-only: never updated


async def test_apply_reference_data_never_reverts_refresh_owned_dividend_metadata(db):
    # Post-Plan-4 the price refresh owns annual_dividend/ex_div_date (Yahoo TTM) —
    # a re-import must seed them on CREATE only, never revert live values to the
    # sheet's GOOGLEFINANCE leftovers (same insert-only posture as latest_prices).
    report = SheetReport()
    await apply_reference_data(db, parse_reference_data(sheets()["ReferenceData"]), report)
    await db.commit()
    divc = (await db.execute(select(Security).where(Security.ticker == "DIVC"))).scalar_one()
    assert divc.annual_dividend is not None  # seeded at create
    divc.annual_dividend = Decimal("9.9999")  # simulate a refresh-written TTM value
    divc.ex_div_date = date(2026, 6, 1)
    await db.commit()

    report2 = SheetReport()
    await apply_reference_data(db, parse_reference_data(sheets()["ReferenceData"]), report2)
    await db.commit()
    await db.refresh(divc)
    assert divc.annual_dividend == Decimal("9.9999")
    assert divc.ex_div_date == date(2026, 6, 1)


async def test_apply_reference_data_updates_changed_metadata_only(db):
    report = SheetReport()
    await apply_reference_data(db, parse_reference_data(sheets()["ReferenceData"]), report)
    await db.commit()
    # User flags survive re-import; metadata updates flow through
    acme = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one()
    acme.is_active = False
    await db.commit()
    from tests.workbook_builder import default_reference_data_rows

    rows = default_reference_data_rows()
    rows[1][2] = "Large Blend"  # sector change
    report2 = SheetReport()
    await apply_reference_data(
        db, parse_reference_data(sheets(reference_data=rows)["ReferenceData"]), report2
    )
    await db.commit()
    assert report2.entities["securities"].updates == 1
    refreshed = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one()
    assert refreshed.industry == "Large Blend"
    assert refreshed.is_active is False  # untouched


async def test_apply_positions_full_flow(db):
    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    parsed = parse_positions(wb["Positions"])
    await apply_positions(db, parsed, by_name, report)
    await db.commit()
    assert report.entities["position_transactions"].creates == 3
    # Unknown name auto-created: private, manual-priced, synthetic ticker, warning
    mystery = (
        await db.execute(select(Security).where(Security.name == "Mystery Fund"))
    ).scalar_one()
    assert mystery.ticker == "X-MYSTERYF"
    assert mystery.holding_type == "private" and mystery.is_manual_priced is True
    assert any("Mystery Fund" in w for w in report.warnings)
    txns = (
        (await db.execute(select(PositionTransaction).order_by(PositionTransaction.sort_index)))
        .scalars()
        .all()
    )
    # The sheet key (row x 10) is the row's identity; the replay order is appended from the
    # ledger's max (0 on an empty ledger) in sheet order (2026-09-23 reorder spec §3.4).
    assert [(t.import_key, t.sort_index) for t in txns] == [(20, 10), (40, 20), (50, 30)]
    assert txns[0].shares == Decimal("10.123457")

    # Idempotent second pass
    wb2 = sheets()
    report2 = SheetReport()
    by_name2 = await apply_reference_data(db, parse_reference_data(wb2["ReferenceData"]), report2)
    await apply_positions(db, parse_positions(wb2["Positions"]), by_name2, report2)
    await db.commit()
    counts = report2.entities["position_transactions"]
    assert (counts.creates, counts.updates, counts.deletes) == (0, 0, 0)
    assert counts.skips == 3


async def test_apply_positions_deletes_importer_strays_keeps_ui_rows(db):
    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    acme_id = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one().id
    db.add(  # stale importer-owned row (as if its sheet row was deleted)
        PositionTransaction(
            security_id=acme_id,
            portfolio_account=acct("Old"),
            type="buy",
            shares=Decimal("1"),
            price=Decimal("1"),
            sort_index=990,
            import_key=990,
            source="import",
        )
    )
    db.add(  # UI-owned row: source 'ui' keeps it out of the sync's view entirely
        PositionTransaction(
            security_id=acme_id,
            portfolio_account=acct("Manual"),
            type="buy",
            shares=Decimal("2"),
            price=Decimal("2"),
            source="ui",
        )
    )
    await db.commit()
    wb2 = sheets()
    report2 = SheetReport()
    by_name2 = await apply_reference_data(db, parse_reference_data(wb2["ReferenceData"]), report2)
    await apply_positions(db, parse_positions(wb2["Positions"]), by_name2, report2)
    await db.commit()
    assert report2.entities["position_transactions"].deletes == 1
    remaining = (
        (
            await db.execute(
                select(PortfolioAccount.label).join(
                    PositionTransaction,
                    PositionTransaction.portfolio_account_id == PortfolioAccount.id,
                )
            )
        )
        .scalars()
        .all()
    )
    assert "Manual" in remaining and "Old" not in remaining


async def test_apply_positions_preserves_ui_rows_any_sort_index(db):
    """UI-created rows (source='ui') survive re-import even at import-like sort_index."""
    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await db.commit()
    acme_id = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one().id
    db.add(
        PositionTransaction(
            security_id=acme_id,
            portfolio_account=acct("UI Acct"),
            type="buy",
            shares=Decimal("1"),
            price=Decimal("5"),
            sort_index=990,  # the Plan 4 API assigns max(all) + 10 — deep in importer territory
            source="ui",
        )
    )
    await db.commit()
    empty = sheets(positions=default_positions_rows()[:1])  # header only: sheet lost every row
    report2 = SheetReport()
    await apply_positions(db, parse_positions(empty["Positions"]), by_name, report2)
    await db.commit()
    # a sync that deletes strays must NOT delete (or even load) the UI row
    assert report2.entities["position_transactions"].deletes == 0
    remaining = (await db.execute(select(PositionTransaction))).scalars().all()
    assert [t.source for t in remaining] == ["ui"]


async def test_apply_positions_marks_created_rows_import(db):
    """Created rows are stamped source='import' — the key the sync owns them by."""
    wb = sheets(positions=default_positions_rows()[:2])  # header + one Acme buy
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    row = (await db.execute(select(PositionTransaction))).scalar_one()
    assert row.source == "import"
    assert row.import_key == 20  # sheet row 2 x 10: the identity the next import matches
    assert row.sort_index > 0  # the replay order; never an ownership signal


async def test_apply_positions_sheet_key_matching_a_ui_sort_index_leaves_ui_row_alone(db):
    """An incoming sheet row whose sheet key equals a UI row's sort_index must create a
    NEW import row — appended after the ledger, keyed by import_key — never adopt or mutate
    the UI row."""
    wb = sheets(positions=default_positions_rows()[:2])  # header + one row -> sheet key 20
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await db.commit()
    acme_id = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one().id
    db.add(
        PositionTransaction(
            security_id=acme_id,
            portfolio_account=acct("UI Acct"),
            type="sell",
            shares=Decimal("3"),
            price=Decimal("7"),
            sort_index=20,  # the same number as the incoming sheet key
            source="ui",
        )
    )
    await db.commit()
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    rows = (
        (await db.execute(select(PositionTransaction).order_by(PositionTransaction.id)))
        .scalars()
        .all()
    )
    assert [(r.source, r.import_key, r.sort_index) for r in rows] == [
        ("ui", None, 20),
        ("import", 20, 30),  # appended after the ledger's max, keyed by its sheet key
    ]
    assert report.entities["position_transactions"].creates == 1
    ui_row = next(r for r in rows if r.source == "ui")
    assert (ui_row.account, ui_row.type, ui_row.shares) == ("UI Acct", "sell", Decimal("3.000000"))


async def test_a_dragged_sheet_row_survives_a_reimport_without_a_duplicate(db):
    """The user drags the replay order after an import (spec §3.4): the next import matches
    every sheet row by import_key — no duplicate, no delete, and nothing moves back."""
    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    rows = {t.import_key: t for t in (await db.execute(select(PositionTransaction))).scalars()}
    # What PUT /portfolio/transactions/order writes for "the Mystery Fund buy to the top".
    rows[50].sort_index, rows[20].sort_index, rows[40].sort_index = 10, 20, 30
    await db.commit()

    wb2 = sheets()
    report2 = SheetReport()
    by_name2 = await apply_reference_data(db, parse_reference_data(wb2["ReferenceData"]), report2)
    await apply_positions(db, parse_positions(wb2["Positions"]), by_name2, report2)
    await db.commit()
    counts = report2.entities["position_transactions"]
    assert (counts.creates, counts.updates, counts.deletes, counts.skips) == (0, 0, 0, 3)
    after = await db.execute(
        select(PositionTransaction.import_key, PositionTransaction.sort_index).order_by(
            PositionTransaction.sort_index
        )
    )
    assert [tuple(row) for row in after] == [(50, 10), (20, 20), (40, 30)]


async def test_a_new_sheet_row_appends_after_the_whole_ledger(db):
    """A row added to the sheet lands at the END — after the UI rows too, exactly where a
    UI row lands — in sheet order; the user drags it into place (spec §3.4)."""
    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    acme_id = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one().id
    db.add(
        PositionTransaction(
            security_id=acme_id,
            portfolio_account=acct("UI Acct"),
            type="buy",
            shares=Decimal("1"),
            price=Decimal("1"),
            sort_index=40,  # the UI's own append: max 30 + 10
            source="ui",
        )
    )
    await db.commit()

    rows = default_positions_rows()
    # Sheet row 3 (the zero-share placeholder) becomes a real row: sheet key 30.
    rows[2] = ["Fido", "Buy", "Div Corp", 3.0, 40.0, None, None, 0, 0, 0, 0, 0]
    wb2 = sheets(positions=rows)
    report2 = SheetReport()
    by_name2 = await apply_reference_data(db, parse_reference_data(wb2["ReferenceData"]), report2)
    await apply_positions(db, parse_positions(wb2["Positions"]), by_name2, report2)
    await db.commit()
    counts = report2.entities["position_transactions"]
    assert (counts.creates, counts.updates, counts.deletes) == (1, 0, 0)
    ordered = await db.execute(
        select(
            PositionTransaction.source,
            PositionTransaction.import_key,
            PositionTransaction.sort_index,
        ).order_by(PositionTransaction.sort_index, PositionTransaction.id)
    )
    assert [tuple(row) for row in ordered] == [
        ("import", 20, 10),
        ("import", 40, 20),
        ("import", 50, 30),
        ("ui", None, 40),
        ("import", 30, 50),
    ]
    # Report samples keep naming the SHEET key.
    assert any(s.startswith("position_transactions[30]: buy") for s in report2.samples)


async def test_an_import_row_without_a_key_is_swept_as_left_the_sheet(db):
    """A keyless import row whose trade no sheet row carries cannot be matched, so the sync
    treats it as gone — the same answer a missing sheet key gets."""
    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await db.commit()
    acme_id = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one().id
    keyless = PositionTransaction(
        security_id=acme_id,
        portfolio_account=acct("Keyless"),
        type="buy",
        shares=Decimal("1"),
        price=Decimal("1"),
        sort_index=5,
        source="import",
    )
    db.add(keyless)
    await db.commit()
    keyless_id = keyless.id
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    assert report.entities["position_transactions"].deletes == 1
    # Named by its id — "[None]" names nothing a reader could find.
    assert f"position_transactions[id {keyless_id}]: deleted (no sheet key)" in report.samples
    keys = (await db.execute(select(PositionTransaction.import_key))).scalars().all()
    assert sorted(keys) == [20, 40, 50]


async def test_a_linked_accounts_sheet_rows_and_import_rows_are_left_alone(db):
    """2026-12-18 portfolio positions spec §6.6: an account a brokerage link keeps is not the
    sheet's. Its sheet rows are skipped with one warning for the account, and its import rows
    are neither matched nor deleted, even when the sheet no longer carries them."""
    login = await cf.login(db, "login-1", provider="snaptrade", institution="Example Brokerage")
    row = await cf.external(db, login, "acct-1", kind="investment", name="Individual")
    db.add(PortfolioLink(connection_account_id=row.id, account="Example Taxable"))
    await db.commit()
    header = default_positions_rows()[0]
    rows = [
        header,
        ["Example Taxable", "Buy", "Acme ETF", 4.0, 50.0, None, None, 0, 0, 0, 0, 0],
        ["Example IRA", "Buy", "Acme ETF", 2.0, 40.0, None, None, 0, 0, 0, 0, 0],
        ["Example Taxable", "Buy", "Unlisted Fund", 1.0, 9.0, None, None, 0, 0, 0, 0, 0],
    ]
    wb = sheets(positions=rows)
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await db.commit()
    acme_id = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one().id
    db.add_all(
        [
            PositionTransaction(  # an import row the sheet no longer carries
                security_id=acme_id,
                portfolio_account=acct("Example Taxable"),
                type="buy",
                shares=Decimal("7"),
                price=Decimal("30"),
                sort_index=5,
                import_key=900,
                source="import",
            ),
            PositionTransaction(  # an import row whose trade and key the sheet still carries
                security_id=acme_id,
                portfolio_account=acct("Example Taxable"),
                type="buy",
                shares=Decimal("4"),
                price=Decimal("50"),
                sort_index=6,
                import_key=20,
                source="import",
            ),
        ]
    )
    await db.commit()

    report = SheetReport()
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()

    counts = report.entities["position_transactions"]
    assert (counts.creates, counts.updates, counts.deletes, counts.skips) == (1, 0, 0, 0)
    stored = (
        await db.execute(
            select(PositionTransaction)
            .order_by(PositionTransaction.id)
            .execution_options(populate_existing=True)
        )
    ).scalars()
    assert [(t.account, t.shares, t.import_key, t.source) for t in stored] == [
        ("Example Taxable", Decimal("7.000000"), 900, "import"),
        ("Example Taxable", Decimal("4.000000"), 20, "import"),
        ("Example IRA", Decimal("2.000000"), 30, "import"),
    ]
    skipped = [w for w in report.warnings if "Example Taxable" in w]
    assert skipped == [
        "Positions: skipped 2 row(s) of 'Example Taxable': that account is kept up to date "
        "from a linked brokerage account"
    ]
    # A skipped row creates nothing, not even the security it names.
    assert (
        await db.execute(select(Security).where(Security.name == "Unlisted Fund"))
    ).first() is None


async def test_a_sheet_row_can_take_a_key_a_linked_accounts_rows_held(db):
    """2026-12-18 portfolio positions spec §6.6: a link's save makes every row it leaves in its
    account a typed row with no workbook key, so a later import whose sheet row lands on that
    key (here a fully sold position the link never touches) inserts it."""
    header = default_positions_rows()[0]
    taxable = [
        header,
        ["Example Taxable", "Buy", "Acme ETF", 4.0, 50.0, None, None, 0, 0, 0, 0, 0],
        ["Example Taxable", "Sell", "Acme ETF", 4.0, 60.0, None, None, 0, 0, 0, 0, 0],
    ]
    wb = sheets(positions=taxable)
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    keys = (await db.execute(select(PositionTransaction.import_key))).scalars().all()
    assert sorted(keys) == [20, 30]

    login = await cf.login(db, "login-1", provider="snaptrade", institution="Example Brokerage")
    row = await cf.external(db, login, "acct-1", kind="investment", name="Individual")
    await db.commit()
    await read(db, row, [held("ACMX", "2", "10.00", "9")])
    await save_link(
        db,
        row.id,
        PortfolioLinkIn(account="Example Taxable"),
        today=date(2027, 1, 14),
        now=datetime(2027, 1, 14, 22, 0),
    )
    await db.commit()

    ira = [header, ["Example IRA", "Buy", "Acme ETF", 2.0, 40.0, None, None, 0, 0, 0, 0, 0]]
    wb2 = sheets(positions=ira)
    report2 = SheetReport()
    by_name2 = await apply_reference_data(db, parse_reference_data(wb2["ReferenceData"]), report2)
    await apply_positions(db, parse_positions(wb2["Positions"]), by_name2, report2)
    await db.commit()
    stored = (
        await db.execute(
            select(PositionTransaction)
            .order_by(PositionTransaction.id)
            .execution_options(populate_existing=True)
        )
    ).scalars()
    assert sorted((t.account, t.type, t.source, t.import_key) for t in stored) == [
        ("Example IRA", "buy", "import", 20),
        ("Example Taxable", "buy", "sync", None),
        ("Example Taxable", "buy", "ui", None),
        ("Example Taxable", "sell", "ui", None),
    ]


# ── sheet rows shift; trades keep their rows (2026-09-23 reorder spec §3.4, amended) ────────


async def import_positions(db, rows: list[list] | None = None) -> SheetReport:
    """One committed Positions import of `rows` (the default sheet when None)."""
    wb = sheets() if rows is None else sheets(positions=rows)
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    return report


async def import_rows(db) -> list[tuple[int, int | None, int]]:
    """(id, import_key, sort_index) of every import row, by id — read from the table."""
    rows = await db.execute(
        select(
            PositionTransaction.id, PositionTransaction.import_key, PositionTransaction.sort_index
        )
        .where(PositionTransaction.source == "import")
        .order_by(PositionTransaction.id)
    )
    return [tuple(row) for row in rows]


async def trades(db) -> dict[int, tuple]:
    """Each import row's trade — every column a sheet row writes — by row id."""
    rows = await db.execute(
        select(
            PositionTransaction.id,
            PositionTransaction.security_id,
            PositionTransaction.portfolio_account_id,
            PositionTransaction.type,
            PositionTransaction.shares,
            PositionTransaction.price,
            PositionTransaction.fees,
            PositionTransaction.split_factor,
        ).where(PositionTransaction.source == "import")
    )
    return {row[0]: tuple(row[1:]) for row in rows}


def txn_counts(report: SheetReport) -> tuple[int, int, int, int]:
    counts = report.entities["position_transactions"]
    return counts.creates, counts.updates, counts.deletes, counts.skips


DIV_CORP_BUY = ["Fido", "Buy", "Div Corp", 3.0, 40.0, None, None, 0, 0, 0, 0, 0]


async def test_a_row_inserted_mid_sheet_moves_no_trade_into_another_rows_place(db):
    """Inserting a Positions row shifts every sheet key below it. Matched by key alone, the
    Fido sell would be poured into the Mystery Fund row — which keeps the replay position
    the user gave the Mystery Fund buy. Matched by content, every unedited row stays whole:
    same id, same fields, same position; only its key moves."""
    await import_positions(db)  # keys 20 Acme buy, 40 Fido sell, 50 Mystery buy
    rows = {t.import_key: t for t in (await db.execute(select(PositionTransaction))).scalars()}
    # The user's drag, as PUT /portfolio/transactions/order writes it: Mystery to the top.
    rows[50].sort_index, rows[20].sort_index, rows[40].sort_index = 10, 20, 30
    await db.commit()
    before = {key: (id_, index) for id_, key, index in await import_rows(db)}
    trades_before = await trades(db)

    sheet = default_positions_rows()
    sheet.insert(2, DIV_CORP_BUY)  # a new sheet row 3: everything from row 3 down moves one
    report = await import_positions(db, sheet)
    trades_after = await trades(db)
    assert {id_: trades_after[id_] for id_ in trades_before} == trades_before  # none rewritten

    assert txn_counts(report) == (1, 2, 0, 1)
    assert "position_transactions[50]: kept (was 40)" in report.samples
    assert "position_transactions[60]: kept (was 50)" in report.samples
    after = {key: (id_, index) for id_, key, index in await import_rows(db)}
    assert (after[20], after[50], after[60]) == (before[20], before[40], before[50])
    new_id, new_index = after[30]
    assert new_id not in {id_ for id_, _ in before.values()}
    assert new_index == 40  # appended after the ledger's max, never in anyone's place


async def test_a_sheet_edit_of_the_same_trade_is_made_in_place_and_keeps_its_place(db):
    await import_positions(db)
    acme = (
        await db.execute(select(PositionTransaction).where(PositionTransaction.import_key == 20))
    ).scalar_one()
    acme.sort_index = 99  # the user dragged it to the end
    await db.commit()
    acme_id = acme.id
    sheet = default_positions_rows()
    sheet[1][3] = 12.0  # sheet row 2: the same Acme buy, now 12 shares
    report = await import_positions(db, sheet)
    assert txn_counts(report) == (0, 1, 0, 2)
    assert any(s.startswith("position_transactions[20]: shares ") for s in report.samples)
    assert [row for row in await import_rows(db) if row[1] == 20] == [(acme_id, 20, 99)]
    edited = await db.get(PositionTransaction, acme_id)
    assert edited.shares == Decimal("12")


@pytest.mark.parametrize(
    ("column", "value"),
    [(2, "Div Corp"), (0, "Fido"), (1, "Sell")],
    ids=["another security", "another account", "another type"],
)
async def test_a_key_whose_trade_changed_identity_is_a_delete_and_an_append(db, column, value):
    """Same sheet key, but a different security, account or type: not an edit of that trade
    but another trade in its row. The old row goes, and its replay position with it; the new
    one is appended, where the user can drag it."""
    await import_positions(db)
    old_id = next(id_ for id_, key, _ in await import_rows(db) if key == 20)
    sheet = default_positions_rows()
    sheet[1][column] = value
    report = await import_positions(db, sheet)
    assert txn_counts(report) == (1, 0, 1, 2)
    assert "position_transactions[20]: deleted (row left sheet)" in report.samples
    [(new_id, _, new_index)] = [row for row in await import_rows(db) if row[1] == 20]
    assert new_id != old_id
    assert new_index == 40  # after the ledger's max (30)


async def test_identical_trades_match_stably_while_still_and_when_shifted(db):
    sheet = default_positions_rows()
    sheet[2] = list(sheet[1])  # sheet row 3 is now an exact copy of row 2: keys 20 and 30
    await import_positions(db, sheet)
    first = await import_rows(db)

    report = await import_positions(db, sheet)  # nothing moved: each copy keeps its own key
    assert txn_counts(report) == (0, 0, 0, 4)
    assert await import_rows(db) == first

    shifted = [sheet[0], DIV_CORP_BUY, *sheet[1:]]  # every key moves down one row
    trades_before = await trades(db)
    report = await import_positions(db, shifted)
    assert txn_counts(report) == (1, 3, 0, 1)
    trades_after = await trades(db)
    assert {id_: trades_after[id_] for id_ in trades_before} == trades_before  # none rewritten
    after = await import_rows(db)
    # Every original row survives with its replay position; no copy is deleted or doubled.
    assert {(id_, index) for id_, _, index in first} <= {(id_, index) for id_, _, index in after}
    assert sorted(key for _, key, _ in after) == [20, 30, 40, 50, 60]

    report = await import_positions(db, shifted)  # and once shifted, it stands still
    assert txn_counts(report) == (0, 0, 0, 5)
    assert await import_rows(db) == after


def acme_row(type_: str, shares: float, price: float) -> list:
    return ["RH Taxable", type_, "Acme ETF", shares, price, None, None, 0, 0, 0, 0, 0]


async def test_a_typo_fixed_to_match_a_later_row_is_an_edit_not_a_steal(db):
    """The R1 re-review's scenario. Fixing the typo at key 30 makes that row identical to the
    trade at key 40, which never moved. Rows still holding their own identical trade are
    matched first, so key 30 is ONE in-place edit. Otherwise key 30 would have claimed key
    40's row: key 30's own row deleted (its position lost), key 40's re-keyed, and a copy
    appended after the sell, which then exceeds the held shares."""
    header = default_positions_rows()[0]
    sheet = [
        header,
        acme_row("Buy", 1.0, 400.0),  # key 20
        acme_row("Buy", 1.0, 4000.0),  # key 30: the typo
        acme_row("Buy", 1.0, 400.0),  # key 40
        acme_row("Sell", 3.0, 500.0),  # key 50
    ]
    await import_positions(db, sheet)
    first = await import_rows(db)
    sheet[2] = acme_row("Buy", 1.0, 400.0)  # the typo fixed
    report = await import_positions(db, sheet)
    assert txn_counts(report) == (0, 1, 0, 3)
    assert any(s.startswith("position_transactions[30]: price ") for s in report.samples)
    assert await import_rows(db) == first  # every id, key and replay position kept
    [position] = fold_transactions(
        list((await db.execute(select(PositionTransaction))).scalars())
    ).values()
    assert (position.shares, position.warnings) == (Decimal("0"), [])  # three in, three out


async def test_two_trades_that_swap_sheet_rows_swap_keys_and_keep_their_places(db):
    """Keys pass between two kept rows: each is cleared before either is written, or the
    partial unique index would refuse the first write mid-flush."""
    await import_positions(db)  # keys 20 Acme buy, 40 Fido sell, 50 Mystery buy
    first = {id_: index for id_, _, index in await import_rows(db)}
    trades_before = await trades(db)
    sheet = default_positions_rows()
    sheet[1], sheet[4] = sheet[4], sheet[1]  # the Acme and Mystery buys trade sheet rows
    report = await import_positions(db, sheet)
    assert txn_counts(report) == (0, 2, 0, 1)
    assert "position_transactions[20]: kept (was 50)" in report.samples
    assert "position_transactions[50]: kept (was 20)" in report.samples
    assert {id_: index for id_, _, index in await import_rows(db)} == first
    assert await trades(db) == trades_before


async def test_a_first_import_creates_every_row_in_sheet_order(db):
    report = await import_positions(db)
    assert txn_counts(report) == (3, 0, 0, 0)
    assert [(key, index) for _, key, index in await import_rows(db)] == [
        (20, 10),
        (40, 20),
        (50, 30),
    ]
    assert not any(": kept (" in sample for sample in report.samples)


async def test_a_keyless_import_row_whose_trade_the_sheet_carries_is_kept_and_keyed(db):
    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await db.commit()
    acme_id = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one().id
    keyless = PositionTransaction(  # sheet row 2's trade exactly, without its key
        security_id=acme_id,
        portfolio_account=acct("RH Taxable"),
        type="buy",
        shares=Decimal("10.123457"),
        price=Decimal("100.1235"),
        sort_index=5,
        source="import",
    )
    db.add(keyless)
    await db.commit()
    keyless_id = keyless.id
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    assert txn_counts(report) == (2, 1, 0, 0)
    assert "position_transactions[20]: kept (had no sheet key)" in report.samples
    assert [row for row in await import_rows(db) if row[0] == keyless_id] == [(keyless_id, 20, 5)]


async def test_apply_positions_creates_primary_owned_portfolio_accounts(db):
    """Sheet labels become owned rows: the importer resolves through the same door the
    router does (2026-08-28 spec §8), so a re-import needs zero workbook changes."""
    db.add(Person(name="Me", is_primary=True))
    await db.commit()
    me = (await db.execute(select(Person).where(Person.is_primary))).scalar_one()

    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()

    rows = (
        (await db.execute(select(PortfolioAccount).order_by(PortfolioAccount.label)))
        .scalars()
        .all()
    )
    assert [(r.label, r.person_id) for r in rows] == [("Fido", me.id), ("RH Taxable", me.id)]


async def test_reimport_keeps_a_retagged_label_with_its_new_owner(db):
    """The user re-tags "Fido" to their partner in Settings; the next sheet import must
    leave that alone — get-or-create GETS."""
    me, sam = Person(name="Me", is_primary=True), Person(name="Sam", is_primary=False)
    db.add_all([me, sam])
    await db.commit()

    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    fido = (
        await db.execute(select(PortfolioAccount).where(PortfolioAccount.label == "Fido"))
    ).scalar_one()
    fido.person_id = sam.id
    await db.commit()

    wb2 = sheets()
    report2 = SheetReport()
    by_name2 = await apply_reference_data(db, parse_reference_data(wb2["ReferenceData"]), report2)
    await apply_positions(db, parse_positions(wb2["Positions"]), by_name2, report2)
    await db.commit()

    after = (
        (await db.execute(select(PortfolioAccount).order_by(PortfolioAccount.label)))
        .scalars()
        .all()
    )
    assert [(r.label, r.person_id) for r in after] == [("Fido", sam.id), ("RH Taxable", me.id)]
    assert report2.entities["position_transactions"].updates == 0  # and no phantom diffs


async def test_apply_net_worth_accounts_snapshots_balances(db):
    report = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets()["Net Worth"]), report)
    await db.commit()
    assert report.entities["accounts"].creates == 3
    assert report.entities["net_worth_snapshots"].creates == 2
    assert report.entities["account_balances"].creates == 6
    checking = (await db.execute(select(Account).where(Account.slug == "checking"))).scalar_one()
    # The first sheet column on an empty database: order 0, not its column index (spec §3.4).
    assert checking.group == "cash" and checking.sort_order == 0
    january = (
        await db.execute(select(NetWorthSnapshot).where(NetWorthSnapshot.month == date(2024, 1, 1)))
    ).scalar_one()
    assert january.recorded_on == date(2024, 1, 5)
    cc = (await db.execute(select(Account).where(Account.slug == "credit-card"))).scalar_one()
    cc_balance = (
        await db.execute(
            select(AccountBalance.balance).where(
                AccountBalance.snapshot_id == january.id, AccountBalance.account_id == cc.id
            )
        )
    ).scalar_one()
    assert cc_balance == Decimal("-25.00")

    report2 = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets()["Net Worth"]), report2)
    await db.commit()
    assert report2.entities["account_balances"].creates == 0
    assert report2.entities["account_balances"].skips == 6


async def test_apply_net_worth_updates_changed_balance(db):
    report = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets()["Net Worth"]), report)
    await db.commit()
    from tests.workbook_builder import default_net_worth_rows

    rows = default_net_worth_rows()
    rows[2][2] = 111.11  # Checking, January
    report2 = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets(net_worth=rows)["Net Worth"]), report2)
    await db.commit()
    assert report2.entities["account_balances"].updates == 1
    assert any("checking" in s.lower() for s in report2.samples)


async def test_apply_spending_categories_months_cashflow(db):
    report = SheetReport()
    await apply_spending(db, parse_spending(sheets()["Spending"]), report)
    await db.commit()
    assert report.entities["spending_categories"].creates == 2
    assert report.entities["monthly_spending"].creates == 4
    assert report.entities["monthly_cashflow"].creates == 2
    food = (
        await db.execute(select(SpendingCategory).where(SpendingCategory.slug == "food"))
    ).scalar_one()
    january_food = (
        await db.execute(
            select(MonthlySpending.amount).where(
                MonthlySpending.month == date(2024, 1, 1),
                MonthlySpending.category_id == food.id,
            )
        )
    ).scalar_one()
    assert january_food == Decimal("100.00")
    cashflow = await db.get(MonthlyCashflow, date(2024, 1, 1))
    assert cashflow.net_pay == Decimal("3000.00")

    report2 = SheetReport()
    await apply_spending(db, parse_spending(sheets()["Spending"]), report2)
    await db.commit()
    assert report2.entities["monthly_spending"].creates == 0
    assert report2.entities["monthly_spending"].skips == 4


async def test_an_empty_database_gets_the_sheet_order(db):
    report = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets()["Net Worth"]), report)
    await apply_spending(db, parse_spending(sheets()["Spending"]), report)
    await db.commit()
    accounts = await db.execute(select(Account.slug, Account.sort_order).order_by(Account.id))
    assert [tuple(row) for row in accounts] == [("checking", 0), ("ira", 1), ("credit-card", 2)]
    categories = await db.execute(
        select(SpendingCategory.slug, SpendingCategory.sort_order).order_by(SpendingCategory.id)
    )
    assert [tuple(row) for row in categories] == [("food", 0), ("rent", 1)]


async def test_custom_orders_survive_a_reimport_and_new_columns_append(db):
    """The importer stops owning order (spec §3.4): a re-import never moves an existing
    account or category, and a new sheet column is appended after the current last row."""
    from tests.workbook_builder import default_net_worth_rows, default_spending_rows

    report = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets()["Net Worth"]), report)
    await apply_spending(db, parse_spending(sheets()["Spending"]), report)
    await db.commit()
    # The user's drags — what the two reorder routes write.
    accounts = {a.slug: a for a in (await db.execute(select(Account))).scalars()}
    accounts["credit-card"].sort_order = 0
    accounts["checking"].sort_order = 1
    accounts["ira"].sort_order = 2
    categories = {c.slug: c for c in (await db.execute(select(SpendingCategory))).scalars()}
    categories["rent"].sort_order = 0
    categories["food"].sort_order = 1
    await db.commit()

    nw_rows = default_net_worth_rows()
    # A new CASH column "Savings" right after Checking's % column.
    nw_rows[0].insert(4, None)
    nw_rows[1].insert(4, "Savings")
    for row in nw_rows[2:]:
        row.insert(4, None)
    sp_rows = default_spending_rows()
    # A new "Pets" column before TOTAL; blank in every month.
    sp_rows[0].insert(3, "Pets")
    for row in sp_rows[1:]:
        row.insert(3, None)
    report2 = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets(net_worth=nw_rows)["Net Worth"]), report2)
    await apply_spending(db, parse_spending(sheets(spending=sp_rows)["Spending"]), report2)
    await db.commit()
    assert report2.entities["accounts"].updates == 0
    assert report2.entities["spending_categories"].updates == 0
    accounts = await db.execute(
        select(Account.slug, Account.sort_order).order_by(Account.sort_order)
    )
    assert [tuple(row) for row in accounts] == [
        ("credit-card", 0),
        ("checking", 1),
        ("ira", 2),
        ("savings", 3),
    ]
    categories = await db.execute(
        select(SpendingCategory.slug, SpendingCategory.sort_order).order_by(
            SpendingCategory.sort_order
        )
    )
    assert [tuple(row) for row in categories] == [("rent", 0), ("food", 1), ("pets", 2)]


async def test_refdata_rename_keeps_positions_attached(db):
    from tests.workbook_builder import default_reference_data_rows

    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await db.commit()
    acme_id = (await db.execute(select(Security).where(Security.ticker == "ACME"))).scalar_one().id

    rows = default_reference_data_rows()
    rows[1][1] = "Acme Fund"  # cosmetic rename; Positions still says 'Acme ETF'
    wb2 = sheets(reference_data=rows)
    report2 = SheetReport()
    by_name2 = await apply_reference_data(db, parse_reference_data(wb2["ReferenceData"]), report2)
    await apply_positions(db, parse_positions(wb2["Positions"]), by_name2, report2)
    await db.commit()
    assert any("renamed" in w for w in report2.warnings)
    tickers = set((await db.execute(select(Security.ticker))).scalars().all())
    assert "X-ACMEETF" not in tickers  # no synthetic duplicate minted
    acme_txns = (
        (
            await db.execute(
                select(PositionTransaction).where(PositionTransaction.security_id == acme_id)
            )
        )
        .scalars()
        .all()
    )
    assert len(acme_txns) == 2  # holdings stayed on the real security


async def test_apply_spending_duplicate_slug_is_report_error(db):
    from tests.workbook_builder import default_spending_rows

    rows = default_spending_rows()
    rows[0][2] = "Food!"  # slugs to 'food', colliding with column 2
    report = SheetReport()
    await apply_spending(db, parse_spending(sheets(spending=rows)["Spending"]), report)
    await db.commit()  # must not raise IntegrityError
    assert any("share slug" in e for e in report.errors)


async def test_apply_spending_skips_a_sheet_month_that_records_nothing(db):
    from tests.workbook_builder import default_spending_rows

    rows = default_spending_rows()
    # Explicit zeros with no net pay — the sheet's own version of production's Sep 2026.
    # The parser deliberately KEEPS sheet zeros (a real $0 category is data), so only the
    # applier can tell "spent nothing" from "never entered".
    rows[5] = [date(2024, 3, 1), 0.0, 0.0, 0.0, None, None, None]
    report = SheetReport()
    await apply_spending(db, parse_spending(sheets(spending=rows)["Spending"]), report)
    await db.commit()
    assert report.entities["monthly_spending"].creates == 4  # January and February only
    assert report.entities["monthly_cashflow"].creates == 2
    assert any("2024-03" in w and "nothing to record" in w for w in report.warnings)
    march = list(
        (await db.execute(select(MonthlySpending).where(MonthlySpending.month == date(2024, 3, 1))))
        .scalars()
        .all()
    )
    assert march == []
    assert (await db.get(MonthlyCashflow, date(2024, 3, 1))) is None


async def test_apply_net_worth_warns_on_db_account_missing_from_sheet(db):
    from tests.workbook_builder import default_net_worth_rows

    report = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets()["Net Worth"]), report)
    await db.commit()
    rows = default_net_worth_rows()
    rows[1][2] = "Primary Checking"  # renamed column: old 'checking' slug left in DB
    report2 = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets(net_worth=rows)["Net Worth"]), report2)
    await db.commit()
    assert any("no column in the sheet" in w for w in report2.warnings)


async def test_apply_taxes_years_inputs_brackets(db):
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import TaxInput, TaxYear

    report = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report)
    await db.commit()
    assert report.entities["tax_years"].creates == 2
    # 31 ENTERED keys x 2 years: the parser still reads the sheet's nine grey cells, and
    # the importer writes none of them (2026-09-11 taxes spec §1.5); the standard deduction
    # and the two state figures are the years' Single figures since 2026-12-07.
    assert report.entities["tax_inputs"].creates == 62
    assert report.entities["tax_status_figures"].creates == 6  # 3 x 2 years
    assert report.entities["tax_brackets"].creates == 14  # 7 x 2 years
    years = (await db.execute(select(TaxYear.year))).scalars().all()
    assert sorted(years) == [2023, 2024]
    exempt = (
        await db.execute(
            select(TaxInput.value).where(
                TaxInput.year == 2023, TaxInput.key == "unq_div_state_exempt_pct"
            )
        )
    ).scalar_one()
    assert exempt == Decimal("0.9645")
    stored = set((await db.execute(select(TaxInput.key))).scalars())
    assert stored and not stored & set(DERIVED_KEYS)
    assert (
        "tax_inputs: 18 computed cells skipped (derived totals are computed, never stored)"
        in report.samples
    )

    report2 = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report2)
    await db.commit()
    assert report2.entities["tax_inputs"].creates == 0
    assert report2.entities["tax_inputs"].skips == 62
    assert report2.entities["tax_status_figures"].skips == 6
    assert report2.entities["tax_brackets"].skips == 14


async def test_apply_taxes_leaves_a_stored_computed_total_alone(db):
    """A database that has not run the deletion migration keeps its stored totals: a key
    the sheet no longer carries is not the sync-delete sweep's to retire, and the engine
    ignores the row either way."""
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import TaxInput, TaxInputDefinition, TaxYear
    from app.seed import seed_tax_definitions

    await seed_tax_definitions(db)
    await db.flush()
    assert (await db.get(TaxInputDefinition, "ltcg_total")) is not None
    db.add(TaxYear(year=2023))
    await db.flush()
    db.add(TaxInput(year=2023, key="ltcg_total", value=Decimal("-670.0000")))
    await db.commit()

    report = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report)
    await db.commit()

    leftover = (
        await db.execute(
            select(TaxInput.value).where(TaxInput.year == 2023, TaxInput.key == "ltcg_total")
        )
    ).scalar_one()
    assert leftover == Decimal("-670.0000")  # invisible: neither updated nor deleted
    assert report.entities["tax_inputs"].deletes == 0


async def test_apply_taxes_translates_folded_niit_cg_rates(db):
    """The migration's importer companion (2026-08-31 spec C2): a re-import must not
    reintroduce folded 18.8/23.8 CG rates the engine would double-charge next to its
    explicit NIIT line. Exact matches only — the 2023 column below stores the GENUINE
    base pair and must land verbatim."""
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import TaxBracket
    from tests.workbook_builder import default_taxes_rows

    rows = default_taxes_rows()
    cg = next(i for i, row in enumerate(rows) if row[0] == "CAPITAL GAINS TAX INFO")
    # Columns are (2023, 2024): base rates in 2023, the sheet's folded cache in 2024.
    rows[cg + 2 : cg + 2] = [
        [None, "Bracket 2 Rate", 0.15, 0.188, None],
        [None, "Bracket 2 Threshold", 44625.0, 47026.0, None],
        [None, "Bracket 3 Rate", 0.20, 0.238, None],
        [None, "Bracket 3 Threshold", 492300.0, 518900.0, None],
    ]
    report = SheetReport()
    await apply_taxes(db, parse_taxes(sheets(taxes=rows)["Taxes"]), report)
    await db.commit()

    stored = {
        (b.year, b.bracket_index): b.rate
        for b in (
            await db.execute(select(TaxBracket).where(TaxBracket.jurisdiction == "capital_gains"))
        )
        .scalars()
        .all()
    }
    assert stored[(2023, 2)] == Decimal("0.15")  # genuine base rate: untouched
    assert stored[(2023, 3)] == Decimal("0.20")
    assert stored[(2024, 2)] == Decimal("0.15")  # folded 0.188: translated
    assert stored[(2024, 3)] == Decimal("0.20")  # folded 0.238: translated
    assert [w for w in report.warnings if "folds NIIT in" in w] == [
        "tax_brackets[2024/capital_gains/2]: sheet rate 0.188 folds NIIT in — imported "
        "as 0.15 (the app computes NIIT separately)",
        "tax_brackets[2024/capital_gains/3]: sheet rate 0.238 folds NIIT in — imported "
        "as 0.2 (the app computes NIIT separately)",
    ]

    # Re-import: the sheet still folds, so the translation (and its warning) repeats,
    # while the stored rows diff as SKIPS — never an update ping-pong.
    report2 = SheetReport()
    await apply_taxes(db, parse_taxes(sheets(taxes=rows)["Taxes"]), report2)
    await db.commit()
    assert report2.entities["tax_brackets"].creates == 0
    assert report2.entities["tax_brackets"].updates == 0
    assert len([w for w in report2.warnings if "folds NIIT in" in w]) == 2


async def test_apply_taxes_syncs_brackets_and_inputs_within_imported_years(db):
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import TaxBracket, TaxInput
    from tests.workbook_builder import default_taxes_rows

    report = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report)
    await db.commit()
    rows = [
        row
        for row in default_taxes_rows()
        if not (row[1] == "Bracket 2 Rate" and row[0] is None)
        and not (row[1] == "Bracket 2 Threshold" and row[0] is None)
    ]  # federal bracket 2 removed from the sheet
    report2 = SheetReport()
    await apply_taxes(db, parse_taxes(sheets(taxes=rows)["Taxes"]), report2)
    await db.commit()
    assert report2.entities["tax_brackets"].deletes == 2  # 2023 + 2024 federal bracket 2
    remaining = (
        (
            await db.execute(
                select(TaxBracket).where(
                    TaxBracket.jurisdiction == "federal", TaxBracket.bracket_index == 2
                )
            )
        )
        .scalars()
        .all()
    )
    assert remaining == []
    # UI-created data for a year the sheet doesn't know stays untouched
    from app.models import TaxYear

    db.add(TaxYear(year=2030))
    await db.flush()
    db.add(TaxInput(year=2030, key="annual_salary", value=Decimal("1")))
    await db.commit()
    report3 = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report3)
    await db.commit()
    untouched = (
        await db.execute(
            select(TaxInput).where(TaxInput.year == 2030, TaxInput.key == "annual_salary")
        )
    ).scalar_one()
    assert untouched.value == Decimal("1.0000")


async def test_apply_taxes_keeps_inputs_for_keys_the_sheet_does_not_carry(db):
    # P0 (marriage spec section 3.1): a key the workbook carries NO value for in ANY year
    # column is outside the sheet's vocabulary — its rows are hand/UI-owned and must survive
    # a re-import. Sheet-carried cells still win exactly as before.
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import TaxInput
    from tests.workbook_builder import default_taxes_rows

    report = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report)
    await db.commit()
    assert report.entities["tax_inputs"].creates == 62  # 31 entered keys x 2 years

    hand_edited = (
        await db.execute(
            select(TaxInput).where(TaxInput.year == 2023, TaxInput.key == "capital_loss_deductions")
        )
    ).scalar_one()
    hand_edited.value = Decimal("-3000.0000")
    await db.commit()

    rows = default_taxes_rows()
    for row in rows:
        if row[1] == "Capital Loss Deductions":
            row[2] = row[3] = row[4] = None
        if row[1] == "Annual Salary":
            row[2] = 111.0
    report2 = SheetReport()
    await apply_taxes(db, parse_taxes(sheets(taxes=rows)["Taxes"]), report2)
    await db.commit()

    assert report2.entities["tax_inputs"].deletes == 0
    assert report2.entities["tax_inputs"].updates == 1  # annual_salary 2023 only
    assert report2.entities["tax_inputs"].skips == 59  # 30 entered sheet keys x 2 years, minus 1
    survivors = {
        row.year: row.value
        for row in (
            await db.execute(select(TaxInput).where(TaxInput.key == "capital_loss_deductions"))
        ).scalars()
    }
    assert survivors == {2023: Decimal("-3000.0000"), 2024: Decimal("225.0000")}
    salary = (
        await db.execute(
            select(TaxInput.value).where(TaxInput.year == 2023, TaxInput.key == "annual_salary")
        )
    ).scalar_one()
    assert salary == Decimal("111.0000")


async def test_apply_taxes_keeps_brackets_for_jurisdictions_absent_from_the_sheet(db):
    # P0 (marriage spec section 3.2): bracket tables parked under a jurisdiction the workbook
    # never mentions are invisible to the sweep. The six sheet jurisdictions still sync-delete
    # exactly as today — pinned in the same test so a wider fix cannot slip through.
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import TaxBracket
    from tests.workbook_builder import default_taxes_rows

    report = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report)
    await db.commit()
    assert report.entities["tax_brackets"].creates == 14

    db.add(
        TaxBracket(
            year=2023,
            jurisdiction="federal_mfj",
            bracket_index=1,
            rate=Decimal("0.1000"),
            threshold=Decimal("0.00"),
        )
    )
    await db.commit()

    rows = [
        row
        for row in default_taxes_rows()
        if not (row[1] == "Bracket 2 Rate" and row[0] is None)
        and not (row[1] == "Bracket 2 Threshold" and row[0] is None)
    ]  # federal bracket 2 removed from the sheet
    report2 = SheetReport()
    await apply_taxes(db, parse_taxes(sheets(taxes=rows)["Taxes"]), report2)
    await db.commit()

    assert report2.entities["tax_brackets"].deletes == 2  # 2023 + 2024 federal bracket 2 only
    gone = (
        (
            await db.execute(
                select(TaxBracket).where(
                    TaxBracket.jurisdiction == "federal", TaxBracket.bracket_index == 2
                )
            )
        )
        .scalars()
        .all()
    )
    assert gone == []
    survivor = (
        await db.execute(select(TaxBracket).where(TaxBracket.jurisdiction == "federal_mfj"))
    ).scalar_one()
    assert survivor.year == 2023 and survivor.bracket_index == 1
    assert survivor.rate == Decimal("0.1000")


async def test_apply_taxes_never_touches_partner_rows_or_married_brackets(db):
    """The marriage-data hazard (audit §9.1), closed for good.

    A re-import may rewrite the PRIMARY person's sheet-tracked values and the single-filer
    bracket tables — that is the sheet-wins contract. It must not see anything else."""
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import Person, TaxBracket, TaxInput

    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.commit()

    report = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report)
    await db.commit()
    # Sheet-written per-person rows land on the PRIMARY person; household rows stay NULL.
    salary = (
        await db.execute(
            select(TaxInput).where(TaxInput.year == 2024, TaxInput.key == "annual_salary")
        )
    ).scalar_one()
    assert salary.person_id == me.id
    interest = (
        await db.execute(
            select(TaxInput).where(TaxInput.year == 2024, TaxInput.key == "interest_standard")
        )
    ).scalar_one()
    assert interest.person_id is None
    # Sheet-written brackets are single-filer rows.
    assert {row.filing_status for row in (await db.execute(select(TaxBracket))).scalars()} == {
        "single"
    }

    # Now the marriage data, inside a year the sheet DOES cover.
    db.add(TaxInput(year=2024, key="annual_salary", person_id=partner.id, value=Decimal("90000")))
    db.add(
        TaxInput(year=2024, key="w2_fed_withholding", person_id=partner.id, value=Decimal("12000"))
    )
    db.add(
        TaxBracket(
            year=2024,
            jurisdiction="federal",
            filing_status="married_joint",
            bracket_index=1,
            rate=Decimal("0.1000"),
            threshold=Decimal("0.00"),
        )
    )
    await db.commit()

    report2 = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report2)
    await db.commit()

    assert report2.entities["tax_inputs"].deletes == 0
    assert report2.entities["tax_brackets"].deletes == 0
    survivors = (
        (
            await db.execute(
                select(TaxInput).where(TaxInput.year == 2024, TaxInput.person_id == partner.id)
            )
        )
        .scalars()
        .all()
    )
    assert sorted(row.key for row in survivors) == ["annual_salary", "w2_fed_withholding"]
    assert sorted(row.value for row in survivors) == [
        Decimal("12000.0000"),
        Decimal("90000.0000"),
    ]
    joint = (
        (await db.execute(select(TaxBracket).where(TaxBracket.filing_status == "married_joint")))
        .scalars()
        .all()
    )
    assert len(joint) == 1
    # ...and the sheet-covered single data still synced exactly as before.
    assert report2.entities["tax_inputs"].skips == 62
    assert report2.entities["tax_brackets"].skips == 14


async def test_apply_taxes_still_syncs_the_primary_persons_rows(db):
    """Immunity is for OTHER people, not for the primary: a cell that leaves the sheet
    still takes the primary's row with it."""
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import Person, TaxInput
    from tests.workbook_builder import default_taxes_rows

    db.add(Person(name="Me", is_primary=True))
    await db.commit()
    report = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report)
    await db.commit()

    # One YEAR's cell is blanked, not the label row: parse_taxes pins the whole label
    # sequence, so a removed row aborts the parse, and blanking EVERY column would take the
    # key out of the sheet's vocabulary entirely (the P0 immunity next door). Blanking 2023
    # alone keeps `annual_salary` — a per-person key — sheet-carried, so its 2023 row is
    # squarely the sweep's to retire even though it belongs to the primary person.
    # (`Gross Paycheck` until 2026-09-11: that line is computed now and the importer cannot
    # see it at all, so the row above it does the job.)
    trimmed = default_taxes_rows()
    for row in trimmed:
        if row[1] == "Annual Salary":
            row[2] = None
    report2 = SheetReport()
    await apply_taxes(db, parse_taxes(sheets(taxes=trimmed)["Taxes"]), report2)
    await db.commit()
    assert report2.entities["tax_inputs"].deletes == 1  # 2023 only; 2024 still carries it
    remaining = {
        row.year: row.person_id
        for row in (
            await db.execute(select(TaxInput).where(TaxInput.key == "annual_salary"))
        ).scalars()
    }
    assert remaining == {2024: (await db.execute(select(Person.id))).scalar_one()}


async def test_apply_taxes_routes_the_figures_to_single(db):
    """The parser still emits the standard deduction and the two state figures under their
    input keys (2026-12-07 filing-status spec §13). They land as the imported years' SINGLE
    figures, never as inputs, and are routed before the known-keys check that would reject
    them once they are no longer input definitions. A marriage date that makes both years
    married changes nothing: the workbook is a single filer's sheet, so its years are
    created Single."""
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import AppSetting, TaxInput, TaxStatusFigure, TaxYear
    from app.services.people import MARRIAGE_DATE_KEY

    db.add(AppSetting(key=MARRIAGE_DATE_KEY, value={"value": "2020-06-14"}))  # invented
    await db.commit()
    parsed = parse_taxes(sheets()["Taxes"])
    report = SheetReport()
    await apply_taxes(db, parsed, report)
    await db.commit()

    statuses = dict((await db.execute(select(TaxYear.year, TaxYear.filing_status))).all())
    assert statuses == {2023: "single", 2024: "single"}
    figures = {
        (row.year, row.filing_status, row.key): row.value
        for row in (await db.execute(select(TaxStatusFigure))).scalars()
    }
    assert figures == {
        (item.year, "single", item.key): item.value
        for item in parsed.inputs
        if item.key in STATUS_FIGURE_KEYS
    }
    assert len(figures) == 6
    # The workbook builder's statutory California credit for 2024.
    assert figures[(2024, "single", "state_exemption_credits")] == Decimal("149")
    assert report.entities["tax_status_figures"].creates == 6
    stored_keys = set((await db.execute(select(TaxInput.key))).scalars())
    assert stored_keys
    assert not stored_keys & set(STATUS_FIGURE_KEYS)


async def test_apply_taxes_syncs_the_single_figures_sheet_wins(db):
    """The inputs' sheet-wins posture, for the Single figures of the imported years: a
    changed figure is rewritten, a cell that left the sheet deletes that year's figure, and
    other statuses' figures and other years' are left alone (spec §13)."""
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import TaxStatusFigure, TaxYear
    from tests.workbook_builder import default_taxes_rows

    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), SheetReport())
    await db.commit()
    edited = (
        await db.execute(
            select(TaxStatusFigure).where(
                TaxStatusFigure.year == 2023, TaxStatusFigure.key == "standard_deduction"
            )
        )
    ).scalar_one()
    edited.value = Decimal("1")
    db.add(
        TaxStatusFigure(
            year=2023, filing_status="married_joint", key="standard_deduction", value=Decimal("2")
        )
    )
    db.add(TaxYear(year=2030))
    await db.flush()
    db.add(
        TaxStatusFigure(
            year=2030, filing_status="single", key="standard_deduction", value=Decimal("3")
        )
    )
    await db.commit()

    rows = default_taxes_rows()
    for row in rows:
        if row[1] == "Exemption Credits":
            row[2] = None  # 2023's cell leaves the sheet; 2024 still carries the key
    parsed = parse_taxes(sheets(taxes=rows)["Taxes"])
    report = SheetReport()
    await apply_taxes(db, parsed, report)
    await db.commit()

    counts = report.entities["tax_status_figures"]
    assert (counts.creates, counts.updates, counts.skips, counts.deletes) == (0, 1, 4, 1)
    assert (
        "tax_status_figures[2023/state_exemption_credits]: deleted (cell left sheet)"
        in report.samples
    )
    remaining = {
        (row.year, row.filing_status, row.key): row.value
        for row in (await db.execute(select(TaxStatusFigure))).scalars()
    }
    sheet_value = next(
        item.value
        for item in parsed.inputs
        if (item.year, item.key) == (2023, "standard_deduction")
    )
    assert remaining[(2023, "single", "standard_deduction")] == sheet_value
    assert (2023, "single", "state_exemption_credits") not in remaining
    assert remaining[(2023, "married_joint", "standard_deduction")] == Decimal("2")
    assert remaining[(2030, "single", "standard_deduction")] == Decimal("3")


async def test_apply_espp_lots_and_periods(db):
    from app.importer.apply import apply_espp
    from app.importer.parsers import parse_espp
    from app.models import EsppLot, EsppPeriod

    report = SheetReport()
    await apply_espp(db, parse_espp(sheets()["ESPP"]), report)
    await db.commit()
    assert report.entities["espp_lots"].creates == 2
    assert report.entities["espp_periods"].creates == 2
    lot = (
        await db.execute(select(EsppLot).where(EsppLot.purchase_date == date(2024, 2, 29)))
    ).scalar_one()
    assert lot.subscription_price == Decimal("40.00000")
    assert lot.sold_date is None
    # sold fields are user-owned: set one, re-apply, verify preserved
    lot.sold_date = date(2025, 10, 1)
    lot.sold_price = Decimal("55.00000")
    await db.commit()
    report2 = SheetReport()
    await apply_espp(db, parse_espp(sheets()["ESPP"]), report2)
    await db.commit()
    assert report2.entities["espp_lots"].skips == 2
    refreshed = (
        await db.execute(select(EsppLot).where(EsppLot.purchase_date == date(2024, 2, 29)))
    ).scalar_one()
    assert refreshed.sold_date == date(2025, 10, 1)
    period = (
        await db.execute(select(EsppPeriod).where(EsppPeriod.label == "February 2025 Purchase"))
    ).scalar_one()
    assert period.period_start == date(2024, 9, 1)
    assert period.contribution_pct == Decimal("0.100000000")


async def test_apply_paycheck_derives_effective_date_from_focal(db):
    from app.importer.apply import apply_focal_history, apply_paycheck
    from app.importer.parsers import parse_focal_history, parse_paycheck
    from app.models import CompEvent, PaycheckProfile, Person

    db.add(Person(name="Me", is_primary=True))
    await db.flush()
    wb = sheets()
    report = SheetReport()
    focal = parse_focal_history(wb["Focal History"])
    await apply_focal_history(db, focal, report)
    await apply_paycheck(db, parse_paycheck(wb["Paycheck Modeler"]), focal, report)
    await db.commit()
    assert report.entities["comp_events"].creates == 2
    assert report.entities["paycheck_profiles"].creates == 1
    profile = (await db.execute(select(PaycheckProfile))).scalar_one()
    assert profile.effective_date == date(2024, 1, 1)  # latest focal year with a New Base
    assert profile.annual_salary == Decimal("120000.00")
    assert profile.person_id == (await db.execute(select(Person))).scalar_one().id
    assert profile.pay_periods_per_year == 24
    assert any("effective_date" in w for w in report.warnings)
    events = (await db.execute(select(CompEvent))).scalars().all()
    assert {(e.focal_year, e.new_base is None) for e in events} == {(2024, False), (2025, True)}

    report2 = SheetReport()
    wb2 = sheets()
    focal2 = parse_focal_history(wb2["Focal History"])
    await apply_focal_history(db, focal2, report2)
    await apply_paycheck(db, parse_paycheck(wb2["Paycheck Modeler"]), focal2, report2)
    await db.commit()
    assert report2.entities["paycheck_profiles"].skips == 1
    assert report2.entities["comp_events"].skips == 2


async def test_apply_paycheck_without_focal_new_base_skips(db):
    from app.importer.apply import apply_focal_history, apply_paycheck
    from app.importer.parsers import parse_focal_history, parse_paycheck
    from app.models import PaycheckProfile, Person
    from tests.workbook_builder import default_focal_rows

    # A primary with no profile yet: the only person the date rule is ever asked about.
    db.add(Person(name="Me", is_primary=True))
    await db.flush()
    rows = default_focal_rows()
    rows[2][3] = None  # 2024 loses its New Base -> no derivable effective_date
    wb = sheets(focal=rows)
    report = SheetReport()
    focal = parse_focal_history(wb["Focal History"])
    await apply_focal_history(db, focal, report)
    await apply_paycheck(db, parse_paycheck(wb["Paycheck Modeler"]), focal, report)
    await db.commit()
    assert (await db.execute(select(PaycheckProfile))).scalars().all() == []
    assert any("no focal year" in w.lower() for w in report.warnings)


async def test_apply_paycheck_never_touches_a_partner_profile(db):
    """The paycheck twin of the tax sweep's immunity (audit §9.1, spec §4.1): the workbook
    is ONE person's paycheck, so a partner's profile — even on the very date the sheet
    derives — is invisible to Apply."""
    from app.importer.apply import apply_focal_history, apply_paycheck
    from app.importer.parsers import parse_focal_history, parse_paycheck
    from app.models import PaycheckProfile, Person

    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.flush()
    db.add(
        PaycheckProfile(
            person_id=partner.id,
            effective_date=date(2024, 1, 1),  # the date the sheet derives, on purpose
            annual_salary=Decimal("96000.00"),
            withholding_pct=Decimal("0.220000000"),
        )
    )
    await db.commit()

    wb = sheets()
    report = SheetReport()
    focal = parse_focal_history(wb["Focal History"])
    await apply_focal_history(db, focal, report)
    await apply_paycheck(db, parse_paycheck(wb["Paycheck Modeler"]), focal, report)
    await db.commit()

    # A CREATE on the primary's timeline, not an update of somebody else's row.
    assert report.entities["paycheck_profiles"].creates == 1
    assert report.entities["paycheck_profiles"].updates == 0
    rows = {row.person_id: row for row in (await db.execute(select(PaycheckProfile))).scalars()}
    assert rows[partner.id].annual_salary == Decimal("96000.00")
    assert rows[partner.id].withholding_pct == Decimal("0.220000000")
    assert rows[me.id].annual_salary == Decimal("120000.00")  # the sheet's, on the primary
    assert rows[me.id].effective_date == date(2024, 1, 1)


@pytest.mark.parametrize("kept_date", [date(2023, 1, 1), date(2024, 1, 1)])
async def test_apply_paycheck_keeps_every_profile_the_primary_already_has(db, kept_date):
    """The sheet has no effective date, so it cannot say WHEN its figures took effect
    (2026-12-06 spec §7): a primary person with any profile keeps them all — no create beside
    an older one, no update of one on the very date the sheet derives (2024-01-01) — and is
    told how to record a raise instead."""
    from app.importer.apply import apply_focal_history, apply_paycheck
    from app.importer.parsers import parse_focal_history, parse_paycheck
    from app.models import PaycheckProfile, Person

    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.flush()
    db.add(
        PaycheckProfile(
            person_id=me.id,
            effective_date=kept_date,
            annual_salary=Decimal("105000.00"),
            withholding_pct=Decimal("0.250000000"),
        )
    )
    await db.commit()

    wb = sheets()
    report = SheetReport()
    focal = parse_focal_history(wb["Focal History"])
    await apply_focal_history(db, focal, report)
    await apply_paycheck(db, parse_paycheck(wb["Paycheck Modeler"]), focal, report)
    await db.commit()

    counts = report.entities["paycheck_profiles"]
    assert (counts.creates, counts.updates, counts.skips) == (0, 0, 1)
    [kept] = (await db.execute(select(PaycheckProfile))).scalars().all()
    assert (kept.effective_date, kept.annual_salary, kept.withholding_pct) == (
        kept_date,
        Decimal("105000.00"),
        Decimal("0.250000000"),
    )
    assert report.warnings[-1] == (
        "Paycheck Modeler: kept your paycheck profiles — the sheet has no effective date; "
        "add a new profile dated when a raise took effect"
    )


async def test_apply_focal_history_creates_a_named_review_per_new_year(db):
    """A sheet year without a review is CREATED, named "<year> focal", its stated unvested
    value the sheet's count x price at the cent; a re-apply of the same sheet keeps both rows
    and has nothing to report."""
    from app.importer.apply import apply_focal_history
    from app.importer.parsers import parse_focal_history
    from app.models import CompEvent

    report = SheetReport()
    await apply_focal_history(db, parse_focal_history(sheets()["Focal History"]), report)
    await db.commit()
    assert report.entities["comp_events"].creates == 2
    rows = {row.focal_year: row for row in (await db.execute(select(CompEvent))).scalars()}
    assert {year: row.label for year, row in rows.items()} == {
        2024: "2024 focal",
        2025: "2025 focal",
    }
    # 500 unvested at 89.66 = 44830.00; the 2025 row states neither.
    assert (rows[2024].unvested_value, rows[2025].unvested_value) == (Decimal("44830.00"), None)
    assert (rows[2024].cycle, rows[2024].split_factor) == ("standard", 1)

    again = SheetReport()
    await apply_focal_history(db, parse_focal_history(sheets()["Focal History"]), again)
    await db.commit()
    counts = again.entities["comp_events"]
    assert (counts.creates, counts.updates, counts.skips) == (0, 0, 2)
    assert not [w for w in again.warnings if w.startswith("Focal History")]


async def test_apply_focal_history_keeps_an_existing_review_and_names_what_differs(db):
    """CREATE-ONLY (2026-12-06 spec §7): the dashboard's review holds more than the sheet can
    say — its name, dates, stated totals and linked grants — so a sheet year that already has
    one is skipped, never written over, and the columns the sheet disagrees on are named."""
    from app.importer.apply import apply_focal_history
    from app.importer.parsers import parse_focal_history
    from app.models import CompEvent

    kept = CompEvent(
        label="FY24 Focal",
        focal_year=2024,
        current_base=Decimal("110000.00"),
        new_base=Decimal("125000.00"),  # the sheet says 120000
        unvested_rsus=Decimal("500.0000"),
        unvested_value=Decimal("50000.00"),  # the sheet's 500 x 89.66 is 44830.00
        refresh_rsus=Decimal("100.0000"),
        grant_price=Decimal("90.0000"),
        stated_annual_pay=Decimal("134000.00"),
    )
    db.add(kept)
    await db.commit()

    report = SheetReport()
    await apply_focal_history(db, parse_focal_history(sheets()["Focal History"]), report)
    await db.commit()
    counts = report.entities["comp_events"]
    assert (counts.creates, counts.updates, counts.skips) == (1, 0, 1)  # 2025 is new
    await db.refresh(kept)
    assert (kept.label, kept.new_base, kept.unvested_value, kept.stated_annual_pay) == (
        "FY24 Focal",
        Decimal("125000.00"),
        Decimal("50000.00"),
        Decimal("134000.00"),
    )
    assert report.warnings == [
        "Focal History: kept the dashboard's 2024 review (FY24 Focal); "
        "the sheet differs in New base, Unvested value"
    ]


async def test_apply_focal_history_takes_the_next_free_name(db):
    from app.importer.apply import apply_focal_history
    from app.importer.parsers import parse_focal_history
    from app.models import CompEvent

    # Another year's review already carries the name the sheet's 2024 would take.
    db.add(CompEvent(label="2024 focal", focal_year=2023, current_base=Decimal("100000.00")))
    await db.commit()
    report = SheetReport()
    await apply_focal_history(db, parse_focal_history(sheets()["Focal History"]), report)
    await db.commit()
    labels = {row.focal_year: row.label for row in (await db.execute(select(CompEvent))).scalars()}
    assert labels == {2023: "2024 focal", 2024: "2024 focal (2)", 2025: "2025 focal"}


async def test_apply_espp_warns_on_stale_period_rows(db):
    import datetime as dt

    from app.importer.apply import apply_espp
    from app.importer.parsers import parse_espp
    from tests.workbook_builder import default_espp_rows

    report = SheetReport()
    await apply_espp(db, parse_espp(sheets()["ESPP"]), report)
    await db.commit()  # creates 'February 2025 Purchase' + 'August 2025 Purchase'

    rows = default_espp_rows()
    rows.append(
        [None] * 8 + [dt.datetime(2025, 2, 27), dt.datetime(2026, 2, 27), 80.0, 41.0, 60.0, 35.0]
    )  # new lot advances the derived February label to 2026
    report2 = SheetReport()
    await apply_espp(db, parse_espp(sheets(espp=rows)["ESPP"]), report2)
    await db.commit()
    assert any("February 2025 Purchase" in w and "no longer derived" in w for w in report2.warnings)


async def test_apply_espp_replaces_a_qualifying_date_before_the_first_qualifying_day(db):
    """Rule H (2026-12-06 spec §2): a qualifying disposition is a sale MORE than 2 years
    after the grant date and more than 1 year after the purchase. A sheet date earlier than
    that first qualifying day is replaced by it, and the report names both; a later sheet
    date is kept. The offering is read, never written."""
    from app.importer.apply import apply_espp
    from app.importer.parsers import parse_espp
    from app.models import EsppLot

    # Invented: an offering whose first trading day was Friday, Sep 1, 2023.
    db.add(EsppOffering(offering_start=date(2023, 9, 1), subscription_price=Decimal("40.00")))
    await db.commit()

    report = SheetReport()
    await apply_espp(db, parse_espp(sheets()["ESPP"]), report)
    await db.commit()
    stored = {
        lot.purchase_date: lot.qualifying_date
        for lot in (await db.execute(select(EsppLot))).scalars()
    }
    # Feb 29, 2024: max(anniv(2023-09-01, 2) = 2025-09-01, anniv(2024-02-29, 1) = 2025-02-28)
    # + 1 day = 2025-09-02. The sheet's 2025-09-01 is a day early.
    assert stored[date(2024, 2, 29)] == date(2025, 9, 2)
    # Aug 30, 2024: max(2025-09-01, 2025-08-30) + 1 = 2025-09-02; the sheet's 2026-02-28 is
    # later, so it stays.
    assert stored[date(2024, 8, 30)] == date(2026, 2, 28)
    assert [w for w in report.warnings if "qualifying date" in w] == [
        "ESPP: lot 2024-02-29 qualifying date 2025-09-01 is earlier than its first qualifying "
        "day 2025-09-02 (more than 2 years after the offering's first trading day and more "
        "than 1 year after the purchase) — stored 2025-09-02"
    ]
    assert report.entities["espp_lots"].creates == 2

    # Re-import: the stored date already IS the derived one, so both lots skip.
    report2 = SheetReport()
    await apply_espp(db, parse_espp(sheets()["ESPP"]), report2)
    await db.commit()
    assert report2.entities["espp_lots"].skips == 2
    assert (await db.execute(select(EsppOffering))).scalars().all()[0].subscription_price == (
        Decimal("40.00000")
    )


async def test_apply_espp_keeps_the_sheet_qualifying_date_without_a_covering_offering(db):
    """No stored offering starts on or before the purchase, so there is no grant date to
    derive from: the sheet's date is stored as it is, with no warning."""
    from app.importer.apply import apply_espp
    from app.importer.parsers import parse_espp
    from app.models import EsppLot

    # Invented: an offering that starts AFTER both workbook purchases covers neither.
    db.add(EsppOffering(offering_start=date(2024, 9, 3), subscription_price=Decimal("40.00")))
    await db.commit()

    report = SheetReport()
    await apply_espp(db, parse_espp(sheets()["ESPP"]), report)
    await db.commit()
    lot = (
        await db.execute(select(EsppLot).where(EsppLot.purchase_date == date(2024, 2, 29)))
    ).scalar_one()
    assert lot.qualifying_date == date(2025, 9, 1)  # the sheet's, untouched
    assert not [w for w in report.warnings if "qualifying date" in w]


async def test_reimport_preserves_user_owned_is_component(db):
    from app.importer.cells import CellIssues
    from app.importer.parsers import ParsedAccountColumn, ParsedNetWorth
    from app.importer.report import SheetReport

    db.add(
        Account(
            name="Traditional 401(k)",
            slug="traditional-401-k",
            group="pre_tax",
            sort_order=11,
            is_component=True,
        )
    )
    await db.commit()

    parsed = ParsedNetWorth(
        accounts=[
            ParsedAccountColumn(
                name="Traditional 401(k)", group="pre_tax", sort_order=11, column=11
            )
        ],
        snapshots=[],
        issues=CellIssues(),
    )
    report = SheetReport()
    await apply_net_worth(db, parsed, report)
    await db.commit()

    account = (
        await db.execute(select(Account).where(Account.slug == "traditional-401-k"))
    ).scalar_one()
    assert account.is_component is True  # importer diff-fields are {name, group} only


async def test_fresh_import_flags_known_component_accounts_at_create(db):
    """Fresh DB: the five 401(k) source buckets import flagged, their aggregate does not.

    Without create-time seeding a fresh deploy double-counts them — migration
    f1b36c0cf33c's backfill runs at boot, before the accounts exist to flip.
    """
    from app.importer.apply import COMPONENT_SLUGS_AT_CREATE
    from app.importer.cells import CellIssues, slugify
    from app.importer.parsers import ParsedAccountColumn, ParsedNetWorth

    sheet_names = [
        "Employer Match 401(k)",
        "Reverse Rollover 401(k)",
        "Traditional 401(k)",
        "Roth Basic 401(k)",
        "After-Tax 401(k)",
    ]
    # Pin the sheet-name -> slug -> constant chain: slugify() drift would silently
    # un-flag every bucket on the next fresh import.
    assert {slugify(name) for name in sheet_names} == COMPONENT_SLUGS_AT_CREATE

    parsed = ParsedNetWorth(
        accounts=[
            *(
                ParsedAccountColumn(name=name, group="pre_tax", sort_order=i, column=i)
                for i, name in enumerate(sheet_names, start=3)
            ),
            ParsedAccountColumn(
                name="Fidelity Traditional 401(k)", group="pre_tax", sort_order=9, column=9
            ),
            ParsedAccountColumn(
                name="Fidelity Roth 401(k)", group="post_tax", sort_order=10, column=10
            ),
        ],
        snapshots=[],
        issues=CellIssues(),
    )
    report = SheetReport()
    await apply_net_worth(db, parsed, report)
    await db.commit()

    accounts = {a.slug: a for a in (await db.execute(select(Account))).scalars()}
    for slug in COMPONENT_SLUGS_AT_CREATE:
        assert accounts[slug].is_component is True, slug
    # The aggregate stays counted — only its source buckets fold in — and each component
    # links to its aggregate even though the sheet creates the aggregate LAST.
    assert accounts["fidelity-traditional-401-k"].is_component is False
    trad_id = accounts["fidelity-traditional-401-k"].id
    roth_id = accounts["fidelity-roth-401-k"].id
    assert accounts["employer-match-401-k"].parent_account_id == trad_id
    assert accounts["reverse-rollover-401-k"].parent_account_id == trad_id
    assert accounts["traditional-401-k"].parent_account_id == trad_id
    assert accounts["roth-basic-401-k"].parent_account_id == roth_id
    assert accounts["after-tax-401-k"].parent_account_id == roth_id
    assert accounts["fidelity-traditional-401-k"].parent_account_id is None
    assert any("employer-match-401-k]: created (pre_tax, component)" in s for s in report.samples)


async def test_component_without_aggregate_in_sheet_gets_no_parent(db):
    """A known component whose aggregate column is absent still imports flagged,
    with the parent link simply unset — never an error."""
    from app.importer.cells import CellIssues
    from app.importer.parsers import ParsedAccountColumn, ParsedNetWorth

    parsed = ParsedNetWorth(
        accounts=[
            ParsedAccountColumn(name="After-Tax 401(k)", group="post_tax", sort_order=3, column=3)
        ],
        snapshots=[],
        issues=CellIssues(),
    )
    report = SheetReport()
    await apply_net_worth(db, parsed, report)
    await db.commit()

    account = (
        await db.execute(select(Account).where(Account.slug == "after-tax-401-k"))
    ).scalar_one()
    assert account.is_component is True
    assert account.parent_account_id is None


async def test_apply_portfolio_history_creates_then_skips(db):
    parsed = parse_portfolio(sheets()["Portfolio"])
    report = SheetReport()
    await apply_portfolio_history(db, parsed, report)
    await db.commit()
    assert report.entities["portfolio_value_history"].creates == 3

    rows = (
        (
            await db.execute(
                select(PortfolioValueHistory).order_by(PortfolioValueHistory.snapshot_date)
            )
        )
        .scalars()
        .all()
    )
    assert [r.snapshot_date for r in rows] == [
        date(2023, 10, 23),
        date(2023, 10, 30),
        date(2023, 11, 6),
    ]
    assert rows[1].market_value == Decimal("53413.36")
    assert rows[1].sp500_value == Decimal("53001.35")
    assert rows[1].cost_basis == Decimal("55212.09")

    # Idempotent second pass: same workbook -> all skips, nothing rewritten
    report2 = SheetReport()
    await apply_portfolio_history(db, parse_portfolio(sheets()["Portfolio"]), report2)
    await db.commit()
    counts = report2.entities["portfolio_value_history"]
    assert (counts.creates, counts.updates, counts.skips) == (0, 0, 3)


async def test_apply_portfolio_history_diff_updates_changed_values(db):
    parsed = parse_portfolio(sheets()["Portfolio"])
    await apply_portfolio_history(db, parsed, SheetReport())
    await db.commit()

    rows = default_portfolio_rows()
    rows[3][28] = 99999.99  # r4 col AC: revised market value for 2023-10-30
    changed = parse_portfolio(load_readonly(build_workbook(portfolio=rows))["Portfolio"])
    report = SheetReport()
    await apply_portfolio_history(db, changed, report)
    await db.commit()

    counts = report.entities["portfolio_value_history"]
    assert (counts.creates, counts.updates, counts.skips) == (0, 1, 2)
    assert any("portfolio_value_history[2023-10-30]" in s for s in report.samples)
    row = (
        await db.execute(
            select(PortfolioValueHistory).where(
                PortfolioValueHistory.snapshot_date == date(2023, 10, 30)
            )
        )
    ).scalar_one()
    assert row.market_value == Decimal("99999.99")


async def test_apply_portfolio_history_reupload_overrides_live_rows(db):
    """THE OVERRIDE CONTRACT (user directive 2026-08-21): the workbook owns the series up
    to its last row — a live row at a sheet date is overwritten with the sheet's values,
    live rows at dates the sheet never had (including strays from the daily-append era)
    are deleted, and rows past the sheet's last date survive as the live continuation the
    sheet hasn't caught up to yet."""
    # Sheet series: 2023-10-23 / 10-30 / 11-06. Seed a live row AT the sheet's last
    # Monday with drifted values, one stray mid-week row inside the covered range, and
    # one live Monday row beyond it.
    db.add_all(
        [
            PortfolioValueHistory(
                snapshot_date=date(2023, 11, 1),  # a Wednesday the sheet never had
                market_value=Decimal("60000.00"),
                cost_basis=Decimal("55000.00"),
                sp500_value=Decimal("53100.00"),
            ),
            PortfolioValueHistory(
                snapshot_date=date(2023, 11, 6),  # the sheet's last Monday, live-written
                market_value=Decimal("63000.00"),
                cost_basis=Decimal("62000.00"),
                sp500_value=Decimal("55000.00"),
            ),
            PortfolioValueHistory(
                snapshot_date=date(2023, 11, 13),  # the Monday after the sheet's last row
                market_value=Decimal("61000.00"),
                cost_basis=Decimal("55000.00"),
                sp500_value=Decimal("53200.00"),
            ),
        ]
    )
    await db.commit()

    report = SheetReport()
    await apply_portfolio_history(db, parse_portfolio(sheets()["Portfolio"]), report)
    await db.commit()

    counts = report.entities["portfolio_value_history"]
    assert (counts.creates, counts.updates, counts.deletes) == (2, 1, 1)
    assert any("portfolio_value_history[2023-11-01]: deleted" in s for s in report.samples)
    rows = (
        (
            await db.execute(
                select(PortfolioValueHistory).order_by(PortfolioValueHistory.snapshot_date)
            )
        )
        .scalars()
        .all()
    )
    assert [r.snapshot_date for r in rows] == [
        date(2023, 10, 23),
        date(2023, 10, 30),
        date(2023, 11, 6),
        date(2023, 11, 13),
    ]
    # The sheet's numbers stand at the shared date — the live row's drift is gone.
    assert rows[2].market_value == Decimal("63577.56")
    assert rows[2].cost_basis == Decimal("62399.04")
    assert rows[2].sp500_value == Decimal("55548.29")


async def test_apply_portfolio_history_empty_sheet_deletes_nothing(db):
    """Hollow history columns parse to an empty series — that must read as 'nothing to
    say', never as 'wipe the table'."""
    from app.importer.cells import CellIssues
    from app.importer.parsers import ParsedPortfolio

    db.add(
        PortfolioValueHistory(
            snapshot_date=date(2023, 11, 13),
            market_value=Decimal("61000.00"),
            cost_basis=Decimal("55000.00"),
            sp500_value=Decimal("53200.00"),
        )
    )
    await db.commit()

    report = SheetReport()
    await apply_portfolio_history(db, ParsedPortfolio(history=[], issues=CellIssues()), report)
    await db.commit()

    counts = report.entities["portfolio_value_history"]
    assert (counts.creates, counts.updates, counts.deletes) == (0, 0, 0)
    assert (await db.execute(select(PortfolioValueHistory))).scalar_one() is not None


async def test_importer_never_writes_dividends(db):
    """THE OWNERSHIP CONTRACT (user decision 2026-08-20): the dashboard is the system of
    record for dividends — a re-import must not create, update, or delete ANY
    dividend_payments row, manual or auto. If a future importer change touches
    dividends, this is the test that must be argued with."""
    wb = sheets()
    report = SheetReport()
    by_name = await apply_reference_data(db, parse_reference_data(wb["ReferenceData"]), report)
    await apply_positions(db, parse_positions(wb["Positions"]), by_name, report)
    await apply_net_worth(db, parse_net_worth(wb["Net Worth"]), report)
    await apply_spending(db, parse_spending(wb["Spending"]), report)
    await apply_portfolio_history(db, parse_portfolio(wb["Portfolio"]), report)
    await db.commit()

    sec = (await db.execute(select(Security).order_by(Security.id))).scalars().first()
    # The row apply_positions already minted for the sheet's label — NOT the acct() factory,
    # which would mint a second row and collide on the unique label (its docstring's rule).
    rh_taxable = (
        await db.execute(select(PortfolioAccount).where(PortfolioAccount.label == "RH Taxable"))
    ).scalar_one()
    manual = DividendPayment(security_id=sec.id, pay_date=date(2026, 5, 1), amount=Decimal("12.34"))
    auto = DividendPayment(
        security_id=sec.id,
        portfolio_account=rh_taxable,
        pay_date=date(2026, 6, 19),
        amount=Decimal("8.20"),
        source="auto",
        ex_date=date(2026, 6, 19),
        per_share=Decimal("0.820000"),
        shares_held=Decimal("10.000000"),
    )
    db.add_all([manual, auto])
    await db.commit()
    before = {
        row.id: (row.source, row.account, row.pay_date, row.amount, row.ex_date)
        for row in (await db.execute(select(DividendPayment))).scalars()
    }
    assert len(before) == 2

    wb2 = sheets()
    report2 = SheetReport()
    by_name2 = await apply_reference_data(db, parse_reference_data(wb2["ReferenceData"]), report2)
    await apply_positions(db, parse_positions(wb2["Positions"]), by_name2, report2)
    await apply_net_worth(db, parse_net_worth(wb2["Net Worth"]), report2)
    await apply_spending(db, parse_spending(wb2["Spending"]), report2)
    await apply_portfolio_history(db, parse_portfolio(wb2["Portfolio"]), report2)
    await db.commit()

    after = {
        row.id: (row.source, row.account, row.pay_date, row.amount, row.ex_date)
        for row in (
            await db.execute(select(DividendPayment).execution_options(populate_existing=True))
        ).scalars()
    }
    assert after == before
    assert "dividend_payments" not in report2.entities


def grant_row(row: RsuGrant) -> tuple:
    """EVERY stored column, so "byte-identical" below is literally what the assert compares —
    and a column added to the model later is covered without anyone editing this pin."""
    return tuple(getattr(row, column.key) for column in RsuGrant.__table__.columns)


async def test_importer_never_writes_rsu_grants(db):
    """Same ownership contract for equity grants (2026-08-21 spec): rsu_grants is
    dashboard-only, so a re-import must leave it byte-identical. Runs the whole orchestrator
    rather than the dividends pin's applier subset — the sheets that could plausibly reach a
    comp table (ESPP, Paycheck Modeler, Focal History) only run under run_import."""
    from app.importer.service import run_import

    db.add(
        RsuGrant(
            kind="refresh",
            label="2025 focal",
            focal_year=2025,
            shares=480,
            grant_price=Decimal("121.5000"),
            first_vest_date=date(2025, 6, 18),
            cliff_pct=Decimal("0.0625"),
            notes="pre-import row",
        )
    )
    await db.commit()
    before = {row.id: grant_row(row) for row in (await db.execute(select(RsuGrant))).scalars()}
    assert len(before) == 1

    report = await run_import(build_workbook(), db, dry_run=False)
    assert report.applied is True  # a blocked import would pin nothing

    # populate_existing, or the identity map would hand back the pre-import objects and this
    # would pass even if the import had rewritten every column (the dividends pin's note).
    after = {
        row.id: grant_row(row)
        for row in (
            await db.execute(select(RsuGrant).execution_options(populate_existing=True))
        ).scalars()
    }
    assert after == before
    assert all("rsu_grants" not in sheet.entities for sheet in report.sheets.values())


def offering_row(row: EsppOffering) -> tuple:
    """EVERY stored column, as grant_row above — an offerings column added later is
    covered by the pin below without anyone editing it."""
    return tuple(getattr(row, column.key) for column in EsppOffering.__table__.columns)


async def test_importer_never_writes_espp_offerings(db):
    """espp_offerings is dashboard-only (2026-08-23 spec §2.1, the rsu_grants posture):
    the workbook has no offerings concept, so an import must neither create, update nor
    delete a row."""
    from app.importer.service import run_import

    db.add(EsppOffering(offering_start=date(2023, 9, 1), subscription_price=Decimal("48.509")))
    await db.commit()
    before = {
        row.id: offering_row(row) for row in (await db.execute(select(EsppOffering))).scalars()
    }
    assert len(before) == 1

    for _ in range(2):
        report = await run_import(build_workbook(), db, dry_run=False)
        assert report.applied is True  # a blocked import would pin nothing

    # populate_existing, or the identity map would hand back the pre-import objects and this
    # would pass even if the import had rewritten every column (the dividends pin's note).
    after = {
        row.id: offering_row(row)
        for row in (
            await db.execute(select(EsppOffering).execution_options(populate_existing=True))
        ).scalars()
    }
    assert after == before
    assert all("espp_offerings" not in sheet.entities for sheet in report.sheets.values())


def budget_row(row: CategoryBudget) -> tuple:
    """EVERY stored column, as grant_row above — a budgets column added later is covered
    by the pin below without anyone editing it."""
    return tuple(getattr(row, column.key) for column in CategoryBudget.__table__.columns)


async def test_importer_never_writes_category_budgets(db):
    """category_budgets is dashboard-only (2026-08-24 spec §2, the rsu_grants posture):
    the workbook has no budgets concept, so a re-import must neither create, update nor
    delete a row — even while it UPDATES the very category the budget hangs off."""
    from app.importer.service import run_import

    # Slug "food" matches the workbook's Food column, and the name "FOOD" does NOT match:
    # the import diff-updates the category row itself (its name — sort_order is no longer
    # the importer's since 2026-09-23), which makes the pin sharp — the parent table moves,
    # the budgets table must not (categories are upserted by slug, never deleted, so the
    # CASCADE can't fire through an import).
    cat = SpendingCategory(name="FOOD", slug="food", sort_order=99)
    db.add(cat)
    await db.flush()
    db.add(
        CategoryBudget(
            category_id=cat.id, effective_month=date(2026, 1, 1), amount=Decimal("400.00")
        )
    )
    db.add(CategoryBudget(category_id=cat.id, effective_month=date(2026, 6, 1), amount=None))
    await db.commit()
    before = {
        row.id: budget_row(row) for row in (await db.execute(select(CategoryBudget))).scalars()
    }
    assert len(before) == 2

    for _ in range(2):
        report = await run_import(build_workbook(), db, dry_run=False)
        assert report.applied is True  # a blocked import would pin nothing

    # populate_existing, or the identity map would hand back the pre-import objects and
    # this would pass even if the import had rewritten every column (the dividends pin's
    # note).
    after = {
        row.id: budget_row(row)
        for row in (
            await db.execute(select(CategoryBudget).execution_options(populate_existing=True))
        ).scalars()
    }
    assert after == before
    assert all("category_budgets" not in sheet.entities for sheet in report.sheets.values())


def custom_event_row(row: CustomEvent) -> tuple:
    """EVERY stored column, as grant_row above — a column added later is covered by the
    pin below without anyone editing it."""
    return tuple(getattr(row, column.key) for column in CustomEvent.__table__.columns)


async def test_importer_never_writes_custom_events(db):
    """custom_events is dashboard-only (2026-08-24 financial-calendar spec §9.3, the
    rsu_grants posture): no sheet maps to user-entered calendar events, so a re-import
    must neither create, update nor delete a row."""
    from app.importer.service import run_import

    db.add(CustomEvent(event_date=date(2026, 9, 12), label="pre-import", detail="kept"))
    await db.commit()
    before = {
        row.id: custom_event_row(row) for row in (await db.execute(select(CustomEvent))).scalars()
    }
    assert len(before) == 1

    for _ in range(2):
        report = await run_import(build_workbook(), db, dry_run=False)
        assert report.applied is True  # a blocked import would pin nothing

    # populate_existing, or the identity map would hand back the pre-import objects and
    # this would pass even if the import had rewritten every column (the dividends pin's
    # note).
    after = {
        row.id: custom_event_row(row)
        for row in (
            await db.execute(select(CustomEvent).execution_options(populate_existing=True))
        ).scalars()
    }
    assert after == before
    assert all("custom_events" not in sheet.entities for sheet in report.sheets.values())


def credit_card_rows(model):
    """Column-reflection snapshots, as grant_row above — a column added to any
    credit-card table later is covered without anyone editing this pin."""

    def snapshot(rows):
        return {row.id: tuple(getattr(row, c.key) for c in model.__table__.columns) for row in rows}

    return snapshot


async def test_importer_never_writes_credit_card_tables(db):
    """All five credit-card tables are dashboard-only (2026-08-25 spec §2, the
    rsu_grants posture): the workbook's Credit Card Matrix sheet is reference material,
    never a source — a re-import must not create, update or delete a row in any of
    them, even while it diff-updates the spending category a reward category maps to."""
    from app.importer.service import run_import

    # Map onto a category the workbook WILL diff-update (the budgets pin's trick):
    # slug "food" matches the workbook's Food column, the name "FOOD" does not.
    spending = SpendingCategory(name="FOOD", slug="food", sort_order=99)
    db.add(spending)
    await db.flush()
    card = CreditCard(
        name="Venture X",
        slug="venture-x",
        annual_fee=Decimal("395.00"),
        rewards_currency="miles",
        point_value_cents=Decimal("1.7"),
    )
    db.add(card)
    await db.flush()
    category = RewardCategory(
        name="Dining", slug="dining", spending_category_id=spending.id, pinned_card_id=card.id
    )
    db.add(category)
    await db.flush()
    db.add(CardCredit(card_id=card.id, label="Travel credit", annual_value=Decimal("300")))
    db.add(RewardRate(card_id=card.id, category_id=category.id, multiplier=Decimal("2")))
    db.add(
        CreditLimitEvent(
            card_id=card.id, effective_date=date(2023, 5, 12), limit_amount=Decimal("20000")
        )
    )
    await db.commit()

    models = [CreditCard, CardCredit, RewardCategory, RewardRate, CreditLimitEvent]
    before = {}
    for model in models:
        rows = (await db.execute(select(model))).scalars().all()
        before[model.__tablename__] = credit_card_rows(model)(rows)
    assert all(len(snap) == 1 for snap in before.values())  # a pin over nothing pins nothing

    for _ in range(2):
        report = await run_import(build_workbook(), db, dry_run=False)
        assert report.applied is True  # a blocked import would pin nothing

    # populate_existing, or the identity map would hand back the pre-import objects and
    # this would pass even if the import had rewritten every column (the dividends pin's
    # note).
    after = {}
    for model in models:
        rows = (
            (await db.execute(select(model).execution_options(populate_existing=True)))
            .scalars()
            .all()
        )
        after[model.__tablename__] = credit_card_rows(model)(rows)
    assert after == before
    assert all(table not in sheet.entities for sheet in report.sheets.values() for table in after)


def contribution_limit_row(row: ContributionLimit) -> tuple:
    """EVERY stored column, as grant_row above — a column added later is covered by the
    pin below without anyone editing it."""
    return tuple(getattr(row, column.key) for column in ContributionLimit.__table__.columns)


async def test_importer_never_writes_contribution_limits(db):
    """contribution_limits is dashboard-only (2026-08-27 spec §3 item 3, the custom_events
    posture): no sheet carries IRS caps, so a re-import must neither create, update nor
    delete a row."""
    from app.importer.service import run_import

    db.add(ContributionLimit(year=2026, key="limit_401k_elective", value=Decimal("24500.00")))
    await db.commit()
    before = {
        row.id: contribution_limit_row(row)
        for row in (await db.execute(select(ContributionLimit))).scalars()
    }
    assert len(before) == 1  # a pin over nothing pins nothing

    for _ in range(2):
        report = await run_import(build_workbook(), db, dry_run=False)
        assert report.applied is True  # a blocked import would pin nothing

    # populate_existing, or the identity map would hand back the pre-import objects and
    # this would pass even if the import had rewritten every column (the dividends pin's
    # note).
    after = {
        row.id: contribution_limit_row(row)
        for row in (
            await db.execute(select(ContributionLimit).execution_options(populate_existing=True))
        ).scalars()
    }
    assert after == before
    assert all("contribution_limits" not in sheet.entities for sheet in report.sheets.values())


def dividend_event_row(row: SecurityDividendEvent) -> tuple:
    """EVERY stored column, as grant_row above — a column added later is covered by the
    pin below without anyone editing it."""
    return tuple(getattr(row, column.key) for column in SecurityDividendEvent.__table__.columns)


async def test_importer_never_writes_dividend_events_or_clears_the_sync_marker(db):
    """security_dividend_events is dashboard-only (2026-08-28 spec, the custom_events
    posture): the workbook carries no dividend HISTORY, so a re-import must neither
    create, update nor delete a row. The sharper half is the marker: the import
    diff-updates the very security these rows hang off, and clearing
    dividend_events_floor would re-arm the deep fetch on every refresh forever. (The
    import DOES legitimately re-arm it by extending portfolio_value_history backward —
    that is the floor comparison's job, not a column write, and is pinned in
    test_dividend_events.)"""
    from app.importer.service import run_import

    # A name the workbook WILL diff-update (the budgets pin's trick), so the parent row
    # provably moves while the annotations and the marker stand still.
    sec = Security(ticker="ACME", name="Stale Name", industry="ETF", holding_type="etf")
    sec.dividend_events_floor = date(2023, 10, 23)
    db.add(sec)
    await db.flush()
    db.add_all(
        [
            SecurityDividendEvent(
                security_id=sec.id, ex_date=date(2024, 3, 15), per_share=Decimal("1.710000")
            ),
            SecurityDividendEvent(
                security_id=sec.id, ex_date=date(2024, 6, 14), per_share=Decimal("1.750000")
            ),
        ]
    )
    await db.commit()
    before = {
        row.id: dividend_event_row(row)
        for row in (await db.execute(select(SecurityDividendEvent))).scalars()
    }
    assert len(before) == 2  # a pin over nothing pins nothing

    for _ in range(2):
        report = await run_import(build_workbook(), db, dry_run=False)
        assert report.applied is True  # a blocked import would pin nothing

    # populate_existing, or the identity map would hand back the pre-import objects and
    # this would pass even if the import had rewritten every column (the dividends pin's
    # note).
    after = {
        row.id: dividend_event_row(row)
        for row in (
            await db.execute(
                select(SecurityDividendEvent).execution_options(populate_existing=True)
            )
        ).scalars()
    }
    assert after == before
    assert all("security_dividend_events" not in sheet.entities for sheet in report.sheets.values())
    refreshed = (
        await db.execute(
            select(Security)
            .where(Security.ticker == "ACME")
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    assert refreshed.name == "Acme ETF"  # the import DID move the parent row…
    assert refreshed.dividend_events_floor == date(2023, 10, 23)  # …and left the marker


def override_row(row: CalendarEventOverride) -> tuple:
    return tuple(getattr(row, column.key) for column in CalendarEventOverride.__table__.columns)


async def test_importer_never_writes_calendar_event_overrides(db):
    """calendar_event_overrides is dashboard-only (2026-09-03 calendar spec §13, the
    custom_events posture): a re-import must neither create, update nor delete a row."""
    from app.importer.service import run_import

    db.add(CalendarEventOverride(event_key="tax:2026-q3:2026-09-15", hidden=True, note="kept"))
    await db.commit()
    before = {
        row.id: override_row(row)
        for row in (await db.execute(select(CalendarEventOverride))).scalars()
    }
    assert len(before) == 1
    for _ in range(2):
        report = await run_import(build_workbook(), db, dry_run=False)
        assert report.applied is True
    after = {
        row.id: override_row(row)
        for row in (
            await db.execute(
                select(CalendarEventOverride).execution_options(populate_existing=True)
            )
        ).scalars()
    }
    assert after == before
    assert all("calendar_event_overrides" not in sheet.entities for sheet in report.sheets.values())


async def test_importer_never_writes_calendar_feed_tokens(db):
    """calendar_feed_tokens is dashboard-only (2026-09-03 calendar spec §11): same pin."""
    from app.importer.service import run_import

    user = User(email="pin@example.com", password_hash=hash_password("correct-horse"))
    db.add(user)
    await db.flush()
    db.add(CalendarFeedToken(user_id=user.id, token_hash="b" * 64, label="phone"))
    await db.commit()
    before = {
        row.id: (row.user_id, row.token_hash, row.label, row.created_at, row.last_used_at)
        for row in (await db.execute(select(CalendarFeedToken))).scalars()
    }
    for _ in range(2):
        report = await run_import(build_workbook(), db, dry_run=False)
        assert report.applied is True
    after = {
        row.id: (row.user_id, row.token_hash, row.label, row.created_at, row.last_used_at)
        for row in (
            await db.execute(select(CalendarFeedToken).execution_options(populate_existing=True))
        ).scalars()
    }
    assert after == before
    assert all("calendar_feed_tokens" not in sheet.entities for sheet in report.sheets.values())


async def test_importer_sweep_leaves_person_rows_alone(db):
    """A per-worker table that carries a PERSON is dashboard data the workbook has never
    heard of (2026-09-11 spec §2.3). It shares its (year, jurisdiction, index) with the
    default row the sheet does own, so a query that does not filter `person_id IS NULL`
    would diff the sheet's rate against the wrong row and rewrite it."""
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import Person, TaxBracket

    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.commit()

    report = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report)
    await db.commit()
    assert report.entities["tax_brackets"].creates == 14

    sheet_row = ((await db.execute(select(TaxBracket).order_by(TaxBracket.id))).scalars().all())[0]
    db.add(
        TaxBracket(
            year=sheet_row.year,
            jurisdiction=sheet_row.jurisdiction,
            filing_status="single",
            person_id=me.id,
            bracket_index=sheet_row.bracket_index,
            rate=sheet_row.rate + Decimal("0.0100"),
            threshold=sheet_row.threshold,
        )
    )
    await db.commit()

    report2 = SheetReport()
    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), report2)
    await db.commit()

    assert report2.entities["tax_brackets"].skips == 14
    assert report2.entities["tax_brackets"].updates == 0
    assert report2.entities["tax_brackets"].deletes == 0
    survivor = (
        await db.execute(select(TaxBracket).where(TaxBracket.person_id == me.id))
    ).scalar_one()
    assert survivor.rate == sheet_row.rate + Decimal("0.0100")


# --- K5 (2026-09-23 spec): recorded dates on re-import ---


def net_worth_row(month: datetime, recorded: datetime | None, checking: float) -> list:
    """One Net Worth data row in the default sheet's column layout."""
    return [month, recorded, checking, 0, 50.0, 0, 25.0, 0, checking + 25.0, 0]


async def import_net_worth(db, rows) -> SheetReport:
    report = SheetReport()
    await apply_net_worth(db, parse_net_worth(sheets(net_worth=rows)["Net Worth"]), report)
    await db.commit()
    return report


async def snapshot_on(db, month: date) -> NetWorthSnapshot:
    return (
        await db.execute(select(NetWorthSnapshot).where(NetWorthSnapshot.month == month))
    ).scalar_one()


async def test_a_re_import_keeps_a_final_snapshot_s_date_and_warns(db):
    await import_net_worth(db, default_net_worth_rows())
    rows = default_net_worth_rows()
    rows[2][1] = datetime(2024, 1, 9)  # January's column B moved
    report = await import_net_worth(db, rows)
    assert (await snapshot_on(db, date(2024, 1, 1))).recorded_on == date(2024, 1, 5)
    assert (
        "Net Worth: Jan 2024 is stored as recorded on 2024-01-05; the sheet says 2024-01-09 — "
        "the stored date is kept." in report.warnings
    )
    assert report.entities["net_worth_snapshots"].updates == 0


async def test_a_blank_column_b_leaves_a_stored_date_alone(db):
    await import_net_worth(db, default_net_worth_rows())
    rows = default_net_worth_rows()
    rows[2][1] = None
    report = await import_net_worth(db, rows)
    assert (await snapshot_on(db, date(2024, 1, 1))).recorded_on == date(2024, 1, 5)
    assert not any("Jan 2024" in warning for warning in report.warnings)


async def test_a_new_row_dated_before_its_month_imports_provisional_and_warns(db):
    header = default_net_worth_rows()[:2]
    report = await import_net_worth(
        db, header + [net_worth_row(datetime(2026, 10, 1), datetime(2026, 9, 22), 100.0)]
    )
    assert (await snapshot_on(db, date(2026, 10, 1))).recorded_on == date(2026, 9, 22)
    assert (
        "Net Worth: Oct 2026 is dated 2026-09-22, before its month — it imports as provisional "
        "Oct 1 balances." in report.warnings
    )


async def test_a_re_import_on_or_after_the_1st_that_changes_a_provisional_snapshot_finalizes_it(
    db, monkeypatch
):
    header = default_net_worth_rows()[:2]
    early = net_worth_row(datetime(2026, 10, 1), datetime(2026, 9, 22), 100.0)
    await import_net_worth(db, header + [early])
    monkeypatch.setattr(clock, "product_today", lambda: date(2026, 10, 3))
    changed = net_worth_row(datetime(2026, 10, 1), datetime(2026, 9, 22), 150.0)
    report = await import_net_worth(db, header + [changed])
    assert (await snapshot_on(db, date(2026, 10, 1))).recorded_on == date(2026, 10, 3)
    assert report.entities["net_worth_snapshots"].updates == 1
    assert any("recorded_on 2026-09-22 -> 2026-10-03" in sample for sample in report.samples)


async def test_one_that_changes_nothing_leaves_it_provisional(db, monkeypatch):
    header = default_net_worth_rows()[:2]
    await import_net_worth(
        db, header + [net_worth_row(datetime(2026, 10, 1), datetime(2026, 9, 22), 100.0)]
    )
    monkeypatch.setattr(clock, "product_today", lambda: date(2026, 10, 3))
    report = await import_net_worth(
        db, header + [net_worth_row(datetime(2026, 10, 1), datetime(2026, 10, 2), 100.0)]
    )
    assert (await snapshot_on(db, date(2026, 10, 1))).recorded_on == date(2026, 9, 22)
    assert report.entities["net_worth_snapshots"].skips == 1
    assert (
        "Net Worth: Oct 2026 is stored as recorded on 2026-09-22; the sheet says 2026-10-02 — "
        "the stored date is kept." in report.warnings
    )


async def test_before_its_1st_a_changing_import_restamps_it_still_provisional(db, monkeypatch):
    header = default_net_worth_rows()[:2]
    await import_net_worth(
        db, header + [net_worth_row(datetime(2026, 10, 1), datetime(2026, 9, 22), 100.0)]
    )
    monkeypatch.setattr(clock, "product_today", lambda: date(2026, 9, 25))
    await import_net_worth(
        db, header + [net_worth_row(datetime(2026, 10, 1), datetime(2026, 9, 22), 120.0)]
    )
    assert (await snapshot_on(db, date(2026, 10, 1))).recorded_on == date(2026, 9, 25)


async def test_a_final_snapshot_with_no_stored_date_keeps_it_blank(db):
    header = default_net_worth_rows()[:2]
    await import_net_worth(db, header + [net_worth_row(datetime(2024, 5, 1), None, 100.0)])
    report = await import_net_worth(
        db, header + [net_worth_row(datetime(2024, 5, 1), datetime(2024, 5, 3), 100.0)]
    )
    assert (await snapshot_on(db, date(2024, 5, 1))).recorded_on is None
    assert (
        "Net Worth: May 2024 is stored with no recorded date; the sheet says 2024-05-03 — "
        "the stored date is kept." in report.warnings
    )


def one_espp_lot(purchase_date: date, qualifying_date: date):
    """A parsed ESPP sheet of one invented lot: 100 shares at 40.00, an FMV of 52.30."""
    from app.importer.cells import CellIssues
    from app.importer.parsers import ParsedEspp, ParsedEsppLot

    lot = ParsedEsppLot(
        purchase_date=purchase_date,
        qualifying_date=qualifying_date,
        shares=Decimal("100"),
        subscription_price=Decimal("40.00"),
        purchase_fmv=Decimal("52.30"),
        purchase_price=Decimal("34.00"),
    )
    return ParsedEspp(lots=[lot], periods=[], issues=CellIssues())


async def test_apply_espp_counts_the_qualifying_date_from_the_offerings_first_trading_day(db):
    """Rule A: the grant date is the offering's first trading day. An offering stored on a
    Sunday whose closes show the first trading day two days later derives from that day."""
    from app.importer.apply import apply_espp
    from app.models import EsppLot
    from tests.espp_factories import seed_acme

    # Invented: stored Sun Sep 1, 2030; Fri Aug 30 and Tue Sep 3 closed (Labor Day Mon 2).
    await seed_acme(db, closes={"2030-08-30": "39.5000", "2030-09-03": "40.0000"})
    db.add(EsppOffering(offering_start=date(2030, 9, 1), subscription_price=Decimal("40.00")))
    await db.commit()
    report = SheetReport()
    # Sep 2, 2032: two years from the stored Sunday, plus a day.
    await apply_espp(db, one_espp_lot(date(2031, 8, 29), date(2032, 9, 2)), report)
    await db.commit()
    stored = (await db.execute(select(EsppLot))).scalar_one()
    # max(anniv(2030-09-03, 2), anniv(2031-08-29, 1)) + 1 day = 2032-09-04.
    assert stored.qualifying_date == date(2032, 9, 4)
    assert [w for w in report.warnings if "qualifying date" in w] == [
        "ESPP: lot 2031-08-29 qualifying date 2032-09-02 is earlier than its first qualifying "
        "day 2032-09-04 (more than 2 years after the offering's first trading day and more "
        "than 1 year after the purchase) — stored 2032-09-04"
    ]


async def test_apply_espp_floors_the_qualifying_date_a_year_after_the_purchase(db):
    """Rule H's purchase leg needs no offering: a sheet date on the purchase's first
    anniversary is not MORE than 1 year after it, so the day after is stored."""
    from app.importer.apply import apply_espp
    from app.models import EsppLot

    report = SheetReport()
    await apply_espp(db, one_espp_lot(date(2031, 8, 29), date(2032, 8, 29)), report)
    await db.commit()
    stored = (await db.execute(select(EsppLot))).scalar_one()
    assert stored.qualifying_date == date(2032, 8, 30)
    assert [w for w in report.warnings if "qualifying date" in w] == [
        "ESPP: lot 2031-08-29 qualifying date 2032-08-29 is earlier than its earliest "
        "qualifying day 2032-08-30 (more than 1 year after the purchase) — stored 2032-08-30"
    ]


async def test_apply_espp_keeps_the_sheet_date_where_the_rules_anniversaries_do_not_exist(db):
    """A typo'd purchase year at the end of the calendar has no first anniversary to floor
    the qualifying date at: the sheet's date is stored as it is, never a crash."""
    from app.importer.apply import apply_espp
    from app.models import EsppLot

    report = SheetReport()
    await apply_espp(db, one_espp_lot(date.max.replace(month=1, day=1), date.max), report)
    await db.commit()
    stored = (await db.execute(select(EsppLot))).scalar_one()
    assert stored.qualifying_date == date.max
    assert not [w for w in report.warnings if "qualifying date" in w]
