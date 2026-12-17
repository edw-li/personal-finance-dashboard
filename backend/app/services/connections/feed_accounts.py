"""Which external accounts' transactions count as spending (2026-12-17 spending from
transactions spec §6.1).

By default a card counts, and a depository account counts only when its subtype is one whose
traffic is spending: a savings account's movements are almost all transfers, and its interest
is not spending. Everything else (investment, loan, other) does not. The reader's row in
`spending_feed_accounts` overrides the default either way; no row means the default.

Nothing here commits: every caller owns its transaction.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ConnectionAccount, SpendingFeedAccount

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


async def counting_by_account(db: AsyncSession) -> dict[int, bool]:
    """Whether each external account counts, for EVERY connection_accounts row: one the
    provider no longer lists, or under a removed login, still has stored transactions that
    need placing, and keeps counting as it did."""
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
        account_id: default_counts(kind, subtype) if override is None else override
        for account_id, kind, subtype, override in rows.tuples()
    }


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
