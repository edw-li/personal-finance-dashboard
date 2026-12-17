"""The month's spending proposal: for month M, each category's amount and the take-home pay
worked out from the month's placed transactions, and what the month is still waiting for
(2026-12-17 spending from transactions spec §6.2, §7).

Pure module — no DB, no HTTP, no clock, like `proposal.py`. The recorder (§8), the Monthly
update (§11) and the Connections page all read it, so "what the job would write" and "what the
wizard fills" have one definition. The caller (spending_store.py) places every stored
transaction of the month and gathers one fact per login; this module only adds up and decides.

Inactive (no login with a readable feed and a counting account, §7.1), the proposal carries
nothing at all, hand-added transactions included: with nothing linked, every screen behaves as
it did before transactions existed (spec §3.12).

A login is named among the month's waiting sentences only while it can still change the month:
until it has been read on or after the month's ready day (the 5th of the month after), and
before that day only once it is FEED_STALE_DAYS behind (`waiting_sentences`).
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from app.services.clock import PRODUCT_TIMEZONE
from app.services.connections.placing import Placement, Txn
from app.services.day_labels import month_name

# The 5th of the month after M: by then the month's last purchases have posted (§8).
SETTLE_DAY = 5
# The job reads daily, so three days without a read is two missed runs and a third under way
# (the attention list's CONNECTION_STALE_HOURS, in days).
FEED_STALE_DAYS = 3
# A feed whose history is "recent" holds about thirty days back from its read (§2).
RECENT_REACH_DAYS = 30

ZERO = Decimal("0")
CENT = Decimal("0.01")
# Feed statuses whose transactions can be added up; `waiting` has none yet and `none` never will.
READABLE = ("recent", "complete")


@dataclass(frozen=True)
class FeedFact:
    connection_id: int
    institution_name: str
    login_status: str  # connections.status
    feed_status: str | None  # None = no feed row yet
    read_at: datetime | None
    counting_accounts: int


@dataclass(frozen=True)
class CategoryLine:
    category_id: int
    value: Decimal  # §6.2
    count: int


@dataclass(frozen=True)
class TakeHome:
    value: Decimal  # every take-home placement
    by_person: dict[int, Decimal]  # those with a person
    unassigned_value: Decimal
    unassigned_count: int
    count: int


@dataclass(frozen=True)
class SpendingProposal:
    month: date
    active: bool  # §7.1
    ready_on: date  # the 5th of the month after M
    lines: list[CategoryLine]  # categories with at least one transaction, in category order
    take_home: TakeHome
    unplaced_count: int
    unplaced_value: Decimal  # sum of amount over transactions that need the reader
    not_counted: int
    transactions: int  # all of the month's transactions
    accounts: int  # distinct counting accounts with a transaction in M
    waiting: list[str]  # §7.2: why the month is not yet whole, one sentence each


def _cents(value: Decimal) -> Decimal:
    # `+ ZERO` turns a "-0.00" (a refund that cancels a purchase) into "0.00".
    return value.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO


def _next_month(month: date) -> date:
    return (month.replace(day=28) + timedelta(days=4)).replace(day=1)


def _product_day(moment: datetime) -> date:
    return moment.astimezone(ZoneInfo(PRODUCT_TIMEZONE)).date()


def _named(feed: FeedFact) -> bool:
    """Whether a login may be named in a waiting sentence: one that is not removed, has an
    account that counts, and has a feed that can still give something. A `none` feed has
    nothing to wait for; the Connections card says so instead (§10.2)."""
    return (
        feed.login_status != "removed" and feed.counting_accounts > 0 and feed.feed_status != "none"
    )


def is_active(feeds: Sequence[FeedFact]) -> bool:
    """§7.1: at least one login that is not removed has a readable feed and a counting
    account."""
    return any(
        feed.login_status != "removed"
        and feed.feed_status in READABLE
        and feed.counting_accounts > 0
        for feed in feeds
    )


def _arriving(feed: FeedFact, month: date) -> bool:
    """History not yet read far enough back for `month`: no feed row yet, a feed still
    waiting, or a recent one whose reach (thirty days back from its read, on the product's
    calendar) stops after M begins."""
    if feed.feed_status in (None, "waiting"):
        return True
    if feed.feed_status == "recent" and feed.read_at is not None:
        return (_product_day(feed.read_at) - month).days > RECENT_REACH_DAYS
    return False


def _behind(feed: FeedFact, month: date, *, today: date, now: datetime) -> str | None:
    """The stale sentence for `feed` and `month`, or None when its last read leaves nothing of
    the month missing (or is too recent to call missed). N counts product days."""
    name = feed.institution_name
    if feed.read_at is None:
        return f"{name}'s transactions have not been read since it was linked."
    ready_on = _next_month(month).replace(day=SETTLE_DAY)
    read_day = _product_day(feed.read_at)
    if read_day >= ready_on:
        return None
    if today < ready_on and now - feed.read_at <= timedelta(days=FEED_STALE_DAYS):
        return None
    days = (today - read_day).days
    return f"{name}'s transactions were last read {days} {'day' if days == 1 else 'days'} ago."


def waiting_sentences(
    month: date, *, today: date, now: datetime, feeds: Sequence[FeedFact]
) -> list[str]:
    """§7.2: why `month` is not yet whole, one sentence each, in the spec's order: logins
    still arriving, logins read too long ago, logins to sign in to again, then the month not
    over, then its last purchases still posting (the 1st through the 4th of the month after).

    A login is named for M only while it can still change M. Each is named once, in `feeds`
    order, by the first that applies: history still arriving; signed out and not read since
    M's ready day (the 5th of the month after); not read since M's ready day, once that day
    has come or after FEED_STALE_DAYS before it. A read on or after the ready day holds all of
    M, so an old month is never nagged about a login that broke later; and from the ready day
    on, a login not read since is always named, so the recorder never writes a month short of
    a login whose read failed that morning. A login in `error` needs no sentence of its own:
    its read day says whether it is behind."""
    month = month.replace(day=1)
    ready_on = _next_month(month).replace(day=SETTLE_DAY)
    arriving: list[str] = []
    stale: list[str] = []
    reconnect: list[str] = []
    for feed in feeds:
        if not _named(feed):
            continue
        if _arriving(feed, month):
            arriving.append(f"{feed.institution_name}'s transactions are still arriving.")
        elif feed.login_status == "needs_reconnect" and (
            feed.read_at is None or _product_day(feed.read_at) < ready_on
        ):
            reconnect.append(f"{feed.institution_name} needs you to sign in again.")
        elif (sentence := _behind(feed, month, today=today, now=now)) is not None:
            stale.append(sentence)
    sentences = arriving + stale + reconnect
    after = _next_month(month)
    name = month_name(month, today.year)
    if today < after:
        sentences.append(f"{name} has not ended.")
    elif today < after.replace(day=SETTLE_DAY):
        sentences.append(f"Purchases from the last days of {name} may still be posting.")
    return sentences


def _empty_take_home() -> TakeHome:
    return TakeHome(
        value=_cents(ZERO), by_person={}, unassigned_value=_cents(ZERO), unassigned_count=0, count=0
    )


def build_proposal(
    month: date,
    *,
    today: date,
    now: datetime,
    placed: Sequence[tuple[Txn, Placement]],
    category_order: Sequence[int],
    feeds: Sequence[FeedFact],
) -> SpendingProposal:
    """The proposal for `month` (§7).

    `placed` is every stored transaction of the month with its placement; one whose `spent_on`
    falls outside the month is left out, so the month's bounds are this module's to keep.
    `category_order` is every category id in the reader's order; a line for an id not in it
    goes last. `today` is the product day and `now` the moment, for the waiting sentences."""
    month = month.replace(day=1)
    after = _next_month(month)
    ready_on = after.replace(day=SETTLE_DAY)
    if not is_active(feeds):
        return SpendingProposal(
            month=month,
            active=False,
            ready_on=ready_on,
            lines=[],
            take_home=_empty_take_home(),
            unplaced_count=0,
            unplaced_value=_cents(ZERO),
            not_counted=0,
            transactions=0,
            accounts=0,
            waiting=[],
        )

    inside = [(txn, placement) for txn, placement in placed if month <= txn.spent_on < after]
    sums: dict[int, Decimal] = {}
    counts: dict[int, int] = {}
    by_person: dict[int, Decimal] = {}
    take_home = unassigned = unplaced_value = ZERO
    take_home_count = unassigned_count = unplaced_count = not_counted = 0
    accounts: set[int] = set()
    for txn, placement in inside:
        if txn.connection_account_id is not None and placement.how != "account":
            accounts.add(txn.connection_account_id)
        if placement.target == "category" and placement.category_id is not None:
            sums[placement.category_id] = sums.get(placement.category_id, ZERO) + txn.amount
            counts[placement.category_id] = counts.get(placement.category_id, 0) + 1
        elif placement.target == "take_home":
            # Money in is negative in Plaid's sign, so pay comes out positive and a reversed
            # deposit lowers it.
            pay = -txn.amount
            take_home += pay
            take_home_count += 1
            if placement.person_id is None:
                unassigned += pay
                unassigned_count += 1
            else:
                by_person[placement.person_id] = by_person.get(placement.person_id, ZERO) + pay
        elif placement.target == "not_counted":
            not_counted += 1
        else:
            unplaced_value += txn.amount
            unplaced_count += 1

    rank = {category_id: index for index, category_id in enumerate(category_order)}
    ordered = sorted(sums, key=lambda cid: (cid not in rank, rank.get(cid, 0), cid))
    return SpendingProposal(
        month=month,
        active=True,
        ready_on=ready_on,
        lines=[CategoryLine(cid, _cents(sums[cid]), counts[cid]) for cid in ordered],
        take_home=TakeHome(
            value=_cents(take_home),
            by_person={person: _cents(by_person[person]) for person in sorted(by_person)},
            unassigned_value=_cents(unassigned),
            unassigned_count=unassigned_count,
            count=take_home_count,
        ),
        unplaced_count=unplaced_count,
        unplaced_value=_cents(unplaced_value),
        not_counted=not_counted,
        transactions=len(inside),
        accounts=len(accounts),
        waiting=waiting_sentences(month, today=today, now=now, feeds=feeds),
    )
