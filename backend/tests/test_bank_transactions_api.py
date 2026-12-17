"""The bank transactions HTTP contract (2026-12-17 spending from transactions spec §9.4, §14
"API"): the list with each row's placement, the reader's decision (and the rule `remember`
makes), and transactions added by hand.

src/api/bankTransactions.ts was written against §9.4 key for key, so the shapes are asserted
as exact key sets. Invented names and figures only."""

import logging
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import delete, func, select

from app.models import BankTransaction, ChangeLog, SpendingCategory, SpendingRule
from app.services import clock
from app.services.connections.books import prune_dangling
from app.services.connections.providers.base import ProviderTransaction, TransactionsUpdate
from app.services.connections.transactions import apply_update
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

BASE = "/api/v1/connections"
TODAY = date(2026, 12, 17)
NOV = "2026-11-01"
READ = datetime(2026, 12, 17, 14, 0, tzinfo=UTC)

PAGE_KEYS = {"month", "first_month", "last_month", "total", "counts", "items"}
ITEM_KEYS = {
    "id",
    "source",
    "spent_on",
    "posted_on",
    "description",
    "merchant",
    "amount",
    "currency",
    "account",
    "plaid_category",
    "placement",
    "decided",
    "rule_offer",
}
PLACEMENT_KEYS = {"target", "category_id", "person_id", "how", "rule_id", "rule_label"}
ACCOUNT_KEYS = {"connection_account_id", "institution_name", "name", "mask"}


@pytest.fixture(autouse=True)
def _production_on_a_fixed_day(monkeypatch):
    # The seeded logins are Plaid production ones; on the dev default (sandbox) none is read.
    configure_plaid(monkeypatch)
    monkeypatch.setattr(clock, "product_today", lambda: TODAY)


async def checking_of(db, bank, external_id: str = "a-1", **kwargs):
    row = await external(db, bank, external_id, **kwargs)
    row.subtype = "checking"
    row.mask = "1234"
    await db.flush()
    return row


class Household:
    """Groceries and Dining; Alex and Sam; Alex's Example Bank login with a checking account
    and a card, read today; groceries suggested from Plaid's list, pay as take-home."""

    async def make(self, db):
        self.groceries = await category(db, "Groceries")
        self.dining = await category(db, "Dining")
        self.alex = await person(db, "Alex")
        self.sam = await person(db, "Sam")
        self.bank = await login(db, "item-1", person_id=self.alex.id)
        self.checking = await checking_of(db, self.bank)
        self.card = await external(db, self.bank, "c-1", kind="credit", name="Example Card")
        await feed(db, self.bank, read_at=READ)
        await map_row(
            db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=self.groceries.id
        )
        await map_row(db, "INCOME_SALARY", target="take_home")
        await map_row(db, "TRANSFER_OUT_ACCOUNT_TRANSFER", target="not_counted")
        return self


@pytest.fixture
async def home(db) -> Household:
    return await Household().make(db)


async def grocery(db, account, day: date, amount: str = "54.10", **kwargs):
    return await bank_txn(db, account, spent_on=day, amount=amount, **kwargs)


async def pay(
    db,
    account,
    day: date,
    amount: str = "-2500.00",
    description: str = "EXAMPLE CORP PAYROLL 1120",
    **kwargs,
):
    return await bank_txn(
        db,
        account,
        spent_on=day,
        amount=amount,
        description=description,
        merchant=None,
        pfc_primary="INCOME",
        pfc_detailed="INCOME_SALARY",
        **kwargs,
    )


async def transfer(db, account, day: date, amount: str = "300.00"):
    return await bank_txn(
        db,
        account,
        spent_on=day,
        amount=amount,
        description="TRANSFER TO SAVINGS 7781",
        merchant=None,
        pfc_primary="TRANSFER_OUT",
        pfc_detailed="TRANSFER_OUT_ACCOUNT_TRANSFER",
    )


async def unknown(db, account, day: date, amount: str = "12.00", **kwargs):
    values = {
        "description": "EXAMPLE THING 55",
        "merchant": "Example Thing",
        "pfc_primary": "OTHER",
        "pfc_detailed": "OTHER_OTHER",
    }
    values.update(kwargs)
    return await bank_txn(db, account, spent_on=day, amount=amount, **values)


async def listing(auth_client, **params) -> dict:
    resp = await auth_client.get(f"{BASE}/transactions", params=params)
    assert resp.status_code == 200, resp.text
    return resp.json()


def ids(page: dict) -> list[int]:
    return [item["id"] for item in page["items"]]


def coded(resp, status: int, code: str) -> dict:
    assert resp.status_code == status, resp.text
    detail = resp.json()["detail"]
    assert isinstance(detail, dict) and detail["code"] == code, detail
    assert isinstance(detail["message"], str) and detail["message"]
    return detail


# --- auth ----------------------------------------------------------------------------------

