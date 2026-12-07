"""POST /comp/reviews/preview and POST /comp/reviews (2026-12-06 spec §5): a review statement in
one step — the review and the grants it made, converted to today's units, in ONE batch — and a
preview that runs the very same conversion and checks without writing.

Invented figures throughout (the repository is public). Date facts: Dec 11 2030 + 3 months =
Mar 11 2031, and Mar 1 2031 is a Saturday, so March 2031's Wednesdays are the 5th, 12th and
19th: the suggested first vest is Mar 19. June 2031's grid day is the 18th (Jun 1 is a Sunday).
"""

from datetime import date

import pytest

from app.models import CompEvent, Person, RsuGrant
from app.services import clock
from tests.exact_undo import label_of, logged, shape, table_images, undo

REVIEWS = "/api/v1/comp/reviews"
PREVIEW = "/api/v1/comp/reviews/preview"
EVENTS = "/api/v1/comp/events"
GRANTS = "/api/v1/comp/rsu-grants"
EXCEPTIONS = "/api/v1/comp/vest-date-exceptions"
PROFILES = "/api/v1/paycheck/profiles"
PERIODS = "/api/v1/espp/periods"


def statement(**over) -> dict:
    """An accelerated focal statement: a 406-RSU focal grant worth 50,000 and a 49-RSU special
    worth 6,000, both at a 123.45 conversion price; the stated 74,070 unvested already includes
    them."""
    body = {
        "label": "FY31 Accelerated Focal",
        "cycle": "accelerated",
        "level": "Engineer V",
        "current_base": "200000",
        "new_base": "220000",
        "base_effective_date": "2030-12-01",
        "grant_date": "2030-12-11",
        "grant_price": "123.45",
        "split_factor": 1,
        "unvested_rsus": "600",
        "unvested_value": "74070",
        "unvested_as_of": "2030-12-20",
        "stated_annual_pay": "270000",
        "grants": [
            {
                "label": "FY31 Accelerated Focal Grant",
                "kind": "refresh",
                "shares": 406,
                "grant_value": "50000",
            },
            {
                "label": "FY31 Special Grant",
                "kind": "special",
                "shares": 49,
                "grant_value": "6000",
                "cliff_pct": "0.125",
                "step_pct": "0.125",
            },
        ],
    }
    body.update(over)
    return body


def with_grant(index: int, **over) -> list[dict]:
    """The statement's grants with one row changed."""
    grants = [dict(row) for row in statement()["grants"]]
    grants[index].update(over)
    return grants


async def test_preview_checks_suggests_and_writes_nothing(auth_client):
    resp = await auth_client.post(PREVIEW, json=statement())
    assert resp.status_code == 200, resp.text
    body = resp.json()
    # ceil(50000 / 123.45) = ceil(405.02) = 406; ceil(6000 / 123.45) = ceil(48.60) = 49
    assert [(g["expected_shares"], g["shares_status"]) for g in body["grants"]] == [
        (406, "match"),
        (49, "match"),
    ]
    # Dec 11 + 3 months = Mar 11 -> the 3rd Wednesday of Mar 2031 (Mar 19); the special's
    # 12.5% cliff is one 12.5% step, so it starts the same quarter.
    assert [g["suggested_first_vest_date"] for g in body["grants"]] == ["2031-03-19", "2031-03-19"]
    assert [g["first_vest_date"] for g in body["grants"]] == ["2031-03-19", "2031-03-19"]
    assert [g["vest_count"] for g in body["grants"]] == [16, 8]
    focal, special = body["grants"]
    assert (focal["shares"], focal["grant_price"], focal["vest_quantum"]) == (406, "123.4500", 1)
    # 406 x 6.25% = 25.375 -> 25 on the first vest; the special's 49 x 12.5% = 6.125 -> 6.
    assert focal["vests"][0] == {"vest_date": "2031-03-19", "shares": 25}
    assert special["vests"][:2] == [
        {"vest_date": "2031-03-19", "shares": 6},
        {"vest_date": "2031-06-18", "shares": 6},
    ]
    assert sum(v["shares"] for v in special["vests"]) == 49
    review = body["review"]
    assert review["annual_pay"] == "270000.00"  # 220000 + 50000; the special is excluded
    assert review["annual_pay_status"] == "match"
    assert review["equity_delta"] == "56000.00"  # 50000 + 6000
    assert review["unvested_before"] == "18070.00"  # 74070 - 56000
    assert (review["tc_before"], review["tc_after"]) == ("218070.00", "294070.00")
    # Nothing else held: the dashboard would hold 406 + 49 unvested against the stated 600.
    assert body["unvested_check"]["dashboard_shares"] == 455
    assert (body["unvested_check"]["stated_shares"], body["unvested_check"]["status"]) == (
        600,
        "differs",
    )
    assert body["problems"] == []
    assert (await auth_client.get(EVENTS)).json() == []  # nothing saved
    assert (await auth_client.get(GRANTS)).json() == []


