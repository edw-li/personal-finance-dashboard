"""Portfolio › Manage › Positions (2026-12-18 portfolio positions spec §8): every holding, grouped
by Portfolio account, and the reader's settings and figures for a linked one.

A linked holding is read from what its link remembers (portfolio_link_positions, §4.2): its
`shares` and `cost` are what its ledger row holds (none when it has no row: left off, needing a
choice, never costed), `follow_shares` and `follow_cost` what it would hold with no figure of the
reader's. A typed holding is the fold of the account's typed rows. Both kinds sit in one group
when a linked account also keeps a typed row.

An edit stores the setting or the figure, records one `set` line per thing it changed, and applies
the link again from its newest reading, so the answer is what the next read would leave. A paused
link applies nothing: what was set is stored and waits for the link to be active again (§6.3).

Nothing here commits; the routes do, once. Nothing held is logged.
"""

from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import ColumnElement, delete, func, or_, select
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
    Security,
)
from app.schemas.portfolio import TransactionOut
from app.schemas.positions import (
    CarriedCostPatch,
    OwnCostPatch,
    OwnFigureOut,
    OwnSharesPatch,
    PositionChangeOut,
    PositionFiguresOut,
    PositionGroupOut,
    PositionLastChangeOut,
    PositionLeftOutOut,
    PositionLinkOut,
    PositionPatch,
    PositionRowOut,
    PositionsOut,
    StandsForOut,
)
from app.services.connections.holding import holdings_from_json
from app.services.connections.mapping import NotFound, Refused
from app.services.connections.position_rules import CARRIED, ESPP, LOTS, NONE, REST, lapse_day

# The record of changes' words, shared with the store so an edit reads like a read.
from app.services.connections.position_store import (
    _money,
    _per_share,
    _shares_text,
    apply_link,
    record_change,
)
from app.services.portfolio_calc import fold_transactions

ZERO = Decimal("0")
CENT = Decimal("0.01")
UNIT = Decimal("0.000001")
OWN_COST_PLACES = Decimal("0.0000000001")  # portfolio_link_positions.own_cost, Numeric(20,10)

# A link is current while its last application is this recent and nothing went wrong (§8.1).
CURRENT_FOR = timedelta(hours=72)
CHANGES_SHOWN = 50

OWN_COST_CARRIED = (
    "This holding's cost is carried in dollars: set the cost basis itself, not a cost per share."
)
NOT_CARRIED = "Only a cost carried in dollars can be set as a total; set a cost per share instead."
STILL_LISTED = (
    "The brokerage still lists this holding, so it cannot be removed; leave it off the page "
    "instead."
)


def _day_words(day: date) -> str:
    return f"{day:%b} {day.day}, {day.year}"


def _label(link: PortfolioLink, part: str) -> str:
    """The Portfolio account a position of `link` is kept in: the ESPP part and every position of
    a plain link in its account, the rest of an awards link in its second account (§5.4)."""
    if part == ESPP or link.rest_account is None:
        return link.account
    return link.rest_account


def _role(link: PortfolioLink, label: str) -> str:
    if link.rest_account is None:
        return "account"
    return "espp" if label == link.account else "rest"


def _q(value: Decimal, quantum: Decimal) -> Decimal:
    return value.quantize(quantum, rounding=ROUND_HALF_UP) + ZERO


def _average(cost: Decimal | None, shares: Decimal | None) -> Decimal | None:
    if cost is None or shares is None or shares <= ZERO:
        return None
    return cost / shares


# ── What a set of links needs to be shown ────────────────────────────────────────────────────


@dataclass
class _Facts:
    """Everything a row needs beyond its own columns, read once for every link shown."""

    today: date
    now: datetime
    institution: dict[int, str] = field(default_factory=dict)  # link id ->
    account_name: dict[int, str] = field(default_factory=dict)  # link id ->
    # The link's newest reading: units by symbol, and the cash positions left out.
    units: dict[int, dict[str, Decimal | None]] = field(default_factory=dict)
    cash: dict[int, list[PositionLeftOutOut]] = field(default_factory=dict)
    lot_units: Decimal | None = None
    securities: dict[str, Security] = field(default_factory=dict)  # by ticker
    by_read: set[int] = field(default_factory=set)  # security ids whose latest price is `manual`
    last: dict[int, PortfolioLinkChange] = field(default_factory=dict)  # position id ->


