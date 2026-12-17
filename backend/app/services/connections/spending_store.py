"""The database side of placing and of the month's spending proposal (2026-12-17 spending from
transactions spec §6, §7, §7.1, §7.2).

placing.py and spending_proposal.py decide; this module gathers what they decide from: the
reader's rules and category list, which categories and people still exist, whether each
external account counts, whose login each account hangs from, the month's stored
transactions, and one fact per live login. The recorder, the month route and the transactions
list all read through it, so what the job writes, what the wizard fills and what the list shows
cannot differ.

Which logins are live and of this server's environment is store.py's rule, not a second one.
Two of its halves are used apart here: a login that is removed keeps counting for the
transactions it already holds (a month already worked out stays explainable, §5.2), but a
login of the other Plaid environment never reaches the books (§3.7). Its rows are left out
where every stored row is read (`placed_month`, `placed_all`), so the month's figures, the
transactions list and the Connections card all leave them out by the same one rule.

A reference to a category or a person that no longer exists is read as absent (placing.py), so
a row the start-of-read prune has not reached yet places as it will once pruned. Read-only:
nothing here writes or commits.
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    BankTransaction,
    BankTransactionFeed,
    Connection,
    ConnectionAccount,
    MonthlyCashflow,
    MonthlySpending,
    MonthReview,
    Person,
    SpendingCategory,
    SpendingCategoryMap,
    SpendingRule,
    SpendingSyncMonth,
)
from app.services import clock
from app.services.connections.feed_accounts import counting_by_account, fills_before
from app.services.connections.placing import MapRow, Placement, Rule, Txn, place
from app.services.connections.spending_ownership import taken_over
from app.services.connections.spending_proposal import FeedFact, SpendingProposal, build_proposal
from app.services.connections.store import _login_is_read, _of_this_environment
from app.services.money import require_first_of_month

ZERO = Decimal("0")


@dataclass(frozen=True)
class PlacingContext:
    rules: tuple[Rule, ...]
    category_map: Mapping[str, MapRow]
    categories: frozenset[int]  # every category id that exists
    category_order: tuple[int, ...]  # all categories, in the reader's order
    people: frozenset[int]
    counts: Mapping[int, bool]  # connection_account_id -> counts
    owners: Mapping[int, int | None]  # connection_account_id -> the login's person
    # An account standing behind the same real account under another login -> the day before
    # which its own transactions still count (None: all of them, for now). feed_accounts.py.
    fills: Mapping[int, date | None] = field(default_factory=dict)


@dataclass(frozen=True)
class StoredSpending:
    """What the month's books hold."""

    amounts: Mapping[int, Decimal]  # category_id -> stored amount
    take_home: Decimal | None  # None with no cashflow row
    take_home_by_person: Mapping[int, Decimal]


@dataclass(frozen=True)
class MonthSpending:
    proposal: SpendingProposal
    stored: StoredSpending
    recorded_automatically: bool
    recorded_on: date | None  # the product day of the marker's recorded_at
    differs: int


async def load_context(db: AsyncSession) -> PlacingContext:
    """Everything `place` needs besides the transaction itself, read once for any number of
    transactions."""
    rules = tuple(
        Rule(
            id=row.id,
            match=row.match,
            pattern=row.pattern,
            target=row.target,
            category_id=row.category_id,
            person_id=row.person_id,
        )
        for row in (await db.execute(select(SpendingRule).order_by(SpendingRule.id))).scalars()
    )
    category_map = {
        row.pfc: MapRow(target=row.target, category_id=row.category_id, chosen_by=row.chosen_by)
        for row in (await db.execute(select(SpendingCategoryMap))).scalars()
    }
    order = tuple(
        (
            await db.execute(
                select(SpendingCategory.id).order_by(
                    SpendingCategory.sort_order, SpendingCategory.id
                )
            )
        ).scalars()
    )
    people = frozenset((await db.execute(select(Person.id))).scalars())
    owners = dict(
        (
            await db.execute(
                select(ConnectionAccount.id, Connection.person_id).join(
                    Connection, Connection.id == ConnectionAccount.connection_id
                )
            )
        )
        .tuples()
        .all()
    )
    return PlacingContext(
        rules=rules,
        category_map=category_map,
        categories=frozenset(order),
        category_order=order,
        people=people,
        counts=await counting_by_account(db),
        owners=owners,
        fills=await fills_before(db),
    )


