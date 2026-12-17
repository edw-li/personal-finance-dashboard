"""Storing each Plaid login's transactions (2026-12-17 spending-from-transactions spec §5.2, §14
"pull").

Plaid answers through FakeProviders on factory.TRANSPORT_OVERRIDE only, so no request leaves the
machine. Invented names, merchants, ids and figures only; the keys are obviously fake."""

import logging
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx
import pytest
from sqlalchemy import event, func, select

from app.models import BankTransaction, BankTransactionFeed, Connection, SpendingCategoryMap
from app.services.connections import factory, transactions
from app.services.connections.crypto import SecretUnreadable
from app.services.connections.providers.base import ProviderTransaction, TransactionsUpdate
from app.services.connections.transactions import apply_update, pull_transactions, rearm_feed
from tests.connections_factories import (
    FakeProviders,
    configure_plaid,
    external,
    login,
    plaid_error,
    plaid_sync_page,
    plaid_transaction,
)
from tests.spending_feed_factories import bank_txn, category, feed, map_row

NOW = datetime(2026, 12, 17, 14, 0, tzinfo=UTC)
LATER = NOW + timedelta(days=1)
RESULT_KEYS = {"connection_id", "ok", "added", "changed", "removed", "error"}
# What must never reach a log line: a transaction's description, merchant and amount.
DESCRIPTION = "EXAMPLE MARKET 0042 SPRINGFIELD"
MERCHANT = "Example Market"
AMOUNT = "987.65"


@pytest.fixture
def fake(monkeypatch) -> FakeProviders:
    providers = FakeProviders()
    providers.install(monkeypatch)
    return providers


@pytest.fixture
def plaid(fake, monkeypatch):
    configure_plaid(monkeypatch, "production")
    client = factory.plaid_client()
    assert client is not None
    return client


async def bank(db, external_id: str = "item-1", *, token: str = "access-one", accounts=("a-1",)):
    """A login with external accounts, committed; returns the login and its accounts by id."""
    connection = await login(db, external_id, token=token)
    rows = {}
    for account_id in accounts:
        rows[account_id] = await external(db, connection, account_id)
    await db.commit()
    return connection, rows


async def stored(db, connection_id: int | None = None) -> dict[str, BankTransaction]:
    query = select(BankTransaction).execution_options(populate_existing=True)
    rows = (await db.execute(query)).scalars().all()
    if connection_id is not None:
        from app.models import ConnectionAccount

        ids = set(
            (
                await db.execute(
                    select(ConnectionAccount.id).where(
                        ConnectionAccount.connection_id == connection_id
                    )
                )
            ).scalars()
        )
        rows = [row for row in rows if row.connection_account_id in ids]
    return {row.external_id: row for row in rows}


async def feed_of(db, connection_id: int) -> BankTransactionFeed | None:
    return await db.get(BankTransactionFeed, connection_id, populate_existing=True)


def result(connection_id: int, added=0, changed=0, removed=0, error=None) -> dict:
    return {
        "connection_id": connection_id,
        "ok": error is None,
        "added": added,
        "changed": changed,
        "removed": removed,
        "error": error,
    }


def txn(transaction_id: str, account_id: str = "a-1", amount="54.10", **values) -> dict:
    return plaid_transaction(transaction_id, account_id, amount, **values)


# --- storing an update ---------------------------------------------------------------------


async def test_a_first_update_inserts_every_posted_transaction(db, fake, plaid):
    connection, accounts = await bank(db, accounts=("a-1", "a-2"))
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(
            added=[
                txn("t-1", amount=54.1, authorized_date="2026-11-11"),
                txn(
                    "t-2",
                    "a-2",
                    "-2500.00",
                    date="2026-11-30",
                    name="EXAMPLE CORP PAYROLL",
                    merchant_name=None,
                    primary="INCOME",
                    detailed="INCOME_WAGES",
                    currency=None,
                ),
            ],
            next_cursor="cursor-7",
        )
    ]

    answer = await pull_transactions(db, plaid, connection, now=NOW)

    assert set(answer) == RESULT_KEYS
    assert answer == result(connection.id, added=2)
    assert fake.sync_cursors["access-one"] == [None]
    rows = await stored(db)
    assert set(rows) == {"t-1", "t-2"}
    grocery = rows["t-1"]
    assert grocery.connection_account_id == accounts["a-1"].id
    assert (grocery.posted_on, grocery.authorized_on, grocery.spent_on) == (
        date(2026, 11, 12),
        date(2026, 11, 11),
        date(2026, 11, 11),  # the authorised day when there is one
    )
    assert grocery.amount == Decimal("54.10")
    assert (grocery.currency, grocery.description, grocery.merchant) == (
        "USD",
        "EXAMPLE MARKET 0042",
        "Example Market",
    )
    assert (grocery.pfc_primary, grocery.pfc_detailed) == (
        "FOOD_AND_DRINK",
        "FOOD_AND_DRINK_GROCERIES",
    )
    assert grocery.decision is None and grocery.decided_at is None
    pay = rows["t-2"]
    assert pay.connection_account_id == accounts["a-2"].id
    assert (pay.authorized_on, pay.spent_on) == (None, date(2026, 11, 30))  # falls back
    assert pay.amount == Decimal("-2500.00") and pay.currency is None and pay.merchant is None

    stream = await feed_of(db, connection.id)
    assert (stream.cursor, stream.status) == ("cursor-7", "complete")
    assert (stream.read_at, stream.attempt_at, stream.detail) == (NOW, NOW, None)


