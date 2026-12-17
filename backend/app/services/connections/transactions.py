"""Storing each Plaid login's transactions (2026-12-17 spending-from-transactions spec §5.2).

The daily read calls pull_transactions for a Plaid login of this environment once its balances
have been read and committed, and only while the login is `active`. One login's pull is one
transaction: the whole update Plaid gave is stored, with its cursor, or none of it is, and the
old cursor stays so the next read asks for the same changes again.

A pull never raises and never touches the login itself: a login whose transactions cannot be
read still has its balances (spec §3.8), and the reason is kept on the feed row, where the
Connections page shows it. A login that does not share transactions (`NoTransactions`) and
never has is set to `none` and left alone until a reconnect re-arms it, so it is not asked
every morning. One that HAS shared keeps its status and last read and carries the sentence
like any other failure: its months are then named as behind and attention names it after
three days, instead of the login quietly leaving every count (a lapsed consent, or a code
about this server's Plaid client rather than the login, would otherwise stop the recording
without a word).

Privacy (spec §3.5): no log line or stored sentence carries a transaction's description,
merchant or amount, nor an exception's own text (it can quote a token or a request). Counts and
class names only.
"""

import logging
from collections.abc import Iterator, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import delete, insert, inspect, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    BankTransaction,
    BankTransactionFeed,
    Connection,
    ConnectionAccount,
    SpendingCategory,
    SpendingCategoryMap,
)
from app.services.connections import suggest
from app.services.connections.crypto import SecretUnreadable, decrypt
from app.services.connections.providers.base import (
    NoTransactions,
    ProviderError,
    ProviderTransaction,
    ProviderUnavailable,
    ReconnectRequired,
    TransactionsUpdate,
)
from app.services.connections.providers.plaid import PlaidClient

logger = logging.getLogger(__name__)

UNEXPECTED = (
    "The transactions could not be read because of an unexpected error; the next read will "
    "try again."
)
UNREADABLE = str(SecretUnreadable())
NO_CREDENTIAL = "No credential is stored for this login; remove it and link it again."
# A no-feed answer for a login whose transactions were read before.
STOPPED_SHARING = (
    "Plaid stopped giving this login's transactions; signing in to the bank again may bring "
    "them back."
)
# The primary a category-list row is grouped under when Plaid names none (suggest.category_words
# says a missing primary as "Other" too).
NO_PRIMARY = "OTHER"
# Ids per statement when loading or deleting by external id, and rows per insert: well inside
# Postgres's bound-parameter limit, and a first update of a few thousand stays a few statements.
CHUNK = 1000
# The columns an update from the provider writes. Never the reader's decision columns.
PROVIDER_FIELDS = (
    "posted_on",
    "authorized_on",
    "spent_on",
    "amount",
    "currency",
    "description",
    "merchant",
    "pfc_primary",
    "pfc_detailed",
)


def _result(
    connection_id: int,
    *,
    added: int = 0,
    changed: int = 0,
    removed: int = 0,
    error: str | None = None,
) -> dict:
    return {
        "connection_id": connection_id,
        "ok": error is None,
        "added": added,
        "changed": changed,
        "removed": removed,
        "error": error,
    }


def _chunks(items: Sequence[Any]) -> Iterator[Sequence[Any]]:
    for start in range(0, len(items), CHUNK):
        yield items[start : start + CHUNK]


def _fields(item: ProviderTransaction) -> dict[str, Any]:
    return {
        "posted_on": item.posted_on,
        "authorized_on": item.authorized_on,
        # The day it counts on: the day it was made, when the bank says, else the day it posted.
        "spent_on": item.authorized_on or item.posted_on,
        "amount": item.amount,
        "currency": item.currency,
        "description": item.description,
        "merchant": item.merchant,
        "pfc_primary": item.pfc_primary,
        "pfc_detailed": item.pfc_detailed,
    }


