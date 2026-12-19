"""The daily balance read (2026-12-17 account connections spec §7).

run_sync reads every linked login once, one login at a time, and records what happened:

1. One run at a time: a second caller gets SyncBusy (the route answers 409). The app runs one
   process, which is what the in-process scheduler assumes too.
2. prune_dangling, so no reading is applied through a mapping whose account is gone; then
   release_orphans, so a sync row no link names is a typed row before any link is applied.
3. Plaid, when configured: every login of the server's environment that is not removed is
   decrypted, fetched and applied. A login of the other environment is skipped and reported.
4. SnapTrade, when configured: one listing. A login not seen before is created; a known one
   the listing no longer has needs a reconnect; a removed one stays removed. Each account
   read is also asked what it holds and its cash (spec §8.6) and, while the ESPP ticker is
   set, how many shares of that stock it holds (§8.5), and, when it holds that stock with no
   cost reported, the deposits of it (2026-12-18 portfolio positions spec §6.2); the answers
   are stored on the day's reading. A part that cannot be read costs the reading nothing: the
   balance is stored without it.
5. Each login commits on its own, so a failure loses nothing already read. A Plaid login read
   and left `active` then has its transactions pulled (transactions.py, 2026-12-17
   spending-from-transactions spec §5.3), in a transaction of their own: a pull that fails
   changes nothing about the login, its balances or the run's `ok`. A SnapTrade login read and
   left `active` then has its links to Portfolio applied (position_store.apply_read, positions
   spec §6.2), each link in a transaction of its own and with the same posture.
6. Readings older than READING_RETENTION_DAYS are deleted, and the record of what the reads
   changed on Portfolio older than position_store.CHANGE_RETENTION_DAYS.
7. The automatic month record (recorder.py), when enabled, then the month's spending
   (spending_recorder.py).
8. The run record is stored (runs.py). A run with no provider configured and no logins
   stores nothing and writes nothing at all.

A provider failure is one login's problem (spec §3.8): ReconnectRequired marks the login
`needs_reconnect`, ProviderUnavailable leaves its status as it was, anything else marks it
`error`. Secrets (spec §5.3): what is stored in `status_detail` or a run record is a sentence
written for the reader, either the provider client's reader-safe ProviderError.message or a
fixed sentence from here, never an exception's own text, which can quote a token or a request.
An unexpected exception is logged by its class name and the login's id only.
"""

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BalanceReading, Connection, ConnectionAccount
from app.services import clock
from app.services.connections import factory
from app.services.connections.books import prune_dangling
from app.services.connections.crypto import SecretUnreadable, decrypt
from app.services.connections.holding import deposits_to_json, holdings_to_json
from app.services.connections.keys import READING_RETENTION_DAYS
from app.services.connections.position_guards import release_orphans
from app.services.connections.position_store import apply_read, drop_old_changes
from app.services.connections.providers.base import (
    ProviderAccount,
    ProviderError,
    ProviderLogin,
    ProviderUnavailable,
    ReconnectRequired,
)
from app.services.connections.providers.plaid import PlaidClient
from app.services.connections.providers.snaptrade import SnapTradeClient
from app.services.connections.recorder import record_month
from app.services.connections.runs import record_run
from app.services.connections.spending_recorder import record_spending
from app.services.connections.transactions import pull_transactions
from app.services.employer_ticker import read_employer_ticker

logger = logging.getLogger(__name__)

# Held for a whole run. Checked before it is taken, so a second caller is refused at once
# instead of queueing behind a read that can take minutes.
_LOCK = asyncio.Lock()

