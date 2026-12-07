"""Whose ESPP the pace strip grades (2026-09-23 spec §B1, income audit INC-01).

The ESPP tables have no owner column (income INC-21), so the stored purchase periods belong
to the household's ESPP participants: everyone with espp_pct > 0 in a profile effective on
or before today (never a future one), or the primary when nobody has one. A second earner's
paycheck used to grade the primary's stored purchases as if they were their own; a
non-participant now sees an ESPP row only when their OWN scenario sets a rate. Both payloads
say which case a person is in, so the Try-changes presets never re-derive the rule.

Every figure is invented: Alex earned 144,000 through the February half and 150,000 since,
at 12 % then 10 %, so the stored halves are 72,000.00 x 12 % = 8,640.00 and
75,000.00 x 10 % = 7,500.00, 16,140.00 in all. Sam earns 36,000."""

from datetime import date
from decimal import Decimal

import pytest

from app.models import ContributionLimit, EsppPeriod, Person

PROFILES = "/api/v1/paycheck/profiles"
BREAKDOWN = "/api/v1/paycheck/breakdown"
PREVIEW = "/api/v1/paycheck/preview"
ESPP = "limit_espp_423"
TODAY = date(2025, 8, 30)  # a Saturday, the day after the Fri Aug 29 purchase
D = Decimal
STORED_TOTAL = "16140.00"  # 8,640.00 + 7,500.00


@pytest.fixture(autouse=True)
def frozen_today(monkeypatch):
    # Both stored purchases are behind this day, so both halves are "entered" whatever day
    # the suite runs on, and the limits year is 2025. Still August: from September 1 the strip
    # models NEXT year's window (2026-12-06 spec §8), which these two purchases are not in.
    monkeypatch.setattr("app.services.clock.product_today", lambda: TODAY)


@pytest.fixture
async def household(db):
    alex = Person(name="Alex", is_primary=True)
    sam = Person(name="Sam")
    db.add_all([alex, sam])
    db.add(ContributionLimit(year=2025, key=ESPP, value=D("25000.00")))
    db.add_all(
        [
            EsppPeriod(
                label="February 2025 Purchase",
                period_start=date(2024, 9, 1),
                period_end=date(2025, 2, 28),
                semi_annual_base=D("72000.00"),  # half of 144,000
                additional_payments=D("0"),
                contribution_pct=D("0.120000000"),
            ),
            EsppPeriod(
                label="August 2025 Purchase",
                period_start=date(2025, 3, 1),
                period_end=date(2025, 8, 29),
                semi_annual_base=D("75000.00"),  # half of 150,000
                additional_payments=D("0"),
                contribution_pct=D("0.100000000"),
            ),
        ]
    )
    await db.commit()
    return alex, sam


