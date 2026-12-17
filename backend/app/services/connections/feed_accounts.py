"""Which external accounts' transactions count as spending (2026-12-17 spending from
transactions spec §6.1).

By default a card counts, and a depository account counts only when its subtype is one whose
traffic is spending: a savings account's movements are almost all transfers, and its interest
is not spending. Everything else (investment, loan, other) does not. The reader's row in
`spending_feed_accounts` overrides the default either way; no row means the default.

Money is counted once (spec §3.10, §6.1). One real account can be reached through two logins:
a joint account under both partners' logins, or a bank linked again after its login was
removed (the removed login's stored transactions keep counting, §5.2). Each login stores its
own copy of every transaction, so by default only one of them counts: the others *stand
behind* it and count only for the days before its stored transactions begin (`fills_before`),
where they are the only record. The reader's own word on an account still wins either way.

Nothing here commits: every caller owns its transaction.
"""

from datetime import date

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BankTransaction, Connection, ConnectionAccount, SpendingFeedAccount
from app.services.connections.store import _of_this_environment

COUNTING_SUBTYPES = frozenset({"checking", "cash management", "prepaid", "paypal"})


def default_counts(kind: str | None, subtype: str | None) -> bool:
    """Whether an account of this provider type counts as spending when the reader has not
    said. Providers are not consistent about case, so neither is this."""
    kind = (kind or "").lower()
    if kind == "credit":
        return True
    if kind == "depository":
        return (subtype or "").lower() in COUNTING_SUBTYPES
    return False


def _same_account_key(
    institution_id: str | None, kind: str | None, subtype: str | None, mask: str | None
) -> tuple[str, str, str, str] | None:
    """What two external accounts must share to be one real account: the institution, the
    type and the last digits. Without an institution id or a mask nothing can be said, and
    such an account is never matched."""
    mask = (mask or "").strip()
    if not institution_id or not mask:
        return None
    return (institution_id, (kind or "").lower(), (subtype or "").lower(), mask)


async def _same_account_groups(db: AsyncSession) -> list[list[int]]:
    """Sets of external accounts that are one real account seen through different Plaid
    logins of this environment, each in the order they count: a live login's before a
    removed login's, then the login linked first. Only sets of two or more are returned.

    Two accounts under ONE login are two accounts whatever they share, so a login adds at
    most one member to a set (its first)."""
    rows = (
        await db.execute(
            select(
                ConnectionAccount.id,
                ConnectionAccount.connection_id,
                Connection.status,
                Connection.institution_id,
                ConnectionAccount.kind,
                ConnectionAccount.subtype,
                ConnectionAccount.mask,
            )
            .join(Connection, Connection.id == ConnectionAccount.connection_id)
            .where(Connection.provider == "plaid", _of_this_environment())
        )
    ).tuples()
    ranked = sorted(rows, key=lambda row: (row[2] == "removed", row[1], row[0]))
    sets: dict[tuple[str, str, str, str], list[tuple[int, int]]] = {}
    for account_id, connection_id, _status, institution_id, kind, subtype, mask in ranked:
        key = _same_account_key(institution_id, kind, subtype, mask)
        if key is None:
            continue
        members = sets.setdefault(key, [])
        if all(connection_id != other for _, other in members):
            members.append((account_id, connection_id))
    return [
        [account_id for account_id, _ in members] for members in sets.values() if len(members) > 1
    ]


async def standing_behind(db: AsyncSession) -> dict[int, int]:
    """Every external account that is the same real account as one counted before it, mapped
    to that first one. An account in no such set is not a key here."""
    return {
        account_id: members[0]
        for members in await _same_account_groups(db)
        for account_id in members[1:]
    }


async def counting_by_account(db: AsyncSession) -> dict[int, bool]:
    """Whether each external account counts, for EVERY connection_accounts row: one the
    provider no longer lists, or under a removed login, still has stored transactions that
    need placing, and keeps counting as it did. An account standing behind another does not
    count by default (`fills_before` says for which days it still does); the reader's word
    wins."""
    behind = await standing_behind(db)
    rows = await db.execute(
        select(
            ConnectionAccount.id,
            ConnectionAccount.kind,
            ConnectionAccount.subtype,
            SpendingFeedAccount.counts,
        ).outerjoin(
            SpendingFeedAccount,
            SpendingFeedAccount.connection_account_id == ConnectionAccount.id,
        )
    )
    return {
        account_id: (
            (default_counts(kind, subtype) and account_id not in behind)
            if override is None
            else override
        )
        for account_id, kind, subtype, override in rows.tuples()
    }


async def fills_before(db: AsyncSession) -> dict[int, date | None]:
    """For each account that stands behind another by default: the day before which its own
    stored transactions still count, because none of the accounts ahead of it has anything
    stored that early. None means none of them has stored anything yet, so all of its
    transactions count for now.

    An account is a key here only when the reader has said nothing about it, its type counts,
    and no account ahead of it was switched off by the reader (a real account the reader does
    not want counted is not counted through another login either). One the reader switched on
    counts in full and one switched off not at all: neither is a key."""
    groups = await _same_account_groups(db)
    if not groups:
        return {}
    members = [account_id for group in groups for account_id in group]
    facts = {
        account_id: (kind, subtype, override)
        for account_id, kind, subtype, override in (
            await db.execute(
                select(
                    ConnectionAccount.id,
                    ConnectionAccount.kind,
                    ConnectionAccount.subtype,
                    SpendingFeedAccount.counts,
                )
                .outerjoin(
                    SpendingFeedAccount,
                    SpendingFeedAccount.connection_account_id == ConnectionAccount.id,
                )
                .where(ConnectionAccount.id.in_(members))
            )
        ).tuples()
    }
    oldest = dict(
        (
            await db.execute(
                select(BankTransaction.connection_account_id, func.min(BankTransaction.spent_on))
                .where(BankTransaction.connection_account_id.in_(members))
                .group_by(BankTransaction.connection_account_id)
            )
        )
        .tuples()
        .all()
    )
    out: dict[int, date | None] = {}
    for group in groups:
        reach: date | None = None  # the earliest day an account ahead has anything stored
        switched_off = False
        for position, account_id in enumerate(group):
            kind, subtype, override = facts[account_id]
            if position and override is None and default_counts(kind, subtype) and not switched_off:
                out[account_id] = reach
            switched_off = switched_off or override is False
            began = oldest.get(account_id)
            if began is not None and (reach is None or began < reach):
                reach = began
    return out


async def set_counts(db: AsyncSession, connection_account_id: int, counts: bool | None) -> None:
    """Record the reader's word for one account; None takes it back to the type's default.
    A word equal to the default is kept as said: the reader chose it."""
    row = await db.get(SpendingFeedAccount, connection_account_id)
    if counts is None:
        if row is not None:
            await db.delete(row)
    elif row is None:
        db.add(SpendingFeedAccount(connection_account_id=connection_account_id, counts=counts))
    else:
        row.counts = counts
    await db.flush()
