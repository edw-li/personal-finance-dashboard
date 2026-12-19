from datetime import date, datetime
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
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

HOLDING_TYPES = ("etf", "mutual_fund", "stock", "private")
TRANSACTION_TYPES = ("buy", "sell", "split")
# `sync` rows are owned by a link to a brokerage account (2026-12-18 portfolio positions spec
# §4.6): one undated buy per holding, rewritten by each read; neither the ledger API nor the
# importer changes one.
TRANSACTION_SOURCES = ("import", "ui", "sync")
DIVIDEND_SOURCES = ("manual", "auto")
PRICE_SOURCES = ("yfinance", "manual")


class Security(Base):
    __tablename__ = "securities"

    id: Mapped[int] = mapped_column(primary_key=True)
    ticker: Mapped[str] = mapped_column(String(20), unique=True)
    name: Mapped[str] = mapped_column(String(200))
    industry: Mapped[str | None] = mapped_column(String(80))
    # User-reviewed allocation metadata is independent of importer/provider fields.
    asset_class: Mapped[str | None] = mapped_column(String(30))
    allocation_industry: Mapped[str | None] = mapped_column(String(80))
    geography: Mapped[str | None] = mapped_column(String(30))
    classification_source: Mapped[str | None] = mapped_column(String(30))
    classification_note: Mapped[str | None] = mapped_column(String(500))
    classification_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    holding_type: Mapped[str] = mapped_column(String(20))  # one of HOLDING_TYPES
    is_manual_priced: Mapped[bool] = mapped_column(default=False)
    is_active: Mapped[bool] = mapped_column(default=True)
    annual_dividend: Mapped[Decimal | None] = mapped_column(Numeric(10, 4))
    ex_div_date: Mapped[date | None] = mapped_column(Date)
    # ex_div_date (above) is the most recent PAST event — maintained from historical
    # bars by price_service._update_dividend_metadata, always behind us. This one is the
    # ANNOUNCED upcoming date from the provider's forward calendar (2026-08-24 calendar
    # spec §3.1): a new column, not an overload, so ex_div_date's consumers (Securities
    # panel, TTM metadata) keep their semantics. The refresh clears it once it passes.
    next_ex_div_date: Mapped[date | None] = mapped_column(Date)
    # The deep dividend-history fetch's marker (services.dividend_events, 2026-08-28): the
    # FLOOR a successful fetch ran from, i.e. min(portfolio_value_history.snapshot_date) at
    # the time. Deliberately the floor and not a "synced on" date — a re-import that extends
    # the weekly series BACKWARD moves the chart's left edge, and comparing against the
    # floor is what re-arms every security whose history does not reach the new edge. A
    # security that pays no dividends is marked too, or it would be deep-fetched forever.
    # NULL means "never fetched": a failed or empty answer leaves it NULL and the next
    # refresh retries. Nothing else reads or writes it.
    dividend_events_floor: Mapped[date | None] = mapped_column(Date)