async def add_profile(auth_client, person: Person, **fields) -> dict:
    body = {
        "person_id": person.id,
        "effective_date": "2025-01-01",
        "annual_salary": "150000",
        "pay_periods_per_year": 24,
        **fields,
    }
    resp = await auth_client.post(PROFILES, json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def breakdown_for(auth_client, person: Person) -> dict:
    resp = await auth_client.get(BREAKDOWN, params={"person_id": person.id})
    assert resp.status_code == 200, resp.text
    return resp.json()


def espp_row(pace: list[dict]) -> dict | None:
    return next((row for row in pace if row["key"] == ESPP), None)


async def test_the_participant_keeps_every_stored_purchase_byte_for_byte(auth_client, household):
    alex, sam = household
    await add_profile(auth_client, alex, espp_pct="0.10")
    before = await breakdown_for(auth_client, alex)
    # A second earner who never enrolled joins the household: Alex's payload must not move.
    await add_profile(auth_client, sam, annual_salary="36000", espp_pct="0")
    after = await breakdown_for(auth_client, alex)
    assert after == before
    row = espp_row(after["pace"])
    assert [(half["label"], half["amount"], half["source"]) for half in row["halves"]] == [
        ("February 2025 Purchase", "8640.00", "entered"),
        ("August 2025 Purchase", "7500.00", "entered"),
    ]
    assert row["annualized"] == STORED_TOTAL
    assert after["espp_participant"] is True
    assert after["espp_participants"] == ["Alex"]


async def test_a_non_participant_has_no_espp_row_and_says_so(auth_client, household):
    alex, sam = household
    await add_profile(auth_client, alex, espp_pct="0.10")
    await add_profile(auth_client, sam, annual_salary="36000", espp_pct="0")
    body = await breakdown_for(auth_client, sam)
    # The audit's screen graded purchases this earner never made against their own cap.
    assert espp_row(body["pace"]) is None
    assert body["espp_participant"] is False
    assert body["espp_participants"] == ["Alex"]
    # Every other row is still Sam's.
    assert {row["key"] for row in body["pace"]} >= {"limit_401k_elective", "limit_415c_total"}


async def test_with_nobody_enrolled_the_primary_keeps_the_stored_purchases(auth_client, household):
    alex, sam = household
    # Purchases typed in, no profile carrying a rate: a single-earner book as it always was.
    await add_profile(auth_client, alex, espp_pct="0")
    await add_profile(auth_client, sam, annual_salary="36000", espp_pct="0")
    mine = await breakdown_for(auth_client, alex)
    theirs = await breakdown_for(auth_client, sam)
    assert espp_row(mine["pace"])["annualized"] == STORED_TOTAL
    assert (mine["espp_participant"], mine["espp_participants"]) == (True, ["Alex"])
    assert espp_row(theirs["pace"]) is None
    assert (theirs["espp_participant"], theirs["espp_participants"]) == (False, ["Alex"])


async def test_two_participants_both_keep_the_stored_purchases(auth_client, household):
    """The documented limitation: with no owner column there is no honest split, so each
    enrolled person's strip grades every stored purchase (income INC-21 is the real fix)."""
    alex, sam = household
    await add_profile(auth_client, alex, espp_pct="0.10")
    await add_profile(auth_client, sam, annual_salary="36000", espp_pct="0.06")
    for person in (alex, sam):
        body = await breakdown_for(auth_client, person)
        assert espp_row(body["pace"])["annualized"] == STORED_TOTAL
        assert body["espp_participant"] is True
        assert body["espp_participants"] == ["Alex", "Sam"]


async def test_a_future_enrollment_is_not_participation_yet(auth_client, household):
    """Sam enrolls from next January: until that profile takes effect Sam has funded none
    of the stored purchases, so Sam's strip must not grade them (2026-09-23 lane B1 review,
    M9). Only profiles effective on or before today count."""
    alex, sam = household
    await add_profile(auth_client, alex, espp_pct="0.10")
    await add_profile(auth_client, sam, annual_salary="36000", espp_pct="0")
    await add_profile(
        auth_client, sam, annual_salary="36000", espp_pct="0.06", effective_date="2026-01-01"
    )
    body = await breakdown_for(auth_client, sam)
    assert espp_row(body["pace"]) is None
    assert (body["espp_participant"], body["espp_participants"]) == (False, ["Alex"])
    mine = await breakdown_for(auth_client, alex)
    assert (mine["espp_participant"], mine["espp_participants"]) == (True, ["Alex"])


async def test_only_a_future_enrollment_leaves_the_primary_holding_the_purchases(
    auth_client, household
):
    alex, sam = household
    await add_profile(auth_client, alex, espp_pct="0")
    await add_profile(auth_client, sam, annual_salary="36000", espp_pct="0")
    await add_profile(
        auth_client, sam, annual_salary="36000", espp_pct="0.06", effective_date="2026-01-01"
    )
    # Nobody is enrolled TODAY, so the fallback holds: the primary keeps the purchases.
    mine = await breakdown_for(auth_client, alex)
    theirs = await breakdown_for(auth_client, sam)
    assert espp_row(mine["pace"])["annualized"] == STORED_TOTAL
    assert (mine["espp_participant"], mine["espp_participants"]) == (True, ["Alex"])
    assert espp_row(theirs["pace"]) is None
    assert (theirs["espp_participant"], theirs["espp_participants"]) == (False, ["Alex"])


async def test_a_non_participants_own_rate_draws_an_estimated_only_row(auth_client, household):
    alex, sam = household
    await add_profile(auth_client, alex, espp_pct="0.10")
    await add_profile(auth_client, sam, annual_salary="36000", espp_pct="0")
    resp = await auth_client.post(
        PREVIEW, json={"person_id": sam.id, "overrides": {"espp_pct": "0.08"}}
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert espp_row(body["pace"]["baseline"]) is None
    row = espp_row(body["pace"]["scenario"])
    # Sam's own paydays only: every half is an estimate, and none of Alex's entered dollars.
    assert [half["source"] for half in row["halves"]] == ["estimated", "estimated"]
    assert row["current_rate"] == "0.080000000"
    assert row["projected_full_year"] == "2880.00"  # 8 % of 36,000
    assert D(row["annualized"]) < D(STORED_TOTAL)
    assert body["espp_participant"] is False
    assert body["espp_participants"] == ["Alex"]


async def test_the_preview_names_a_participant_too(auth_client, household):
    alex, _sam = household
    await add_profile(auth_client, alex, espp_pct="0.10")
    resp = await auth_client.post(PREVIEW, json={"person_id": alex.id, "overrides": {}})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["espp_participant"] is True
    assert body["espp_participants"] == ["Alex"]
    assert espp_row(body["pace"]["baseline"]) == espp_row(body["pace"]["scenario"])
