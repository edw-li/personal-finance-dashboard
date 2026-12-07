"""Endpoint tests: loading + validation + the GET-never-rejects law. Composition RULES
are pinned in tests/calendar/ — here each type appears once to prove its loader (the
fold's held-filter, the sold-lot filter, the cadence gate, the snapshot probe)."""

import re
from datetime import UTC, date, datetime
from decimal import ROUND_DOWN, Decimal

import pytest
from sqlalchemy import select

from app.api import calendar as calendar_api
from app.models import (
    AppSetting,
    CardCredit,
    CreditCard,
    EsppLot,
    EsppOffering,
    LatestPrice,
    MonthlyCashflow,
    MonthlySpending,
    NetWorthSnapshot,
    PaycheckProfile,
    Person,
    PositionTransaction,
    RsuGrant,
    Security,
    SecurityDividendEvent,
    SpendingCategory,
    TaxBracket,
    TaxInput,
    TaxYear,
)
from app.seed import seed_tax_definitions
from app.services import rsu_vesting
from tests.portfolio_factories import acct

CALENDAR = "/api/v1/calendar"
TODAY = date(2026, 8, 24)  # a Monday; the router's clock is the product clock
# Feb 2026: every 2026 payment date AND the Apr 15 filing are still ahead.
FEBRUARY = date(2026, 2, 2)
# Jan 5 2026: the Jan 15 Q4 payment of tax year 2025 is still ahead of the clock.
JANUARY = date(2026, 1, 5)
APRIL = f"{CALENDAR}?start=2026-04-01&end=2026-04-30"
JANUARY_WINDOW = f"{CALENDAR}?start=2026-01-01&end=2026-01-31"
# Every 2dp figure a detail renders, in order — the sentence and the `amount` have to be
# the same numbers, which is the wiring the two filing-balance tests are about.
MONEY_RE = re.compile(r"\$([\d,]+\.\d{2})")


def money(rendered: str) -> Decimal:
    return Decimal(rendered.replace(",", ""))


async def seed_priceable_year(db, year: int, w2: str = "240000") -> None:
    """A year the engine can price: the input definitions, one W-2 wage and flat bracket
    tables at column scale (test_withholding_api's shape).

    The wage is its COMPONENTS since 2026-09-11 (taxes spec §1.1) — 24 checks against a
    salary of `w2` materializes to exactly `w2` of `latest_w2_income`, which nothing stores.
    """
    await seed_tax_definitions(db)
    db.add(TaxYear(year=year, filing_status="single"))
    await db.flush()
    db.add_all(
        [
            TaxInput(year=year, key="pay_periods", value=Decimal("24")),
            TaxInput(year=year, key="annual_salary", value=Decimal(w2)),
        ]
    )
    for name, table in {
        "federal": [("0.1000", "0.00")],
        "state": [("0.0500", "0.00")],
        "medicare": [("0.0145", "0.00")],
        "social_security": [("0.0620", "0.00"), ("0.0000", "168600.00")],
        "disability": [("0.0110", "0.00")],
        "capital_gains": [("0.1500", "0.00")],
    }.items():
        for index, (rate, threshold) in enumerate(table, start=1):
            db.add(
                TaxBracket(
                    year=year,
                    jurisdiction=name,
                    bracket_index=index,
                    rate=Decimal(rate),
                    threshold=Decimal(threshold),
                )
            )


def freeze_today(monkeypatch):
    # ONE clock symbol for the whole app (audit item 31): every module calls
    # `clock.product_today()` through the module, so this one patch moves them all.
    monkeypatch.setattr("app.services.clock.product_today", lambda: TODAY)


async def seed_primary(db) -> Person:
    """paycheck_profiles.person_id is NOT NULL and `create_all` seeds no roster."""
    person = Person(name="Me", is_primary=True)
    db.add(person)
    await db.flush()
    return person


async def test_calendar_requires_auth(client):
    resp = await client.get(f"{CALENDAR}?start=2026-08-01&end=2026-10-31")
    assert resp.status_code == 401


async def test_calendar_validates_the_span(auth_client):
    reversed_ = await auth_client.get(f"{CALENDAR}?start=2026-10-31&end=2026-08-01")
    assert reversed_.status_code == 422
    assert "start must be on or before end" in reversed_.json()["detail"]
    too_long = await auth_client.get(f"{CALENDAR}?start=2026-01-01&end=2027-02-06")
    assert too_long.status_code == 422
    assert "400 days" in too_long.json()["detail"]
    # 400 days exactly is allowed (<=, not <) — 2026-01-01 + 400d = 2027-02-05.
    boundary = await auth_client.get(f"{CALENDAR}?start=2026-01-01&end=2027-02-05")
    assert boundary.status_code == 200
    missing_end = await auth_client.get(f"{CALENDAR}?start=2026-01-01")
    assert missing_end.status_code == 422  # both params are required


@pytest.mark.parametrize("path", [CALENDAR, f"{CALENDAR}/export.ics"])
@pytest.mark.parametrize(
    ("start", "end", "field"),
    [
        ("9999-12-01", "9999-12-31", "start"),  # the generators step past year 9999
        ("0001-01-01", "0001-01-31", "start"),  # and before year 1
        ("1899-12-15", "1900-01-15", "start"),
        ("2100-12-01", "2101-01-31", "end"),
    ],
)
async def test_the_window_stays_inside_the_supported_years(auth_client, path, start, end, field):
    """A mistyped year 422s at the boundary, the house century fence, instead of a 500 from
    the date arithmetic in a generator."""
    resp = await auth_client.get(f"{path}?start={start}&end={end}")
    assert resp.status_code == 422
    assert resp.json()["detail"] == f"{field}: date must be between 1900-01-01 and 2100-12-31"


@pytest.mark.parametrize("path", [CALENDAR, f"{CALENDAR}/export.ics"])
async def test_the_last_supported_month_still_composes(auth_client, path):
    resp = await auth_client.get(f"{path}?start=2100-12-01&end=2100-12-31")
    assert resp.status_code == 200, resp.text


