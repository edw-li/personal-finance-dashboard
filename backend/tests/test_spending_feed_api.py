"""The Connections page's Spending card over HTTP (2026-12-17 spending from transactions spec
§9.1-§9.3, §9.6, §14 "API").

src/api/spendingFeed.ts was written against §9 key for key, so the shapes are asserted as exact
key sets. Every name, merchant and figure is invented; no test reaches a provider."""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.models import ChangeLog, MonthlySpending, SpendingCategoryMap, SpendingRule
from app.services import clock
from tests.connections_factories import configure_plaid, external, login
from tests.spending_feed_factories import (
    bank_txn,
    category,
    counts,
    feed,
    map_row,
    person,
    rule,
)

BASE = "/api/v1/connections/spending"
TODAY = date(2027, 1, 14)
CURSOR = "CURSORTEXT-9q4z"

CARD_KEYS = {"active", "accounts", "feeds", "category_map", "rules", "counts"}
ACCOUNT_KEYS = {
    "connection_account_id",
    "connection_id",
    "institution_name",
    "name",
    "mask",
    "kind",
    "subtype",
    "counts",
    "by_default",
    "default_counts",
    "same_as",
    "transactions",
    "oldest_on",
    "newest_on",
}
FEED_KEYS = {"connection_id", "institution_name", "status", "read_at", "detail"}
MAP_KEYS = {
    "pfc",
    "primary",
    "primary_label",
    "label",
    "target",
    "category_id",
    "chosen_by",
    "transactions",
}
RULE_KEYS = {
    "id",
    "match",
    "pattern",
    "label",
    "target",
    "category_id",
    "person_id",
    "transactions",
}
COMPARE_MONTH_KEYS = {
    "month",
    "covered_from",
    "transactions",
    "unplaced",
    "entered_total",
    "feed_total",
    "rows",
}


@pytest.fixture
def plaid(monkeypatch):
    """This server reads Plaid's production environment, and the product day is pinned."""
    configure_plaid(monkeypatch)
    monkeypatch.setattr(clock, "product_today", lambda: TODAY)


def coded(resp, status: int, code: str) -> dict:
    assert resp.status_code == status, resp.text
    detail = resp.json()["detail"]
    assert isinstance(detail, dict) and detail["code"] == code, detail
    assert isinstance(detail["message"], str) and detail["message"]
    return detail


async def bank_with_accounts(db, *, person_id: int | None = None, institution="Example Bank"):
    """A live production Plaid login with a checking account, a card and a savings account."""
    bank = await login(db, "item-1", institution=institution, person_id=person_id)
    checking = await external(db, bank, "a-1", name="Everyday Checking")
    checking.subtype, checking.mask = "checking", "1234"
    card = await external(db, bank, "c-1", kind="credit", name="Example Card")
    savings = await external(db, bank, "s-1", name="Example Savings")
    savings.subtype = "savings"
    await db.flush()
    return bank, checking, card, savings


# --- auth ----------------------------------------------------------------------------------

ROUTES = [
    ("GET", "", None),
    ("PUT", "/accounts/1", {"counts": True}),
    ("PUT", "/category-map/FOOD_AND_DRINK_GROCERIES", {"target": None, "category_id": None}),
    ("POST", "/rules", {"match": "merchant", "pattern": "example market", "target": "not_counted"}),
    ("DELETE", "/rules/1", None),
    ("GET", "/compare", None),
]


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
async def test_every_route_needs_a_session(client, method, path, body):
    resp = await client.request(method, BASE + path, json=body)
    assert resp.status_code == 401


# --- GET /connections/spending -------------------------------------------------------------


async def test_with_nothing_linked_the_card_is_inactive_and_empty(auth_client, plaid):
    resp = await auth_client.get(BASE)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "active": False,
        "accounts": [],
        "feeds": [],
        "category_map": [],
        "rules": [],
        "counts": {"transactions": 0, "unplaced": 0, "unplaced_months": []},
    }


