"""Dividing a stock plan account's total by ESPP shares (2026-12-17 spec §8.5).

Pure module — no DB, no HTTP, no clock. A brokerage lists a stock plan as ONE account, yet the
books keep it in two rows: the shares bought through the purchase plan, and everything else
(shares from vested awards, and cash). No aggregator says which shares are which. The books do:
the reader's purchase lots (the ESPP page) say how many shares they still hold from the plan. So
the ESPP row is those shares at the price the provider reports for them, and the other row is
the rest of the account's total, cash included, so the two always add up to what was read.

Unlike the 401(k) split (split.py) this is a reading, not an estimate: both figures follow from
this month's reading alone, with nothing carried from last month. It is exactly as right as the
lots are current, which is why a count the account cannot cover is said (`short`): a lot sold
and not marked sold is the usual way this goes wrong (shares bought and not yet delivered, or
moved to another account, are the others), and the lots are the reader's to mend.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

# The two members of a split by shares, stored in connection_split_members.kind beside the
# contribution kinds (models.connections.SPLIT_KINDS). A split is one or the other, never both.
ESPP = "espp"
REST = "rest"
SHARE_KINDS = (ESPP, REST)

ZERO = Decimal("0")
CENT = Decimal("0.01")
# Lots are kept to four places and a provider counts to six: lots that exceed the account by
# no more than this are the two roundings disagreeing, not shares that went somewhere.
SLIVER = Decimal("0.01")


@dataclass(frozen=True)
class SharesDivision:
    espp: Decimal  # the purchase-plan shares' value, in cents, before any sign flip
    rest: Decimal  # everything else in the account: other shares and cash
    counted: Decimal  # the shares counted as the plan's: the lots', or all the account holds
    short: bool  # the lots say more shares than the account holds, by more than rounding


@dataclass(frozen=True)
class Lot:
    """One purchase lot, as far as counting shares goes."""

    purchase_date: date
    sold_date: date | None
    shares: Decimal


def is_share_split(kinds: Iterable[str]) -> bool:
    """Whether a split's member kinds make it a split by shares: one `espp`, one `rest`."""
    return sorted(kinds) == sorted(SHARE_KINDS)


def names_shares(kinds: Iterable[str]) -> bool:
    """Whether any member kind is a share kind: the split is meant as a split by shares,
    whether or not it is a whole one (it may have lost a member to a deleted account)."""
    return any(kind in SHARE_KINDS for kind in kinds)


def unsold_units(lots: Iterable[Lot], day: date) -> Decimal:
    """The shares of the lots held on `day`: bought on or before it and not sold before it.

    A lot sold ON the day still counts: the daily read runs before the market opens, so a
    sale dated that day came after the reading it is compared with."""
    return sum(
        (
            lot.shares
            for lot in lots
            if lot.purchase_date <= day and (lot.sold_date is None or lot.sold_date >= day)
        ),
        ZERO,
    )


def _cents(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO


def _usable(value: Decimal | None) -> bool:
    return value is not None and value.is_finite() and value >= ZERO


def divide_by_shares(
    total: Decimal, units: Decimal | None, price: Decimal | None, lot_units: Decimal
) -> SharesDivision | None:
    """`total` divided into the purchase plan's shares and the rest, or None when it cannot be.

    `units` is how many shares of the employer's stock the account held at the reading (None =
    the count was not read), `price` what the provider says one is worth, `lot_units` the shares
    the reader's unsold lots add up to. The plan's shares are the smaller of the two counts: the
    account cannot hold more of the plan's shares than it holds shares.

    The plan's value is capped at the total (an account that owes cash is worth less than its
    shares), so neither figure is ever negative and they add back to the total exactly.

    None for a count that was not read, a negative total or count, or shares to value with no
    usable price: the rows then fall to a rule or last month's value rather than a made-up
    number. An account holding none of the stock needs no price: everything is the rest.
    """
    if not _usable(total) or not _usable(units) or not _usable(lot_units):
        return None
    assert units is not None
    total = _cents(total)
    counted = min(units, lot_units)
    short = lot_units - units > SLIVER
    if counted == ZERO:
        return SharesDivision(espp=_cents(ZERO), rest=total, counted=counted, short=short)
    if price is None or not price.is_finite() or price <= ZERO:
        return None
    espp = min(_cents(counted * price), total)
    return SharesDivision(espp=espp, rest=total - espp, counted=counted, short=short)
