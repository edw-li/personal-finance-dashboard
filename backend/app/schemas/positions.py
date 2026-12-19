"""Portfolio › Manage › Positions on the wire (2026-12-18 portfolio positions spec §8).

Every decimal is a string at a fixed number of places, as the frontend's fixtures show it: money
two (Money), a share count six (Shares), a price or an average cost per share four (PerShare). A
figure of the reader's goes out as stored (an average cost keeps the ten places it is kept to).
"""

from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer

from app.schemas.connections import CARRIED_LIMIT, Money
from app.schemas.portfolio import TransactionOut

UNIT = Decimal("0.000001")
PER_SHARE = Decimal("0.0001")


def _places(quantum: Decimal):
    return PlainSerializer(
        lambda value: str(value.quantize(quantum, rounding=ROUND_HALF_UP) + 0),
        return_type=str,
        when_used="json",
    )


Shares = Annotated[Decimal, _places(UNIT)]
PerShare = Annotated[Decimal, _places(PER_SHARE)]

# What the columns hold: shares Numeric(16,6), an own cost per share Numeric(20,10), a carried
# cost Numeric(14,2). A figure past the largest one holds is refused as a 422, not a database
# error; each bound is that largest figure, so nothing under it rounds up past the column.
SHARES_LIMIT = Decimal("9999999999.999999")
PER_SHARE_LIMIT = Decimal("9999999999.9999999999")
# CARRIED_LIMIT (the carried cost's) comes from schemas/connections.py: the link's body bounds a
# carried cost by the same figure.


class PositionLinkOut(BaseModel):
    connection_account_id: int
    institution: str
    account_name: str
    role: Literal["account", "espp", "rest"]
    status: Literal["current", "stale", "paused"]
    read_at: datetime | None
    detail: str | None  # the paused reason or the problem


class PositionFiguresOut(BaseModel):
    """What a line would hold with no figure of the reader's."""

    shares: Shares
    avg_cost: PerShare | None
    cost: Money


class OwnFigureOut(BaseModel):
    value: Decimal
    on: date
    keep: bool
    until: date | None  # the day it lapses; null when kept


class StandsForOut(BaseModel):
    symbol: str
    name: str | None
    units: Shares
    price: PerShare | None
    quote: PerShare | None


class PositionLastChangeOut(BaseModel):
    at: datetime
    text: str
    detail: str | None


class PositionRowOut(BaseModel):
    key: str
    kind: Literal["linked", "typed"]
    position_id: int | None
    security_id: int | None
    ticker: str | None
    name: str | None
    shares: Shares | None
    avg_cost: PerShare | None
    cost_basis: Money | None
    source: Literal["reported", "stand_in", "espp", "rest", "typed"]
    cost_source: Literal["reported", "lots", "carried", "none", "typed"]
    left_off: bool
    needs_choice: bool
    missing_since: date | None
    priced_by_read: bool
    follows: PositionFiguresOut | None
    own_shares: OwnFigureOut | None
    own_cost: OwnFigureOut | None
    stands_for: StandsForOut | None
    held: Shares | None
    lot_units: Shares | None
    last_change: PositionLastChangeOut | None
    transactions: list[TransactionOut]


class PositionLeftOutOut(BaseModel):
    symbol: str
    name: str | None
    value: Money | None


class PositionGroupOut(BaseModel):
    account: str
    portfolio_account_id: int
    link: PositionLinkOut | None
    holdings: int
    left_off: int
    cost_basis: Money
    left_out: list[PositionLeftOutOut]
    rows: list[PositionRowOut]


class PositionChangeOut(BaseModel):
    id: int
    at: datetime
    account: str
    ticker: str | None
    kind: str
    text: str
    detail: str | None


class PositionsOut(BaseModel):
    groups: list[PositionGroupOut]
    changes: list[PositionChangeOut]  # the newest 50 lines over the groups shown, newest first


# ── PATCH ────────────────────────────────────────────────────────────────────────────────────


class _Patch(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FollowPatch(_Patch):
    mode: Literal["follow"]


class OwnSharesPatch(_Patch):
    mode: Literal["own"]
    # At least one unit of the six places a share count is kept to: less would be stored as no
    # shares at all, and the row would vanish.
    value: Decimal = Field(ge=UNIT, le=SHARES_LIMIT)
    keep: bool = False


class OwnCostPatch(_Patch):
    mode: Literal["own"]
    value: Decimal = Field(ge=0, le=PER_SHARE_LIMIT)  # per share
    keep: bool = False


class CarriedCostPatch(_Patch):
    mode: Literal["carried"]
    value: Decimal = Field(ge=0, le=CARRIED_LIMIT)  # a dollar total, as of today


SharesPatch = Annotated[FollowPatch | OwnSharesPatch, Field(discriminator="mode")]
CostPatch = Annotated[FollowPatch | OwnCostPatch | CarriedCostPatch, Field(discriminator="mode")]


class PositionPatch(_Patch):
    """Every field optional; an absent one is left as it stands."""

    shares: SharesPatch | None = None
    cost: CostPatch | None = None
    shown_as: str | None = Field(default=None, max_length=20)  # "" = itself
    left_off: bool | None = None