async def test_the_answer_was_committed(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [plaid_sync_page(added=[txn("t-1")])]
    await pull_transactions(db, plaid, connection, now=NOW)
    await db.rollback()
    assert set(await stored(db)) == {"t-1"}
    assert (await feed_of(db, connection.id)).cursor == "cursor-1"


async def test_a_second_update_sends_the_cursor_and_keeps_the_readers_decision(db, fake, plaid):
    connection, _ = await bank(db)
    groceries = await category(db, "Groceries")
    await db.commit()
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1"), txn("t-2", amount="12.00")], next_cursor="cursor-1")
    ]
    await pull_transactions(db, plaid, connection, now=NOW)
    placed = (await stored(db))["t-1"]
    placed.decision = "category"
    placed.decision_category_id = groceries.id
    placed.decided_at = NOW
    await db.commit()

    # Both sent again: one changed (its amount), one exactly as stored.
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(
            added=[txn("t-1", amount="60.25"), txn("t-2", amount="12.00")],
            next_cursor="cursor-2",
        )
    ]
    answer = await pull_transactions(db, plaid, connection, now=LATER)

    assert answer == result(connection.id, changed=1)
    assert fake.sync_cursors["access-one"] == [None, "cursor-1"]
    rows = await stored(db)
    assert rows["t-1"].amount == Decimal("60.25")
    assert (rows["t-1"].decision, rows["t-1"].decision_category_id) == ("category", groceries.id)
    assert rows["t-1"].decided_at == NOW
    assert await db.scalar(select(func.count()).select_from(BankTransaction)) == 2
    stream = await feed_of(db, connection.id)
    assert (stream.cursor, stream.read_at) == ("cursor-2", LATER)


async def test_changed_counts_only_rows_whose_provider_fields_differ(db, fake, plaid):
    connection, _ = await bank(db)
    first = [
        txn("t-1"),
        txn("t-2"),
        txn("t-3"),
        txn("t-4"),
        txn("t-5"),
    ]
    fake.transaction_pages["access-one"] = [plaid_sync_page(added=first)]
    await pull_transactions(db, plaid, connection, now=NOW)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(
            modified=[
                txn("t-1"),  # the same in every field
                txn("t-2", name="EXAMPLE MARKET 0042 NEW"),
                txn("t-3", merchant_name="Example Grocer"),
                txn("t-4", detailed="FOOD_AND_DRINK_RESTAURANT"),
                txn("t-5", amount=54.1),  # a float of the same cents is no change
            ]
        )
    ]
    answer = await pull_transactions(db, plaid, connection, now=LATER)
    assert (answer["added"], answer["changed"], answer["removed"]) == (0, 3, 0)


async def test_a_posted_transaction_modified_later_is_updated_and_its_day_recomputed(
    db, fake, plaid
):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1", date="2026-12-01", authorized_date="2026-11-30")])
    ]
    await pull_transactions(db, plaid, connection, now=NOW)
    assert (await stored(db))["t-1"].spent_on == date(2026, 11, 30)

    fake.transaction_pages["access-one"] = [
        plaid_sync_page(modified=[txn("t-1", date="2026-12-02", authorized_date=None)])
    ]
    answer = await pull_transactions(db, plaid, connection, now=LATER)
    assert answer["changed"] == 1
    row = (await stored(db))["t-1"]
    assert (row.posted_on, row.authorized_on, row.spent_on) == (
        date(2026, 12, 2),
        None,
        date(2026, 12, 2),
    )


async def test_pending_transactions_are_never_stored(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1"), txn("p-1", pending=True)])
    ]
    answer = await pull_transactions(db, plaid, connection, now=NOW)
    assert answer["added"] == 1
    assert set(await stored(db)) == {"t-1"}


