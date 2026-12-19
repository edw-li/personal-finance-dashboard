"""Applying a stored reading to a brokerage link (2026-12-18 portfolio positions spec §6.3, §6.4).

position_rules decides what each Portfolio row of a link should hold; this module writes it:

- the link's ledger rows (`source = 'sync'`, one undated buy per holding and Portfolio account),
  inserted, rewritten only when a figure differs, and deleted when no position accounts for
  them. Typed rows are never touched (spec §2.1);
- what the link remembers about each holding (portfolio_link_positions), for the next read;
- one line of the record of changes per thing a reader would want to know (§4.3): a holding
  added or gone, a count or a cost that moved, a figure of the reader's that lapsed. A read that
  changes nothing writes nothing;
- the securities a holding needs, and a price for a holding the price feed does not quote.

Nothing here is change-logged (spec §6.4, §8): a read's writes are undone by the link's own
way back (§7.4), not by the Activity card. Nothing held is ever logged: a failure is logged by
its class name and the link's id only.

apply_link never commits; apply_read, run after a login was read, commits each link on its own,
so one link that cannot be applied costs the others nothing.
"""

import logging
from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    BalanceReading,
    Connection,
    ConnectionAccount,
    EsppLot,
    LatestPrice,
    PortfolioAccount,
    PortfolioLink,
    PortfolioLinkChange,
    PortfolioLinkPosition,
    PositionTransaction,
    PriceHistory,
    Security,
)
from app.services.clock import PRODUCT_TIMEZONE
from app.services.connections.holding import deposits_from_json, holdings_from_json
from app.services.connections.position_rules import (
    CARRIED,
    COST,
    COST_LIMIT,
    ESPP,
    LOTS,
    MAIN,
    MANUAL_PRICED,
    NONE,
    REPORTED,
    REST,
    SHARES,
    Added,
    Context,
    LotHeld,
    Outcome,
    Remembered,
    is_whole,
    row_figures,
    switch_cost,
    work_out,
)
from app.services.employer_ticker import read_employer_ticker
from app.services.ordering import SORT_INDEX_STEP, next_sort_index, order_lock
from app.services.portfolio_accounts import resolve_portfolio_account
from app.services.price_service import set_manual_price

logger = logging.getLogger(__name__)

PROBLEM = "The last read could not be applied to Portfolio; the next read will try again."
CHANGE_RETENTION_DAYS = 400

ZERO = Decimal("0")
CENT = Decimal("0.01")
UNIT = Decimal("0.000001")
PER_SHARE = Decimal("0.0001")
REPORTED_PLACES = Decimal("0.00000001")
# position_transactions.price and price_history.close are Numeric(14,4): a per-share figure at
# or past this cannot be stored.
PRICE_LIMIT = Decimal("1e10")
# position_transactions.shares is Numeric(16,6): a count at or past this cannot be stored
# either, nor a cost basis at or past position_rules.COST_LIMIT.
SHARES_LIMIT = Decimal("1e10")
# The change lines' columns (portfolio_link_changes).
TEXT_LENGTH = 200
TICKER_LENGTH = 20
LABEL_LENGTH = 120
# A new quote-fed security's holding type, by the instrument's kind (spec §6.4); else `stock`.
HOLDING_TYPES = {"etf": "etf", "mutualfund": "mutual_fund"}


# ── Words ────────────────────────────────────────────────────────────────────────────────────


def _shares_text(value: Decimal) -> str:
    """A count with its trailing zeros trimmed: 12, 3.5, 18.181818."""
    trimmed = value.quantize(UNIT, rounding=ROUND_HALF_UP).normalize()
    return format(trimmed + ZERO, "f")


def _money(value: Decimal) -> str:
    cents = value.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO
    return f"-${-cents:,.2f}" if cents < 0 else f"${cents:,.2f}"


def _per_share(value: Decimal) -> str:
    """A per-share figure to 2–4 places: $20.50, $7.1235."""
    whole, _, places = format(value.quantize(PER_SHARE, rounding=ROUND_HALF_UP), "f").partition(".")
    return f"${int(whole):,}.{places.rstrip('0').ljust(2, '0')}"


def _cut(text: str | None, length: int = TEXT_LENGTH) -> str | None:
    return None if text is None else text[:length]


