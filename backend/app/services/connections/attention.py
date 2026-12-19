"""What on the Connections page needs the reader (2026-12-17 account connections spec §13.1).

One list, built once, said in three places: Data health's `connections` check, the notice at
the top of the Connections page (the overview's `attention`), and the count beside the page in
the sidebar (GET /connections/attention). Built in one place so the three cannot disagree.

One sentence per login, the most pressing first: one that needs signing in again or could not
be read, one whose newest successful read is older than CONNECTION_STALE_HOURS (counted from
when it was linked if it was never read), and one whose consent ends within
CONSENT_WARN_DAYS. A removed login never appears: it is kept only as the record of a spent
Plaid slot.

Then, for a working Plaid login of this server's environment with an account that counts as
spending, one sentence when its transactions could not be read and have not been for more than
FEED_STALE_HOURS (2026-12-17 spending-from-transactions spec §9.7). A login that does not share
transactions says nothing: the Connections page's Spending card says so. A login that already
warns for itself is not pulled until it is mended, and its own sentence says why.

Two more that no login's own state shows: an external account that fills a dashboard account
and that its (working) login has stopped listing, so the row has quietly gone back to being
carried; and a newest read that did not finish, which leaves every login looking as it did the
day before.

And for an account split by ESPP shares (spec §8.5) on a working login, the three things only
the reader can mend: the ESPP ticker is not set (nothing says which stock to count), no
reading of the last three days counted the shares (the two rows are then carried, not read;
one day's count that failed is not yet worth saying), or the reader's unsold lots hold more
shares than the account does (usually a lot sold and not marked sold).

And for an account split by a holding (spec §8.6) on a working login, one sentence when no
reading of the last three days can be divided by its symbol. It names the cash as well as
the holdings when the split takes what is borrowed out of the holding's row: a reading
without its cash is then one that cannot be divided.

And for each link that keeps Portfolio accounts up to date (2026-12-18 portfolio positions
spec §6.6), of a login that is not removed: one that is paused (and then nothing else about
it: it writes nothing until it is reviewed), one whose last read could not be applied, and one
with holdings that need a ticker to be shown as before they have a row. A holding left off the
page needs nothing.

With no logins there is nothing to say, whatever the last run recorded.
"""

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import (
    BankTransactionFeed,
    Connection,
    ConnectionAccount,
    PortfolioLink,
    PortfolioLinkPosition,
)
from app.services.clock import PRODUCT_TIMEZONE
from app.services.connections.feed_accounts import counting_by_account
from app.services.connections.holding_preview import dividable_since
from app.services.connections.mapping import split_by_shares
from app.services.connections.proposal import SHORT
from app.services.connections.runs import read_last_run
from app.services.connections.share_counts import newest_share_counts
from app.services.employer_ticker import read_employer_ticker

# The job reads daily, so three days without a read is two missed runs and a third under way;
# consent is said two weeks out.
CONNECTION_STALE_HOURS = 72
CONSENT_WARN_DAYS = 14
# The same three days for a login's transactions, counted from their last stored read.
FEED_STALE_HOURS = 72
# A split by shares with no counted reading for this many days is said (today is the first).
SHARE_COUNT_GRACE_DAYS = 3