async def test_a_pending_entry_for_a_stored_row_leaves_it_alone(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [plaid_sync_page(added=[txn("t-1")])]
    await pull_transactions(db, plaid, connection, now=NOW)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(modified=[txn("t-1", amount="1.00", pending=True)], next_cursor="cursor-2")
    ]
    answer = await pull_transactions(db, plaid, connection, now=LATER)
    assert answer == result(connection.id)
    assert (await stored(db))["t-1"].amount == Decimal("54.10")


async def test_an_update_that_is_all_pending_stores_nothing_but_moves_the_cursor(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(
            added=[txn("p-1", pending=True), txn("p-2", pending=True)], next_cursor="cursor-5"
        )
    ]
    answer = await pull_transactions(db, plaid, connection, now=NOW)
    assert answer == result(connection.id)
    assert await stored(db) == {}
    stream = await feed_of(db, connection.id)
    assert (stream.cursor, stream.read_at) == ("cursor-5", NOW)


async def test_a_pending_transaction_posted_under_a_new_id_is_stored_once(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("p-1", pending=True)], next_cursor="cursor-1"),
    ]
    await pull_transactions(db, plaid, connection, now=NOW)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1")], removed=["p-1"], next_cursor="cursor-2"),
    ]
    answer = await pull_transactions(db, plaid, connection, now=LATER)
    # The pending one was never stored, so its removal deletes nothing.
    assert answer == result(connection.id, added=1)
    assert set(await stored(db)) == {"t-1"}


async def test_a_pending_transaction_posted_under_the_same_id_is_inserted(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1", pending=True)], next_cursor="cursor-1"),
    ]
    await pull_transactions(db, plaid, connection, now=NOW)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(modified=[txn("t-1")], next_cursor="cursor-2"),
    ]
    answer = await pull_transactions(db, plaid, connection, now=LATER)
    # A modified entry for a row never stored is inserted, and counts as added.
    assert answer == result(connection.id, added=1)
    assert set(await stored(db)) == {"t-1"}


async def test_removed_deletes_the_rows_and_an_unknown_id_is_harmless(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1"), txn("t-2"), txn("t-3")])
    ]
    await pull_transactions(db, plaid, connection, now=NOW)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(removed=["t-1", "t-3", "never-stored"], next_cursor="cursor-2")
    ]
    answer = await pull_transactions(db, plaid, connection, now=LATER)
    assert answer == result(connection.id, removed=2)
    assert set(await stored(db)) == {"t-2"}


async def test_removed_reaches_only_this_logins_accounts(db, fake, plaid):
    mine, _ = await bank(db)
    other, other_accounts = await bank(db, "item-2", token="access-two", accounts=("b-1",))
    theirs = await bank_txn(
        db, other_accounts["b-1"], spent_on=date(2026, 11, 3), amount="8.00", external_id="t-1"
    )
    await db.commit()
    fake.transaction_pages["access-one"] = [plaid_sync_page(added=[txn("t-1")])]
    await pull_transactions(db, plaid, mine, now=NOW)
    assert len(await stored(db, mine.id)) == 1

    fake.transaction_pages["access-one"] = [plaid_sync_page(removed=["t-1"])]
    answer = await pull_transactions(db, plaid, mine, now=LATER)
    assert answer["removed"] == 1
    assert await stored(db, mine.id) == {}
    survivor = await db.get(BankTransaction, theirs.id, populate_existing=True)
    assert survivor is not None and survivor.amount == Decimal("8.00")


async def test_the_same_id_under_another_login_is_a_row_of_its_own(db, fake, plaid):
    mine, _ = await bank(db)
    _, other_accounts = await bank(db, "item-2", token="access-two", accounts=("b-1",))
    await bank_txn(
        db, other_accounts["b-1"], spent_on=date(2026, 11, 3), amount="8.00", external_id="t-1"
    )
    await db.commit()
    fake.transaction_pages["access-one"] = [plaid_sync_page(added=[txn("t-1")])]
    answer = await pull_transactions(db, plaid, mine, now=NOW)
    assert answer["added"] == 1
    assert await db.scalar(select(func.count()).select_from(BankTransaction)) == 2


async def test_a_transaction_for_an_account_the_login_does_not_list_is_dropped(
    db, fake, plaid, caplog
):
    connection, _ = await bank(db)
    caplog.set_level(logging.INFO, logger=transactions.__name__)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1"), txn("t-2", "a-unknown")])
    ]
    answer = await pull_transactions(db, plaid, connection, now=NOW)
    assert answer["added"] == 1
    assert set(await stored(db)) == {"t-1"}
    assert any("1 dropped" in log.getMessage() for log in caplog.records)