UNEXPECTED = (
    "The login could not be read because of an unexpected error; the next read will try again."
)
RUN_FAILED = "The read stopped on an unexpected error; the next read will try again."
UNREADABLE = str(SecretUnreadable())
NO_CREDENTIAL = "No credential is stored for this login; remove it and link it again."
NOT_LISTED = "SnapTrade no longer lists this connection"
RECONNECT = "The institution needs you to sign in again."
BROKEN = "The provider reports a problem with this login; nothing was read."
# A balance the provider last refreshed longer ago than this is not a reading of today.
STALE_AFTER = timedelta(days=3)
REMOVED = "This login was removed; link it again to read it."
NOT_SET_UP = {
    "plaid": "Plaid is not set up on this server.",
    "snaptrade": "SnapTrade is not set up on this server.",
}
PLAID_PLACES = {"production": "Plaid production", "sandbox": "the Plaid sandbox"}
# What the clients answer when a provider names no institution: a name the reader already has
# (from the exchange) is better than either.
PLACEHOLDER_NAMES = frozenset({"Unknown institution", "Unknown brokerage"})


class SyncBusy(Exception):
    def __init__(self) -> None:
        super().__init__("A read of the linked accounts is already running.")


@asynccontextmanager
async def exclusive(*, wait: bool = False) -> AsyncIterator[None]:
    """Hold the one-read-at-a-time lock around work that must not interleave with a run (the
    API's reconcile, removal and single-login reads): a run that re-read a login between a
    removal's check and its write would mark it active again, and two reads of one login each
    insert the same new account. Refuses at once with SyncBusy, as run_sync does, unless
    `wait`: the read of one login after a sign-in waits its turn instead, because the reader
    has just signed in and "busy, try again" would look like a failure."""
    if _LOCK.locked() and not wait:
        raise SyncBusy()
    async with _LOCK:
        yield


def _entry(
    connection_id: int,
    provider: str,
    institution_name: str,
    *,
    accounts: int = 0,
    error: str | None = None,
) -> dict:
    """One login's line in the run record (§7 step 9). `transactions` is the pull's answer
    for a Plaid login read this run (_with_transactions), None for every other entry."""
    return {
        "connection_id": connection_id,
        "provider": provider,
        "institution_name": institution_name,
        "ok": error is None,
        "accounts": accounts,
        "error": error,
        "transactions": None,
    }


async def _with_transactions(
    db: AsyncSession, client: PlaidClient, connection: Connection, entry: dict, *, now: datetime
) -> dict:
    """Pull the transactions of a Plaid login whose balances were just read and committed,
    when the read left it `active` (an entry is ok exactly then: _attempt reports the login's
    own sentence otherwise). The pull's failure is its own: the entry's `ok`, `accounts` and
    `error` are the balances read's and stay so."""
    if not entry["ok"]:
        return entry
    pulled = await pull_transactions(db, client, connection, now=now)
    entry["transactions"] = {
        key: value for key, value in pulled.items() if key not in ("connection_id", "ok")
    }
    return entry


async def _with_positions(
    db: AsyncSession, connection_id: int, entry: dict, *, today: date, now: datetime
) -> dict:
    """Apply the Portfolio links of a SnapTrade login whose balances were just read and
    committed, when the read left it `active` (positions spec §6.2). apply_read never raises
    and commits each link on its own: a link that cannot be applied changes nothing about the
    login, its reading or the entry, whose shape stays the run record's."""
    if entry["ok"]:
        await apply_read(db, connection_id, today=today, now=now)
    return entry


def _other_environment(environment: str, resolved: str) -> str:
    made, read = PLAID_PLACES.get(environment, environment), PLAID_PLACES[resolved]
    return f"This login was made in {made}; this server reads {read}."


