"""`GET /connections/months/{month}/spending` (2026-12-17 spending from transactions spec §9.5,
§14 "API"): the month's proposal beside what its books hold, as the Monthly update reads it.

src/api/spendingProposal.ts was written against §9.5 key for key, so the shapes are asserted
as exact key sets. The sums and sentences themselves are pinned in test_spending_proposal.py and
test_spending_store.py; these pin what the route serves. Invented names and figures only."""

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest

from app.models import (
    ChangeLog,
    MonthlyCashflow,
    MonthlySpending,
    MonthReview,
    SpendingSyncMonth,
)
from app.services import clock
from tests.connections_factories import configure_plaid, external, login
from tests.spending_feed_factories import bank_txn, category, feed, map_row, person

BASE = "/api/v1/connections"
NOV = date(2026, 11, 1)
URL = f"{BASE}/months/2026-11-01/spending"
TODAY = date(2026, 12, 17)
READ = datetime(2026, 12, 17, 14, 0, tzinfo=UTC)

KEYS = {
    "month",
    "active",
    "recorded_automatically",
    "recorded_on",
    "ready_on",
    "lines",
    "take_home",
    "summary",
    "waiting",
}
LINE_KEYS = {"category_id", "value", "count", "stored"}
TAKE_HOME_KEYS = {
    "value",
    "count",
    "by_person",
    "unassigned_value",
    "unassigned_count",
    "stored",
    "stored_by_person",
}
SUMMARY_KEYS = {"transactions", "accounts", "unplaced", "unplaced_value", "not_counted", "differs"}


@pytest.fixture(autouse=True)
def _production_on_a_fixed_day(monkeypatch):
    configure_plaid(monkeypatch)
    monkeypatch.setattr(clock, "product_today", lambda: TODAY)


class Household:
    """Groceries and Dining; Alex and Sam; Alex's Example Bank login with a checking account
    and a card, read today; Sam's Example Credit Union login with a checking account; groceries
    suggested from Plaid's list, pay as take-home."""

    async def make(self, db):
        self.groceries = await category(db, "Groceries")
        self.dining = await category(db, "Dining")
        self.alex = await person(db, "Alex")
        self.sam = await person(db, "Sam")
        self.bank = await login(db, "item-1", person_id=self.alex.id)
        self.checking = await external(db, self.bank, "a-1")
        self.checking.subtype = "checking"
        self.card = await external(db, self.bank, "c-1", kind="credit", name="Example Card")
        await feed(db, self.bank, read_at=READ)
        await map_row(
            db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=self.groceries.id
        )
        await map_row(db, "INCOME_SALARY", target="take_home")
        await db.flush()
        return self


@pytest.fixture
async def home(db) -> Household:
    return await Household().make(db)


async def spend(db, account, day: int, amount: str, **kwargs):
    return await bank_txn(db, account, spent_on=date(2026, 11, day), amount=amount, **kwargs)


async def pay(db, account, day: int, amount: str = "-2500.00"):
    return await spend(
        db,
        account,
        day,
        amount,
        description="EXAMPLE CORP PAYROLL 1120",
        merchant=None,
        pfc_primary="INCOME",
        pfc_detailed="INCOME_SALARY",
    )


async def store(db, amounts: dict[int, str], net_pay=None, by_person=None):
    for category_id, value in amounts.items():
        db.add(MonthlySpending(month=NOV, category_id=category_id, amount=Decimal(value)))
    if net_pay is not None:
        db.add(MonthlyCashflow(month=NOV, net_pay=Decimal(net_pay), net_pay_by_person=by_person))
    await db.flush()


async def proposal(auth_client, url: str = URL) -> dict:
    resp = await auth_client.get(url)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == KEYS
    assert set(body["take_home"]) == TAKE_HOME_KEYS
    assert set(body["summary"]) == SUMMARY_KEYS
    for line in body["lines"]:
        assert set(line) == LINE_KEYS
    return body


