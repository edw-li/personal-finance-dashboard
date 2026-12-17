"""Spending from transactions (2026-12-17 spending from transactions spec §4): the posted
transactions read from each Plaid login, how far each login's read has got, which external
accounts count as spending, the reader's rules, how Plaid's categories become the reader's, and
the months whose spending the job recorded.

"Transaction" alone already means a portfolio trade here (position_transactions), so these are
*bank* transactions in code.

None of the six is exported or restored (services/snapshot.py's EXCLUDED_TABLES), the phase 1
connection tables' posture (models/connections.py): they describe this server's links and what
the reader decided about what those links read. Foreign keys among the connection tables are
real; references to `spending_categories.id` and `people.id` are plain integers checked in code
(services/connections/books.py), because a restore truncates and reloads those tables with
CASCADE, which would empty any table holding a foreign key into them.

The vocabularies are validated in Python, not by CHECK constraints (the phase 1 posture).
"""

from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base

# Where a transaction is placed: in one of the reader's categories, as take-home pay, or as not
# counted (a transfer between the reader's own accounts, a card payment, income that is not pay).
TARGETS = ("category", "take_home", "not_counted")
# How far a login's transactions have been read: `waiting` (history not ready), `recent` (about
# 30 days), `complete`, `none` (this login does not share transactions).
FEED_STATUSES = ("waiting", "recent", "complete", "none")
# What a rule compares: the transaction's merchant (equal) or its description (contains).
RULE_MATCHES = ("merchant", "text")
# Who set a category-list row: the suggestion made when the row was created, or the reader.
CHOSEN_BY = ("suggested", "you")


def _now() -> datetime:
    return datetime.now(UTC)


class BankTransaction(Base):
    """One posted transaction, from a feed or added by hand. The provider's fields are
    refreshed by each read; the decision columns are the reader's and no read touches them."""

    __tablename__ = "bank_transactions"
    __table_args__ = (
        # Postgres treats nulls as distinct, so any number of hand-added rows (both null) fit.
        UniqueConstraint("connection_account_id", "external_id"),
        Index(None, "spent_on"),
        Index(None, "connection_account_id", "spent_on"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # Null for a transaction the reader added by hand.
    connection_account_id: Mapped[int | None] = mapped_column(
        ForeignKey("connection_accounts.id", ondelete="CASCADE")
    )
    external_id: Mapped[str | None] = mapped_column(String(120))  # Plaid's transaction_id
    posted_on: Mapped[date] = mapped_column(Date)  # Plaid's `date`
    authorized_on: Mapped[date | None] = mapped_column(Date)  # Plaid's `authorized_date`
    # The day it counts on: authorized_on when present, else posted_on.
    spent_on: Mapped[date] = mapped_column(Date)
    # Plaid's sign, kept: positive = money out; a refund or a deposit is negative.
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    currency: Mapped[str | None] = mapped_column(String(8))  # ISO code; null reads as US dollars
    description: Mapped[str] = mapped_column(String(255))
    merchant: Mapped[str | None] = mapped_column(String(160))
    pfc_primary: Mapped[str | None] = mapped_column(String(64))
    pfc_detailed: Mapped[str | None] = mapped_column(String(96))
    decision: Mapped[str | None] = mapped_column(String(12))  # one of TARGETS; null = none
    # Soft references (no foreign key, see the module docstring): the category with a
    # `category` decision only, the person with a `take_home` decision only.
    decision_category_id: Mapped[int | None] = mapped_column()
    decision_person_id: Mapped[int | None] = mapped_column()
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now, server_default=func.now()
    )


class BankTransactionFeed(Base):
    """How far one login's transactions have been read."""

    __tablename__ = "bank_transaction_feeds"

    # The key IS the login, never generated.
    connection_id: Mapped[int] = mapped_column(
        ForeignKey("connections.id", ondelete="CASCADE"), primary_key=True, autoincrement=False
    )
    cursor: Mapped[str | None] = mapped_column(Text)  # Plaid's next_cursor of the last update
    status: Mapped[str] = mapped_column(String(12), default="waiting")  # one of FEED_STATUSES
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # last stored
    attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # last try
    detail: Mapped[str | None] = mapped_column(Text)  # one sentence; never a secret


class SpendingFeedAccount(Base):
    """The reader's word on whether an external account's transactions count as spending. No
    row means the default for the account's type (services/connections/feed_accounts.py)."""

    __tablename__ = "spending_feed_accounts"

    connection_account_id: Mapped[int] = mapped_column(
        ForeignKey("connection_accounts.id", ondelete="CASCADE"),
        primary_key=True,
        autoincrement=False,
    )
    counts: Mapped[bool] = mapped_column()


class SpendingRule(Base):
    """One of the reader's rules: transactions whose merchant is, or whose description
    contains, the pattern go where the rule says."""

    __tablename__ = "spending_rules"
    __table_args__ = (UniqueConstraint("match", "pattern"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    match: Mapped[str] = mapped_column(String(8))  # one of RULE_MATCHES
    pattern: Mapped[str] = mapped_column(String(160))  # normalised
    # The merchant or description as written when the rule was made, for the screen; the
    # pattern stands in when null.
    label: Mapped[str | None] = mapped_column(String(160))
    target: Mapped[str] = mapped_column(String(12))  # one of TARGETS
    # Soft references (no foreign key, see the module docstring): the category with a
    # `category` target only, the person with a `take_home` target only.
    category_id: Mapped[int | None] = mapped_column()
    person_id: Mapped[int | None] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, server_default=func.now()
    )


class SpendingCategoryMap(Base):
    """One of Plaid's detailed categories as the reader's: created, with a suggestion, the
    first time a transaction carries that code."""

    __tablename__ = "spending_category_map"

    pfc: Mapped[str] = mapped_column(String(96), primary_key=True)  # a Plaid detailed code
    primary: Mapped[str] = mapped_column(String(64))  # its primary code, for grouping
    target: Mapped[str | None] = mapped_column(String(12))  # TARGETS; null = ask each time
    # A soft reference (no foreign key, see the module docstring), with a `category` target only.
    category_id: Mapped[int | None] = mapped_column()
    chosen_by: Mapped[str] = mapped_column(String(10), default="suggested")  # one of CHOSEN_BY
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now, server_default=func.now()
    )


class SpendingSyncMonth(Base):
    """A month whose spending the job recorded. Not phase 1's sync_months: a month's balances
    and its spending are recorded on different days and taken over by the reader separately.
    The row outlives the month's spending on purpose: it is what stops the job from recreating
    a month the reader deleted or undid (spec §8)."""

    __tablename__ = "spending_sync_months"
    __table_args__ = (
        CheckConstraint("EXTRACT(DAY FROM month) = 1", name="month_is_first_of_month"),
    )

    month: Mapped[date] = mapped_column(Date, primary_key=True)  # first of month
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, server_default=func.now()
    )
    batch_id: Mapped[str] = mapped_column(String(36))  # the change batch, as text
    refreshed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The first spending save of this month that was not the job's own. From then on the month
    # is the reader's: the job refreshes nothing more. Set by month_writes for every writer but
    # the job, changed figures or not.
    reader_saved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