async def apply_login(
    db: AsyncSession, connection: Connection, login: ProviderLogin, *, today: date, now: datetime
) -> int:
    """Apply what the provider says about one login now (§7 step 5): the institution, the
    consent expiry, the status and the read times; each account upserted (a new one arrives
    unmapped, with its kind's default sign), the ones no longer listed marked gone and the ones
    back unmarked; and `today`'s reading for every account with a balance. Returns how many
    accounts were given a reading. Never commits: the caller owns the transaction.

    A login that needs signing in again, or that the provider reports broken, is listed but
    not read: the balances a provider still answers for it are from before it lost access
    (weeks old, for a lapsed brokerage connection), and dated today they would pass for a
    fresh reading of the month's 1st. Its accounts are still upserted, so they can be mapped
    before the reader signs in. For the same reason a balance the provider itself dates more
    than STALE_AFTER ago is not read, and a login that lists accounts yet yields no reading at
    all is an error, not a success: it would otherwise look healthy while filling nothing."""
    if login.institution_id is not None:
        connection.institution_id = login.institution_id[:80]
    if login.institution_name not in PLACEHOLDER_NAMES or not connection.institution_name:
        connection.institution_name = login.institution_name[:120]
    connection.consent_expires_at = login.consent_expires_at
    connection.last_attempt_at = now
    if login.needs_reconnect:
        connection.status = "needs_reconnect"
        connection.status_detail = login.detail or RECONNECT
    elif login.broken:
        connection.status = "error"
        connection.status_detail = login.detail or BROKEN

    rows = {
        row.external_id: row
        for row in (
            await db.execute(
                select(ConnectionAccount).where(ConnectionAccount.connection_id == connection.id)
            )
        ).scalars()
    }
    listed = set()
    for provided in login.accounts:
        listed.add(provided.external_id)
        described = {
            "name": provided.name[:160],
            "official_name": None
            if provided.official_name is None
            else provided.official_name[:200],
            "mask": None if provided.mask is None else provided.mask[:16],
            "kind": provided.kind[:24],
            "subtype": None if provided.subtype is None else provided.subtype[:40],
            "currency": None if provided.currency is None else provided.currency[:8],
        }
        row = rows.get(provided.external_id)
        if row is None:
            # mapping_mode and invert_sign take the model's defaults: unmapped, and the sign
            # flip for the kinds reported as an amount owed.
            row = ConnectionAccount(
                connection_id=connection.id, external_id=provided.external_id, **described
            )
            db.add(row)
            rows[provided.external_id] = row
        else:
            for key, value in described.items():
                setattr(row, key, value)
            row.is_gone = False
    for external_id, row in rows.items():
        if external_id not in listed:
            row.is_gone = True
    await db.flush()
    if login.needs_reconnect or login.broken:
        return 0

    read = 0
    stale: list[datetime] = []
    for provided in login.accounts:
        if provided.balance is None:
            continue  # no reading, and the last value read stays what it was
        refreshed = provided.as_of or login.refreshed_at
        if refreshed is not None and now - refreshed > STALE_AFTER:
            stale.append(refreshed)
            continue  # an old figure dated today would pass for a reading of today
        row = rows[provided.external_id]
        held = provided.position
        values = {
            "balance": provided.balance,
            "currency": row.currency,
            "fetched_at": now,
            "provider_as_of": provided.as_of,
            # The share count goes with the balance it was read beside, or not at all: a
            # later read whose count failed leaves none, never an earlier moment's.
            "stock_symbol": None if held is None else held.symbol[:20],
            "stock_units": None if held is None else held.units,
            "stock_price": None if held is None else held.price,
            # What the account held and its cash follow the same rule (spec §8.6), and so do
            # the deposits of the employer's stock (positions spec §6.2).
            "holdings": holdings_to_json(provided.holdings),
            "cash": provided.cash,
            "deposits": deposits_to_json(provided.deposits),
        }
        # One reading per account per product day: a later read the same day replaces it.
        await db.execute(
            pg_insert(BalanceReading)
            .values(connection_account_id=row.id, reading_date=today, **values)
            .on_conflict_do_update(
                index_elements=["connection_account_id", "reading_date"], set_=values
            )
        )
        row.last_balance = provided.balance
        row.last_balance_at = now
        read += 1
    if read or not login.accounts:
        # Something was read, or there is nothing to read: the login is working.
        connection.status = "active"
        connection.status_detail = None
        connection.last_synced_at = now
    else:
        name = connection.institution_name
        connection.status = "error"
        if stale:
            since = max(stale)
            connection.status_detail = (
                f"{name} has not refreshed its balances since "
                f"{since:%b} {since.day}, {since.year}; nothing was read."
            )
        else:
            count = len(login.accounts)
            connection.status_detail = (
                f"{name} listed {count} account{'' if count == 1 else 's'} but gave no "
                "balance; nothing was read."
            )
    await db.flush()
    return read