async def test_the_card_answers_the_contract(auth_client, db, plaid):
    groceries = await category(db, "Groceries")
    dining = await category(db, "Dining")
    alex = await person(db, "Alex")
    bank, checking, card, savings = await bank_with_accounts(db, person_id=alex.id)
    read_at = datetime(2027, 1, 14, 14, 0, tzinfo=UTC)
    await feed(db, bank, status="complete", read_at=read_at, cursor=CURSOR)
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=groceries.id)
    await map_row(
        db,
        "FOOD_AND_DRINK_RESTAURANT",
        target="category",
        category_id=dining.id,
        chosen_by="you",
    )
    await map_row(db, "INCOME_SALARY", target="take_home", chosen_by="you")
    await map_row(db, "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY", target=None)
    cafe = await rule(
        db,
        match="merchant",
        pattern="example cafe",
        target="category",
        category_id=dining.id,
        label="Example Cafe",
    )
    water = await rule(db, match="text", pattern="city water", target="not_counted")

    restaurant = {"pfc_primary": "FOOD_AND_DRINK", "pfc_detailed": "FOOD_AND_DRINK_RESTAURANT"}
    utilities = {
        "pfc_primary": "RENT_AND_UTILITIES",
        "pfc_detailed": "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY",
        "merchant": None,
    }
    # The list places these two (suggested).
    await bank_txn(db, checking, spent_on=date(2026, 11, 3), amount="54.10")
    await bank_txn(db, card, spent_on=date(2026, 11, 20), amount="20.00")
    # A rule wins over the list.
    await bank_txn(db, card, spent_on=date(2026, 12, 2), amount="12.50", merchant="Example Cafe")
    await bank_txn(
        db,
        checking,
        spent_on=date(2026, 10, 15),
        amount="40.00",
        description="CITY WATER 0042",
        **utilities,
    )
    # A list row that asks each time places nothing: this one waits for the reader.
    await bank_txn(
        db,
        checking,
        spent_on=date(2026, 10, 20),
        amount="61.00",
        description="EXAMPLE POWER",
        **utilities,
    )
    # The reader's own list row.
    await bank_txn(
        db,
        card,
        spent_on=date(2026, 12, 10),
        amount="18.00",
        merchant="Example Diner",
        **restaurant,
    )
    # A code with no list row: waits for the reader.
    await bank_txn(
        db,
        checking,
        spent_on=date(2026, 12, 12),
        amount="9.99",
        merchant=None,
        description="EXAMPLE THING",
        pfc_primary="OTHER",
        pfc_detailed="OTHER_OTHER",
    )
    # An account that does not count (its row is left out of every count but the account's
    # own), and the reader's own decision: neither is the list's.
    await bank_txn(db, savings, spent_on=date(2026, 9, 1), amount="5.00")
    await bank_txn(
        db,
        checking,
        spent_on=date(2026, 11, 25),
        amount="7.00",
        decision="category",
        decision_category_id=groceries.id,
    )
    await bank_txn(
        db,
        checking,
        spent_on=date(2026, 11, 30),
        amount="-2000.00",
        merchant="Example Corp Payroll",
        description="EXAMPLE CORP PAYROLL",
        pfc_primary="INCOME",
        pfc_detailed="INCOME_SALARY",
    )
    await db.commit()

    resp = await auth_client.get(BASE)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == CARD_KEYS
    assert body["active"] is True
    assert [set(row) for row in body["accounts"]] == [ACCOUNT_KEYS] * 3
    assert body["accounts"] == [
        {
            "connection_account_id": checking.id,
            "connection_id": bank.id,
            "institution_name": "Example Bank",
            "name": "Everyday Checking",
            "mask": "1234",
            "kind": "depository",
            "subtype": "checking",
            "counts": True,
            "by_default": True,
            "default_counts": True,
            "same_as": None,
            "transactions": 6,
            "oldest_on": "2026-10-15",
            "newest_on": "2026-12-12",
        },
        {
            "connection_account_id": card.id,
            "connection_id": bank.id,
            "institution_name": "Example Bank",
            "name": "Example Card",
            "mask": None,
            "kind": "credit",
            "subtype": None,
            "counts": True,
            "by_default": True,
            "default_counts": True,
            "same_as": None,
            "transactions": 3,
            "oldest_on": "2026-11-20",
            "newest_on": "2026-12-10",
        },
        {
            "connection_account_id": savings.id,
            "connection_id": bank.id,
            "institution_name": "Example Bank",
            "name": "Example Savings",
            "mask": None,
            "kind": "depository",
            "subtype": "savings",
            "counts": False,
            "by_default": True,
            "default_counts": False,
            "same_as": None,
            "transactions": 1,
            "oldest_on": "2026-09-01",
            "newest_on": "2026-09-01",
        },
    ]
    assert body["feeds"] == [
        {
            "connection_id": bank.id,
            "institution_name": "Example Bank",
            "status": "complete",
            "read_at": "2027-01-14T14:00:00Z",
            "detail": None,
        }
    ]
    assert body["category_map"] == [
        {
            "pfc": "FOOD_AND_DRINK_GROCERIES",
            "primary": "FOOD_AND_DRINK",
            "primary_label": "Food and drink",
            "label": "Food and drink · Groceries",
            "target": "category",
            "category_id": groceries.id,
            "chosen_by": "suggested",
            "transactions": 2,
        },
        {
            "pfc": "FOOD_AND_DRINK_RESTAURANT",
            "primary": "FOOD_AND_DRINK",
            "primary_label": "Food and drink",
            "label": "Food and drink · Restaurant",
            "target": "category",
            "category_id": dining.id,
            "chosen_by": "you",
            "transactions": 1,
        },
        {
            "pfc": "INCOME_SALARY",
            "primary": "INCOME",
            "primary_label": "Income",
            "label": "Income · Salary",
            "target": "take_home",
            "category_id": None,
            "chosen_by": "you",
            "transactions": 1,
        },
        {
            "pfc": "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY",
            "primary": "RENT_AND_UTILITIES",
            "primary_label": "Rent and utilities",
            "label": "Rent and utilities · Gas and electricity",
            "target": None,
            "category_id": None,
            "chosen_by": "suggested",
            # A row that asks each time says how many transactions are waiting on it.
            "transactions": 1,
        },
    ]
    assert body["rules"] == [
        {
            "id": cafe.id,
            "match": "merchant",
            "pattern": "example cafe",
            "label": "Example Cafe",
            "target": "category",
            "category_id": dining.id,
            "person_id": None,
            "transactions": 1,
        },
        {
            "id": water.id,
            "match": "text",
            "pattern": "city water",
            "label": "city water",  # no label kept: the pattern stands in
            "target": "not_counted",
            "category_id": None,
            "person_id": None,
            "transactions": 1,
        },
    ]
    # Nine of the ten stored: the savings account's one is on an account that does not count
    # (its own row above still says it holds one).
    assert body["counts"] == {
        "transactions": 9,
        "unplaced": 2,
        "unplaced_months": ["2026-12-01", "2026-10-01"],
    }
    assert CURSOR not in resp.text