class AllocationTargetSet(Base):
    """One active plan and, optionally, an unfinished draft per scope and dimension."""

    __tablename__ = "allocation_target_sets"
    __table_args__ = (
        UniqueConstraint("scope_key", "dimension", "state"),
        CheckConstraint("state IN ('draft', 'active')", name="allocation_target_state"),
        CheckConstraint(
            "dimension IN ('asset_class', 'industry', 'geography', 'account', 'type')",
            name="allocation_target_dimension",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    scope_key: Mapped[str] = mapped_column(String(40))
    dimension: Mapped[str] = mapped_column(String(30))
    state: Mapped[str] = mapped_column(String(10))
    # Percent and tolerance are decimal strings; no float round-trip in saved plans.
    targets: Mapped[list[dict]] = mapped_column(JSONB)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class PortfolioAccount(Base):
    """A brokerage/platform label with an owner — the identity behind every position row.

    `label` is the EXACT string the sheet and the ledger UI already use ("RH Taxable",
    "Fidelity Taxable"). It is the positions' natural key, so it is UNIQUE and immutable
    this batch (the accounts-slug posture): renaming is a data migration, not a PATCH.
    `person_id` NULL means JOINT/household, never "unknown" — migration c9f4a7e2b168
    backfilled every pre-existing label to the primary person, so an unset owner is a
    deliberate statement (the accounts.person_id grammar, 2026-08-26 spec §4).
    """

    __tablename__ = "portfolio_accounts"

    id: Mapped[int] = mapped_column(primary_key=True)
    label: Mapped[str] = mapped_column(String(80), unique=True)
    person_id: Mapped[int | None] = mapped_column(
        ForeignKey("people.id", ondelete="SET NULL"), default=None
    )

    def __repr__(self) -> str:
        # The importer's diff samples print this ("portfolio_account Old -> New"), so it
        # reads as the label rather than as an object address.
        return self.label if self.label is not None else "<portfolio account>"


class PositionTransaction(Base):
    __tablename__ = "position_transactions"
    __table_args__ = (
        # The importer's identity for sheet rows (2026-09-23 drag-to-reorder spec §3.5):
        # unique among source='import' rows only — UI rows carry NULL. Declared HERE as well
        # as in migration f12026092301 because the test database is built by create_all (the
        # ux_dividend_auto_event precedent below).
        Index(
            "ux_position_txn_import_key",
            "import_key",
            unique=True,
            postgresql_where=text("source = 'import'"),
        ),
        # One link row per security per Portfolio account (2026-12-18 portfolio positions spec
        # §4.6); declared here as well as in migration f12026121801, for the same reason.
        Index(
            "ux_position_txn_sync",
            "portfolio_account_id",
            "security_id",
            unique=True,
            postgresql_where=text("source = 'sync'"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    security_id: Mapped[int] = mapped_column(ForeignKey("securities.id", ondelete="CASCADE"))
    portfolio_account_id: Mapped[int] = mapped_column(
        ForeignKey(
            "portfolio_accounts.id",
            ondelete="RESTRICT",
            # Named explicitly: the naming convention derives a 64-character name, one past
            # Postgres' 63-byte identifier limit, and SQLAlchemy would silently truncate it
            # to a hash suffix — in create_all AND in the migration. A readable name that
            # both paths agree on beats two identical hashes.
            name="fk_position_transactions_portfolio_account",
        )
    )
    # selectin: every SELECT of a transaction carries its label without a per-caller loader
    # option. An UNLOADED many-to-one raises MissingGreenlet the moment a response
    # serializes `account`, so rows are always constructed with portfolio_account=<row>,
    # never with a bare FK id (routers, importer and the tests' factory all do this).
    portfolio_account: Mapped["PortfolioAccount"] = relationship(lazy="selectin")

    @property
    def account(self) -> str:
        """The wire's `account` label, unchanged since before ownership existed
        (2026-08-28 spec §3 item 1: every response that carried `account: str` still
        does). Read-only — writes go through services.portfolio_accounts."""
        return self.portfolio_account.label

    type: Mapped[str] = mapped_column(String(10))  # one of TRANSACTION_TYPES
    txn_date: Mapped[date | None] = mapped_column(Date)
    shares: Mapped[Decimal] = mapped_column(Numeric(16, 6))
    price: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    fees: Mapped[Decimal | None] = mapped_column(Numeric(10, 2))
    split_factor: Mapped[Decimal | None] = mapped_column(Numeric(10, 4))
    # The REPLAY order: cost-basis folding processes transactions in (sort_index, id)
    # order because most rows have no date. The user owns it — PUT
    # /portfolio/transactions/order renumbers the ledger 10, 20, … — and the importer only
    # ever appends new sheet rows after the max (2026-09-23 drag-to-reorder spec §3.4).
    sort_index: Mapped[int] = mapped_column(default=0)
    # Ownership contract (supersedes Plan 2's sort_index-0 rule): the importer keys and
    # sync-deletes ONLY source='import' rows; UI rows are invisible to re-imports, and
    # source='sync' rows belong to a brokerage link (TRANSACTION_SOURCES).
    source: Mapped[str] = mapped_column(String(10), default="ui", server_default="ui")
    notes: Mapped[str | None] = mapped_column(Text)
    # The importer's identity for a sheet row: the sheet key (sheet row x 10) on
    # source='import' rows, NULL on UI rows. It used to BE sort_index; once the user could
    # drag the replay order it had to live apart (migration f12026092301 backfilled it from
    # sort_index). Importer identity, not a UI field — TransactionOut does not carry it.
    import_key: Mapped[int | None] = mapped_column(default=None)


class DividendPayment(Base):
    __tablename__ = "dividend_payments"
    __table_args__ = (
        # The auto-ingest idempotency key: one row per (security, portfolio account, event
        # date) for refresh-written rows. Partial — manual rows stay unconstrained, and the
        # index must live HERE (not only in the migration) because the test database is
        # built by Base.metadata.create_all.
        Index(
            "ux_dividend_auto_event",
            "security_id",
            "portfolio_account_id",
            "ex_date",
            unique=True,
            postgresql_where=text("source = 'auto'"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    security_id: Mapped[int] = mapped_column(ForeignKey("securities.id", ondelete="CASCADE"))
    # NULLABLE, like the label it replaces: a dividend with no account is unattributed and
    # still crosses the wire as `account: null`. It is therefore HOUSEHOLD-only — an
    # unattributed payment cannot honestly join a person's view (load_portfolio's rule).
    portfolio_account_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            "portfolio_accounts.id",
            ondelete="RESTRICT",
            name="fk_dividend_payments_portfolio_account",
        ),
        default=None,
    )
    portfolio_account: Mapped["PortfolioAccount | None"] = relationship(lazy="selectin")

    @property
    def account(self) -> str | None:
        """The wire's optional `account` label (see PositionTransaction.account)."""
        return None if self.portfolio_account is None else self.portfolio_account.label

    pay_date: Mapped[date] = mapped_column(Date)
    amount: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    # Ownership contract (the transactions `source` precedent, user decision 2026-08-20):
    # the refresh owns source='auto' rows inside its 370-day window; the importer never
    # writes dividends at all (pinned in tests); manual rows are the user's alone.
    source: Mapped[str] = mapped_column(String(10), default="manual", server_default="manual")
    # The event date (auto rows always carry it; pay_date on auto rows equals it — Yahoo's
    # chart feed has no payment date, an honest documented approximation).
    ex_date: Mapped[date | None] = mapped_column(Date)
    per_share: Mapped[Decimal | None] = mapped_column(Numeric(10, 6))
    shares_held: Mapped[Decimal | None] = mapped_column(Numeric(16, 6))
    notes: Mapped[str | None] = mapped_column(Text)


class LatestPrice(Base):
    __tablename__ = "latest_prices"

    security_id: Mapped[int] = mapped_column(
        ForeignKey("securities.id", ondelete="CASCADE"), primary_key=True
    )
    price: Mapped[Decimal] = mapped_column(Numeric(14, 4))
    quoted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    source: Mapped[str] = mapped_column(String(20))  # one of PRICE_SOURCES


class PriceHistory(Base):
    __tablename__ = "price_history"
    __table_args__ = (UniqueConstraint("security_id", "price_date"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    security_id: Mapped[int] = mapped_column(ForeignKey("securities.id", ondelete="CASCADE"))
    # price_date, NOT date: an attribute named `date` shadows datetime.date inside its own
    # annotation — Mapped[date | None] would then silently build a SQL OR expression and
    # leave the column non-nullable. Verified hazard; do not rename back.
    price_date: Mapped[date] = mapped_column(Date)
    close: Mapped[Decimal] = mapped_column(Numeric(14, 4))


class SecurityDividendEvent(Base):
    """Historical ex-dividend markers for the performance chart's OLDER era (2026-08-28).

    The refresh's dividend ingest only reaches back HISTORY_WINDOW_DAYS, so the chart's
    pre-window years — back to the workbook's first weekly snapshot — carry no event
    markers at all. services.dividend_events fetches each security's full dividend-date
    history once and stores it here.

    DISPLAY-ONLY, and that is a money decision, not a scoping one: the imported book is
    dateless by construction (PositionTransaction.sort_index), so the ledger cannot know
    how many shares were held on a 2024 ex-date, and any dollar total here would be
    invented. A row therefore carries a PER-SHARE amount and nothing else — no account, no
    shares_held, no amount. dividend_payments remains the only place dividend MONEY lives,
    and nothing in this feature writes it. The ledger and the annotations never describe the
    same event — enforced by exclusion at write time, not by window arithmetic: an ex-date
    dividend_payments already carries with source='auto' is never annotated here.

    ondelete CASCADE: an annotation about a security is meaningless without one.
    """

    __tablename__ = "security_dividend_events"
    __table_args__ = (
        # The idempotency key: one marker per (security, event date). Named EXPLICITLY to
        # the value NAMING_CONVENTION would derive, and declared HERE and not only in the
        # migration, because the test database is built by Base.metadata.create_all (the
        # ux_dividend_auto_event precedent above).
        UniqueConstraint("security_id", "ex_date", name="uq_security_dividend_events_security_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    security_id: Mapped[int] = mapped_column(ForeignKey("securities.id", ondelete="CASCADE"))
    # ex_date, NOT date: an attribute named `date` shadows datetime.date inside its own
    # annotation — the hazard PriceHistory.price_date documents above. Do not rename.
    ex_date: Mapped[date] = mapped_column(Date)
    # Same scale as DividendPayment.per_share, so the two describe an event identically.
    per_share: Mapped[Decimal] = mapped_column(Numeric(10, 6))


class PortfolioValueHistory(Base):
    """The workbook's weekly portfolio series (Portfolio sheet, hidden cols AB..AH):
    imported verbatim and extended live at the same weekly-Monday cadence
    (services.value_history), never derived from transactions (most position rows are
    undated by design — see PositionTransaction.sort_index). Import-owned up to the
    workbook's last row: a re-import upserts by date AND deletes rows the sheet doesn't
    carry in that range (apply_portfolio_history's override contract)."""

    __tablename__ = "portfolio_value_history"

    id: Mapped[int] = mapped_column(primary_key=True)
    # snapshot_date, NOT date — the same annotation-shadowing hazard PriceHistory
    # documents above; do not rename.
    snapshot_date: Mapped[date] = mapped_column(Date, unique=True)
    market_value: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    cost_basis: Mapped[Decimal] = mapped_column(Numeric(14, 2))
    # The sheet's S&P 500 baseline: the STARTING balance benchmarked into VOO shares —
    # later contributions are not added to it (spec "S&P baseline semantics").
    sp500_value: Mapped[Decimal] = mapped_column(Numeric(14, 2))