async def _failed(
    db: AsyncSession,
    connection_id: int,
    provider: str,
    institution_name: str,
    *,
    now: datetime,
    sentence: str,
    status: str | None,
) -> dict:
    """Undo the login's half-applied read, then record the attempt (and the status, unless
    None: an unavailable provider says nothing about the login) in a transaction of its own."""
    await db.rollback()
    connection = await db.get(Connection, connection_id, populate_existing=True)
    if connection is not None:
        connection.last_attempt_at = now
        if status is not None:
            connection.status = status
            connection.status_detail = sentence
        await db.commit()
    return _entry(connection_id, provider, institution_name, error=sentence)


async def _attempt(
    db: AsyncSession,
    connection: Connection,
    read: Callable[[], Awaitable[ProviderLogin]],
    *,
    today: date,
    now: datetime,
) -> dict:
    """Read one login through `read`, apply it and commit it; or record why not."""
    connection_id = connection.id
    provider = connection.provider
    name = connection.institution_name
    failed = {"now": now}
    try:
        login = await read()
        accounts = await apply_login(db, connection, login, today=today, now=now)
        name = connection.institution_name
        # The provider answered, but the login was not read (it needs signing in again, is
        # broken, or gave nothing fresh): the run says so in the sentence the login now carries.
        sentence = connection.status_detail if connection.status != "active" else None
        await db.commit()
        return _entry(connection_id, provider, name, accounts=accounts, error=sentence)
    except ReconnectRequired as exc:
        logger.warning(
            "connection %s: %s needs a reconnect (%s)", connection_id, provider, exc.code
        )
        return await _failed(
            db,
            connection_id,
            provider,
            name,
            sentence=exc.message,
            status="needs_reconnect",
            **failed,
        )
    except ProviderUnavailable as exc:
        logger.warning("connection %s: %s unavailable (%s)", connection_id, provider, exc.code)
        return await _failed(
            db, connection_id, provider, name, sentence=exc.message, status=None, **failed
        )
    except ProviderError as exc:
        logger.warning("connection %s: %s refused (%s)", connection_id, provider, exc.code)
        return await _failed(
            db, connection_id, provider, name, sentence=exc.message, status="error", **failed
        )
    except SecretUnreadable:
        logger.warning("connection %s: the stored credential does not decrypt", connection_id)
        return await _failed(
            db, connection_id, provider, name, sentence=UNREADABLE, status="error", **failed
        )
    except Exception as exc:
        # The class name only: the text of an unexpected exception can quote a token, a request
        # or a response body.
        logger.error("connection %s: the read failed (%s)", connection_id, type(exc).__name__)
        return await _failed(
            db, connection_id, provider, name, sentence=UNEXPECTED, status="error", **failed
        )


def _plaid_reader(client: PlaidClient, connection: Connection):
    async def read() -> ProviderLogin:
        if connection.secret is None:
            raise ProviderError("no_credential", NO_CREDENTIAL)
        return await client.fetch(decrypt(connection.secret))

    return read


async def _counted(
    client: SnapTradeClient, login: ProviderLogin, ticker: str | None
) -> ProviderLogin:
    """`login` with each account that will be read asked what it holds and its cash (spec
    §8.6) and, while the ESPP ticker is set, how many shares of `ticker` (the employer's stock)
    it holds (§8.5) and, when it holds them with no cost reported, their deposits (positions
    spec §6.2): the positions once, the deposits and the cash at most once each. Nothing is
    asked of a login that is listed but not read. A part that cannot be read is logged by its
    code alone and left out: the balance is still a reading, and only a split or a link needs
    the rest. Once the service does not answer for the positions (a timeout, a 5xx, a rate
    limit) the login's remaining accounts are not asked, for anything: each would wait out the
    same timeout while the run holds its lock, and the browser's wait for the read is shorter
    than a few of those. Once it does not answer for the cash or the deposits alone, only that
    is no longer asked: the positions, which a split by ESPP shares needs, were answered a
    moment before and are still read."""
    if login.needs_reconnect or login.broken:
        return login
    accounts = []
    positions = cash = deposits = True
    for account in login.accounts:
        if positions and account.balance is not None:
            account, positions, cash, deposits = await _held(
                client, account, ticker, ask_cash=cash, ask_deposits=deposits
            )
        accounts.append(account)
    return replace(login, accounts=tuple(accounts))