async def test_the_card_lists_only_live_plaid_logins_of_this_environment(auth_client, db, plaid):
    bank, checking, _, _ = await bank_with_accounts(db)
    await feed(db, bank)
    removed = await login(db, "item-2", institution="Example Credit Union", status="removed")
    removed_account = await external(db, removed, "r-1")
    removed_account.subtype = "checking"  # an account that counts, on a login now removed
    sandbox = await login(db, "item-3", environment="sandbox", institution="Example Sandbox")
    sandbox_account = await external(db, sandbox, "x-1")
    sandbox_account.subtype = "checking"
    await feed(db, sandbox)
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    await external(db, brokerage, "b-1", kind="investment")
    await bank_txn(db, checking, spent_on=date(2026, 12, 1), amount="10.00")
    # A removed login's rows still count (months already worked out stay explainable), but
    # a login of the other Plaid environment never reaches these books.
    await bank_txn(db, removed_account, spent_on=date(2026, 12, 2), amount="11.00")
    await bank_txn(db, sandbox_account, spent_on=date(2026, 12, 3), amount="12.00")
    await db.commit()

    body = (await auth_client.get(BASE)).json()
    assert {row["connection_id"] for row in body["accounts"]} == {bank.id}
    assert [row["connection_id"] for row in body["feeds"]] == [bank.id]
    assert body["counts"]["transactions"] == 2


async def test_feeds_say_each_logins_state_and_a_login_not_yet_read_is_waiting(
    auth_client, db, plaid
):
    first = await login(db, "item-1", institution="Example Bank")
    await external(db, first, "a-1")
    second = await login(db, "item-2", institution="Example Credit Union")
    await feed(
        db, second, status="none", detail="This login does not share transactions.", cursor=None
    )
    third = await login(db, "item-3", institution="Example Savings Bank")
    await feed(db, third, status="recent", detail="Plaid could not be reached; try again.")
    await db.commit()

    body = (await auth_client.get(BASE)).json()
    assert [set(row) for row in body["feeds"]] == [FEED_KEYS] * 3
    assert body["feeds"] == [
        {
            "connection_id": first.id,
            "institution_name": "Example Bank",
            "status": "waiting",
            "read_at": None,
            "detail": None,
        },
        {
            "connection_id": second.id,
            "institution_name": "Example Credit Union",
            "status": "none",
            "read_at": None,
            "detail": "This login does not share transactions.",
        },
        {
            "connection_id": third.id,
            "institution_name": "Example Savings Bank",
            "status": "recent",
            "read_at": None,
            "detail": "Plaid could not be reached; try again.",
        },
    ]
    # No login has both a readable feed and an account that counts (the first one's account
    # has no subtype, so it does not count by default; the third has none): inactive.
    assert body["active"] is False


