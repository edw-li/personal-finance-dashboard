"""The daily balance read (2026-12-17 account connections spec §6 factory, §7, §14 "sync").

Providers answer through httpx.MockTransport on factory.TRANSPORT_OVERRIDE only. Every login is
its own problem: one failing never stops the others, and nothing secret reaches a log, a status
sentence or a run record. Invented names, ids and figures only."""

import asyncio
import logging
from datetime import UTC, date, timedelta

import httpx
import pytest
from sqlalchemy import func, select, text

from app.config import settings
from app.database import Base
from app.models import (
    AccountRule,
    AppSetting,
    BalanceReading,
    BankTransaction,
    BankTransactionFeed,
    Connection,
    ConnectionAccount,
    PortfolioAccount,
    PortfolioLink,
    PortfolioLinkChange,
    PortfolioLinkPosition,
    PositionTransaction,
    Security,
)
from app.services import clock
from app.services.connections import factory, position_store, sync
from app.services.connections.keys import LAST_SYNC_KEY, READING_RETENTION_DAYS
from app.services.connections.providers.plaid import PlaidClient
from app.services.connections.providers.snaptrade import SnapTradeClient
from app.services.connections.runs import read_last_run, read_runs, write_auto_record
from app.services.connections.store import load_month_proposal
from app.services.connections.sync import SyncBusy, apply_login, run_sync, sync_one
from tests.connections_factories import (
    D,
    FakeProviders,
    account,
    configure_plaid,
    configure_snaptrade,
    external,
    login,
    plaid_account,
    plaid_answer,
    plaid_error,
    plaid_sync_page,
    plaid_transaction,
    reading,
    snaptrade_account,
    snaptrade_activities,
    snaptrade_balances,
    snaptrade_deposit,
    snaptrade_holding,
    snaptrade_login,
    snaptrade_positions,
)

TODAY = date(2027, 1, 14)  # past the window: these tests are about reading, not recording
RUN_KEYS = {"at", "trigger", "ok", "duration_ms", "connections", "month", "spending", "error"}
ENTRY_KEYS = {
    "connection_id",
    "provider",
    "institution_name",
    "ok",
    "accounts",
    "error",
    "transactions",
}
# A login whose transactions were read and had nothing new (FakeProviders' default answer).
NOTHING_NEW = {"added": 0, "changed": 0, "removed": 0, "error": None}


@pytest.fixture
def fake(monkeypatch) -> FakeProviders:
    monkeypatch.setattr(clock, "product_today", lambda: TODAY)
    providers = FakeProviders()
    providers.install(monkeypatch)
    return providers


async def accounts_of(db, connection_id: int) -> dict[str, ConnectionAccount]:
    rows = (
        await db.execute(
            select(ConnectionAccount)
            .where(ConnectionAccount.connection_id == connection_id)
            .execution_options(populate_existing=True)
        )
    ).scalars()
    return {row.external_id: row for row in rows}


async def readings_of(db, row_id: int) -> list[tuple[date, object]]:
    rows = await db.execute(
        select(BalanceReading.reading_date, BalanceReading.balance)
        .where(BalanceReading.connection_account_id == row_id)
        .order_by(BalanceReading.reading_date)
    )
    return list(rows.tuples().all())


async def fresh(db, model, key):
    return await db.get(model, key, populate_existing=True)


# --- factory -------------------------------------------------------------------------------


def test_no_client_for_a_provider_that_is_not_set_up():
    assert factory.plaid_client() is None
    assert factory.snaptrade_client() is None


def test_the_clients_follow_the_settings(monkeypatch):
    configure_plaid(monkeypatch, "sandbox")
    configure_snaptrade(monkeypatch)
    monkeypatch.setattr(settings, "connections_ca_bundle", "/certs/proxy.pem")
    transport = httpx.MockTransport(lambda request: httpx.Response(500))
    monkeypatch.setattr(factory, "TRANSPORT_OVERRIDE", transport)
    plaid = factory.plaid_client()
    assert isinstance(plaid, PlaidClient)
    assert plaid.environment == "sandbox"
    assert plaid._secret == "test-sandbox-secret"
    assert (plaid._transport, plaid._verify) == (transport, "/certs/proxy.pem")
    snap = factory.snaptrade_client()
    assert isinstance(snap, SnapTradeClient)
    assert (snap._transport, snap._verify) == (transport, "/certs/proxy.pem")


def test_without_a_ca_bundle_the_clients_verify_normally(monkeypatch):
    configure_plaid(monkeypatch)
    assert factory.plaid_client()._verify is True


# --- the whole run -------------------------------------------------------------------------


async def test_a_run_with_nothing_set_up_and_no_logins_writes_nothing_at_all(db):
    checking = await account(db, "Everyday Checking")
    db.add(AccountRule(account_id=checking.id + 100, kind="carry_forward"))  # dangling
    await db.commit()

    async def dump() -> dict[str, list]:
        out = {}
        for table in Base.metadata.sorted_tables:
            rows = await db.execute(text(f'SELECT * FROM "{table.name}"'))
            out[table.name] = sorted(map(repr, rows.all()))
        return out

    before = await dump()
    record = await run_sync(db, trigger="scheduled")
    assert set(record) == RUN_KEYS
    assert (record["ok"], record["connections"], record["month"]) == (True, [], None)
    assert await dump() == before  # not even the dangling rule was pruned
    assert await db.get(AppSetting, LAST_SYNC_KEY) is None


async def test_every_login_read_is_recorded_with_its_accounts(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    card = await login(db, "item-2", institution="Sample Bank", token="access-two")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer(
        "item-1", [plaid_account("a-1", 1500.25), plaid_account("a-2", "300.10")]
    )
    fake.plaid["access-two"] = plaid_answer(
        "item-2",
        [plaid_account("c-1", 0.1 + 0.2, kind="credit", name="Rewards Card")],
        institution="Sample Bank",
    )

    record = await run_sync(db, trigger="manual")

    assert set(record) == RUN_KEYS
    assert record["trigger"] == "manual"
    assert record["ok"] is True and record["error"] is None
    assert isinstance(record["duration_ms"], int)
    assert record["connections"] == [
        {
            "connection_id": bank.id,
            "provider": "plaid",
            "institution_name": "Example Bank",
            "ok": True,
            "accounts": 2,
            "error": None,
            "transactions": NOTHING_NEW,
        },
        {
            "connection_id": card.id,
            "provider": "plaid",
            "institution_name": "Sample Bank",
            "ok": True,
            "accounts": 1,
            "error": None,
            "transactions": NOTHING_NEW,
        },
    ]
    assert await read_last_run(db) == record
    assert await read_runs(db) == [record]

    rows = await accounts_of(db, bank.id)
    assert set(rows) == {"a-1", "a-2"}
    assert rows["a-1"].mapping_mode == "unmapped" and rows["a-1"].invert_sign is False
    assert rows["a-1"].last_balance == D("1500.25")
    assert rows["a-1"].last_balance_at is not None
    assert await readings_of(db, rows["a-1"].id) == [(TODAY, D("1500.25"))]
    owed = (await accounts_of(db, card.id))["c-1"]
    assert (owed.kind, owed.invert_sign, owed.last_balance) == ("credit", True, D("0.30"))

    connection = await fresh(db, Connection, bank.id)
    assert connection.status == "active" and connection.status_detail is None
    assert connection.institution_id == "ins_1"
    assert connection.last_synced_at is not None
    assert connection.last_attempt_at == connection.last_synced_at


async def test_the_run_history_grows_with_each_run(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    await run_sync(db, trigger="scheduled")
    await run_sync(db, trigger="manual")
    assert [run["trigger"] for run in await read_runs(db)] == ["manual", "scheduled"]


async def test_a_dangling_mapping_is_pruned_before_anything_is_read(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    checking = await account(db, "Everyday Checking")
    bank = await login(db, "item-1", token="access-one")
    row = await external(db, bank, "a-1", mode="direct", target=checking)
    await db.commit()
    await db.delete(checking)
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    await run_sync(db, trigger="scheduled")
    pruned = await fresh(db, ConnectionAccount, row.id)
    assert (pruned.mapping_mode, pruned.account_id) == ("unmapped", None)


async def test_readings_are_dated_by_the_product_day(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 3, 2))
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    await run_sync(db, trigger="scheduled")
    row = (await accounts_of(db, bank.id))["a-1"]
    assert await readings_of(db, row.id) == [(date(2027, 3, 2), D("10.00"))]


async def test_a_second_read_the_same_day_replaces_that_days_reading(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    await run_sync(db, trigger="scheduled")
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 12.5)])
    await run_sync(db, trigger="manual")
    row = (await accounts_of(db, bank.id))["a-1"]
    assert await readings_of(db, row.id) == [(TODAY, D("12.50"))]
    assert row.last_balance == D("12.50")