HAND = {
    "spent_on": "2026-11-10",
    "description": "Farmers market",
    "amount": "18.00",
    "target": "category",
    "category_id": 1,
    "person_id": None,
}
ROUTES = [
    ("GET", "/transactions", None),
    ("PATCH", "/transactions/1", {"target": None, "remember": False}),
    ("POST", "/transactions", HAND),
    ("PUT", "/transactions/1", HAND),
    ("DELETE", "/transactions/1", None),
    ("GET", "/months/2026-11-01/spending", None),
]


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
async def test_every_route_needs_a_session(client, method, path, body):
    resp = await client.request(method, BASE + path, json=body)
    assert resp.status_code == 401


# --- the list: months ----------------------------------------------------------------------


async def test_with_nothing_stored_the_list_names_the_product_days_month(auth_client, db):
    page = await listing(auth_client)
    assert page == {
        "month": "2026-12-01",
        "first_month": None,
        "last_month": None,
        "total": 0,
        "counts": {"all": 0, "unplaced": 0, "not_counted": 0, "counted": 0},
        "items": [],
    }


async def test_month_left_out_is_the_newest_month_with_a_transaction(auth_client, db, home):
    await grocery(db, home.checking, date(2026, 9, 30))
    newest = await grocery(db, home.checking, date(2026, 11, 1))
    await db.commit()
    page = await listing(auth_client)
    assert set(page) == PAGE_KEYS
    assert (page["month"], page["first_month"], page["last_month"]) == (
        NOV,
        "2026-09-01",
        NOV,
    )
    assert ids(page) == [newest.id]


async def test_a_month_with_none_between_two_that_have_some(auth_client, db, home):
    await grocery(db, home.checking, date(2026, 9, 30))
    await grocery(db, home.checking, date(2026, 11, 1))
    await db.commit()
    page = await listing(auth_client, month="2026-10-01")
    assert page["month"] == "2026-10-01"
    assert (page["first_month"], page["last_month"]) == ("2026-09-01", NOV)
    assert page["total"] == 0 and page["items"] == []
    assert page["counts"] == {"all": 0, "unplaced": 0, "not_counted": 0, "counted": 0}


async def test_a_month_takes_its_first_and_last_day_and_nothing_either_side(auth_client, db, home):
    await grocery(db, home.checking, date(2026, 10, 31))
    first = await grocery(db, home.checking, date(2026, 11, 1))
    last = await grocery(db, home.checking, date(2026, 11, 30))
    await grocery(db, home.checking, date(2026, 12, 1))
    await db.commit()
    page = await listing(auth_client, month=NOV)
    assert ids(page) == [last.id, first.id]


@pytest.mark.parametrize("month", ["2026-11-15", "1999-12-01", "2200-02-01", "november"])
async def test_a_month_that_is_not_a_first_in_range_is_refused(auth_client, month):
    resp = await auth_client.get(f"{BASE}/transactions", params={"month": month})
    assert resp.status_code == 422


@pytest.mark.parametrize(
    "params", [{"limit": 0}, {"limit": 501}, {"offset": -1}, {"state": "maybe"}]
)
async def test_paging_and_state_out_of_bounds_are_refused(auth_client, params):
    resp = await auth_client.get(f"{BASE}/transactions", params=params)
    assert resp.status_code == 422


# --- the list: one row ---------------------------------------------------------------------


async def test_a_feed_row_answers_the_contract(auth_client, db, home):
    row = await bank_txn(
        db,
        home.checking,
        spent_on=date(2026, 11, 28),
        posted_on=date(2026, 11, 29),
        amount="54.10",
    )
    await db.commit()
    page = await listing(auth_client, month=NOV)
    (item,) = page["items"]
    assert set(item) == ITEM_KEYS
    assert set(item["placement"]) == PLACEMENT_KEYS
    assert set(item["account"]) == ACCOUNT_KEYS
    assert item == {
        "id": row.id,
        "source": "feed",
        "spent_on": "2026-11-28",
        "posted_on": "2026-11-29",
        "description": "EXAMPLE MARKET 0042",
        "merchant": "Example Market",
        "amount": "54.10",
        "currency": None,
        "account": {
            "connection_account_id": home.checking.id,
            "institution_name": "Example Bank",
            "name": "Everyday Checking",
            "mask": "1234",
        },
        "plaid_category": "Food and drink · Groceries",
        "placement": {
            "target": "category",
            "category_id": home.groceries.id,
            "person_id": None,
            "how": "suggested",
            "rule_id": None,
            "rule_label": None,
        },
        "decided": False,
        "rule_offer": {"match": "merchant", "pattern": "example market", "label": "Example Market"},
    }


async def test_a_hand_added_row_in_the_list(auth_client, db, home):
    row = await bank_txn(
        db,
        None,
        spent_on=date(2026, 11, 10),
        amount="18.00",
        description="Farmers market",
        merchant=None,
        pfc_primary=None,
        pfc_detailed=None,
        decision="category",
        decision_category_id=home.groceries.id,
    )
    await db.commit()
    (item,) = (await listing(auth_client, month=NOV))["items"]
    assert item["id"] == row.id
    assert item["source"] == "hand"
    assert item["account"] is None and item["plaid_category"] is None
    assert item["decided"] is True
    assert item["placement"]["how"] == "you"
    assert item["placement"]["category_id"] == home.groceries.id