async def test_an_account_the_provider_no_longer_lists_still_takes_its_transactions(
    db, fake, plaid
):
    connection = await login(db, "item-1", token="access-one")
    await external(db, connection, "a-1", is_gone=True)
    await db.commit()
    fake.transaction_pages["access-one"] = [plaid_sync_page(modified=[txn("t-1")])]
    answer = await pull_transactions(db, plaid, connection, now=NOW)
    assert answer["added"] == 1


async def test_an_entry_added_and_modified_in_one_update_is_stored_once_as_last_said(
    db, fake, plaid
):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1")], has_more=True, next_cursor="cursor-a"),
        plaid_sync_page(modified=[txn("t-1", amount="55.00")], next_cursor="cursor-b"),
    ]
    answer = await pull_transactions(db, plaid, connection, now=NOW)
    assert answer["added"] == 1
    assert (await stored(db))["t-1"].amount == Decimal("55.00")


# --- the category list ---------------------------------------------------------------------


async def test_a_new_detailed_code_gets_its_list_row_once_with_a_suggestion(db, fake, plaid):
    connection, _ = await bank(db)
    # A retired category first in order is never suggested.
    await category(db, "Groceries", active=False)
    dining = await category(db, "Dining Out")
    await db.commit()
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(
            added=[
                txn("t-1"),
                txn("t-2"),
                txn("t-3", primary="INCOME", detailed="INCOME_SALARY"),
                txn("t-4", primary=None, detailed=None),
                txn("p-1", pending=True, primary="TRAVEL", detailed="TRAVEL_FLIGHTS"),
            ]
        )
    ]
    await pull_transactions(db, plaid, connection, now=NOW)

    rows = {
        row.pfc: row
        for row in (
            await db.execute(select(SpendingCategoryMap).execution_options(populate_existing=True))
        ).scalars()
    }
    # No row for a pending entry's code, nor for a transaction without one.
    assert set(rows) == {"FOOD_AND_DRINK_GROCERIES", "INCOME_SALARY"}
    grocery = rows["FOOD_AND_DRINK_GROCERIES"]
    assert (grocery.primary, grocery.target, grocery.category_id, grocery.chosen_by) == (
        "FOOD_AND_DRINK",
        "category",
        dining.id,
        "suggested",
    )
    pay = rows["INCOME_SALARY"]
    assert (pay.primary, pay.target, pay.category_id) == ("INCOME", "take_home", None)

    fake.transaction_pages["access-one"] = [plaid_sync_page(added=[txn("t-5")])]
    await pull_transactions(db, plaid, connection, now=LATER)
    assert await db.scalar(select(func.count()).select_from(SpendingCategoryMap)) == 2


async def test_a_code_without_a_primary_is_listed_under_other(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1", primary=None, detailed="TRAVEL_FLIGHTS")])
    ]
    await pull_transactions(db, plaid, connection, now=NOW)
    row = await db.get(SpendingCategoryMap, "TRAVEL_FLIGHTS")
    assert row.primary == "OTHER"


async def test_an_existing_list_row_is_never_overwritten(db, fake, plaid):
    connection, _ = await bank(db)
    await category(db, "Groceries")
    # The reader said "ask me each time" for groceries, and the suggestion found nothing for
    # restaurants once: neither moves.
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target=None, chosen_by="you")
    await map_row(db, "FOOD_AND_DRINK_RESTAURANT", target=None)
    await db.commit()
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(
            added=[txn("t-1"), txn("t-2", detailed="FOOD_AND_DRINK_RESTAURANT")],
        )
    ]
    await pull_transactions(db, plaid, connection, now=NOW)
    grocery = await db.get(SpendingCategoryMap, "FOOD_AND_DRINK_GROCERIES", populate_existing=True)
    assert (grocery.target, grocery.category_id, grocery.chosen_by) == (None, None, "you")
    restaurant = await db.get(
        SpendingCategoryMap, "FOOD_AND_DRINK_RESTAURANT", populate_existing=True
    )
    assert (restaurant.target, restaurant.chosen_by) == (None, "suggested")


# --- history not ready ---------------------------------------------------------------------


async def test_history_not_ready_keeps_a_null_cursor_and_starts_over_next_time(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(next_cursor="", status="NOT_READY"),
        plaid_sync_page(added=[txn("t-1")], status="INITIAL_UPDATE_COMPLETE"),
    ]
    answer = await pull_transactions(db, plaid, connection, now=NOW)
    assert answer == result(connection.id)
    stream = await feed_of(db, connection.id)
    assert (stream.status, stream.cursor, stream.read_at, stream.detail) == (
        "waiting",
        None,
        NOW,
        None,
    )

    await pull_transactions(db, plaid, connection, now=LATER)
    assert fake.sync_cursors["access-one"] == [None, None]
    stream = await feed_of(db, connection.id)
    assert (stream.status, stream.cursor) == ("recent", "cursor-1")