async def _facts(
    db: AsyncSession,
    links: Sequence[PortfolioLink],
    positions: Sequence[PortfolioLinkPosition],
    *,
    security_ids: Iterable[int] = (),
    today: date,
    now: datetime,
) -> _Facts:
    facts = _Facts(today=today, now=now)
    if links:
        by_account = {link.connection_account_id: link.id for link in links}
        named = await db.execute(
            select(ConnectionAccount.id, ConnectionAccount.name, Connection.institution_name)
            .join(Connection, Connection.id == ConnectionAccount.connection_id)
            .where(ConnectionAccount.id.in_(by_account))
        )
        for account_id, name, institution in named.tuples():
            facts.account_name[by_account[account_id]] = name
            facts.institution[by_account[account_id]] = institution
        newest = await db.execute(
            select(BalanceReading.connection_account_id, BalanceReading.holdings)
            .where(BalanceReading.connection_account_id.in_(by_account))
            .distinct(BalanceReading.connection_account_id)
            .order_by(BalanceReading.connection_account_id, BalanceReading.reading_date.desc())
        )
        for account_id, stored in newest.tuples():
            link_id = by_account[account_id]
            holdings = holdings_from_json(stored) or ()
            facts.units[link_id] = {held.symbol: held.units for held in holdings}
            facts.cash[link_id] = [
                PositionLeftOutOut(
                    symbol=held.symbol,
                    name=held.name,
                    value=None
                    if held.units is None or held.price is None
                    else held.units * held.price,
                )
                for held in holdings
                if held.cash_equivalent
            ]
    if any(position.part in (ESPP, REST) for position in positions):
        # The units of the ESPP lots held today, as the store divides by them (§5.4).
        facts.lot_units = await db.scalar(
            select(func.coalesce(func.sum(EsppLot.shares), ZERO)).where(
                EsppLot.purchase_date <= today,
                (EsppLot.sold_date.is_(None)) | (EsppLot.sold_date >= today),
            )
        )
    tickers = {position.shown_as or position.symbol for position in positions}
    ids = set(security_ids)
    if tickers or ids:
        found = await db.execute(
            select(Security)
            .where(or_(Security.ticker.in_(tickers), Security.id.in_(ids)))
            .execution_options(populate_existing=True)
        )
        facts.securities = {sec.ticker: sec for sec in found.scalars()}
        facts.by_read = set(
            (
                await db.execute(
                    select(LatestPrice.security_id).where(
                        LatestPrice.security_id.in_([s.id for s in facts.securities.values()]),
                        LatestPrice.source == "manual",
                    )
                )
            ).scalars()
        )
    if positions:
        newest_lines = await db.execute(
            select(PortfolioLinkChange)
            .where(PortfolioLinkChange.position_id.in_([p.id for p in positions]))
            .distinct(PortfolioLinkChange.position_id)
            .order_by(
                PortfolioLinkChange.position_id,
                PortfolioLinkChange.at.desc(),
                PortfolioLinkChange.id.desc(),
            )
        )
        facts.last = {line.position_id: line for line in newest_lines.scalars()}
    return facts


def _own(value: Decimal | None, on: date | None, keep: bool, today: date) -> OwnFigureOut | None:
    if value is None:
        return None
    # A figure stored with no day never lapses (position_rules._lapses): it reads as kept.
    until = None if keep or on is None else lapse_day(on)
    return OwnFigureOut(value=value, on=on or today, keep=keep, until=until)


def _ticker(position: PortfolioLinkPosition, facts: _Facts) -> tuple[str | None, Security | None]:
    """The ticker a position is shown as and its security; (None, None) while it needs the
    reader's choice and has none, or its chosen security has gone."""
    wanted = position.shown_as or position.symbol
    security = facts.securities.get(wanted)
    if position.needs_choice and (position.shown_as is None or security is None):
        return None, None
    return wanted, security


