"""The six spending-from-transactions tables (2026-12-17 spending from transactions spec §4).
Invented institutions, merchants and figures only."""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.database import Base
from app.models import (
    CHOSEN_BY,
    FEED_STATUSES,
    RULE_MATCHES,
    TARGETS,
    BankTransaction,
    BankTransactionFeed,
    Connection,
    ConnectionAccount,
    SpendingCategoryMap,
    SpendingFeedAccount,
    SpendingRule,
    SpendingSyncMonth,
)
from app.services.snapshot import EXCLUDED_TABLES, EXPORTED_TABLES
from tests import spending_feed_factories as factories

SPENDING_TABLES = {
    "bank_transactions",
    "bank_transaction_feeds",
    "spending_feed_accounts",
    "spending_rules",
    "spending_category_map",
    "spending_sync_months",
}
CONNECTION_TABLES = {
    "connections",
    "connection_accounts",
    "connection_split_members",
    "balance_readings",
    "account_rules",
    "sync_months",
}


def test_vocabularies_are_the_spec_lists():
    assert TARGETS == ("category", "take_home", "not_counted")
    assert FEED_STATUSES == ("waiting", "recent", "complete", "none")
    assert RULE_MATCHES == ("merchant", "text")
    assert CHOSEN_BY == ("suggested", "you")


def test_the_six_tables_are_neither_exported_nor_restored():
    assert SPENDING_TABLES <= set(Base.metadata.tables)
    assert SPENDING_TABLES <= EXCLUDED_TABLES
    assert not SPENDING_TABLES & {name for _, name in EXPORTED_TABLES}


def test_no_foreign_key_leaves_the_connection_tables():
    """Spec §4: a restore TRUNCATEs every exported table with CASCADE, which would empty any
    table holding a foreign key into one of them. Every foreign key of the six points at a
    connection table or at one of the six."""
    exported = {name for _, name in EXPORTED_TABLES}
    allowed = SPENDING_TABLES | CONNECTION_TABLES
    for name in sorted(SPENDING_TABLES):
        for fk in Base.metadata.tables[name].foreign_keys:
            target = fk.column.table.name
            assert target not in exported, f"{name}.{fk.parent.name} references {target}"
            assert target in allowed, f"{name}.{fk.parent.name} references {target}"


@pytest.mark.parametrize(
    ("table", "column"),
    [
        ("bank_transactions", "decision_category_id"),
        ("bank_transactions", "decision_person_id"),
        ("spending_rules", "category_id"),
        ("spending_rules", "person_id"),
        ("spending_category_map", "category_id"),
    ],
)
def test_soft_references_are_plain_integers(table, column):
    col = Base.metadata.tables[table].c[column]
    assert not col.foreign_keys, f"{table}.{column} must stay a soft reference"
    assert col.nullable


def _columns(table: str) -> dict[str, tuple[str, bool]]:
    return {col.name: (str(col.type), col.nullable) for col in Base.metadata.tables[table].columns}


def test_bank_transactions_columns_are_the_specs():
    assert _columns("bank_transactions") == {
        "id": ("INTEGER", False),
        "connection_account_id": ("INTEGER", True),
        "external_id": ("VARCHAR(120)", True),
        "posted_on": ("DATE", False),
        "authorized_on": ("DATE", True),
        "spent_on": ("DATE", False),
        "amount": ("NUMERIC(12, 2)", False),
        "currency": ("VARCHAR(8)", True),
        "description": ("VARCHAR(255)", False),
        "merchant": ("VARCHAR(160)", True),
        "pfc_primary": ("VARCHAR(64)", True),
        "pfc_detailed": ("VARCHAR(96)", True),
        "decision": ("VARCHAR(12)", True),
        "decision_category_id": ("INTEGER", True),
        "decision_person_id": ("INTEGER", True),
        "decided_at": ("DATETIME", True),
        "created_at": ("DATETIME", False),
        "updated_at": ("DATETIME", False),
    }
    indexes = {
        tuple(c.name for c in ix.columns)
        for ix in Base.metadata.tables["bank_transactions"].indexes
    }
    assert indexes == {("spent_on",), ("connection_account_id", "spent_on")}