def _grown(parts: Sequence[Added]) -> str:
    """How a carried cost grew: each part's units at what one cost."""
    said = []
    for part in parts:
        units = _shares_text(part.units)
        if part.on is None:
            said.append(f"{units} at {_per_share(part.close)}")
        else:
            said.append(
                f"{units} at the {part.on:%b} {part.on.day} close of {_per_share(part.close)}"
            )
    return "; ".join(said)


# ── The record of changes ────────────────────────────────────────────────────────────────────


async def record_change(
    db: AsyncSession,
    link: PortfolioLink,
    *,
    kind: str,
    text: str,
    detail: str | None = None,
    position_id: int | None = None,
    ticker: str | None = None,
    account: str | None = None,
    at: datetime | None = None,
) -> PortfolioLinkChange:
    """One line of the record of what changed (spec §4.3), about the link itself or one of its
    positions. `account` defaults to the link's account, `at` to now; the text and the detail
    are cut to what the columns hold. Never commits."""
    line = PortfolioLinkChange(
        link_id=link.id,
        position_id=position_id,
        account=(account or link.account)[:LABEL_LENGTH],
        ticker=_cut(ticker, TICKER_LENGTH),
        kind=kind,
        text=text[:TEXT_LENGTH],
        detail=_cut(detail),
    )
    if at is not None:
        line.at = at
    db.add(line)
    return line


async def drop_old_changes(db: AsyncSession, today: date) -> None:
    """Delete the lines older than CHANGE_RETENTION_DAYS product days. Never commits."""
    oldest = today - timedelta(days=CHANGE_RETENTION_DAYS)
    cutoff = datetime.combine(oldest, time(0), tzinfo=ZoneInfo(PRODUCT_TIMEZONE))
    await db.execute(delete(PortfolioLinkChange).where(PortfolioLinkChange.at < cutoff))


# ── Applying ─────────────────────────────────────────────────────────────────────────────────


def _q(value: Decimal | None, quantum: Decimal) -> Decimal | None:
    return None if value is None else value.quantize(quantum, rounding=ROUND_HALF_UP) + ZERO


def remembered_of(row: PortfolioLinkPosition) -> Remembered:
    """What the rules are given of a stored position (the link's plan reads it the same way)."""
    return Remembered(
        part=row.part,
        symbol=row.symbol,
        shown_as=row.shown_as,
        left_off=row.left_off,
        carried_cost=row.carried_cost,
        carried_units=row.carried_units,
        own_shares=row.own_shares,
        own_shares_on=row.own_shares_on,
        own_shares_keep=row.own_shares_keep,
        own_cost=row.own_cost,
        own_cost_on=row.own_cost_on,
        own_cost_keep=row.own_cost_keep,
        missing_since=row.missing_since,
        name=row.name,
        kind=row.kind,
        exchange=row.exchange,
        units=row.units,
        price=row.price,
        reported_cost=row.reported_cost,
        shares=row.shares,
        cost=row.cost,
        follow_shares=row.follow_shares,
        follow_cost=row.follow_cost,
        quote=row.quote,
    )


async def prices_known(
    db: AsyncSession,
) -> tuple[dict[str, Security], dict[int, tuple[Decimal, str]]]:
    """Every security by ticker, and each one's latest price and its source by security id.
    Plain values for the prices, not rows: set_manual_price expires the LatestPrice rows of the
    session."""
    securities = {sec.ticker: sec for sec in (await db.execute(select(Security))).scalars()}
    latest = {
        security_id: (price, source)
        for security_id, price, source in await db.execute(
            select(LatestPrice.security_id, LatestPrice.price, LatestPrice.source)
        )
    }
    return securities, latest


