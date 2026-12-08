"""GET /taxes/years/{year}/filing-comparison and the one-query table loader behind it
(2026-12-07 filing-status spec §11, §15.1).

Invented, deliberately round figures throughout — nothing here is anyone's real return.
"Me" earns 155000 (15 checks of a 248000 salary) and "Partner" 60000 (20 checks of 72000);
test_filing_comparison.py works the same household figure by figure. People, years, inputs
and bracket rows are seeded through the ORM, as test_taxes_api's married tests seed them;
the status figures and the marriage date go through the endpoints that own them.
"""

import re
from decimal import Decimal

import pytest

from app.api import taxes as taxes_api
from app.models import Person, TaxBracket, TaxInput, TaxYear
from app.seed import seed_tax_definitions
from app.tax_keys import MARRIED_JOINT, MARRIED_SEPARATE, SINGLE
from tests.ordering_helpers import recorded_sql

YEARS = "/api/v1/taxes/years"
MARRIAGE_DATE = "/api/v1/household/marriage-date"
YEAR = 2026
URL = f"{YEARS}/{YEAR}/filing-comparison"

STATUS_TABLES = {
    SINGLE: {
        "federal": [("0.10", "0"), ("0.20", "50000")],
        "state": [("0.05", "0")],
        "medicare": [("0.0145", "0"), ("0.0235", "200000")],
        "capital_gains": [("0", "0"), ("0.15", "40000")],
    },
    MARRIED_JOINT: {
        "federal": [("0.10", "0"), ("0.20", "100000")],
        "state": [("0.05", "0")],
        "medicare": [("0.0145", "0"), ("0.0235", "250000")],
        "capital_gains": [("0", "0"), ("0.15", "80000")],
    },
    MARRIED_SEPARATE: {
        "federal": [("0.10", "0"), ("0.20", "50000")],
        "state": [("0.05", "0")],
        "medicare": [("0.0145", "0"), ("0.0235", "125000")],
        "capital_gains": [("0", "0"), ("0.15", "40000")],
    },
}
PAYROLL_TABLES = {
    "social_security": [("0.062", "0"), ("0", "150000")],
    "disability": [("0.01", "0")],
}
FIGURES = {
    SINGLE: {
        "standard_deduction": "15000",
        "state_standard_deduction": "5000",
        "state_exemption_credits": "100",
    },
    MARRIED_JOINT: {
        "standard_deduction": "30000",
        "state_standard_deduction": "10000",
        "state_exemption_credits": "200",
    },
    MARRIED_SEPARATE: {
        "standard_deduction": "15000",
        "state_standard_deduction": "5000",
        "state_exemption_credits": "100",
    },
}


@pytest.fixture
async def definitions(db):
    """Inputs FK to the definition rows, so they precede every seed."""
    await seed_tax_definitions(db)
    await db.commit()


def bracket_rows(
    status: str, jurisdiction: str, pairs: list[tuple[str, str]], person_id: int | None = None
) -> list[TaxBracket]:
    return [
        TaxBracket(
            year=YEAR,
            filing_status=status,
            jurisdiction=jurisdiction,
            person_id=person_id,
            bracket_index=index,
            rate=Decimal(rate),
            threshold=Decimal(threshold),
        )
        for index, (rate, threshold) in enumerate(pairs, start=1)
    ]


async def seed_year(db, auth_client, status: str, *, leave_out=()) -> tuple[int, int]:
    """Me + Partner, their salaries, every status' default tables and figures, and the year
    filed as `status`. `leave_out` names (status, jurisdiction) tables NOT to seed."""
    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.flush()
    db.add(TaxYear(year=YEAR, filing_status=status))
    await db.flush()
    db.add_all(
        [
            TaxInput(year=YEAR, key="annual_salary", person_id=me.id, value=Decimal("248000")),
            TaxInput(year=YEAR, key="pay_periods", person_id=me.id, value=Decimal("15")),
            TaxInput(year=YEAR, key="annual_salary", person_id=partner.id, value=Decimal("72000")),
            TaxInput(year=YEAR, key="pay_periods", person_id=partner.id, value=Decimal("20")),
        ]
    )
    for each in (SINGLE, MARRIED_JOINT, MARRIED_SEPARATE):
        for jurisdiction, pairs in (STATUS_TABLES[each] | PAYROLL_TABLES).items():
            if (each, jurisdiction) not in leave_out:
                db.add_all(bracket_rows(each, jurisdiction, pairs))
    await db.commit()
    for each in (SINGLE, MARRIED_JOINT, MARRIED_SEPARATE):
        await put_figures(auth_client, each, FIGURES[each])
    return me.id, partner.id


async def put_figures(auth_client, status: str, figures: dict[str, str | None]) -> None:
    resp = await auth_client.put(
        f"{YEARS}/{YEAR}/figures", json={"filing_status": status, "figures": figures}
    )
    assert resp.status_code == 200, resp.text


async def set_marriage_date(auth_client, value: str | None) -> None:
    resp = await auth_client.put(MARRIAGE_DATE, json={"marriage_date": value})
    assert resp.status_code == 200, resp.text


async def get_json(auth_client, url: str) -> dict:
    resp = await auth_client.get(url)
    assert resp.status_code == 200, resp.text
    return resp.json()


def columns(body: dict) -> dict[str, dict]:
    return {scenario["filing_status"]: scenario for scenario in body["scenarios"]}


def lines(federal, state, medicare, social_security="13020.00", disability="2150.00") -> dict:
    return {
        "federal": federal,
        "capital_gains": "0.00",
        "niit": "0.00",
        "state": state,
        "medicare": medicare,
        "social_security": social_security,
        "disability": disability,
    }


async def test_every_status_loads_in_one_query(auth_client, db, definitions):
    """`_engine_tables_by_status` is `_engine_tables` for every status at once: the same
    partition, the same order, from ONE query."""
    me_id, partner_id = await seed_year(db, auth_client, MARRIED_JOINT)
    db.add_all(
        [
            *bracket_rows(MARRIED_JOINT, "disability", [("0.013", "0")], partner_id),
            *bracket_rows(SINGLE, "disability", [("0.02", "0")], me_id),
        ]
    )
    await db.commit()
    with recorded_sql(db) as statements:
        by_status = await taxes_api._engine_tables_by_status(db, YEAR)
    assert sum(1 for sql, _ in statements if re.search(r"\bFROM tax_brackets\b", sql)) == 1
    assert set(by_status) == {SINGLE, MARRIED_JOINT, MARRIED_SEPARATE}
    for status, tables in by_status.items():
        assert tables == await taxes_api._engine_tables(db, YEAR, status), status
    defaults, person_tables = by_status[MARRIED_JOINT]
    assert person_tables == {partner_id: {"disability": [(Decimal("0.013"), Decimal("0"))]}}
    assert defaults["disability"] == [(Decimal("0.01"), Decimal("0"))]
    assert by_status[SINGLE][1] == {me_id: {"disability": [(Decimal("0.02"), Decimal("0"))]}}


async def test_a_status_without_rows_is_absent(db, definitions):
    db.add(TaxYear(year=YEAR, filing_status=SINGLE))
    await db.flush()
    db.add_all(bracket_rows(SINGLE, "federal", [("0.10", "0")]))
    await db.commit()
    assert set(await taxes_api._engine_tables_by_status(db, YEAR)) == {SINGLE}