def test_the_other_five_tables_columns_are_the_specs():
    assert _columns("bank_transaction_feeds") == {
        "connection_id": ("INTEGER", False),
        "cursor": ("TEXT", True),
        "status": ("VARCHAR(12)", False),
        "read_at": ("DATETIME", True),
        "attempt_at": ("DATETIME", True),
        "detail": ("TEXT", True),
    }
    assert _columns("spending_feed_accounts") == {
        "connection_account_id": ("INTEGER", False),
        "counts": ("BOOLEAN", False),
    }
    assert _columns("spending_rules") == {
        "id": ("INTEGER", False),
        "match": ("VARCHAR(8)", False),
        "pattern": ("VARCHAR(160)", False),
        "label": ("VARCHAR(160)", True),
        "target": ("VARCHAR(12)", False),
        "category_id": ("INTEGER", True),
        "person_id": ("INTEGER", True),
        "created_at": ("DATETIME", False),
    }
    assert _columns("spending_category_map") == {
        "pfc": ("VARCHAR(96)", False),
        "primary": ("VARCHAR(64)", False),
        "target": ("VARCHAR(12)", True),
        "category_id": ("INTEGER", True),
        "chosen_by": ("VARCHAR(10)", False),
        "updated_at": ("DATETIME", False),
    }
    assert _columns("spending_sync_months") == {
        "month": ("DATE", False),
        "recorded_at": ("DATETIME", False),
        "batch_id": ("VARCHAR(36)", False),
        "refreshed_at": ("DATETIME", True),
        "reader_saved_at": ("DATETIME", True),
    }


def test_keys_that_are_another_rows_id_are_never_generated():
    for table, column in (
        ("bank_transaction_feeds", "connection_id"),
        ("spending_feed_accounts", "connection_account_id"),
    ):
        col = Base.metadata.tables[table].c[column]
        assert col.primary_key and col.autoincrement is False, f"{table}.{column}"


async def _login(db, external_id: str = "item-1") -> Connection:
    row = Connection(
        provider="plaid",
        environment="production",
        external_id=external_id,
        institution_name="Example Bank",
    )
    db.add(row)
    await db.flush()
    return row


async def _external(db, login: Connection, external_id: str = "acc-1") -> ConnectionAccount:
    row = ConnectionAccount(
        connection_id=login.id, external_id=external_id, name="Everyday Checking", kind="depository"
    )
    db.add(row)
    await db.flush()
    return row


def _txn(account_id: int | None, external_id: str | None, **values) -> BankTransaction:
    day = values.pop("day", date(2026, 11, 12))
    return BankTransaction(
        connection_account_id=account_id,
        external_id=external_id,
        posted_on=day,
        spent_on=day,
        amount=values.pop("amount", Decimal("54.10")),
        description=values.pop("description", "EXAMPLE MARKET 0042"),
        **values,
    )


async def test_a_bank_transaction_round_trips_with_its_defaults(db):
    login = await _login(db)
    checking = await _external(db, login)
    db.add(_txn(checking.id, "txn-1", merchant="Example Market"))
    await db.commit()

    row = (await db.execute(select(BankTransaction))).scalar_one()
    assert row.amount == Decimal("54.10")
    assert row.authorized_on is None and row.currency is None
    assert row.pfc_primary is None and row.pfc_detailed is None
    assert row.decision is None and row.decision_category_id is None
    assert row.decision_person_id is None and row.decided_at is None
    assert row.created_at.tzinfo is not None and row.updated_at.tzinfo is not None
    first = row.updated_at
    row.decision = "not_counted"
    await db.commit()
    assert row.updated_at > first


