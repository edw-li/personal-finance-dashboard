"""portfolio links — brokerage accounts that keep Portfolio positions up to date

The 2026-12-18 portfolio positions spec §4: which brokerage account keeps which Portfolio
accounts (`portfolio_links`), what each link remembers about every holding
(`portfolio_link_positions`), and what the reads changed (`portfolio_link_changes`). A reading
of an awards account also carries the employer-stock deposits the brokerage lists
(`balance_readings.deposits`). A linked holding is one ledger row the link owns
(`position_transactions.source = 'sync'`), and `ux_position_txn_sync` keeps it to one row per
security per Portfolio account.

The three tables name Portfolio accounts by label and securities by ticker, not by foreign key:
a restore TRUNCATEs every exported table with CASCADE, which would empty any table referencing
one. Foreign keys into the connection tables, and among the three, are real and cascade.

Additive: no existing row is rewritten. Code from before this revision must not run on a
database at it, though: it would take the sync rows for ledger rows it may edit and the importer
may match. So a rollback is: stop, downgrade, start the old code.

Revision ID: f12026121801
Revises: f12026121705
Create Date: 2026-12-18 01:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f12026121801"
down_revision: str | Sequence[str] | None = "f12026121705"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "portfolio_links",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("connection_account_id", sa.Integer(), nullable=False),
        sa.Column("account", sa.String(length=120), nullable=False),
        sa.Column("rest_account", sa.String(length=120), nullable=True),
        sa.Column("award_cost", sa.String(length=8), server_default="close", nullable=False),
        sa.Column("status", sa.String(length=12), server_default="active", nullable=False),
        sa.Column("paused_reason", sa.Text(), nullable=True),
        sa.Column("problem", sa.Text(), nullable=True),
        sa.Column("before", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column(
            "linked_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("applied_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("applied_reading", sa.Date(), nullable=True),
        sa.ForeignKeyConstraint(
            ["connection_account_id"],
            ["connection_accounts.id"],
            name=op.f("fk_portfolio_links_connection_account_id_connection_accounts"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_portfolio_links")),
        sa.UniqueConstraint(
            "connection_account_id", name=op.f("uq_portfolio_links_connection_account_id")
        ),
    )
    op.create_table(
        "portfolio_link_positions",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("link_id", sa.Integer(), nullable=False),
        sa.Column("part", sa.String(length=8), nullable=False),
        sa.Column("symbol", sa.String(length=20), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=True),
        sa.Column("kind", sa.String(length=24), nullable=True),
        sa.Column("exchange", sa.String(length=16), nullable=True),
        sa.Column("shown_as", sa.String(length=20), nullable=True),
        sa.Column("left_off", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("units", sa.Numeric(precision=18, scale=6), nullable=True),
        sa.Column("price", sa.Numeric(precision=14, scale=4), nullable=True),
        sa.Column("reported_cost", sa.Numeric(precision=20, scale=8), nullable=True),
        sa.Column("carried_cost", sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column("carried_units", sa.Numeric(precision=18, scale=6), nullable=True),
        sa.Column("own_shares", sa.Numeric(precision=16, scale=6), nullable=True),
        sa.Column("own_shares_on", sa.Date(), nullable=True),
        sa.Column("own_shares_keep", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("own_cost", sa.Numeric(precision=20, scale=10), nullable=True),
        sa.Column("own_cost_on", sa.Date(), nullable=True),
        sa.Column("own_cost_keep", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("shares", sa.Numeric(precision=16, scale=6), nullable=True),
        sa.Column("cost", sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column("follow_shares", sa.Numeric(precision=16, scale=6), nullable=True),
        sa.Column("follow_cost", sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column("quote", sa.Numeric(precision=14, scale=4), nullable=True),
        sa.Column("cost_source", sa.String(length=12), nullable=False),
        sa.Column("needs_choice", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("missing_since", sa.Date(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["link_id"],
            ["portfolio_links.id"],
            name=op.f("fk_portfolio_link_positions_link_id_portfolio_links"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_portfolio_link_positions")),
        sa.UniqueConstraint(
            "link_id", "part", "symbol", name=op.f("uq_portfolio_link_positions_link_id")
        ),
    )
    op.create_table(
        "portfolio_link_changes",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("link_id", sa.Integer(), nullable=False),
        sa.Column("position_id", sa.Integer(), nullable=True),
        sa.Column(
            "at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("account", sa.String(length=120), nullable=False),
        sa.Column("ticker", sa.String(length=20), nullable=True),
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("text", sa.String(length=200), nullable=False),
        sa.Column("detail", sa.String(length=200), nullable=True),
        sa.ForeignKeyConstraint(
            ["link_id"],
            ["portfolio_links.id"],
            name=op.f("fk_portfolio_link_changes_link_id_portfolio_links"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["position_id"],
            ["portfolio_link_positions.id"],
            name=op.f("fk_portfolio_link_changes_position_id_portfolio_link_positions"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_portfolio_link_changes")),
    )
    op.create_index(
        op.f("ix_portfolio_link_changes_link_id_at"),
        "portfolio_link_changes",
        ["link_id", "at"],
        unique=False,
    )
    op.add_column(
        "balance_readings",
        sa.Column("deposits", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.create_index(
        "ux_position_txn_sync",
        "position_transactions",
        ["portfolio_account_id", "security_id"],
        unique=True,
        postgresql_where=sa.text("source = 'sync'"),
    )


def downgrade() -> None:
    """Every row a link kept becomes a typed row first (`source = 'ui'`), so the holdings stay
    on Portfolio and older code can edit them; then the index, the deposits each reading carried
    and the three tables go. What is lost is the links themselves: which brokerage account kept
    which Portfolio account, every figure the reader set, the carried costs, the typed rows a
    link set aside when it was confirmed, and the record of what the reads changed."""
    op.execute("UPDATE position_transactions SET source = 'ui' WHERE source = 'sync'")
    op.drop_index(
        "ux_position_txn_sync",
        table_name="position_transactions",
        postgresql_where=sa.text("source = 'sync'"),
    )
    op.drop_column("balance_readings", "deposits")
    op.drop_index(op.f("ix_portfolio_link_changes_link_id_at"), table_name="portfolio_link_changes")
    op.drop_table("portfolio_link_changes")
    op.drop_table("portfolio_link_positions")
    op.drop_table("portfolio_links")