# --- failures ------------------------------------------------------------------------------


async def pulled_once(db, fake, plaid, connection) -> None:
    fake.transaction_pages["access-one"] = [plaid_sync_page(added=[txn("t-1")])]
    await pull_transactions(db, plaid, connection, now=NOW)


@pytest.mark.parametrize(
    ("answer", "sentence"),
    [
        (
            plaid_error("ITEM_LOGIN_REQUIRED", display="Sign in again, please."),
            "Sign in again, please.",
        ),
        (httpx.Response(503), "Plaid answered with an error (HTTP 503)."),
        (
            plaid_error("INVALID_FIELD"),
            "Plaid refused the request (INVALID_FIELD).",
        ),
    ],
    ids=["reconnect", "unavailable", "refused"],
)
async def test_a_provider_failure_is_noted_on_the_feed_and_nothing_else(
    db, fake, plaid, answer, sentence
):
    connection, _ = await bank(db)
    await pulled_once(db, fake, plaid, connection)
    connection_id = connection.id
    fake.transaction_pages["access-one"] = [answer]

    outcome = await pull_transactions(db, plaid, connection, now=LATER)

    assert outcome == result(connection_id, error=sentence)
    stream = await feed_of(db, connection_id)
    assert (stream.status, stream.cursor, stream.read_at) == ("complete", "cursor-1", NOW)
    assert (stream.attempt_at, stream.detail) == (LATER, sentence)
    login_row = await db.get(Connection, connection_id, populate_existing=True)
    assert (login_row.status, login_row.status_detail) == ("active", None)
    assert set(await stored(db)) == {"t-1"}


async def test_a_login_that_does_not_share_transactions_is_not_asked_again_until_rearmed(
    db, fake, plaid
):
    connection, _ = await bank(db)
    connection_id = connection.id
    fake.transaction_pages["access-one"] = [plaid_error("PRODUCTS_NOT_SUPPORTED")]

    outcome = await pull_transactions(db, plaid, connection, now=NOW)

    sentence = "This login does not share transactions."
    assert outcome == result(connection_id, error=sentence)
    stream = await feed_of(db, connection_id)
    assert (stream.status, stream.detail, stream.attempt_at) == ("none", sentence, NOW)
    assert (stream.cursor, stream.read_at) == (None, None)
    login_row = await db.get(Connection, connection_id, populate_existing=True)
    assert login_row.status == "active"

    # The next read leaves it alone: nothing asked, nothing noted.
    asked = len(fake.sync_cursors["access-one"])
    outcome = await pull_transactions(db, plaid, login_row, now=LATER)
    assert outcome == result(connection_id)
    assert len(fake.sync_cursors["access-one"]) == asked
    assert (await feed_of(db, connection_id)).attempt_at == NOW

    # Re-armed (a reconnect), it is asked again.
    await rearm_feed(db, connection_id)
    await db.commit()
    fake.transaction_pages["access-one"] = [plaid_sync_page(added=[txn("t-1")])]
    outcome = await pull_transactions(db, plaid, login_row, now=LATER)
    assert outcome == result(connection_id, added=1)
    stream = await feed_of(db, connection_id)
    assert (stream.status, stream.detail, stream.read_at) == ("complete", None, LATER)


async def test_a_token_that_does_not_decrypt_is_noted_and_nothing_is_asked(db, fake, plaid):
    connection, _ = await bank(db)
    connection.secret = "not-a-fernet-token"
    await db.commit()
    connection_id = connection.id
    outcome = await pull_transactions(db, plaid, connection, now=NOW)
    sentence = str(SecretUnreadable())
    assert outcome == result(connection_id, error=sentence)
    stream = await feed_of(db, connection_id)
    assert (stream.status, stream.detail, stream.attempt_at) == ("waiting", sentence, NOW)
    assert fake.requests == []


async def test_a_login_without_a_stored_credential_is_noted(db, fake, plaid):
    connection, _ = await bank(db)
    connection.secret = None
    await db.commit()
    outcome = await pull_transactions(db, plaid, connection, now=NOW)
    assert outcome["ok"] is False and outcome["error"] == transactions.NO_CREDENTIAL
    assert fake.requests == []


async def test_an_unexpected_failure_is_noted_by_class_name_and_never_raised(
    db, fake, plaid, caplog
):
    connection, _ = await bank(db)
    secret_text = "access-production-FAKE-TOKEN-0000"

    def explode():
        raise RuntimeError(f"request failed with access_token={secret_text}")

    fake.transaction_pages["access-one"] = [explode]
    caplog.set_level(logging.DEBUG)
    connection_id = connection.id
    outcome = await pull_transactions(db, plaid, connection, now=NOW)
    assert outcome == result(connection_id, error=transactions.UNEXPECTED)
    assert (await feed_of(db, connection_id)).detail == transactions.UNEXPECTED
    assert any("RuntimeError" in log.getMessage() for log in caplog.records)
    for log in caplog.records:
        assert secret_text not in log.getMessage()
        assert log.exc_info is None


