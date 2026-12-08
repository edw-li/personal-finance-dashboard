"""The filing-status comparison's rules (2026-12-07 filing-status spec §11, §15.1), tested
without a database: `services/filing_comparison` over hand-built feeds, and the router's
pure assembly (`_comparison_scenarios`) over in-memory rows.

Invented, deliberately round figures throughout — nothing here is anyone's real return.
The household is "Me" (15 checks of a 248000 salary: 155000 of W-2 wages) and "Partner"
(20 checks of 72000: 60000); every expected figure is worked in a comment beside it.
"""

import ast
from decimal import Decimal
from pathlib import Path

import pytest

from app.api import taxes as taxes_api
from app.services import filing_comparison as fc
from app.services import tax_service
from app.tax_keys import MARRIED_JOINT, MARRIED_SEPARATE, SINGLE

D = Decimal
YEAR = 2026


def stored(key: str, value: str, person_id: int | None = None) -> taxes_api._InputRow:
    """A row as the router holds one — the frozen triple the preview overlays with."""
    return taxes_api._InputRow(key=key, person_id=person_id, value=D(value))


def table(*pairs: tuple[str, str]) -> list[tax_service.Bracket]:
    return [(D(rate), D(threshold)) for rate, threshold in pairs]


# --------------------------------------------------------------------------------------
# The module's own vocabulary and helpers
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize("value", ["1.005", "-1.005", "-0.004", "2.675", "123456789.99999", None])
def test_cents_is_the_routers_money(value):
    """`cents` is the router's `_money` (spec §11.5), spelled twice only because of the
    import direction: same quantum, same rounding, same collapsed signed zero."""
    amount = None if value is None else D(value)
    assert str(fc.cents(amount)) == str(taxes_api._money(amount))


def test_status_jurisdictions_are_the_routers_review_set():
    assert set(fc.STATUS_JURISDICTIONS) == set(taxes_api.REVIEW_JURISDICTIONS)


def test_the_scenario_plans():
    assert fc.SCENARIOS_MARRIED == (
        (MARRIED_JOINT, fc.ROLE_OPTION),
        (MARRIED_SEPARATE, fc.ROLE_OPTION),
        (SINGLE, fc.ROLE_REFERENCE),
    )
    assert fc.SCENARIOS_UNMARRIED == ((SINGLE, fc.ROLE_OPTION),)


def test_the_separate_capital_loss_limit_is_the_engines_halved():
    assert fc.MFS_CAPITAL_LOSS_LIMIT == tax_service.CAPITAL_LOSS_LIMIT / tax_service.MFS_HALF
    assert fc.MFS_CAPITAL_LOSS_LIMIT == 1500


def test_separate_rows_put_household_and_null_rows_on_the_primary():
    household = stored("interest_standard", "2000")
    legacy = stored("w2_other", "500")  # a per-person key stored with no person: the primary's
    mine = stored("annual_salary", "248000", 1)
    theirs = stored("annual_salary", "72000", 2)
    stranger = stored("annual_salary", "1000", 9)  # on nobody's roster: on no return
    routed = fc.separate_rows([household, legacy, mine, theirs, stranger], [1, 2])
    assert routed == [[household, legacy, mine], [theirs]]


def test_separate_rows_without_a_roster():
    rows = [stored("interest_standard", "2000"), stored("annual_salary", "248000")]
    assert fc.separate_rows(rows, [None]) == [rows]
    assert fc.separate_rows(rows, []) == []


def test_scenario_tables_take_payroll_from_the_year_and_nothing_else():
    status = {
        name: table(("0.1", "0"))
        for name in ("federal", "state", "medicare", "capital_gains", "social_security")
    } | {"disability": table(("0.03", "0"))}
    year = {"social_security": table(("0.062", "0")), "disability": table(("0.02", "0"))}
    tables = fc.scenario_tables(status, year)
    assert tables["federal"] == table(("0.1", "0"))
    assert tables["social_security"] == table(("0.062", "0"))
    assert tables["disability"] == table(("0.02", "0"))
    # A payroll table the YEAR lacks stays absent — never borrowed from the column's status.
    no_disability = {"social_security": year["social_security"]}
    assert "disability" not in fc.scenario_tables(status, no_disability)


def test_the_readiness_helpers():
    assert fc.tables_missing({"federal": table(("0.1", "0")), "state": []}) == [
        "state",
        "medicare",
        "capital_gains",
    ]
    # A stored zero is an answer; only absence is missing.
    assert fc.figures_missing({"standard_deduction": D("0")}) == [
        "state_standard_deduction",
        "state_exemption_credits",
    ]
    assert fc.payroll_tables_missing({"disability": table(("0.01", "0"))}) == ["social_security"]


def test_the_module_stays_pure():
    """Spec §11.1: no database and no FastAPI — the engine, the key vocabulary and the
    standard library, nothing else."""
    tree = ast.parse(Path(fc.__file__).read_text(encoding="utf-8"))
    imported = {node.module for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)}
    imported |= {
        alias.name
        for node in ast.walk(tree)
        if isinstance(node, ast.Import)
        for alias in node.names
    }
    assert imported <= {
        "collections.abc",
        "dataclasses",
        "decimal",
        "typing",
        "app.services.tax_service",
        "app.tax_keys",
    }