async def test_one_row_per_account_and_external_id(db):
    login = await _login(db)
    checking = await _external(db, login)
    other = await _external(db, login, "acc-2")
    db.add_all([_txn(checking.id, "txn-1"), _txn(other.id, "txn-1")])  # another account: fine
    await db.commit()
    db.add(_txn(checking.id, "txn-1", amount=Decimal("1.00")))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_any_number_of_transactions_added_by_hand(db):
    """Postgres treats nulls as distinct, so hand-added rows (no account, no external id)
    never collide with each other."""
    db.add_all([_txn(None, None), _txn(None, None, description="Farmers market cash")])
    await db.commit()
    rows = (await db.execute(select(BankTransaction))).scalars().all()
    assert len(rows) == 2


async def test_deleting_an_external_account_takes_its_transactions_and_its_switch(db):
    login = await _login(db)
    checking = await _external(db, login)
    kept = await _external(db, login, "acc-2")
    db.add_all(
        [
            _txn(checking.id, "txn-1"),
            _txn(kept.id, "txn-2"),
            _txn(None, None),
            SpendingFeedAccount(connection_account_id=checking.id, counts=False),
            SpendingFeedAccount(connection_account_id=kept.id, counts=True),
        ]
    )
    await db.commit()

    await db.delete(checking)
    await db.commit()
    db.expunge_all()
    left = {row.external_id for row in (await db.execute(select(BankTransaction))).scalars()}
    assert left == {"txn-2", None}
    switches = (await db.execute(select(SpendingFeedAccount))).scalars().all()
    assert [row.connection_account_id for row in switches] == [kept.id]


async def test_deleting_a_login_takes_its_feed_row_and_everything_under_it(db):
    login = await _login(db)
    other = await _login(db, "item-2")
    checking = await _external(db, login)
    db.add_all(
        [
            BankTransactionFeed(connection_id=login.id, status="complete", cursor="cursor-1"),
            BankTransactionFeed(connection_id=other.id, status="waiting"),
            _txn(checking.id, "txn-1"),
        ]
    )
    await db.commit()

    await db.delete(login)
    await db.commit()
    db.expunge_all()
    feeds = (await db.execute(select(BankTransactionFeed))).scalars().all()
    assert [feed.connection_id for feed in feeds] == [other.id]
    assert (await db.execute(select(BankTransaction))).scalars().all() == []


async def test_a_feed_row_round_trips(db):
    login = await _login(db)
    at = datetime(2026, 12, 17, 14, 0, tzinfo=UTC)
    db.add(BankTransactionFeed(connection_id=login.id, status="recent", read_at=at, attempt_at=at))
    await db.commit()
    feed = await db.get(BankTransactionFeed, login.id)
    assert (feed.status, feed.cursor, feed.detail) == ("recent", None, None)
    assert feed.read_at == at and feed.attempt_at == at


async def test_a_feed_row_needs_its_login(db):
    db.add(BankTransactionFeed(connection_id=999, status="waiting"))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_a_rule_round_trips_and_one_per_match_and_pattern(db):
    db.add(
        SpendingRule(
            match="merchant",
            pattern="example market",
            label="Example Market",
            target="category",
            category_id=4,
        )
    )
    # The same pattern under the other match is another rule.
    db.add(SpendingRule(match="text", pattern="example market", target="not_counted"))
    await db.commit()
    rule = (
        await db.execute(select(SpendingRule).where(SpendingRule.match == "merchant"))
    ).scalar_one()
    assert (rule.label, rule.target, rule.category_id, rule.person_id) == (
        "Example Market",
        "category",
        4,
        None,
    )
    assert rule.created_at.tzinfo is not None

    db.add(SpendingRule(match="merchant", pattern="example market", target="take_home"))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_a_category_list_row_defaults_to_suggested(db):
    db.add(
        SpendingCategoryMap(
            pfc="FOOD_AND_DRINK_GROCERIES",
            primary="FOOD_AND_DRINK",
            target="category",
            category_id=4,
        )
    )
    db.add(SpendingCategoryMap(pfc="OTHER_OTHER", primary="OTHER"))  # ask the reader
    await db.commit()
    groceries = await db.get(SpendingCategoryMap, "FOOD_AND_DRINK_GROCERIES")
    assert groceries.chosen_by == "suggested"
    assert groceries.updated_at.tzinfo is not None
    first = groceries.updated_at
    groceries.chosen_by = "you"
    await db.commit()
    assert groceries.updated_at > first
    other = await db.get(SpendingCategoryMap, "OTHER_OTHER")
    assert (other.target, other.category_id) == (None, None)