async def test_a_failure_after_rows_were_added_keeps_none_of_them_and_the_old_cursor(
    db, fake, plaid, monkeypatch
):
    connection, _ = await bank(db)
    await pulled_once(db, fake, plaid, connection)
    connection_id = connection.id

    def broken(*args, **kwargs):
        raise RuntimeError("the category list failed")

    # The list rows are written after the transactions: a failure there must undo them.
    monkeypatch.setattr(transactions.suggest, "suggest", broken)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(
            added=[txn("t-2"), txn("t-3", detailed="FOOD_AND_DRINK_COFFEE")],
            removed=["t-1"],
            next_cursor="cursor-2",
        )
    ]
    outcome = await pull_transactions(db, plaid, connection, now=LATER)

    assert outcome == result(connection_id, error=transactions.UNEXPECTED)
    assert set(await stored(db)) == {"t-1"}
    stream = await feed_of(db, connection_id)
    assert (stream.cursor, stream.read_at, stream.attempt_at) == ("cursor-1", NOW, LATER)
    assert await db.get(SpendingCategoryMap, "FOOD_AND_DRINK_COFFEE") is None


async def test_the_first_failure_creates_the_feed_row_waiting(db, fake, plaid):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [httpx.Response(503)]
    connection_id = connection.id
    await pull_transactions(db, plaid, connection, now=NOW)
    stream = await feed_of(db, connection_id)
    assert (stream.status, stream.cursor, stream.read_at, stream.attempt_at) == (
        "waiting",
        None,
        None,
        NOW,
    )
    assert stream.detail


async def test_noting_a_failure_that_itself_fails_is_still_not_raised(db, fake, plaid, monkeypatch):
    connection, _ = await bank(db)
    fake.transaction_pages["access-one"] = [httpx.Response(503)]

    async def broken_commit():
        raise RuntimeError("the database went away")

    monkeypatch.setattr(db, "commit", broken_commit)
    outcome = await pull_transactions(db, plaid, connection, now=NOW)
    assert outcome["ok"] is False and outcome["error"]


# --- re-arming -----------------------------------------------------------------------------


async def test_rearm_puts_a_none_feed_back_to_waiting_without_its_sentence(db):
    connection = await login(db, "item-1")
    await feed(db, connection, status="none", detail="This login does not share transactions.")
    await rearm_feed(db, connection.id)
    stream = await feed_of(db, connection.id)
    assert (stream.status, stream.detail, stream.cursor) == ("waiting", None, "cursor-1")


async def test_rearm_leaves_a_feed_in_any_other_status_as_it_is(db):
    connection = await login(db, "item-1")
    await feed(db, connection, status="recent", detail="Plaid could not be reached.")
    await rearm_feed(db, connection.id)
    stream = await feed_of(db, connection.id)
    assert (stream.status, stream.detail) == ("recent", "Plaid could not be reached.")


async def test_rearm_without_a_feed_row_is_harmless(db):
    connection = await login(db, "item-1")
    await rearm_feed(db, connection.id)
    assert await feed_of(db, connection.id) is None


async def test_rearm_does_not_commit(db):
    connection = await login(db, "item-1")
    await feed(db, connection, status="none", detail="This login does not share transactions.")
    await db.commit()
    connection_id = connection.id
    await rearm_feed(db, connection_id)
    await db.rollback()
    assert (await feed_of(db, connection_id)).status == "none"


# --- apply_update on its own ---------------------------------------------------------------


def provided(external_id: str, account: str = "a-1", amount: str = "10.00", **values):
    fields = {
        "external_id": external_id,
        "account_external_id": account,
        "posted_on": date(2026, 11, 12),
        "authorized_on": None,
        "amount": Decimal(amount),
        "currency": "USD",
        "description": "EXAMPLE MARKET 0042",
        "merchant": "Example Market",
        "pending": False,
        "pfc_primary": "FOOD_AND_DRINK",
        "pfc_detailed": "FOOD_AND_DRINK_GROCERIES",
    }
    fields.update(values)
    return ProviderTransaction(**fields)


def update_of(added=(), modified=(), removed=(), cursor="cursor-9", status="recent"):
    return TransactionsUpdate(
        added=list(added),
        modified=list(modified),
        removed=list(removed),
        cursor=cursor,
        status=status,
        skipped=0,
    )