async def test_accounts_arrive_go_and_return(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer(
        "item-1", [plaid_account("a-1", 10), plaid_account("a-2", 20)]
    )
    await run_sync(db, trigger="scheduled")

    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 11)])
    await run_sync(db, trigger="scheduled")
    rows = await accounts_of(db, bank.id)
    assert (rows["a-1"].is_gone, rows["a-2"].is_gone) == (False, True)
    assert rows["a-2"].last_balance == D("20.00")  # what it last said, kept

    fake.plaid["access-one"] = plaid_answer(
        "item-1", [plaid_account("a-1", 11), plaid_account("a-2", 21)]
    )
    await run_sync(db, trigger="scheduled")
    rows = await accounts_of(db, bank.id)
    assert rows["a-2"].is_gone is False and rows["a-2"].last_balance == D("21.00")


async def test_an_account_without_a_balance_gets_no_reading_and_keeps_its_last(
    db, fake, monkeypatch
):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    both = [plaid_account("a-1", 10), plaid_account("a-2", 20)]
    fake.plaid["access-one"] = plaid_answer("item-1", both)
    monkeypatch.setattr(clock, "product_today", lambda: TODAY - timedelta(days=1))
    await run_sync(db, trigger="scheduled")
    monkeypatch.setattr(clock, "product_today", lambda: TODAY)
    fake.plaid["access-one"] = plaid_answer(
        "item-1", [plaid_account("a-1", None), plaid_account("a-2", 21)]
    )
    record = await run_sync(db, trigger="scheduled")
    assert (record["connections"][0]["accounts"], record["connections"][0]["ok"]) == (1, True)
    row = (await accounts_of(db, bank.id))["a-1"]
    assert row.last_balance == D("10.00")
    assert await readings_of(db, row.id) == [(TODAY - timedelta(days=1), D("10.00"))]
    assert (await fresh(db, Connection, bank.id)).status == "active"


async def test_a_login_that_lists_accounts_but_gives_no_balance_is_an_error(db, fake, monkeypatch):
    """It would otherwise look healthy for ever while filling nothing (a provider that renamed
    its balance field, say)."""
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer(
        "item-1", [plaid_account("a-1", None), plaid_account("a-2", None)]
    )
    record = await run_sync(db, trigger="scheduled")
    entry = record["connections"][0]
    sentence = "Example Bank listed 2 accounts but gave no balance; nothing was read."
    assert (entry["ok"], entry["accounts"], entry["error"]) == (False, 0, sentence)
    assert record["ok"] is False
    connection = await fresh(db, Connection, bank.id)
    assert (connection.status, connection.status_detail) == ("error", sentence)
    assert connection.last_attempt_at is not None and connection.last_synced_at is None
    assert set(await accounts_of(db, bank.id)) == {"a-1", "a-2"}  # still listed, to be mapped

    # One account, and the sentence counts it in the singular; a balance mends the login.
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", None)])
    record = await run_sync(db, trigger="scheduled")
    assert record["connections"][0]["error"] == (
        "Example Bank listed 1 account but gave no balance; nothing was read."
    )
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 12)])
    record = await run_sync(db, trigger="scheduled")
    assert record["connections"][0]["ok"] is True
    connection = await fresh(db, Connection, bank.id)
    assert (connection.status, connection.status_detail) == ("active", None)
    assert connection.last_synced_at is not None


async def test_a_login_with_no_accounts_at_all_is_not_an_error(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [])
    record = await run_sync(db, trigger="scheduled")
    assert (record["connections"][0]["ok"], record["connections"][0]["accounts"]) == (True, 0)
    connection = await fresh(db, Connection, bank.id)
    assert connection.status == "active" and connection.last_synced_at is not None


async def test_a_login_plaid_reports_broken_is_listed_but_not_read(db, fake, monkeypatch):
    """Plaid still answers 200 with what it held before the Item went wrong."""
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    known = await external(db, bank, "a-1")
    await reading(db, known, TODAY - timedelta(days=1), "9.00")
    known.last_balance = D("9.00")
    await db.commit()
    answer = plaid_answer("item-1", [plaid_account("a-1", 10), plaid_account("a-2", 20)])
    answer["item"]["error"] = {
        "error_code": "INSTITUTION_NO_LONGER_SUPPORTED",
        "display_message": "This institution is no longer supported.",
    }
    fake.plaid["access-one"] = answer
    record = await run_sync(db, trigger="scheduled")
    entry = record["connections"][0]
    assert (entry["ok"], entry["accounts"]) == (False, 0)
    assert entry["error"] == "This institution is no longer supported."
    connection = await fresh(db, Connection, bank.id)
    assert (connection.status, connection.status_detail) == (
        "error",
        "This institution is no longer supported.",
    )
    assert connection.last_attempt_at is not None and connection.last_synced_at is None
    rows = await accounts_of(db, bank.id)
    assert set(rows) == {"a-1", "a-2"}
    assert await readings_of(db, rows["a-1"].id) == [(TODAY - timedelta(days=1), D("9.00"))]
    assert await readings_of(db, rows["a-2"].id) == []
    assert rows["a-1"].last_balance == D("9.00") and rows["a-2"].last_balance is None


async def test_balances_plaid_last_refreshed_days_ago_are_not_read_as_todays(db, fake, monkeypatch):
    """A login whose refreshes quietly stopped still answers 200 with the old figures: dated
    today they would be recorded on the 1st as read that day."""
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    old = clock.product_now() - sync.STALE_AFTER - timedelta(hours=1)
    fake.plaid_refreshed["access-one"] = old.isoformat()
    record = await run_sync(db, trigger="scheduled")
    entry = record["connections"][0]
    sentence = (
        "Example Bank has not refreshed its balances since "
        f"{old.astimezone(UTC):%b} {old.astimezone(UTC).day}, {old.astimezone(UTC).year}; "
        "nothing was read."
    )
    assert (entry["ok"], entry["accounts"], entry["error"]) == (False, 0, sentence)
    connection = await fresh(db, Connection, bank.id)
    assert (connection.status, connection.status_detail) == ("error", sentence)
    assert connection.last_synced_at is None
    row = (await accounts_of(db, bank.id))["a-1"]
    assert await readings_of(db, row.id) == [] and row.last_balance is None

    # Refreshed within the allowance: read as before.
    recent = clock.product_now() - sync.STALE_AFTER + timedelta(hours=1)
    fake.plaid_refreshed["access-one"] = recent.isoformat()
    record = await run_sync(db, trigger="scheduled")
    assert record["connections"][0] == {
        **entry,
        "ok": True,
        "accounts": 1,
        "error": None,
        "transactions": NOTHING_NEW,
    }
    assert await readings_of(db, row.id) == [(TODAY, D("10.00"))]
    assert (await fresh(db, Connection, bank.id)).status == "active"


async def test_an_accounts_own_date_decides_before_the_logins(db, monkeypatch):
    """SnapTrade dates each account's refresh: a stale one is skipped beside a fresh one, and
    the login stays readable for the rest."""
    from app.services.connections.providers.base import ProviderAccount, ProviderLogin

    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    await db.commit()
    now = clock.product_now()
    stale, recent = now - timedelta(days=20), now - timedelta(hours=5)

    def held(external_id: str, amount: str, as_of) -> ProviderAccount:
        return ProviderAccount(
            external_id, "Individual", None, None, "investment", None, "USD", D(amount), as_of
        )

    provided = ProviderLogin(
        external_id="auth-1",
        institution_id="EXAMPLE",
        institution_name="Example Brokerage",
        needs_reconnect=False,
        detail=None,
        consent_expires_at=None,
        accounts=(
            held("st-old", "100.00", stale),
            held("st-new", "200.00", recent),
            # No date of its own: the login's decides, and the login is stale.
            held("st-undated", "300.00", None),
        ),
        refreshed_at=stale,
    )
    count = await apply_login(db, brokerage, provided, today=TODAY, now=now)
    await db.commit()
    assert count == 1
    rows = await accounts_of(db, brokerage.id)
    assert await readings_of(db, rows["st-new"].id) == [(TODAY, D("200.00"))]
    assert await readings_of(db, rows["st-old"].id) == []
    assert await readings_of(db, rows["st-undated"].id) == []
    assert (brokerage.status, brokerage.status_detail) == ("active", None)


async def test_readings_older_than_the_retention_are_deleted(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    row = await external(db, bank, "a-1")
    oldest_kept = TODAY - timedelta(days=READING_RETENTION_DAYS)
    await reading(db, row, oldest_kept - timedelta(days=1), "1.00")
    await reading(db, row, oldest_kept, "2.00")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 3)])
    await run_sync(db, trigger="scheduled")
    assert await readings_of(db, row.id) == [(oldest_kept, D("2.00")), (TODAY, D("3.00"))]


# --- one login's problems ------------------------------------------------------------------