def _linked_row(
    position: PortfolioLinkPosition, link: PortfolioLink, facts: _Facts
) -> PositionRowOut:
    ticker, security = _ticker(position, facts)
    stand_in = ticker is not None and ticker != position.symbol
    if stand_in:
        source = "stand_in"
    elif position.part in (ESPP, REST):
        source = position.part
    else:
        source = "reported"
    has_row = position.shares is not None and position.cost is not None
    follows = None
    if position.follow_shares is not None and position.follow_cost is not None:
        follows = PositionFiguresOut(
            shares=position.follow_shares,
            avg_cost=_average(position.follow_cost, position.follow_shares),
            cost=position.follow_cost,
        )
    stands_for = None
    if stand_in and position.units is not None:
        stands_for = StandsForOut(
            symbol=position.symbol,
            name=position.name,
            units=position.units,
            price=position.price,
            quote=position.quote,
        )
    held = lot_units = None
    if position.part in (ESPP, REST):
        held = facts.units.get(link.id, {}).get(position.symbol)
        lot_units = facts.lot_units
    line = facts.last.get(position.id)
    return PositionRowOut(
        key=f"p{position.id}",
        kind="linked",
        position_id=position.id,
        security_id=None if security is None else security.id,
        ticker=ticker,
        name=position.name if security is None else security.name,
        shares=position.shares if has_row else None,
        avg_cost=_average(position.cost, position.shares) if has_row else None,
        cost_basis=position.cost if has_row else None,
        source=source,
        cost_source=position.cost_source,
        left_off=position.left_off,
        needs_choice=position.needs_choice,
        missing_since=position.missing_since,
        priced_by_read=not stand_in and security is not None and security.id in facts.by_read,
        follows=follows,
        own_shares=_own(
            position.own_shares, position.own_shares_on, position.own_shares_keep, facts.today
        ),
        # An average of the reader's stored while the cost is carried in dollars stands aside
        # (position_rules._listed): it is not a figure the row holds, so it is not shown as one.
        own_cost=None
        if position.cost_source == CARRIED
        else _own(position.own_cost, position.own_cost_on, position.own_cost_keep, facts.today),
        stands_for=stands_for,
        held=held,
        lot_units=lot_units,
        last_change=None
        if line is None
        else PositionLastChangeOut(at=line.at, text=line.text, detail=line.detail),
        transactions=[],
    )


def _typed_rows(
    account: PortfolioAccount, txns: list[PositionTransaction], facts: _Facts
) -> list[PositionRowOut]:
    """One line per security the account's typed rows hold shares of, with the rows behind it."""
    by_security: dict[int, list[PositionTransaction]] = defaultdict(list)
    for txn in txns:
        by_security[txn.security_id].append(txn)
    securities = {sec.id: sec for sec in facts.securities.values()}
    rows = []
    for position in fold_transactions(txns).values():
        if position.shares <= ZERO:
            continue
        security = securities[position.security_id]
        rows.append(
            PositionRowOut(
                key=f"t{account.id}-{security.id}",
                kind="typed",
                position_id=None,
                security_id=security.id,
                ticker=security.ticker,
                name=security.name,
                shares=position.shares,
                avg_cost=position.cost_basis / position.shares,
                cost_basis=position.cost_basis,
                source="typed",
                cost_source="typed",
                left_off=False,
                needs_choice=False,
                missing_since=None,
                priced_by_read=False,
                follows=None,
                own_shares=None,
                own_cost=None,
                stands_for=None,
                held=None,
                lot_units=None,
                last_change=None,
                transactions=[
                    TransactionOut.model_validate(txn) for txn in by_security[security.id]
                ],
            )
        )
    return rows


def _link_out(link: PortfolioLink, label: str, facts: _Facts) -> PositionLinkOut:
    if link.status == "paused":
        status, detail = "paused", link.paused_reason
    else:
        fresh = link.applied_at is not None and facts.now - link.applied_at <= CURRENT_FOR
        status = "current" if fresh and link.problem is None else "stale"
        detail = link.problem
    return PositionLinkOut(
        connection_account_id=link.connection_account_id,
        institution=facts.institution.get(link.id, ""),
        account_name=facts.account_name.get(link.id, ""),
        role=_role(link, label),
        status=status,
        read_at=link.applied_at,
        detail=detail,
    )