async def read_context(
    db: AsyncSession,
    reading: BalanceReading,
    holdings: Sequence,
    securities: dict[str, Security],
    latest: dict[int, tuple[Decimal, str]],
    *,
    rest_account: str | None,
    award_cost: str,
    today: date,
    lapse: bool,
) -> Context:
    """The context a reading is worked out in (spec §5.1) for a link naming `rest_account` and
    `award_cost`. The link's plan (position_link.py) asks this same function, so a preview is
    worked out exactly as the save then applies it."""
    employer = await read_employer_ticker(db)
    lots = (
        await db.execute(
            select(EsppLot.shares, EsppLot.purchase_price)
            .where(
                EsppLot.purchase_date <= today,
                (EsppLot.sold_date.is_(None)) | (EsppLot.sold_date >= today),
            )
            .order_by(EsppLot.purchase_date)
        )
    ).all()
    deposits = deposits_from_json(reading.deposits)
    closes: dict[date, Decimal] = {}
    employer_security = securities.get(employer) if employer is not None else None
    if employer_security is not None and deposits:
        # Only the days a deposit can be costed by: the nearest earlier close within a week.
        since = min(deposit.on for deposit in deposits) - timedelta(days=7)
        closes = dict(
            (
                await db.execute(
                    select(PriceHistory.price_date, PriceHistory.close).where(
                        PriceHistory.security_id == employer_security.id,
                        PriceHistory.price_date >= since,
                    )
                )
            )
            .tuples()
            .all()
        )
    return Context(
        today=today,
        lapse=lapse,
        awards=rest_account is not None,
        employer=employer,
        award_cost=award_cost,
        lots=tuple(LotHeld(units=shares, price=price) for shares, price in lots),
        deposits=deposits,
        quotes={
            ticker: latest[sec.id][0] for ticker, sec in securities.items() if sec.id in latest
        },
        closes=closes,
        manual={ticker: sec.is_manual_priced for ticker, sec in securities.items()},
        whole=is_whole(holdings, reading.cash, reading.balance),
        read_on=reading.reading_date,
    )


def wants_row(outcome: Outcome) -> bool:
    """Whether the outcome's figures make a ledger row (spec §6.3 step 4)."""
    return (
        outcome.ticker is not None
        and not outcome.cash
        and not outcome.remove
        and not outcome.needs_choice
        and not outcome.left_off
        and outcome.shares is not None
        and outcome.shares > ZERO
        and outcome.cost is not None
    )


def row_of(outcome: Outcome) -> tuple[Decimal, Decimal, Decimal, Decimal | None] | None:
    """The row's shares, cost, price and fees, or None when no row can hold them (a count, a
    cost basis or a cost per share past what its column stores: then there is no cost to give
    it this read)."""
    assert outcome.shares is not None and outcome.cost is not None
    return _row_figures(outcome.shares, outcome.cost)


def last_row(mem) -> tuple[Decimal, Decimal, Decimal, Decimal | None] | None:
    """The row as the last read left it (a stored position, or what a plan remembers of one),
    for a read that gives no cost it can be written at; None when it had no row, or one that
    cannot be written either."""
    if mem is None or mem.shares is None or mem.cost is None:
        return None
    return _row_figures(mem.shares, mem.cost)


def _row_figures(
    shares: Decimal, cost: Decimal
) -> tuple[Decimal, Decimal, Decimal, Decimal | None] | None:
    shares = shares.quantize(UNIT, rounding=ROUND_HALF_UP) + ZERO
    cost = cost.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO
    if shares <= ZERO or shares >= SHARES_LIMIT or abs(cost) >= COST_LIMIT:
        return None
    price, fees = row_figures(shares, cost)
    if price >= PRICE_LIMIT:
        return None
    return shares, cost, price, fees


def _new_security(outcome: Outcome) -> Security:
    """A security for a holding none has the ticker of (spec §6.4)."""
    assert outcome.ticker is not None
    manual = outcome.create == MANUAL_PRICED
    return Security(
        ticker=outcome.ticker,
        name=(outcome.name or outcome.ticker)[:200],
        holding_type="private"
        if manual
        else HOLDING_TYPES.get((outcome.kind or "").lower(), "stock"),
        is_manual_priced=manual,
    )