async def test_a_feed_row_without_plaid_categories_has_no_plaid_category(auth_client, db, home):
    await bank_txn(
        db,
        home.checking,
        spent_on=date(2026, 11, 3),
        amount="9.00",
        pfc_primary=None,
        pfc_detailed=None,
    )
    await db.commit()
    (item,) = (await listing(auth_client, month=NOV))["items"]
    assert item["plaid_category"] is None
    assert item["placement"]["how"] == "none"


async def test_money_is_two_places_and_a_refund_is_negative(auth_client, db, home):
    await grocery(db, home.checking, date(2026, 11, 3), amount="-7.5")
    await db.commit()
    (item,) = (await listing(auth_client, month=NOV))["items"]
    assert item["amount"] == "-7.50"


@pytest.mark.parametrize(
    ("merchant", "description", "offer"),
    [
        (
            "Example Market",
            "EXAMPLE MARKET 0042",
            {"match": "merchant", "pattern": "example market", "label": "Example Market"},
        ),
        (
            None,
            "  EXAMPLE CORP PAYROLL 1120 ",
            {
                "match": "text",
                "pattern": "example corp payroll",
                "label": "EXAMPLE CORP PAYROLL 1120",
            },
        ),
        # A merchant too short to make a rule of: the description stands in.
        (
            "AB",
            "EXAMPLE CAFE 77",
            {"match": "text", "pattern": "example cafe", "label": "EXAMPLE CAFE 77"},
        ),
        # Nothing but numbers and two letters: no rule could come of it.
        (None, "#4411 AB 0042", None),
    ],
)
async def test_rule_offer_for_each_shape(auth_client, db, home, merchant, description, offer):
    await bank_txn(
        db,
        home.checking,
        spent_on=date(2026, 11, 3),
        amount="9.00",
        merchant=merchant,
        description=description,
    )
    await db.commit()
    (item,) = (await listing(auth_client, month=NOV))["items"]
    assert item["rule_offer"] == offer


async def test_rule_label_is_the_rules_label_or_its_pattern(auth_client, db, home):
    labelled = await rule(
        db,
        match="merchant",
        pattern="example cafe",
        target="category",
        category_id=home.dining.id,
        label="Example Cafe",
    )
    bare = await rule(
        db, match="text", pattern="example diner", target="category", category_id=home.dining.id
    )
    cafe = await bank_txn(
        db, home.checking, spent_on=date(2026, 11, 3), amount="5.00", merchant="Example Cafe"
    )
    diner = await bank_txn(
        db,
        home.checking,
        spent_on=date(2026, 11, 4),
        amount="6.00",
        merchant=None,
        description="EXAMPLE DINER 12",
    )
    plain = await grocery(db, home.checking, date(2026, 11, 5))
    await db.commit()
    items = {item["id"]: item for item in (await listing(auth_client, month=NOV))["items"]}
    assert items[cafe.id]["placement"]["rule_id"] == labelled.id
    assert items[cafe.id]["placement"]["rule_label"] == "Example Cafe"
    assert items[diner.id]["placement"]["rule_id"] == bare.id
    assert items[diner.id]["placement"]["rule_label"] == "example diner"
    assert items[plain.id]["placement"]["rule_label"] is None


async def test_rows_of_the_other_plaid_environment_are_not_listed(auth_client, db, home):
    sandbox = await login(db, "item-sandbox", environment="sandbox")
    elsewhere = await checking_of(db, sandbox, "a-9")
    await grocery(db, elsewhere, date(2026, 11, 3))
    ours = await grocery(db, home.checking, date(2026, 11, 4))
    await db.commit()
    page = await listing(auth_client)
    assert ids(page) == [ours.id]
    assert page["counts"]["all"] == 1


# --- the list: filters, counts, order, paging ----------------------------------------------


async def month_of_each_kind(db, home):
    """One November row of each state, and one in October."""
    rows = {
        "grocery": await grocery(db, home.checking, date(2026, 11, 20)),
        "pay": await pay(db, home.checking, date(2026, 11, 15)),
        "transfer": await transfer(db, home.checking, date(2026, 11, 10)),
        "unknown": await unknown(db, home.card, date(2026, 11, 5)),
    }
    await grocery(db, home.checking, date(2026, 10, 20))
    await db.commit()
    return rows


async def test_order_is_newest_first(auth_client, db, home):
    rows = await month_of_each_kind(db, home)
    page = await listing(auth_client, month=NOV)
    assert ids(page) == [
        rows["grocery"].id,
        rows["pay"].id,
        rows["transfer"].id,
        rows["unknown"].id,
    ]


@pytest.mark.parametrize(
    ("state", "expected"),
    [
        ("all", ["grocery", "pay", "transfer", "unknown"]),
        ("unplaced", ["unknown"]),
        ("not_counted", ["transfer"]),
        ("counted", ["grocery", "pay"]),
    ],
)
async def test_each_state_filters_and_counts_ignore_it(auth_client, db, home, state, expected):
    rows = await month_of_each_kind(db, home)
    page = await listing(auth_client, month=NOV, state=state)
    assert ids(page) == [rows[name].id for name in expected]
    assert page["total"] == len(expected)
    assert page["counts"] == {"all": 4, "unplaced": 1, "not_counted": 1, "counted": 2}


