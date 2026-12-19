"""Portfolio positions kept up to date from linked brokerage accounts (2026-12-18 portfolio
positions spec §4): which brokerage account keeps which Portfolio accounts, what each link
remembers about every holding, and what the reads changed.

None of the three is exported or restored (services/snapshot.py's EXCLUDED_TABLES), the
connection tables' posture (models/connections.py): they describe this server's links. And none
holds a foreign key into an exported table, for the same reason the connection tables hold
none: a restore runs TRUNCATE … CASCADE over every exported table, which would empty any table
referencing one of them. So a Portfolio account is named by its label (`portfolio_accounts.label`
is unique and immutable) and a security by its ticker, both resolved when used. Foreign keys
into the connection tables, and among these three, are real.

The vocabularies are validated in Python, not by CHECK constraints (the connection tables'
posture).
"""

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    Date,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base

# A link writes while `active`; a `paused` one writes nothing until its preview is confirmed.
LINK_STATUSES = ("active", "paused")
# What an award share costs in an awards link (spec §5.5): the close on the day it vested,
# or nothing (it was counted as income).
AWARD_COSTS = ("close", "none")
# Which part of a holding a position is: the whole of it, or, for the employer's stock in an
# awards link, the shares the ESPP lots account for and the rest (spec §5.4).
POSITION_PARTS = ("all", "espp", "rest")
# Where a position's cost comes from (spec §5.5).
COST_SOURCES = ("reported", "lots", "carried", "none")
# What one line of the record of changes is about (spec §4.3).
CHANGE_KINDS = (
    "linked",
    "unlinked",
    "paused",
    "added",
    "removed",
    "shares",
    "cost",
    "lapsed",
    "set",
)


def _now() -> datetime:
    return datetime.now(UTC)


class PortfolioLink(Base):
    """One brokerage account that keeps one Portfolio account up to date, or two for an
    awards account (spec §4.1). That `account` and `rest_account` are unique across all links
    is checked in Python."""

    __tablename__ = "portfolio_links"

    id: Mapped[int] = mapped_column(primary_key=True)
    connection_account_id: Mapped[int] = mapped_column(
        ForeignKey("connection_accounts.id", ondelete="CASCADE"), unique=True
    )
    # Portfolio account labels: soft references (see the module docstring).
    account: Mapped[str] = mapped_column(String(120))
    # An awards link only: the label for the employer's shares the ESPP lots do not cover.
    rest_account: Mapped[str | None] = mapped_column(String(120))
    # One of AWARD_COSTS; meaningful only with rest_account.
    award_cost: Mapped[str] = mapped_column(String(8), default="close", server_default="close")
    status: Mapped[str] = mapped_column(String(12), default="active", server_default="active")
    paused_reason: Mapped[str | None] = mapped_column(Text)  # a sentence for the reader
    # Set when the last application failed, cleared when one succeeds.
    problem: Mapped[str | None] = mapped_column(Text)
    # The typed rows removed when the link was confirmed, so they can be put back (spec §7.4).
    before: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB(none_as_null=True))
    linked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, server_default=func.now()
    )
    applied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    applied_reading: Mapped[date | None] = mapped_column(Date)  # that reading's reading_date


class PortfolioLinkPosition(Base):
    """What a link remembers about one holding (spec §4.2): the reader's settings and
    figures, what the brokerage last reported, and what the Portfolio row holds now."""

    __tablename__ = "portfolio_link_positions"
    __table_args__ = (UniqueConstraint("link_id", "part", "symbol"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    link_id: Mapped[int] = mapped_column(ForeignKey("portfolio_links.id", ondelete="CASCADE"))
    part: Mapped[str] = mapped_column(String(8))  # one of POSITION_PARTS
    symbol: Mapped[str] = mapped_column(String(64))  # the brokerage's symbol, upper-cased
    name: Mapped[str | None] = mapped_column(String(120))
    kind: Mapped[str | None] = mapped_column(String(24))  # as reported
    exchange: Mapped[str | None] = mapped_column(String(16))  # as reported
    # The ticker it is shown as (a security's ticker, resolved when used); null = itself.
    shown_as: Mapped[str | None] = mapped_column(String(20))
    left_off: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    # The last read.
    units: Mapped[Decimal | None] = mapped_column(Numeric(18, 6))
    price: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    reported_cost: Mapped[Decimal | None] = mapped_column(Numeric(20, 8))  # per share
    # A carried cost in dollars, and the brokerage units it covers (spec §5.5).
    carried_cost: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    carried_units: Mapped[Decimal | None] = mapped_column(Numeric(18, 6))
    # The reader's figures, each with the product day it was set and whether it is kept.
    own_shares: Mapped[Decimal | None] = mapped_column(Numeric(16, 6))
    own_shares_on: Mapped[date | None] = mapped_column(Date)
    own_shares_keep: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    own_cost: Mapped[Decimal | None] = mapped_column(Numeric(20, 10))  # per share
    own_cost_on: Mapped[date | None] = mapped_column(Date)
    own_cost_keep: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    # What the Portfolio row holds now (null = no row), and what it would hold with no figure
    # of the reader's.
    shares: Mapped[Decimal | None] = mapped_column(Numeric(16, 6))
    cost: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    follow_shares: Mapped[Decimal | None] = mapped_column(Numeric(16, 6))
    follow_cost: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    quote: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))  # the stand-in price used
    cost_source: Mapped[str] = mapped_column(String(12))  # one of COST_SOURCES
    needs_choice: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    # The day of the first whole reading that no longer listed it (spec §5.7).
    missing_since: Mapped[date | None] = mapped_column(Date)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now, server_default=func.now()
    )


class PortfolioLinkChange(Base):
    """One line of the record of what the reads changed (spec §4.3): for reading, never for
    approving."""

    __tablename__ = "portfolio_link_changes"
    __table_args__ = (Index(None, "link_id", "at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    link_id: Mapped[int] = mapped_column(ForeignKey("portfolio_links.id", ondelete="CASCADE"))
    position_id: Mapped[int | None] = mapped_column(
        ForeignKey("portfolio_link_positions.id", ondelete="SET NULL")
    )
    at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, server_default=func.now()
    )
    account: Mapped[str] = mapped_column(String(120))  # the Portfolio account label at the time
    ticker: Mapped[str | None] = mapped_column(String(20))  # null for a line about the link
    kind: Mapped[str] = mapped_column(String(12))  # one of CHANGE_KINDS
    text: Mapped[str] = mapped_column(String(200))  # what changed
    detail: Mapped[str | None] = mapped_column(String(200))  # how
