"""Dividing a brokerage account's total by one of its holdings (2026-12-17 spec §8.6).

Pure module — no DB, no HTTP, no clock. A brokerage account can hold one position the books
keep in a row of its own (a treasury fund used as savings, say, beside other investments in
the same account). A split by a holding gives one row that holding's value and the other row
the rest of the account, so the two always add up to what was read.

Like the split by ESPP shares (shares.py) this is a reading divided, not an estimate: both
figures follow from the one reading, with nothing carried from last month. Unlike it, it
needs no lots, so any number of accounts may be split this way.

A split is one of three things, told apart by its members' kinds (and, once stored, by the
symbol it is split by): a split by a holding names `holding`, a split by ESPP shares names
`espp`, and a contribution split names neither. A split left with only its `rest` member (the
other account was deleted) is neither whole split, and divides nothing (`split_type`).
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from app.services.connections.providers.base import Deposit, Holding
from app.services.connections.shares import REST, names_shares

# The member that takes the holding's value; the other is shares.REST, the rest of the
# account. Stored in connection_split_members.kind beside the other splits' kinds.
HOLDING = "holding"
HOLDING_KINDS = (HOLDING, REST)

# What split_type answers.
BY_HOLDING = "holding"
BY_SHARES = "shares"
BY_CONTRIBUTION = "contribution"

ZERO = Decimal("0")
CENT = Decimal("0.01")


@dataclass(frozen=True)
class HoldingDivision:
    holding: Decimal  # the holding's value, less the loan when asked, in cents, before any sign
    rest: Decimal  # everything else in the account


def is_holding_split(kinds: Iterable[str]) -> bool:
    """Whether a split's member kinds make it a whole split by a holding: one `holding`, one
    `rest`."""
    return sorted(kinds) == sorted(HOLDING_KINDS)


def names_holding(kinds: Iterable[str]) -> bool:
    """Whether any member kind is `holding`: the split is meant as a split by a holding, whole
    or not, and whatever else it names (a mix is refused when it is saved)."""
    return HOLDING in kinds


def split_type(kinds: Iterable[str], holding_symbol: str | None = None) -> str:
    """Which of the three splits a split is. A stored symbol, or a member of kind `holding`,
    makes it a split by a holding: the symbol is kept exactly while a split by a holding is
    stored, so a split by a holding that lost its `holding` member is still known as one. Then
    a split naming a share kind is a split by ESPP shares, and anything else a contribution
    split."""
    listed = list(kinds)
    if holding_symbol is not None or names_holding(listed):
        return BY_HOLDING
    if names_shares(listed):
        return BY_SHARES
    return BY_CONTRIBUTION


def _cents(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO


def _usable(value: Decimal | None) -> bool:
    return value is not None and value.is_finite() and value >= ZERO


def divide_by_holding(
    total: Decimal, units: Decimal | None, price: Decimal | None, loan: Decimal
) -> HoldingDivision | None:
    """`total` divided into one holding's value and the rest, or None when it cannot be.

    `units` is how many shares of the holding the account held at the reading (None = the
    count was not read), `price` what the provider says one is worth, and `loan` what is
    borrowed on margin when it comes out of the holding's row (zero otherwise).

    The holding's value is `units × price` in cents, less the loan, never below zero and never
    above the total; the rest is the total less that. So neither figure is ever negative and
    they add back to the total exactly. A loan larger than the holding leaves the holding's
    row at zero and the remainder of the loan in the rest.

    None for a count that was not read, a negative or non-finite total, count or loan, or
    shares to value with no usable price: the rows then fall to a rule or last month's value
    rather than a made-up number. Zero shares need no price: everything is the rest.
    """
    if not _usable(total) or not _usable(units) or not _usable(loan):
        return None
    assert units is not None
    total = _cents(total)
    if units == ZERO:
        value = ZERO
    elif price is None or not price.is_finite() or price <= ZERO:
        return None
    else:
        value = _cents(units * price)
    holding = min(max(value - loan, ZERO), total)
    holding = _cents(holding)
    return HoldingDivision(holding=holding, rest=total - holding)


def loan_from(cash: Decimal) -> Decimal:
    """What is borrowed on margin: the account's cash when it is negative, as a positive
    amount; zero otherwise."""
    return max(-cash, ZERO) + ZERO


def holding_of(holdings: Sequence[Holding], symbol: str) -> Holding | None:
    """The account's entry for `symbol`, or None when it holds none of it."""
    return next((held for held in holdings if held.symbol == symbol), None)


