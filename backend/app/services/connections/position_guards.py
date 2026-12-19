"""What keeps the rest of the books from fighting a brokerage link (2026-12-18 portfolio
positions spec §6.5, §6.6).

A link owns its Portfolio accounts' `source = 'sync'` rows. The ledger API, the importer, the
dividend ingest and a restore each ask one question of the links here:

- linked_labels: the Portfolio account labels any link names, paused or not. The importer
  leaves those accounts alone.
- stand_in_pairs: the (security, Portfolio account) of every holding shown as another ticker.
  The dividend ingest records no dividends on those: the fund a stand-in tracks pays none into
  the plan it stands in for.
- release_orphans: a sync row no link accounts for becomes a typed row, so a removed link, a
  removed login or a restore never leaves a row nobody can edit.
- pause_links: every active link stops writing until its preview is confirmed again (after a
  restore, RESTORED says why).
- forget_rows_from_before: after a restore, a link forgets the typed rows it took over that
  the restored ledger holds again as typed rows.

Links name Portfolio accounts by label and securities by ticker (models/positions.py), so the
names are resolved here, when used. Nothing here commits: every caller owns its transaction.
"""

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    PortfolioAccount,
    PortfolioLink,
    PortfolioLinkChange,
    PortfolioLinkPosition,
    PositionTransaction,
    Security,
)

RESTORED = "The books were restored from a snapshot. Review this link to start it again."


async def linked_labels(db: AsyncSession) -> set[str]:
    """Every Portfolio account label a link names, whatever the link's status."""
    rows = await db.execute(select(PortfolioLink.account, PortfolioLink.rest_account))
    return {label for pair in rows for label in pair if label is not None}


async def stand_in_pairs(db: AsyncSession) -> set[tuple[int, int]]:
    """(security_id, portfolio_account_id) of every position shown as a ticker other than its
    own symbol. The position's part lives in the link's `rest_account` when it is the rest of
    the employer's stock, or any other holding of an awards link (spec §5.2, §5.4); in its
    `account` otherwise. A pair whose security or Portfolio account does not exist is skipped:
    it has no row to record a dividend on."""
    rows = await db.execute(
        select(
            PortfolioLinkPosition.part,
            PortfolioLinkPosition.shown_as,
            PortfolioLink.account,
            PortfolioLink.rest_account,
        )
        .join(PortfolioLink, PortfolioLink.id == PortfolioLinkPosition.link_id)
        .where(
            PortfolioLinkPosition.shown_as.is_not(None),
            PortfolioLinkPosition.shown_as != PortfolioLinkPosition.symbol,
        )
    )
    wanted: set[tuple[str, str]] = set()
    for part, shown_as, account, rest_account in rows:
        in_rest = rest_account is not None and part in ("rest", "all")
        wanted.add((shown_as, rest_account if in_rest else account))
    if not wanted:
        return set()
    securities = {
        ticker: security_id
        for ticker, security_id in await db.execute(
            select(Security.ticker, Security.id).where(
                Security.ticker.in_({ticker for ticker, _ in wanted})
            )
        )
    }
    accounts = {
        label: account_id
        for label, account_id in await db.execute(
            select(PortfolioAccount.label, PortfolioAccount.id).where(
                PortfolioAccount.label.in_({label for _, label in wanted})
            )
        )
    }
    return {
        (securities[ticker], accounts[label])
        for ticker, label in wanted
        if ticker in securities and label in accounts
    }


async def release_orphans(db: AsyncSession) -> int:
    """Every sync row whose Portfolio account no link names becomes a typed row (`ui`).
    Answers how many rows changed."""
    named = select(PortfolioAccount.id).where(PortfolioAccount.label.in_(await linked_labels(db)))
    result = await db.execute(
        update(PositionTransaction)
        .where(
            PositionTransaction.source == "sync",
            PositionTransaction.portfolio_account_id.not_in(named),
        )
        .values(source="ui")
        .execution_options(synchronize_session=False)
    )
    return result.rowcount


async def forget_rows_from_before(db: AsyncSession) -> int:
    """After a restore: each link forgets the rows from before (`portfolio_links.before`) that
    the restored ledger holds again as typed rows. Decided holding by holding (a ticker in a
    Portfolio account): one the ledger has a typed row for and no sync row is back as it was
    typed, from before the link took it over. Kept, a re-review would add those rows to
    `before` a second time and an unlink with restore would put them back twice.

    The rows of every other holding are kept, since nothing else has them: one the ledger has
    a sync row for (the link's own, written after it took the typed rows over) and one it has
    no row for at all (typed rows that went as no longer held). Answers how many links forgot
    any."""
    links = [
        link
        for link in (
            await db.execute(select(PortfolioLink).where(PortfolioLink.before.is_not(None)))
        ).scalars()
        if link.before
    ]
    if not links:
        return 0
    held = (
        await db.execute(
            select(PortfolioAccount.label, Security.ticker, PositionTransaction.source == "sync")
            .select_from(PositionTransaction)
            .join(PortfolioAccount, PortfolioAccount.id == PositionTransaction.portfolio_account_id)
            .join(Security, Security.id == PositionTransaction.security_id)
            .distinct()
        )
    ).all()
    synced = {(label, ticker) for label, ticker, sync in held if sync}
    again = {(label, ticker) for label, ticker, sync in held if not sync} - synced
    forgot = 0
    for link in links:
        kept = [entry for entry in link.before if (entry["account"], entry["ticker"]) not in again]
        if len(kept) != len(link.before):
            link.before = kept or None
            forgot += 1
    await db.flush()
    return forgot


async def pause_links(db: AsyncSession, reason: str) -> int:
    """Pause every active link with `reason`, recording one `paused` line for each. A link
    already paused keeps the reason it was paused with. Answers how many were paused."""
    links = list(
        (await db.execute(select(PortfolioLink).where(PortfolioLink.status == "active"))).scalars()
    )
    for link in links:
        link.status = "paused"
        link.paused_reason = reason
        db.add(
            PortfolioLinkChange(link_id=link.id, account=link.account, kind="paused", text=reason)
        )
    await db.flush()
    return len(links)