def _lines(
    outcome: Outcome,
    old: PortfolioLinkPosition | None,
    row: tuple[Decimal, Decimal] | None,
    *,
    institution: str,
    put_back: bool = False,
    read: bool = False,
) -> list[tuple[str, str, str | None]]:
    """The change lines one position's outcome is worth (spec §6.3 step 6): (kind, text,
    detail). `row` is the shares and cost its ledger row holds after this read (None = no
    row). `put_back` when the reader is putting the position back on the page right now;
    `read` when a read is being applied, not a change of the reader's (which is recorded
    where they make it)."""
    if outcome.remove:
        if old is None:
            return []
        how = "reports none" if outcome.present else "no longer lists it"
        return [("removed", "No longer held", f"{institution} {how}")]
    lines: list[tuple[str, str, str | None]] = []
    # A row for a position that had none, unless a setting of the reader's (put back on the
    # page, a ticker chosen) is what brings it: their own change is recorded where they made it.
    # A position being put back no longer says it was left off (the setting is already stored
    # when this runs), so the caller says so.
    theirs = put_back or (old is not None and (old.left_off or old.needs_choice))
    if old is None or (old.shares is None and not theirs):
        if row is not None:
            shares, cost = row
            added = f"Added: {_shares_text(shares)} shares at {_per_share(cost / shares)}"
            lines.append(("added", added, f"{institution} reported"))
    elif outcome.held_over is None:
        lines += _moved(outcome, old, row, institution=institution, read=read)
    following = (
        "following your ESPP lots again"
        if outcome.part == ESPP
        else f"following {institution} again"
    )
    for figure in outcome.lapsed:
        if figure == SHARES:
            lines.append(("lapsed", "Your share count lapsed", following))
        elif figure == COST:
            # An average that stood aside while no cost is reported has nothing to follow again.
            carried = outcome.cost_source == CARRIED
            detail = "the cost basis is carried in dollars" if carried else following
            lines.append(("lapsed", "Your average cost lapsed", detail))
    return lines