async def test_calendar_composes_the_whole_household_datebook(auth_client, db, monkeypatch):
    freeze_today(monkeypatch)
    # RSU: 400 sh @ 25% cliff from Mar 18 2026 — the Sep 16 quarterly lands in range.
    db.add(
        RsuGrant(
            kind="new_hire",
            label="2025 offer",
            focal_year=None,
            shares=400,
            grant_price=Decimal("100"),
            first_vest_date=date(2026, 3, 18),
            cliff_pct=Decimal("0.25"),
            vest_quantum=1,
        )
    )
    # A hand-edited grant the scheduler refuses — must degrade, never 500 (house law).
    db.add(
        RsuGrant(
            kind="refresh",
            label="broken",
            focal_year=None,
            shares=100,
            grant_price=Decimal("100"),
            first_vest_date=date(2026, 9, 16),
            cliff_pct=Decimal("0.30"),
            vest_quantum=1,
        )
    )
    # ESPP: one unsold lot qualifying in range, one SOLD lot (excluded), one offering
    # starting in range.
    db.add(
        EsppLot(
            purchase_date=date(2024, 8, 30),
            qualifying_date=date(2026, 9, 1),
            shares=Decimal("10"),
            subscription_price=Decimal("48.509"),
            purchase_fmv=Decimal("120"),
            purchase_price=Decimal("41.23265"),
        )
    )
    db.add(
        EsppLot(
            purchase_date=date(2024, 2, 29),
            qualifying_date=date(2026, 8, 28),
            shares=Decimal("10"),
            subscription_price=Decimal("48.509"),
            purchase_fmv=Decimal("120"),
            purchase_price=Decimal("41.23265"),
            sold_date=date(2025, 1, 2),
            sold_price=Decimal("130"),
        )
    )
    db.add(EsppOffering(offering_start=date(2026, 9, 1), subscription_price=Decimal("120")))
    # Ex-dividends: NVDA is held; GHOST has no position; GONE was fully sold out.
    nvda = Security(
        ticker="NVDA",
        name="NVDA Inc",
        holding_type="stock",
        next_ex_div_date=date(2026, 9, 3),
    )
    ghost = Security(
        ticker="GHOST",
        name="Ghost",
        holding_type="stock",
        next_ex_div_date=date(2026, 9, 10),
    )
    gone = Security(
        ticker="GONE",
        name="Gone",
        holding_type="stock",
        next_ex_div_date=date(2026, 9, 11),
    )
    db.add_all([nvda, ghost, gone])
    await db.flush()
    db.add(
        PositionTransaction(
            security_id=nvda.id,
            portfolio_account=acct("RH Taxable"),
            type="buy",
            shares=Decimal("10"),
            price=Decimal("100"),
            sort_index=10,
        )
    )
    db.add(
        PositionTransaction(
            security_id=gone.id,
            portfolio_account=acct("RH Taxable"),
            type="buy",
            shares=Decimal("5"),
            price=Decimal("100"),
            sort_index=20,
        )
    )
    db.add(
        PositionTransaction(
            security_id=gone.id,
            portfolio_account=acct("RH Taxable"),
            type="sell",
            shares=Decimal("5"),
            price=Decimal("110"),
            sort_index=30,
        )
    )
    # Semi-monthly profile (model default pay_periods_per_year=24) -> paydays; a June
    # snapshot and nothing after it -> the monthly reminder lists what is pending.
    db.add(
        PaycheckProfile(
            person_id=(await seed_primary(db)).id,
            effective_date=date(2026, 1, 1),
            annual_salary=Decimal("120000"),
        )
    )
    db.add(NetWorthSnapshot(month=date(2026, 6, 1)))
    await db.commit()

    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-09-30")
    assert resp.status_code == 200
    events = resp.json()["events"]
    by_type: dict[str, list[dict]] = {}
    for event in events:
        by_type.setdefault(event["type"], []).append(event)

    assert [(e["date"], e["detail"], e["amount"], e["key"]) for e in by_type["rsu_vest"]] == [
        ("2026-09-16", "25 sh — 2025 offer", None, "rsu:vest:2026-09-16")
    ]  # the broken grant is silently absent; no ticker → unpriced (amount null, never 0)
    assert [(e["date"], e["label"]) for e in by_type["espp_qualify"]] == [
        ("2026-09-01", "ESPP lot qualifies — 2024-08-30")
    ]  # the sold lot contributes nothing
    # Numeric(14,5) round-trips at column scale; the detail echoes it verbatim.
    assert [(e["date"], e["detail"]) for e in by_type["offering_start"]] == [
        ("2026-09-01", "subscription price 120.00000")
    ]
    assert [(e["date"], e["detail"]) for e in by_type["ex_dividend"]] == [
        ("2026-09-03", "NVDA")
    ]  # GHOST (never held) and GONE (folded to zero) are filtered out
    assert [e["date"] for e in by_type["payday"]] == [
        "2026-08-14",
        "2026-08-31",
        "2026-09-15",
        "2026-09-30",
    ]
    # 120000 / 24 checks, no deductions → net 5000 per check, folded across ONE person.
    assert {e["amount"] for e in by_type["payday"]} == {"5000.00"}
    assert by_type["payday"][0]["items"] == [
        {
            "label": "Me",
            "amount": "5000.00",
            "person_id": by_type["payday"][0]["items"][0]["person_id"],
            "detail": None,
        }
    ]
    assert resp.json()["quote_as_of"] is None
    assert [source["source"] for source in resp.json()["sources"]] == [
        "rsu",
        "espp",
        "dividend",
        "payroll",
        "tax",
        "card",
        "ritual",
        "custom",
    ]
    assert [(e["date"], e["detail"]) for e in by_type["tax_deadline"]] == [
        ("2026-09-15", "Q3 estimated payment")
    ]
    # The Aug 1 reminder (Aug 1 balances, July's spending & take-home) was due Aug 1 — pending,
    # re-dated to today with its key unchanged; Sep 1's is scheduled (2026-09-23 spec §T6). July's
    # own reminder (only June's balances are on file) lies before the window but is re-dated to a
    # today inside it, so it is drawn too — the window follows the event's date (review minor 1).
    # It asks only for June's spending & take-home, which the month status lists as due: Jul 1's
    # missing balances are a gap in the history, not a to-do — K asks only for this month's
    # (controller decision (a)).
    # Same-day reminders read oldest month first (code review, minor 1).
    assert [(e["date"], e["label"], e["key"], e["href"]) for e in by_type["update_due"]] == [
        (
            "2026-08-24",
            "Monthly update — June spending & take-home",
            "ritual:2026-06:2026-07-01",
            "/update",
        ),
        (
            "2026-08-24",
            "Monthly update — Aug 1 balances · July spending & take-home",
            "ritual:2026-07:2026-08-01",
            "/update",
        ),
        (
            "2026-09-01",
            "Monthly update — Sep 1 balances · August spending & take-home",
            "ritual:2026-08:2026-09-01",
            "/update",
        ),
    ]
    # No stored periods: the derived Mar–Aug 2026 slot's purchase is Aug 31 (Feb 27 is
    # clipped by the range — the clip works through the API too).
    assert [(e["date"], e["detail"]) for e in by_type["espp_purchase"]] == [
        ("2026-08-31", "Mar–Aug 2026")
    ]
    # The payload is sorted by (date, type, label) end to end — the monthly reminders by the
    # month they ask about (entity_ref), oldest first.
    assert events == sorted(
        events,
        key=lambda e: (
            e["date"],
            e["type"],
            e["entity_ref"] if e["type"] == "update_due" else e["label"],
        ),
    )