def divide_reading(
    total: Decimal,
    holdings: Sequence[Holding] | None,
    cash: Decimal | None,
    symbol: str | None,
    less_loan: bool,
) -> HoldingDivision | None:
    """One reading divided by `symbol` (§8.6): None when the holdings were not read, when the
    loan is wanted and the cash was not read, or when divide_by_holding cannot divide it. A
    symbol the account does not hold is zero shares: everything is the rest."""
    if holdings is None or symbol is None:
        return None
    held = holding_of(holdings, symbol)
    units, price = (ZERO, None) if held is None else (held.units, held.price)
    if not less_loan:
        loan = ZERO
    elif cash is None or not cash.is_finite():
        return None
    else:
        loan = loan_from(cash)
    return divide_by_holding(total, units, price, loan)


def holds_none(holdings: Sequence[Holding] | None, symbol: str | None) -> bool:
    """Whether the holdings were read and hold none of `symbol`."""
    return holdings is not None and symbol is not None and holding_of(holdings, symbol) is None


# ── Stored form (balance_readings.holdings) ──────────────────────────────────────────────────


def _plain(value: Decimal) -> str:
    """A decimal as plain text, without an exponent: what the stored JSON carries."""
    return format(value, "f")


def holdings_to_json(holdings: Sequence[Holding] | None) -> list[dict[str, Any]] | None:
    """The holdings as stored: one object per symbol, decimals as plain strings. Every entry
    carries the "cost" key, null or not (positions spec §4.5): its presence is how a reading
    taken after costs were read is told from one taken before (costs_read)."""
    if holdings is None:
        return None
    return [
        {
            "symbol": held.symbol,
            "name": held.name,
            "units": None if held.units is None else _plain(held.units),
            "price": None if held.price is None else _plain(held.price),
            "cost": None if held.cost is None else _plain(held.cost),
            "cash_equivalent": held.cash_equivalent,
            "kind": held.kind,
            "exchange": held.exchange,
        }
        for held in holdings
    ]


def _stored_decimal(value: object) -> Decimal | None:
    if not isinstance(value, str):
        return None
    try:
        figure = Decimal(value)
    except InvalidOperation:
        return None
    return figure if figure.is_finite() else None


def _stored_text(value: object) -> str | None:
    return value if isinstance(value, str) else None


def holdings_from_json(stored: object) -> tuple[Holding, ...] | None:
    """The stored holdings read back; None when nothing is stored, or when what is stored
    cannot be read whole. An entry passed over would leave its symbol held by nobody, which
    the division reads as zero shares, so one unreadable entry leaves the whole list unread.

    An entry stored before costs were read has no cost, cash flag, kind or exchange: it reads
    as None and False for them. A stored cost below zero is no cost, as the provider reads it."""
    if not isinstance(stored, list):
        return None
    holdings = []
    for entry in stored:
        if not isinstance(entry, dict) or not isinstance(entry.get("symbol"), str):
            return None
        cost = _stored_decimal(entry.get("cost"))
        holdings.append(
            Holding(
                symbol=entry["symbol"],
                name=_stored_text(entry.get("name")),
                units=_stored_decimal(entry.get("units")),
                price=_stored_decimal(entry.get("price")),
                cost=cost if cost is not None and cost >= 0 else None,
                cash_equivalent=entry.get("cash_equivalent") is True,
                kind=_stored_text(entry.get("kind")),
                exchange=_stored_text(entry.get("exchange")),
            )
        )
    return tuple(holdings)


def costs_read(stored: object) -> bool:
    """Whether stored holdings can seed a link (positions spec §4.5): some entry has the "cost"
    key, so the list was read after costs were, or the list is empty, so there is nothing to
    cost. A list in which no entry has the key, or nothing stored at all, cannot."""
    if not isinstance(stored, list):
        return False
    return not stored or any(isinstance(entry, dict) and "cost" in entry for entry in stored)


def deposits_to_json(deposits: Sequence[Deposit] | None) -> list[dict[str, Any]] | None:
    """The deposits as stored (balance_readings.deposits, positions spec §4.4), in their order:
    newest first, as read."""
    if deposits is None:
        return None
    return [
        {"on": deposit.on.isoformat(), "units": _plain(deposit.units), "award": deposit.award}
        for deposit in deposits
    ]


def deposits_from_json(stored: object) -> tuple[Deposit, ...] | None:
    """The stored deposits read back; None when nothing is stored, or when what is stored cannot
    be read whole. A deposit passed over would cost its shares at the day's price rather than
    the close of their vest day, so one unreadable entry leaves the whole list unread."""
    if not isinstance(stored, list):
        return None
    deposits = []
    for entry in stored:
        if not isinstance(entry, dict) or not isinstance(entry.get("award"), bool):
            return None
        units = _stored_decimal(entry.get("units"))
        written = entry.get("on")
        try:
            on = date.fromisoformat(written) if isinstance(written, str) else None
        except ValueError:
            on = None
        if on is None or units is None or units <= 0:
            return None
        deposits.append(Deposit(on=on, units=units, award=entry["award"]))
    return tuple(deposits)