async def test_preview_reports_conflicts_instead_of_409(auth_client):
    assert (await auth_client.post(REVIEWS, json=statement())).status_code == 201
    resp = await auth_client.post(PREVIEW, json=statement())
    assert resp.status_code == 200, resp.text
    assert resp.json()["problems"] == [
        "A comp review named 'FY31 Accelerated Focal' already exists",
        "A grant named 'FY31 Accelerated Focal Grant' already exists",
        "A grant named 'FY31 Special Grant' already exists",
    ]


async def test_create_writes_review_and_linked_grants_in_one_undoable_batch(auth_client, db):
    before = await table_images(db, CompEvent, RsuGrant)
    resp = await auth_client.post(REVIEWS, json=statement())
    assert resp.status_code == 201, resp.text
    body = resp.json()
    event = body["event"]
    assert event["label"] == "FY31 Accelerated Focal" and event["focal_year"] == 2030
    assert sorted(event["grant_ids"]) == sorted(g["id"] for g in body["grants"])
    assert event == (await auth_client.get(EVENTS)).json()[0]  # the echo IS the next GET
    assert [check["status"] for check in event["rsu_checks"]] == ["match", "match"]
    special = next(g for g in body["grants"] if g["kind"] == "special")
    assert (special["step_pct"], special["grant_date"], special["first_vest_date"]) == (
        "0.1250",
        "2030-12-11",
        "2031-03-19",
    )
    assert (special["comp_event_id"], special["grant_value"], special["focal_year"]) == (
        event["id"],
        "6000.00",
        2030,
    )

    rows = await logged(db, resp)
    assert shape(rows) == [
        ("insert", "comp_events"),
        ("insert", "rsu_grants"),
        ("insert", "rsu_grants"),
    ]
    assert label_of(rows) == 'Added the comp review "FY31 Accelerated Focal" with 2 grants'
    # One Undo removes all three rows.
    undone = await undo(auth_client, resp)
    assert undone.status_code == 200, undone.text
    assert await table_images(db, CompEvent, RsuGrant) == before


async def test_pre_split_statement_converts_units_and_sets_the_quantum(auth_client):
    body = statement(
        label="FY26 Focal",
        cycle="standard",
        grant_price="900",
        split_factor=10,
        base_effective_date="2024-04-01",
        grant_date="2024-04-10",
        unvested_rsus=None,
        unvested_value=None,
        unvested_as_of=None,
        stated_annual_pay=None,
        grants=[{"label": "FY26 Grant", "shares": 4, "grant_value": "3500"}],
    )
    resp = await auth_client.post(REVIEWS, json=body)
    assert resp.status_code == 201, resp.text
    created = resp.json()
    [grant] = created["grants"]
    # 4 statement RSUs at 900 are 40 shares today at 90, vesting in whole pre-split shares.
    assert (grant["shares"], grant["grant_price"], grant["vest_quantum"]) == (40, "90.0000", 10)
    # ceil(3500 / 900) = 4 statement RSUs -> 40 today.
    assert created["event"]["rsu_checks"][0]["status"] == "match"
    assert created["event"]["rsu_checks"][0]["expected_shares"] == 40


async def test_a_single_grant_review_and_a_review_without_grants(auth_client, db):
    one = await auth_client.post(REVIEWS, json=statement(grants=statement()["grants"][:1]))
    assert one.status_code == 201, one.text
    assert label_of(await logged(db, one)) == (
        'Added the comp review "FY31 Accelerated Focal" with 1 grant'
    )
    # No grants at all: the statement still records, priced or not, and needs no grant date.
    bare = await auth_client.post(
        REVIEWS, json=statement(label="FY32 Focal", grants=[], grant_date=None, grant_price=None)
    )
    assert bare.status_code == 201, bare.text
    assert bare.json()["grants"] == [] and bare.json()["event"]["grant_ids"] == []
    assert label_of(await logged(db, bare)) == 'Added the comp review "FY32 Focal"'