async def test_an_account_with_no_transactions_has_no_dates(auth_client, db, plaid):
    bank, *_ = await bank_with_accounts(db)
    await feed(db, bank)
    await db.commit()
    body = (await auth_client.get(BASE)).json()
    assert body["active"] is True
    assert [(r["transactions"], r["oldest_on"], r["newest_on"]) for r in body["accounts"]] == [
        (0, None, None)
    ] * 3


async def test_unplaced_months_are_newest_first_and_at_most_24(auth_client, db, plaid):
    bank, checking, *_ = await bank_with_accounts(db)
    await feed(db, bank)
    for index in range(26):
        year, month = divmod(2024 * 12 + index, 12)
        await bank_txn(
            db,
            checking,
            spent_on=date(year, month + 1, 15),
            amount="3.00",
            pfc_primary="OTHER",
            pfc_detailed="OTHER_OTHER",
        )
    await db.commit()
    counted = (await auth_client.get(BASE)).json()["counts"]
    assert counted["transactions"] == counted["unplaced"] == 26
    assert len(counted["unplaced_months"]) == 24
    assert counted["unplaced_months"][0] == "2026-02-01"
    assert counted["unplaced_months"][-1] == "2024-03-01"


async def test_what_no_longer_exists_is_still_listed_and_places_nothing(auth_client, db, plaid):
    """An account the provider stopped listing keeps counting for what it holds (§6.1), so
    it keeps its switch; a rule whose category is gone applies to nothing (§6.3) until the
    next read's prune removes it."""
    bank = await login(db, "item-1")
    gone = await external(db, bank, "a-1", kind="credit", name="Old Card", is_gone=True)
    await feed(db, bank)
    orphan = await rule(
        db, match="merchant", pattern="example market", target="category", category_id=999_999
    )
    await bank_txn(db, gone, spent_on=date(2026, 12, 1), amount="10.00", pfc_detailed=None)
    await db.commit()

    body = (await auth_client.get(BASE)).json()
    assert [(row["name"], row["counts"], row["transactions"]) for row in body["accounts"]] == [
        ("Old Card", True, 1)
    ]
    assert [(row["id"], row["transactions"]) for row in body["rules"]] == [(orphan.id, 0)]
    assert body["counts"]["unplaced"] == 1
    resp = await auth_client.put(f"{BASE}/accounts/{gone.id}", json={"counts": False})
    assert resp.status_code == 200, resp.text
    assert resp.json()["counts"] is False


# --- PUT /connections/spending/accounts/{id} -----------------------------------------------


async def test_the_account_switch_overrides_the_default_and_null_returns_to_it(
    auth_client, db, plaid
):
    bank, checking, _, savings = await bank_with_accounts(db)
    await feed(db, bank)
    await bank_txn(db, checking, spent_on=date(2026, 12, 1), amount="10.00")
    await db.commit()
    url = f"{BASE}/accounts/{checking.id}"

    resp = await auth_client.put(url, json={"counts": False})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == ACCOUNT_KEYS
    assert (body["counts"], body["by_default"], body["transactions"]) == (False, False, 1)
    # What it counts as with no word from the reader is said whatever the reader's word is.
    assert body["default_counts"] is True
    card = (await auth_client.get(BASE)).json()
    assert card["accounts"][0] == body
    assert card["counts"]["unplaced"] == 0  # its transaction is no longer the reader's to place

    # A word equal to the default is still the reader's word.
    body = (await auth_client.put(url, json={"counts": True})).json()
    assert (body["counts"], body["by_default"]) == (True, False)

    body = (await auth_client.put(url, json={"counts": None})).json()
    assert (body["counts"], body["by_default"]) == (True, True)
    # Back to the default when there was no word is no change at all.
    body = (await auth_client.put(url, json={"counts": None})).json()
    assert (body["counts"], body["by_default"]) == (True, True)

    body = (await auth_client.put(f"{BASE}/accounts/{savings.id}", json={"counts": True})).json()
    assert (body["counts"], body["by_default"]) == (True, False)
    assert body["default_counts"] is False  # a savings account's own default, switched on or not


