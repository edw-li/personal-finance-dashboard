"""Linking a brokerage account to Portfolio accounts (2026-12-18 portfolio positions spec §7).

One planning function, plan_link, answers both the preview and the save: it checks the body,
fills in what the reader left to the defaults (the stored settings of a linked account, the
suggested stand-ins of a first link, the carried cost seed), works the newest reading out with
the very context the store applies it with (position_store.read_context), and compares that
with the fold of what the Portfolio accounts hold now. So a body that was previewed saves
exactly what was shown.

- preview writes nothing (tests/test_sandbox_purity.py walks it under forbid_writes).
- save_link does §7.2 in the caller's one transaction: the typed rows the link takes over are
  kept in `portfolio_links.before` and deleted, the link and its settings are stored, the
  reading is applied (quietly: the save records one `linked` line of its own), and the
  automatic dividends of the stand-ins are deleted.
- remove_link undoes a link (§7.4), its rows kept as typed rows or the rows from before put
  back; remove_login_links does the first for every link of a login that is being removed.

Refusals are mapping.Refused (422 with the sentence) and mapping.NotFound (404); a save of an
account whose holdings cannot seed a link is NotReady (409). Nothing here commits, and nothing
held is logged.
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import delete, func, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    INVERTED_KINDS,
    BalanceReading,
    Connection,
    ConnectionAccount,
    DividendPayment,
    EsppLot,
    PortfolioAccount,
    PortfolioLink,
    PortfolioLinkPosition,
    PositionTransaction,
    Security,
)
from app.schemas.connections import (
    PortfolioLinkIn,
    PortfolioLinkPreviewOut,
    PreviewAwardsOut,
    PreviewCarriedOut,
    PreviewCarriedPartOut,
    PreviewFiguresOut,
    PreviewLeftOutOut,
    PreviewLotOut,
    PreviewRowOut,
    PreviewStandInOut,
    PreviewTilesOut,
)
from app.services.connections.holding import costs_read, deposits_from_json, holdings_from_json
from app.services.connections.holding_preview import plain
from app.services.connections.mapping import COUNTS_SHARES, NotFound, Refused
from app.services.connections.position_guards import release_orphans
from app.services.connections.position_rules import (
    ALL,
    AWARD_CLOSE,
    CARRIED,
    MAIN,
    REST,
    UNVALUED,
    Added,
    Outcome,
    Remembered,
    added_cost,
    switch_cost,
    was_reported,
    work_out,
)
from app.services.connections.position_store import (
    apply_link,
    last_row,
    prices_known,
    read_context,
    record_change,
    remembered_of,
    row_of,
    wants_row,
)
from app.services.connections.providers.base import Holding
from app.services.employer_ticker import read_employer_ticker
from app.services.ordering import SORT_INDEX_STEP, next_sort_index, order_lock
from app.services.portfolio_accounts import resolve_portfolio_account
from app.services.portfolio_calc import Position, fold_transactions

ZERO = Decimal("0")
CENT = Decimal("0.01")
UNIT = Decimal("0.000001")
PER_SHARE = Decimal("0.0001")
# portfolio_accounts.label is varchar(80).
LABEL_MAX = 80
# A suggested stand-in's value is within this share of the fund's (spec §7.1).
SUGGEST_WITHIN = Decimal("0.25")

NOT_READY = "Read balances now first: this account's holdings have not been read since the update."
NOT_ELIGIBLE = (
    "Only a brokerage account read through SnapTrade can keep Portfolio accounts up to date."
)
LABEL_SIZE = "A Portfolio account name is 1 to 80 characters."
SAME_LABEL = "Choose two different Portfolio accounts: one for ESPP shares, one for the rest."
KEPT_BY = "{label} is already kept up to date by {name}."
NO_EMPLOYER = "Set the ESPP ticker in Settings first: the two accounts divide that stock's shares."
NOT_HELD = "This account does not hold {ticker}, so there are no ESPP shares to divide."
UNKNOWN_TICKER = "No security has the ticker {ticker}."
SHOWN_TWICE = "Two holdings in {label} cannot both be shown as {ticker}."
NOT_CARRIED = "The cost of {symbol} is not carried in dollars, so it cannot be set here."
NEGATIVE_COST = "A cost basis cannot be below zero."
MOVED = (
    "This account already keeps {old} up to date. Choose Not on Portfolio to stop that first, "
    "then link it again."
)


class NotReady(Exception):
    """The account's newest reading cannot seed a link; `message` says what to do."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


Group = tuple[str, int]  # (Portfolio account label, security id)


@dataclass
class Plan:
    """What a body comes to: the preview, and what the save needs to write it."""

    preview: PortfolioLinkPreviewOut
    row: ConnectionAccount
    link: PortfolioLink | None
    account: str = ""
    rest_account: str | None = None
    award_cost: str = AWARD_CLOSE
    # The settings each position is to be stored with (shown_as, left_off, carried cost).
    remembered: dict[tuple[str, str], Remembered] = field(default_factory=dict)
    cost_sources: dict[tuple[str, str], str] = field(default_factory=dict)
    # Groups whose rows the link takes over (their typed rows are deleted), groups no longer
    # held that go, and groups no longer held that stay as typed rows.
    claimed: set[Group] = field(default_factory=set)
    removed: set[Group] = field(default_factory=set)
    kept: set[Group] = field(default_factory=set)
    # (stand-in ticker, label) of every position shown as another ticker.
    stand_ins: set[tuple[str, str]] = field(default_factory=set)
    # Positions no row can be worked out for at this reading (a stand-in with no price or no
    # quote, a count not read, a carried cost that cannot be seeded) whose typed position the
    # link takes over as it stands: their remembered shares and cost are the typed fold's, so
    # the link's row holds those until a read can value the holding.
    taken_over: set[tuple[str, str]] = field(default_factory=set)
    # Positions whose carried cost the reader typed in the body.
    given: set[tuple[str, str]] = field(default_factory=set)
    # Whether anything a reader would call a change is in it (a re-review that changes
    # nothing records no line).
    changes: bool = False


