"""The Inputs form's columns (2026-12-07 filing-status spec §9): everyone on the roster when
the household was married on the year's Dec 31, the primary alone otherwise, with the
household's computed totals still summed over the RETURN the Summary computes. Invented
salaries and dates only."""

from datetime import date

import pytest

from app.seed import seed_tax_definitions
from tests.status_figures import (
    FLAT_TABLES,
    SINGLE_FIGURES,
    WEDDING,
    YEARS,
    put_brackets,
    put_figures,
    put_inputs,
    set_marriage_date,
    set_status,
)

YEAR = 2025
# An invented wedding after YEAR ended: YEAR was not a married year under it.
LATE_WEDDING = date(2026, 3, 7)


@pytest.fixture
async def definitions(db):
    """tax_input_definitions rows: inputs FK to them, so they precede every PUT."""
    await seed_tax_definitions(db)
    await db.commit()


@pytest.fixture
async def household(db):
    """Me + Partner, the primary first."""
    from app.models import Person

    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.commit()
    return me, partner


def column_values(body: dict, key: str) -> dict[int | None, str | None]:
    """One line's value in every column it renders in, by person id (None: household)."""
    return {
        item["person_id"]: item["value"]
        for section in body["sections"]
        for item in section["items"]
        if item["key"] == key
    }


def household_value(body: dict, key: str) -> str | None:
    (value,) = column_values(body, key).values()
    return value


def salaries(me, partner, mine: str, theirs: str) -> list[dict]:
    """Each spouse's salary over a full year of 24 pay periods."""
    return [
        {"key": "annual_salary", "person_id": me.id, "value": mine},
        {"key": "pay_periods", "person_id": me.id, "value": "24"},
        {"key": "annual_salary", "person_id": partner.id, "value": theirs},
        {"key": "pay_periods", "person_id": partner.id, "value": "24"},
    ]


async def _separate_year(auth_client, me, partner) -> None:
    """YEAR filed separately: each spouse's salary, the household's 30,000 of SALT, and six
    flat tables under married filing separately."""
    await put_inputs(
        auth_client, YEAR, {"itemized_salt": "30000"}, salaries(me, partner, "95000", "180000")
    )
    await set_status(auth_client, YEAR, "married_separate")
    await put_brackets(auth_client, YEAR, FLAT_TABLES, status="married_separate")


async def test_a_separate_year_shows_the_spouse_and_sums_only_the_return(
    auth_client, household, definitions
):
    me, partner = household
    await _separate_year(auth_client, me, partner)
    body = (await auth_client.get(f"{YEARS}/{YEAR}/inputs")).json()
    # The year row's own status, and both columns: with no date, MFS is a married year.
    assert (body["filing_status"], body["married_at_year_end"]) == ("married_separate", True)
    assert body["people"] == [{"id": me.id, "name": "Me"}, {"id": partner.id, "name": "Partner"}]
    assert column_values(body, "latest_w2_income") == {
        me.id: "95000.0000",
        partner.id: "180000.0000",
    }
    # The SALT cap reads the RETURN's MAGI, the primary's 95,000 alone: the 20,000 MFS cap in
    # full. The spouse's 180,000 summed in too would phase it down to 12,500.
    assert household_value(body, "itemized_deduction") == "20000.0000"
    # The Summary is still the primary's separate return.
    summary = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()
    assert (summary["federal"]["agi"], summary["federal"]["taxable_income"]) == (
        "95000.00",
        "75000.00",
    )


async def test_the_preview_moves_the_spouses_lines_live(auth_client, household, definitions):
    me, partner = household
    await _separate_year(auth_client, me, partner)
    resp = await auth_client.post(
        f"{YEARS}/{YEAR}/inputs/preview",
        json={
            "values": {},
            "rows": [{"key": "annual_salary", "person_id": partner.id, "value": "190000"}],
        },
    )
    assert resp.status_code == 200, resp.text
    derived = {(item["key"], item["person_id"]): item["value"] for item in resp.json()["derived"]}
    assert derived[("latest_w2_income", partner.id)] == "190000.0000"
    # The household's totals are still the return's: the primary's MAGI alone.
    assert derived[("itemized_deduction", None)] == "20000.0000"


async def test_a_single_year_the_date_makes_married_shows_both(auth_client, household, definitions):
    """Stored single before the date was entered, and the date says married on Dec 31: the
    spouse's column shows, so the comparison's columns can be filled from the page."""
    me, partner = household
    await put_inputs(auth_client, YEAR, {})
    await set_marriage_date(auth_client, WEDDING)
    body = (await auth_client.get(f"{YEARS}/{YEAR}/inputs")).json()
    assert (body["filing_status"], body["married_at_year_end"]) == ("single", True)
    assert [person["id"] for person in body["people"]] == [me.id, partner.id]


async def test_a_year_before_the_wedding_shows_the_primary_alone(
    auth_client, household, definitions
):
    me, _partner = household
    await set_marriage_date(auth_client, WEDDING)
    await put_inputs(auth_client, 2024, {})
    body = (await auth_client.get(f"{YEARS}/2024/inputs")).json()
    assert (body["filing_status"], body["married_at_year_end"]) == ("single", False)
    assert [person["id"] for person in body["people"]] == [me.id]


async def test_a_joint_year_the_date_rules_out_shows_the_primary_alone(
    auth_client, household, definitions
):
    """A year stored MFJ before a marriage date that falls after it. The household was not
    married on Dec 31, so the form shows the primary alone although the roster has two
    people, and says why (`married_at_year_end` false): lane C's one-column hint must not
    fire. The household totals still sum the joint return the Summary computes."""
    me, partner = household
    await put_inputs(
        auth_client, YEAR, {"itemized_salt": "30000"}, salaries(me, partner, "300000", "300000")
    )
    await set_status(auth_client, YEAR, "married_joint")
    await set_marriage_date(auth_client, LATE_WEDDING)
    body = (await auth_client.get(f"{YEARS}/{YEAR}/inputs")).json()
    assert (body["filing_status"], body["married_at_year_end"]) == ("married_joint", False)
    assert body["people"] == [{"id": me.id, "name": "Me"}]
    # 600,000 of joint MAGI phases the 40,000 cap down to its 10,000 floor. The primary's
    # 300,000 alone would have left all 30,000 of SALT deductible.
    assert household_value(body, "itemized_deduction") == "10000.0000"


async def test_the_form_offers_no_last_years_figures(auth_client, definitions):
    """The last-year chip moved to the Tax tables card with the figures (`last_year`), so no
    line on the form carries a `suggestion_source`. This passes before the change too: once
    the figures are stored as figures, the old carry-forward had no input rows to offer."""
    await put_figures(auth_client, YEAR - 1, SINGLE_FIGURES)
    await put_inputs(auth_client, YEAR, {})
    body = (await auth_client.get(f"{YEARS}/{YEAR}/inputs")).json()
    sourced = [
        item["key"]
        for section in body["sections"]
        for item in section["items"]
        if item["suggestion_source"] is not None
    ]
    assert sourced == []