def _moved(
    outcome: Outcome,
    old: PortfolioLinkPosition,
    row: tuple[Decimal, Decimal] | None,
    *,
    institution: str,
    read: bool = False,
) -> list[tuple[str, str, str | None]]:
    """The lines for a position read before: its brokerage count, a reported cost per share
    that moved by a cent or more, a cost the brokerage stopped or started reporting, a carried
    cost that grew or shrank, the lots' cost. A stand-in's count is its plan units, so a quote
    that moves its shares is not news. At a read (`read`), also a figure the reader set or
    dropped while the holding could not be counted, when it reaches the row."""
    lines: list[tuple[str, str, str | None]] = []
    units_moved = (
        old.units is not None
        and outcome.units is not None
        and _q(old.units, UNIT) != _q(outcome.units, UNIT)
    )
    if units_moved:
        assert old.units is not None and outcome.units is not None
        change = f"{_shares_text(old.units)} → {_shares_text(outcome.units)}"
        if outcome.stand_in:
            was, now = old.follow_shares, outcome.follow_shares
            detail = (
                f"shares {_shares_text(was)} → {_shares_text(now)} as {outcome.ticker}"
                if was is not None and now is not None
                else None
            )
            lines.append(("shares", f"Plan units {change}", detail))
        else:
            lines.append(("shares", f"Shares {change}", _count_words(outcome, institution)))
    elif old.units is None and old.shares is not None and row is not None:
        # A typed position the link took over before it could count or value the holding
        # (position_link.plan_link): the first read that can says what its count moved by.
        was, now = _q(old.shares, UNIT), _q(row[0], UNIT)
        if was != now:
            assert was is not None and now is not None
            change = f"{_shares_text(was)} → {_shares_text(now)}"
            if outcome.stand_in:
                detail = f"as {outcome.ticker}, first valued at this read"
            else:
                detail = _count_words(outcome, institution)
            lines.append(("shares", f"Shares {change}", detail))

    was_cost, now_cost = old.reported_cost, outcome.reported_cost
    if (
        not units_moved
        and was_cost is not None
        and now_cost is not None
        and abs(now_cost - was_cost) >= CENT
    ):
        lines.append(
            (
                "cost",
                f"Average cost {_per_share(was_cost)} → {_per_share(now_cost)}",
                f"{institution} reported",
            )
        )
    if outcome.cost_source == CARRIED and old.reported_cost is not None and row is not None:
        # Carried from the cost it last reported (position_rules.was_reported): one line says
        # so, whatever the carried figure was before the brokerage reported one. A position
        # with no row (left off the page, waiting for a ticker) has no cost to say it of.
        # Where an average cost of the reader's was the row's cost, that is what is carried
        # (position_rules.switch_cost): it still stands at this read, and comes to another
        # figure than the brokerage's.
        theirs = (
            outcome.own_cost is not None and switch_cost(old, outcome.own_cost) != old.follow_cost
        )
        detail = (
            f"from your average cost: {institution} no longer reports one"
            if theirs
            else f"{institution} no longer reports an average cost"
        )
        lines.append(("cost", "Cost basis now carried in dollars", detail))
    elif (
        outcome.cost_source == REPORTED
        and old.cost_source in (CARRIED, NONE)
        and row is not None
        and old.cost is not None
        and abs(row[1] - old.cost) >= CENT
    ):
        shares, cost = row
        now = _per_share(cost / shares)
        if old.shares is not None and old.shares > ZERO:
            text = f"Average cost {_per_share(old.cost / old.shares)} → {now}"
        else:
            text = f"Average cost {now}"
        # An average of the reader's that stood aside while no cost was reported is the cost
        # (position_rules._listed).
        detail = (
            f"at your average cost, now that {institution} reports one"
            if outcome.own_cost is not None
            else f"{institution} now reports it"
        )
        lines.append(("cost", text, detail))
    elif outcome.cost_source == CARRIED and old.carried_cost is not None:
        was, now = _q(old.carried_cost, CENT), _q(outcome.carried_cost, CENT)
        if was is not None and now is not None and was != now:
            text = f"Cost basis {_money(was)} → {_money(now)}"
            if now > was and outcome.added:
                lines.append(("cost", text, _grown(outcome.added)[:TEXT_LENGTH]))
            elif now < was:
                lines.append(("cost", text, "shares that left took their average cost"))
    if outcome.cost_source == LOTS and not units_moved:
        was, now = _q(old.follow_cost, CENT), _q(outcome.follow_cost, CENT)
        if was is not None and now is not None and was != now:
            lines.append(
                ("cost", f"Cost basis {_money(was)} → {_money(now)}", "from your ESPP lots")
            )
    if (
        read
        and row is not None
        and old.shares is not None
        and (outcome.own_shares is not None or not outcome.stand_in)
        and SHARES not in outcome.lapsed
        and _q(old.shares, UNIT) != row[0]
        and not any(kind == "shares" for kind, _, _ in lines)
    ):
        # The row's count moved with nothing above to say so: a share count the reader set, or
        # dropped, while the holding could not be counted or valued reaches its row at this
        # read. (Without a count of theirs a stand-in's shares move with its quote, which is
        # not news.)
        detail = (
            "at your share count"
            if outcome.own_shares is not None
            else _count_words(outcome, institution)
        )
        text = f"Shares {_shares_text(old.shares)} → {_shares_text(row[0])}"
        lines.append(("shares", text, detail))
    said = {kind for kind, _, _ in lines}
    if (
        row is not None
        and old.cost is not None
        and abs(row[1] - old.cost) >= CENT
        and (
            old.units is None
            or old.cost_source != outcome.cost_source
            or (outcome.cost_source == CARRIED and old.carried_cost is None)
            or (
                read
                and outcome.own_cost is not None
                and outcome.cost_source != CARRIED
                and not outcome.stand_in
                and "shares" not in said
            )
        )
        and "cost" not in said
    ):
        # A cost basis that moved with nothing above to say so: a typed position the link took
        # over, first counted at another cost than the typed one; a cost that now comes from
        # somewhere else (award shares the brokerage no longer reports a cost for, counted at
        # none); a cost first carried at this read (award shares set to cost their close while
        # their count could not be read); or an average cost the reader set while the holding
        # could not be counted, reaching its row at this read (a count that moved under their
        # average says only the count, as for any other holding).
        lines.append(
            (
                "cost",
                f"Cost basis {_money(old.cost)} → {_money(row[1])}",
                _cost_words(outcome, institution),
            )
        )
    return lines


def _count_words(outcome: Outcome, institution: str) -> str:
    """Where a count comes from, for a change line's detail."""
    if outcome.part == ESPP:
        return "from your ESPP lots"
    if outcome.part == REST:
        return f"{institution} less ESPP"
    return f"{institution} reported"