def _on_page(row: PositionRowOut) -> bool:
    """A line with a ledger row on the page: not left off, and with shares to show."""
    return not row.left_off and row.shares is not None


# ── The list ─────────────────────────────────────────────────────────────────────────────────


async def load_positions(
    db: AsyncSession, *, owner: ColumnElement[bool] | None, today: date, now: datetime
) -> PositionsOut:
    """Every Portfolio account in the owner scope (`owner` is the ledger's own owner clause,
    api.portfolio._owner_filter, so Positions and Transactions always agree on what an owner
    sees) that has a line on the page or a link, in label order (§8.1), and the newest
    CHANGES_SHOWN lines of the record over those groups."""
    query = select(PortfolioAccount).order_by(PortfolioAccount.label)
    if owner is not None:
        query = query.where(owner)
    accounts = list((await db.execute(query)).scalars())
    if not accounts:
        return PositionsOut(groups=[], changes=[])
    by_label = {account.label: account for account in accounts}

    typed: dict[int, list[PositionTransaction]] = defaultdict(list)
    for txn in (
        await db.execute(
            select(PositionTransaction)
            .where(
                PositionTransaction.source != "sync",
                PositionTransaction.portfolio_account_id.in_([a.id for a in accounts]),
            )
            .order_by(PositionTransaction.sort_index, PositionTransaction.id)
            .execution_options(populate_existing=True)
        )
    ).scalars():
        typed[txn.portfolio_account_id].append(txn)

    links: dict[str, PortfolioLink] = {}
    for link in (
        await db.execute(
            select(PortfolioLink)
            .where(
                or_(
                    PortfolioLink.account.in_(by_label),
                    PortfolioLink.rest_account.in_(by_label),
                )
            )
            .execution_options(populate_existing=True)
        )
    ).scalars():
        for label in (link.account, link.rest_account):
            if label in by_label:
                links[label] = link
    shown_links = {link.id: link for link in links.values()}
    positions = list(
        (
            await db.execute(
                select(PortfolioLinkPosition)
                .where(PortfolioLinkPosition.link_id.in_(shown_links))
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )
    facts = await _facts(
        db,
        list(shown_links.values()),
        positions,
        security_ids={txn.security_id for txns in typed.values() for txn in txns},
        today=today,
        now=now,
    )
    linked: dict[str, list[PositionRowOut]] = defaultdict(list)
    for position in positions:
        link = shown_links[position.link_id]
        label = _label(link, position.part)
        if label in by_label:
            linked[label].append(_linked_row(position, link, facts))

    # A line with no ticker (one needing a choice) sorts by the brokerage's symbol.
    symbols = {position.id: position.symbol for position in positions}
    groups = []
    for account in accounts:
        link = links.get(account.label)
        rows = linked[account.label] + _typed_rows(account, typed[account.id], facts)
        if link is None and not rows:
            continue
        rows.sort(key=lambda row: (row.ticker or symbols.get(row.position_id, ""), row.key))
        on_page = [row for row in rows if _on_page(row)]
        left_out: list[PositionLeftOutOut] = []
        if link is not None and _role(link, account.label) != "espp":
            left_out = facts.cash.get(link.id, [])
        groups.append(
            PositionGroupOut(
                account=account.label,
                portfolio_account_id=account.id,
                link=None if link is None else _link_out(link, account.label, facts),
                holdings=len(on_page),
                left_off=sum(1 for row in rows if row.left_off),
                cost_basis=sum(
                    (row.cost_basis for row in on_page if row.cost_basis is not None), ZERO
                ),
                left_out=left_out,
                rows=rows,
            )
        )

    labels = [group.account for group in groups]
    changes = (
        await db.execute(
            select(PortfolioLinkChange)
            .where(PortfolioLinkChange.account.in_(labels))
            .order_by(PortfolioLinkChange.at.desc(), PortfolioLinkChange.id.desc())
            .limit(CHANGES_SHOWN)
        )
    ).scalars()
    return PositionsOut(
        groups=groups,
        changes=[
            PositionChangeOut(
                id=line.id,
                at=line.at,
                account=line.account,
                ticker=line.ticker,
                kind=line.kind,
                text=line.text,
                detail=line.detail,
            )
            for line in changes
        ],
    )


async def position_row(
    db: AsyncSession, position_id: int, *, today: date, now: datetime
) -> PositionRowOut:
    """One linked position as §8.1's row, read afresh: what an edit answers."""
    position = await db.get(PortfolioLinkPosition, position_id, populate_existing=True)
    if position is None:
        raise NotFound()
    link = await db.get(PortfolioLink, position.link_id, populate_existing=True)
    assert link is not None
    facts = await _facts(db, [link], [position], today=today, now=now)
    return _linked_row(position, link, facts)


# ── Edits ────────────────────────────────────────────────────────────────────────────────────


async def _position(
    db: AsyncSession, position_id: int
) -> tuple[PortfolioLinkPosition, PortfolioLink]:
    position = await db.get(PortfolioLinkPosition, position_id, populate_existing=True)
    if position is None:
        raise NotFound()
    link = await db.get(PortfolioLink, position.link_id, populate_existing=True)
    assert link is not None  # the foreign key cascades
    return position, link


async def _institution(db: AsyncSession, link: PortfolioLink) -> str:
    return (
        await db.execute(
            select(Connection.institution_name)
            .join(ConnectionAccount, ConnectionAccount.connection_id == Connection.id)
            .where(ConnectionAccount.id == link.connection_account_id)
        )
    ).scalar_one()


async def _check_shown_as(
    db: AsyncSession, position: PortfolioLinkPosition, link: PortfolioLink, wanted: str
) -> None:
    """A stand-in names an existing security, and no other line of the same Portfolio account is
    shown as it: not another of the link's positions, nor a typed row (§5.2 item 6)."""
    label = _label(link, position.part)
    security = await db.scalar(select(Security).where(Security.ticker == wanted))
    if security is None:
        raise Refused(f"No security has the ticker {wanted}; add it on Securities first.")
    others = (
        await db.execute(
            select(PortfolioLinkPosition).where(
                PortfolioLinkPosition.link_id == link.id,
                PortfolioLinkPosition.id != position.id,
            )
        )
    ).scalars()
    for other in others:
        if _label(link, other.part) != label:
            continue
        shown = other.shown_as or (None if other.needs_choice else other.symbol)
        if shown == wanted:
            raise Refused(f"Another holding of {label} is already shown as {wanted}.")
    typed = list(
        (
            await db.execute(
                select(PositionTransaction)
                .join(
                    PortfolioAccount,
                    PortfolioAccount.id == PositionTransaction.portfolio_account_id,
                )
                .where(
                    PortfolioAccount.label == label,
                    PositionTransaction.security_id == security.id,
                    PositionTransaction.source != "sync",
                )
            )
        ).scalars()
    )
    if any(held.shares > ZERO for held in fold_transactions(typed).values()):
        raise Refused(f"{label} already holds {wanted} as a typed row.")


async def edit_position(
    db: AsyncSession, position_id: int, patch: PositionPatch, *, today: date, now: datetime
) -> None:
    """Store what `patch` sets (§8.2), one `set` line for each thing it changes, then apply the
    link again from its newest reading (without lapsing anything: this is not a read). Checks
    everything before it writes. Raises NotFound or Refused; never commits."""
    position, link = await _position(db, position_id)
    carried = position.cost_source == CARRIED
    if isinstance(patch.cost, OwnCostPatch) and carried:
        raise Refused(OWN_COST_CARRIED)
    if isinstance(patch.cost, CarriedCostPatch) and not carried:
        raise Refused(NOT_CARRIED)
    shown_as = position.shown_as
    if patch.shown_as is not None:
        wanted = patch.shown_as.strip().upper()
        shown_as = None if wanted in ("", position.symbol) else wanted
        if shown_as is not None and shown_as != position.shown_as:
            await _check_shown_as(db, position, link, shown_as)

    institution = await _institution(db, link)
    follows = "your ESPP lots" if position.part == ESPP else institution
    said: list[tuple[str, str | None]] = []

    def until(keep: bool) -> str:
        return "kept" if keep else f"until {_day_words(lapse_day(today))}"

    if shown_as != position.shown_as:
        position.shown_as = shown_as
        said.append((f"Shown as {shown_as}" if shown_as else "Shown as itself", None))
    if isinstance(patch.shares, OwnSharesPatch):
        value = _q(patch.shares.value, UNIT)
        position.own_shares, position.own_shares_on = value, today
        position.own_shares_keep = patch.shares.keep
        said.append((f"Your share count: {_shares_text(value)}", until(patch.shares.keep)))
    elif patch.shares is not None and position.own_shares is not None:
        position.own_shares, position.own_shares_on, position.own_shares_keep = None, None, False
        said.append((f"Following {follows} again", "share count"))
    if isinstance(patch.cost, OwnCostPatch):
        value = _q(patch.cost.value, OWN_COST_PLACES)
        position.own_cost, position.own_cost_on = value, today
        position.own_cost_keep = patch.cost.keep
        said.append((f"Your average cost: {_per_share(value)}", until(patch.cost.keep)))
    elif isinstance(patch.cost, CarriedCostPatch):
        # The figure of record, as of now: it covers the units of the next reading applied (no
        # count beside it, the carry rule's "as of now", §5.5), not `units`, which is the last
        # APPLIED read's and can be older than the newest reading (a paused link, a reading that
        # could not be applied). Later reads grow or shrink it from there (§5.5, §5.6).
        # It is their newest figure for the cost: an average of theirs standing aside since
        # the brokerage stopped reporting one is dropped, not kept to come back later.
        position.carried_cost = _q(patch.cost.value, CENT)
        position.carried_units = None
        position.own_cost, position.own_cost_on, position.own_cost_keep = None, None, False
        said.append((f"Cost basis set to {_money(position.carried_cost)}", "as of today"))
    elif patch.cost is not None and position.own_cost is not None:
        position.own_cost, position.own_cost_on, position.own_cost_keep = None, None, False
        if position.cost_source == NONE:
            said.append(("Back to no cost", "average cost"))
        elif carried:
            said.append(("Your average cost dropped", "the cost basis is carried in dollars"))
        else:
            who = "your ESPP lots" if position.cost_source == LOTS else institution
            said.append((f"Following {who} again", "average cost"))
    put_back = patch.left_off is False and position.left_off
    if patch.left_off is not None and patch.left_off != position.left_off:
        position.left_off = patch.left_off
        said.append(("Left off the page" if patch.left_off else "Put back on the page", None))

    for text, detail in said:
        await record_change(
            db,
            link,
            kind="set",
            text=text,
            detail=detail,
            position_id=position.id,
            ticker=position.shown_as or position.symbol,
            account=_label(link, position.part),
            at=now,
        )
    await db.flush()
    # The link's read time is its reading's (the store stamps it), so a settings change does not
    # make an old read look current.
    await apply_link(
        db, link, today=today, now=now, lapse=False, put_back=position.id if put_back else None
    )
    await db.flush()


async def remove_position(db: AsyncSession, position_id: int, *, now: datetime) -> None:
    """Remove at once a position the brokerage no longer lists (§8.3): its ledger row, what the
    link remembers of it, and a `removed` line. Raises NotFound, or Refused for a position still
    listed; never commits."""
    position, link = await _position(db, position_id)
    if position.missing_since is None:
        raise Refused(STILL_LISTED)
    label = _label(link, position.part)
    ticker = position.shown_as or position.symbol
    if position.shares is not None:
        # Only a position with a row has one to delete: one waiting for a choice may share its
        # ticker with another position's row.
        await db.execute(
            delete(PositionTransaction).where(
                PositionTransaction.source == "sync",
                PositionTransaction.portfolio_account_id
                == select(PortfolioAccount.id)
                .where(PortfolioAccount.label == label)
                .scalar_subquery(),
                PositionTransaction.security_id
                == select(Security.id).where(Security.ticker == ticker).scalar_subquery(),
            )
        )
    await record_change(
        db,
        link,
        kind="removed",
        text="No longer held",
        detail="removed by you",
        ticker=ticker,
        account=label,
        at=now,
    )
    await db.delete(position)
    await db.flush()
