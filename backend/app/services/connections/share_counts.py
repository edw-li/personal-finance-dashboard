"""The newest reading's share arithmetic, per external account (2026-12-17 spec §8.5, §11.2).

The month proposal (store.py) divides the reading it selects for a month. The Connections page
wants something else: what the split would make of the account as it was LAST read, shown in
the dialog before anything is saved, and whether that reading shows something the reader should
mend (the attention list). Both are this module's one answer, made with the proposal's own
arithmetic (shares.divide_by_shares), so the page and a month divide a given reading alike.
They need not be the same reading: a month takes the earliest usable one in its window.

Read-only: nothing here writes or commits.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import BalanceReading
from app.services.connections.proposal import USD
from app.services.connections.shares import SharesDivision, divide_by_shares, unsold_units
from app.services.connections.store import espp_lots


@dataclass(frozen=True)
class ShareCount:
    symbol: str  # the employer's ticker the count is of
    read_on: date
    units: Decimal  # shares of it the account held
    price: Decimal | None  # what the provider said one was worth; None when it held none
    lot_units: Decimal  # the reader's unsold ESPP lot shares as of `read_on`
    division: SharesDivision  # before any sign flip


async def newest_share_counts(
    db: AsyncSession, row_ids: Sequence[int], ticker: str | None, *, since: date | None = None
) -> dict[int, ShareCount]:
    """For each external account in `row_ids` whose NEWEST reading counted `ticker` and can be
    divided: that reading's arithmetic. An account is absent when it has no reading, when its
    newest one carries no count of `ticker` (not asked, not answered, or a count of the stock
    the ticker used to name), is in another currency, or cannot be divided.

    The newest reading only: an older one that did count the shares is not the account as it
    stands, and the page says "last read".

    With `since`, the newest such reading dated on or after it instead: the attention list's
    grace, so one day's count that failed is not yet something for the reader to mend."""
    if ticker is None or not row_ids:
        return {}
    readings = select(
        BalanceReading.connection_account_id,
        BalanceReading.reading_date,
        BalanceReading.balance,
        BalanceReading.currency,
        BalanceReading.stock_symbol,
        BalanceReading.stock_units,
        BalanceReading.stock_price,
    ).where(BalanceReading.connection_account_id.in_(row_ids))
    if since is None:
        readings = readings.distinct(BalanceReading.connection_account_id)
    else:
        readings = readings.where(BalanceReading.reading_date >= since)
    newest = await db.execute(
        readings.order_by(BalanceReading.connection_account_id, BalanceReading.reading_date.desc())
    )
    counted = [
        (owner, day, balance, units, price)
        for owner, day, balance, currency, symbol, units, price in newest.tuples()
        if symbol == ticker and units is not None and (currency is None or currency.upper() == USD)
    ]
    if not counted:
        return {}
    lots = await espp_lots(db)
    counts: dict[int, ShareCount] = {}
    for owner, day, balance, units, price in counted:
        if owner in counts:
            continue  # newest first: an older reading adds nothing once one has divided
        lot_units = unsold_units(lots, day)
        division = divide_by_shares(balance, units, price, lot_units)
        if division is not None:
            counts[owner] = ShareCount(ticker, day, units, price, lot_units, division)
    return counts