async def test_calendar_brackets_the_august_purchase_with_its_plan_dates(auth_client, monkeypatch):
    """2026-12-06 spec §10 through the API. Nothing stored, so August's purchase is the
    derived Mon Aug 31: its withdrawal deadline is Fri Aug 21, and the enrollment for the
    period from Sep 1 (2027's purchases) is Fri Aug 14."""
    freeze_today(monkeypatch)
    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-08-31")
    assert resp.status_code == 200, resp.text
    plan_dates = [
        (e["date"], e["type"], e["key"], e["short_label"])
        for e in resp.json()["events"]
        if e["type"] in {"espp_withdrawal", "espp_enrollment"}
    ]
    assert plan_dates == [
        ("2026-08-14", "espp_enrollment", "espp:enrollment:2026-08-14", "ESPP open enrollment"),
        ("2026-08-21", "espp_withdrawal", "espp:withdrawal:2026-08-21", "ESPP withdrawal deadline"),
    ]


async def test_calendar_omits_paydays_for_other_cadences(auth_client, db, monkeypatch):
    freeze_today(monkeypatch)
    db.add(
        PaycheckProfile(
            person_id=(await seed_primary(db)).id,
            effective_date=date(2026, 1, 1),
            annual_salary=Decimal("120000"),
            pay_periods_per_year=26,
        )
    )
    await db.commit()
    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-09-30")
    assert resp.status_code == 200
    assert [e for e in resp.json()["events"] if e["type"] == "payday"] == []