async def test_needs_a_session(client):
    assert (await client.get(URL)).status_code == 401


async def test_an_inactive_server_answers_inactive_with_empty_lines_and_zeros(auth_client, db):
    body = await proposal(auth_client)
    assert body == {
        "month": "2026-11-01",
        "active": False,
        "recorded_automatically": False,
        "recorded_on": None,
        "ready_on": "2026-12-05",
        "lines": [],
        "take_home": {
            "value": "0.00",
            "count": 0,
            "by_person": [],
            "unassigned_value": "0.00",
            "unassigned_count": 0,
            "stored": None,
            "stored_by_person": [],
        },
        "summary": {
            "transactions": 0,
            "accounts": 0,
            "unplaced": 0,
            "unplaced_value": "0.00",
            "not_counted": 0,
            "differs": 0,
        },
        "waiting": [],
    }


async def test_inactive_with_a_typed_month_still_names_what_is_stored(auth_client, db):
    groceries = await category(db, "Groceries")
    await store(db, {groceries.id: "640.00"}, net_pay="5000.00")
    await db.commit()
    body = await proposal(auth_client)
    assert body["active"] is False and body["lines"] == []
    assert body["take_home"]["stored"] == "5000.00"
    assert body["summary"]["differs"] == 0


async def test_a_typed_month(auth_client, db, home):
    await spend(db, home.card, 3, "60.00")
    await spend(db, home.checking, 20, "-10.00")  # a refund lowers the line
    await pay(db, home.checking, 15)
    await store(
        db,
        {home.groceries.id: "50.00", home.dining.id: "80.00"},
        net_pay="2500.00",
        by_person={str(home.alex.id): "2500.00"},
    )
    await db.commit()
    body = await proposal(auth_client)
    assert body["active"] is True
    assert (body["recorded_automatically"], body["recorded_on"]) == (False, None)
    assert body["lines"] == [
        {"category_id": home.groceries.id, "value": "50.00", "count": 2, "stored": "50.00"}
    ]
    assert body["take_home"] == {
        "value": "2500.00",
        "count": 1,
        "by_person": [{"person_id": home.alex.id, "value": "2500.00"}],
        "unassigned_value": "0.00",
        "unassigned_count": 0,
        "stored": "2500.00",
        "stored_by_person": [{"person_id": home.alex.id, "value": "2500.00"}],
    }
    # A typed month's other categories are the reader's business: Dining is not a difference.
    assert body["summary"] == {
        "transactions": 3,
        "accounts": 2,
        "unplaced": 0,
        "unplaced_value": "0.00",
        "not_counted": 0,
        "differs": 0,
    }
    assert body["waiting"] == []


async def test_a_line_with_no_stored_row_has_stored_null(auth_client, db, home):
    await spend(db, home.card, 3, "60.00")
    await db.commit()
    body = await proposal(auth_client)
    assert body["lines"][0]["stored"] is None
    assert body["take_home"]["stored"] is None
    assert body["summary"]["differs"] == 1


async def test_a_job_recorded_month(auth_client, db, home):
    await spend(db, home.card, 3, "72.40")
    await spend(db, home.card, 4, "12.00", pfc_primary="OTHER", pfc_detailed="OTHER_OTHER")
    await store(db, {home.groceries.id: "60.00", home.dining.id: "15.00"})
    db.add(
        SpendingSyncMonth(
            month=NOV,
            recorded_at=datetime(2026, 12, 5, 14, tzinfo=UTC),
            batch_id="00000000-0000-0000-0000-000000000001",
        )
    )
    # The record batch's own log row: without it nothing proves nobody else wrote since, and
    # the month would not be the job's (spending_ownership.taken_over).
    db.add(
        ChangeLog(
            batch_id=uuid.UUID("00000000-0000-0000-0000-000000000001"),
            source="scheduler",
            actor=None,
            label="Recorded Nov 2026 spending automatically",
            table_name="monthly_spending",
            pk={},
            op="insert",
            month=NOV,
            at=datetime(2026, 12, 5, 14, tzinfo=UTC),
        )
    )
    await db.commit()
    body = await proposal(auth_client)
    assert (body["recorded_automatically"], body["recorded_on"]) == (True, "2026-12-05")
    assert body["lines"] == [
        {"category_id": home.groceries.id, "value": "72.40", "count": 1, "stored": "60.00"}
    ]
    # Groceries moved and Dining has nothing behind it any more: the job wrote both.
    assert body["summary"]["differs"] == 2
    assert (body["summary"]["unplaced"], body["summary"]["unplaced_value"]) == (1, "12.00")