async def pull_transactions(
    db: AsyncSession, plaid: PlaidClient, connection: Connection, *, now: datetime
) -> dict:
    """Read one login's transactions since its cursor and store them (spec §5.2). Commits what
    it stores; on a failure rolls back and notes it on the feed row in a transaction of its
    own. Answers {connection_id, ok, added, changed, removed, error}; never raises."""
    # From the identity key, not the attribute: an object an earlier rollback expired would
    # otherwise load here, outside the try, and raise instead of being reported.
    connection_id = inspect(connection).identity[0]
    try:
        connection = await db.get(Connection, connection_id, populate_existing=True)
        if connection is None:
            raise LookupError("the login is gone")
        stream = await db.get(BankTransactionFeed, connection_id, populate_existing=True)
        if stream is not None and stream.status == "none":
            # Not asked again until a reconnect re-arms it (rearm_feed): nothing was tried.
            return _result(connection_id)
        if connection.secret is None:
            raise ProviderError("no_credential", NO_CREDENTIAL)
        cursor = None if stream is None else stream.cursor
        found = await plaid.transactions(decrypt(connection.secret), cursor)
        added, changed, removed = await apply_update(db, connection, found, now=now)
        await db.commit()
        return _result(connection_id, added=added, changed=changed, removed=removed)
    except NoTransactions as exc:
        logger.info("connection %s: does not share transactions (%s)", connection_id, exc.code)
        return await _failed(db, connection_id, now=now, sentence=exc.message, no_feed=True)
    except ReconnectRequired as exc:
        logger.warning("connection %s: transactions need a reconnect (%s)", connection_id, exc.code)
        return await _failed(db, connection_id, now=now, sentence=exc.message)
    except ProviderUnavailable as exc:
        logger.warning("connection %s: transactions unavailable (%s)", connection_id, exc.code)
        return await _failed(db, connection_id, now=now, sentence=exc.message)
    except ProviderError as exc:
        logger.warning("connection %s: transactions refused (%s)", connection_id, exc.code)
        return await _failed(db, connection_id, now=now, sentence=exc.message)
    except SecretUnreadable:
        logger.warning("connection %s: the stored credential does not decrypt", connection_id)
        return await _failed(db, connection_id, now=now, sentence=UNREADABLE)
    except Exception as exc:
        # The class name only: the text of an unexpected exception can quote a token, a request
        # or a transaction.
        logger.error(
            "connection %s: the transaction read failed (%s)", connection_id, type(exc).__name__
        )
        return await _failed(db, connection_id, now=now, sentence=UNEXPECTED)


async def _failed(
    db: AsyncSession, connection_id: int, *, now: datetime, sentence: str, no_feed: bool = False
) -> dict:
    """Undo whatever the update had stored, then note the attempt and its sentence on the feed
    row (created `waiting` on a first failure). A no-feed answer sets `none` only for a feed
    that never stored an update (no cursor); one that did keeps its status and says it stopped.
    The cursor and the last stored read stay as they were."""
    try:
        await db.rollback()
        stream = await db.get(BankTransactionFeed, connection_id, populate_existing=True)
        if stream is None:
            stream = BankTransactionFeed(connection_id=connection_id, status="waiting")
            db.add(stream)
        if no_feed:
            if stream.cursor is None:
                stream.status = "none"
            else:
                sentence = STOPPED_SHARING
        stream.attempt_at = now
        stream.detail = sentence
        await db.commit()
    except Exception as exc:
        # Noting the failure failed too (the database went away): the run still goes on, and
        # the next read tries both again.
        logger.error(
            "connection %s: the transaction read's failure could not be noted (%s)",
            connection_id,
            type(exc).__name__,
        )
        try:
            await db.rollback()
        except Exception:
            pass
    return _result(connection_id, error=sentence)