async def test_an_account_that_does_not_count_is_not_listed_until_it_does(auth_client, db, home):
    savings = await external(db, home.bank, "s-1", name="Rainy Day Savings")
    savings.subtype = "savings"
    row = await grocery(db, savings, date(2026, 11, 3))
    await db.commit()
    # Its rows are neither listed nor counted: they are not the reader's spending traffic, and
    # the Connections card is where the account's switch and its numbers are.
    page = await listing(auth_client, month=NOV)
    assert ids(page) == []
    assert page["counts"] == {"all": 0, "unplaced": 0, "not_counted": 0, "counted": 0}
    # They stay stored: the switch brings them back.
    await counts(db, savings, True)
    await db.commit()
    page = await listing(auth_client, month=NOV)
    assert ids(page) == [row.id]
    assert page["items"][0]["placement"]["how"] == "suggested"


async def test_category_id_filters_on_the_placed_category_whoever_placed_it(auth_client, db, home):
    await rule(
        db, match="merchant", pattern="example cafe", target="category", category_id=home.dining.id
    )
    await map_row(
        db,
        "FOOD_AND_DRINK_RESTAURANT",
        target="category",
        category_id=home.dining.id,
        chosen_by="you",
    )
    by_rule = await bank_txn(
        db, home.checking, spent_on=date(2026, 11, 3), amount="5.00", merchant="Example Cafe"
    )
    by_list = await bank_txn(
        db,
        home.checking,
        spent_on=date(2026, 11, 4),
        amount="25.00",
        merchant="Example Bistro",
        pfc_detailed="FOOD_AND_DRINK_RESTAURANT",
    )
    by_you = await grocery(
        db,
        home.checking,
        date(2026, 11, 5),
        decision="category",
        decision_category_id=home.dining.id,
    )
    await grocery(db, home.checking, date(2026, 11, 6))
    await db.commit()
    page = await listing(auth_client, month=NOV, category_id=home.dining.id)
    assert ids(page) == [by_you.id, by_list.id, by_rule.id]
    assert [item["placement"]["how"] for item in page["items"]] == ["you", "list", "rule"]
    assert page["counts"]["all"] == 4


async def test_take_home_filters_on_take_home_placements(auth_client, db, home):
    rows = await month_of_each_kind(db, home)
    by_you = await grocery(
        db, home.checking, date(2026, 11, 2), amount="-40.00", decision="take_home"
    )
    await db.commit()
    page = await listing(auth_client, month=NOV, take_home="true")
    assert ids(page) == [rows["pay"].id, by_you.id]
    # The login's person stands in when the placement names none.
    assert {item["placement"]["person_id"] for item in page["items"]} == {home.alex.id}


async def test_connection_account_id_filters_on_the_account(auth_client, db, home):
    rows = await month_of_each_kind(db, home)
    page = await listing(auth_client, month=NOV, connection_account_id=home.card.id)
    assert ids(page) == [rows["unknown"].id]


@pytest.mark.parametrize(
    ("q", "expected"),
    [
        ("example market", ["merchant"]),  # the merchant, any case
        ("EXAMPLE THING", ["description"]),  # the description
        ("payroll", ["pay"]),
        ("%", ["percent"]),  # SQL's wildcards are plain text
        ("_", ["underscore"]),
        ("a%b", []),
        ("   ", ["merchant", "description", "pay", "percent", "underscore"]),
    ],
)
async def test_q_matches_description_or_merchant_as_plain_text(auth_client, db, home, q, expected):
    rows = {
        "merchant": await bank_txn(
            db,
            home.checking,
            spent_on=date(2026, 11, 9),
            amount="1.00",
            description="POS 1",
            merchant="Example Market",
        ),
        "description": await unknown(db, home.checking, date(2026, 11, 8), merchant=None),
        "pay": await pay(db, home.checking, date(2026, 11, 7)),
        "percent": await bank_txn(
            db,
            home.checking,
            spent_on=date(2026, 11, 6),
            amount="2.00",
            description="50% OFF SALE",
            merchant=None,
        ),
        "underscore": await bank_txn(
            db,
            home.checking,
            spent_on=date(2026, 11, 5),
            amount="3.00",
            description="EXAMPLE_SHOP",
            merchant=None,
        ),
    }
    await db.commit()
    page = await listing(auth_client, month=NOV, q=q)
    assert ids(page) == [rows[name].id for name in expected]
    assert page["counts"]["all"] == 5


async def test_filters_combine(auth_client, db, home):
    rows = await month_of_each_kind(db, home)
    page = await listing(auth_client, month=NOV, state="counted", q="example market")
    assert ids(page) == [rows["grocery"].id]
    assert page["total"] == 1


async def test_paging_across_a_tie_on_the_day(auth_client, db, home):
    made = [await grocery(db, home.checking, date(2026, 11, 12)) for _ in range(5)]
    await db.commit()
    expected = sorted((row.id for row in made), reverse=True)
    seen: list[int] = []
    for offset in (0, 2, 4):
        page = await listing(auth_client, month=NOV, limit=2, offset=offset)
        assert page["total"] == 5
        seen += ids(page)
    assert seen == expected
    beyond = await listing(auth_client, month=NOV, limit=2, offset=10)
    assert beyond["items"] == [] and beyond["total"] == 5