async def _held(
    client: SnapTradeClient,
    account: ProviderAccount,
    ticker: str | None,
    *,
    ask_cash: bool,
    ask_deposits: bool,
) -> tuple[ProviderAccount, bool, bool, bool]:
    """One account's positions, (when `ask_deposits`) the deposits of the employer's stock
    and (when `ask_cash`) its cash, added to it; then whether the service still answers for
    the positions, for the cash and for the deposits. Nothing read here is logged: a failure
    is logged by its code or class name only."""
    try:
        read = await client.positions(account.external_id, ticker, account.currency)
    except ProviderUnavailable as exc:
        logger.warning("SnapTrade share counts not read (%s)", exc.code)
        return account, False, False, False
    except ProviderError as exc:
        logger.warning("SnapTrade share count not read (%s)", exc.code)
    except Exception as exc:
        # The class name only, as for a login's read: the text can quote a request.
        logger.error("SnapTrade share count failed (%s)", type(exc).__name__)
    else:
        if read.position_error is not None:
            logger.warning("SnapTrade share count not read (%s)", read.position_error)
        account = replace(account, position=read.position, holdings=read.holdings)
    if ask_deposits and _wants_deposits(account, ticker):
        assert ticker is not None
        account, ask_deposits = await _deposits(client, account, ticker)
    if not ask_cash:
        return account, True, False, ask_deposits
    try:
        cash = await client.cash(account.external_id, account.currency)
    except ProviderUnavailable as exc:
        logger.warning("SnapTrade cash not read (%s)", exc.code)
        return account, True, False, ask_deposits
    except ProviderError as exc:
        logger.warning("SnapTrade cash not read (%s)", exc.code)
    except Exception as exc:
        logger.error("SnapTrade cash read failed (%s)", type(exc).__name__)
    else:
        account = replace(account, cash=cash)
    return account, True, True, ask_deposits


def _wants_deposits(account: ProviderAccount, ticker: str | None) -> bool:
    """Whether the account holds the employer's stock with no cost reported (positions spec
    §6.2): the deposits are then what costs the award shares a link carries."""
    if ticker is None or account.holdings is None:
        return False
    return any(
        held.symbol == ticker and held.units is not None and held.units > 0 and held.cost is None
        for held in account.holdings
    )


async def _deposits(
    client: SnapTradeClient, account: ProviderAccount, ticker: str
) -> tuple[ProviderAccount, bool]:
    """The account with the deposits of `ticker` added to it; then whether the service still
    answers for the deposits. A failure leaves them unread (None), logged by its code."""
    try:
        deposits = await client.deposits(account.external_id, ticker)
    except ProviderUnavailable as exc:
        logger.warning("SnapTrade deposits not read (%s)", exc.code)
        return account, False
    except ProviderError as exc:
        logger.warning("SnapTrade deposits not read (%s)", exc.code)
    except Exception as exc:
        logger.error("SnapTrade deposits read failed (%s)", type(exc).__name__)
    else:
        account = replace(account, deposits=deposits)
    return account, True


def _snaptrade_reader(client: SnapTradeClient, connection: Connection, ticker: str | None):
    async def read() -> ProviderLogin:
        for login in await client.logins():
            if login.external_id == connection.external_id:
                return await _counted(client, login, ticker)
        raise ReconnectRequired("not_listed", NOT_LISTED)

    return read


def _given(client: SnapTradeClient, login: ProviderLogin, ticker: str | None):
    async def read() -> ProviderLogin:
        return await _counted(client, login, ticker)

    return read