@pytest.mark.parametrize(
    "over",
    [{"grant_date": None}, {"grant_price": None}, {"grant_price": "0"}],
)
async def test_grants_need_the_conversion_price_and_grant_date(auth_client, over):
    for route in (REVIEWS, PREVIEW):
        resp = await auth_client.post(route, json=statement(**over))
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == (
            "A review with grants needs its conversion price and grant date"
        )
    assert (await auth_client.get(EVENTS)).json() == []


async def test_create_conflict_is_409_naming_the_first_problem(auth_client):
    await auth_client.post(REVIEWS, json=statement())
    resp = await auth_client.post(REVIEWS, json=statement(label="Another"))
    assert resp.status_code == 409
    assert resp.json()["detail"] == "A grant named 'FY31 Accelerated Focal Grant' already exists"
    assert [row["label"] for row in (await auth_client.get(EVENTS)).json()] == [
        "FY31 Accelerated Focal"
    ]


async def test_a_review_s_own_duplicates_and_a_taken_award_id_are_problems(auth_client):
    taken = await auth_client.post(
        GRANTS,
        json={
            "kind": "refresh",
            "label": "Older grant",
            "shares": 10,
            "grant_price": "100",
            "first_vest_date": "2030-03-20",
            "cliff_pct": "0.0625",
            "award_id": "A-1",
        },
    )
    assert taken.status_code == 201, taken.text
    grants = [
        {"label": "Twice", "shares": 10, "award_id": "A-1"},
        {"label": "Twice", "shares": 10, "award_id": "B-2"},
        {"label": "Third", "shares": 10, "award_id": "B-2"},
    ]
    body = (await auth_client.post(PREVIEW, json=statement(grants=grants))).json()
    assert body["problems"] == [
        "Award ID 'A-1' is already on another grant",
        "A grant named 'Twice' already exists",
        "Award ID 'B-2' is already on another grant",
    ]
    resp = await auth_client.post(REVIEWS, json=statement(grants=grants))
    assert resp.status_code == 409
    assert resp.json()["detail"] == "Award ID 'A-1' is already on another grant"


@pytest.mark.parametrize(
    ("over", "problem"),
    [
        # The special steps 12.5%: (1 - 0.30) / 0.125 = 5.6 steps after the cliff.
        (
            {"cliff_pct": "0.30"},
            "FY31 Special Grant: cliff_pct must leave a whole number of 12.5% quarterly vests",
        ),
        ({"cliff_pct": "0"}, "FY31 Special Grant: cliff_pct must be in (0, 1]"),
        ({"step_pct": "-0.125"}, "FY31 Special Grant: step_pct must be in (0, 1]"),
        # Past the quantizer's bound — and past what the first-vest suggestion could walk.
        ({"cliff_pct": "1e26"}, "FY31 Special Grant: cliff_pct: |value| must be below 10^3"),
        ({"kind": "bonus"}, "FY31 Special Grant: kind must be 'new_hire', 'refresh' or 'special'"),
        ({"shares": 0}, "FY31 Special Grant: shares must be between 1 and 100000000"),
        ({"grant_value": "-1"}, "FY31 Special Grant: grant_value must be >= 0"),
        (
            {"first_vest_date": "2030-12-10"},
            "FY31 Special Grant: first_vest_date must be on or after grant_date",
        ),
        ({"label": "   "}, "Grant 2: label must not be blank"),
    ],
)
async def test_a_grant_row_the_writer_rejects_is_a_preview_problem_and_a_create_422(
    auth_client, over, problem
):
    """Every proposed grant passes the grant writer's own validation (`_validated_grant`). The
    preview names a refused row among its problems — the form is mid-edit, so it must never
    crash or 422 on a half-typed row — and keeps the other rows computed; Save is a 422 with the
    same sentence, and writes nothing."""
    body = statement(grants=with_grant(1, **over))
    resp = await auth_client.post(PREVIEW, json=body)
    assert resp.status_code == 200, resp.text
    preview = resp.json()
    assert preview["problems"] == [problem]
    focal, refused = preview["grants"]
    assert (focal["expected_shares"], focal["vest_count"]) == (406, 16)
    assert (refused["expected_shares"], refused["shares_status"]) == (None, None)
    assert (refused["vest_count"], refused["vests"]) == (0, [])
    # The refused row still says where it would start: the suggestion falls back to the
    # quarterly grant when its own vesting cannot be read.
    assert refused["suggested_first_vest_date"] == "2031-03-19"

    created = await auth_client.post(REVIEWS, json=body)
    assert created.status_code == 422, created.text
    assert created.json()["detail"] == problem
    assert (await auth_client.get(EVENTS)).json() == []