async def attention_sentences(db: AsyncSession, *, now: datetime) -> list[str]:
    """Each thing that needs the reader, as a sentence without its full stop. Empty when
    nothing does, and when there are no logins."""
    logins = list(
        (
            await db.execute(
                select(Connection).where(Connection.status != "removed").order_by(Connection.id)
            )
        ).scalars()
    )
    if not logins:
        return []
    stale_before = now - timedelta(hours=CONNECTION_STALE_HOURS)
    zone = ZoneInfo(PRODUCT_TIMEZONE)
    sentences = []
    for login in logins:
        name = login.institution_name
        last = login.last_synced_at
        if login.status == "needs_reconnect":
            sentences.append(f"{name} needs you to sign in again")
        elif login.status == "error":
            sentences.append(f"{name} could not be read")
        elif (last or login.created_at) < stale_before:
            sentences.append(
                f"{name} was last read {int((now - last).total_seconds() // 86400)} days ago"
                if last is not None
                else f"{name} has not been read since it was linked"
            )
        elif login.consent_expires_at is not None and login.consent_expires_at <= now + timedelta(
            days=CONSENT_WARN_DAYS
        ):
            ends = login.consent_expires_at.astimezone(zone)
            sentences.append(
                f"{name}'s consent ends {ends:%b} {ends.day}; sign in again to renew it"
            )
    sentences += await _transaction_sentences(db, logins, now=now)
    gone = await db.execute(
        select(Connection.institution_name, ConnectionAccount.name)
        .join(Connection, Connection.id == ConnectionAccount.connection_id)
        .where(
            Connection.status == "active",
            ConnectionAccount.is_gone.is_(True),
            ConnectionAccount.mapping_mode.in_(("direct", "split")),
        )
        .order_by(Connection.id, ConnectionAccount.id)
    )
    sentences += [
        f"{institution} no longer lists {name}, which fills a dashboard account"
        for institution, name in gone
    ]
    sentences += await _share_split_sentences(db, today=now.astimezone(zone).date())
    sentences += await _holding_split_sentences(db, today=now.astimezone(zone).date())
    sentences += await _portfolio_link_sentences(db)
    last_run = await read_last_run(db)
    if last_run is not None and last_run.get("error"):
        sentences.append("The last read did not finish")
    return sentences


async def _share_split_sentences(db: AsyncSession, *, today: date) -> list[str]:
    """What only the reader can mend about each account split by ESPP shares, on a login that
    is working and still lists it (one that is not has its own sentence above)."""
    rows = (
        await db.execute(
            select(ConnectionAccount.id, ConnectionAccount.name, Connection.institution_name)
            .join(Connection, Connection.id == ConnectionAccount.connection_id)
            .where(
                Connection.status == "active",
                ConnectionAccount.is_gone.is_(False),
                split_by_shares(),
            )
            .order_by(Connection.id, ConnectionAccount.id)
        )
    ).all()
    if not rows:
        return []
    ticker = await read_employer_ticker(db)
    if ticker is None:
        return [
            f"Set the ESPP ticker in Settings: {name} at {institution} is split by that "
            "stock's shares"
            for _, name, institution in rows
        ]
    # The newest counted reading of the last few days: the job reads daily, so one count the
    # provider failed to answer is tomorrow's to fix, not the reader's.
    since = today - timedelta(days=SHARE_COUNT_GRACE_DAYS - 1)
    counts = await newest_share_counts(db, [row_id for row_id, _, _ in rows], ticker, since=since)
    sentences = []
    for row_id, name, institution in rows:
        count = counts.get(row_id)
        if count is None:
            sentences.append(
                f"{institution} has not reported the shares in {name}, so its total cannot "
                "be split by ESPP shares"
            )
        elif count.division.short:
            sentences.append(SHORT.format(institution=institution))
    return sentences


async def _holding_split_sentences(db: AsyncSession, *, today: date) -> list[str]:
    """Each account split by a holding (spec §8.6), on a login that is working and still lists
    it, with no reading of the last three days that the split can divide: its two rows are
    then carried, not read. One day's holdings that failed is not yet worth saying."""
    rows = (
        await db.execute(
            select(
                ConnectionAccount.id,
                ConnectionAccount.name,
                ConnectionAccount.holding_symbol,
                ConnectionAccount.holding_less_loan,
                Connection.institution_name,
            )
            .join(Connection, Connection.id == ConnectionAccount.connection_id)
            .where(
                Connection.status == "active",
                ConnectionAccount.is_gone.is_(False),
                ConnectionAccount.mapping_mode == "split",
                ConnectionAccount.holding_symbol.is_not(None),
            )
            .order_by(Connection.id, ConnectionAccount.id)
        )
    ).all()
    if not rows:
        return []
    since = today - timedelta(days=SHARE_COUNT_GRACE_DAYS - 1)
    divided = await dividable_since(
        db, {row_id: (symbol, less_loan) for row_id, _, symbol, less_loan, _ in rows}, since
    )
    return [
        f"{institution} has not reported the holdings{' and cash' if less_loan else ''} in "
        f"{name}, so its total cannot be split by {symbol}"
        for row_id, name, symbol, less_loan, institution in rows
        if row_id not in divided
    ]


