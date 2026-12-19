"""The six account-connection tables (2026-12-17 account connections spec §4). Invented
institutions and figures only."""

from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.database import Base
from app.models import (
    CONNECTION_PROVIDERS,
    CONNECTION_STATUSES,
    INVERTED_KINDS,
    MAPPING_MODES,
    RULE_KINDS,
    SPLIT_KINDS,
    AccountRule,
    BalanceReading,
    Connection,
    ConnectionAccount,
    ConnectionSplitMember,
    SyncMonth,
)
from app.services.snapshot import EXCLUDED_TABLES, EXPORTED_TABLES

CONNECTION_TABLES = {
    "connections",
    "connection_accounts",
    "connection_split_members",
    "balance_readings",
    "account_rules",
    "sync_months",
}


def test_vocabularies_are_the_spec_lists():
    assert CONNECTION_PROVIDERS == ("plaid", "snaptrade")
    assert CONNECTION_STATUSES == ("active", "needs_reconnect", "error", "removed")
    assert MAPPING_MODES == ("unmapped", "direct", "split", "ignored")
    assert SPLIT_KINDS == ("pre_tax", "roth", "after_tax", "employer_match", "none")
    assert RULE_KINDS == ("carry_forward", "monthly_step")
    assert INVERTED_KINDS == frozenset({"credit", "loan", "line_of_credit", "mortgage"})


def test_the_six_tables_are_neither_exported_nor_restored():
    assert CONNECTION_TABLES <= set(Base.metadata.tables)
    assert CONNECTION_TABLES <= EXCLUDED_TABLES
    assert not CONNECTION_TABLES & {name for _, name in EXPORTED_TABLES}


def test_no_foreign_key_leaves_the_six_tables():
    """Spec §4: a restore TRUNCATEs every exported table with CASCADE, which would empty any
    table holding a foreign key into one of them, and with it Plaid tokens that cost a
    lifetime slot to re-issue. References to accounts and people are plain integers, so
    every foreign key of the six stays among the six."""
    exported = {name for _, name in EXPORTED_TABLES}
    for name in sorted(CONNECTION_TABLES):
        table = Base.metadata.tables[name]
        for fk in table.foreign_keys:
            target = fk.column.table.name
            assert target not in exported, f"{name}.{fk.parent.name} references {target}"
            assert target in CONNECTION_TABLES, f"{name}.{fk.parent.name} references {target}"


def test_soft_references_are_plain_integers():
    for table, column in (
        ("connections", "person_id"),
        ("connection_accounts", "account_id"),
        ("connection_split_members", "account_id"),
        ("account_rules", "account_id"),
    ):
        col = Base.metadata.tables[table].c[column]
        assert not col.foreign_keys, f"{table}.{column} must stay a soft reference"


def test_the_rule_key_is_the_account_id_and_never_generated():
    col = Base.metadata.tables["account_rules"].c.account_id
    assert col.primary_key and col.autoincrement is False


def _login(**overrides) -> Connection:
    values = {
        "provider": "plaid",
        "environment": "production",
        "external_id": "item-1",
        "institution_name": "Example Bank",
    }
    return Connection(**{**values, **overrides})


async def test_a_login_and_its_accounts_round_trip_with_their_defaults(db):
    login = _login()
    db.add(login)
    await db.flush()
    checking = ConnectionAccount(
        connection_id=login.id, external_id="acc-1", name="Everyday Checking", kind="depository"
    )
    card = ConnectionAccount(
        connection_id=login.id, external_id="acc-2", name="Rewards Card", kind="credit"
    )
    db.add_all([checking, card])
    await db.commit()

    stored = (await db.execute(select(Connection))).scalar_one()
    assert stored.status == "active"
    assert stored.created_at is not None and stored.created_at.tzinfo is not None
    assert stored.secret is None and stored.person_id is None and stored.removed_at is None
    accounts = {a.external_id: a for a in (await db.execute(select(ConnectionAccount))).scalars()}
    assert accounts["acc-1"].mapping_mode == "unmapped"
    assert accounts["acc-1"].account_id is None
    assert accounts["acc-1"].is_gone is False
    # §4.2: liabilities arrive as positive amounts owed; the dashboard stores them negative.
    assert accounts["acc-1"].invert_sign is False
    assert accounts["acc-2"].invert_sign is True


@pytest.mark.parametrize("kind", sorted(INVERTED_KINDS))
async def test_every_liability_kind_defaults_to_a_flipped_sign(db, kind):
    login = _login()
    db.add(login)
    await db.flush()
    row = ConnectionAccount(connection_id=login.id, external_id="x", name="Owed", kind=kind)
    db.add(row)
    await db.commit()
    assert row.invert_sign is True