async def test_the_same_account_under_a_second_login_is_listed_standing_behind_the_first(
    auth_client, db, plaid
):
    bank, checking, _, _ = await bank_with_accounts(db)
    other = await login(db, "item-2", institution="Example Bank")
    bank.institution_id = other.institution_id = "ins_example"
    double = await external(db, other, "b-1", name="Everyday Checking")
    double.subtype, double.mask = "checking", "1234"
    await feed(db, bank)
    await feed(db, other)
    await bank_txn(db, checking, spent_on=date(2026, 12, 1), amount="10.00")
    await bank_txn(db, double, spent_on=date(2026, 12, 1), amount="10.00")
    await db.commit()

    card = (await auth_client.get(BASE)).json()
    by_id = {row["connection_account_id"]: row for row in card["accounts"]}
    assert by_id[checking.id]["same_as"] is None
    assert (by_id[checking.id]["counts"], by_id[checking.id]["by_default"]) == (True, True)
    listed = by_id[double.id]
    assert (listed["counts"], listed["by_default"], listed["same_as"]) == (False, True, checking.id)
    # A checking account counts by default; one standing behind another login does not.
    assert (by_id[checking.id]["default_counts"], listed["default_counts"]) == (True, False)
    # Its own stored transaction is still said on its row; the card counts the purchase once.
    assert listed["transactions"] == 1
    assert card["counts"]["transactions"] == 1

    # The reader says they are two accounts: it counts, and the card still says whose double
    # it would be.
    body = (await auth_client.put(f"{BASE}/accounts/{double.id}", json={"counts": True})).json()
    assert (body["counts"], body["by_default"], body["same_as"]) == (True, False, checking.id)
    # Switched on, it still says its default is off: switching it off again is "back to the
    # default" for the interface, which keeps it filling the first login's earlier days.
    assert body["default_counts"] is False
    assert (await auth_client.get(BASE)).json()["counts"]["transactions"] == 2

    body = (await auth_client.put(f"{BASE}/accounts/{double.id}", json={"counts": None})).json()
    assert (body["counts"], body["by_default"], body["same_as"]) == (False, True, checking.id)


async def test_the_account_switch_needs_a_plaid_account_of_a_live_login_here(
    auth_client, db, plaid
):
    removed = await login(db, "item-2", status="removed")
    of_removed = await external(db, removed, "r-1")
    sandbox = await login(db, "item-3", environment="sandbox")
    of_sandbox = await external(db, sandbox, "x-1")
    brokerage = await login(db, "auth-1", provider="snaptrade")
    of_brokerage = await external(db, brokerage, "b-1", kind="investment")
    await db.commit()
    for row_id in (of_removed.id, of_sandbox.id, of_brokerage.id, 999_999):
        resp = await auth_client.put(f"{BASE}/accounts/{row_id}", json={"counts": True})
        assert resp.status_code == 404, (row_id, resp.text)
    assert (await auth_client.put(f"{BASE}/accounts/{of_removed.id}", json={})).status_code == 422
    huge = await auth_client.put(f"{BASE}/accounts/{2**31}", json={"counts": True})
    assert huge.status_code == 422


async def test_the_account_switch_needs_a_counts_key(auth_client, db, plaid):
    _, checking, *_ = await bank_with_accounts(db)
    await db.commit()
    url = f"{BASE}/accounts/{checking.id}"
    assert (await auth_client.put(url, json={})).status_code == 422
    assert (await auth_client.put(url, json={"counts": "maybe"})).status_code == 422


# --- PUT /connections/spending/category-map/{pfc} ------------------------------------------


async def test_the_category_list_row_is_set_and_becomes_the_readers(auth_client, db, plaid):
    groceries = await category(db, "Groceries")
    bank, checking, *_ = await bank_with_accounts(db)
    await feed(db, bank)
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=groceries.id)
    await bank_txn(db, checking, spent_on=date(2026, 12, 1), amount="10.00")
    await db.commit()
    url = f"{BASE}/category-map/FOOD_AND_DRINK_GROCERIES"

    # The same value as suggested: still the reader's choice from now on.
    resp = await auth_client.put(url, json={"target": "category", "category_id": groceries.id})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "pfc": "FOOD_AND_DRINK_GROCERIES",
        "primary": "FOOD_AND_DRINK",
        "primary_label": "Food and drink",
        "label": "Food and drink · Groceries",
        "target": "category",
        "category_id": groceries.id,
        "chosen_by": "you",
        "transactions": 1,
    }

    body = (await auth_client.put(url, json={"target": "not_counted", "category_id": None})).json()
    assert (body["target"], body["category_id"], body["transactions"]) == ("not_counted", None, 1)

    # Ask me each time: the row places nothing, and still counts the transaction waiting on it.
    body = (await auth_client.put(url, json={"target": None, "category_id": None})).json()
    assert (body["target"], body["chosen_by"], body["transactions"]) == (None, "you", 1)
    assert (await auth_client.get(BASE)).json()["counts"]["unplaced"] == 1

    body = (await auth_client.put(url, json={"target": "take_home"})).json()
    assert (body["target"], body["category_id"]) == ("take_home", None)
    row = await db.get(SpendingCategoryMap, "FOOD_AND_DRINK_GROCERIES", populate_existing=True)
    assert row.chosen_by == "you" and row.target == "take_home"