# --- PATCH: the reader's decision ----------------------------------------------------------


async def place(auth_client, txn_id: int, **body):
    body = {"target": None, "category_id": None, "person_id": None, "remember": False, **body}
    return await auth_client.patch(f"{BASE}/transactions/{txn_id}", json=body)


async def fresh(db, txn_id: int) -> BankTransaction:
    return await db.get(BankTransaction, txn_id, populate_existing=True)


async def test_a_decision_set_changed_and_cleared(auth_client, db, home):
    row = await grocery(db, home.checking, date(2026, 11, 3))
    await db.commit()

    resp = await place(auth_client, row.id, target="category", category_id=home.dining.id)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert set(body) == {"transaction", "also_placed"}
    assert body["also_placed"] == 0
    assert set(body["transaction"]) == ITEM_KEYS
    assert body["transaction"]["decided"] is True
    assert body["transaction"]["placement"] == {
        "target": "category",
        "category_id": home.dining.id,
        "person_id": None,
        "how": "you",
        "rule_id": None,
        "rule_label": None,
    }
    stored = await fresh(db, row.id)
    assert (stored.decision, stored.decision_category_id, stored.decision_person_id) == (
        "category",
        home.dining.id,
        None,
    )
    assert stored.decided_at is not None

    resp = await place(auth_client, row.id, target="take_home", person_id=home.sam.id)
    assert resp.status_code == 200, resp.text
    placement = resp.json()["transaction"]["placement"]
    assert (placement["target"], placement["person_id"], placement["how"]) == (
        "take_home",
        home.sam.id,
        "you",
    )
    stored = await fresh(db, row.id)
    assert (stored.decision, stored.decision_category_id, stored.decision_person_id) == (
        "take_home",
        None,
        home.sam.id,
    )

    resp = await place(auth_client, row.id, target=None)
    assert resp.status_code == 200, resp.text
    item = resp.json()["transaction"]
    assert item["decided"] is False
    assert item["placement"]["how"] == "suggested"
    stored = await fresh(db, row.id)
    assert (
        stored.decision,
        stored.decision_category_id,
        stored.decision_person_id,
        stored.decided_at,
    ) == (None, None, None, None)


async def test_not_counted_as_a_decision(auth_client, db, home):
    row = await grocery(db, home.checking, date(2026, 11, 3))
    await db.commit()
    resp = await place(auth_client, row.id, target="not_counted")
    assert resp.status_code == 200, resp.text
    assert resp.json()["transaction"]["placement"]["target"] == "not_counted"


async def test_patch_an_unknown_transaction_is_404(auth_client, db, home):
    resp = await place(auth_client, 999, target="not_counted")
    assert resp.status_code == 404


async def test_patch_a_row_of_the_other_environment_is_404(auth_client, db, home):
    sandbox = await login(db, "item-sandbox", environment="sandbox")
    row = await grocery(db, await checking_of(db, sandbox, "a-9"), date(2026, 11, 3))
    await db.commit()
    resp = await place(auth_client, row.id, target="not_counted")
    assert resp.status_code == 404
    assert (await fresh(db, row.id)).decision is None


async def test_patch_a_row_whose_account_does_not_count_is_409(auth_client, db, home):
    row = await grocery(db, home.card, date(2026, 11, 3))
    await counts(db, home.card, False)
    await db.commit()
    coded(await place(auth_client, row.id, target="not_counted"), 409, "not_placeable")
    assert (await fresh(db, row.id)).decision is None


async def test_patch_a_row_not_in_dollars_is_409(auth_client, db, home):
    row = await grocery(db, home.card, date(2026, 11, 3), currency="EUR")
    await db.commit()
    coded(
        await place(auth_client, row.id, target="category", category_id=home.dining.id),
        409,
        "not_placeable",
    )
    assert (await fresh(db, row.id)).decision is None


async def test_patch_refusals_carry_their_codes(auth_client, db, home):
    row = await grocery(db, home.checking, date(2026, 11, 3))
    await db.commit()
    cases = [
        ({"target": "elsewhere"}, "target_unknown"),
        ({"target": "category"}, "category_required"),
        ({"target": "category", "category_id": 999}, "category_unknown"),
        ({"target": "not_counted", "category_id": home.dining.id}, "category_not_allowed"),
        (
            {"target": "category", "category_id": home.dining.id, "person_id": home.alex.id},
            "person_not_allowed",
        ),
        ({"target": "take_home", "person_id": 999}, "person_unknown"),
        ({"target": None, "remember": True}, "nothing_to_remember"),
    ]
    for body, code in cases:
        coded(await place(auth_client, row.id, **body), 422, code)
    assert (await fresh(db, row.id)).decision is None
    assert await db.scalar(select(func.count()).select_from(SpendingRule)) == 0