async def test_an_explicit_sign_wins_over_the_default(db):
    login = _login()
    db.add(login)
    await db.flush()
    row = ConnectionAccount(
        connection_id=login.id, external_id="x", name="Card", kind="credit", invert_sign=False
    )
    db.add(row)
    await db.commit()
    assert row.invert_sign is False


async def test_one_login_per_provider_environment_and_external_id(db):
    db.add(_login())
    db.add(_login(environment="sandbox"))  # the same item id in another environment is fine
    await db.commit()
    db.add(_login())
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_deleting_a_login_takes_its_accounts_members_and_readings(db):
    login = _login()
    db.add(login)
    await db.flush()
    plan = ConnectionAccount(
        connection_id=login.id,
        external_id="plan",
        name="Example Plan",
        kind="investment",
        mapping_mode="split",
    )
    db.add(plan)
    await db.flush()
    db.add_all(
        [
            ConnectionSplitMember(connection_account_id=plan.id, account_id=33, kind="pre_tax"),
            ConnectionSplitMember(connection_account_id=plan.id, account_id=34, kind="roth"),
            BalanceReading(
                connection_account_id=plan.id,
                reading_date=date(2027, 1, 1),
                balance=Decimal("1234.56"),
                currency="USD",
            ),
        ]
    )
    await db.commit()
    reading = (await db.execute(select(BalanceReading))).scalar_one()
    assert reading.fetched_at is not None and reading.fetched_at.tzinfo is not None

    await db.delete(login)
    await db.commit()
    for model in (ConnectionAccount, ConnectionSplitMember, BalanceReading):
        assert (await db.execute(select(model))).scalars().all() == []


async def test_one_reading_per_external_account_per_day(db):
    login = _login()
    db.add(login)
    await db.flush()
    acct = ConnectionAccount(connection_id=login.id, external_id="a", name="A", kind="depository")
    db.add(acct)
    await db.flush()
    day = date(2027, 1, 2)
    db.add(BalanceReading(connection_account_id=acct.id, reading_date=day, balance=Decimal("1")))
    await db.commit()
    db.add(BalanceReading(connection_account_id=acct.id, reading_date=day, balance=Decimal("2")))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_a_split_names_each_account_once(db):
    login = _login()
    db.add(login)
    await db.flush()
    plan = ConnectionAccount(
        connection_id=login.id, external_id="p", name="Plan", kind="investment"
    )
    db.add(plan)
    await db.flush()
    db.add(ConnectionSplitMember(connection_account_id=plan.id, account_id=5, kind="pre_tax"))
    await db.commit()
    db.add(ConnectionSplitMember(connection_account_id=plan.id, account_id=5, kind="roth"))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_rules_and_sync_months_round_trip(db):
    batch = uuid4()
    db.add(AccountRule(account_id=40, kind="monthly_step", amount=Decimal("-50.00")))
    db.add(SyncMonth(month=date(2027, 1, 1), batch_id=batch))
    await db.commit()
    rule = await db.get(AccountRule, 40)
    assert (rule.kind, rule.amount) == ("monthly_step", Decimal("-50.00"))
    assert rule.updated_at.tzinfo is not None
    first = rule.updated_at
    rule.amount = Decimal("-60.00")
    await db.commit()
    assert rule.updated_at > first
    month = await db.get(SyncMonth, date(2027, 1, 1))
    assert month.batch_id == batch and month.filled_at is None
    assert month.recorded_at <= datetime.now(UTC)


async def test_a_sync_month_is_a_first_of_month(db):
    db.add(SyncMonth(month=date(2027, 1, 2)))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_a_reading_keeps_the_employer_stock_deposits_it_was_read_with(db):
    """2026-12-18 portfolio positions spec §4.4: newest first, null when not read."""
    login = _login(provider="snaptrade")
    db.add(login)
    await db.flush()
    acct = ConnectionAccount(
        connection_id=login.id, external_id="awards", name="Awards", kind="investment"
    )
    db.add(acct)
    await db.flush()
    deposits = [
        {"on": "2027-01-04", "units": "42", "award": True},
        {"on": "2026-12-31", "units": "7.5", "award": False},
    ]
    db.add_all(
        [
            BalanceReading(
                connection_account_id=acct.id,
                reading_date=date(2027, 1, 4),
                balance=Decimal("1"),
                deposits=deposits,
            ),
            BalanceReading(
                connection_account_id=acct.id, reading_date=date(2027, 1, 5), balance=Decimal("1")
            ),
        ]
    )
    await db.commit()
    stored = (
        await db.execute(select(BalanceReading.deposits).order_by(BalanceReading.reading_date))
    ).scalars()
    assert list(stored) == [deposits, None]  # None is SQL NULL, not a JSON null
