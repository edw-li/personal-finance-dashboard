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

With no logins there is nothing to say, whatever the last run recorded.
"""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import BankTransactionFeed, Connection, ConnectionAccount
from app.services.clock import PRODUCT_TIMEZONE
from app.services.connections.feed_accounts import counting_by_account
from app.services.connections.runs import read_last_run

# The job reads daily, so three days without a read is two missed runs and a third under way;
# consent is said two weeks out.
CONNECTION_STALE_HOURS = 72
CONSENT_WARN_DAYS = 14
# The same three days for a login's transactions, counted from their last stored read.
FEED_STALE_HOURS = 72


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
    last_run = await read_last_run(db)
    if last_run is not None and last_run.get("error"):
        sentences.append("The last read did not finish")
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