async def _portfolio_link_sentences(db: AsyncSession) -> list[str]:
    """What only the reader can mend about each link to Portfolio of a login not removed."""
    choosing = (
        select(func.count(PortfolioLinkPosition.id))
        .where(
            PortfolioLinkPosition.link_id == PortfolioLink.id,
            PortfolioLinkPosition.needs_choice.is_(True),
            PortfolioLinkPosition.left_off.is_(False),
        )
        .scalar_subquery()
    )
    rows = await db.execute(
        select(
            PortfolioLink.account,
            PortfolioLink.status,
            PortfolioLink.paused_reason,
            PortfolioLink.problem,
            choosing,
        )
        .join(ConnectionAccount, ConnectionAccount.id == PortfolioLink.connection_account_id)
        .join(Connection, Connection.id == ConnectionAccount.connection_id)
        .where(Connection.status != "removed")
        .order_by(PortfolioLink.id)
    )
    sentences = []
    for account, status, reason, problem, waiting in rows.tuples():
        if status == "paused":
            # The list's sentences carry no full stop of their own: the reason's is dropped.
            said = (reason or "").strip().removesuffix(".")
            sentences.append(
                f"{account} is no longer kept up to date: {said}"
                if said
                else f"{account} is no longer kept up to date"
            )
            continue
        if problem is not None:
            sentences.append(f"{account}: the last read could not be applied to Portfolio")
        if waiting:
            sentences.append(
                f"1 holding in {account} needs a ticker to be shown as"
                if waiting == 1
                else f"{waiting} holdings in {account} need a ticker to be shown as"
            )
    return sentences


async def _transaction_sentences(
    db: AsyncSession, logins: list[Connection], *, now: datetime
) -> list[str]:
    candidates = {
        login.id: login
        for login in logins
        if login.provider == "plaid"
        and login.status == "active"
        and login.environment == settings.resolved_plaid_env
    }
    if not candidates:
        return []
    feeds = {
        row.connection_id: row
        for row in (
            await db.execute(
                select(BankTransactionFeed).where(
                    BankTransactionFeed.connection_id.in_(list(candidates)),
                    BankTransactionFeed.detail.is_not(None),
                    BankTransactionFeed.status != "none",
                )
            )
        ).scalars()
    }
    if not feeds:
        return []
    counting = await counting_by_account(db)
    with_counting = {
        connection_id
        for account_id, connection_id in (
            await db.execute(
                select(ConnectionAccount.id, ConnectionAccount.connection_id).where(
                    ConnectionAccount.connection_id.in_(list(feeds))
                )
            )
        ).tuples()
        if counting.get(account_id, False)
    }
    stale_before = now - timedelta(hours=FEED_STALE_HOURS)
    sentences = []
    for connection_id, login in candidates.items():
        stream = feeds.get(connection_id)
        if stream is None or connection_id not in with_counting:
            continue
        name = login.institution_name
        if stream.read_at is None:
            sentences.append(f"{name}'s transactions have not been read since it was linked")
        elif stream.read_at < stale_before:
            days = int((now - stream.read_at).total_seconds() // 86400)
            sentences.append(f"{name}'s transactions were last read {days} days ago")
    return sentences
