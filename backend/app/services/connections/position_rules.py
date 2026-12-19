"""What each Portfolio row of a linked brokerage account should hold (2026-12-18 positions spec §5).

Pure module — no DB, no HTTP, no clock. Given what the brokerage reported at one reading, what the
link remembers about each holding, and a small context (the product day, the ESPP lots, the
deposits, the latest prices), it answers one `Outcome` per position: the ticker it is shown as,
the shares and the cost basis its ledger row should hold, and the state to remember for the next
read. The store (position_store.py) writes what the outcomes say; the link (position_link.py)
previews the same outcomes before anything is written. Neither recomputes a figure.

The rules, in short:

- A holding becomes one position, part `all`, except the employer's stock in an awards link,
  which becomes two: the shares the ESPP lots account for (`espp`, the link's main account) and
  the rest (`rest`, its second account). A cash position is never a position.
- A holding is shown as its own symbol, or as another ticker the reader chose (a stand-in, worth
  what the plan's units are worth at every read). A holding with no public quote whose symbol a
  quote-fed security already has waits for the reader's choice.
- Its cost is reported by the brokerage, paid for the ESPP lots, nothing (award shares counted as
  income), or else carried in dollars from one read to the next. A cost the brokerage stops
  reporting is carried on from the row's last cost: the one it reported, or the reader's own,
  which stays stored and is the cost again when the brokerage reports one again.
- A figure of the reader's stands until the first read on or after the 1st of the next month,
  unless kept.
- A holding is never removed on a doubtful answer: one the brokerage stops listing goes only when
  whole answers of two different days' readings miss it.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from decimal import ROUND_DOWN, ROUND_HALF_DOWN, ROUND_HALF_UP, Decimal

from app.services.connections.providers.base import Deposit, Holding

# The parts of a holding (portfolio_link_positions.part).
ALL, ESPP, REST = "all", "espp", "rest"
# Which Portfolio account of the link a position is kept in: the link's `account`, or its
# `rest_account` (an awards link only).
MAIN, OTHER = "main", "rest"
# Where a position's cost comes from (portfolio_link_positions.cost_source).
REPORTED, LOTS, CARRIED, NONE = "reported", "lots", "carried", "none"
# What the award shares of an awards link cost (portfolio_links.award_cost).
AWARD_CLOSE, AWARD_NONE = "close", "none"
# How a security the position is shown as must be created, when none has its ticker (§6.4).
QUOTE_FED, MANUAL_PRICED = "quote", "manual"
# Why a position stays exactly as it was at this read.
UNREAD = "unread"  # the brokerage's count of it could not be read
UNVALUED = "unvalued"  # a stand-in with no price or no quote to convert its units by
MISSING = "missing"  # the brokerage no longer lists it, and it is not yet removed (§5.7)
# The reader's figures, named in Outcome.lapsed.
SHARES, COST = "shares", "cost"

# A ticker a security can be created with (securities.ticker is varchar(20)).
TICKER = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,19}$")
# What a link remembers a holding under (portfolio_link_positions.symbol is varchar(64), wider
# than a ticker: a plan fund's code is no ticker and waits for a stand-in). A symbol longer than
# that cannot be remembered, so it is not a position: failing the whole link over it would stop
# every other holding with it.
SYMBOL_LENGTH = 64
# An answer is whole when what it lists adds up to the balance within this much (§5.7): the
# total and the prices are refreshed at different moments, and differed by up to 5% when seen.
WHOLE_FLOOR = Decimal("5")
WHOLE_SHARE = Decimal("0.10")
# A deposit's day with no close takes the nearest earlier close no further back than this.
CLOSE_LOOKBACK_DAYS = 7

ZERO = Decimal("0")
CENT = Decimal("0.01")
UNIT = Decimal("0.000001")
PER_SHARE = Decimal("0.0001")
# portfolio_link_positions.cost, carried_cost and follow_cost are Numeric(14,2): a cost basis at
# or past this cannot be stored.
COST_LIMIT = Decimal("1e12")


@dataclass(frozen=True)
class Remembered:
    """What a link remembers about one position (portfolio_link_positions, §4.2).

    The settings and state of §5.1 decide this read. The figures of the last read are given back
    unchanged when this read leaves the position as it was (a count not read, a stand-in that
    cannot be valued, a holding no longer listed), so an outcome always carries a whole row."""

    part: str
    symbol: str
    # Settings and state.
    shown_as: str | None = None
    left_off: bool = False
    carried_cost: Decimal | None = None
    carried_units: Decimal | None = None
    own_shares: Decimal | None = None
    own_shares_on: date | None = None
    own_shares_keep: bool = False
    own_cost: Decimal | None = None
    own_cost_on: date | None = None
    own_cost_keep: bool = False
    missing_since: date | None = None
    # What the last read found and made of it.
    name: str | None = None
    kind: str | None = None
    exchange: str | None = None
    units: Decimal | None = None
    price: Decimal | None = None
    reported_cost: Decimal | None = None
    shares: Decimal | None = None
    cost: Decimal | None = None
    follow_shares: Decimal | None = None
    follow_cost: Decimal | None = None
    quote: Decimal | None = None


@dataclass(frozen=True)
class LotHeld:
    """One ESPP lot held on the product day: its shares and what one cost."""

    units: Decimal
    price: Decimal


@dataclass(frozen=True)
class Context:
    """Everything else a read is decided by (§5.1)."""

    today: date  # the product day
    lapse: bool = False  # True only when a successful read is being applied (§5.6)
    awards: bool = False  # the link names a rest_account
    employer: str | None = None  # the ESPP ticker
    award_cost: str = AWARD_CLOSE
    lots: tuple[LotHeld, ...] = ()  # the ESPP lots held on `today`
    deposits: tuple[Deposit, ...] | None = None  # the employer's deposits; None when not read
    quotes: Mapping[str, Decimal] = field(default_factory=dict)  # latest price by ticker
    closes: Mapping[date, Decimal] = field(default_factory=dict)  # the employer's daily closes
    # For each ticker that has a security: whether it is manual-priced. A ticker absent from
    # it has no security.
    manual: Mapping[str, bool] = field(default_factory=dict)
    whole: bool = False  # the answer adds up (is_whole)
    # The day of the reading being worked out; `today` when not given. A holding no longer
    # listed is removed only by a reading of a later day than the one that first missed it
    # (§5.7): the same reading applied again on a later day is still one reading.
    read_on: date | None = None

    @property
    def reading_day(self) -> date:
        return self.read_on if self.read_on is not None else self.today


@dataclass(frozen=True)
class Added:
    """Units a carried cost grew by, and what they cost: matched to one deposit, or not."""

    on: date | None  # the deposit's day; None for units no deposit explains
    units: Decimal
    of: Decimal | None  # the deposit's own units, when one explains them
    close: Decimal  # what one unit cost: the close of the deposit's day, else the read's price
    cost: Decimal  # in cents


@dataclass(frozen=True)
class Outcome:
    """What one position comes to at this read: enough for the store to write its ledger row and
    its portfolio_link_positions row, and for the link's preview to show it, with nothing to
    work out again.

    Identity and where it goes:
      part, symbol — the position (with the link, its key).
      account — MAIN or OTHER: which Portfolio account of the link keeps it.
      name, kind, exchange — as reported (as remembered when the brokerage no longer lists it).
      ticker — what its row is under; None when it has no row to be under (needs_choice, cash).
      create — QUOTE_FED or MANUAL_PRICED when no security has `ticker` yet, else None.
      stand_in — shown as another ticker than its own symbol.

    What happens to it:
      present — the reading lists its symbol (with any count, zero included).
      remove — its row and its remembered state go now (zero units, a part the link no longer
        divides by, a holding now the cash position, or missing from a reading of a later day).
      cash — the account's cash position: never a row, listed as left out.
      held_over — UNREAD, UNVALUED or MISSING when the row and state stay exactly as they were;
        the figures below are then the remembered ones.
      needs_choice — no usable ticker: no row until the reader chooses one.
      lapsed — SHARES and/or COST: the reader's figures that lapsed at this read.

    The row of §4.2 to store (the reader's figures after any lapse):
      shown_as, left_off; units, price, reported_cost (as read, brokerage units for a stand-in);
      held, lot_units (the employer's whole count and the lots' units, for the parts of an
      awards link); carried_cost, carried_units; added (the parts a carried cost grew by at this
      read, empty when it did not grow); own_shares, own_shares_on, own_shares_keep, own_cost,
      own_cost_on, own_cost_keep; follow_shares, follow_cost (what the row would hold with no
      figure of the reader's); quote (the stand-in's price used); shares, cost (what the row
      holds: None = no row, or the row as it was when the cost cannot be worked out this read);
      cost_source; missing_since.

    The store writes a ledger row only for an outcome with a ticker, shares above zero and a
    cost, not left off and not removed."""

    part: str
    symbol: str
    account: str
    name: str | None
    kind: str | None
    exchange: str | None
    ticker: str | None
    create: str | None
    stand_in: bool
    present: bool
    remove: bool
    cash: bool
    held_over: str | None
    needs_choice: bool
    lapsed: tuple[str, ...]
    shown_as: str | None
    left_off: bool
    units: Decimal | None
    price: Decimal | None
    reported_cost: Decimal | None
    held: Decimal | None
    lot_units: Decimal | None
    carried_cost: Decimal | None
    carried_units: Decimal | None
    added: tuple[Added, ...]
    own_shares: Decimal | None
    own_shares_on: date | None
    own_shares_keep: bool
    own_cost: Decimal | None
    own_cost_on: date | None
    own_cost_keep: bool
    follow_shares: Decimal | None
    follow_cost: Decimal | None
    quote: Decimal | None
    shares: Decimal | None
    cost: Decimal | None
    cost_source: str
    missing_since: date | None


def _cents(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO


def _units(value: Decimal) -> Decimal:
    return value.quantize(UNIT, rounding=ROUND_HALF_UP) + ZERO


def lapse_day(on: date) -> date:
    """The 1st of the month after `on`: from that product day a figure set on `on` lapses."""
    return date(on.year + 1, 1, 1) if on.month == 12 else date(on.year, on.month + 1, 1)


def _lapses(on: date | None, keep: bool, today: date) -> bool:
    return on is not None and not keep and today >= lapse_day(on)


def row_figures(shares: Decimal, cost: Decimal) -> tuple[Decimal, Decimal | None]:
    """The price and fees of a link's ledger row holding `shares` at a cost basis of `cost`
    (§4.6). The price is rounded DOWN to four places, so `shares × price` never passes `cost`,
    and what is left is fees in cents (None when nothing is), never negative. The remainder is
    rounded HALF DOWN: the fold's `shares × price + fees` is then within half a cent of `cost`,
    and exactly half a cent only BELOW it, so to the cent half up (how Holdings and the link's
    preview round a fold's cost basis) it is `cost`, whatever `shares` is."""
    price = (cost / shares).quantize(PER_SHARE, rounding=ROUND_DOWN) + ZERO
    fees = (cost - shares * price).quantize(CENT, rounding=ROUND_HALF_DOWN) + ZERO
    return price, (fees if fees != ZERO else None)


def is_whole(
    holdings: Sequence[Holding] | None, cash: Decimal | None, balance: Decimal | None
) -> bool:
    """Whether an answer can be trusted to list everything the account holds (§5.7): every
    holding has a count and a price, and their value plus the cash is the balance within
    max($5, 10% of the balance). Cash not read counts as none; the cash position (a money
    market) is a holding like any other here."""
    if holdings is None or balance is None:
        return False
    total = cash if cash is not None else ZERO
    for held in holdings:
        if held.units is None or held.price is None:
            return False
        total += held.units * held.price
    return abs(total - balance) <= max(WHOLE_FLOOR, abs(balance) * WHOLE_SHARE)


def _close_on(day: date, closes: Mapping[date, Decimal]) -> Decimal | None:
    for back in range(CLOSE_LOOKBACK_DAYS + 1):
        close = closes.get(day - timedelta(days=back))
        if close is not None:
            return close
    return None


def added_cost(
    units: Decimal,
    *,
    price: Decimal | None,
    deposits: Sequence[Deposit] | None,
    closes: Mapping[date, Decimal],
    by_deposits: bool,
) -> tuple[Decimal, tuple[Added, ...]] | None:
    """What `units` new units cost (§5.5 `added`), with the parts it is made of; None when it
    cannot be worked out (a unit to cost with no close and no price).

    With `by_deposits` (the award shares of an awards link, costed at the close) the units are
    matched to the award deposits newest first, each deposit giving at most its own units, and
    cost the employer's close on the deposit's day (the nearest earlier close within a week, or
    the read's price when there is none). Units no deposit explains, and every unit otherwise,
    cost the read's price: a contribution buys at about the day's price, and the read is daily."""
    parts: list[Added] = []
    left = units
    if by_deposits and deposits:
        awarded = sorted((d for d in deposits if d.award), key=lambda d: d.on, reverse=True)
        for deposit in awarded:
            if left <= ZERO:
                break
            taken = min(left, deposit.units)
            close = _close_on(deposit.on, closes) or price
            if close is None:
                return None
            parts.append(Added(deposit.on, taken, deposit.units, close, _cents(taken * close)))
            left -= taken
    if left > ZERO:
        if price is None:
            return None
        parts.append(Added(None, left, None, price, _cents(left * price)))
    return sum((part.cost for part in parts), ZERO), tuple(parts)


def _shown(
    symbol: str, exchange: str | None, shown_as: str | None, manual: Mapping[str, bool]
) -> tuple[str | None, str | None]:
    """The ticker a position is shown as (§5.2) and how its security must be created when none
    has it; (None, None) when it needs the reader's choice."""
    if shown_as is not None and shown_as != symbol:
        # A stand-in must name a security; one deleted since it was chosen waits for a choice.
        return (shown_as, None) if shown_as in manual else (None, None)
    public = exchange is not None
    if symbol in manual:
        # A security with its symbol: a public holding is it; a holding with no public quote is
        # it only when it is priced by hand, never a quote-fed security that shares the name.
        return (symbol, None) if public or manual[symbol] else (None, None)
    if TICKER.match(symbol) is None:
        return None, None
    return symbol, QUOTE_FED if public else MANUAL_PRICED


def _cost_source(part: str, reported: Decimal | None, award_cost: str) -> str:
    if part == ESPP:
        return LOTS
    if reported is not None:
        return REPORTED
    if part == REST and award_cost == AWARD_NONE:
        return NONE
    return CARRIED


def _base(
    part: str, symbol: str, account: str, mem: Remembered, context: Context, *, present: bool
) -> Outcome:
    """The outcome that leaves the position exactly as remembered."""
    ticker, create = _shown(symbol, mem.exchange, mem.shown_as, context.manual)
    return Outcome(
        part=part,
        symbol=symbol,
        account=account,
        name=mem.name,
        kind=mem.kind,
        exchange=mem.exchange,
        ticker=ticker,
        create=create,
        stand_in=ticker is not None and ticker != symbol,
        present=present,
        remove=False,
        cash=False,
        held_over=None,
        needs_choice=ticker is None,
        lapsed=(),
        shown_as=mem.shown_as,
        left_off=mem.left_off,
        units=mem.units,
        price=mem.price,
        reported_cost=mem.reported_cost,
        held=None,
        lot_units=None,
        carried_cost=mem.carried_cost,
        carried_units=mem.carried_units,
        added=(),
        own_shares=mem.own_shares,
        own_shares_on=mem.own_shares_on,
        own_shares_keep=mem.own_shares_keep,
        own_cost=mem.own_cost,
        own_cost_on=mem.own_cost_on,
        own_cost_keep=mem.own_cost_keep,
        follow_shares=mem.follow_shares,
        follow_cost=mem.follow_cost,
        quote=mem.quote,
        shares=mem.shares,
        cost=mem.cost,
        cost_source=_cost_source(part, mem.reported_cost, context.award_cost),
        missing_since=mem.missing_since,
    )


def _held_over(base: Outcome, mem: Remembered, why: str, **changes) -> Outcome:
    """The position stays as it was at this read (`why`), but for what the reader has decided
    since, which does not wait for the read that can next count or value the holding:

    - a carried cost they set with no count beside it ("as of now", §5.5) is the cost of its
      row at once, and that read carries it on unchanged. Under a share count of theirs the row
      holds their count at the figure's average for the shares it last followed, as a read
      would make it; with no such count to scale by, the figure itself;
    - award shares they chose to count at no cost cost nothing at once, unless an average cost
      of theirs stands.

    A position with no row has none to give a cost to."""
    if base.shares is None or base.cost is None:
        return replace(base, held_over=why, **changes)
    if base.cost_source == CARRIED and mem.carried_cost is not None and mem.carried_units is None:
        cost = mem.carried_cost
        if mem.own_shares is not None and mem.follow_shares is not None and mem.follow_shares > 0:
            cost = _cents(base.shares * mem.carried_cost / mem.follow_shares)
        changes |= {"cost": cost, "follow_cost": mem.carried_cost}
    elif base.cost_source == NONE and mem.own_cost is None:
        changes |= {"cost": _cents(ZERO), "follow_cost": _cents(ZERO)}
    return replace(base, held_over=why, **changes)


def _carry(
    units: Decimal,
    mem: Remembered,
    price: Decimal | None,
    context: Context,
    by_deposits: bool,
) -> tuple[Decimal | None, Decimal | None, tuple[Added, ...]]:
    """The carry rule (§5.5): the carried cost and the brokerage units it covers after this
    read, and what it grew by. Nothing is carried when units to add have no cost this read, or
    a cost that would take the figure past what a cost basis can hold (COST_LIMIT)."""
    carried, covered = mem.carried_cost, mem.carried_units
    if carried is not None and covered is None:
        # A carried cost the reader set with no count beside it is "as of now".
        return carried, units, ()
    if carried is not None and covered is not None and units <= covered:
        if units == covered:
            return carried, covered, ()
        # Shares that leave take their average cost.
        return _cents(carried * units / covered), units, ()
    before, start = (ZERO, ZERO) if carried is None or covered is None else (carried, covered)
    grown = added_cost(
        units - start,
        price=price,
        deposits=context.deposits,
        closes=context.closes,
        by_deposits=by_deposits,
    )
    if grown is None or _cents(before + grown[0]) >= COST_LIMIT:
        return carried, covered, ()
    return _cents(before + grown[0]), units, grown[1]


def was_reported(mem) -> bool:
    """Whether the last read found a reported cost for the position, with the cost and the
    units it came to (a Remembered, or a stored position): a cost carried from this read on
    starts from those (§5.5)."""
    return mem.reported_cost is not None and mem.follow_cost is not None and mem.units is not None


def switch_cost(mem, own_cost: Decimal | None) -> Decimal | None:
    """The cost a carry starts from when the last read found a reported cost and this one finds
    none (§5.5), for the units that read counted; None when the last read found none. It is
    the row's cost at that read without a share count of the reader's: their own average
    (`own_cost`, when it still stands at this read) for the shares it followed, else the cost
    the brokerage reported. An average of theirs that comes to more than a cost basis can hold
    (COST_LIMIT) is no cost of any row, so the brokerage's is carried on. `mem` is a
    Remembered, or a stored position."""
    if not was_reported(mem):
        return None
    if own_cost is not None and mem.follow_shares is not None:
        theirs = _cents(own_cost * mem.follow_shares)
        if theirs < COST_LIMIT:
            return theirs
    return mem.follow_cost


def _listed(
    holding: Holding,
    part: str,
    units: Decimal,
    account: str,
    mem: Remembered,
    context: Context,
    *,
    held: Decimal | None = None,
    lot_units: Decimal | None = None,
) -> Outcome:
    """The outcome of one part of a listed holding whose units were read and are above zero."""
    symbol = holding.symbol
    base = _base(part, symbol, account, mem, context, present=True)
    base = replace(base, held=held, lot_units=lot_units, missing_since=None)

    # A stand-in's units are converted by its ticker's price: with no price or no quote it
    # cannot be, and stays as it was.
    quote = context.quotes.get(base.ticker) if base.stand_in and base.ticker else None
    if base.stand_in and (holding.price is None or quote is None or quote <= ZERO):
        return _held_over(base, mem, UNVALUED)

    lapsed: list[str] = []
    own_shares, own_shares_on, own_shares_keep = (
        mem.own_shares,
        mem.own_shares_on,
        mem.own_shares_keep,
    )
    own_cost, own_cost_on, own_cost_keep = mem.own_cost, mem.own_cost_on, mem.own_cost_keep
    if context.lapse and _lapses(own_shares_on, own_shares_keep, context.today):
        own_shares, own_shares_on, own_shares_keep = None, None, False
        lapsed.append(SHARES)
    if context.lapse and _lapses(own_cost_on, own_cost_keep, context.today):
        own_cost, own_cost_on, own_cost_keep = None, None, False
        lapsed.append(COST)

    source = _cost_source(part, holding.cost, context.award_cost)
    outcome = replace(
        base,
        units=units,
        price=holding.price,
        reported_cost=holding.cost,
        cost_source=source,
        lapsed=tuple(lapsed),
        own_shares=own_shares,
        own_shares_on=own_shares_on,
        own_shares_keep=own_shares_keep,
        own_cost=own_cost,
        own_cost_on=own_cost_on,
        own_cost_keep=own_cost_keep,
    )
    if base.needs_choice:
        # No row, so nothing to follow and nothing carried until the reader chooses.
        return replace(outcome, follow_shares=None, follow_cost=None, quote=None)

    if base.stand_in:
        assert holding.price is not None and quote is not None
        follow_shares = _units(units * holding.price / quote)
    else:
        follow_shares = units

    carried, covered, added = mem.carried_cost, mem.carried_units, ()
    if source == LOTS:
        paid = sum((lot.units * lot.price for lot in context.lots), ZERO)
        whole_lots = sum((lot.units for lot in context.lots), ZERO)
        follow_cost: Decimal | None = _cents(
            paid if units >= whole_lots else paid * units / whole_lots
        )
    elif source == REPORTED:
        assert holding.cost is not None
        follow_cost = _cents(units * holding.cost)
    elif source == NONE:
        follow_cost = _cents(ZERO)
    else:
        by_deposits = part == REST and context.award_cost == AWARD_CLOSE
        start = mem
        last = switch_cost(mem, own_cost)
        if last is not None:
            # The brokerage reported a cost at the last read and no longer does: the carry
            # starts from the row's cost then, for the units it covered, never from a carried
            # figure older than that. Where the reader's average was that cost, theirs is
            # what is carried on, so the row's cost does not move at the switch for the same
            # count. From here the cost is a dollar total (which they can set); their average
            # stays stored and stands aside (a carried cost has no figure per share), lapsing
            # like any other, and is the cost again when the brokerage reports one again.
            start = replace(mem, carried_cost=last, carried_units=mem.units)
        carried, covered, added = _carry(units, start, holding.price, context, by_deposits)
        follow_cost = carried

    shares = own_shares if own_shares is not None else follow_shares
    if follow_cost is None:
        # No cost to give it: the row stays as it was (none, for a holding never costed).
        shares, cost = mem.shares, mem.cost
    elif own_cost is not None and source != CARRIED:
        cost = _cents(shares * own_cost)
    elif own_shares is not None:
        # The reader's count at the brokerage's average.
        cost = _cents(shares * follow_cost / follow_shares) if follow_shares > ZERO else follow_cost
    else:
        cost = follow_cost
    return replace(
        outcome,
        carried_cost=carried,
        carried_units=covered,
        added=added,
        follow_shares=follow_shares,
        follow_cost=follow_cost,
        quote=quote,
        shares=shares,
        cost=cost,
    )


def _parts(
    holding: Holding, context: Context, lot_units: Decimal | None
) -> list[tuple[str, str, Decimal | None]]:
    """The positions a listed holding makes (§5.2, §5.4): (part, account, units). The employer's
    stock in an awards link (`lot_units` given) is divided by the ESPP lots: the lots' shares,
    as far as the account holds them, then the rest. Every other holding is one part."""
    if lot_units is None:
        return [(ALL, OTHER if context.awards else MAIN, holding.units)]
    if holding.units is None:
        return [(ESPP, MAIN, None), (REST, OTHER, None)]
    espp = min(holding.units, lot_units)
    return [(ESPP, MAIN, espp), (REST, OTHER, holding.units - espp)]


def work_out(
    holdings: Sequence[Holding], remembered: Sequence[Remembered], context: Context
) -> list[Outcome]:
    """One outcome per position: each part of each listed holding (in the reading's order), then
    each remembered position the reading does not account for (in the order given).

    A listed holding with zero units (or an awards part that comes to zero) is removed at once
    when remembered, and says nothing when not. A remembered part the reading lists the symbol
    of but no longer makes (the link stopped or started dividing it, or it became the cash
    position) is removed at once. A remembered position whose symbol is not listed at all goes
    only by §5.7: marked missing (on the reading's day) at the first whole answer that misses
    it, removed at a whole answer of a reading of a later day."""
    by_key = {(mem.part, mem.symbol): mem for mem in remembered}
    listed = {held.symbol for held in holdings}
    made: set[tuple[str, str]] = set()
    outcomes: list[Outcome] = []

    for holding in holdings:
        symbol = holding.symbol
        if holding.cash_equivalent:
            made.add((ALL, symbol))
            outcomes.append(_cash(holding, context, removed=(ALL, symbol) in by_key))
            continue
        if len(symbol) > SYMBOL_LENGTH:
            continue
        divided = context.awards and context.employer == symbol
        lot_units = sum((lot.units for lot in context.lots), ZERO) if divided else None
        for part, account, units in _parts(holding, context, lot_units):
            key = (part, symbol)
            made.add(key)
            mem = by_key.get(key)
            if units == ZERO:
                if mem is not None:
                    gone = _base(part, symbol, account, mem, context, present=True)
                    outcomes.append(replace(gone, remove=True))
                continue
            # What the brokerage says of the holding now; the rest as remembered.
            described = replace(
                mem or Remembered(part=part, symbol=symbol),
                name=holding.name,
                kind=holding.kind,
                exchange=holding.exchange,
            )
            if units is None:
                base = _base(part, symbol, account, described, context, present=True)
                outcomes.append(_held_over(base, described, UNREAD, missing_since=None))
                continue
            outcomes.append(
                _listed(
                    holding,
                    part,
                    units,
                    account,
                    described,
                    context,
                    held=holding.units if divided else None,
                    lot_units=lot_units,
                )
            )

    for mem in remembered:
        key = (mem.part, mem.symbol)
        if key in made:
            continue
        account = OTHER if context.awards and mem.part != ESPP else MAIN
        if mem.symbol in listed:
            gone = _base(mem.part, mem.symbol, account, mem, context, present=True)
            outcomes.append(replace(gone, remove=True))
            continue
        base = _base(mem.part, mem.symbol, account, mem, context, present=False)
        if not context.whole:
            outcomes.append(_held_over(base, mem, MISSING))
        elif mem.missing_since is not None and mem.missing_since < context.reading_day:
            outcomes.append(replace(base, remove=True))
        else:
            since = mem.missing_since or context.reading_day
            outcomes.append(_held_over(base, mem, MISSING, missing_since=since))
    return outcomes


def _cash(holding: Holding, context: Context, *, removed: bool) -> Outcome:
    """The account's cash position: left out, its units and price kept to say what it is worth.
    A position remembered under its symbol is removed: it became the cash position."""
    blank = Remembered(
        part=ALL,
        symbol=holding.symbol,
        name=holding.name,
        kind=holding.kind,
        exchange=holding.exchange,
        units=holding.units,
        price=holding.price,
        reported_cost=holding.cost,
    )
    base = _base(
        ALL, holding.symbol, OTHER if context.awards else MAIN, blank, context, present=True
    )
    return replace(
        base,
        ticker=None,
        create=None,
        stand_in=False,
        needs_choice=False,
        cash=True,
        remove=removed,
    )