async def test_a_category_list_row_per_detailed_code(db):
    db.add(SpendingCategoryMap(pfc="OTHER_OTHER", primary="OTHER"))
    await db.commit()
    db.add(SpendingCategoryMap(pfc="OTHER_OTHER", primary="OTHER", target="not_counted"))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_a_spending_sync_month_round_trips(db):
    db.add(
        SpendingSyncMonth(month=date(2026, 11, 1), batch_id="0b9f8c1e-0000-4000-8000-000000000001")
    )
    await db.commit()
    row = await db.get(SpendingSyncMonth, date(2026, 11, 1))
    assert row.recorded_at.tzinfo is not None and row.recorded_at <= datetime.now(UTC)
    assert row.refreshed_at is None and row.reader_saved_at is None


@pytest.mark.parametrize("day", [2, 15, 30])
async def test_a_spending_sync_month_is_a_first_of_month(db, day):
    db.add(SpendingSyncMonth(month=date(2026, 11, day), batch_id="b"))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_a_spending_switch_needs_its_account(db):
    db.add(SpendingFeedAccount(connection_account_id=999, counts=True))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


# ── the factories later lanes build on (tests/spending_feed_factories.py) ─────────────


@pytest.mark.parametrize(
    ("pfc", "primary"),
    [
        ("FOOD_AND_DRINK_GROCERIES", "FOOD_AND_DRINK"),
        ("TRANSFER_IN_ACCOUNT_TRANSFER", "TRANSFER_IN"),
        ("TRANSFER_OUT_SAVINGS", "TRANSFER_OUT"),
        ("INCOME_SALARY", "INCOME"),
        ("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", "LOAN_PAYMENTS"),
        ("GOVERNMENT_AND_NON_PROFIT_DONATIONS", "GOVERNMENT_AND_NON_PROFIT"),
        ("OTHER_OTHER", "OTHER"),
        ("MYSTERY_CODE", "MYSTERY"),
    ],
)
def test_primary_of_reads_the_longest_primary_that_fits(pfc, primary):
    assert factories.primary_of(pfc) == primary


async def test_categories_are_appended_in_order_and_the_first_person_is_primary(db):
    groceries = await factories.category(db, "Groceries")
    dining = await factories.category(db, "Dining", active=False)
    taxes = await factories.category(db, "Income Tax", kind="tax")
    assert [c.sort_order for c in (groceries, dining, taxes)] == [0, 1, 2]
    assert (dining.is_active, taxes.kind, taxes.slug) == (False, "tax", "income-tax")
    alex = await factories.person(db, "Alex")
    sam = await factories.person(db, "Sam")
    assert (alex.is_primary, sam.is_primary) == (True, False)


async def test_bank_txn_by_feed_and_by_hand(db):
    login = await _login(db)
    checking = await _external(db, login)
    first = await factories.bank_txn(db, checking, spent_on=date(2026, 11, 3), amount="12.50")
    second = await factories.bank_txn(db, checking, spent_on=date(2026, 11, 3), amount="-4")
    assert first.external_id and second.external_id and first.external_id != second.external_id
    assert first.posted_on == date(2026, 11, 3) and first.amount == Decimal("12.50")
    assert first.decided_at is None
    by_hand = await factories.bank_txn(
        db,
        spent_on=date(2026, 11, 4),
        amount=Decimal("30.00"),
        description="Farmers market cash",
        merchant=None,
        decision="category",
        decision_category_id=7,
    )
    assert (by_hand.connection_account_id, by_hand.external_id) == (None, None)
    assert by_hand.decided_at is not None
    row = await factories.map_row(db, "FOOD_AND_DRINK_GROCERIES", target=None)
    assert (row.primary, row.chosen_by) == ("FOOD_AND_DRINK", "suggested")
    switch = await factories.counts(db, checking, False)
    assert switch.counts is False
    await db.commit()