# ── Words and figures ────────────────────────────────────────────────────────────────────────


def _cents(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO


def _units(value: Decimal) -> Decimal:
    return value.quantize(UNIT, rounding=ROUND_HALF_UP) + ZERO


def _per_share(value: Decimal) -> str:
    return format(value.quantize(PER_SHARE, rounding=ROUND_HALF_UP) + ZERO, "f")


def _shares(value: Decimal) -> str:
    return plain(_units(value))


def _figures(shares: Decimal, cost: Decimal) -> PreviewFiguresOut:
    shares, cost = _units(shares), _cents(cost)
    return PreviewFiguresOut(
        shares=_shares(shares),
        avg_cost=_per_share(cost / shares) if shares > ZERO else None,
        cost=cost,
    )


def _label(text: str) -> str:
    cleaned = text.strip()
    if not 1 <= len(cleaned) <= LABEL_MAX:
        raise Refused(LABEL_SIZE)
    return cleaned


def _not_ready(row: ConnectionAccount, link: PortfolioLink | None) -> Plan:
    return Plan(preview=PortfolioLinkPreviewOut(ready=False, reason=NOT_READY), row=row, link=link)


# ── Planning ─────────────────────────────────────────────────────────────────────────────────


async def _account(db: AsyncSession, account_id: int) -> tuple[ConnectionAccount, Connection]:
    row = await db.get(ConnectionAccount, account_id, populate_existing=True)
    if row is None:
        raise NotFound()
    connection = await db.get(Connection, row.connection_id)
    assert connection is not None
    if connection.provider != COUNTS_SHARES or row.kind in INVERTED_KINDS:
        raise Refused(NOT_ELIGIBLE)
    return row, connection


async def _link_of(db: AsyncSession, account_id: int) -> PortfolioLink | None:
    return await db.scalar(
        select(PortfolioLink)
        .where(PortfolioLink.connection_account_id == account_id)
        .execution_options(populate_existing=True)
    )


async def _labels(
    db: AsyncSession, body: PortfolioLinkIn, account_id: int
) -> tuple[str, str | None]:
    """The two labels, trimmed and checked: each 1–80 characters, not the same, and kept by no
    other brokerage account's link."""
    account = _label(body.account)
    rest = None if body.rest_account is None else _label(body.rest_account)
    if rest is not None and rest == account:
        raise Refused(SAME_LABEL)
    others = await db.execute(
        select(PortfolioLink.account, PortfolioLink.rest_account, ConnectionAccount.name)
        .join(ConnectionAccount, ConnectionAccount.id == PortfolioLink.connection_account_id)
        .where(PortfolioLink.connection_account_id != account_id)
        .order_by(PortfolioLink.id)
    )
    for kept, kept_rest, name in others:
        for label in (account, rest):
            if label is not None and label in (kept, kept_rest):
                raise Refused(KEPT_BY.format(label=label, name=name))
    return account, rest


async def _ledger(
    db: AsyncSession, labels: Sequence[str]
) -> tuple[list[PositionTransaction], dict[str, PortfolioAccount]]:
    accounts = {
        account.label: account
        for account in (
            await db.execute(select(PortfolioAccount).where(PortfolioAccount.label.in_(labels)))
        ).scalars()
    }
    if not accounts:
        return [], accounts
    txns = list(
        (
            await db.execute(
                select(PositionTransaction)
                .where(
                    PositionTransaction.portfolio_account_id.in_(
                        [account.id for account in accounts.values()]
                    )
                )
                .order_by(PositionTransaction.sort_index, PositionTransaction.id)
            )
        ).scalars()
    )
    return txns, accounts


def _folds(txns: Iterable[PositionTransaction]) -> dict[Group, Position]:
    return {
        (label, security_id): pos
        for (security_id, label), pos in fold_transactions(list(txns)).items()
    }


def _held(pos: Position | None) -> bool:
    return pos is not None and _units(pos.shares) > ZERO


def _suggest(
    holdings: Sequence[Holding],
    *,
    chosen: set[tuple[str, str]],
    taken: set[tuple[str, str]],
    label_of: dict[str, str],
    typed: dict[Group, Position],
    tickers: dict[int, Security],
    latest: dict[int, tuple[Decimal, str]],
) -> dict[str, str]:
    """The suggested stand-ins of a first link (spec §7.1): symbol -> ticker. A holding with no
    public quote and no choice of the reader's is paired with a typed position of the account
    it goes to, whose ticker no holding has, by the smallest relative difference in value,
    when that is at most 25%. Each typed position is suggested once."""
    listed = {held.symbol for held in holdings}
    pairs: list[tuple[Decimal, str, str]] = []
    for held in holdings:
        if (
            held.cash_equivalent
            or held.exchange is not None
            or held.symbol not in label_of
            or (ALL, held.symbol) in chosen
            or held.units is None
            or held.price is None
        ):
            continue
        worth = held.units * held.price
        if worth <= ZERO:
            continue
        label = label_of[held.symbol]
        for (group_label, security_id), pos in typed.items():
            security = tickers.get(security_id)
            quote = latest.get(security_id)
            if (
                group_label != label
                or security is None
                or quote is None
                or security.ticker in listed
                or (label, security.ticker) in taken
                or not _held(pos)
            ):
                continue
            difference = abs(pos.shares * quote[0] - worth) / worth
            if difference <= SUGGEST_WITHIN:
                pairs.append((difference, held.symbol, security.ticker))
    suggested: dict[str, str] = {}
    used: set[str] = set()
    for _, symbol, ticker in sorted(pairs):
        if symbol in suggested or ticker in used:
            continue
        suggested[symbol] = ticker
        used.add(ticker)
    return suggested


@dataclass(frozen=True)
class _Seed:
    cost: Decimal
    before: Decimal | None
    added: tuple[Added, ...]


def _seed(outcome: Outcome, before: Position | None, *, context, by_deposits: bool) -> _Seed | None:
    """The carried cost seed (spec §7.1): from the typed position under the same ticker, the
    shares the row will hold priced in or averaged out; None when it cannot be worked out."""
    held = outcome.follow_shares
    if held is None:
        return None
    price = outcome.quote if outcome.stand_in else outcome.price

    def added(units: Decimal):
        return added_cost(
            units,
            price=price,
            deposits=context.deposits if by_deposits else None,
            closes=context.closes,
            by_deposits=by_deposits,
        )

    if _held(before):
        assert before is not None
        shares, cost = _units(before.shares), _cents(before.cost_basis)
        if held > shares:
            grown = added(held - shares)
            if grown is None:
                return None
            return _Seed(_cents(cost + grown[0]), cost, grown[1])
        return _Seed(_cents(cost * held / shares), cost, ())
    grown = added(held)
    if grown is None:
        return None
    return _Seed(_cents(grown[0]), None, grown[1])


def _carried_out(before: Decimal | None, parts: Sequence[Added]) -> PreviewCarriedOut:
    return PreviewCarriedOut(
        before=before,
        added=_cents(sum((part.cost for part in parts), ZERO)),
        estimate=any(part.on is None for part in parts),
        parts=[
            PreviewCarriedPartOut(
                on=part.on,
                units=_shares(part.units),
                of=None if part.of is None else _shares(part.of),
                close=_per_share(part.close),
                cost=part.cost,
            )
            for part in parts
        ],
    )


def _status(
    outcome: Outcome, before: Position | None, after: tuple | None, *, taken_over: bool = False
) -> str:
    if outcome.left_off:
        return "left_off"
    if outcome.needs_choice:
        return "needs_choice"
    # A stand-in with no price to value it by is left as it is, and says so, unless the link
    # is taking a typed position over as it stands (then it is `same`). What moves in its row
    # all the same (a cost the reader types for it in the review) is said as for any other.
    unvalued = outcome.held_over == UNVALUED and not taken_over
    if after is None:
        return "unvalued"
    if not _held(before):
        return "unvalued" if unvalued else "added"
    assert before is not None
    shares, cost = after
    if abs(_units(before.shares) - shares) > UNIT:
        return "shares"
    if abs(_cents(before.cost_basis) - cost) >= CENT:
        return "cost"
    return "unvalued" if unvalued else "same"


async def plan_link(
    db: AsyncSession, account_id: int, body: PortfolioLinkIn, *, today: date
) -> Plan:
    """The one plan behind the preview and the save (spec §7.1). Raises NotFound for an
    unknown account and Refused with a sentence; a plan that is not ready carries only its
    reason. Writes nothing."""
    row, connection = await _account(db, account_id)
    link = await _link_of(db, row.id)
    account, rest = await _labels(db, body, row.id)
    if link is not None and (link.account, link.rest_account) != (account, rest):
        # A link is not moved in place (§7.3): the rows it wrote under the old labels would stay
        # as typed rows beside the new ones, and every holding would be counted twice.
        old = " and ".join(label for label in (link.account, link.rest_account) if label)
        raise Refused(MOVED.format(old=old))
    award_cost = body.award_cost or (link.award_cost if link is not None else AWARD_CLOSE)

    reading = await db.scalar(
        select(BalanceReading)
        .where(BalanceReading.connection_account_id == row.id)
        .order_by(BalanceReading.reading_date.desc())
        .limit(1)
    )
    holdings = None if reading is None else holdings_from_json(reading.holdings)
    if reading is None or holdings is None or not costs_read(reading.holdings):
        return _not_ready(row, link)
    symbols = {held.symbol for held in holdings}
    employer = await read_employer_ticker(db)
    if rest is not None and link is None:
        # Asked of a new link only. One that already keeps two accounts must stay reviewable
        # after the employer's stock is sold or the ESPP ticker cleared (it cannot be made a
        # link of one account in place, §7.3): its reads go on without either, and so does
        # its review, with nothing left to divide.
        if employer is None:
            raise Refused(NO_EMPLOYER)
        if employer not in symbols:
            raise Refused(NOT_HELD.format(ticker=employer))

    securities, latest = await prices_known(db)
    by_id = {security.id: security for security in securities.values()}
    context = await read_context(
        db,
        reading,
        holdings,
        securities,
        latest,
        rest_account=rest,
        award_cost=award_cost,
        today=today,
        lapse=False,
    )

    def label_of(outcome: Outcome) -> str:
        label = account if outcome.account == MAIN else rest
        assert label is not None
        return label

    labels = [label for label in (account, rest) if label is not None]
    txns, accounts = await _ledger(db, labels)
    folds = _folds(txns)
    typed = _folds(txn for txn in txns if txn.source != "sync")

    stored = {}
    if link is not None:
        stored = {
            (position.part, position.symbol): position
            for position in (
                await db.execute(
                    select(PortfolioLinkPosition).where(PortfolioLinkPosition.link_id == link.id)
                )
            ).scalars()
        }
    remembered = {key: remembered_of(position) for key, position in stored.items()}

    # What the reading makes, before any choice: the positions a choice can name.
    made = {
        (outcome.part, outcome.symbol): outcome
        for outcome in work_out(holdings, list(remembered.values()), context)
        if not outcome.cash and not outcome.remove and outcome.present
    }
    chosen = {}
    for entry in body.positions:
        key = (entry.part, entry.symbol.strip().upper())
        if key in made:
            chosen[key] = entry
    for key, entry in chosen.items():
        mem = remembered.get(key) or Remembered(part=key[0], symbol=key[1])
        if entry.shown_as is not None:
            shown = entry.shown_as.strip().upper()
            if shown and shown not in securities:
                raise Refused(UNKNOWN_TICKER.format(ticker=shown))
            mem = replace(mem, shown_as=shown if shown and shown != key[1] else None)
        if entry.left_off is not None:
            mem = replace(mem, left_off=entry.left_off)
        if entry.cost is not None and entry.cost < ZERO:
            raise Refused(NEGATIVE_COST)
        remembered[key] = mem

    suggested: dict[str, str] = {}
    if link is None:
        destination = {
            outcome.symbol: label_of(outcome) for outcome in made.values() if outcome.part == ALL
        }
        taken = {
            (destination[key[1]], mem.shown_as)
            for key, mem in remembered.items()
            if mem.shown_as is not None and key[1] in destination
        }
        suggested = _suggest(
            holdings,
            chosen={key for key, entry in chosen.items() if entry.shown_as is not None},
            taken=taken,
            label_of=destination,
            typed=typed,
            tickers=by_id,
            latest=latest,
        )
        for symbol, ticker in suggested.items():
            key = (ALL, symbol)
            remembered[key] = replace(
                remembered.get(key) or Remembered(part=ALL, symbol=symbol), shown_as=ticker
            )

    # The carried costs: the reader's, or the seed of one never carried before.
    first = {
        (outcome.part, outcome.symbol): outcome
        for outcome in work_out(holdings, list(remembered.values()), context)
    }
    seeds: dict[tuple[str, str], _Seed] = {}
    given: set[tuple[str, str]] = set()
    for key, outcome in first.items():
        if outcome.cash or outcome.remove:
            continue
        entry = chosen.get(key)
        if entry is not None and entry.cost is not None:
            if outcome.cost_source != CARRIED:
                raise Refused(NOT_CARRIED.format(symbol=outcome.symbol))
            # The reader's figure is the cost of record: no cost the brokerage reported at the
            # last read is carried on instead of it (position_rules.was_reported). It covers
            # the units of this reading; for a holding this reading cannot count or value, the
            # units remembered are an older count, so it has none beside it: "as of" the read
            # that next counts it (§5.5), and its row's cost at once. An average of theirs
            # standing aside since the brokerage stopped reporting a cost is dropped: this is
            # their newest figure.
            remembered[key] = replace(
                remembered.get(key) or Remembered(part=key[0], symbol=key[1]),
                carried_cost=_cents(entry.cost),
                carried_units=None if outcome.held_over is not None else outcome.units,
                reported_cost=None,
                own_cost=None,
                own_cost_on=None,
                own_cost_keep=False,
            )
            given.add(key)
            continue
        mem = remembered.get(key)
        if (
            outcome.cost_source != CARRIED
            or outcome.needs_choice
            or outcome.held_over is not None
            or (mem is not None and mem.carried_cost is not None)
            # A cost the brokerage stops reporting is carried from the one it last reported.
            or (mem is not None and was_reported(mem))
            or outcome.units is None
        ):
            continue
        security = securities.get(outcome.ticker) if outcome.ticker else None
        before = None if security is None else typed.get((label_of(outcome), security.id))
        seed = _seed(
            outcome,
            before,
            context=context,
            by_deposits=outcome.part == REST and award_cost == AWARD_CLOSE,
        )
        if seed is None:
            continue
        seeds[key] = seed
        remembered[key] = replace(
            mem or Remembered(part=key[0], symbol=key[1]),
            carried_cost=seed.cost,
            carried_units=outcome.units,
        )

    def figures_of(outcome: Outcome) -> tuple[Decimal, Decimal] | None:
        """The shares and cost the position's row holds once applied: what the outcome gives
        it, else (no cost it can be written at) what the link remembers; None for no row."""
        if not wants_row(outcome):
            return None
        figures = row_of(outcome) or last_row(remembered.get((outcome.part, outcome.symbol)))
        return None if figures is None else (figures[0], figures[1])

    outcomes = work_out(holdings, list(remembered.values()), context)

    # A holding no row can be worked out for at this reading, with a typed position under its
    # ticker, takes that position over as it stands (§7.1): its typed rows go to `before`, so
    # the link's row must hold what they held until a read can value it. Where its cost is
    # carried in dollars, the typed cost is the figure carried on from here: the first read
    # that can value the holding grows or shrinks it by the carry rule, and never replaces it
    # with what the units are worth that day. A cost the reader typed for it in this review is
    # carried instead, and is its row's cost at once (position_rules._held_over).
    taken_over: set[tuple[str, str]] = set()
    typed_cost: dict[tuple[str, str], Decimal] = {}
    for outcome in outcomes:
        key = (outcome.part, outcome.symbol)
        mem = remembered.get(key)
        if (
            outcome.cash
            or outcome.remove
            or outcome.left_off
            or outcome.needs_choice
            or outcome.ticker is None
            or outcome.ticker not in securities
            or figures_of(outcome) is not None
            or (mem is not None and (mem.shares is not None or mem.cost is not None))
        ):
            continue
        pos = typed.get((label_of(outcome), securities[outcome.ticker].id))
        if not _held(pos):
            continue
        assert pos is not None
        mem = mem or Remembered(part=key[0], symbol=key[1])
        cost = typed_cost[key] = _cents(pos.cost_basis)
        if outcome.cost_source == CARRIED and mem.carried_cost is None:
            # It covers the typed shares; a stand-in's units are the plan's, not shares, so
            # its cost has no count beside it: "as of" the first read that values it (§5.5).
            mem = replace(
                mem,
                carried_cost=cost,
                carried_units=None if outcome.stand_in else _units(pos.shares),
            )
        remembered[key] = replace(mem, shares=_units(pos.shares), cost=cost)
        taken_over.add(key)
    if taken_over:
        outcomes = work_out(holdings, list(remembered.values()), context)

    # One row per ticker per account (§5.2 rule 6).
    seen: set[tuple[str, str]] = set()
    for outcome in outcomes:
        if outcome.ticker is None or outcome.cash or outcome.remove or outcome.left_off:
            continue
        place = (label_of(outcome), outcome.ticker)
        if place in seen:
            raise Refused(SHOWN_TWICE.format(label=place[0], ticker=place[1]))
        seen.add(place)

    plan = Plan(
        preview=PortfolioLinkPreviewOut(ready=True),
        row=row,
        link=link,
        account=account,
        rest_account=rest,
        award_cost=award_cost,
        remembered=remembered,
        cost_sources={(o.part, o.symbol): o.cost_source for o in outcomes},
        taken_over=taken_over,
        given=given,
    )

    def price_after(outcome: Outcome, security: Security | None) -> Decimal | None:
        """The price the row is valued at once applied: the read's own, where the read
        writes it (§6.4), else the security's latest."""
        quote = None if security is None else latest.get(security.id)
        if (
            not outcome.stand_in
            and outcome.held_over is None
            and outcome.price is not None
            and outcome.price > ZERO
            and (
                security is None
                or security.is_manual_priced
                or quote is None
                or quote[1] == "manual"
            )
        ):
            return outcome.price
        return None if quote is None else quote[0]

    rows: list[PreviewRowOut] = []
    left_out: list[PreviewLeftOutOut] = []
    cost_after = ZERO
    value_after: Decimal | None = ZERO
    for outcome in outcomes:
        key = (outcome.part, outcome.symbol)
        if outcome.cash:
            if not outcome.remove:
                worth = (
                    None
                    if outcome.units is None or outcome.price is None
                    else _cents(outcome.units * outcome.price)
                )
                left_out.append(
                    PreviewLeftOutOut(symbol=outcome.symbol, name=outcome.name, value=worth)
                )
            continue
        if outcome.remove:
            continue  # its rows, if any, are listed below as no longer held
        label = label_of(outcome)
        security = securities.get(outcome.ticker) if outcome.ticker else None
        if outcome.ticker is not None:
            if security is not None:
                plan.claimed.add((label, security.id))
            if outcome.stand_in:
                plan.stand_ins.add((outcome.ticker, label))
        before = None if security is None else folds.get((label, security.id))
        after = figures_of(outcome)
        status = _status(outcome, before, after, taken_over=key in taken_over)
        if after is not None:
            cost_after += after[1]
            price = price_after(outcome, security)
            value_after = (
                None if value_after is None or price is None else value_after + after[0] * price
            )
        stand_in = None
        if outcome.stand_in and outcome.units is not None:
            stand_in = PreviewStandInOut(
                units=_shares(outcome.units),
                price=None if outcome.price is None else _per_share(outcome.price),
                value=None if outcome.price is None else _cents(outcome.units * outcome.price),
                quote=None if outcome.quote is None else _per_share(outcome.quote),
                suggested=suggested.get(outcome.symbol) == outcome.ticker and outcome.part == ALL,
            )
        carried = None
        if outcome.cost_source == CARRIED and not outcome.needs_choice:
            if key in seeds:
                carried = _carried_out(seeds[key].before, seeds[key].added)
            elif key in given:
                carried = _carried_out(None, ())
            elif key in typed_cost:
                carried = _carried_out(typed_cost[key], ())
            else:
                mem = stored.get(key)
                if mem is None:
                    was = None
                else:
                    # What the carry starts from: the row's last cost where the brokerage
                    # reported one then (a preview lapses nothing), else the carried figure.
                    was = switch_cost(mem, mem.own_cost)
                    if was is None:
                        was = mem.carried_cost
                carried = _carried_out(was, outcome.added)
        rows.append(
            PreviewRowOut(
                key=f"{outcome.part}:{outcome.symbol}",
                part=outcome.part,
                account=label,
                symbol=outcome.symbol,
                name=outcome.name,
                ticker=outcome.ticker,
                security_id=None if security is None else security.id,
                new_security=outcome.ticker is not None and security is None,
                public=outcome.exchange is not None,
                status=status,
                before=None if before is None else _figures(before.shares, before.cost_basis),
                after=None if after is None else _figures(*after),
                cost_source=outcome.cost_source,
                stand_in=stand_in,
                carried=carried,
                kept=False,
                realized=None,
            )
        )

    # The positions of the link's accounts that it will not write: no longer held.
    asked = None if body.keep is None else {(keep.account, keep.security_id) for keep in body.keep}
    by_group: dict[Group, list[PositionTransaction]] = {}
    for txn in txns:
        by_group.setdefault((txn.account, txn.security_id), []).append(txn)
    for group, pos in sorted(
        folds.items(), key=lambda item: (item[0][0], by_id[item[0][1]].ticker)
    ):
        if group in plan.claimed or not _held(pos):
            continue
        security = by_id[group[1]]
        if asked is None:
            kept = link is not None and any(t.source != "sync" for t in by_group[group])
        else:
            kept = group in asked
        (plan.kept if kept else plan.removed).add(group)
        realized = _cents(pos.realized_gl)
        if kept:
            cost_after += _cents(pos.cost_basis)
            quote = latest.get(security.id)
            value_after = (
                None
                if value_after is None or quote is None
                else value_after + pos.shares * quote[0]
            )
        rows.append(
            PreviewRowOut(
                key=f"removed:{group[0]}:{security.ticker}",
                part=ALL,
                account=group[0],
                symbol=security.ticker,
                name=security.name,
                ticker=security.ticker,
                security_id=security.id,
                new_security=False,
                public=not security.is_manual_priced,
                status="removed",
                before=_figures(pos.shares, pos.cost_basis),
                after=None,
                cost_source=None,
                stand_in=None,
                carried=None,
                kept=kept,
                realized=realized if realized != ZERO else None,
            )
        )

    cost_before = ZERO
    value_before: Decimal | None = ZERO
    for (_, security_id), pos in folds.items():
        cost_before += _cents(pos.cost_basis)
        if not _held(pos):
            continue
        quote = latest.get(security_id)
        value_before = (
            None if value_before is None or quote is None else value_before + pos.shares * quote[0]
        )

    tiles = dict.fromkeys(("same", "shares", "cost", "removed", "added"), 0)
    for preview_row in rows:
        if preview_row.status in tiles:
            tiles[preview_row.status] += 1

    dividends = 0
    pairs = [
        (securities[ticker].id, accounts[label].id)
        for ticker, label in plan.stand_ins
        if ticker in securities and label in accounts
    ]
    if pairs:
        dividends = int(
            await db.scalar(
                select(func.count())
                .select_from(DividendPayment)
                .where(
                    DividendPayment.source == "auto",
                    tuple_(DividendPayment.security_id, DividendPayment.portfolio_account_id).in_(
                        pairs
                    ),
                )
            )
            or 0
        )

    # Offered for an awards account, which reports no cost for the employer's stock: an ordinary
    # brokerage account that happens to hold a few of its shares reports one, and is not asked
    # to divide them. An awards link has the block whatever is reported.
    awards = None
    employer_held = next((held for held in holdings if held.symbol == employer), None)
    if (
        employer is not None
        and employer_held is not None
        and (rest is not None or employer_held.cost is None)
    ):
        lots = (
            await db.execute(
                select(EsppLot.purchase_date, EsppLot.shares, EsppLot.purchase_price)
                .where(
                    EsppLot.purchase_date <= today,
                    (EsppLot.sold_date.is_(None)) | (EsppLot.sold_date >= today),
                )
                .order_by(EsppLot.purchase_date)
            )
        ).all()
        awards = PreviewAwardsOut(
            ticker=employer,
            held=_shares(employer_held.units or ZERO),
            lot_units=_shares(sum((shares for _, shares, _ in lots), ZERO)),
            lots=[
                PreviewLotOut(
                    purchase_date=bought,
                    units=_shares(shares),
                    price=_per_share(price),
                    cost=_cents(shares * price),
                )
                for bought, shares, price in lots
            ],
            deposits_read=deposits_from_json(reading.deposits) is not None,
        )

    plan.changes = (
        link is None
        or link.status != "active"
        or (link.account, link.rest_account, link.award_cost) != (account, rest, award_cost)
        or tiles["shares"] + tiles["cost"] + tiles["added"] + len(plan.removed) > 0
        or any(
            (mem.shown_as, mem.left_off, mem.carried_cost)
            != (
                stored[key].shown_as,
                stored[key].left_off,
                stored[key].carried_cost,
            )
            if key in stored
            else (mem.shown_as is not None or mem.left_off or mem.carried_cost is not None)
            for key, mem in remembered.items()
        )
    )
    plan.preview = PortfolioLinkPreviewOut(
        ready=True,
        reason=None,
        read_on=reading.reading_date,
        read_at=reading.fetched_at,
        institution=connection.institution_name,
        account_name=row.name,
        account=account,
        rest_account=rest,
        award_cost=award_cost,
        linked=link is not None,
        new_accounts=[label for label in labels if label not in accounts],
        awards=awards,
        tiles=PreviewTilesOut(**tiles),
        cost_before=cost_before,
        cost_after=cost_after,
        value_before=None if value_before is None else _cents(value_before),
        value_after=None if value_after is None else _cents(value_after),
        rows=rows,
        left_out=left_out,
        dividends_removed=dividends,
    )
    return plan


async def preview(
    db: AsyncSession, account_id: int, body: PortfolioLinkIn, *, today: date
) -> PortfolioLinkPreviewOut:
    """What linking the account with `body` would change today (spec §7.1). Writes nothing."""
    return (await plan_link(db, account_id, body, today=today)).preview


# ── Saving ───────────────────────────────────────────────────────────────────────────────────


def _before_entry(txn: PositionTransaction, ticker: str) -> dict:
    """A typed row as `portfolio_links.before` keeps it: JSON-safe strings."""

    def text(value: Decimal | None) -> str | None:
        return None if value is None else format(value, "f")

    return {
        "ticker": ticker,
        "account": txn.account,
        "type": txn.type,
        "txn_date": None if txn.txn_date is None else txn.txn_date.isoformat(),
        "shares": text(txn.shares),
        "price": text(txn.price),
        "fees": text(txn.fees),
        "split_factor": text(txn.split_factor),
        "notes": txn.notes,
        "source": txn.source,
    }


def tiles_text(tiles: PreviewTilesOut) -> str:
    """What a save did, in the preview's own counts: each in its words, singular for one, and
    a count of none left out."""
    parts = [
        (tiles.same, "1 stays as it is", "stay as they are"),
        (tiles.shares, "1 share count changes", "share counts change"),
        (tiles.cost, "1 average cost changes", "average costs change"),
        (tiles.removed, "1 no longer held", "no longer held"),
        (tiles.added, "1 added", "added"),
    ]
    said = [one if count == 1 else f"{count} {many}" for count, one, many in parts if count]
    return ", ".join(said) or "no holdings"


def _linked_text(plan: Plan, linked: bool) -> str:
    assert plan.preview.tiles is not None
    return f"{'Reviewed' if linked else 'Linked'}: {tiles_text(plan.preview.tiles)}"


async def save_link(
    db: AsyncSession, account_id: int, body: PortfolioLinkIn, *, today: date, now: datetime
) -> None:
    """Link the account as `body` says, or apply a re-review (spec §7.2, §7.3), in the
    caller's transaction. Raises NotFound, Refused, or NotReady when the account's holdings
    cannot seed a link. Never commits."""
    plan = await plan_link(db, account_id, body, today=today)
    if not plan.preview.ready:
        raise NotReady(plan.preview.reason or NOT_READY)
    labels = [label for label in (plan.account, plan.rest_account) if label is not None]
    accounts = {label: (await resolve_portfolio_account(db, label))[0] for label in labels}

    link = plan.link
    linked = link is not None
    if link is None:
        link = PortfolioLink(connection_account_id=plan.row.id, linked_at=now)
        db.add(link)
    link.account = plan.account
    link.rest_account = plan.rest_account
    link.award_cost = plan.award_cost
    link.status = "active"
    link.paused_reason = None
    link.problem = None
    await db.flush()

    # The typed rows the link takes over, and those no longer held that are not kept, are
    # kept in `before` and deleted. Every other row of the link's accounts that is not its own
    # (a kept position, one sold out that the plan never touches) stays as a typed row of the
    # reader's with no workbook key: the importer no longer owns rows of a linked account, and
    # a key left on one would collide with the sheet row that takes it next (§6.6).
    tickers = dict((await db.execute(select(Security.id, Security.ticker))).tuples().all())
    txns = list(
        (
            await db.execute(
                select(PositionTransaction)
                .where(
                    PositionTransaction.portfolio_account_id.in_(
                        [account.id for account in accounts.values()]
                    )
                )
                .order_by(PositionTransaction.sort_index, PositionTransaction.id)
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )
    before = list(link.before or [])
    for txn in txns:
        group = (txn.account, txn.security_id)
        if txn.source == "sync" and group not in plan.kept:
            continue  # the link's own row: the application rewrites or deletes it
        if group not in plan.kept and (group in plan.claimed or group in plan.removed):
            before.append(_before_entry(txn, tickers[txn.security_id]))
            await db.delete(txn)
            continue
        if txn.source != "ui":
            txn.source = "ui"
        if txn.import_key is not None:
            txn.import_key = None
    if before != (link.before or []):
        link.before = before
    await db.flush()

    # The chosen settings and carried costs, on the positions the application reads.
    stored = {
        (position.part, position.symbol): position
        for position in (
            await db.execute(
                select(PortfolioLinkPosition)
                .where(PortfolioLinkPosition.link_id == link.id)
                .execution_options(populate_existing=True)
            )
        ).scalars()
    }
    for key, mem in plan.remembered.items():
        position = stored.get(key)
        taken_over = key in plan.taken_over
        if position is None:
            if (
                mem.shown_as is None
                and not mem.left_off
                and mem.carried_cost is None
                and not taken_over
            ):
                continue
            position = PortfolioLinkPosition(
                link_id=link.id,
                part=key[0],
                symbol=key[1],
                cost_source=plan.cost_sources.get(key, CARRIED),
                left_off=False,
                own_shares_keep=False,
                own_cost_keep=False,
                needs_choice=False,
            )
            db.add(position)
        values = {
            "shown_as": mem.shown_as,
            "left_off": mem.left_off,
            "carried_cost": mem.carried_cost,
            "carried_units": mem.carried_units,
        }
        if taken_over:
            # The typed position as it stands: the application writes the link's row with it.
            values |= {"shares": mem.shares, "cost": mem.cost}
        if key in plan.given:
            # The reader's carried cost stands over one the brokerage reported at the last
            # read, and over an average of theirs standing aside.
            values |= {
                "reported_cost": None,
                "own_cost": None,
                "own_cost_on": None,
                "own_cost_keep": False,
            }
        for name, value in values.items():
            if getattr(position, name) != value:
                setattr(position, name, value)
    await db.flush()

    await apply_link(db, link, today=today, now=now, lapse=False, quiet=True)

    # A stand-in records no dividends (§6.6): those already recorded on its position go.
    pairs = []
    for ticker, label in plan.stand_ins:
        security_id = next((sid for sid, name in tickers.items() if name == ticker), None)
        if security_id is not None:
            pairs.append((security_id, accounts[label].id))
    if pairs:
        await db.execute(
            delete(DividendPayment)
            .where(
                DividendPayment.source == "auto",
                tuple_(DividendPayment.security_id, DividendPayment.portfolio_account_id).in_(
                    pairs
                ),
            )
            .execution_options(synchronize_session=False)
        )

    if plan.changes:
        await record_change(db, link, kind="linked", text=_linked_text(plan, linked), at=now)
    await db.flush()


# ── Removing ─────────────────────────────────────────────────────────────────────────────────


async def _drop_link(db: AsyncSession, link: PortfolioLink, *, restore: bool) -> int:
    """Delete the link, its positions and its change lines; its sync rows become typed rows,
    or are deleted and the rows from before put back. Answers how many rows from before were
    skipped because their security no longer exists."""
    labels = [label for label in (link.account, link.rest_account) if label is not None]
    ids = select(PortfolioAccount.id).where(PortfolioAccount.label.in_(labels))
    synced = PositionTransaction.source == "sync"
    if restore:
        await db.execute(
            delete(PositionTransaction)
            .where(synced, PositionTransaction.portfolio_account_id.in_(ids))
            .execution_options(synchronize_session=False)
        )
    else:
        await db.execute(
            update(PositionTransaction)
            .where(synced, PositionTransaction.portfolio_account_id.in_(ids))
            .values(source="ui")
            .execution_options(synchronize_session=False)
        )
    entries = list(link.before or []) if restore else []
    await db.delete(link)
    await db.flush()

    skipped = 0
    if entries:
        await db.execute(order_lock(PositionTransaction))
        sort_index = (await db.execute(next_sort_index())).scalar_one()
        found = {
            security.ticker: security
            for security in (
                await db.execute(
                    select(Security).where(Security.ticker.in_({e["ticker"] for e in entries}))
                )
            ).scalars()
        }
        for entry in entries:
            security = found.get(entry["ticker"])
            if security is None:
                skipped += 1
                continue
            account, _ = await resolve_portfolio_account(db, entry["account"])
            db.add(
                PositionTransaction(
                    security_id=security.id,
                    portfolio_account=account,
                    type=entry["type"],
                    txn_date=None
                    if entry["txn_date"] is None
                    else date.fromisoformat(entry["txn_date"]),
                    shares=Decimal(entry["shares"]),
                    price=Decimal(entry["price"]),
                    fees=None if entry["fees"] is None else Decimal(entry["fees"]),
                    split_factor=None
                    if entry["split_factor"] is None
                    else Decimal(entry["split_factor"]),
                    notes=entry["notes"],
                    sort_index=sort_index,
                    source="ui",
                )
            )
            sort_index += SORT_INDEX_STEP
        await db.flush()
    await release_orphans(db)
    return skipped


async def remove_link(db: AsyncSession, account_id: int, *, rows: str) -> int:
    """Stop keeping the account's Portfolio accounts up to date (spec §7.4): `keep` leaves its
    rows as typed rows, `restore` puts back the rows from before the link. An account with no
    link is left as it is. Answers how many rows from before could not be put back (their
    security no longer exists). Raises NotFound. Never commits."""
    row = await db.get(ConnectionAccount, account_id)
    if row is None:
        raise NotFound()
    link = await _link_of(db, row.id)
    if link is None:
        return 0
    return await _drop_link(db, link, restore=rows == "restore")


async def remove_login_links(db: AsyncSession, connection_id: int) -> None:
    """Remove every link of a login's accounts, their rows kept as typed rows (spec §6.6): the
    login is being removed. Never commits."""
    links = list(
        (
            await db.execute(
                select(PortfolioLink)
                .join(
                    ConnectionAccount,
                    ConnectionAccount.id == PortfolioLink.connection_account_id,
                )
                .where(ConnectionAccount.connection_id == connection_id)
                .order_by(PortfolioLink.id)
            )
        ).scalars()
    )
    for link in links:
        await _drop_link(db, link, restore=False)