def _cost_words(outcome: Outcome, institution: str) -> str:
    """Where a cost basis comes from, for a change line's detail."""
    source = outcome.cost_source
    if source == CARRIED:
        return _grown(outcome.added)[:TEXT_LENGTH] if outcome.added else "carried in dollars"
    if outcome.own_cost is not None:
        return "at your average cost"
    if source == LOTS:
        return "from your ESPP lots"
    if source == NONE:
        return "award shares at no cost"
    return f"{institution} reported"


def _store(row: PortfolioLinkPosition, outcome: Outcome, *, shares, cost, needs_choice) -> None:
    """Write the outcome's state onto its position row, each figure only where it differs, so
    a read that changes nothing leaves the row untouched."""
    values = {
        "name": _cut(outcome.name, 120),
        "kind": _cut(outcome.kind, 24),
        "exchange": _cut(outcome.exchange, 16),
        "shown_as": outcome.shown_as,
        "left_off": outcome.left_off,
        "units": _q(outcome.units, UNIT),
        "price": _q(outcome.price, PER_SHARE),
        "reported_cost": _q(outcome.reported_cost, REPORTED_PLACES),
        "carried_cost": _q(outcome.carried_cost, CENT),
        "carried_units": _q(outcome.carried_units, UNIT),
        "own_shares": outcome.own_shares,
        "own_shares_on": outcome.own_shares_on,
        "own_shares_keep": outcome.own_shares_keep,
        "own_cost": outcome.own_cost,
        "own_cost_on": outcome.own_cost_on,
        "own_cost_keep": outcome.own_cost_keep,
        "shares": shares,
        "cost": cost,
        "follow_shares": _q(outcome.follow_shares, UNIT),
        "follow_cost": _q(outcome.follow_cost, CENT),
        "quote": _q(outcome.quote, PER_SHARE),
        "cost_source": outcome.cost_source,
        "needs_choice": needs_choice,
        "missing_since": outcome.missing_since,
    }
    for key, value in values.items():
        if getattr(row, key) != value:
            setattr(row, key, value)