async def test_apply_update_answers_its_counts_and_does_not_commit(db):
    connection, _ = await bank(db)
    connection_id = connection.id
    counts = await apply_update(
        db, connection, update_of(added=[provided("t-1"), provided("t-2")]), now=NOW
    )
    assert counts == (2, 0, 0)
    await db.rollback()
    assert await stored(db) == {}
    assert await feed_of(db, connection_id) is None


async def test_an_update_of_thousands_is_stored_in_a_handful_of_statements(db):
    """The first update can hold years of history: no statement per transaction."""
    connection, _ = await bank(db, accounts=("a-1", "a-2"))
    first = [provided(f"t-{n}", "a-1" if n % 2 else "a-2") for n in range(3000)]
    await apply_update(db, connection, update_of(added=first), now=NOW)
    await db.commit()

    statements: list[str] = []

    def count(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    second = [provided(f"t-{n}", "a-1" if n % 2 else "a-2", amount="11.00") for n in range(2500)]
    second += [provided(f"n-{n}", "a-1") for n in range(500)]
    bind = db.sync_session.get_bind()
    event.listen(bind, "before_cursor_execute", count)
    try:
        counts = await apply_update(
            db,
            connection,
            update_of(modified=second, removed=[f"t-{n}" for n in range(2500, 3000)]),
            now=LATER,
        )
    finally:
        event.remove(bind, "before_cursor_execute", count)
    await db.commit()
    assert counts == (500, 2500, 500)
    assert len(statements) <= 20, statements
    assert await db.scalar(select(func.count()).select_from(BankTransaction)) == 3000


# --- privacy -------------------------------------------------------------------------------


async def test_nothing_about_a_transaction_reaches_a_log_line(db, fake, plaid, caplog):
    connection, _ = await bank(db)
    caplog.set_level(logging.DEBUG)
    entry = txn("t-1", amount=AMOUNT, name=DESCRIPTION, merchant_name=MERCHANT)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[entry, txn("t-2", "a-unknown", amount=AMOUNT, name=DESCRIPTION)])
    ]
    assert (await pull_transactions(db, plaid, connection, now=NOW))["added"] == 1

    def explode():
        raise RuntimeError(f"{DESCRIPTION} {MERCHANT} {AMOUNT}")

    fake.transaction_pages["access-one"] = [explode]
    assert (await pull_transactions(db, plaid, connection, now=LATER))["ok"] is False
    assert caplog.records, "the pull logs what it did"
    for log in caplog.records:
        text = log.getMessage() + repr(log.args)
        for private in (DESCRIPTION, MERCHANT, AMOUNT, "EXAMPLE MARKET"):
            assert private not in text
        assert log.exc_info is None


# --- an entry that cannot be stored --------------------------------------------------------


async def test_a_page_with_a_nul_and_an_overlong_id_stores_the_rest_and_moves_on(
    db, fake, plaid, caplog
):
    connection, _ = await bank(db)
    caplog.set_level(logging.INFO, logger=transactions.__name__)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(
            added=[
                txn("t-1", name="EXAMPLE\x00 MARKET", merchant_name="Example\x00 Market"),
                txn("t-" + "9" * 130),
                txn("t-2"),
            ],
            next_cursor="cursor-3",
        )
    ]
    answer = await pull_transactions(db, plaid, connection, now=NOW)
    assert answer == result(connection.id, added=2)
    rows = await stored(db)
    assert set(rows) == {"t-1", "t-2"}
    assert (rows["t-1"].description, rows["t-1"].merchant) == ("EXAMPLE MARKET", "Example Market")
    assert (await feed_of(db, connection.id)).cursor == "cursor-3"
    assert any("1 skipped" in log.getMessage() for log in caplog.records)


# --- a login object the session has expired ------------------------------------------------


async def test_a_login_expired_by_an_earlier_rollback_is_read_not_raised(db, fake, plaid):
    connection, _ = await bank(db)
    connection_id = connection.id
    db.expire_all()  # as a failed login's read leaves every object the session holds
    fake.transaction_pages["access-one"] = [plaid_sync_page(added=[txn("t-1")])]
    answer = await pull_transactions(db, plaid, connection, now=NOW)
    assert answer == result(connection_id, added=1)


async def test_an_expired_login_that_then_fails_is_reported(db, fake, plaid):
    connection, _ = await bank(db)
    connection_id = connection.id
    db.expire_all()
    fake.transaction_pages["access-one"] = [httpx.Response(503)]
    answer = await pull_transactions(db, plaid, connection, now=NOW)
    assert answer == result(connection_id, error="Plaid answered with an error (HTTP 503).")


# --- a login that stops sharing after it shared ---------------------------------------------