async def test_an_inactive_category_may_be_chosen(auth_client, db, home):
    retired = await category(db, "Old Hobby", active=False)
    row = await grocery(db, home.checking, date(2026, 11, 3))
    await db.commit()
    resp = await place(auth_client, row.id, target="category", category_id=retired.id)
    assert resp.status_code == 200, resp.text


async def test_remember_with_no_rule_offered_is_refused_and_writes_nothing(auth_client, db, home):
    row = await bank_txn(
        db,
        home.checking,
        spent_on=date(2026, 11, 3),
        amount="9.00",
        merchant=None,
        description="#4411 AB 0042",
    )
    await db.commit()
    resp = await place(
        auth_client, row.id, target="category", category_id=home.dining.id, remember=True
    )
    coded(resp, 422, "nothing_to_remember")
    assert (await fresh(db, row.id)).decision is None


async def test_remember_creates_the_rule_and_counts_the_others_it_places(auth_client, db, home):
    row = await grocery(db, home.checking, date(2026, 11, 3))
    others = [
        await grocery(db, home.checking, date(2026, 11, 20)),
        await grocery(db, home.card, date(2025, 6, 2)),  # any month
    ]
    # The reader's own choice wins over the rule: it is placed by `you`, not counted.
    await grocery(
        db,
        home.checking,
        date(2026, 11, 21),
        decision="category",
        decision_category_id=home.groceries.id,
    )
    # An account that does not count is placed by the account, not by the rule.
    savings = await external(db, home.bank, "s-1", name="Rainy Day Savings")
    savings.subtype = "savings"
    await grocery(db, savings, date(2026, 11, 22))
    # Another merchant is not the rule's.
    await bank_txn(
        db, home.checking, spent_on=date(2026, 11, 23), amount="4.00", merchant="Example Cafe"
    )
    await db.commit()

    resp = await place(
        auth_client, row.id, target="category", category_id=home.dining.id, remember=True
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["also_placed"] == len(others)
    # The row itself is the reader's decision.
    assert body["transaction"]["placement"]["how"] == "you"
    made = (await db.execute(select(SpendingRule))).scalars().all()
    assert len(made) == 1
    (made,) = made
    assert (made.match, made.pattern, made.label, made.target, made.category_id) == (
        "merchant",
        "example market",
        "Example Market",
        "category",
        home.dining.id,
    )
    page = await listing(auth_client, month=NOV)
    placed_by_rule = [i for i in page["items"] if i["placement"]["how"] == "rule"]
    assert [i["id"] for i in placed_by_rule] == [others[0].id]
    assert placed_by_rule[0]["placement"]["rule_id"] == made.id
    assert placed_by_rule[0]["placement"]["rule_label"] == "Example Market"


async def test_remember_by_description_stores_the_text_rule(auth_client, db, home):
    row = await pay(db, home.checking, date(2026, 11, 15))
    other = await pay(
        db, home.checking, date(2026, 10, 15), description="EXAMPLE CORP PAYROLL 1020"
    )
    await db.commit()
    resp = await place(
        auth_client, row.id, target="take_home", person_id=home.sam.id, remember=True
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["also_placed"] == 1
    made = (await db.execute(select(SpendingRule))).scalar_one()
    assert (made.match, made.pattern, made.label, made.target, made.person_id) == (
        "text",
        "example corp payroll",
        "EXAMPLE CORP PAYROLL 1120",
        "take_home",
        home.sam.id,
    )
    october = await listing(auth_client, month="2026-10-01")
    assert october["items"][0]["id"] == other.id
    assert october["items"][0]["placement"]["person_id"] == home.sam.id


async def test_remember_replaces_the_rule_with_the_same_match_and_pattern(auth_client, db, home):
    existing = await rule(
        db,
        match="merchant",
        pattern="example market",
        target="category",
        category_id=home.groceries.id,
        label="Old words",
    )
    row = await grocery(db, home.checking, date(2026, 11, 3))
    other = await grocery(db, home.checking, date(2026, 11, 4))
    await db.commit()
    existing_id = existing.id
    resp = await place(
        auth_client, row.id, target="category", category_id=home.dining.id, remember=True
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["also_placed"] == 1
    made = (
        (await db.execute(select(SpendingRule).execution_options(populate_existing=True)))
        .scalars()
        .all()
    )
    assert [r.id for r in made] == [existing_id]
    assert (made[0].category_id, made[0].label) == (home.dining.id, "Example Market")
    items = {i["id"]: i for i in (await listing(auth_client, month=NOV))["items"]}
    assert items[other.id]["placement"]["category_id"] == home.dining.id


async def test_a_decision_survives_a_later_pull_of_the_same_transaction(auth_client, db, home):
    row = await grocery(db, home.checking, date(2026, 11, 3), external_id="t-77")
    await db.commit()
    resp = await place(auth_client, row.id, target="category", category_id=home.dining.id)
    assert resp.status_code == 200, resp.text

    changed = ProviderTransaction(
        external_id="t-77",
        account_external_id="a-1",
        posted_on=date(2026, 11, 4),
        authorized_on=date(2026, 11, 3),
        amount=Decimal("56.20"),
        currency="USD",
        description="EXAMPLE MARKET 0042",
        merchant="Example Market",
        pending=False,
        pfc_primary="FOOD_AND_DRINK",
        pfc_detailed="FOOD_AND_DRINK_GROCERIES",
    )
    update = TransactionsUpdate(
        added=[], modified=[changed], removed=[], cursor="cursor-2", status="complete", skipped=0
    )
    await apply_update(db, home.bank, update, now=READ)
    await db.commit()

    (item,) = (await listing(auth_client, month=NOV))["items"]
    assert item["amount"] == "56.20"
    assert item["decided"] is True
    assert (item["placement"]["how"], item["placement"]["category_id"]) == ("you", home.dining.id)


async def test_a_decision_whose_category_is_deleted_reads_undecided_after_the_prune(
    auth_client, db, home
):
    doomed = await category(db, "Old Hobby")
    row = await grocery(
        db, home.checking, date(2026, 11, 3), decision="category", decision_category_id=doomed.id
    )
    await db.commit()
    await db.execute(delete(SpendingCategory).where(SpendingCategory.id == doomed.id))
    await prune_dangling(db)
    await db.commit()
    (item,) = (await listing(auth_client, month=NOV))["items"]
    assert item["id"] == row.id
    assert item["decided"] is False
    assert (item["placement"]["how"], item["placement"]["category_id"]) == (
        "suggested",
        home.groceries.id,
    )


# --- transactions added by hand -----------------------------------------------------------


def hand(home, **overrides) -> dict:
    return {
        "spent_on": "2026-11-10",
        "description": "  Farmers market  ",
        "amount": "18.00",
        "target": "category",
        "category_id": home.groceries.id,
        "person_id": None,
        **overrides,
    }


async def test_adding_one_by_hand(auth_client, db, home):
    resp = await auth_client.post(f"{BASE}/transactions", json=hand(home))
    assert resp.status_code == 201, resp.text
    item = resp.json()
    assert set(item) == ITEM_KEYS
    assert item["source"] == "hand"
    assert (item["spent_on"], item["posted_on"]) == ("2026-11-10", "2026-11-10")
    assert item["description"] == "Farmers market"
    assert (item["merchant"], item["currency"], item["account"], item["plaid_category"]) == (
        None,
        None,
        None,
        None,
    )
    assert item["amount"] == "18.00"
    assert item["decided"] is True
    assert item["placement"]["how"] == "you"
    assert item["placement"]["category_id"] == home.groceries.id
    stored = await fresh(db, item["id"])
    assert (stored.connection_account_id, stored.external_id) == (None, None)
    assert stored.decided_at is not None
    assert ids(await listing(auth_client, month=NOV)) == [item["id"]]


async def test_a_negative_amount_by_hand_is_a_cash_refund(auth_client, db, home):
    resp = await auth_client.post(f"{BASE}/transactions", json=hand(home, amount="-12.5"))
    assert resp.status_code == 201, resp.text
    assert resp.json()["amount"] == "-12.50"


async def test_take_home_by_hand_with_a_person(auth_client, db, home):
    resp = await auth_client.post(
        f"{BASE}/transactions",
        json=hand(
            home, amount="-300.00", target="take_home", category_id=None, person_id=home.sam.id
        ),
    )
    assert resp.status_code == 201, resp.text
    placement = resp.json()["placement"]
    assert (placement["target"], placement["person_id"]) == ("take_home", home.sam.id)


async def test_an_amount_is_kept_to_cents(auth_client, db, home):
    resp = await auth_client.post(f"{BASE}/transactions", json=hand(home, amount="12.345"))
    assert resp.status_code == 201, resp.text
    assert resp.json()["amount"] == "12.35"


@pytest.mark.parametrize("amount", ["0", "0.00", "-0.00", "0.004"])
async def test_a_zero_amount_is_refused(auth_client, db, home, amount):
    coded(
        await auth_client.post(f"{BASE}/transactions", json=hand(home, amount=amount)),
        422,
        "amount_zero",
    )
    assert await db.scalar(select(func.count()).select_from(BankTransaction)) == 0


@pytest.mark.parametrize("amount", ["10000000000.00", "-10000000000", "NaN", "Infinity"])
async def test_an_amount_beyond_the_column_is_refused(auth_client, db, home, amount):
    resp = await auth_client.post(f"{BASE}/transactions", json=hand(home, amount=amount))
    assert resp.status_code == 422
    assert await db.scalar(select(func.count()).select_from(BankTransaction)) == 0


async def test_the_largest_amount_that_fits_is_kept(auth_client, db, home):
    resp = await auth_client.post(f"{BASE}/transactions", json=hand(home, amount="9999999999.99"))
    assert resp.status_code == 201, resp.text


@pytest.mark.parametrize(
    ("description", "code"),
    [
        ("", "description_required"),
        ("    ", "description_required"),
        ("x" * 256, "description_too_long"),
    ],
)
async def test_a_description_must_be_1_to_255_characters(auth_client, db, home, description, code):
    coded(
        await auth_client.post(f"{BASE}/transactions", json=hand(home, description=description)),
        422,
        code,
    )


async def test_255_characters_after_trimming_fit(auth_client, db, home):
    words = "x" * 255
    resp = await auth_client.post(
        f"{BASE}/transactions", json=hand(home, description=f"  {words}  ")
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["description"] == words


@pytest.mark.parametrize("spent_on", ["2026-02-30", "not a day", "1026-11-10", None])
async def test_a_day_that_is_not_a_reasonable_date_is_refused(auth_client, db, home, spent_on):
    resp = await auth_client.post(f"{BASE}/transactions", json=hand(home, spent_on=spent_on))
    assert resp.status_code == 422


async def test_hand_added_target_is_required(auth_client, db, home):
    coded(
        await auth_client.post(
            f"{BASE}/transactions", json=hand(home, target=None, category_id=None)
        ),
        422,
        "target_required",
    )
    body = hand(home)
    del body["target"]
    assert (await auth_client.post(f"{BASE}/transactions", json=body)).status_code == 422


async def test_hand_added_refusals_carry_the_category_codes(auth_client, db, home):
    cases = [
        ({"category_id": None}, "category_required"),
        ({"category_id": 999}, "category_unknown"),
        ({"target": "not_counted"}, "category_not_allowed"),
        ({"person_id": home.alex.id}, "person_not_allowed"),
    ]
    for overrides, code in cases:
        coded(
            await auth_client.post(f"{BASE}/transactions", json=hand(home, **overrides)), 422, code
        )
    assert await db.scalar(select(func.count()).select_from(BankTransaction)) == 0


async def test_editing_one_added_by_hand(auth_client, db, home):
    made = (await auth_client.post(f"{BASE}/transactions", json=hand(home))).json()
    resp = await auth_client.put(
        f"{BASE}/transactions/{made['id']}",
        json=hand(
            home,
            spent_on="2026-10-31",
            description="Bake sale",
            amount="7.25",
            category_id=home.dining.id,
        ),
    )
    assert resp.status_code == 200, resp.text
    item = resp.json()
    assert item["id"] == made["id"]
    assert (item["spent_on"], item["posted_on"], item["description"], item["amount"]) == (
        "2026-10-31",
        "2026-10-31",
        "Bake sale",
        "7.25",
    )
    assert item["placement"]["category_id"] == home.dining.id
    assert ids(await listing(auth_client, month=NOV)) == []
    assert ids(await listing(auth_client, month="2026-10-01")) == [made["id"]]


async def test_an_edit_is_validated_like_an_add(auth_client, db, home):
    made = (await auth_client.post(f"{BASE}/transactions", json=hand(home))).json()
    coded(
        await auth_client.put(f"{BASE}/transactions/{made['id']}", json=hand(home, amount="0")),
        422,
        "amount_zero",
    )
    assert (await fresh(db, made["id"])).amount == Decimal("18.00")


async def test_removing_one_added_by_hand(auth_client, db, home):
    made = (await auth_client.post(f"{BASE}/transactions", json=hand(home))).json()
    resp = await auth_client.delete(f"{BASE}/transactions/{made['id']}")
    assert resp.status_code == 204
    assert await fresh(db, made["id"]) is None


async def test_a_feed_row_cannot_be_edited_or_removed(auth_client, db, home):
    row = await grocery(db, home.checking, date(2026, 11, 3))
    await db.commit()
    coded(await auth_client.put(f"{BASE}/transactions/{row.id}", json=hand(home)), 409, "not_yours")
    coded(await auth_client.delete(f"{BASE}/transactions/{row.id}"), 409, "not_yours")
    stored = await fresh(db, row.id)
    assert stored is not None and stored.amount == Decimal("54.10")


async def test_edit_and_remove_of_an_unknown_transaction_are_404(auth_client, db, home):
    assert (await auth_client.put(f"{BASE}/transactions/999", json=hand(home))).status_code == 404
    assert (await auth_client.delete(f"{BASE}/transactions/999")).status_code == 404


async def test_a_hand_added_row_may_be_placed_again(auth_client, db, home):
    made = (await auth_client.post(f"{BASE}/transactions", json=hand(home))).json()
    resp = await place(auth_client, made["id"], target="not_counted")
    assert resp.status_code == 200, resp.text
    assert resp.json()["transaction"]["placement"]["target"] == "not_counted"


# --- what these routes do not do -----------------------------------------------------------


async def test_no_route_writes_a_change_log_row_or_logs_a_transaction(
    auth_client, db, home, caplog
):
    row = await grocery(db, home.checking, date(2026, 11, 3))
    await db.commit()
    with caplog.at_level(logging.DEBUG):
        await listing(auth_client, month=NOV)
        await place(
            auth_client, row.id, target="category", category_id=home.dining.id, remember=True
        )
        made = (
            await auth_client.post(
                f"{BASE}/transactions", json=hand(home, description="Example Bake Sale")
            )
        ).json()
        await auth_client.put(
            f"{BASE}/transactions/{made['id']}", json=hand(home, description="Example Bake Sale")
        )
        await auth_client.delete(f"{BASE}/transactions/{made['id']}")
    assert await db.scalar(select(func.count()).select_from(ChangeLog)) == 0
    said = caplog.text.casefold()
    for words in ("example market", "example bake sale", "54.10", "18.00"):
        assert words not in said
