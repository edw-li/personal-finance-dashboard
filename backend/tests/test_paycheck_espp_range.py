"""The ESPP rate's plan range on every write (2026-12-06 spec §7, rule F): 0 (not
participating) or 1–25 % of eligible pay. 15 % is the plan's maximum DISCOUNT, never the
rate's ceiling. Write-only: a stored rate outside the range still reads, and a write that
leaves the rate unchanged still saves, the page's full-row PATCH that sends it back included.
Every figure is invented."""

from datetime import date
from decimal import Decimal

import pytest

from app.api.paycheck import ESPP_PCT_MESSAGE
from app.models import PaycheckProfile, Person
from app.schemas.paycheck import ProfileUpdate

PROFILES = "/api/v1/paycheck/profiles"
BREAKDOWN = "/api/v1/paycheck/breakdown"
PREVIEW = "/api/v1/paycheck/preview"


def payload(**fields) -> dict:
    return {
        "effective_date": "2025-01-01",
        "annual_salary": "96000",
        "pay_periods_per_year": 24,
        "espp_pct": "0.10",
        **fields,
    }


@pytest.fixture
async def me(db) -> Person:
    """paycheck_profiles.person_id is NOT NULL and `create_all` seeds no roster."""
    person = Person(name="Me", is_primary=True)
    db.add(person)
    await db.commit()
    return person


def test_the_sentence_names_the_range_and_the_way_out():
    assert ESPP_PCT_MESSAGE == (
        "ESPP contributions are 1–25% of eligible pay — or 0 to not participate"
    )


@pytest.mark.parametrize("value", ["0.30", "0.005", "0.250000001"])
async def test_a_rate_outside_the_plan_range_is_refused(auth_client, me, value):
    resp = await auth_client.post(PROFILES, json=payload(espp_pct=value))
    assert resp.status_code == 422
    assert resp.json()["detail"] == ESPP_PCT_MESSAGE


@pytest.mark.parametrize(
    ("value", "stored"),
    [("0", "0.000000000"), ("0.01", "0.010000000"), ("0.25", "0.250000000")],
)
async def test_zero_and_both_ends_of_the_range_are_accepted(auth_client, me, value, stored):
    resp = await auth_client.post(PROFILES, json=payload(espp_pct=value))
    assert resp.status_code == 201, resp.text
    assert resp.json()["espp_pct"] == stored


@pytest.mark.parametrize("value", ["1.5", "-0.05"])
async def test_a_mis_scaled_rate_keeps_the_zero_to_one_sentence(auth_client, me, value):
    resp = await auth_client.post(PROFILES, json=payload(espp_pct=value))
    assert resp.status_code == 422
    assert resp.json()["detail"] == "espp_pct must be between 0 and 1"


async def stored_row(db, me, espp_pct: str) -> PaycheckProfile:
    """A row written straight to the table: the rate an import, or a save from before the
    rule, left behind."""
    row = PaycheckProfile(
        person_id=me.id,
        effective_date=date(2025, 1, 1),
        annual_salary=Decimal("96000.00"),
        pay_periods_per_year=24,
        espp_pct=Decimal(espp_pct),
    )
    db.add(row)
    await db.commit()
    # The shared fixture session still holds the writer's Python int defaults until refreshed.
    await db.refresh(row)
    return row


async def test_a_stored_rate_outside_the_range_reads_and_survives_other_edits(auth_client, db, me):
    """Write-only (spec §7): a stored 30 % computes, and an edit that leaves it alone goes
    through. Only a rate that CHANGES meets the range, so sending the stored one back is no
    change."""
    row = await stored_row(db, me, "0.300000000")
    assert (await auth_client.get(BREAKDOWN)).status_code == 200
    edited = await auth_client.patch(f"{PROFILES}/{row.id}", json={"annual_salary": "98000"})
    assert edited.status_code == 200, edited.text
    assert (edited.json()["annual_salary"], edited.json()["espp_pct"]) == (
        "98000.00",
        "0.300000000",
    )
    unchanged = await auth_client.patch(f"{PROFILES}/{row.id}", json={"espp_pct": "0.3"})
    assert unchanged.status_code == 200, unchanged.text
    assert unchanged.json()["espp_pct"] == "0.300000000"
    refused = await auth_client.patch(f"{PROFILES}/{row.id}", json={"espp_pct": "0.35"})
    assert refused.status_code == 422
    assert refused.json()["detail"] == ESPP_PCT_MESSAGE
    fixed = await auth_client.patch(f"{PROFILES}/{row.id}", json={"espp_pct": "0.25"})
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["espp_pct"] == "0.250000000"