async def test_calendar_reminder_honours_the_saved_reminder_day(auth_client, db, monkeypatch):
    """The reminder day comes from the month status the router already loads (review minor 9):
    day 5 puts the Sep reminder on Sep 5 under its day-5 key, and the source line says so."""
    freeze_today(monkeypatch)  # Aug 24
    db.add(AppSetting(key="calendar_update_due_day", value={"value": 5}))
    db.add(NetWorthSnapshot(month=date(2026, 8, 1), recorded_on=date(2026, 8, 1)))
    await db.commit()
    body = (await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")).json()
    assert [(e["date"], e["key"]) for e in body["events"] if e["type"] == "update_due"] == [
        ("2026-09-05", "ritual:2026-08:2026-09-05")
    ]
    ritual = next(s for s in body["sources"] if s["source"] == "ritual")
    assert ritual["note"] == "reminder on day 5 of each month"


async def test_calendar_reminder_lists_the_pending_parts(auth_client, db, monkeypatch):
    """T6 (2026-09-23 spec): one reminder per month on the reminder day, listing that day's
    balances and the previous month's spending & take-home while they are pending — read from
    the month status /coverage computes. A July snapshot on its 1st and nothing else: the Aug 1
    reminder is overdue on both parts (balances from the 7th, flows from the 16th)."""
    freeze_today(monkeypatch)  # Aug 24
    db.add(NetWorthSnapshot(month=date(2026, 7, 1), recorded_on=date(2026, 7, 1)))
    await db.commit()
    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-09-30")
    events = [e for e in resp.json()["events"] if e["type"] == "update_due"]
    assert [(e["date"], e["label"], e["key"], e["detail"]) for e in events] == [
        (
            "2026-08-24",
            "Monthly update — Aug 1 balances · July spending & take-home",
            "ritual:2026-07:2026-08-01",
            "Overdue — Aug 1 balances were due Aug 1; July spending & take-home was due by Aug 15",
        ),
        (
            "2026-09-01",
            "Monthly update — Sep 1 balances · August spending & take-home",
            "ritual:2026-08:2026-09-01",
            None,
        ),
    ]
    assert events[0]["items"] == [
        {
            "label": "Aug 1 balances",
            "amount": None,
            "person_id": None,
            "detail": "not recorded yet",
        },
        {
            "label": "July spending & take-home",
            "amount": None,
            "person_id": None,
            "detail": "not entered",
        },
    ]


async def test_calendar_reminder_is_silent_once_both_parts_are_in(auth_client, db, monkeypatch):
    """Aug 1 balances recorded on the 1st and July entered in full: nothing is pending for
    the Aug 1 reminder, so it does not exist — only September's is scheduled."""
    freeze_today(monkeypatch)
    category = SpendingCategory(name="Food", slug="food", sort_order=1)
    db.add(category)
    await db.flush()
    db.add_all(
        [
            NetWorthSnapshot(month=date(2026, 7, 1), recorded_on=date(2026, 7, 1)),
            NetWorthSnapshot(month=date(2026, 8, 1), recorded_on=date(2026, 8, 1)),
            MonthlySpending(month=date(2026, 7, 1), category_id=category.id, amount=Decimal("5")),
            MonthlyCashflow(month=date(2026, 7, 1), net_pay=Decimal("100")),
        ]
    )
    await db.commit()
    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-09-30")
    assert [
        (e["date"], e["label"]) for e in resp.json()["events"] if e["type"] == "update_due"
    ] == [("2026-09-01", "Monthly update — Sep 1 balances · August spending & take-home")]


async def test_custom_event_crud_roundtrip(auth_client):
    created = await auth_client.post(
        f"{CALENDAR}/events",
        json={"date": "2026-09-12", "label": "  Car insurance renewal ", "detail": ""},
    )
    assert created.status_code == 201
    body = created.json()
    event_id = body["id"]
    # Whitespace trims; an empty detail stores as null.
    assert body == {
        "id": event_id,
        "date": "2026-09-12",
        "label": "Car insurance renewal",
        "detail": None,
        "person_id": None,
        "amount": None,
        "direction": "neutral",
        "recurrence": "none",
        "until": None,
    }

    listed = await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")
    assert [e for e in listed.json()["events"] if e["type"] == "custom"] == [
        {
            "date": "2026-09-12",
            "type": "custom",
            "source": "custom",
            "key": f"custom:{event_id}:2026-09-12",
            "entity_ref": str(event_id),
            "label": "Car insurance renewal",
            "short_label": "Car insurance renewal",
            "detail": None,
            "amount": None,
            "direction": "neutral",
            "basis": "confirmed",
            "items": [],
            "href": None,
            "id": event_id,
            "person_id": None,
            "recurrence": None,
            "until": None,
            "series_start": None,
            "done": False,
            "hidden": False,
            "note": None,
            "amount_overridden": False,
        }
    ]

    updated = await auth_client.patch(
        f"{CALENDAR}/events/{event_id}",
        json={"date": "2026-09-13", "label": "Renewal", "detail": "moved a day"},
    )
    assert updated.status_code == 200
    assert updated.json() == {
        "id": event_id,
        "date": "2026-09-13",
        "label": "Renewal",
        "detail": "moved a day",
        "person_id": None,
        "amount": None,
        "direction": "neutral",
        "recurrence": "none",
        "until": None,
    }

    # Full-replace also CLEARS: an emptied detail box stores as null (spec §9.3).
    cleared = await auth_client.patch(
        f"{CALENDAR}/events/{event_id}",
        json={"date": "2026-09-13", "label": "Renewal", "detail": ""},
    )
    assert cleared.status_code == 200
    assert cleared.json()["detail"] is None

    deleted = await auth_client.delete(f"{CALENDAR}/events/{event_id}")
    assert deleted.status_code == 204
    after = await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")
    assert [e for e in after.json()["events"] if e["type"] == "custom"] == []


async def test_custom_event_validation(auth_client):
    blank = await auth_client.post(
        f"{CALENDAR}/events", json={"date": "2026-09-12", "label": "   "}
    )
    assert blank.status_code == 422
    over = await auth_client.post(
        f"{CALENDAR}/events", json={"date": "2026-09-12", "label": "x" * 121}
    )
    assert over.status_code == 422
    long_detail = await auth_client.post(
        f"{CALENDAR}/events", json={"date": "2026-09-12", "label": "ok", "detail": "y" * 301}
    )
    assert long_detail.status_code == 422
    missing = await auth_client.patch(
        f"{CALENDAR}/events/999", json={"date": "2026-09-12", "label": "ok"}
    )
    assert missing.status_code == 404
    gone = await auth_client.delete(f"{CALENDAR}/events/999")
    assert gone.status_code == 404


async def test_custom_events_load_only_the_requested_range(auth_client):
    for day, label in (("2026-08-31", "before"), ("2026-09-15", "inside"), ("2026-10-01", "after")):
        resp = await auth_client.post(f"{CALENDAR}/events", json={"date": day, "label": label})
        assert resp.status_code == 201
    listed = await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")
    assert [e["label"] for e in listed.json()["events"] if e["type"] == "custom"] == ["inside"]


async def test_custom_event_requires_auth(client):
    resp = await client.post(f"{CALENDAR}/events", json={"date": "2026-09-12", "label": "nope"})
    assert resp.status_code == 401


async def test_calendar_labels_paydays_when_two_people_have_profiles(auth_client, db, monkeypatch):
    freeze_today(monkeypatch)
    me = Person(name="Me", is_primary=True)
    sam = Person(name="Sam", is_primary=False)
    db.add_all([me, sam])
    await db.flush()
    db.add_all(
        [
            PaycheckProfile(
                effective_date=date(2026, 1, 1),
                annual_salary=Decimal("120000"),
                person_id=me.id,
            ),
            PaycheckProfile(
                effective_date=date(2026, 2, 1),
                annual_salary=Decimal("90000"),
                person_id=sam.id,
            ),
        ]
    )
    await db.commit()

    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-08-31")
    assert resp.status_code == 200
    # Both are named — but same-day checks FOLD into one household chip (spec §7); the
    # per-person constituents ride in `items` (pinned in the folding test below).
    paydays = [e for e in resp.json()["events"] if e["type"] == "payday"]
    assert [(e["date"], e["label"], e["detail"]) for e in paydays] == [
        ("2026-08-14", "Payday — Me & Sam", "2 paychecks"),
        ("2026-08-31", "Payday — Me & Sam", "2 paychecks"),
    ]


async def test_calendar_uses_each_persons_IN_FORCE_profile_not_the_newest_row(
    auth_client, db, monkeypatch
):
    # "In force" (spec §4.4), not "the latest row in the table": a raise dated next year —
    # which may even change cadence — must not silence the checks landing this month.
    freeze_today(monkeypatch)
    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.flush()
    db.add_all(
        [
            PaycheckProfile(
                effective_date=date(2026, 1, 1),
                annual_salary=Decimal("120000"),
                pay_periods_per_year=24,
                person_id=me.id,
            ),
            PaycheckProfile(
                effective_date=date(2027, 1, 1),
                annual_salary=Decimal("150000"),
                pay_periods_per_year=26,
                person_id=me.id,
            ),
        ]
    )
    await db.commit()

    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-08-31")
    assert [e["date"] for e in resp.json()["events"] if e["type"] == "payday"] == [
        "2026-08-14",
        "2026-08-31",
    ]


async def test_a_future_only_profile_pays_nothing_before_it_starts(auth_client, db, monkeypatch):
    # A brand-new user whose only profile starts Dec 1 has no August paydays — nothing is paid
    # on or before a person's first profile (2026-09-23 spec §W1, which retired the old
    # "fall back to the coming profile" rule here) — and gets the checks that ARE coming.
    freeze_today(monkeypatch)
    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.flush()
    db.add(
        PaycheckProfile(
            effective_date=date(2026, 12, 1),
            annual_salary=Decimal("120000"),
            person_id=me.id,
        )
    )
    await db.commit()

    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-08-31")
    assert [e["date"] for e in resp.json()["events"] if e["type"] == "payday"] == []
    december = await auth_client.get(f"{CALENDAR}?start=2026-12-01&end=2026-12-31")
    assert [e["date"] for e in december.json()["events"] if e["type"] == "payday"] == [
        "2026-12-15",
        "2026-12-31",
    ]


async def test_paydays_start_after_each_persons_first_profile_and_follow_the_profile_in_force(
    auth_client, db, monkeypatch
):
    freeze_today(monkeypatch)  # 2026-08-24
    edward = Person(name="Edward", is_primary=True)
    grace = Person(name="Grace", is_primary=False)
    db.add_all([edward, grace])
    await db.flush()
    db.add_all(
        [
            # No deductions (model defaults), so net = gross = salary / 24.
            PaycheckProfile(
                person_id=edward.id,
                effective_date=date(2026, 1, 1),
                annual_salary=Decimal("120000"),
            ),
            PaycheckProfile(
                person_id=edward.id,
                effective_date=date(2026, 8, 17),
                annual_salary=Decimal("144000"),
            ),
            PaycheckProfile(
                person_id=grace.id,
                effective_date=date(2026, 9, 1),
                annual_salary=Decimal("24000"),
            ),
        ]
    )
    await db.commit()

    body = (await auth_client.get(f"{CALENDAR}?start=2026-07-01&end=2026-09-30")).json()
    paydays = [e for e in body["events"] if e["type"] == "payday"]
    items = [(e["date"], i["label"], i["amount"]) for e in paydays for i in e["items"]]
    # Grace's first check is Sep 15: nothing on or before her Sep 1 start.
    assert [(day, amount) for day, label, amount in items if label == "Grace"] == [
        ("2026-09-15", "1000.00"),
        ("2026-09-30", "1000.00"),
    ]
    # Edward's July checks are the Jan 1 profile's; from Aug 31 the Aug 17 raise pays.
    assert [(day, amount) for day, label, amount in items if label == "Edward"] == [
        ("2026-07-15", "5000.00"),
        ("2026-07-31", "5000.00"),
        ("2026-08-14", "5000.00"),
        ("2026-08-31", "6000.00"),
        ("2026-09-15", "6000.00"),
        ("2026-09-30", "6000.00"),
    ]


async def test_custom_event_person_tag_stamps_the_label(auth_client, db):
    me = Person(name="Me", is_primary=True)
    sam = Person(name="Sam", is_primary=False)
    db.add_all([me, sam])
    await db.commit()

    created = await auth_client.post(
        f"{CALENDAR}/events",
        json={"date": "2026-09-12", "label": "Dentist", "detail": None, "person_id": sam.id},
    )
    assert created.status_code == 201, created.text
    # The STORED label is what the user typed — the suffix is composed, never persisted, so
    # a rename of Sam re-reads correctly and a re-save cannot compound it.
    assert created.json() == {
        "id": created.json()["id"],
        "date": "2026-09-12",
        "label": "Dentist",
        "detail": None,
        "person_id": sam.id,
        "amount": None,
        "direction": "neutral",
        "recurrence": "none",
        "until": None,
    }
    event_id = created.json()["id"]

    listed = await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")
    custom = [e for e in listed.json()["events"] if e["type"] == "custom"]
    assert [(e["label"], e["person_id"]) for e in custom] == [("Dentist — Sam", sam.id)]

    # Full replace: an explicit null untags the row and the label goes back to bare.
    cleared = await auth_client.patch(
        f"{CALENDAR}/events/{event_id}",
        json={"date": "2026-09-12", "label": "Dentist", "detail": None, "person_id": None},
    )
    assert cleared.status_code == 200
    assert cleared.json()["person_id"] is None
    after = await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")
    assert [e["label"] for e in after.json()["events"] if e["type"] == "custom"] == ["Dentist"]


async def test_custom_event_person_must_exist(auth_client):
    ghost = await auth_client.post(
        f"{CALENDAR}/events", json={"date": "2026-09-12", "label": "ok", "person_id": 999}
    )
    assert ghost.status_code == 422
    assert ghost.json()["detail"] == "unknown person_id: 999"


async def test_calendar_prices_vests_from_the_employer_quote(auth_client, db, monkeypatch):
    freeze_today(monkeypatch)
    nvda = Security(ticker="NVDA", name="NVDA Inc", holding_type="stock")
    db.add_all([nvda, AppSetting(key="espp_ticker", value={"value": "NVDA"})])
    await db.flush()
    db.add(
        LatestPrice(
            security_id=nvda.id,
            price=Decimal("500.0000"),
            quoted_at=datetime(2026, 8, 21, 20, tzinfo=UTC),
            source="yfinance",
        )
    )
    db.add_all(
        [
            RsuGrant(
                kind="new_hire",
                label="2025 offer",
                focal_year=None,
                shares=400,
                grant_price=Decimal("100"),
                first_vest_date=date(2026, 3, 18),
                cliff_pct=Decimal("0.25"),
                vest_quantum=1,
            ),
            RsuGrant(
                kind="refresh",
                label="2026 refresh",
                focal_year=2026,
                shares=160,
                grant_price=Decimal("100"),
                first_vest_date=date(2026, 3, 18),
                cliff_pct=Decimal("0.25"),
                vest_quantum=1,
            ),
        ]
    )
    await db.commit()
    body = (await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")).json()
    [vest] = [e for e in body["events"] if e["type"] == "rsu_vest"]
    assert (vest["label"], vest["short_label"], vest["amount"], vest["basis"]) == (
        "RSU vest — 2 grants",
        "RSU vest · 2 grants",
        "17500.00",
        "estimated",
    )
    assert [(i["label"], i["amount"], i["detail"]) for i in vest["items"]] == [
        ("2025 offer", "12500.00", "25 sh"),
        ("2026 refresh", "5000.00", "10 sh"),
    ]
    assert body["quote_as_of"] == "2026-08-21T20:00:00Z"
    assert next(s for s in body["sources"] if s["source"] == "rsu") == {
        "source": "rsu",
        "status": "ok",
        "note": "valued at the NVDA quote",
    }


async def test_calendar_keys_a_moved_vest_on_the_day_it_really_vests(auth_client, db, monkeypatch):
    """The router loads the company's vest-date exceptions and resolves every grant through
    them: the event's date and key — the ICS UID stem — follow the ACTUAL day. Without the
    map the Sep 16 tranche would still sit on the 16th."""
    freeze_today(monkeypatch)
    db.add(
        RsuGrant(
            kind="new_hire",
            label="2025 offer",
            focal_year=None,
            shares=400,
            grant_price=Decimal("100"),
            first_vest_date=date(2026, 3, 18),
            cliff_pct=Decimal("0.25"),
            vest_quantum=1,
        )
    )
    await db.commit()
    moved = await auth_client.post(
        "/api/v1/comp/vest-date-exceptions",
        json={"scheduled_date": "2026-09-16", "actual_date": "2026-09-15"},
    )
    assert moved.status_code == 201, moved.text
    body = (await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")).json()
    assert [(e["date"], e["key"]) for e in body["events"] if e["type"] == "rsu_vest"] == [
        ("2026-09-15", "rsu:vest:2026-09-15")
    ]


async def test_calendar_folds_two_paydays_and_names_an_omitted_cadence(
    auth_client, db, monkeypatch
):
    freeze_today(monkeypatch)
    me = Person(name="Me", is_primary=True)
    sam = Person(name="Sam", is_primary=False)
    db.add_all([me, sam])
    await db.flush()
    db.add_all(
        [
            PaycheckProfile(
                effective_date=date(2026, 1, 1),
                annual_salary=Decimal("120000"),
                person_id=me.id,
            ),
            PaycheckProfile(
                effective_date=date(2026, 2, 1),
                annual_salary=Decimal("90000"),
                person_id=sam.id,
            ),
        ]
    )
    await db.commit()
    body = (await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-08-31")).json()
    paydays = [e for e in body["events"] if e["type"] == "payday"]
    assert [(e["date"], e["label"], e["short_label"], e["amount"]) for e in paydays] == [
        ("2026-08-14", "Payday — Me & Sam", "Payday · 2", "8750.00"),
        ("2026-08-31", "Payday — Me & Sam", "Payday · 2", "8750.00"),
    ]
    assert [(i["label"], i["amount"], i["person_id"]) for i in paydays[0]["items"]] == [
        ("Me", "5000.00", me.id),
        ("Sam", "3750.00", sam.id),
    ]
    assert next(s for s in body["sources"] if s["source"] == "payroll") == {
        "source": "payroll",
        "status": "ok",
        "note": None,
    }

    # Flip Sam to biweekly: her chips are omitted and the footer says so.
    sam_profile = (
        (await db.execute(select(PaycheckProfile).where(PaycheckProfile.person_id == sam.id)))
        .scalars()
        .one()
    )
    sam_profile.pay_periods_per_year = 26
    await db.commit()
    body = (await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-08-31")).json()
    assert [e["label"] for e in body["events"] if e["type"] == "payday"] == [
        "Payday — Me",
        "Payday — Me",
    ]
    assert next(s for s in body["sources"] if s["source"] == "payroll") == {
        "source": "payroll",
        "status": "partial",
        "note": "Sam: paid on another cadence — paydays omitted",
    }


async def test_calendar_names_a_cadence_that_changes_part_way(auth_client, db, monkeypatch):
    """Each payday follows the profile in force on it (§W1), so a switch to biweekly on Aug 1
    drops Sam's August paydays while her July ones still show — the footer must not say her
    paydays are omitted as if none were drawn (review nit)."""
    freeze_today(monkeypatch)
    me = Person(name="Me", is_primary=True)
    sam = Person(name="Sam", is_primary=False)
    db.add_all([me, sam])
    await db.flush()
    db.add_all(
        [
            PaycheckProfile(
                effective_date=date(2026, 1, 1), annual_salary=Decimal("120000"), person_id=me.id
            ),
            PaycheckProfile(
                effective_date=date(2026, 2, 1), annual_salary=Decimal("90000"), person_id=sam.id
            ),
            PaycheckProfile(
                effective_date=date(2026, 8, 1),
                annual_salary=Decimal("90000"),
                person_id=sam.id,
                pay_periods_per_year=26,
            ),
        ]
    )
    await db.commit()
    body = (await auth_client.get(f"{CALENDAR}?start=2026-07-01&end=2026-08-31")).json()
    sams = [
        e["date"]
        for e in body["events"]
        if e["type"] == "payday" and any(i["label"] == "Sam" for i in e["items"])
    ]
    assert sams == ["2026-07-15", "2026-07-31"]
    assert next(s for s in body["sources"] if s["source"] == "payroll") == {
        "source": "payroll",
        "status": "partial",
        "note": "Sam: paid on another cadence for part of the time — those paydays omitted",
    }


async def test_custom_event_money_and_recurrence_round_trip(auth_client):
    created = await auth_client.post(
        f"{CALENDAR}/events",
        json={
            "date": "2026-01-31",
            "label": "Rent",
            "amount": "2400",
            "direction": "out",
            "recurrence": "monthly",
            "until": "2026-04-30",
        },
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert (body["amount"], body["direction"], body["recurrence"], body["until"]) == (
        "2400.00",
        "out",
        "monthly",
        "2026-04-30",
    )
    listed = (await auth_client.get(f"{CALENDAR}?start=2026-02-01&end=2026-05-31")).json()["events"]
    rent = [e for e in listed if e["type"] == "custom"]
    assert [
        (e["date"], e["key"], e["amount"], e["series_start"], e["recurrence"]) for e in rent
    ] == [
        ("2026-02-28", f"custom:{body['id']}:2026-02-28", "2400.00", "2026-01-31", "monthly"),
        ("2026-03-31", f"custom:{body['id']}:2026-03-31", "2400.00", "2026-01-31", "monthly"),
        ("2026-04-30", f"custom:{body['id']}:2026-04-30", "2400.00", "2026-01-31", "monthly"),
    ]
    # Whole-series edit: the PATCH moves every occurrence.
    patched = await auth_client.patch(
        f"{CALENDAR}/events/{body['id']}",
        json={
            "date": "2026-01-31",
            "label": "Rent",
            "amount": "2500",
            "direction": "out",
            "recurrence": "monthly",
            "until": "2026-03-31",
        },
    )
    assert patched.status_code == 200
    listed = (await auth_client.get(f"{CALENDAR}?start=2026-02-01&end=2026-05-31")).json()["events"]
    assert [e["amount"] for e in listed if e["type"] == "custom"] == ["2500.00", "2500.00"]


async def test_custom_event_money_validation(auth_client):
    base = {"date": "2026-09-12", "label": "ok"}
    assert (
        await auth_client.post(f"{CALENDAR}/events", json={**base, "direction": "sideways"})
    ).status_code == 422
    assert (
        await auth_client.post(f"{CALENDAR}/events", json={**base, "recurrence": "daily"})
    ).status_code == 422
    # until without a series
    assert (
        await auth_client.post(f"{CALENDAR}/events", json={**base, "until": "2026-12-31"})
    ).status_code == 422
    # until before date
    assert (
        await auth_client.post(
            f"{CALENDAR}/events", json={**base, "recurrence": "weekly", "until": "2026-09-01"}
        )
    ).status_code == 422
    too_big = await auth_client.post(f"{CALENDAR}/events", json={**base, "amount": "10000000000"})
    assert too_big.status_code == 422  # Numeric(12,2) fence via quantize_money
    # `direction` carries the sign, so a negative amount would render an "out" event as
    # money coming IN — refused in the parser rather than stored and drawn backwards.
    negative = await auth_client.post(
        f"{CALENDAR}/events", json={**base, "amount": "-5", "direction": "out"}
    )
    assert negative.status_code == 422


async def test_calendar_card_events_and_the_card_health_row(auth_client, db, monkeypatch):
    freeze_today(monkeypatch)
    venture = CreditCard(
        name="Venture X",
        slug="venture-x",
        annual_fee=Decimal("395.00"),
        rewards_currency="miles",
        point_value_cents=Decimal("1.7"),
        opened_on=date(2024, 5, 12),
    )
    undated = CreditCard(
        name="SavorOne",
        slug="savorone",
        annual_fee=Decimal("0"),
        rewards_currency="cash",
        point_value_cents=Decimal("1"),
        opened_on=None,
    )
    archived = CreditCard(
        name="Old",
        slug="old",
        annual_fee=Decimal("95"),
        rewards_currency="cash",
        point_value_cents=Decimal("1"),
        opened_on=date(2020, 1, 15),
        is_active=False,
    )
    db.add_all([venture, undated, archived])
    await db.flush()
    counted = CardCredit(
        card_id=venture.id,
        label="$300 travel credit",
        annual_value=Decimal("300"),
        counts=True,
        reset_cadence="anniversary",
    )
    db.add_all(
        [
            counted,
            # counts=False is the "I never use this" toggle - it earns no calendar event.
            CardCredit(
                card_id=venture.id, label="ignored", annual_value=Decimal("50"), counts=False
            ),
        ]
    )
    await db.flush()
    venture_id, credit_id = venture.id, counted.id
    await db.commit()
    body = (await auth_client.get(f"{CALENDAR}?start=2026-05-01&end=2026-05-31")).json()
    cards = [e for e in body["events"] if e["source"] == "card"]
    assert [(e["type"], e["date"], e["key"], e["amount"], e["direction"]) for e in cards] == [
        ("card_anniversary", "2026-05-12", f"card:{venture_id}:2026-05-12", None, "neutral"),
        ("card_credit", "2026-05-12", f"card:credit-{credit_id}:2026-05-12", "300.00", "neutral"),
        ("card_fee", "2026-05-12", f"card:{venture_id}-fee:2026-05-12", "395.00", "out"),
    ]
    assert cards[0]["detail"] == "Year 2 with Venture X — falls off 5/24"
    # The archived card is filtered out; SavorOne has no opened date, so it produces nothing
    # and is named in the footer instead.
    assert [s["source"] for s in body["sources"]] == [
        "rsu",
        "espp",
        "dividend",
        "payroll",
        "tax",
        "card",
        "ritual",
        "custom",
    ]
    assert next(s for s in body["sources"] if s["source"] == "card") == {
        "source": "card",
        "status": "partial",
        "note": "1 card(s) without an opened date — no fee, anniversary or "
        "anniversary-cadence credit events",
    }


async def test_calendar_tax_amounts_ride_the_withholding_tracker(auth_client, db, monkeypatch):
    freeze_today(monkeypatch)
    # Without a 2026 tax year: dates only, and the footer says why.
    body = (await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")).json()
    q3 = next(e for e in body["events"] if e["key"] == "tax:2026-q3:2026-09-15")
    assert (q3["amount"], q3["basis"]) == (None, "scheduled")
    assert next(s for s in body["sources"] if s["source"] == "tax") == {
        "source": "tax",
        "status": "partial",
        "note": "no 2026 tax year entered — dates only",
    }

    # A priceable 2026 plus a semi-monthly profile.
    await seed_priceable_year(db, 2026)
    db.add(
        PaycheckProfile(
            person_id=(await seed_primary(db)).id,
            effective_date=date(2025, 1, 1),
            annual_salary=Decimal("240000"),
            withholding_pct=Decimal("0.05"),
        )
    )
    await db.commit()

    body = (await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")).json()
    q3 = next(e for e in body["events"] if e["key"] == "tax:2026-q3:2026-09-15")
    # 5% withholding against a ~15% liability: a shortfall, split across Sep 15 and Jan 15.
    assert q3["basis"] == "estimated" and Decimal(q3["amount"]) > 0
    assert q3["detail"].startswith("Shortfall $")
    assert "current-year leg — $" in q3["detail"]
    assert next(s for s in body["sources"] if s["source"] == "tax")["status"] == "ok"


async def test_calendar_prices_ex_dividends_from_the_latest_stored_per_share(
    auth_client, db, monkeypatch
):
    freeze_today(monkeypatch)
    nvda = Security(
        ticker="NVDA", name="NVDA Inc", holding_type="stock", next_ex_div_date=date(2026, 9, 3)
    )
    db.add(nvda)
    await db.flush()
    db.add(
        PositionTransaction(
            security_id=nvda.id,
            portfolio_account=acct("RH Taxable"),
            type="buy",
            shares=Decimal("10"),
            price=Decimal("100"),
            sort_index=10,
        )
    )
    db.add_all(
        [
            SecurityDividendEvent(
                security_id=nvda.id, ex_date=date(2026, 3, 4), per_share=Decimal("0.010000")
            ),
            # The announcement carries no amount, so the LATEST stored per-share prices it.
            SecurityDividendEvent(
                security_id=nvda.id, ex_date=date(2026, 6, 3), per_share=Decimal("0.020000")
            ),
        ]
    )
    await db.commit()
    body = (await auth_client.get(f"{CALENDAR}?start=2026-09-01&end=2026-09-30")).json()
    [ex] = [e for e in body["events"] if e["type"] == "ex_dividend"]
    assert (ex["amount"], ex["basis"], ex["detail"]) == (
        "0.20",
        "estimated",
        "NVDA · 10 sh × $0.020000",
    )
    assert next(s for s in body["sources"] if s["source"] == "dividend") == {
        "source": "dividend",
        "status": "ok",
        "note": None,
    }


async def test_the_rsu_health_note_names_the_missing_quote_and_the_refused_grant_together(
    auth_client, db, monkeypatch
):
    freeze_today(monkeypatch)
    db.add(
        RsuGrant(
            kind="new_hire",
            label="2025 offer",
            focal_year=None,
            shares=400,
            grant_price=Decimal("100"),
            first_vest_date=date(2026, 3, 18),
            cliff_pct=Decimal("0.25"),
            vest_quantum=1,
        )
    )
    db.add(
        RsuGrant(
            kind="refresh",
            label="broken",
            focal_year=None,
            shares=100,
            grant_price=Decimal("100"),
            first_vest_date=date(2026, 9, 16),
            cliff_pct=Decimal("0.30"),  # rsu_vesting refuses this row
            vest_quantum=1,
        )
    )
    await db.commit()
    body = (await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-09-30")).json()
    # Both gaps, not just the first one found: fixing the ticker would otherwise reveal the
    # refused grant only on the NEXT load.
    assert next(s for s in body["sources"] if s["source"] == "rsu") == {
        "source": "rsu",
        "status": "partial",
        "note": "no ESPP/employer ticker configured — vest values unknown; "
        "1 grant(s) cannot be scheduled",
    }


async def test_one_roster_read_and_one_schedule_call_per_grant_per_get(
    auth_client, db, monkeypatch
):
    """The loaders and the generators are on the same request: a roster read or a vest
    schedule computed twice is also two chances for the health footer and the events to
    disagree. No tax year is seeded, so `_tax_facts` bails before the withholding tracker
    (which reads the roster and schedules grants for its OWN card) and these counts are the
    calendar loaders' own."""
    freeze_today(monkeypatch)
    db.add(
        RsuGrant(
            kind="new_hire",
            label="2025 offer",
            focal_year=None,
            shares=400,
            grant_price=Decimal("100"),
            first_vest_date=date(2026, 3, 18),
            cliff_pct=Decimal("0.25"),
            vest_quantum=1,
        )
    )
    db.add(
        PaycheckProfile(
            person_id=(await seed_primary(db)).id,
            effective_date=date(2026, 1, 1),
            annual_salary=Decimal("120000"),
        )
    )
    await db.commit()

    roster_reads = 0
    schedule_calls = 0
    real_load_people = calendar_api.load_people
    real_schedule = rsu_vesting.schedule

    async def counting_load_people(db_):
        nonlocal roster_reads
        roster_reads += 1
        return await real_load_people(db_)

    def counting_schedule(grant, exceptions=None):
        nonlocal schedule_calls
        schedule_calls += 1
        return real_schedule(grant, exceptions)

    monkeypatch.setattr(calendar_api, "load_people", counting_load_people)
    monkeypatch.setattr(rsu_vesting, "schedule", counting_schedule)
    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-09-30")
    assert resp.status_code == 200
    assert (roster_reads, schedule_calls) == (1, 1)


async def test_the_apr_15_filing_balance_survives_a_missing_current_year_row(
    auth_client, db, monkeypatch
):
    """Feb 2026 with 2025 entered and 2026 not. The estimated-payment split is unknowable
    without a current year, but what last year's return owes is a settled fact and still
    has to land on Apr 15."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: FEBRUARY)
    await seed_priceable_year(db, 2025)  # no paycheck profile: the whole bill is unwithheld
    await db.commit()
    body = (await auth_client.get(APRIL)).json()
    q1 = next(e for e in body["events"] if e["key"] == "tax:2026-q1:2026-04-15")
    [balance] = MONEY_RE.findall(q1["detail"])
    assert q1["detail"] == f"files 2025: balance ≈ ${balance}"
    assert (money(q1["amount"]), q1["basis"]) == (money(balance), "estimated")
    assert money(q1["amount"]) > 0
    # The current year really is missing, and the footer still says so.
    assert next(s for s in body["sources"] if s["source"] == "tax") == {
        "source": "tax",
        "status": "partial",
        "note": "no 2026 tax year entered — dates only",
    }


async def test_a_january_q4_payment_is_priced_from_the_prior_years_facts(
    auth_client, db, monkeypatch
):
    """Jan 5 2026: the Jan 15 chip is tax year 2025's Q4, and 2025's facts are the only ones
    that can price it. Before the fix `_tax_facts` returned the CURRENT year only, so the
    payment lost its amount for the first fortnight of every year (2026-09-09 audit item 7).
    It is also the LAST remaining 2025 date, so it carries the whole shortfall."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: JANUARY)
    await seed_priceable_year(db, 2025)  # no paycheck profile: nothing withheld
    await db.commit()
    body = (await auth_client.get(JANUARY_WINDOW)).json()
    q4 = next(e for e in body["events"] if e["key"] == "tax:2025-q4:2026-01-15")
    shortfall, share = (money(m) for m in MONEY_RE.findall(q4["detail"]))
    assert q4["detail"] == (
        f"Shortfall ${shortfall:,.2f} to the current-year leg — ${share:,.2f} of it here"
    )
    assert share == shortfall > 0  # the only 2025 payment date still ahead
    assert (money(q4["amount"]), q4["basis"]) == (share, "estimated")
    # 2026 itself is not entered, and the footer still says so — the prior year's facts ride
    # alongside the current year's, they do not replace them. "dates only" would now be a
    # lie about the chip beside it, so the note names what IS priced.
    assert next(s for s in body["sources"] if s["source"] == "tax") == {
        "source": "tax",
        "status": "partial",
        "note": "no 2026 tax year entered — dates only; Jan 15 is priced from 2025",
    }


async def test_the_january_window_reads_the_prior_year_once(auth_client, db, monkeypatch):
    """Both January dates want 2025: the Q4 payment (its facts) and — in a window wide
    enough — Apr 15 (its balance). That is still ONE withholding computation per year
    (the loader's standing rule), and the Q1 chip keeps its balance."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: JANUARY)
    await seed_priceable_year(db, 2025)
    await seed_priceable_year(db, 2026)
    await db.commit()
    calls: list[int] = []
    real_estimate = calendar_api.withholding_estimate

    async def counting_estimate(db_, year, today):
        calls.append(year)
        return await real_estimate(db_, year, today)

    monkeypatch.setattr(calendar_api, "withholding_estimate", counting_estimate)
    body = (await auth_client.get(f"{CALENDAR}?start=2026-01-01&end=2026-04-30")).json()
    assert sorted(calls) == [2025, 2026]
    q4 = next(e for e in body["events"] if e["key"] == "tax:2025-q4:2026-01-15")
    q1 = next(e for e in body["events"] if e["key"] == "tax:2026-q1:2026-04-15")
    assert money(q4["amount"]) > 0
    assert "files 2025: balance" in q1["detail"]


async def test_a_january_q4_payment_that_has_passed_keeps_its_bare_date(
    auth_client, db, monkeypatch
):
    """Jan 20: Jan 15 is history. A past date is never priced (the generator's rule), and
    the prior year's facts are not fetched for it either."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 1, 20))
    await seed_priceable_year(db, 2025)
    await db.commit()
    body = (await auth_client.get(JANUARY_WINDOW)).json()
    q4 = next(e for e in body["events"] if e["key"] == "tax:2025-q4:2026-01-15")
    assert (q4["amount"], q4["basis"]) == (None, "scheduled")
    assert q4["detail"] == "Q4 2025 estimated payment"


async def test_a_first_profile_dated_after_last_years_checks_withholds_nothing_for_that_year(
    auth_client, db, monkeypatch
):
    """§W1 reaches the calendar's prior-year amounts too (spec-review minor 3). A first profile
    dated Jan 1 2026 pays none of 2025's grid checks (the last one is Dec 31), so 2025's Apr 15
    balance is its WHOLE bill — the same as a household with no profile at all — where the
    same profile dated Jan 1 2025 would have withheld through the year."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: FEBRUARY)
    await seed_priceable_year(db, 2025)
    await db.commit()

    def filing_chip(body: dict) -> dict:
        return next(e for e in body["events"] if e["key"] == "tax:2026-q1:2026-04-15")

    bare = filing_chip((await auth_client.get(APRIL)).json())
    profile = PaycheckProfile(
        person_id=(await seed_primary(db)).id,
        effective_date=date(2026, 1, 1),
        annual_salary=Decimal("240000"),
        withholding_pct=Decimal("0.05"),
    )
    db.add(profile)
    await db.commit()
    late = filing_chip((await auth_client.get(APRIL)).json())
    assert (late["detail"], late["amount"]) == (bare["detail"], bare["amount"])
    assert money(late["amount"]) > 0

    profile.effective_date = date(2025, 1, 1)
    await db.commit()
    early = filing_chip((await auth_client.get(APRIL)).json())
    assert money(early["amount"]) < money(late["amount"])


async def test_apr_15_carries_the_prior_years_balance_beside_this_years_share(
    auth_client, db, monkeypatch
):
    """The prior-year `withholding_estimate` call end to end: with BOTH years entered, Apr
    15 is this year's Q1 share of the safe-harbor shortfall PLUS last year's balance."""
    monkeypatch.setattr("app.services.clock.product_today", lambda: FEBRUARY)
    await seed_priceable_year(db, 2025)
    await seed_priceable_year(db, 2026)
    db.add(
        PaycheckProfile(
            person_id=(await seed_primary(db)).id,
            effective_date=date(2025, 1, 1),
            annual_salary=Decimal("240000"),
            withholding_pct=Decimal("0.05"),
        )
    )
    await db.commit()
    body = (await auth_client.get(APRIL)).json()
    q1 = next(e for e in body["events"] if e["key"] == "tax:2026-q1:2026-04-15")
    shortfall, share, balance = (money(m) for m in MONEY_RE.findall(q1["detail"]))
    assert q1["detail"] == (
        f"Shortfall ${shortfall:,.2f} to the current-year leg — ${share:,.2f} of it here"
        f" · files 2025: balance ≈ ${balance:,.2f}"
    )
    # In February all four 2026 payment dates are ahead, so Q1 carries a truncated quarter.
    assert share == (shortfall / 4).quantize(Decimal("0.01"), rounding=ROUND_DOWN)
    assert balance > 0
    assert money(q1["amount"]) == share + balance
    assert next(s for s in body["sources"] if s["source"] == "tax")["status"] == "ok"
