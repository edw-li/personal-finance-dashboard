"""The reads behind the Connections page's Spending card (2026-12-17 spending from transactions
spec §9.1, §9.2, §9.3, §9.6).

Every count here is of placements as they stand now: the stored transactions are placed through
spending_store (its context, its `placed_all`), so what the card says a list row or a rule
places, what the month's proposal adds up and what the transactions list shows cannot differ,
and a login of the other Plaid environment is left out by the store's one rule.

The accounts and feeds listed are the live Plaid logins of this environment only: those are the
ones whose transactions are still read. A removed login's stored rows keep counting (a month
already worked out stays explainable, §5.2) but it has no switch to show.

Read-only: nothing here writes or commits.
"""

from collections import Counter
from collections.abc import Iterable, Sequence
from datetime import date
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    BankTransaction,
    BankTransactionFeed,
    Connection,
    ConnectionAccount,
    MonthlySpending,
    SpendingCategoryMap,
    SpendingFeedAccount,
    SpendingRule,
)
from app.schemas.spending_feed import (
    CategoryMapRowOut,
    CompareMonthOut,
    CompareRowOut,
    SpendingCardOut,
    SpendingCompareOut,
    SpendingCountsOut,
    SpendingFeedAccountOut,
    SpendingFeedOut,
    SpendingRuleOut,
)
from app.services.connections.feed_accounts import (
    counting_by_account,
    default_counts,
    standing_behind,
)
from app.services.connections.placing import Placement
from app.services.connections.spending_proposal import is_active
from app.services.connections.spending_store import (
    PlacingContext,
    feed_facts,
    load_context,
    placed_all,
)
from app.services.connections.store import _login_is_read
from app.services.connections.suggest import category_words

ZERO = Decimal("0")
# How many months holding a transaction to place the card names: two years of them is more
# than any reader works back through, and the link goes to the newest.
UNPLACED_MONTHS_KEEP = 24
# A login with no feed row has not been read yet: its history is still to arrive (§7.2 reads
# it the same way).
NOT_YET_READ = "waiting"

Placed = Sequence[tuple[BankTransaction, Placement]]


def _live_plaid():
    """Plaid logins whose transactions are read: not removed, and of this environment."""
    return _login_is_read() & (Connection.provider == "plaid")


def _month_of(day: date) -> date:
    return day.replace(day=1)


# ── Tallies ───────────────────────────────────────────────────────────────────────────────


def _by_list_row(placed: Placed) -> Counter[str]:
    """How many transactions each category-list row answers for now, by their detailed code:
    those the list placed (as the reader chose it or as suggested) and those it leaves for the
    reader (a row set to ask each time still says how many are waiting on it). One the reader
    or a rule placed is not the list's."""
    return Counter(
        row.pfc_detailed
        for row, placement in placed
        if placement.how in ("list", "suggested", "none") and row.pfc_detailed is not None
    )


def _by_rule(placed: Placed) -> Counter[int]:
    return Counter(
        placement.rule_id
        for _, placement in placed
        if placement.how == "rule" and placement.rule_id is not None
    )


async def _placed(db: AsyncSession, ctx: PlacingContext | None = None) -> Placed:
    return await placed_all(db, ctx or await load_context(db))


# ── One of each, as the card lists them ───────────────────────────────────────────────────


def map_row_out(row: SpendingCategoryMap, placed: Placed) -> CategoryMapRowOut:
    primary_label, label = category_words(row.primary, row.pfc)
    return CategoryMapRowOut(
        pfc=row.pfc,
        primary=row.primary,
        primary_label=primary_label,
        label=label,
        target=row.target,
        category_id=row.category_id,
        chosen_by=row.chosen_by,
        transactions=_by_list_row(placed)[row.pfc],
    )


def rule_out(rule: SpendingRule, placed: Placed) -> SpendingRuleOut:
    return SpendingRuleOut(
        id=rule.id,
        match=rule.match,
        pattern=rule.pattern,
        label=rule.label or rule.pattern,
        target=rule.target,
        category_id=rule.category_id,
        person_id=rule.person_id,
        transactions=_by_rule(placed)[rule.id],
    )


async def map_row_answer(db: AsyncSession, row: SpendingCategoryMap) -> CategoryMapRowOut:
    """The row as the card lists it, its count read after the caller's change."""
    return map_row_out(row, await _placed(db))


async def rule_answer(db: AsyncSession, rule: SpendingRule) -> SpendingRuleOut:
    return rule_out(rule, await _placed(db))


async def _accounts(db: AsyncSession, *, only: int | None = None) -> list[SpendingFeedAccountOut]:
    """Every external account of every live Plaid login of this environment, in the logins'
    order then the accounts' own (or just the one named by `only`), with what is stored under
    it."""
    query = (
        select(ConnectionAccount, Connection.institution_name, SpendingFeedAccount.counts)
        .join(Connection, Connection.id == ConnectionAccount.connection_id)
        .outerjoin(
            SpendingFeedAccount,
            SpendingFeedAccount.connection_account_id == ConnectionAccount.id,
        )
        .where(_live_plaid())
        .order_by(Connection.id, ConnectionAccount.id)
        .execution_options(populate_existing=True)
    )
    if only is not None:
        query = query.where(ConnectionAccount.id == only)
    rows = (await db.execute(query)).tuples().all()
    if not rows:
        return []
    stored = {
        account_id: (count, oldest, newest)
        for account_id, count, oldest, newest in (
            await db.execute(
                select(
                    BankTransaction.connection_account_id,
                    func.count(),
                    func.min(BankTransaction.spent_on),
                    func.max(BankTransaction.spent_on),
                )
                .where(BankTransaction.connection_account_id.in_([row.id for row, _, _ in rows]))
                .group_by(BankTransaction.connection_account_id)
            )
        ).tuples()
    }
    counting = await counting_by_account(db)
    behind = await standing_behind(db)
    out = []
    for row, institution_name, override in rows:
        count, oldest, newest = stored.get(row.id, (0, None, None))
        out.append(
            SpendingFeedAccountOut(
                connection_account_id=row.id,
                connection_id=row.connection_id,
                institution_name=institution_name,
                name=row.name,
                mask=row.mask,
                kind=row.kind,
                subtype=row.subtype,
                counts=counting.get(row.id, False),
                by_default=override is None,
                default_counts=default_counts(row.kind, row.subtype) and row.id not in behind,
                same_as=behind.get(row.id),
                transactions=count,
                oldest_on=oldest,
                newest_on=newest,
            )
        )
    return out