def as_txn(row: BankTransaction) -> Txn:
    return Txn(
        id=row.id,
        connection_account_id=row.connection_account_id,
        spent_on=row.spent_on,
        amount=row.amount,
        currency=row.currency,
        description=row.description,
        merchant=row.merchant,
        pfc_primary=row.pfc_primary,
        pfc_detailed=row.pfc_detailed,
        decision=row.decision,
        decision_category_id=row.decision_category_id,
        decision_person_id=row.decision_person_id,
    )


def place_row(ctx: PlacingContext, row: BankTransaction) -> Placement:
    """Where a stored transaction goes. One added by hand has no account: it always counts
    and has no login to lend take-home a person."""
    account_id = row.connection_account_id
    return place(
        as_txn(row),
        counts=True if account_id is None else _counts_on(ctx, account_id, row.spent_on),
        owner_person_id=None if account_id is None else ctx.owners.get(account_id),
        rules=ctx.rules,
        category_map=ctx.category_map,
        categories=ctx.categories,
        people=ctx.people,
    )


def _counts_on(ctx: PlacingContext, account_id: int, day: date) -> bool:
    """Whether a transaction of this account on this day counts. Every stored row's account
    exists (the foreign key cascades), so the fallback is never read; were it, not counting is
    the side that cannot inflate a month. An account standing behind the same real account
    under another login counts only for the days before that one's record begins."""
    if ctx.counts.get(account_id, False):
        return True
    if account_id not in ctx.fills:
        return False
    before = ctx.fills[account_id]
    return before is None or day < before


def _next_month(month: date) -> date:
    return (month.replace(day=28) + timedelta(days=4)).replace(day=1)


def _of_these_books():
    """Stored rows that may reach these books: one added by hand, or one under a login of this
    environment (store.py's test), removed or not. A row under a Plaid login of the other
    environment is never read, listed or counted (spec §3.7)."""
    return BankTransaction.connection_account_id.is_(
        None
    ) | BankTransaction.connection_account_id.in_(
        select(ConnectionAccount.id)
        .join(Connection, Connection.id == ConnectionAccount.connection_id)
        .where(_of_this_environment())
    )


async def placed_month(
    db: AsyncSession, ctx: PlacingContext, month: date
) -> list[tuple[BankTransaction, Placement]]:
    """Every stored transaction of these books whose `spent_on` falls in `month`, with its
    placement, oldest first (a Plaid login of the other environment's rows left out, and rows
    on an account that does not count: see `_counting`)."""
    month = month.replace(day=1)
    rows = (
        await db.execute(
            select(BankTransaction)
            .where(
                _of_these_books(),
                BankTransaction.spent_on >= month,
                BankTransaction.spent_on < _next_month(month),
            )
            .order_by(BankTransaction.spent_on, BankTransaction.id)
        )
    ).scalars()
    return _counting(ctx, rows)


def _counting(
    ctx: PlacingContext, rows: Iterable[BankTransaction]
) -> list[tuple[BankTransaction, Placement]]:
    """Rows with their placements, without those on an account that does not count.

    A mortgage's own ledger or a savings account's sweeps are not the reader's spending
    traffic: the Connections card says which accounts count and how much each has read, and
    listing or counting those rows would bury the few that need the reader under hundreds that
    never can. They stay stored, so turning an account's switch on brings them back."""
    placed = ((row, place_row(ctx, row)) for row in rows)
    return [(row, placement) for row, placement in placed if placement.how != "account"]


async def placed_all(
    db: AsyncSession, ctx: PlacingContext
) -> list[tuple[BankTransaction, Placement]]:
    """Every stored transaction of these books with its placement, oldest first (a Plaid login
    of the other environment's rows left out, and rows on an account that does not count)."""
    rows = (
        await db.execute(
            select(BankTransaction)
            .where(_of_these_books())
            .order_by(BankTransaction.spent_on, BankTransaction.id)
        )
    ).scalars()
    return _counting(ctx, rows)