async def sync_one(db: AsyncSession, connection: Connection, *, today: date, now: datetime) -> dict:
    """Read one login through its provider now, apply it and commit (the API's refresh after a
    reconnect). Returns that login's entry of a run record; stores no run record."""
    provider = connection.provider
    if connection.status == "removed":
        return _entry(connection.id, provider, connection.institution_name, error=REMOVED)
    if provider == "plaid":
        plaid = factory.plaid_client()
        if plaid is None:
            return _entry(
                connection.id, provider, connection.institution_name, error=NOT_SET_UP[provider]
            )
        if connection.environment != plaid.environment:
            sentence = _other_environment(connection.environment, plaid.environment)
            return _entry(connection.id, provider, connection.institution_name, error=sentence)
        read = _plaid_reader(plaid, connection)
        entry = await _attempt(db, connection, read, today=today, now=now)
        return await _with_transactions(db, plaid, connection, entry, now=now)
    snaptrade = factory.snaptrade_client()
    if snaptrade is None:
        return _entry(
            connection.id, provider, connection.institution_name, error=NOT_SET_UP[provider]
        )
    ticker = await read_employer_ticker(db)
    connection_id = connection.id
    entry = await _attempt(
        db, connection, _snaptrade_reader(snaptrade, connection, ticker), today=today, now=now
    )
    return await _with_positions(db, connection_id, entry, today=today, now=now)


async def _sync_plaid(
    db: AsyncSession, client: PlaidClient, *, today: date, now: datetime, skipped: set[int]
) -> list[dict]:
    logins = (
        await db.execute(
            select(Connection.id, Connection.environment, Connection.institution_name)
            .where(Connection.provider == "plaid", Connection.status != "removed")
            .order_by(Connection.id)
        )
    ).all()
    entries = []
    for connection_id, environment, name in logins:
        if environment != client.environment:
            # A sandbox login on a production server (or the reverse): its figures must never
            # reach these books, and its token means nothing to this environment anyway.
            skipped.add(connection_id)
            sentence = _other_environment(environment, client.environment)
            entries.append(_entry(connection_id, "plaid", name, error=sentence))
            continue
        connection = await db.get(Connection, connection_id, populate_existing=True)
        assert connection is not None
        read = _plaid_reader(client, connection)
        entry = await _attempt(db, connection, read, today=today, now=now)
        entries.append(await _with_transactions(db, client, connection, entry, now=now))
    return entries


async def sync_snaptrade(
    db: AsyncSession, client: SnapTradeClient, *, today: date, now: datetime
) -> tuple[list[dict], str | None]:
    """Every SnapTrade login from one listing. Returns the entries and, when the listing itself
    failed, its sentence (then every known login is recorded as missed). Also the API's
    reconcile after the portal, which holds `exclusive()` around it."""
    known = (
        await db.execute(
            select(
                Connection.id,
                Connection.external_id,
                Connection.status,
                Connection.institution_name,
            )
            .where(Connection.provider == "snaptrade")
            .order_by(Connection.id)
        )
    ).all()
    status: str | None
    try:
        listed = await client.logins()
    except ProviderUnavailable as exc:
        logger.warning("SnapTrade listing unavailable (%s)", exc.code)
        sentence, status = exc.message, None
    except ProviderError as exc:
        logger.warning("SnapTrade listing refused (%s)", exc.code)
        sentence, status = exc.message, "error"
    except Exception as exc:
        logger.error("SnapTrade listing failed (%s)", type(exc).__name__)
        sentence, status = UNEXPECTED, "error"
    else:
        sentence = None
    if sentence is not None:
        entries = [
            await _failed(
                db, connection_id, "snaptrade", name, now=now, sentence=sentence, status=status
            )
            for connection_id, _, row_status, name in known
            if row_status != "removed"
        ]
        return entries, sentence

    by_external = {
        external_id: (connection_id, row_status)
        for connection_id, external_id, row_status, _ in known
    }
    ticker = await read_employer_ticker(db)
    entries = []
    applied: set[str] = set()
    for login in listed:
        if login.external_id in applied:
            continue  # listed twice in one answer: the second would be created twice
        applied.add(login.external_id)
        seen = by_external.get(login.external_id)
        if seen is not None and seen[1] == "removed":
            continue  # the reader removed it here; the listing does not bring it back
        if seen is None:
            # A login linked through the portal: whose it is stays unsaid until the reader
            # says so on the card.
            created = Connection(
                provider="snaptrade",
                environment="production",
                external_id=login.external_id,
                institution_id=None if login.institution_id is None else login.institution_id[:80],
                institution_name=login.institution_name[:120],
                status="active",
            )
            db.add(created)
            await db.commit()
            connection_id = created.id
        else:
            connection_id = seen[0]
        connection = await db.get(Connection, connection_id, populate_existing=True)
        assert connection is not None
        read = _given(client, login, ticker)
        entry = await _attempt(db, connection, read, today=today, now=now)
        entries.append(await _with_positions(db, connection_id, entry, today=today, now=now))
    listed_ids = {login.external_id for login in listed}
    for connection_id, external_id, row_status, name in known:
        if row_status != "removed" and external_id not in listed_ids:
            entries.append(
                await _failed(
                    db,
                    connection_id,
                    "snaptrade",
                    name,
                    now=now,
                    sentence=NOT_LISTED,
                    status="needs_reconnect",
                )
            )
    return entries, None