async def account_answer(
    db: AsyncSession, connection_account_id: int
) -> SpendingFeedAccountOut | None:
    """The account as the card lists it, or None when it is not one the card lists (unknown,
    not Plaid's, under a removed login or a login of the other environment)."""
    found = await _accounts(db, only=connection_account_id)
    return found[0] if found else None


async def _feeds(db: AsyncSession) -> list[SpendingFeedOut]:
    rows = await db.execute(
        select(
            Connection.id,
            Connection.institution_name,
            BankTransactionFeed.status,
            BankTransactionFeed.read_at,
            BankTransactionFeed.detail,
        )
        .outerjoin(BankTransactionFeed, BankTransactionFeed.connection_id == Connection.id)
        .where(_live_plaid())
        .order_by(Connection.id)
    )
    return [
        SpendingFeedOut(
            connection_id=connection_id,
            institution_name=institution_name,
            status=status or NOT_YET_READ,
            read_at=read_at,
            detail=detail,
        )
        for connection_id, institution_name, status, read_at, detail in rows.tuples()
    ]


def _unplaced_months(placed: Placed) -> list[date]:
    months = {_month_of(row.spent_on) for row, placement in placed if placement.target is None}
    return sorted(months, reverse=True)[:UNPLACED_MONTHS_KEEP]


# ── The card (§9.1) ───────────────────────────────────────────────────────────────────────


async def load_card(db: AsyncSession) -> SpendingCardOut:
    placed = await _placed(db)
    map_rows = (
        await db.execute(
            select(SpendingCategoryMap).order_by(
                SpendingCategoryMap.primary, SpendingCategoryMap.pfc
            )
        )
    ).scalars()
    rules = (await db.execute(select(SpendingRule).order_by(SpendingRule.id))).scalars()
    return SpendingCardOut(
        active=is_active(await feed_facts(db)),
        accounts=await _accounts(db),
        feeds=await _feeds(db),
        category_map=[map_row_out(row, placed) for row in map_rows],
        rules=[rule_out(rule, placed) for rule in rules],
        counts=SpendingCountsOut(
            transactions=len(placed),
            unplaced=sum(1 for _, placement in placed if placement.target is None),
            unplaced_months=_unplaced_months(placed),
        ),
    )


# ── Compare (§9.6) ────────────────────────────────────────────────────────────────────────


def _sum(values: Iterable[Decimal]) -> Decimal:
    return sum(values, ZERO)


async def load_compare(db: AsyncSession, months: int, *, today: date) -> SpendingCompareOut:
    """The last `months` ended months that have entered spending, newest first, each beside
    what its transactions come to as they are placed now. A zero stored amount is "not
    entered" in these books (spec §8): it neither makes a month entered nor stands as an
    entered figure. A month that begins before the feed reaches back is listed all the same:
    the gap is the point (§10.5)."""
    entered: dict[date, dict[int, Decimal]] = {}
    for month, category_id, amount in (
        await db.execute(
            select(MonthlySpending.month, MonthlySpending.category_id, MonthlySpending.amount)
            .where(MonthlySpending.month < _month_of(today), MonthlySpending.amount != ZERO)
            .order_by(MonthlySpending.month.desc())
        )
    ).tuples():
        if month not in entered and len(entered) == months:
            break
        entered.setdefault(month, {})[category_id] = amount
    if not entered:
        return SpendingCompareOut(months=[])

    ctx = await load_context(db)
    placed = await placed_all(db, ctx)
    # How far back the transactions of accounts that count reach. One added by hand has no
    # account and says nothing about what the feed can see.
    covered_from = min(
        (
            row.spent_on
            for row, _ in placed
            if row.connection_account_id is not None
            and ctx.counts.get(row.connection_account_id, False)
        ),
        default=None,
    )
    rank = {category_id: index for index, category_id in enumerate(ctx.category_order)}
    out = []
    for month, amounts in entered.items():
        inside = [(row, placement) for row, placement in placed if _month_of(row.spent_on) == month]
        feed: dict[int, Decimal] = {}
        for row, placement in inside:
            if placement.target == "category" and placement.category_id is not None:
                feed[placement.category_id] = feed.get(placement.category_id, ZERO) + row.amount
        categories = sorted(
            set(amounts) | set(feed), key=lambda cid: (cid not in rank, rank.get(cid, 0), cid)
        )
        out.append(
            CompareMonthOut(
                month=month,
                covered_from=covered_from,
                transactions=len(inside),
                unplaced=sum(1 for _, placement in inside if placement.target is None),
                entered_total=_sum(amounts.values()),
                feed_total=_sum(feed.values()),
                rows=[
                    CompareRowOut(category_id=cid, entered=amounts.get(cid), feed=feed.get(cid))
                    for cid in categories
                ],
            )
        )
    return SpendingCompareOut(months=out)