async def test_a_login_needing_a_sign_in_says_so_in_the_providers_words(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_error("ITEM_LOGIN_REQUIRED", display="Sign in again, please.")
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is False
    assert record["connections"][0]["error"] == "Sign in again, please."
    connection = await fresh(db, Connection, bank.id)
    assert (connection.status, connection.status_detail) == (
        "needs_reconnect",
        "Sign in again, please.",
    )
    assert connection.last_attempt_at is not None and connection.last_synced_at is None


async def test_a_login_flagged_in_a_successful_answer_is_listed_but_not_read(db, fake, monkeypatch):
    """What a provider still holds for a login it can no longer sign in to is from before it
    lost access: dated today it would pass for a fresh reading of the 1st."""
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    known = await external(db, bank, "a-1")
    await reading(db, known, TODAY - timedelta(days=1), "9.00")
    known.last_balance = D("9.00")
    await db.commit()
    answer = plaid_answer("item-1", [plaid_account("a-1", 10), plaid_account("a-2", 20)])
    answer["item"]["error"] = {"error_code": "ITEM_LOGIN_REQUIRED", "display_message": None}
    fake.plaid["access-one"] = answer
    record = await run_sync(db, trigger="scheduled")
    entry = record["connections"][0]
    assert (entry["ok"], entry["accounts"]) == (False, 0)
    assert entry["error"] == "The institution needs you to sign in again."
    assert record["ok"] is False
    connection = await fresh(db, Connection, bank.id)
    assert connection.status == "needs_reconnect"
    assert connection.status_detail == "The institution needs you to sign in again."
    # The attempt is recorded; the last successful read is not moved.
    assert connection.last_attempt_at is not None and connection.last_synced_at is None
    # Its accounts are still listed (a new one can be mapped before the sign-in), but nothing
    # is read: yesterday's reading and the last value stand, and today has none.
    rows = await accounts_of(db, bank.id)
    assert set(rows) == {"a-1", "a-2"}
    assert await readings_of(db, rows["a-1"].id) == [(TODAY - timedelta(days=1), D("9.00"))]
    assert await readings_of(db, rows["a-2"].id) == []
    assert rows["a-1"].last_balance == D("9.00") and rows["a-2"].last_balance is None


async def test_an_unavailable_provider_leaves_the_status_alone(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one", status="needs_reconnect")
    bank.status_detail = "Sign in again, please."
    other = await login(db, "item-2", token="access-two")
    await db.commit()
    fake.plaid["access-one"] = httpx.Response(503)
    fake.plaid["access-two"] = plaid_error("INSTITUTION_DOWN", status=400)
    # A failing login's rollback expires every object the session holds: keep the ids.
    bank_id, other_id = bank.id, other.id
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is False
    assert [entry["ok"] for entry in record["connections"]] == [False, False]
    assert record["connections"][1]["error"] == (
        "The institution is down at the moment; the next read will try again."
    )
    first = await fresh(db, Connection, bank_id)
    assert (first.status, first.status_detail) == ("needs_reconnect", "Sign in again, please.")
    assert first.last_attempt_at is not None
    assert (await fresh(db, Connection, other_id)).status == "active"


async def test_a_token_that_does_not_decrypt_is_that_logins_error(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1")
    bank.secret = "not-a-fernet-token"
    await db.commit()
    record = await run_sync(db, trigger="scheduled")
    sentence = "The stored credential cannot be read: the server's key changed"
    assert record["connections"][0]["error"] == sentence
    connection = await fresh(db, Connection, bank.id)
    assert (connection.status, connection.status_detail) == ("error", sentence)
    assert fake.requests == []


async def test_another_provider_refusal_is_an_error_with_its_sentence(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_error("PRODUCTS_NOT_SUPPORTED")
    await run_sync(db, trigger="scheduled")
    connection = await fresh(db, Connection, bank.id)
    assert (connection.status, connection.status_detail) == (
        "error",
        "Plaid refused the request (PRODUCTS_NOT_SUPPORTED).",
    )


async def test_an_unexpected_failure_leaks_nothing_and_loses_nothing_read_before_it(
    db, fake, monkeypatch, caplog
):
    configure_plaid(monkeypatch)
    secret_text = "access-production-FAKE-TOKEN-0000"
    first = await login(db, "item-1", token="access-one")
    second = await login(db, "item-2", token="access-two")
    third = await login(db, "item-3", token="access-three")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    fake.plaid["access-two"] = plaid_answer("item-2", [plaid_account("b-1", 20)])

    def explode():
        raise RuntimeError(f"request failed with access_token={secret_text}")

    fake.plaid["access-three"] = explode
    caplog.set_level(logging.DEBUG)
    ids = [first.id, second.id, third.id]

    record = await run_sync(db, trigger="scheduled")

    assert [entry["ok"] for entry in record["connections"]] == [True, True, False]
    generic = record["connections"][2]["error"]
    assert generic and secret_text not in generic
    broken = await fresh(db, Connection, ids[2])
    assert (broken.status, broken.status_detail) == ("error", generic)
    for done, ext in ((ids[0], "a-1"), (ids[1], "b-1")):
        row = (await accounts_of(db, done))[ext]
        assert len(await readings_of(db, row.id)) == 1
    stored = (await db.get(AppSetting, LAST_SYNC_KEY)).value
    assert secret_text not in repr(stored)
    for log in caplog.records:
        assert secret_text not in log.getMessage()
        assert secret_text not in repr(log.args)
        assert log.exc_info is None or secret_text not in repr(log.exc_info[1])
    assert any("RuntimeError" in log.getMessage() for log in caplog.records)


async def test_a_login_of_the_other_plaid_environment_is_skipped_and_reported(
    db, fake, monkeypatch
):
    configure_plaid(monkeypatch, "production")
    sandbox = await login(db, "item-s", environment="sandbox", token="access-sandbox")
    real = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    record = await run_sync(db, trigger="scheduled")
    skipped, read = record["connections"]
    assert skipped["connection_id"] == sandbox.id and skipped["ok"] is False
    assert skipped["error"] == (
        "This login was made in the Plaid sandbox; this server reads Plaid production."
    )
    assert read["connection_id"] == real.id and read["ok"] is True
    assert record["ok"] is True  # every ATTEMPTED login read
    # One login asked (its balances, then how fresh they are, then its transactions); the
    # other never.
    assert fake.paths() == ["/accounts/get", "/item/get", "/transactions/sync"]
    assert (await fresh(db, Connection, sandbox.id)).last_attempt_at is None


async def test_a_removed_login_is_never_read(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    await login(db, "item-1", token="access-one", status="removed")
    await db.commit()
    record = await run_sync(db, trigger="scheduled")
    assert record["connections"] == [] and fake.requests == []


# --- one at a time -------------------------------------------------------------------------


async def test_a_second_run_while_one_is_reading_is_refused(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    await login(db, "item-1", token="access-one")
    await db.commit()
    started = asyncio.Event()
    release = asyncio.Event()

    async def slow(request: httpx.Request) -> httpx.Response:
        started.set()
        await release.wait()
        return httpx.Response(200, json=plaid_answer("item-1", [plaid_account("a-1", 10)]))

    class SlowTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            return await slow(request)

    monkeypatch.setattr(factory, "TRANSPORT_OVERRIDE", SlowTransport())
    first = asyncio.create_task(run_sync(db, trigger="scheduled"))
    await started.wait()
    with pytest.raises(SyncBusy):
        await run_sync(db, trigger="manual")
    release.set()
    assert (await first)["ok"] is True


async def test_a_run_told_to_wait_takes_its_turn_after_the_one_reading(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    await login(db, "item-1", token="access-one")
    await db.commit()
    started = asyncio.Event()
    release = asyncio.Event()

    class SlowTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            started.set()
            await release.wait()
            if request.url.path == "/item/get":
                return httpx.Response(200, json={"item": {}, "status": None})
            return httpx.Response(200, json=plaid_answer("item-1", [plaid_account("a-1", 10)]))

    monkeypatch.setattr(factory, "TRANSPORT_OVERRIDE", SlowTransport())
    first = asyncio.create_task(run_sync(db, trigger="manual"))
    await started.wait()
    second = asyncio.create_task(run_sync(db, trigger="scheduled", wait=True))
    await asyncio.sleep(0.05)
    assert not second.done()  # waiting, not refused
    release.set()
    assert (await first)["ok"] is True
    assert (await second)["ok"] is True
    assert [run["trigger"] for run in await read_runs(db)] == ["scheduled", "manual"]


async def test_the_lock_is_released_when_a_run_raises(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])

    original = sync.record_run

    async def broken(db, run):
        raise RuntimeError("storage failed")

    monkeypatch.setattr(sync, "record_run", broken)
    with pytest.raises(RuntimeError):
        await run_sync(db, trigger="scheduled")
    await db.rollback()
    monkeypatch.setattr(sync, "record_run", original)
    assert (await run_sync(db, trigger="manual"))["ok"] is True


# --- SnapTrade -----------------------------------------------------------------------------


async def test_a_new_snaptrade_login_is_created_and_read(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 2500.5)]
    record = await run_sync(db, trigger="scheduled")
    created = (await db.execute(select(Connection))).scalar_one()
    assert (created.provider, created.environment, created.external_id) == (
        "snaptrade",
        "production",
        "auth-1",
    )
    assert created.person_id is None and created.secret is None
    assert (created.status, created.institution_name) == ("active", "Example Brokerage")
    row = (await accounts_of(db, created.id))["st-1"]
    assert await readings_of(db, row.id) == [(TODAY, D("2500.50"))]
    assert record["connections"] == [
        {
            "connection_id": created.id,
            "provider": "snaptrade",
            "institution_name": "Example Brokerage",
            "ok": True,
            "accounts": 1,
            "error": None,
            "transactions": None,
        }
    ]
    assert fake.paths().count("/authorizations") == 1


async def test_a_card_read_through_snaptrade_is_proposed_as_a_debt(db, fake, monkeypatch):
    # SnapTrade reports a card's net value, a negative figure. It is stored as the amount owed
    # with the sign flip set, the way a Plaid card is, so the month proposes it negative.
    configure_snaptrade(monkeypatch)
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 2))
    card = await account(db, "Example Card")
    await db.commit()
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [
        snaptrade_account(
            "st-card", "auth-1", -482.17, kind="line_of_credit", raw_type="CREDITCARD"
        )
    ]
    await run_sync(db, trigger="scheduled")
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-card"]
    assert (row.kind, row.invert_sign, row.last_balance) == ("line_of_credit", True, D("482.17"))
    assert await readings_of(db, row.id) == [(date(2027, 1, 2), D("482.17"))]

    row.mapping_mode, row.account_id = "direct", card.id
    await db.commit()
    proposal = await load_month_proposal(db, date(2027, 1, 1))
    (proposed,) = [line for line in proposal.rows if line.account_id == card.id]
    assert (proposed.source, proposed.value) == ("synced", D("-482.17"))


async def test_a_snaptrade_login_listed_twice_in_one_answer_is_created_once(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    fake.authorizations = [snaptrade_login("auth-1"), snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 2500.5)]
    record = await run_sync(db, trigger="scheduled")
    created = (await db.execute(select(Connection))).scalar_one()
    assert (record["ok"], record["error"]) == (True, None)
    assert [entry["connection_id"] for entry in record["connections"]] == [created.id]

    # And a login already known is read once, not twice.
    again = await run_sync(db, trigger="manual")
    assert [entry["connection_id"] for entry in again["connections"]] == [created.id]
    assert (await db.execute(select(func.count()).select_from(Connection))).scalar_one() == 1


async def test_a_snaptrade_login_no_longer_listed_needs_a_reconnect(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    known = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    await db.commit()
    record = await run_sync(db, trigger="scheduled")
    connection = await fresh(db, Connection, known.id)
    assert (connection.status, connection.status_detail) == (
        "needs_reconnect",
        "SnapTrade no longer lists this connection",
    )
    assert record["connections"][0]["ok"] is False
    assert record["connections"][0]["error"] == "SnapTrade no longer lists this connection"


async def test_a_disabled_snaptrade_login_needs_a_reconnect(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    fake.authorizations = [snaptrade_login("auth-1", disabled=True)]
    # SnapTrade keeps answering the balance it last saw, which can be weeks old.
    fake.snaptrade_accounts = [snaptrade_account("acct-1", "auth-1", 1234.56)]
    record = await run_sync(db, trigger="scheduled")
    created = (await db.execute(select(Connection))).scalar_one()
    assert created.status == "needs_reconnect" and created.status_detail
    assert created.last_synced_at is None
    entry = record["connections"][0]
    assert (entry["ok"], entry["accounts"], entry["error"]) == (False, 0, created.status_detail)
    rows = await accounts_of(db, created.id)
    assert set(rows) == {"acct-1"}
    assert await readings_of(db, rows["acct-1"].id) == []
    assert rows["acct-1"].last_balance is None


async def test_a_removed_snaptrade_login_still_listed_stays_removed(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    gone = await login(db, "auth-1", provider="snaptrade", status="removed")
    await db.commit()
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 10)]
    record = await run_sync(db, trigger="scheduled")
    assert (await fresh(db, Connection, gone.id)).status == "removed"
    assert await accounts_of(db, gone.id) == {}
    assert await db.scalar(select(func.count()).select_from(Connection)) == 1
    assert record["connections"] == []


async def test_a_snaptrade_listing_that_fails_misses_its_logins_without_touching_them(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    known = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    await db.commit()
    fake.authorizations = httpx.Response(503)
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is False
    entry = record["connections"][0]
    assert entry["connection_id"] == known.id and entry["ok"] is False
    assert entry["error"] == "SnapTrade could not be reached; the next read will try again."
    connection = await fresh(db, Connection, known.id)
    assert connection.status == "active" and connection.last_attempt_at is not None


# --- the pieces the API calls --------------------------------------------------------------


async def test_sync_one_reads_one_login_and_commits_it(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    other = await login(db, "item-2", token="access-two")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    now = clock.product_now()
    entry = await sync_one(db, bank, today=TODAY, now=now)
    assert set(entry) == ENTRY_KEYS
    assert (entry["ok"], entry["accounts"]) == (True, 1)
    await db.rollback()  # proves it was committed
    assert "a-1" in await accounts_of(db, bank.id)
    assert (await fresh(db, Connection, other.id)).last_attempt_at is None
    assert await read_last_run(db) is None  # one login's read is not a run


async def test_sync_one_reads_a_snaptrade_login_from_the_listing(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    known = await login(db, "auth-1", provider="snaptrade")
    await db.commit()
    fake.authorizations = [snaptrade_login("auth-1"), snaptrade_login("auth-2")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", 10),
        snaptrade_account("st-2", "auth-2", 20),
    ]
    entry = await sync_one(db, known, today=TODAY, now=clock.product_now())
    assert entry["ok"] is True and entry["accounts"] == 1
    assert await db.scalar(select(func.count()).select_from(Connection)) == 1


async def test_sync_one_without_the_provider_set_up_says_so(db, fake):
    bank = await login(db, "item-1")
    await db.commit()
    entry = await sync_one(db, bank, today=TODAY, now=clock.product_now())
    assert entry["ok"] is False and entry["error"] == "Plaid is not set up on this server."


async def test_apply_login_counts_the_accounts_given_a_reading(db, monkeypatch):
    from app.services.connections.providers.base import ProviderAccount, ProviderLogin

    bank = await login(db, "item-1")
    await db.commit()
    provided = ProviderLogin(
        external_id="item-1",
        institution_id="ins_9",
        institution_name="Example Bank",
        needs_reconnect=False,
        detail=None,
        consent_expires_at=None,
        accounts=(
            ProviderAccount(
                "a-1", "Checking", None, "1234", "depository", None, "USD", D("5.00"), None
            ),
            ProviderAccount("a-2", "Loan", None, None, "loan", None, "USD", None, None),
        ),
    )
    count = await apply_login(db, bank, provided, today=TODAY, now=clock.product_now())
    await db.commit()
    assert count == 1
    rows = await accounts_of(db, bank.id)
    assert rows["a-2"].invert_sign is True and rows["a-2"].last_balance is None


async def test_auto_record_off_runs_no_recorder(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    monkeypatch.setattr(clock, "product_today", lambda: date(2027, 1, 1))
    checking = await account(db, "Everyday Checking")
    bank = await login(db, "item-1", token="access-one")
    await external(db, bank, "a-1", mode="direct", target=checking)
    await write_auto_record(db, False)
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    record = await run_sync(db, trigger="scheduled")
    assert record["month"] is None


# --- transactions in the read (2026-12-17 spending-from-transactions spec §5.2, §5.3) -------


async def test_each_login_read_has_its_transactions_pulled_and_recorded(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    configure_snaptrade(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await login(db, "item-2", institution="Sample Bank", token="access-two")
    await db.commit()
    bank_id = bank.id  # a failing login's rollback expires every object the session holds
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    fake.plaid["access-two"] = plaid_error("ITEM_LOGIN_REQUIRED", display="Sign in again.")
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(
            added=[
                plaid_transaction("t-1", "a-1", "54.10"),
                plaid_transaction("t-2", "a-1", "12.00"),
            ],
            next_cursor="cursor-9",
        )
    ]
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 100)]

    record = await run_sync(db, trigger="scheduled")

    read, failed, brokerage = record["connections"]
    assert read["transactions"] == {"added": 2, "changed": 0, "removed": 0, "error": None}
    # A login whose balances read failed is not pulled, and neither is another provider's.
    assert failed["ok"] is False and failed["transactions"] is None
    assert "access-two" not in fake.sync_cursors
    assert brokerage["provider"] == "snaptrade" and brokerage["transactions"] is None
    assert record["spending"] is None  # the recorder had nothing to say
    assert await read_last_run(db) == record
    stored = (await db.execute(select(BankTransaction.external_id))).scalars().all()
    assert sorted(stored) == ["t-1", "t-2"]
    stream = await db.get(BankTransactionFeed, bank_id, populate_existing=True)
    assert (stream.cursor, stream.status, stream.detail) == ("cursor-9", "complete", None)


async def test_a_login_of_the_other_environment_is_never_pulled(db, fake, monkeypatch):
    configure_plaid(monkeypatch, "production")
    await login(db, "item-s", environment="sandbox", token="access-sandbox")
    await db.commit()
    record = await run_sync(db, trigger="scheduled")
    assert record["connections"][0]["transactions"] is None
    assert fake.requests == []


async def test_a_login_the_read_found_not_active_is_not_pulled(db, fake, monkeypatch):
    """Plaid answered, but the login is broken: its balances were not read, so neither are its
    transactions."""
    configure_plaid(monkeypatch)
    await login(db, "item-1", token="access-one")
    await db.commit()
    answer = plaid_answer("item-1", [plaid_account("a-1", 10)])
    answer["item"]["error"] = {"error_code": "ITEM_LOGIN_REQUIRED", "display_message": None}
    fake.plaid["access-one"] = answer
    record = await run_sync(db, trigger="scheduled")
    assert record["connections"][0]["transactions"] is None
    assert "/transactions/sync" not in fake.paths()


async def test_a_failed_pull_changes_nothing_about_the_login_or_the_run(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    first = await login(db, "item-1", token="access-one")
    second = await login(db, "item-2", institution="Sample Bank", token="access-two")
    await db.commit()
    ids = (first.id, second.id)
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    fake.plaid["access-two"] = plaid_answer("item-2", [plaid_account("b-1", 20)])
    fake.transaction_pages["access-one"] = [httpx.Response(503)]
    fake.transaction_pages["access-two"] = [
        plaid_sync_page(added=[plaid_transaction("t-1", "b-1", "8.00")])
    ]

    record = await run_sync(db, trigger="scheduled")

    assert (record["ok"], record["error"]) == (True, None)
    broken, fine = record["connections"]
    sentence = "Plaid answered with an error (HTTP 503)."
    assert (broken["ok"], broken["accounts"], broken["error"]) == (True, 1, None)
    assert broken["transactions"] == {"added": 0, "changed": 0, "removed": 0, "error": sentence}
    assert fine["transactions"] == {"added": 1, "changed": 0, "removed": 0, "error": None}
    connection = await fresh(db, Connection, ids[0])
    assert (connection.status, connection.status_detail) == ("active", None)
    # The balances read was committed before the pull and stands.
    row = (await accounts_of(db, ids[0]))["a-1"]
    assert await readings_of(db, row.id) == [(TODAY, D("10.00"))]
    stream = await db.get(BankTransactionFeed, ids[0], populate_existing=True)
    assert stream.detail == sentence
    stored = (await db.execute(select(BankTransaction.external_id))).scalars().all()
    assert stored == ["t-1"]


async def test_the_spending_recorder_runs_after_the_month_and_its_answer_is_recorded(
    db, fake, monkeypatch
):
    configure_plaid(monkeypatch)
    await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    calls = []

    async def month(db, *, today, actor):
        calls.append("month")
        return None

    async def spending(db, *, today, actor):
        calls.append(("spending", today, actor))
        return {"month": "2026-12-01", "action": "none", "detail": "Nothing yet.", "batch_id": None}

    monkeypatch.setattr(sync, "record_month", month)
    monkeypatch.setattr(sync, "record_spending", spending)
    record = await run_sync(db, trigger="manual", actor="alex")
    assert calls == ["month", ("spending", TODAY, "alex")]
    assert record["spending"] == {
        "month": "2026-12-01",
        "action": "none",
        "detail": "Nothing yet.",
        "batch_id": None,
    }
    assert (await read_last_run(db))["spending"] == record["spending"]


async def test_a_spending_recorder_that_raises_fails_the_run_without_escaping(
    db, fake, monkeypatch, caplog
):
    configure_plaid(monkeypatch)
    await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])

    async def broken(db, *, today, actor):
        raise RuntimeError("the recorder failed")

    monkeypatch.setattr(sync, "record_spending", broken)
    caplog.set_level(logging.DEBUG)
    record = await run_sync(db, trigger="scheduled")
    assert (record["ok"], record["error"], record["spending"]) == (False, sync.RUN_FAILED, None)
    assert record["connections"][0]["ok"] is True
    assert (await read_last_run(db))["error"] == sync.RUN_FAILED
    assert any("RuntimeError" in log.getMessage() for log in caplog.records)


async def test_sync_one_pulls_the_transactions_of_a_login_it_read(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    fake.transaction_pages["access-one"] = [
        plaid_sync_page(added=[plaid_transaction("t-1", "a-1", "8.00")])
    ]
    entry = await sync_one(db, bank, today=TODAY, now=clock.product_now())
    assert set(entry) == ENTRY_KEYS
    assert entry["transactions"] == {"added": 1, "changed": 0, "removed": 0, "error": None}
    await db.rollback()  # proves it was committed
    assert (await db.execute(select(BankTransaction.external_id))).scalars().all() == ["t-1"]


async def test_sync_one_does_not_pull_a_login_whose_read_failed(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_error("ITEM_LOGIN_REQUIRED", display="Sign in again.")
    entry = await sync_one(db, bank, today=TODAY, now=clock.product_now())
    assert (entry["ok"], entry["transactions"]) == (False, None)
    assert "/transactions/sync" not in fake.paths()


async def test_sync_one_of_another_environment_or_provider_carries_no_transactions(
    db, fake, monkeypatch
):
    configure_plaid(monkeypatch, "production")
    configure_snaptrade(monkeypatch)
    sandbox = await login(db, "item-s", environment="sandbox", token="access-sandbox")
    brokerage = await login(db, "auth-1", provider="snaptrade")
    await db.commit()
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 10)]
    now = clock.product_now()
    assert (await sync_one(db, sandbox, today=TODAY, now=now))["transactions"] is None
    entry = await sync_one(db, brokerage, today=TODAY, now=now)
    assert (entry["ok"], entry["transactions"]) == (True, None)
    assert "/transactions/sync" not in fake.paths()


# --- the share count a brokerage reading carries (spec §8.5) -------------------------------


async def set_ticker(db, ticker: str | None = "ACME") -> None:
    db.add(AppSetting(key="espp_ticker", value={"value": ticker}))
    await db.commit()


async def counts_of(db, row_id: int) -> list[tuple]:
    rows = await db.execute(
        select(
            BalanceReading.reading_date,
            BalanceReading.balance,
            BalanceReading.stock_symbol,
            BalanceReading.stock_units,
            BalanceReading.stock_price,
        )
        .where(BalanceReading.connection_account_id == row_id)
        .order_by(BalanceReading.reading_date)
    )
    return list(rows.tuples().all())


def position_paths(fake: FakeProviders) -> list[str]:
    return [path for path in fake.paths() if path.endswith("/positions/all")]


def stored_holding(symbol: str, name: str | None, units: str | None, price: str | None) -> dict:
    """One stored holdings entry as the fake's stock entries are read: a stock with no cost
    reported, no exchange and no cash flag (positions spec §4.5)."""
    return {
        "symbol": symbol,
        "name": name,
        "units": units,
        "price": price,
        "cost": None,
        "cash_equivalent": False,
        "kind": "stock",
        "exchange": None,
    }


async def held_of(db, row_id: int) -> list[tuple]:
    """Each reading's stored holdings and cash, oldest first."""
    rows = await db.execute(
        select(BalanceReading.holdings, BalanceReading.cash)
        .where(BalanceReading.connection_account_id == row_id)
        .order_by(BalanceReading.reading_date)
    )
    return list(rows.tuples().all())


async def test_a_brokerage_reading_carries_the_accounts_count_of_the_employers_stock(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", 6150),
        snaptrade_account("st-2", "auth-1", 80),
    ]
    fake.positions["st-1"] = snaptrade_positions(("OTHER", "5", "1.00"), ("ACME", "300", "20.00"))
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is True
    created = (await db.execute(select(Connection))).scalar_one()
    rows = await accounts_of(db, created.id)
    assert await counts_of(db, rows["st-1"].id) == [
        (TODAY, D("6150.00"), "ACME", D("300"), D("20.00"))
    ]
    # Asked, and it holds none: zero shares, at no price.
    assert await counts_of(db, rows["st-2"].id) == [(TODAY, D("80.00"), "ACME", D("0"), None)]
    assert position_paths(fake) == [
        "/accounts/st-1/positions/all",
        "/accounts/st-2/positions/all",
    ]


@pytest.mark.parametrize("stored", [None, "", "   "])
async def test_without_an_espp_ticker_the_holdings_are_read_and_no_share_count_is_stored(
    db, fake, monkeypatch, stored
):
    configure_snaptrade(monkeypatch)
    if stored is not None:
        await set_ticker(db, stored)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    fake.positions["st-1"] = snaptrade_positions(("ACME", "300", "20.00"))
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is True
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-1"]
    assert await counts_of(db, row.id) == [(TODAY, D("6150.00"), None, None, None)]
    # The positions are asked all the same (spec §8.6): what the account held is stored.
    assert position_paths(fake) == ["/accounts/st-1/positions/all"]
    assert await held_of(db, row.id) == [([stored_holding("ACME", None, "300", "20.00")], None)]


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(410, json={"detail": "gone", "code": "1076"}),
        httpx.Response(200, json={"positions": []}),
        httpx.Response(200, content=b"not json"),
        {"results": [{"instrument": {"symbol": "ACME"}, "units": "many", "price": "20"}]},
    ],
)
async def test_a_share_count_that_cannot_be_read_costs_the_reading_nothing(
    db, fake, monkeypatch, answer, caplog
):
    caplog.set_level(logging.DEBUG)
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", 6150),
        snaptrade_account("st-2", "auth-1", 80),
    ]
    fake.positions["st-1"] = answer
    fake.positions["st-2"] = snaptrade_positions(("ACME", "4", "20.00"))
    record = await run_sync(db, trigger="scheduled")
    assert (record["ok"], record["error"]) == (True, None)
    created = (await db.execute(select(Connection))).scalar_one()
    assert (created.status, created.status_detail) == ("active", None)
    assert record["connections"][0]["accounts"] == 2
    rows = await accounts_of(db, created.id)
    # The balance is read all the same; only the count is missing, and only on that account.
    assert await counts_of(db, rows["st-1"].id) == [(TODAY, D("6150.00"), None, None, None)]
    assert await counts_of(db, rows["st-2"].id) == [(TODAY, D("80.00"), "ACME", D("4"), D("20.00"))]
    # What is logged is the failure's code: no balance, and nothing of the answer's body.
    assert "6150" not in caplog.text and "many" not in caplog.text
    assert "share count not read" in caplog.text


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(500, json={"detail": "broken"}),
        httpx.Response(429, json={"detail": "slow down"}),
    ],
)
async def test_once_the_service_does_not_answer_the_logins_other_accounts_are_not_asked(
    db, fake, monkeypatch, answer, caplog
):
    caplog.set_level(logging.DEBUG)
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", 6150),
        snaptrade_account("st-2", "auth-1", 80),
        snaptrade_account("st-3", "auth-1", 90),
    ]
    fake.positions["st-1"] = answer
    fake.positions["st-2"] = snaptrade_positions(("ACME", "4", "20.00"))
    record = await run_sync(db, trigger="scheduled")
    # Each further account would wait out the same timeout while the run holds its lock.
    assert position_paths(fake) == ["/accounts/st-1/positions/all"]
    assert (record["ok"], record["error"]) == (True, None)
    created = (await db.execute(select(Connection))).scalar_one()
    assert (created.status, created.status_detail) == ("active", None)
    rows = await accounts_of(db, created.id)
    # Every balance is read all the same, without a count.
    assert await counts_of(db, rows["st-1"].id) == [(TODAY, D("6150.00"), None, None, None)]
    assert await counts_of(db, rows["st-2"].id) == [(TODAY, D("80.00"), None, None, None)]
    assert await counts_of(db, rows["st-3"].id) == [(TODAY, D("90.00"), None, None, None)]
    assert "share counts not read" in caplog.text and "6150" not in caplog.text