async def test_the_pages_full_row_patch_keeps_a_legacy_rate_editable(auth_client, db, me):
    """The Paycheck page PATCHes the FULL row, `espp_pct` included: a stored 0.5 % comes back
    unchanged with a new salary and saves, while a changed rate outside the range still 422s."""
    row = await stored_row(db, me, "0.005000000")
    [listed] = (await auth_client.get(PROFILES)).json()
    full_row = {key: value for key, value in listed.items() if key in ProfileUpdate.model_fields}
    assert full_row["espp_pct"] == "0.005000000"

    edited = await auth_client.patch(
        f"{PROFILES}/{row.id}", json={**full_row, "annual_salary": "98000"}
    )
    assert edited.status_code == 200, edited.text
    assert (edited.json()["annual_salary"], edited.json()["espp_pct"]) == (
        "98000.00",
        "0.005000000",
    )
    changed = await auth_client.patch(
        f"{PROFILES}/{row.id}", json={**full_row, "annual_salary": "98000", "espp_pct": "0.004"}
    )
    assert changed.status_code == 422
    assert changed.json()["detail"] == ESPP_PCT_MESSAGE


async def test_a_new_profile_carries_the_legacy_rate_in_force_on_its_date(auth_client, db, me):
    """A create has no row of its own, so what it carries over is the rate in force on its
    date: the comp review's paycheck follow-up copies that profile whole with a raise, and
    the legacy 30 % rides along. A changed rate outside the range still 422s, and so does a
    profile dated before the person's first, which has no rate to carry."""
    await stored_row(db, me, "0.300000000")  # effective Jan 1, 2025
    raised = await auth_client.post(
        PROFILES,
        json=payload(effective_date="2025-03-01", annual_salary="104000", espp_pct="0.300000000"),
    )
    assert raised.status_code == 201, raised.text
    assert (raised.json()["annual_salary"], raised.json()["espp_pct"]) == (
        "104000.00",
        "0.300000000",
    )
    changed = await auth_client.post(
        PROFILES, json=payload(effective_date="2025-06-01", espp_pct="0.35")
    )
    assert changed.status_code == 422
    assert changed.json()["detail"] == ESPP_PCT_MESSAGE
    earlier = await auth_client.post(
        PROFILES, json=payload(effective_date="2024-06-01", espp_pct="0.30")
    )
    assert earlier.status_code == 422
    assert earlier.json()["detail"] == ESPP_PCT_MESSAGE


async def test_the_preview_refuses_the_same_rates_in_the_same_words(auth_client, me):
    created = await auth_client.post(PROFILES, json=payload())
    assert created.status_code == 201, created.text
    refused = await auth_client.post(PREVIEW, json={"overrides": {"espp_pct": "0.30"}})
    assert refused.status_code == 422
    assert refused.json()["detail"] == ESPP_PCT_MESSAGE
    allowed = await auth_client.post(PREVIEW, json={"overrides": {"espp_pct": "0.25"}})
    assert allowed.status_code == 200, allowed.text


async def test_the_preview_lets_a_stored_rate_stand_for_itself(auth_client, db, me):
    """The same rule as the PATCH: an override equal to the base profile's rate changes
    nothing, so a legacy 0.5 % previews; a different rate outside the range is refused."""
    await stored_row(db, me, "0.005000000")
    same = await auth_client.post(PREVIEW, json={"overrides": {"espp_pct": "0.005"}})
    assert same.status_code == 200, same.text
    changed = await auth_client.post(PREVIEW, json={"overrides": {"espp_pct": "0.004"}})
    assert changed.status_code == 422
    assert changed.json()["detail"] == ESPP_PCT_MESSAGE
