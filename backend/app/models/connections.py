"""Account connections (2026-12-17 account connections spec §4): the logins linked through
Plaid and SnapTrade, the accounts each lists, how those feed the dashboard's accounts, the
daily readings, the accounts that follow a rule instead, and the months the job recorded.

None of the six is exported or restored (services/snapshot.py's EXCLUDED_TABLES): they
describe this server's links, like change_log and lifecycle_runs. And none holds a foreign
key into an exported table. A restore runs TRUNCATE … CASCADE over every exported table,
which would empty any table referencing `accounts` or `people`, and with it the Plaid access
tokens that cost a lifetime slot to re-issue. So references to `accounts.id` and `people.id`
are plain integers, checked in code (services/connections/books.py); foreign keys among the
six themselves are real.

The vocabularies are validated in Python, not by CHECK constraints (rsu_grants.kind's
posture): they are the app's, and a constraint would need a migration every time one grew.
"""

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.engine.default import DefaultExecutionContext
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base

CONNECTION_PROVIDERS = ("plaid", "snaptrade")
CONNECTION_STATUSES = ("active", "needs_reconnect", "error", "removed")
MAPPING_MODES = ("unmapped", "direct", "split", "ignored")
SPLIT_KINDS = ("pre_tax", "roth", "after_tax", "employer_match", "none")
RULE_KINDS = ("carry_forward", "monthly_step")
# Provider account kinds read as a positive amount owed; the dashboard stores liabilities
# negative (net_worth.AccountBalance), so these arrive with their sign flipped by default.
# Plaid reports them that way; SnapTrade reports a net value (a debt is negative), which its
# reader turns into the amount owed for these kinds (providers/snaptrade.py).
INVERTED_KINDS = frozenset({"credit", "loan", "line_of_credit", "mortgage"})


def _now() -> datetime:
    return datetime.now(UTC)


def _default_invert_sign(context: DefaultExecutionContext) -> bool:
    return context.get_current_parameters()["kind"] in INVERTED_KINDS