async def test_a_share_count_that_raises_something_unexpected_costs_the_reading_nothing(
    db, fake, monkeypatch, caplog
):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]

    async def explode(self, account_id, symbol):
        raise RuntimeError("quoting a secret: test-consumer-key")

    monkeypatch.setattr(SnapTradeClient, "positions", explode)
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is True
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-1"]
    assert await counts_of(db, row.id) == [(TODAY, D("6150.00"), None, None, None)]
    assert "test-consumer-key" not in caplog.text


async def test_an_account_without_a_balance_is_not_asked_for_its_shares(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", None),
        snaptrade_account("st-2", "auth-1", 80),
    ]
    await run_sync(db, trigger="scheduled")
    assert position_paths(fake) == ["/accounts/st-2/positions/all"]


async def test_a_login_that_needs_signing_in_again_is_not_asked_for_its_shares(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1", disabled=True)]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    await run_sync(db, trigger="scheduled")
    assert position_paths(fake) == []


async def test_a_removed_login_is_not_asked_for_its_shares(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    await login(db, "auth-1", provider="snaptrade", status="removed")
    await db.commit()
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    await run_sync(db, trigger="scheduled")
    assert position_paths(fake) == []


async def test_a_later_read_the_same_day_replaces_the_share_count_too(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    fake.positions["st-1"] = snaptrade_positions(("ACME", "300", "20.00"))
    await run_sync(db, trigger="scheduled")
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6200)]
    fake.positions["st-1"] = snaptrade_positions(("ACME", "310", "20.00"))
    await run_sync(db, trigger="manual")
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-1"]
    assert await counts_of(db, row.id) == [(TODAY, D("6200.00"), "ACME", D("310"), D("20.00"))]
    # And a later read whose count fails says so by leaving none: the balance and the count on
    # one reading are always from one moment.
    fake.positions["st-1"] = httpx.Response(500, json={"detail": "broken"})
    await run_sync(db, trigger="manual")
    assert await counts_of(db, row.id) == [(TODAY, D("6200.00"), None, None, None)]


async def test_a_plaid_reading_never_carries_a_share_count(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    await set_ticker(db)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    await run_sync(db, trigger="scheduled")
    row = (await accounts_of(db, bank.id))["a-1"]
    assert await counts_of(db, row.id) == [(TODAY, D("10.00"), None, None, None)]
    assert position_paths(fake) == []


async def test_sync_one_stores_the_share_count_of_a_brokerage_login(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    known = await login(db, "auth-1", provider="snaptrade")
    await db.commit()
    fake.authorizations = [snaptrade_login("auth-1"), snaptrade_login("auth-2")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", 6150),
        snaptrade_account("st-2", "auth-2", 20),
    ]
    fake.positions["st-1"] = snaptrade_positions(("ACME", "300", "20.00"))
    entry = await sync_one(db, known, today=TODAY, now=clock.product_now())
    assert entry["ok"] is True
    row = (await accounts_of(db, known.id))["st-1"]
    assert await counts_of(db, row.id) == [(TODAY, D("6150.00"), "ACME", D("300"), D("20.00"))]
    # Only the login that was asked for has its accounts' shares counted.
    assert position_paths(fake) == ["/accounts/st-1/positions/all"]


# --- what a brokerage reading held, and its cash (spec §8.6) -------------------------------


def balance_paths(fake: FakeProviders) -> list[str]:
    return [path for path in fake.paths() if path.endswith("/balances")]


async def test_a_brokerage_reading_carries_what_the_account_held_and_its_cash(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 50101.82)]
    fake.positions["st-1"] = {
        "results": [
            snaptrade_holding("acmt", "120.5", "100.43", description="Acme Treasury Fund"),
            snaptrade_holding("ACME", "300", "20.00"),
            snaptrade_holding(None, "582.08", None, kind="cash"),
        ]
    }
    fake.balances["st-1"] = snaptrade_balances(("USD", "-325.12"), ("CAD", "40"))
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is True
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-1"]
    assert await held_of(db, row.id) == [
        (
            [
                stored_holding("ACMT", "Acme Treasury Fund", "120.5", "100.43"),
                stored_holding("ACME", None, "300", "20.00"),
            ],
            D("-325.12"),
        )
    ]
    # The share count is read from the same answer: one positions request per account.
    assert await counts_of(db, row.id) == [(TODAY, D("50101.82"), "ACME", D("300"), D("20.00"))]
    assert position_paths(fake) == ["/accounts/st-1/positions/all"]
    assert balance_paths(fake) == ["/accounts/st-1/balances"]


async def test_a_holding_whose_count_cannot_be_read_leaves_the_others_and_fails_only_the_count(
    db, fake, monkeypatch, caplog
):
    caplog.set_level(logging.DEBUG)
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    fake.positions["st-1"] = {
        "results": [
            snaptrade_holding("ACME", "lots", "20.00"),
            snaptrade_holding("ACMT", "10", "100.00"),
        ]
    }
    await run_sync(db, trigger="scheduled")
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-1"]
    assert await counts_of(db, row.id) == [(TODAY, D("6150.00"), None, None, None)]
    assert await held_of(db, row.id) == [
        (
            [
                stored_holding("ACME", None, None, "20.00"),
                stored_holding("ACMT", None, "10", "100.00"),
            ],
            None,  # no balance rows: no cash figure
        )
    ]
    assert "share count not read (bad_response)" in caplog.text
    assert "lots" not in caplog.text


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(410, json={"detail": "gone", "code": "1076"}),
        httpx.Response(200, json={"balances": []}),
        httpx.Response(200, json=[{"currency": {"code": "USD"}, "cash": "plenty"}]),
    ],
)
async def test_cash_that_cannot_be_read_costs_the_reading_and_its_holdings_nothing(
    db, fake, monkeypatch, answer, caplog
):
    caplog.set_level(logging.DEBUG)
    configure_snaptrade(monkeypatch)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", 6150),
        snaptrade_account("st-2", "auth-1", 80),
    ]
    fake.positions["st-1"] = snaptrade_positions(("ACMT", "10", "100.00"))
    fake.balances["st-1"] = answer
    fake.balances["st-2"] = snaptrade_balances(("USD", "80"))
    record = await run_sync(db, trigger="scheduled")
    assert (record["ok"], record["error"]) == (True, None)
    created = (await db.execute(select(Connection))).scalar_one()
    rows = await accounts_of(db, created.id)
    assert await held_of(db, rows["st-1"].id) == [
        ([stored_holding("ACMT", None, "10", "100.00")], None)
    ]
    assert await held_of(db, rows["st-2"].id) == [([], D("80.00"))]
    assert "cash not read" in caplog.text
    assert "plenty" not in caplog.text and "6150" not in caplog.text


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(500, json={"detail": "broken"}),
        httpx.Response(429, json={"detail": "slow down"}),
    ],
)
async def test_once_the_cash_is_not_answered_only_the_cash_is_no_longer_asked(
    db, fake, monkeypatch, answer
):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", 6150),
        snaptrade_account("st-2", "auth-1", 80),
    ]
    fake.positions["st-1"] = snaptrade_positions(("ACMT", "10", "100.00"))
    fake.positions["st-2"] = snaptrade_positions(("ACME", "4", "20.00"))
    fake.balances["st-1"] = answer
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is True
    # The positions were answered a moment before, so the next account is still asked for
    # them: a split by ESPP shares needs its count. Only the cash is not asked again.
    assert position_paths(fake) == [
        "/accounts/st-1/positions/all",
        "/accounts/st-2/positions/all",
    ]
    assert balance_paths(fake) == ["/accounts/st-1/balances"]
    created = (await db.execute(select(Connection))).scalar_one()
    rows = await accounts_of(db, created.id)
    assert await held_of(db, rows["st-1"].id) == [
        ([stored_holding("ACMT", None, "10", "100.00")], None)
    ]
    assert await held_of(db, rows["st-2"].id) == [
        ([stored_holding("ACME", None, "4", "20.00")], None)
    ]
    assert await counts_of(db, rows["st-2"].id) == [(TODAY, D("80.00"), "ACME", D("4"), D("20.00"))]