async def feed_facts(db: AsyncSession) -> list[FeedFact]:
    """One fact per live Plaid login of this environment, in login order: its status, its feed
    row's status and last read (None without a feed row), and how many of its accounts
    count."""
    logins = (
        await db.execute(
            select(Connection, BankTransactionFeed.status, BankTransactionFeed.read_at)
            .outerjoin(BankTransactionFeed, BankTransactionFeed.connection_id == Connection.id)
            .where(_login_is_read(), Connection.provider == "plaid")
            .order_by(Connection.id)
        )
    ).all()
    if not logins:
        return []
    counting = await counting_by_account(db)
    per_login: dict[int, int] = {}
    for account_id, connection_id in (
        await db.execute(
            select(ConnectionAccount.id, ConnectionAccount.connection_id).where(
                ConnectionAccount.connection_id.in_([login.id for login, _, _ in logins])
            )
        )
    ).tuples():
        if counting.get(account_id, False):
            per_login[connection_id] = per_login.get(connection_id, 0) + 1
    return [
        FeedFact(
            connection_id=login.id,
            institution_name=login.institution_name,
            login_status=login.status,
            feed_status=status,
            read_at=read_at,
            counting_accounts=per_login.get(login.id, 0),
        )
        for login, status, read_at in logins
    ]


async def _stored(db: AsyncSession, month: date) -> StoredSpending:
    amounts = dict(
        (
            await db.execute(
                select(MonthlySpending.category_id, MonthlySpending.amount).where(
                    MonthlySpending.month == month
                )
            )
        )
        .tuples()
        .all()
    )
    cashflow = await db.get(MonthlyCashflow, month, populate_existing=True)
    by_person = (
        {}
        if cashflow is None or not cashflow.net_pay_by_person
        else {int(key): Decimal(str(value)) for key, value in cashflow.net_pay_by_person.items()}
    )
    return StoredSpending(
        amounts=amounts,
        take_home=None if cashflow is None else cashflow.net_pay,
        take_home_by_person=by_person,
    )


def _differs(proposal: SpendingProposal, stored: StoredSpending, *, job_wrote: bool) -> int:
    """§7: the lines whose value is not the stored amount (no row reads as 0.00, a blank box),
    and, only for a month the job wrote, stored amounts no line stands behind any more. A
    typed month's other categories are the reader's business."""
    if not proposal.active:
        return 0
    lines = {line.category_id: line.value for line in proposal.lines}
    count = sum(1 for cid, value in lines.items() if stored.amounts.get(cid, ZERO) != value)
    if job_wrote:
        count += sum(
            1 for cid, value in stored.amounts.items() if cid not in lines and value != ZERO
        )
    return count


def _product_day(moment: datetime) -> date:
    return moment.astimezone(ZoneInfo(clock.PRODUCT_TIMEZONE)).date()


def _moment_on(day: date) -> datetime:
    """Now's wall-clock time on `day`, the product day being asked about: the real instant
    when `day` is today, and under the dev override or a pinned test day the same time on
    that day, so "how long since the last read" is counted from the day every other rule
    reads (clock.change_stamp's reasoning)."""
    now = clock.product_now()
    if now.date() == day:
        return now.astimezone(UTC)
    return datetime.combine(day, now.timetz()).astimezone(UTC)


async def load_spending_proposal(
    db: AsyncSession, month: date, *, today: date | None = None, now: datetime | None = None
) -> MonthSpending:
    """The proposal for `month` beside what its books hold, with §7's flags. `today` is the
    product day and `now` the moment (both default to the product clock's)."""
    require_first_of_month(month)
    today = clock.product_today() if today is None else today
    now = _moment_on(today) if now is None else now
    ctx = await load_context(db)
    placed = [(as_txn(row), placement) for row, placement in await placed_month(db, ctx, month)]
    proposal = build_proposal(
        month,
        today=today,
        now=now,
        placed=placed,
        category_order=ctx.category_order,
        feeds=await feed_facts(db),
    )
    stored = await _stored(db, month)
    marker = await db.get(SpendingSyncMonth, month, populate_existing=True)
    review = await db.get(MonthReview, month, populate_existing=True)
    # The recorder's own test (spending_ownership.py), so the screen and the job agree on
    # whose month it is.
    recorded_automatically = (
        marker is not None
        and await taken_over(db, month, marker, has_rows=bool(stored.amounts), review=review)
        is None
    )
    return MonthSpending(
        proposal=proposal,
        stored=stored,
        recorded_automatically=recorded_automatically,
        recorded_on=None if marker is None else _product_day(marker.recorded_at),
        differs=_differs(proposal, stored, job_wrote=recorded_automatically),
    )