async def test_a_review_level_error_is_a_422_in_both_routes(auth_client):
    for route in (REVIEWS, PREVIEW):
        resp = await auth_client.post(route, json=statement(cycle="annual"))
        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == "cycle must be 'standard', 'accelerated' or 'off_cycle'"


async def test_a_typed_first_vest_is_kept_and_the_suggestion_still_shown(auth_client):
    body = statement(grants=with_grant(0, first_vest_date="2031-06-18"))
    preview = (await auth_client.post(PREVIEW, json=body)).json()
    focal = preview["grants"][0]
    assert (focal["first_vest_date"], focal["suggested_first_vest_date"]) == (
        "2031-06-18",
        "2031-03-19",
    )
    assert focal["vests"][0]["vest_date"] == "2031-06-18"
    created = (await auth_client.post(REVIEWS, json=body)).json()
    assert created["grants"][0]["first_vest_date"] == "2031-06-18"


async def test_the_suggestion_follows_a_moved_company_vest_day(auth_client):
    """The suggestion is stored as the grant's verbatim first vest, which the engine never maps:
    a company exception on that grid day must already be in it, or this review's grants would
    vest a day apart from every other grant's tranche."""
    moved = await auth_client.post(
        EXCEPTIONS, json={"scheduled_date": "2031-03-19", "actual_date": "2031-03-18"}
    )
    assert moved.status_code == 201, moved.text
    preview = (await auth_client.post(PREVIEW, json=statement())).json()
    assert [g["suggested_first_vest_date"] for g in preview["grants"]] == [
        "2031-03-18",
        "2031-03-18",
    ]
    created = (await auth_client.post(REVIEWS, json=statement())).json()
    assert {g["first_vest_date"] for g in created["grants"]} == {"2031-03-18"}


async def test_a_statement_lists_at_most_ten_grants(auth_client):
    grants = [{"label": f"Grant {n}", "shares": 10} for n in range(11)]
    resp = await auth_client.post(PREVIEW, json=statement(grants=grants))
    assert resp.status_code == 422, resp.text


async def test_review_routes_require_auth(client):
    assert (await client.post(PREVIEW, json=statement())).status_code == 401
    assert (await client.post(REVIEWS, json=statement())).status_code == 401
    assert (await client.get(f"{EVENTS}/1/follow-ups")).status_code == 401


# --- GET /comp/events/{id}/follow-ups (2026-12-06 spec §5.4): what a recorded raise implies
# elsewhere. Payday facts for the windows below: Sep 15 2030 and Jun 15 2030 are weekends, so
# those mid-month paydays move back to Friday the 13th / 14th; every window here holds 12.


@pytest.fixture
async def me(db):
    """The primary person: `create_all` seeds no roster."""
    person = Person(name="Me", is_primary=True)
    db.add(person)
    await db.commit()
    return person