NO_FEED_CODES_SORTED = sorted(
    (
        "PRODUCTS_NOT_SUPPORTED",
        "PRODUCT_NOT_ENABLED",
        "NO_ACCOUNTS",
        "ADDITIONAL_CONSENT_REQUIRED",
        "INVALID_PRODUCT",
    )
)


@pytest.mark.parametrize("code", NO_FEED_CODES_SORTED)
async def test_a_feed_that_was_read_keeps_its_status_and_gains_the_sentence(db, fake, plaid, code):
    connection, _ = await bank(db)
    connection_id = connection.id
    await pulled_once(db, fake, plaid, connection)
    fake.transaction_pages["access-one"] = [plaid_error(code)]

    outcome = await pull_transactions(db, plaid, connection, now=LATER)

    assert outcome == result(connection_id, error=transactions.STOPPED_SHARING)
    stream = await feed_of(db, connection_id)
    assert (stream.status, stream.cursor, stream.read_at) == ("complete", "cursor-1", NOW)
    assert (stream.attempt_at, stream.detail) == (LATER, transactions.STOPPED_SHARING)
    assert code not in stream.detail  # a sentence for the reader, not Plaid's payload

    # Still asked the next morning, and a good read clears the sentence.
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-2")], next_cursor="cursor-2")
    ]
    later = LATER + timedelta(days=1)
    outcome = await pull_transactions(db, plaid, connection, now=later)
    assert outcome == result(connection_id, added=1)
    stream = await feed_of(db, connection_id)
    assert (stream.status, stream.cursor, stream.read_at, stream.detail) == (
        "complete",
        "cursor-2",
        later,
        None,
    )


@pytest.mark.parametrize("code", NO_FEED_CODES_SORTED)
async def test_a_feed_never_stored_still_goes_none(db, fake, plaid, code):
    connection, _ = await bank(db)
    connection_id = connection.id
    # History was not ready once: a feed row, but no cursor and nothing stored.
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(next_cursor="", status="NOT_READY"),
        plaid_error(code),
    ]
    await pull_transactions(db, plaid, connection, now=NOW)
    outcome = await pull_transactions(db, plaid, connection, now=LATER)
    assert outcome == result(connection_id, error="This login does not share transactions.")
    stream = await feed_of(db, connection_id)
    assert (stream.status, stream.detail) == ("none", "This login does not share transactions.")


async def test_rearm_leaves_a_feed_that_stopped_sharing_as_it_is(db, fake, plaid):
    connection, _ = await bank(db)
    connection_id = connection.id
    await pulled_once(db, fake, plaid, connection)
    fake.transaction_pages["access-one"] = [plaid_error("ADDITIONAL_CONSENT_REQUIRED")]
    await pull_transactions(db, plaid, connection, now=LATER)
    await rearm_feed(db, connection_id)
    stream = await feed_of(db, connection_id)
    assert (stream.status, stream.detail) == ("complete", transactions.STOPPED_SHARING)


async def test_a_feed_that_stopped_sharing_is_named_by_the_month_and_by_attention(
    db, fake, plaid, monkeypatch
):
    """End to end: the card read in November, stopped sharing on Nov 20, and on Dec 5 the
    month says it is behind instead of being recorded short, and attention names it."""
    from app.config import settings
    from app.services.connections.attention import attention_sentences
    from app.services.connections.spending_store import feed_facts, load_spending_proposal

    monkeypatch.setattr(settings, "plaid_env", "production")
    connection = await login(db, "item-1", token="access-one")
    await external(db, connection, "a-1", kind="credit")  # a card counts by default
    await db.commit()
    connection_id = connection.id
    read_on = datetime(2026, 11, 19, 14, 0, tzinfo=UTC)
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[txn("t-1", date="2026-11-12")], next_cursor="cursor-1")
    ]
    await pull_transactions(db, plaid, connection, now=read_on)
    fake.transaction_pages["access-one"] = [plaid_error("ADDITIONAL_CONSENT_REQUIRED")]
    stopped = datetime(2026, 11, 20, 14, 0, tzinfo=UTC)
    await pull_transactions(db, plaid, connection, now=stopped)

    (fact,) = await feed_facts(db)
    assert (fact.connection_id, fact.feed_status, fact.read_at) == (
        connection_id,
        "complete",
        read_on,
    )
    dec_5 = datetime(2026, 12, 5, 14, 0, tzinfo=UTC)
    month = await load_spending_proposal(db, date(2026, 11, 1), today=date(2026, 12, 5), now=dec_5)
    assert month.proposal.active is True
    assert month.proposal.waiting == ["Example Bank's transactions were last read 16 days ago."]
    assert await attention_sentences(db, now=dec_5) == [
        "Example Bank's transactions were last read 16 days ago"
    ]