async def test_the_category_list_accepts_a_retired_category(auth_client, db, plaid):
    retired = await category(db, "Old Groceries", active=False)
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target=None)
    await db.commit()
    resp = await auth_client.put(
        f"{BASE}/category-map/FOOD_AND_DRINK_GROCERIES",
        json={"target": "category", "category_id": retired.id},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["category_id"] == retired.id


async def test_the_category_list_refusals(auth_client, db, plaid):
    groceries = await category(db, "Groceries")
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target=None)
    await db.commit()
    url = f"{BASE}/category-map/FOOD_AND_DRINK_GROCERIES"

    async def put(body):
        return await auth_client.put(url, json=body)

    coded(await put({"target": "category", "category_id": None}), 422, "category_required")
    coded(await put({"target": "category", "category_id": 999_999}), 422, "category_unknown")
    coded(
        await put({"target": "take_home", "category_id": groceries.id}),
        422,
        "category_not_allowed",
    )
    coded(await put({"target": None, "category_id": groceries.id}), 422, "category_not_allowed")
    coded(await put({"target": "somewhere", "category_id": None}), 422, "target_unknown")
    # Nothing refused was written.
    row = await db.get(SpendingCategoryMap, "FOOD_AND_DRINK_GROCERIES", populate_existing=True)
    assert (row.target, row.category_id, row.chosen_by) == (None, None, "suggested")

    unknown = await auth_client.put(
        f"{BASE}/category-map/TRAVEL_FLIGHTS", json={"target": None, "category_id": None}
    )
    assert unknown.status_code == 404, unknown.text


# --- POST and DELETE /connections/spending/rules -------------------------------------------