async def apply_update(
    db: AsyncSession, connection: Connection, found: TransactionsUpdate, *, now: datetime
) -> tuple[int, int, int]:
    """Store one update for one login (spec §5.2 steps 1 to 5) and answer (added, changed,
    removed): rows inserted, rows whose provider fields differed, rows deleted. Never commits:
    the caller owns the transaction.

    In bulk: the login's existing rows for the update's ids are loaded in a few chunked
    queries, then inserted, updated and deleted a chunk at a time, never a statement per
    transaction (a first update can hold two years of history)."""
    # 1. The login's external accounts, gone ones included: an account the provider stopped
    # listing keeps the transactions it had.
    accounts = dict(
        (
            await db.execute(
                select(ConnectionAccount.external_id, ConnectionAccount.id).where(
                    ConnectionAccount.connection_id == connection.id
                )
            )
        )
        .tuples()
        .all()
    )
    account_ids = list(accounts.values())

    # 2. Posted entries only, keyed as stored. An entry sent twice in one update (added on one
    # page, modified on a later one) is kept as last said.
    posted: dict[tuple[int, str], dict[str, Any]] = {}
    pending = dropped = 0
    for item in (*found.added, *found.modified):
        if item.pending:
            pending += 1  # it changes and vanishes; a row with its id, if any, is left
            continue
        account_id = accounts.get(item.account_external_id)
        if account_id is None:
            dropped += 1  # an account this login does not list
            continue
        posted[(account_id, item.external_id)] = _fields(item)

    existing: dict[tuple[int, str], tuple] = {}
    external_ids = sorted({external_id for _, external_id in posted})
    for chunk in _chunks(external_ids):
        rows = await db.execute(
            select(
                BankTransaction.connection_account_id,
                BankTransaction.external_id,
                BankTransaction.id,
                *(getattr(BankTransaction, name) for name in PROVIDER_FIELDS),
            ).where(
                BankTransaction.connection_account_id.in_(account_ids),
                BankTransaction.external_id.in_(chunk),
            )
        )
        for account_id, external_id, row_id, *values in rows.tuples():
            existing[(account_id, external_id)] = (row_id, *values)

    inserts: list[dict[str, Any]] = []
    updates: list[dict[str, Any]] = []
    for (account_id, external_id), fields in posted.items():
        row = existing.get((account_id, external_id))
        if row is None:
            inserts.append(
                {
                    "connection_account_id": account_id,
                    "external_id": external_id,
                    "created_at": now,
                    "updated_at": now,
                    **fields,
                }
            )
        elif any(fields[name] != row[1 + n] for n, name in enumerate(PROVIDER_FIELDS)):
            # The decision columns are not in this dict, so the reader's choice stands.
            updates.append({"id": row[0], "updated_at": now, **fields})
    for chunk in _chunks(inserts):
        await db.execute(insert(BankTransaction), list(chunk))
    for chunk in _chunks(updates):
        # By primary key, as one executemany per chunk.
        await db.execute(update(BankTransaction), list(chunk))

    # 3. Removed: only under this login's accounts (an id is Plaid's per login, and another
    # login's row that happens to share it is not this one).
    removed = 0
    if account_ids:
        for chunk in _chunks(sorted(set(found.removed))):
            gone = await db.execute(
                delete(BankTransaction).where(
                    BankTransaction.connection_account_id.in_(account_ids),
                    BankTransaction.external_id.in_(chunk),
                )
            )
            removed += gone.rowcount or 0

    # 4. A list row, with its suggestion, for each detailed code the list has not met.
    await _list_new_codes(db, posted.values(), now=now)

    # 5. How far this login has been read.
    progress = {
        "cursor": found.cursor,
        "status": found.status,
        "read_at": now,
        "attempt_at": now,
        "detail": None,
    }
    await db.execute(
        pg_insert(BankTransactionFeed)
        .values(connection_id=connection.id, **progress)
        .on_conflict_do_update(index_elements=["connection_id"], set_=progress)
    )
    await db.flush()
    logger.info(
        "connection %s: transactions stored (%d added, %d changed, %d removed, %d pending, "
        "%d dropped, %d skipped)",
        connection.id,
        len(inserts),
        len(updates),
        removed,
        pending,
        dropped,
        found.skipped,
    )
    return len(inserts), len(updates), removed


async def _list_new_codes(db: AsyncSession, stored: Any, *, now: datetime) -> None:
    codes: dict[str, str | None] = {}
    for fields in stored:
        detailed = fields["pfc_detailed"]
        if detailed and detailed not in codes:
            codes[detailed] = fields["pfc_primary"]
    if not codes:
        return
    known = set(
        (
            await db.execute(
                select(SpendingCategoryMap.pfc).where(SpendingCategoryMap.pfc.in_(list(codes)))
            )
        ).scalars()
    )
    new = {pfc: primary for pfc, primary in codes.items() if pfc not in known}
    if not new:
        return
    # The reader's active categories in their order: a retired one is never suggested.
    categories = list(
        (
            await db.execute(
                select(SpendingCategory.id, SpendingCategory.name)
                .where(SpendingCategory.is_active.is_(True))
                .order_by(SpendingCategory.sort_order, SpendingCategory.id)
            )
        ).tuples()
    )
    rows = []
    for pfc, primary in sorted(new.items()):
        target, category_id = suggest.suggest(primary, pfc, categories)
        rows.append(
            {
                "pfc": pfc,
                "primary": primary or NO_PRIMARY,
                "target": target,
                "category_id": category_id,
                "chosen_by": "suggested",
                "updated_at": now,
            }
        )
    # A row already there is never overwritten, even one the reader set to "ask me".
    await db.execute(
        pg_insert(SpendingCategoryMap).values(rows).on_conflict_do_nothing(index_elements=["pfc"])
    )


async def rearm_feed(db: AsyncSession, connection_id: int) -> None:
    """After a reconnect: a login set aside as not sharing transactions is asked again at the
    next read (spec §5.2). A feed in any other status, or none at all, is left as it is. Never
    commits."""
    stream = await db.get(BankTransactionFeed, connection_id, populate_existing=True)
    if stream is not None and stream.status == "none":
        stream.status = "waiting"
        stream.detail = None
        await db.flush()