class Connection(Base):
    """One login at one institution. A removed login keeps its row (status `removed`, secret
    cleared): the row is the record that a Plaid slot was spent, and Plaid never gives it
    back."""

    __tablename__ = "connections"
    __table_args__ = (UniqueConstraint("provider", "environment", "external_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    provider: Mapped[str] = mapped_column(String(16))  # one of CONNECTION_PROVIDERS
    # `production` | `sandbox` (config.PLAID_ENVIRONMENTS); SnapTrade is always production.
    environment: Mapped[str] = mapped_column(String(12))
    external_id: Mapped[str] = mapped_column(String(120))  # Plaid item_id; SnapTrade auth id
    institution_id: Mapped[str | None] = mapped_column(String(80))
    institution_name: Mapped[str] = mapped_column(String(120))
    # Whose login: a soft reference to people.id (no foreign key, see the module docstring).
    # Null = joint or not said.
    person_id: Mapped[int | None] = mapped_column()
    status: Mapped[str] = mapped_column(String(16), default="active")  # CONNECTION_STATUSES
    status_detail: Mapped[str | None] = mapped_column(Text)  # one sentence; never a secret
    # The Plaid access token as a Fernet token (services/connections/crypto.py). Null for
    # SnapTrade, whose API key is the whole credential, and once the login is removed.
    secret: Mapped[str | None] = mapped_column(Text)
    consent_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, server_default=func.now()
    )
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ConnectionAccount(Base):
    """One account the provider lists under a login, and what it fills in the dashboard."""

    __tablename__ = "connection_accounts"
    __table_args__ = (UniqueConstraint("connection_id", "external_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    connection_id: Mapped[int] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"))
    external_id: Mapped[str] = mapped_column(String(120))  # Plaid account_id; SnapTrade id
    name: Mapped[str] = mapped_column(String(160))
    official_name: Mapped[str | None] = mapped_column(String(200))
    mask: Mapped[str | None] = mapped_column(String(16))  # last digits
    kind: Mapped[str] = mapped_column(String(24))  # the provider's type, lowercased
    subtype: Mapped[str | None] = mapped_column(String(40))
    currency: Mapped[str | None] = mapped_column(String(8))  # ISO code as reported
    mapping_mode: Mapped[str] = mapped_column(String(10), default="unmapped")  # MAPPING_MODES
    # The dashboard account a `direct` mapping fills: a soft reference to accounts.id (no
    # foreign key, see the module docstring). Set in `direct` mode only.
    account_id: Mapped[int | None] = mapped_column()
    invert_sign: Mapped[bool] = mapped_column(default=_default_invert_sign)
    is_gone: Mapped[bool] = mapped_column(default=False)  # the provider stopped listing it
    # The holding a split by a holding gives its own row (spec §8.6), upper-cased, and whether
    # what is borrowed on margin comes out of that row. Null and false on every other mapping.
    holding_symbol: Mapped[str | None] = mapped_column(String(20))
    holding_less_loan: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    # The raw provider value, before any sign flip.
    last_balance: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    last_balance_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ConnectionSplitMember(Base):
    """One dashboard account a total is split across: a retirement plan's by contribution
    source (spec §8.3), a stock plan account's by ESPP shares (spec §8.5), or a brokerage
    account's by one of its holdings (spec §8.6)."""

    __tablename__ = "connection_split_members"
    __table_args__ = (UniqueConstraint("connection_account_id", "account_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    connection_account_id: Mapped[int] = mapped_column(
        ForeignKey("connection_accounts.id", ondelete="CASCADE")
    )
    # A soft reference to accounts.id (no foreign key, see the module docstring).
    account_id: Mapped[int] = mapped_column()
    # One of SPLIT_KINDS, or of services.connections.shares.SHARE_KINDS for a split by shares,
    # or of services.connections.holding.HOLDING_KINDS for a split by a holding.
    kind: Mapped[str] = mapped_column(String(16))


class BalanceReading(Base):
    """One value per external account per product day; a later fetch that day replaces it."""

    __tablename__ = "balance_readings"
    __table_args__ = (UniqueConstraint("connection_account_id", "reading_date"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    connection_account_id: Mapped[int] = mapped_column(
        ForeignKey("connection_accounts.id", ondelete="CASCADE")
    )
    reading_date: Mapped[date] = mapped_column(Date)  # the product day of the fetch
    balance: Mapped[Decimal] = mapped_column(Numeric(14, 2))  # raw, before any sign flip
    currency: Mapped[str | None] = mapped_column(String(8))
    fetched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, server_default=func.now()
    )
    provider_as_of: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The account's holding of the employer's stock at this reading (spec §8.5), stored when
    # the provider was asked for it: a brokerage account, with the ESPP ticker set. Which stock,
    # how many shares, and what the provider says one is worth. All null = not asked or not
    # answered; a symbol with zero units = asked, and the account holds none.
    stock_symbol: Mapped[str | None] = mapped_column(String(20))
    stock_units: Mapped[Decimal | None] = mapped_column(Numeric(18, 6))
    stock_price: Mapped[Decimal | None] = mapped_column(Numeric(14, 4))
    # What a brokerage account held at this reading (spec §8.6): one object per symbol,
    # {"symbol", "name", "units", "price"}, the figures decimal strings or null; and its cash,
    # negative when money is borrowed on margin. Null = not asked or not answered.
    holdings: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB(none_as_null=True))
    cash: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    # The employer-stock deposits the brokerage lists (2026-12-18 portfolio positions spec §4.4),
    # newest first, each {"on", "units", "award"}: stored only for an account that holds the
    # employer's stock with no reported cost. Null = not asked or not answered.
    deposits: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB(none_as_null=True))


class AccountRule(Base):
    """An account that follows a rule instead of a feed (spec §4.5)."""

    __tablename__ = "account_rules"

    # The key IS the account: a soft reference to accounts.id (no foreign key, see the module
    # docstring), never generated.
    account_id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    kind: Mapped[str] = mapped_column(String(16))  # one of RULE_KINDS
    # The signed monthly change for `monthly_step`; null for `carry_forward`.
    amount: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now, server_default=func.now()
    )


class SyncMonth(Base):
    """A month the job recorded. The row outlives the month's balances on purpose: it is what
    stops the job from recreating a month the reader deleted or undid (spec §9)."""

    __tablename__ = "sync_months"
    __table_args__ = (
        CheckConstraint("EXTRACT(DAY FROM month) = 1", name="month_is_first_of_month"),
    )

    month: Mapped[date] = mapped_column(Date, primary_key=True)  # first of month
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, server_default=func.now()
    )
    batch_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))  # the change batch
    filled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # last late fill
    # The first balances save of this month that was not the job's own. From then on the month
    # is the reader's: the job fills nothing more, and it no longer reads as recorded
    # automatically. Set by month_writes for every writer but the job, changed rows or not.
    reader_saved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
