"""The three read-only tools (spec §7)."""

import json
from datetime import date
from decimal import Decimal

from app.models import MonthlyCashflow, MonthlySpending, SpendingCategory, TaxYear
from app.services.assistant_tools import TOOL_SCHEMAS, execute_tool


def test_tool_schemas_include_computed_metrics_and_existing_read_only_tools():
    assert [t["function"]["name"] for t in TOOL_SCHEMAS] == [
        "get_metrics",
        "get_month_review",
        "get_page_data",
        "get_month_detail",
        "run_tax_whatif",
    ]
    for tool in TOOL_SCHEMAS:
        assert tool["type"] == "function"
        assert "parameters" in tool["function"]
        assert tool["function"]["description"]


def test_the_what_if_tool_names_the_espp_leg_fields():
    """2026-12-06 spec §9: a model can sell part of a lot on a chosen day, and the schema's
    prose is the only place it learns the two fields exist."""
    [tool] = [t for t in TOOL_SCHEMAS if t["function"]["name"] == "run_tax_whatif"]
    assert "[{lot_id, sale_price?, shares?, sale_date?}]" in tool["function"]["description"]


async def test_unknown_tool_returns_an_error_result_never_raises(db):
    result = await execute_tool(db, "rm_rf", {})
    assert result == {"error": "unknown tool: rm_rf"}


async def test_get_month_detail(db):
    cat = SpendingCategory(name="Travel", slug="travel", sort_order=1)
    db.add(cat)
    await db.flush()
    db.add(MonthlySpending(month=date(2026, 8, 1), category_id=cat.id, amount=Decimal("810.20")))
    db.add(MonthlyCashflow(month=date(2026, 8, 1), net_pay=Decimal("7264.46")))
    await db.commit()
    result = await execute_tool(db, "get_month_detail", {"month": "2026-08-01"})
    assert result["month"] == "2026-08-01"
    assert result["amounts"] == [{"category": "Travel", "amount": "810.20"}]
    assert result["net_pay"] == "7264.46"


async def test_get_month_detail_rejects_garbage_month(db):
    result = await execute_tool(db, "get_month_detail", {"month": "not-a-month"})
    assert "error" in result


async def test_get_page_data_reuses_the_context_builders(db):
    result = await execute_tool(db, "get_page_data", {"page": "/calendar"})
    assert "events" in result


async def test_get_page_data_unknown_page(db):
    result = await execute_tool(db, "get_page_data", {"page": "/nope"})
    assert "error" in result


async def test_run_tax_whatif_requires_an_existing_year(db):
    result = await execute_tool(db, "run_tax_whatif", {"year": 2026})
    assert "error" in result  # no tax year seeded → the route's 404, surfaced as a result


async def test_run_tax_whatif_compacts_the_engine_answer(db):
    # A SETTLED year (was 2026): a bare current-or-future single year refuses to compute
    # without bracket tables since 2026-09-09 (taxes spec 4g), and this test is about the
    # SHAPE of the answer. 2024 is past on every clock this suite will ever run under.
    db.add(TaxYear(year=2024))
    await db.commit()
    result = await execute_tool(db, "run_tax_whatif", {"year": 2024, "overrides": {}})
    # An empty scenario still answers: baseline == scenario, delta zeros.
    assert set(result) >= {"year", "baseline_totals", "scenario_totals", "delta", "warnings"}
    assert json.dumps(result)  # fully jsonable


async def test_run_tax_whatif_carries_a_sandbox_link_in_the_page_grammar(db):
    """The seam (spec §12): the compact result names the URL the drawer can open — the SAME
    scenario the tool just ran, in the whatif grammar, so the user lands on the live panel."""
    from app.seed import seed_tax_definitions

    # A settled year, for the reason above (taxes spec 4g).
    db.add(TaxYear(year=2024))
    await seed_tax_definitions(db)
    await db.commit()
    result = await execute_tool(
        db,
        "run_tax_whatif",
        # A COMPONENT: `interest_total` is computed since 2026-09-11 and overriding it is
        # a 422 the tool would surface as an error.
        {"year": 2024, "overrides": {"qualified_dividends": "2500", "interest_standard": None}},
    )
    assert "error" not in result, result
    # The year leads the query: a what-if is only true within the year it was run
    # against, so a link that dropped it would open the panel on the wrong one.
    assert result["sandbox_url"] == (
        "/taxes?year=2024&whatif=interest_standard%3Anull&whatif=qualified_dividends%3A2500"
    )


async def test_run_tax_whatif_empty_scenario_links_to_the_bare_page(db):
    db.add(TaxYear(year=2024))  # settled: see the shape test above (taxes spec 4g)
    await db.commit()
    result = await execute_tool(db, "run_tax_whatif", {"year": 2024, "overrides": {}})
    assert result["sandbox_url"] == "/taxes?year=2024"


def test_capped_result_keeps_the_sandbox_link_it_truncates_around():
    """A scenario big enough to blow the cap is exactly the one whose numbers the reader
    has to go and look at. Dropping the link with the bulk would leave the biggest what-ifs
    as a bare "ask narrower" with no way in."""
    from app.services.assistant_tools import TOOL_RESULT_CHAR_CAP, _capped

    rows = ["x" * 100] * (TOOL_RESULT_CHAR_CAP // 50)
    out = _capped({"sandbox_url": "/taxes?year=2026", "rows": rows})
    assert out["truncated"] is True
    assert "rows" not in out  # the bulk really is gone
    assert out["sandbox_url"] == "/taxes?year=2026"
    # A tool that named no scenario gains no key from the truncation.
    assert "sandbox_url" not in _capped({"rows": rows})
    # And a result under the cap is handed back untouched.
    assert _capped({"a": 1}) == {"a": 1}
