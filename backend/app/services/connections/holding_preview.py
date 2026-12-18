"""What a split by a holding would make of an account as it was last read (2026-12-17 spec §8.6).

The month proposal (store.py) divides the reading it selects for a month. The Connections page
wants the account as it was LAST read instead: every symbol it held, each divided the way a
split by it would divide it, so the dialog that sets one up works no figure out. And the
attention list wants to know whether a split by a holding has been dividable lately. Both use
the proposal's own arithmetic (holding.divide_by_holding), so the page and a month divide a
given reading alike. They need not be the same reading: a month takes the earliest usable one
in its window.

Read-only: nothing here writes or commits.
"""

from collections.abc import Mapping
from datetime import date
from decimal import Decimal

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BalanceReading, Connection, ConnectionAccount
from app.schemas.connections import HoldingOut, HoldingsOut
from app.services.connections.holding import (
    divide_by_holding,
    divide_reading,
    holdings_from_json,
    loan_from,
)
from app.services.connections.mapping import checked_symbol
from app.services.connections.proposal import USD

# The one provider whose readings carry holdings (sync.py asks no one else).
READS_HOLDINGS = "snaptrade"
NOTHING_READ = HoldingsOut(read_on=None, loan=None, holdings=[], unvalued=[])


def plain(value: Decimal) -> str:
    """A share count as it is written, without an exponent or trailing zeros: 300, 12.5."""
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def price_text(value: Decimal) -> str:
    """A price to at least two places, and to as many as it has: 20.00, 61.2345."""
    text = plain(value)
    return f"{value:.2f}" if len(text.partition(".")[2]) < 2 else text


def _in_dollars(currency: str | None) -> bool:
    # The proposal's rule: a missing currency is US dollars, any other is not converted.
    return currency is None or currency.upper() == USD


async def holdings_preview(
    db: AsyncSession, row: ConnectionAccount, connection: Connection | None
) -> HoldingsOut:
    """The newest reading of `row` that carries holdings, divided for every symbol it holds.

    Only the symbols that divide are listed (counted, and priced), largest value first, then
    by symbol. Each is divided twice: as is, and with what is borrowed on margin taken out of
    the holding's value (null when the reading has no cash figure). Figures carry the
    account's sign; the loan is what is borrowed, a positive amount. Nothing read yet, or an
    account not on a brokerage login, answers no reading and no holdings. A reading in
    another currency is passed over, as a month passes it over.

    `unvalued` names the symbols the reading holds that could not be divided (no count, or
    shares with no usable price), so the page can tell "held, not valued" from "not held".
    A symbol a split could not be saved by (mapping.checked_symbol) is in neither list: it
    is not offered, since choosing it would be refused."""
    if connection is None or connection.provider != READS_HOLDINGS:
        return NOTHING_READ
    found = (
        await db.execute(
            select(
                BalanceReading.reading_date,
                BalanceReading.balance,
                BalanceReading.holdings,
                BalanceReading.cash,
            )
            .where(
                BalanceReading.connection_account_id == row.id,
                BalanceReading.holdings.is_not(None),
                or_(BalanceReading.currency.is_(None), func.upper(BalanceReading.currency) == USD),
            )
            .order_by(BalanceReading.reading_date.desc())
            .limit(1)
        )
    ).first()
    if found is None:
        return NOTHING_READ
    day, balance, stored, cash = found
    holdings = holdings_from_json(stored)
    if holdings is None:
        return NOTHING_READ
    loan = None if cash is None else loan_from(cash)
    sign = -1 if row.invert_sign else 1
    listed: list[tuple[Decimal, HoldingOut]] = []
    unvalued: list[str] = []
    for held in holdings:
        if checked_symbol(held.symbol) != held.symbol:
            continue
        priced = held.price is not None and held.price > 0
        if held.units is not None and held.units == 0 and not priced:
            continue  # none held, and nothing to show for it
        whole = (
            divide_by_holding(balance, held.units, held.price, Decimal("0"))
            if held.units is not None and priced
            else None
        )
        if whole is None:
            unvalued.append(held.symbol)
            continue
        assert held.units is not None and held.price is not None
        less = None if loan is None else divide_by_holding(balance, held.units, held.price, loan)
        listed.append(
            (
                whole.holding,
                HoldingOut(
                    symbol=held.symbol,
                    name=held.name,
                    units=plain(held.units),
                    price=price_text(held.price),
                    value=sign * whole.holding,
                    rest=sign * whole.rest,
                    value_less_loan=None if less is None else sign * less.holding,
                    rest_less_loan=None if less is None else sign * less.rest,
                ),
            )
        )
    listed.sort(key=lambda pair: (-pair[0], pair[1].symbol))
    return HoldingsOut(
        read_on=day,
        loan=loan,
        holdings=[out for _, out in listed],
        unvalued=sorted(unvalued),
    )


async def dividable_since(
    db: AsyncSession, splits: Mapping[int, tuple[str | None, bool]], since: date
) -> set[int]:
    """The external accounts among `splits` (id → the symbol and whether the loan is taken)
    with at least one reading dated on or after `since` that their split can divide."""
    if not splits:
        return set()
    readings = await db.execute(
        select(
            BalanceReading.connection_account_id,
            BalanceReading.balance,
            BalanceReading.currency,
            BalanceReading.holdings,
            BalanceReading.cash,
        ).where(
            BalanceReading.connection_account_id.in_(list(splits)),
            BalanceReading.reading_date >= since,
            BalanceReading.holdings.is_not(None),
        )
    )
    divided = set()
    for owner, balance, currency, stored, cash in readings.tuples():
        if owner in divided or not _in_dollars(currency):
            continue
        symbol, less_loan = splits[owner]
        if divide_reading(balance, holdings_from_json(stored), cash, symbol, less_loan) is not None:
            divided.add(owner)
    return divided