async def _drop_old_readings(db: AsyncSession, today: date) -> None:
    oldest = today - timedelta(days=READING_RETENTION_DAYS)
    await db.execute(delete(BalanceReading).where(BalanceReading.reading_date < oldest))


async def run_sync(
    db: AsyncSession, *, trigger: str, actor: str | None = None, wait: bool = False
) -> dict:
    """Read every linked login now and return the run record (§7). Raises SyncBusy when a run
    is already in progress, unless `wait`: the scheduled read waits its turn instead, because
    skipped it would not run again until tomorrow (and on the 1st the month's record with it)."""
    if _LOCK.locked() and not wait:
        raise SyncBusy()
    async with _LOCK:
        return await _run(db, trigger=trigger, actor=actor)


async def _run(db: AsyncSession, *, trigger: str, actor: str | None) -> dict:
    started = time.monotonic()
    at = datetime.now(UTC)
    today = clock.product_today()
    plaid = factory.plaid_client()
    snaptrade = factory.snaptrade_client()
    entries: list[dict] = []
    skipped: set[int] = set()
    month: dict | None = None
    spending: dict | None = None
    error: str | None = None

    if plaid is None and snaptrade is None:
        if await db.scalar(select(Connection.id).limit(1)) is None:
            await db.commit()  # end the read's transaction; nothing was written
            return _record(at, trigger, started, entries, skipped, month, spending, error)

    try:
        await prune_dangling(db)
        await release_orphans(db)
        await db.commit()
        if plaid is not None:
            entries += await _sync_plaid(db, plaid, today=today, now=at, skipped=skipped)
        if snaptrade is not None:
            listed, error = await sync_snaptrade(db, snaptrade, today=today, now=at)
            entries += listed
        await _drop_old_readings(db, today)
        await drop_old_changes(db, today)
        await db.commit()
        month = await record_month(db, today=today, actor=actor)
        spending = await record_spending(db, today=today, actor=actor)
    except Exception as exc:
        await db.rollback()
        logger.error("account sync stopped early (%s)", type(exc).__name__)
        error = RUN_FAILED

    record = _record(at, trigger, started, entries, skipped, month, spending, error)
    await record_run(db, record)
    await db.commit()
    return record


def _record(
    at: datetime,
    trigger: str,
    started: float,
    entries: list[dict],
    skipped: set[int],
    month: dict | None,
    spending: dict | None,
    error: str | None,
) -> dict:
    attempted = [entry for entry in entries if entry["connection_id"] not in skipped]
    return {
        "at": at.isoformat(),
        "trigger": trigger,
        "ok": error is None and all(entry["ok"] for entry in attempted),
        "duration_ms": int((time.monotonic() - started) * 1000),
        "connections": entries,
        "month": month,
        "spending": spending,
        "error": error,
    }