async def test_a_rule_is_created_with_its_pattern_normalised(auth_client, db, plaid):
    groceries = await category(db, "Groceries")
    bank, checking, card, _ = await bank_with_accounts(db)
    await feed(db, bank)
    await bank_txn(db, checking, spent_on=date(2026, 12, 1), amount="10.00", pfc_detailed=None)
    await bank_txn(db, card, spent_on=date(2026, 12, 2), amount="11.00", pfc_detailed=None)
    await bank_txn(db, card, spent_on=date(2026, 12, 3), amount="12.00", merchant="Example Cafe")
    await db.commit()

    resp = await auth_client.post(
        f"{BASE}/rules",
        json={
            "match": "merchant",
            "pattern": "  Example   MARKET! ",
            "label": "Example Market",
            "target": "category",
            "category_id": groceries.id,
            "person_id": None,
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == RULE_KEYS
    stored = await db.scalar(select(SpendingRule))
    assert body == {
        "id": stored.id,
        "match": "merchant",
        "pattern": "example market",
        "label": "Example Market",
        "target": "category",
        "category_id": groceries.id,
        "person_id": None,
        "transactions": 2,
    }
    assert (await auth_client.get(BASE)).json()["rules"] == [body]


async def test_a_text_rule_keeps_its_digits_and_a_missing_label_reads_as_its_pattern(
    auth_client, db, plaid
):
    resp = await auth_client.post(
        f"{BASE}/rules",
        json={"match": "text", "pattern": "City Water #42", "target": "not_counted"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["pattern"], body["label"], body["transactions"]) == (
        "city water 42",
        "city water 42",
        0,
    )
    assert (await db.scalar(select(SpendingRule))).label is None


async def test_a_rule_with_the_same_match_and_pattern_is_replaced_keeping_its_id(
    auth_client, db, plaid
):
    groceries = await category(db, "Groceries")
    alex = await person(db, "Alex")
    await db.commit()
    first = await auth_client.post(
        f"{BASE}/rules",
        json={
            "match": "merchant",
            "pattern": "Example Corp Payroll",
            "target": "category",
            "category_id": groceries.id,
        },
    )
    assert first.status_code == 200, first.text
    second = await auth_client.post(
        f"{BASE}/rules",
        json={
            "match": "merchant",
            "pattern": "EXAMPLE CORP PAYROLL",
            "label": "Example Corp Payroll",
            "target": "take_home",
            "category_id": None,
            "person_id": alex.id,
        },
    )
    assert second.status_code == 200, second.text
    assert second.json()["id"] == first.json()["id"]
    assert (second.json()["target"], second.json()["person_id"]) == ("take_home", alex.id)
    assert await db.scalar(select(func.count()).select_from(SpendingRule)) == 1
    # The same pattern under the other match is another rule.
    third = await auth_client.post(
        f"{BASE}/rules",
        json={"match": "text", "pattern": "example corp payroll", "target": "not_counted"},
    )
    assert third.json()["id"] != first.json()["id"]


async def test_the_rule_refusals(auth_client, db, plaid):
    groceries = await category(db, "Groceries")
    alex = await person(db, "Alex")
    await db.commit()

    async def post(**body):
        base = {"match": "merchant", "pattern": "example market", "target": "category"}
        return await auth_client.post(f"{BASE}/rules", json={**base, **body})

    coded(await post(pattern="a!!"), 422, "pattern_too_short")  # "a" once normalised
    coded(await post(pattern="  ...  "), 422, "pattern_too_short")
    coded(await post(pattern="x" * 161, category_id=groceries.id), 422, "pattern_too_long")
    coded(await post(match="anything", category_id=groceries.id), 422, "match_unknown")
    coded(await post(), 422, "category_required")
    coded(await post(category_id=999_999), 422, "category_unknown")
    coded(await post(target="not_counted", category_id=groceries.id), 422, "category_not_allowed")
    coded(await post(category_id=groceries.id, person_id=alex.id), 422, "person_not_allowed")
    coded(await post(target="take_home", person_id=999_999), 422, "person_unknown")
    coded(await post(target=None), 422, "target_required")
    coded(await post(target="somewhere"), 422, "target_unknown")
    assert await db.scalar(select(func.count()).select_from(SpendingRule)) == 0
    # The shortest pattern allowed.
    assert (await post(pattern="abc", target="not_counted")).status_code == 200


async def test_deleting_a_rule_and_deleting_it_again(auth_client, db, plaid):
    made = await rule(db, match="merchant", pattern="example market", target="not_counted")
    await db.commit()
    # Absent is no refusal, as phase 1's rule delete: the rule is gone either way.
    for _ in range(2):
        assert (await auth_client.delete(f"{BASE}/rules/{made.id}")).status_code == 204
    assert (await auth_client.get(BASE)).json()["rules"] == []
    assert (await auth_client.delete(f"{BASE}/rules/999999")).status_code == 204


# --- GET /connections/spending/compare -----------------------------------------------------


async def test_compare_with_no_stored_months_is_empty(auth_client, db, plaid):
    bank, checking, *_ = await bank_with_accounts(db)
    await feed(db, bank)
    await bank_txn(db, checking, spent_on=date(2026, 12, 1), amount="10.00")
    await db.commit()
    resp = await auth_client.get(f"{BASE}/compare")
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"months": []}


async def test_compare_sets_entered_beside_the_transactions(auth_client, db, plaid):
    groceries = await category(db, "Groceries")
    dining = await category(db, "Dining")
    bills = await category(db, "Bills")
    bank, checking, card, savings = await bank_with_accounts(db)
    await feed(db, bank)
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=groceries.id)
    await map_row(
        db, "FOOD_AND_DRINK_RESTAURANT", target="category", category_id=dining.id, chosen_by="you"
    )
    for month, category_id, amount in (
        (date(2027, 1, 1), groceries.id, "5.00"),  # this month has not ended
        (date(2026, 12, 1), groceries.id, "640.00"),
        (date(2026, 12, 1), bills.id, "80.00"),
        (date(2026, 11, 1), groceries.id, "100.00"),
        (date(2026, 9, 1), dining.id, "0.00"),  # a zero is "not entered" in these books
    ):
        db.add(MonthlySpending(month=month, category_id=category_id, amount=Decimal(amount)))
    await bank_txn(db, checking, spent_on=date(2026, 12, 1), amount="600.00")
    await bank_txn(db, card, spent_on=date(2026, 12, 31), amount="12.40")
    await bank_txn(
        db,
        card,
        spent_on=date(2026, 12, 15),
        amount="30.00",
        pfc_detailed="FOOD_AND_DRINK_RESTAURANT",
    )
    await bank_txn(
        db,
        checking,
        spent_on=date(2026, 12, 20),
        amount="5.00",
        pfc_primary="OTHER",
        pfc_detailed="OTHER_OTHER",
    )
    # Neither a savings account (it does not count) nor a transaction added by hand (it has
    # no account) says how far back the feed reaches.
    await bank_txn(db, savings, spent_on=date(2026, 6, 1), amount="1.00")
    await bank_txn(
        db,
        None,
        spent_on=date(2026, 5, 1),
        amount="2.00",
        decision="category",
        decision_category_id=dining.id,
    )
    await bank_txn(db, checking, spent_on=date(2027, 1, 2), amount="7.00")
    await db.commit()

    resp = await auth_client.get(f"{BASE}/compare")
    assert resp.status_code == 200, resp.text
    months = resp.json()["months"]
    assert [set(month) for month in months] == [COMPARE_MONTH_KEYS] * 2
    assert months == [
        {
            "month": "2026-12-01",
            "covered_from": "2026-12-01",
            "transactions": 4,
            "unplaced": 1,
            "entered_total": "720.00",
            "feed_total": "642.40",
            "rows": [
                {"category_id": groceries.id, "entered": "640.00", "feed": "612.40"},
                {"category_id": dining.id, "entered": None, "feed": "30.00"},
                {"category_id": bills.id, "entered": "80.00", "feed": None},
            ],
        },
        {
            # Before the feed reaches: listed all the same, because the gap is the point.
            "month": "2026-11-01",
            "covered_from": "2026-12-01",
            "transactions": 0,
            "unplaced": 0,
            "entered_total": "100.00",
            "feed_total": "0.00",
            "rows": [{"category_id": groceries.id, "entered": "100.00", "feed": None}],
        },
    ]

    one = (await auth_client.get(f"{BASE}/compare?months=1")).json()["months"]
    assert [month["month"] for month in one] == ["2026-12-01"]


async def test_compare_with_no_counting_transactions_has_no_coverage(auth_client, db, plaid):
    groceries = await category(db, "Groceries")
    db.add(
        MonthlySpending(month=date(2026, 12, 1), category_id=groceries.id, amount=Decimal("10.00"))
    )
    await db.commit()
    months = (await auth_client.get(f"{BASE}/compare")).json()["months"]
    assert months == [
        {
            "month": "2026-12-01",
            "covered_from": None,
            "transactions": 0,
            "unplaced": 0,
            "entered_total": "10.00",
            "feed_total": "0.00",
            "rows": [{"category_id": groceries.id, "entered": "10.00", "feed": None}],
        }
    ]


async def test_compare_lists_six_months_by_default_and_refuses_0_and_25(auth_client, db, plaid):
    groceries = await category(db, "Groceries")
    for index in range(8):
        year, month = divmod(2026 * 12 + index, 12)
        db.add(
            MonthlySpending(
                month=date(year, month + 1, 1), category_id=groceries.id, amount=Decimal("10.00")
            )
        )
    await db.commit()
    months = (await auth_client.get(f"{BASE}/compare")).json()["months"]
    assert [month["month"] for month in months] == [
        "2026-08-01",
        "2026-07-01",
        "2026-06-01",
        "2026-05-01",
        "2026-04-01",
        "2026-03-01",
    ]
    assert len((await auth_client.get(f"{BASE}/compare?months=24")).json()["months"]) == 8
    for bad in (0, 25, -1):
        assert (await auth_client.get(f"{BASE}/compare?months={bad}")).status_code == 422


# --- what none of them does ----------------------------------------------------------------


async def test_no_route_writes_a_change_log_row_or_answers_a_secret(auth_client, db, plaid):
    groceries = await category(db, "Groceries")
    bank, checking, *_ = await bank_with_accounts(db)
    ciphertext = bank.secret
    await feed(db, bank, cursor=CURSOR)
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target=None)
    await counts(db, checking, True)
    await bank_txn(db, checking, spent_on=date(2026, 12, 1), amount="10.00")
    db.add(
        MonthlySpending(month=date(2026, 12, 1), category_id=groceries.id, amount=Decimal("10.00"))
    )
    await db.commit()
    before = await db.scalar(select(func.count()).select_from(ChangeLog))

    answers = [
        await auth_client.get(BASE),
        await auth_client.put(f"{BASE}/accounts/{checking.id}", json={"counts": False}),
        await auth_client.put(
            f"{BASE}/category-map/FOOD_AND_DRINK_GROCERIES",
            json={"target": "category", "category_id": groceries.id},
        ),
        await auth_client.post(
            f"{BASE}/rules",
            json={"match": "merchant", "pattern": "example market", "target": "not_counted"},
        ),
        await auth_client.get(f"{BASE}/compare"),
    ]
    made = answers[3].json()["id"]
    answers.append(await auth_client.delete(f"{BASE}/rules/{made}"))
    for resp in answers:
        assert resp.status_code < 300, resp.text
        for text in (CURSOR, ciphertext, "access-item-1", "secret", "cursor"):
            assert text not in resp.text
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == before