async def test_a_job_recorded_month_the_reader_confirmed_is_theirs(auth_client, db, home):
    await spend(db, home.card, 3, "72.40")
    await store(db, {home.groceries.id: "72.40"})
    db.add(
        SpendingSyncMonth(
            month=NOV,
            recorded_at=datetime(2026, 12, 5, 14, tzinfo=UTC),
            batch_id="00000000-0000-0000-0000-000000000001",
        )
    )
    db.add(MonthReview(month=NOV, spending_reviewed=True))
    await db.commit()
    body = await proposal(auth_client)
    assert (body["recorded_automatically"], body["recorded_on"]) == (False, "2026-12-05")


async def test_a_month_with_unassigned_pay(auth_client, db, home):
    unowned = await login(db, "item-2", institution="Example Credit Union")
    shared = await external(db, unowned, "a-2")
    shared.subtype = "checking"
    await feed(db, unowned, read_at=READ)
    await pay(db, home.checking, 15, "-5200.00")
    await pay(db, shared, 16, "-3200.00")
    await pay(db, shared, 30, "100.00")  # a reversed deposit lowers it
    await db.commit()
    take_home = (await proposal(auth_client))["take_home"]
    assert take_home == {
        "value": "8300.00",
        "count": 3,
        "by_person": [{"person_id": home.alex.id, "value": "5200.00"}],
        "unassigned_value": "3100.00",
        "unassigned_count": 2,
        "stored": None,
        "stored_by_person": [],
    }


async def test_stored_take_home_per_person_in_person_order(auth_client, db, home):
    await pay(db, home.checking, 15)
    await store(
        db,
        {},
        net_pay="8400.00",
        by_person={str(home.sam.id): "3200.00", str(home.alex.id): "5200.00"},
    )
    await db.commit()
    take_home = (await proposal(auth_client))["take_home"]
    assert take_home["stored"] == "8400.00"
    assert take_home["stored_by_person"] == [
        {"person_id": home.alex.id, "value": "5200.00"},
        {"person_id": home.sam.id, "value": "3200.00"},
    ]


async def test_the_waiting_sentences_are_served(auth_client, db, home, monkeypatch):
    monkeypatch.setattr(clock, "product_today", lambda: date(2026, 11, 20))
    await db.commit()
    body = await proposal(auth_client)
    assert body["waiting"] == ["November has not ended."]


@pytest.mark.parametrize("month", ["2026-11-15", "1999-12-01", "2200-02-01", "november"])
async def test_a_day_that_is_not_a_first_in_range_is_refused(auth_client, month):
    resp = await auth_client.get(f"{BASE}/months/{month}/spending")
    assert resp.status_code == 422


async def test_read_only(auth_client, db, home, forbid_writes):
    await spend(db, home.card, 3, "60.00")
    await db.commit()
    with forbid_writes():
        await proposal(auth_client)


async def test_phase_one_month_route_still_answers_beside_it(auth_client, db, home):
    await db.commit()
    resp = await auth_client.get(f"{BASE}/months/2026-11-01")
    assert resp.status_code == 200, resp.text
    assert "rows" in resp.json() and "lines" not in resp.json()
    assert "lines" in (await proposal(auth_client))