async def test_once_the_positions_are_not_answered_neither_call_is_made_again(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", 6150),
        snaptrade_account("st-2", "auth-1", 80),
    ]
    fake.positions["st-1"] = httpx.Response(503, json={"detail": "down"})
    await run_sync(db, trigger="scheduled")
    assert position_paths(fake) == ["/accounts/st-1/positions/all"]
    assert balance_paths(fake) == []
    created = (await db.execute(select(Connection))).scalar_one()
    rows = await accounts_of(db, created.id)
    assert await held_of(db, rows["st-1"].id) == [(None, None)]
    assert await held_of(db, rows["st-2"].id) == [(None, None)]


async def test_a_positions_answer_that_cannot_be_read_still_asks_the_cash(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    fake.positions["st-1"] = {"results": [{"units": "9"}]}  # an entry nothing can identify
    fake.balances["st-1"] = snaptrade_balances(("USD", "25.50"))
    await run_sync(db, trigger="scheduled")
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-1"]
    assert await held_of(db, row.id) == [(None, D("25.50"))]
    assert await counts_of(db, row.id) == [(TODAY, D("6150.00"), None, None, None)]


async def test_a_later_read_the_same_day_replaces_the_holdings_and_the_cash_too(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    fake.positions["st-1"] = snaptrade_positions(("ACMT", "10", "100.00"))
    fake.balances["st-1"] = snaptrade_balances(("USD", "-5"))
    await run_sync(db, trigger="scheduled")
    fake.positions["st-1"] = snaptrade_positions(("ACMT", "12", "100.00"))
    fake.balances["st-1"] = snaptrade_balances(("USD", "7"))
    await run_sync(db, trigger="manual")
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-1"]
    assert await held_of(db, row.id) == [
        ([stored_holding("ACMT", None, "12", "100.00")], D("7.00"))
    ]
    # A later read that could not ask leaves neither: they belong to the balance beside them.
    fake.positions["st-1"] = httpx.Response(500, json={"detail": "broken"})
    await run_sync(db, trigger="manual")
    assert await held_of(db, row.id) == [(None, None)]


async def test_a_login_that_needs_signing_in_again_is_not_asked_its_holdings_or_cash(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    fake.authorizations = [snaptrade_login("auth-1", disabled=True)]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    await run_sync(db, trigger="scheduled")
    assert position_paths(fake) == [] and balance_paths(fake) == []


async def test_a_plaid_reading_carries_no_holdings_and_no_cash(db, fake, monkeypatch):
    configure_plaid(monkeypatch)
    bank = await login(db, "item-1", token="access-one")
    await db.commit()
    fake.plaid["access-one"] = plaid_answer("item-1", [plaid_account("a-1", 10)])
    await run_sync(db, trigger="scheduled")
    row = (await accounts_of(db, bank.id))["a-1"]
    assert await held_of(db, row.id) == [(None, None)]
    assert balance_paths(fake) == []


async def test_nothing_held_is_logged(db, fake, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    fake.positions["st-1"] = {
        "results": [snaptrade_holding("ZQXT", "317.25", "41.97", description="Zqx Treasury")]
    }
    fake.balances["st-1"] = snaptrade_balances(("USD", "-123.45"))
    await run_sync(db, trigger="scheduled")
    for value in ("ZQXT", "317.25", "41.97", "Zqx Treasury", "123.45", "6150"):
        assert value not in caplog.text


# --- costs, deposits and the links a read keeps up to date (positions spec §6.2) ------------


def activity_paths(fake: FakeProviders) -> list[str]:
    return [path for path in fake.paths() if path.endswith("/activities")]


async def deposits_of(db, row_id: int) -> list:
    rows = await db.execute(
        select(BalanceReading.deposits)
        .where(BalanceReading.connection_account_id == row_id)
        .order_by(BalanceReading.reading_date)
    )
    return list(rows.scalars().all())


async def test_a_brokerage_reading_stores_each_holdings_cost_and_market_and_the_deposits(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    fake.positions["st-1"] = {
        "results": [
            snaptrade_holding(
                "ACMT", "12", "25.00", kind="etf", exchange="ARCX", cost_basis="20.5"
            ),
            snaptrade_holding("ACME", "300", "20.00", exchange="XNYS"),
        ]
    }
    fake.activities["st-1"] = snaptrade_activities(
        snaptrade_deposit("ACME", "42", "2026-12-09"),
        snaptrade_deposit("ACMT", "5", "2026-12-01"),  # another symbol: not the employer's
        snaptrade_deposit(
            "ACME", "17", "2026-11-30", description="EMPLOYEE STOCK PURCHASE PLAN DEPOSIT"
        ),
    )
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is True
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-1"]
    stored = (await held_of(db, row.id))[0][0]
    assert stored[0] | {"name": None} == {
        "symbol": "ACMT",
        "name": None,
        "units": "12",
        "price": "25.00",
        "cost": "20.50000000",  # read at 8 places (positions spec §6.1)
        "cash_equivalent": False,
        "kind": "etf",
        "exchange": "ARCX",
    }
    assert (stored[1]["cost"], stored[1]["exchange"]) == (None, "XNYS")
    assert await deposits_of(db, row.id) == [
        [
            {"on": "2026-12-09", "units": "42", "award": True},
            {"on": "2026-11-30", "units": "17", "award": False},
        ]
    ]
    assert activity_paths(fake) == ["/accounts/st-1/activities"]


@pytest.mark.parametrize(
    ("ticker", "held"),
    [
        ("ACME", snaptrade_holding("ACME", "300", "20.00", cost_basis="15")),  # a cost reported
        ("ACME", snaptrade_holding("ACMT", "300", "20.00")),  # not the employer's stock
        ("ACME", snaptrade_holding("ACME", "0", "20.00")),  # none of it
        (None, snaptrade_holding("ACME", "300", "20.00")),  # no ESPP ticker
    ],
)
async def test_deposits_are_asked_only_for_the_employers_stock_held_with_no_cost(
    db, fake, monkeypatch, ticker, held
):
    configure_snaptrade(monkeypatch)
    if ticker is not None:
        await set_ticker(db, ticker)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 6150)]
    fake.positions["st-1"] = {"results": [held]}
    await run_sync(db, trigger="scheduled")
    assert activity_paths(fake) == []
    created = (await db.execute(select(Connection))).scalar_one()
    row = (await accounts_of(db, created.id))["st-1"]
    assert await deposits_of(db, row.id) == [None]


@pytest.mark.parametrize(
    ("answer", "asked_again"),
    [
        (httpx.Response(500, json={"detail": "broken"}), False),
        (httpx.Response(410, json={"detail": "gone", "code": "1076"}), True),
        (httpx.Response(200, json={"rows": []}), True),
    ],
)
async def test_deposits_that_cannot_be_read_cost_the_reading_nothing(
    db, fake, monkeypatch, caplog, answer, asked_again
):
    caplog.set_level(logging.DEBUG)
    configure_snaptrade(monkeypatch)
    await set_ticker(db)
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [
        snaptrade_account("st-1", "auth-1", 6150),
        snaptrade_account("st-2", "auth-1", 80),
    ]
    fake.positions["st-1"] = snaptrade_positions(("ACME", "300", "20.00"))
    fake.positions["st-2"] = snaptrade_positions(("ACME", "4", "20.00"))
    fake.balances["st-1"] = snaptrade_balances(("USD", "12"))
    fake.balances["st-2"] = snaptrade_balances(("USD", "3"))
    fake.activities["st-1"] = answer
    fake.activities["st-2"] = snaptrade_activities(snaptrade_deposit("ACME", "4", "2026-12-09"))
    record = await run_sync(db, trigger="scheduled")
    assert (record["ok"], record["error"]) == (True, None)
    created = (await db.execute(select(Connection))).scalar_one()
    rows = await accounts_of(db, created.id)
    assert await counts_of(db, rows["st-1"].id) == [
        (TODAY, D("6150.00"), "ACME", D("300"), D("20.00"))
    ]
    assert await held_of(db, rows["st-1"].id) == [
        ([stored_holding("ACME", None, "300", "20.00")], D("12.00"))
    ]
    assert await deposits_of(db, rows["st-1"].id) == [None]
    # An unavailable service is not asked for the next account's deposits; its positions and
    # cash are still read.
    assert activity_paths(fake) == (
        ["/accounts/st-1/activities", "/accounts/st-2/activities"]
        if asked_again
        else ["/accounts/st-1/activities"]
    )
    assert position_paths(fake) == ["/accounts/st-1/positions/all", "/accounts/st-2/positions/all"]
    assert balance_paths(fake) == ["/accounts/st-1/balances", "/accounts/st-2/balances"]
    assert await held_of(db, rows["st-2"].id) == [
        ([stored_holding("ACME", None, "4", "20.00")], D("3.00"))
    ]
    assert "deposits not read" in caplog.text and "6150" not in caplog.text


async def linked_login(db, *, status: str = "active", **position) -> PortfolioLink:
    """A known SnapTrade login whose account st-1 keeps Example Taxable up to date."""
    known = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    row = await external(db, known, "st-1", kind="investment", name="Individual")
    link = PortfolioLink(
        connection_account_id=row.id,
        account="Example Taxable",
        status=status,
        paused_reason="Paused for a test." if status == "paused" else None,
    )
    db.add(link)
    await db.flush()
    if position:
        db.add(
            PortfolioLinkPosition(
                link_id=link.id, part="all", symbol="ACMT", cost_source="reported", **position
            )
        )
    await db.commit()
    return link


def holding_acmt(fake: FakeProviders, units: str = "12") -> None:
    fake.authorizations = [snaptrade_login("auth-1")]
    fake.snaptrade_accounts = [snaptrade_account("st-1", "auth-1", 300)]
    fake.positions["st-1"] = {
        "results": [snaptrade_holding("ACMT", units, "25.00", exchange="XNAS", cost_basis="20")]
    }


async def sync_rows(db) -> list[tuple]:
    rows = await db.execute(
        select(PortfolioAccount.label, Security.ticker, PositionTransaction.shares)
        .join(PortfolioAccount, PortfolioAccount.id == PositionTransaction.portfolio_account_id)
        .join(Security, Security.id == PositionTransaction.security_id)
        .where(PositionTransaction.source == "sync")
        .order_by(PositionTransaction.id)
    )
    return list(rows.tuples().all())


async def test_a_read_applies_the_links_of_its_login_and_lapses_a_figure_there(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    link = await linked_login(db, own_shares=D("10"), own_shares_on=date(2026, 12, 5))
    holding_acmt(fake)
    record = await run_sync(db, trigger="scheduled")
    assert record["ok"] is True
    # The figure set last month lapsed at this read: the row follows the brokerage.
    assert await sync_rows(db) == [("Example Taxable", "ACMT", D("12"))]
    stored = await fresh(db, PortfolioLink, link.id)
    assert (stored.applied_reading, stored.problem) == (TODAY, None)
    kinds = (await db.execute(select(PortfolioLinkChange.kind))).scalars().all()
    assert "lapsed" in kinds


async def test_sync_one_applies_the_links_of_the_login_it_read(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    link = await linked_login(db)
    holding_acmt(fake)
    known = (await db.execute(select(Connection))).scalar_one()
    entry = await sync_one(db, known, today=TODAY, now=clock.product_now())
    assert entry["ok"] is True
    assert await sync_rows(db) == [("Example Taxable", "ACMT", D("12"))]
    assert (await fresh(db, PortfolioLink, link.id)).applied_reading == TODAY


async def test_a_paused_link_is_not_applied_by_a_read(db, fake, monkeypatch):
    configure_snaptrade(monkeypatch)
    link = await linked_login(db, status="paused")
    holding_acmt(fake)
    await run_sync(db, trigger="scheduled")
    assert await sync_rows(db) == []
    assert (await fresh(db, PortfolioLink, link.id)).applied_at is None


async def test_a_link_that_cannot_be_applied_leaves_the_read_and_the_run_ok(
    db, fake, monkeypatch, caplog
):
    caplog.set_level(logging.DEBUG)
    configure_snaptrade(monkeypatch)
    link = await linked_login(db)
    holding_acmt(fake)

    async def fails(*args, **kwargs):
        raise RuntimeError("ACMT 12 shares, test-consumer-key")

    monkeypatch.setattr(position_store, "apply_link", fails)
    record = await run_sync(db, trigger="scheduled")
    assert (record["ok"], record["error"]) == (True, None)
    assert set(record) == RUN_KEYS and set(record["connections"][0]) == ENTRY_KEYS
    known = (await db.execute(select(Connection))).scalar_one()
    known = await fresh(db, Connection, known.id)
    assert (known.status, known.status_detail) == ("active", None)
    row = (await accounts_of(db, known.id))["st-1"]
    assert await readings_of(db, row.id) == [(TODAY, D("300.00"))]
    assert (await fresh(db, PortfolioLink, link.id)).problem == position_store.PROBLEM
    assert "RuntimeError" in caplog.text
    assert "ACMT" not in caplog.text and "test-consumer-key" not in caplog.text


async def test_a_run_releases_sync_rows_no_link_names_and_drops_old_change_lines(
    db, fake, monkeypatch
):
    configure_snaptrade(monkeypatch)
    link = await linked_login(db)
    holding_acmt(fake)
    stray = Security(ticker="ACMY", name="ACMY", holding_type="etf")
    gone = PortfolioAccount(label="Example Unlinked")
    db.add_all([stray, gone])
    await db.flush()
    db.add(
        PositionTransaction(
            security_id=stray.id,
            portfolio_account=gone,
            type="buy",
            shares=D("1"),
            price=D("10"),
            sort_index=10,
            source="sync",
        )
    )
    at = clock.product_now() - timedelta(days=position_store.CHANGE_RETENTION_DAYS + 30)
    db.add(
        PortfolioLinkChange(
            link_id=link.id, at=at, account="Example Taxable", kind="set", text="Old."
        )
    )
    await db.commit()

    await run_sync(db, trigger="scheduled")
    sources = (
        (
            await db.execute(
                select(PositionTransaction.source)
                .where(PositionTransaction.security_id == stray.id)
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )
    assert sources == ["ui"]
    texts = (await db.execute(select(PortfolioLinkChange.text))).scalars().all()
    assert "Old." not in texts