async def post_ok(auth_client, url: str, body: dict) -> dict:
    resp = await auth_client.post(url, json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


def espp_period(label: str, start: str, end: str, base: str) -> dict:
    return {
        "label": label,
        "period_start": start,
        "period_end": end,
        "semi_annual_base": base,
        "contribution_pct": "0.1",
    }


async def test_follow_ups_copy_the_paycheck_profile_and_rework_espp_eligible_pay(
    auth_client, me, monkeypatch
):
    monkeypatch.setattr(clock, "product_today", lambda: date(2030, 10, 1))
    source = await post_ok(
        auth_client,
        PROFILES,
        {
            "effective_date": "2030-01-01",
            "annual_salary": "180000",
            "trad_401k_pct": "0.1",
            "after_tax_401k_pct": "0.02",
            "espp_pct": "0.08",
            "withholding_pct": "0.3",
            "fed_withholding_pct": "0.2",
            "state_withholding_pct": "0.1",
            "dental_vision_per_check": "10",
            "hsa_per_check": "50",
        },
    )
    # A later profile is not the one the raise copies — the profile in force on its date is —
    # but from its own date it is what the paychecks pay (a later raise to 190000).
    await post_ok(
        auth_client,
        PROFILES,
        {"effective_date": "2031-06-01", "annual_salary": "190000", "trad_401k_pct": "0.15"},
    )
    # Created out of order: the periods come back by start date.
    later = await post_ok(
        auth_client, PERIODS, espp_period("2032 H1", "2031-09-01", "2032-02-29", "90000")
    )
    current = await post_ok(
        auth_client, PERIODS, espp_period("2031 H1", "2030-09-01", "2031-02-28", "90000")
    )
    # Already right for the timeline, so nothing to offer: Mar 14, Mar 31, Apr 15, Apr 30,
    # May 15, May 30 at the raise's 198000; Jun 13, Jun 30, Jul 15, Jul 31, Aug 15, Aug 29 at
    # the later profile's 190000: (6 x 198000 + 6 x 190000) / 24 = 2328000 / 24 = 97000
    await post_ok(auth_client, PERIODS, espp_period("2031 H2", "2031-03-01", "2031-08-31", "97000"))
    # Over before the raise takes effect: the raise does not touch it, whatever it stores.
    await post_ok(auth_client, PERIODS, espp_period("2030 Q3", "2030-06-01", "2030-11-30", "85000"))
    review = await post_ok(
        auth_client,
        EVENTS,
        {
            "label": "FY31 Focal",
            "current_base": "180000",
            "new_base": "198000",
            "base_effective_date": "2030-12-01",
        },
    )

    resp = await auth_client.get(f"{EVENTS}/{review['id']}/follow-ups")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    paycheck = body["paycheck"]
    replaced = {
        "person_id": me.id,
        "effective_date": "2030-12-01",
        "annual_salary": "198000.00",
        "notes": None,
    }
    # No profile on the raise date yet: the chip is a POST of `body`.
    assert {
        name: paycheck[name]
        for name in ("person_name", "exists", "existing_profile_id", "existing_salary")
    } == {
        "person_name": "Me",
        "exists": False,
        "existing_profile_id": None,
        "existing_salary": None,
    }
    assert {name: paycheck[name] for name in replaced if name != "notes"} == {
        name: value for name, value in replaced.items() if name != "notes"
    }
    # Every other field is the source profile's, spelled as its own GET spells it — plain
    # notation, so the untouched Roth 0 is "0.000000000", never "0E-9".
    copied = {name: source[name] for name in paycheck["body"] if name not in replaced}
    assert paycheck["body"] == copied | replaced
    assert (copied["trad_401k_pct"], copied["roth_401k_pct"]) == ("0.100000000", "0.000000000")
    assert body["espp_periods"] == [
        {
            "period_id": current["id"],
            "label": "2031 H1",
            "start_date": "2030-09-01",
            "end_date": "2031-02-28",
            "current_base": "90000.00",
            # Sep 13, Sep 30, Oct 15, Oct 31, Nov 15, Nov 29 at 180000; Dec 13, Dec 31, Jan 15,
            # Jan 31, Feb 14, Feb 28 at 198000: (6 x 180000 + 6 x 198000) / 24 = 94500
            "suggested_base": "94500.00",
            "contribution_pct": "0.100000000",
        },
        {
            "period_id": later["id"],
            "label": "2032 H1",
            "start_date": "2031-09-01",
            "end_date": "2032-02-29",
            "current_base": "90000.00",
            # Its 12 paydays all fall after the later profile's Jun 1 2031: the timeline's
            # 190000, not the review's 198000: 12 x 190000 / 24 = 95000
            "suggested_base": "95000.00",
            "contribution_pct": "0.100000000",
        },
    ]
    assert body["tax_year"] == 2030

    # Applying the chip is the paycheck router's own logged POST, with the body verbatim.
    added = await auth_client.post(PROFILES, json=paycheck["body"])
    assert added.status_code == 201, added.text
    again = (await auth_client.get(f"{EVENTS}/{review['id']}/follow-ups")).json()
    assert (
        again["paycheck"]["exists"],
        again["paycheck"]["existing_profile_id"],
        again["paycheck"]["existing_salary"],
    ) == (True, added.json()["id"], "198000.00")


async def test_a_past_raise_offers_only_the_open_espp_periods_and_no_roster_no_paycheck(
    auth_client, monkeypatch
):
    monkeypatch.setattr(clock, "product_today", lambda: date(2030, 10, 1))
    # Its paychecks from Jun 14 on were raised — but it is over: (6 x 170000 + 6 x 180000) / 24
    # = 87500 against 85000 would otherwise be offered.
    await post_ok(auth_client, PERIODS, espp_period("2030 H2", "2030-03-01", "2030-08-31", "85000"))
    current = await post_ok(
        auth_client, PERIODS, espp_period("2031 H1", "2030-09-01", "2031-02-28", "85000")
    )
    review = await post_ok(
        auth_client,
        EVENTS,
        {
            "label": "FY30 Focal",
            "current_base": "170000",
            "new_base": "180000",
            "base_effective_date": "2030-06-01",
        },
    )
    body = (await auth_client.get(f"{EVENTS}/{review['id']}/follow-ups")).json()
    # No roster (create_all seeds none): nobody to copy a paycheck profile for.
    assert body["paycheck"] is None
    # All 12 paydays after the raise: 12 x 180000 / 24 = 90000
    assert [
        (period["period_id"], period["current_base"], period["suggested_base"])
        for period in body["espp_periods"]
    ] == [(current["id"], "85000.00", "90000.00")]
    assert body["tax_year"] == 2030


async def test_a_review_without_a_raise_has_no_paycheck_or_espp_follow_ups(auth_client, me):
    await post_ok(
        auth_client, PROFILES, {"effective_date": "2030-01-01", "annual_salary": "180000"}
    )
    await post_ok(auth_client, PERIODS, espp_period("2031 H1", "2030-09-01", "2031-02-28", "85000"))
    unraised = await post_ok(
        auth_client,
        EVENTS,
        {"label": "FY31 Focal", "current_base": "180000", "base_effective_date": "2030-12-01"},
    )
    assert (await auth_client.get(f"{EVENTS}/{unraised['id']}/follow-ups")).json() == {
        "paycheck": None,
        "espp_periods": [],
        "tax_year": 2030,
    }
    undated = await post_ok(
        auth_client,
        EVENTS,
        {"label": "FY32 Focal", "focal_year": 2031, "current_base": "180000", "new_base": "190000"},
    )
    assert (await auth_client.get(f"{EVENTS}/{undated['id']}/follow-ups")).json() == {
        "paycheck": None,
        "espp_periods": [],
        "tax_year": None,
    }


async def test_follow_ups_of_an_unknown_review_are_a_404(auth_client):
    resp = await auth_client.get(f"{EVENTS}/999999/follow-ups")
    assert resp.status_code == 404
    assert resp.json()["detail"] == "comp event not found"


async def test_a_profile_on_the_raise_date_at_another_salary_does_not_record_the_raise(
    auth_client, me
):
    same_day = await post_ok(
        auth_client, PROFILES, {"effective_date": "2030-12-01", "annual_salary": "195000"}
    )
    review = await post_ok(
        auth_client,
        EVENTS,
        {
            "label": "FY31 Focal",
            "current_base": "180000",
            "new_base": "198000",
            "base_effective_date": "2030-12-01",
        },
    )
    paycheck = (await auth_client.get(f"{EVENTS}/{review['id']}/follow-ups")).json()["paycheck"]
    # The date matches but the salary does not: the raise is not what that profile records —
    # and profiles are unique per person and date, so POSTing `body` would be the paycheck
    # router's 409. The chip updates that profile instead (PATCH its annual_salary), and says
    # what it overwrites: the 195000 that profile holds.
    assert (
        paycheck["exists"],
        paycheck["existing_profile_id"],
        paycheck["existing_salary"],
        paycheck["annual_salary"],
    ) == (False, same_day["id"], "195000.00", "198000.00")
    clash = await auth_client.post(PROFILES, json=paycheck["body"])
    assert clash.status_code == 409, clash.text
