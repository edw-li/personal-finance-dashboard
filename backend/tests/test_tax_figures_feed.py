"""The engine feed reads the per-status figures (2026-12-07 filing-status spec §8). The
year's OWN status' figures are merged into the household dict where the three input rows
used to sit, so the Summary, the trend feed, the what-if and the withholding card price a
year as they did before the figures moved. Invented figures over flat tables: every expected
number is one product."""

import pytest

from app.api import taxes as taxes_api
from app.seed import seed_tax_definitions
from app.services.money_flow import NO_INPUTS_REASON, NO_INPUTS_WARNING
from tests.ordering_helpers import recorded_sql
from tests.status_figures import (
    FLAT_TABLES,
    JOINT_FIGURES,
    SINGLE_FIGURES,
    WHAT_IF,
    YEARS,
    decimals,
    put_brackets,
    put_inputs,
    seed_figures,
)

YEAR = 2025
SUMMARY = "/api/v1/taxes/summary"
MONEY_FLOW = "/api/v1/overview/money-flow"


@pytest.fixture
async def definitions(db):
    """tax_input_definitions rows: inputs FK to them, so they precede every PUT."""
    await seed_tax_definitions(db)
    await db.commit()


async def _single_year(auth_client) -> None:
    """A settled single year: 95,000 of 1099 income and six flat tables."""
    await put_inputs(auth_client, YEAR, {"other_income_1099": "95000"})
    await put_brackets(auth_client, YEAR, FLAT_TABLES)


async def test_the_summary_prices_the_years_own_status_figures(auth_client, db, definitions):
    await _single_year(auth_client)
    await seed_figures(db, YEAR, SINGLE_FIGURES)

    body = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()
    # 95,000 less the 14,000 standard deduction, at 10%.
    assert (body["federal"]["taxable_income"], body["federal"]["tax"]) == ("81000.00", "8100.00")
    # 95,000 less the 5,000 state standard deduction, at 5%, less the 100 exemption credit.
    assert (body["state"]["taxable_income"], body["state"]["tax"]) == ("90000.00", "4400.00")


async def test_another_status_figures_never_reach_the_year(auth_client, db, definitions):
    """Only the year's own status is merged: MFJ figures beside a single year leave it with
    no deduction at all, and the engine's sentence says so as it always has."""
    await _single_year(auth_client)
    await seed_figures(db, YEAR, JOINT_FIGURES, status="married_joint")

    body = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()
    assert body["warnings"][0] == (
        f"No standard or itemized deduction entered for {YEAR} — federal tax is overstated"
    )
    assert body["federal"]["taxable_income"] == "95000.00"


async def test_every_status_figures_load_in_one_query(auth_client, db, definitions):
    await _single_year(auth_client)
    await seed_figures(db, YEAR, SINGLE_FIGURES)
    await seed_figures(db, YEAR, JOINT_FIGURES, status="married_joint")

    with recorded_sql(db) as statements:
        by_status = await taxes_api._figures_by_status(db, YEAR)
    assert by_status == {
        "married_joint": decimals(JOINT_FIGURES),
        "single": decimals(SINGLE_FIGURES),
    }
    assert sum("tax_status_figures" in sql for sql, _parameters in statements) == 1
    # One status' read keeps only the keys that have rows; a status with none is empty.
    assert await taxes_api._status_figures(db, YEAR, "single") == decimals(SINGLE_FIGURES)
    assert await taxes_api._status_figures(db, YEAR, "married_separate") == {}


async def test_the_feed_carries_its_figures_into_a_re_assembly(auth_client, db, definitions):
    """The withholding card re-prices the year over overlaid rows (`_overlay_pricer`); it
    must price with the same figures, or every reconciliation row would move by the whole
    standard deduction."""
    await _single_year(auth_client)
    await seed_figures(db, YEAR, SINGLE_FIGURES)

    feed = await taxes_api._engine_feed(db, YEAR)
    assert feed.figures == decimals(SINGLE_FIGURES)
    summary = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()
    assert str(taxes_api._overlay_pricer(feed)([])) == summary["totals"]["total_tax"]


async def test_the_what_if_keeps_the_figures_on_both_sides(auth_client, db, definitions):
    await _single_year(auth_client)
    await seed_figures(db, YEAR, SINGLE_FIGURES)

    resp = await auth_client.post(
        WHAT_IF, json={"year": YEAR, "overrides": {"other_income_1099": "96000"}}
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["baseline"]["federal"]["taxable_income"] == "81000.00"
    assert body["scenario"]["federal"]["taxable_income"] == "82000.00"
    # The figures are not a change: only the overridden input is listed.
    assert [changed["key"] for changed in body["changed_inputs"]] == ["other_income_1099"]


async def _cloned_new_year(auth_client, db) -> int:
    """The page's new-year flow over a settled single year: the next year gets its tables,
    and the clone copies its Single figures across too (spec §10.3). The new year holds
    tables and figures and not one stored input."""
    await _single_year(auth_client)
    await seed_figures(db, YEAR, SINGLE_FIGURES)
    new_year = YEAR + 1
    resp = await auth_client.post(f"{YEARS}/{new_year}/clone-brackets-from/{YEAR}")
    assert resp.status_code == 200, resp.text
    assert resp.json()["review_flags"]["figures"] == "review"  # the figures came across
    return new_year


async def test_a_year_with_figures_alone_stays_out_of_the_trend(auth_client, db, definitions):
    """Figures are a year's deductions, not its data. A year with no stored input would
    otherwise join the trend with a bogus total, the exemption credit with nothing to
    offset, and the Overview's tax tile would take it for the current year's estimate."""
    await _cloned_new_year(auth_client, db)

    body = (await auth_client.get(SUMMARY)).json()
    assert [summary["year"] for summary in body["years"]] == [YEAR]
    assert body["incomplete"] == []


async def test_a_year_with_figures_alone_has_no_money_flow_inputs(auth_client, db, definitions):
    """The money flow answers such a year as the empty year it is, not as a zero gross."""
    new_year = await _cloned_new_year(auth_client, db)

    body = (await auth_client.get(MONEY_FLOW, params={"year": new_year})).json()
    assert body["renderable"] is False
    assert body["reason"] == NO_INPUTS_REASON.format(year=new_year)
    assert NO_INPUTS_WARNING.format(year=new_year) in body["warnings"]