async def apply_link(
    db: AsyncSession,
    link: PortfolioLink,
    *,
    today: date,
    now: datetime,
    lapse: bool,
    quiet: bool = False,
    put_back: int | None = None,
) -> int:
    """Apply the newest reading of the link's account to its Portfolio accounts (spec §6.3).
    `lapse` only when a successful read is being applied: a figure of the reader's lapses then
    and only then (§5.6). Returns how many change lines were written; 0 when nothing was applied
    (a paused link, or no reading with holdings). `quiet` applies everything the same and
    records no line: a link's save records one line of its own (§7.2 step 5), not one per
    holding it writes. `put_back` is the id of a position the reader has just put back on the
    page: its row coming back is theirs, recorded where they made it, not an `added` line.
    Never commits."""
    if link.status != "active":
        return 0
    reading = await db.scalar(
        select(BalanceReading)
        .where(BalanceReading.connection_account_id == link.connection_account_id)
        .order_by(BalanceReading.reading_date.desc())
        .limit(1)
    )
    if reading is None:
        return 0
    holdings = holdings_from_json(reading.holdings)
    if holdings is None:
        return 0
    institution = (
        await db.execute(
            select(Connection.institution_name)
            .join(ConnectionAccount, ConnectionAccount.connection_id == Connection.id)
            .where(ConnectionAccount.id == link.connection_account_id)
        )
    ).scalar_one()

    securities, latest = await prices_known(db)
    context = await read_context(
        db,
        reading,
        holdings,
        securities,
        latest,
        rest_account=link.rest_account,
        award_cost=link.award_cost,
        today=today,
        lapse=lapse,
    )
    stored = {
        (row.part, row.symbol): row
        for row in (
            await db.execute(
                select(PortfolioLinkPosition).where(PortfolioLinkPosition.link_id == link.id)
            )
        ).scalars()
    }
    outcomes = work_out(holdings, [remembered_of(row) for row in stored.values()], context)

    def label_of(outcome: Outcome) -> str:
        label = link.account if outcome.account == MAIN else link.rest_account
        assert label is not None
        return label

    # What each position's row holds after this read: (shares, cost, price, fees), or None.
    # One ticker twice in one Portfolio account: the first keeps the row (one sync row per
    # security per account), the others wait for the reader's choice.
    rows: dict[int, tuple[Decimal, Decimal, Decimal, Decimal | None]] = {}
    chosen: set[int] = set()
    taken: set[tuple[str, str]] = set()
    for index, outcome in enumerate(outcomes):
        if not wants_row(outcome):
            continue
        assert outcome.ticker is not None
        key = (label_of(outcome), outcome.ticker)
        if key in taken:
            chosen.add(index)
            continue
        taken.add(key)
        figures = row_of(outcome)
        if figures is None:
            # No cost it can be written at: the row stays as the last read left it, unless
            # that cannot be written either (then it has no row).
            figures = last_row(stored.get((outcome.part, outcome.symbol)))
            if figures is None:
                continue
        rows[index] = figures

    # The securities the rows are under, created where none has the ticker yet (§6.4).
    for index in rows:
        outcome = outcomes[index]
        assert outcome.ticker is not None
        if outcome.ticker not in securities:
            made = _new_security(outcome)
            db.add(made)
            securities[outcome.ticker] = made
    await db.flush()

    await _write_rows(db, link, outcomes, rows, securities, label_of)

    written = 0
    for index, outcome in enumerate(outcomes):
        if outcome.cash and not outcome.remove:
            continue
        key = (outcome.part, outcome.symbol)
        old = stored.get(key)
        figures = rows.get(index)
        shares, cost = (None, None) if figures is None else (figures[0], figures[1])
        said = _lines(
            outcome,
            old,
            None if shares is None else (shares, cost),
            institution=institution,
            put_back=old is not None and put_back is not None and old.id == put_back,
            read=lapse,
        )
        label = label_of(outcome)
        ticker = outcome.ticker or outcome.symbol
        if outcome.remove:
            if old is not None:
                await db.delete(old)
            position_id = None
        else:
            if old is None:
                old = PortfolioLinkPosition(
                    link_id=link.id, part=outcome.part, symbol=outcome.symbol
                )
                db.add(old)
            _store(
                old,
                outcome,
                shares=shares,
                cost=cost,
                needs_choice=outcome.needs_choice or index in chosen,
            )
            await db.flush()
            position_id = old.id
        for kind, text, detail in [] if quiet else said:
            await record_change(
                db,
                link,
                kind=kind,
                text=text,
                detail=detail,
                position_id=position_id,
                ticker=ticker,
                account=label,
                at=now,
            )
            written += 1
    await db.flush()

    # Dated by the reading, not by the day this runs: an older reading applied again (a setting
    # changed, a re-review) must not date its price today (set_manual_price never moves the
    # latest quote backwards).
    await _write_prices(db, outcomes, rows, securities, latest, on=reading.reading_date)
    # When the brokerage was read, not when this ran: a link saved or a setting changed days
    # after the last read must not make that read look current (Positions says "Last read …").
    link.applied_at = reading.fetched_at
    link.applied_reading = reading.reading_date
    link.problem = None
    await db.flush()
    return written


async def _write_rows(db, link, outcomes, rows, securities, label_of) -> None:
    """The link's sync rows made to hold what `rows` says (spec §6.3 step 4): inserted at the end
    of the ledger, rewritten where a figure differs, and deleted where no position accounts for
    them. Only `source = 'sync'` rows of the link's own Portfolio accounts are touched."""
    labels = [label for label in (link.account, link.rest_account) if label is not None]
    accounts = {
        row.label: row
        for row in (
            await db.execute(select(PortfolioAccount).where(PortfolioAccount.label.in_(labels)))
        ).scalars()
    }
    # The ledger's order lock before its max is read (ordering.order_lock): a reorder in
    # flight commits first, and no row lands on a number it is writing.
    await db.execute(order_lock(PositionTransaction))
    existing = {
        (txn.portfolio_account_id, txn.security_id): txn
        for txn in (
            await db.execute(
                select(PositionTransaction).where(
                    PositionTransaction.source == "sync",
                    PositionTransaction.portfolio_account_id.in_(
                        [account.id for account in accounts.values()]
                    ),
                )
            )
        ).scalars()
    }
    kept: set[int] = set()
    sort_index: int | None = None
    for index, (shares, _cost, price, fees) in rows.items():
        outcome = outcomes[index]
        label = label_of(outcome)
        account = accounts.get(label)
        if account is None:
            account, _ = await resolve_portfolio_account(db, label)
            accounts[label] = account
        security = securities[outcome.ticker]
        txn = existing.get((account.id, security.id))
        if txn is None:
            if sort_index is None:
                sort_index = (await db.execute(next_sort_index())).scalar_one()
            else:
                sort_index += SORT_INDEX_STEP
            txn = PositionTransaction(
                security_id=security.id,
                # The row, not the id: the account label is read through the relationship.
                portfolio_account=account,
                type="buy",
                txn_date=None,
                shares=shares,
                price=price,
                fees=fees,
                sort_index=sort_index,
                source="sync",
                notes=None,
            )
            db.add(txn)
            await db.flush()
        else:
            values = {
                "type": "buy",
                "txn_date": None,
                "shares": shares,
                "price": price,
                "fees": fees,
                "split_factor": None,
                "notes": None,
            }
            for key, value in values.items():
                if getattr(txn, key) != value:
                    setattr(txn, key, value)
        kept.add(txn.id)
    for txn in existing.values():
        if txn.id not in kept:
            await db.delete(txn)
    await db.flush()


async def _write_prices(db, outcomes, rows, securities, latest, *, on: date) -> None:
    """The read's price, as of `on` (the reading's day), for each holding with a row shown as
    its own symbol, where the feed has no quote of its own (spec §6.4): a manual-priced
    security, one with no latest price, or one whose latest price was written by hand or by a
    read. A `yfinance` quote is never touched, so once the feed quotes a security the read
    stops writing it."""
    done: set[str] = set()
    for index in rows:
        outcome = outcomes[index]
        ticker = outcome.ticker
        if outcome.stand_in or outcome.held_over is not None or ticker in done:
            continue
        price = _q(outcome.price, PER_SHARE)
        if price is None or price <= ZERO or price >= PRICE_LIMIT:
            continue
        security = securities[ticker]
        quote = latest.get(security.id)
        if security.is_manual_priced or quote is None or quote[1] == "manual":
            done.add(ticker)
            await set_manual_price(db, security, price, as_of=on)


async def apply_read(db: AsyncSession, connection_id: int, *, today: date, now: datetime) -> None:
    """Apply every active link of the login's accounts that were read today (spec §6.2), with
    lapse: this is a successful read. Each link commits on its own. Never raises: a link that
    cannot be applied is rolled back, its `problem` set, and the next read tries again."""
    try:
        ids = list(
            (
                await db.execute(
                    select(PortfolioLink.id)
                    .join(
                        ConnectionAccount,
                        ConnectionAccount.id == PortfolioLink.connection_account_id,
                    )
                    .where(
                        ConnectionAccount.connection_id == connection_id,
                        PortfolioLink.status == "active",
                        select(BalanceReading.id)
                        .where(
                            BalanceReading.connection_account_id == ConnectionAccount.id,
                            BalanceReading.reading_date == today,
                        )
                        .exists(),
                    )
                    .order_by(PortfolioLink.id)
                )
            ).scalars()
        )
    except Exception as exc:
        await db.rollback()
        logger.error(
            "portfolio links of connection %s not listed (%s)", connection_id, type(exc).__name__
        )
        return
    for link_id in ids:
        try:
            link = await db.get(PortfolioLink, link_id, populate_existing=True)
            if link is None:
                continue
            await apply_link(db, link, today=today, now=now, lapse=True)
            await db.commit()
        except Exception as exc:
            # The class name only: an exception's text can quote what is held.
            await db.rollback()
            logger.error(
                "portfolio link %s: the read was not applied (%s)", link_id, type(exc).__name__
            )
            await _mark_problem(db, link_id)


async def _mark_problem(db: AsyncSession, link_id: int) -> None:
    try:
        link = await db.get(PortfolioLink, link_id, populate_existing=True)
        if link is not None:
            link.problem = PROBLEM
            await db.commit()
    except Exception as exc:
        await db.rollback()
        logger.error(
            "portfolio link %s: the problem was not stored (%s)", link_id, type(exc).__name__
        )
