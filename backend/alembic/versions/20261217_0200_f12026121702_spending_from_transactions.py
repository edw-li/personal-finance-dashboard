"""spending from transactions — six tables for bank transactions and how they are placed

The 2026-12-17 spending from transactions spec §4: the posted transactions read from each Plaid
login (`bank_transactions`), how far each login's read has got (`bank_transaction_feeds`), the
reader's word on which external accounts count as spending (`spending_feed_accounts`), the
reader's rules (`spending_rules`), how Plaid's categories become the reader's
(`spending_category_map`), and the months whose spending the job recorded
(`spending_sync_months`). Additive: it touches no existing table, and the old code never reads
the new ones, so the deploy is order-safe both ways.

References to `spending_categories.id` and `people.id` are plain integers, not foreign keys: a
restore TRUNCATEs every exported table with CASCADE, which would empty any table referencing
them. Foreign keys into the connection tables are real and cascade.

Revision ID: f12026121702
Revises: f12026121701
Create Date: 2026-12-17 02:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f12026121702"
down_revision: str | Sequence[str] | None = "f12026121701"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "bank_transactions",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("connection_account_id", sa.Integer(), nullable=True),
        sa.Column("external_id", sa.String(length=120), nullable=True),
        sa.Column("posted_on", sa.Date(), nullable=False),
        sa.Column("authorized_on", sa.Date(), nullable=True),
        sa.Column("spent_on", sa.Date(), nullable=False),
        sa.Column("amount", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("currency", sa.String(length=8), nullable=True),
        sa.Column("description", sa.String(length=255), nullable=False),
        sa.Column("merchant", sa.String(length=160), nullable=True),
        sa.Column("pfc_primary", sa.String(length=64), nullable=True),
        sa.Column("pfc_detailed", sa.String(length=96), nullable=True),
        sa.Column("decision", sa.String(length=12), nullable=True),
        sa.Column("decision_category_id", sa.Integer(), nullable=True),
        sa.Column("decision_person_id", sa.Integer(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["connection_account_id"],
            ["connection_accounts.id"],
            name=op.f("fk_bank_transactions_connection_account_id_connection_accounts"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_bank_transactions")),
        sa.UniqueConstraint(
            "connection_account_id",
            "external_id",
            name=op.f("uq_bank_transactions_connection_account_id"),
        ),
    )
    op.create_index(
        op.f("ix_bank_transactions_spent_on"), "bank_transactions", ["spent_on"], unique=False
    )
    op.create_index(
        op.f("ix_bank_transactions_connection_account_id_spent_on"),
        "bank_transactions",
        ["connection_account_id", "spent_on"],
        unique=False,
    )
    op.create_table(
        "bank_transaction_feeds",
        sa.Column("connection_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("cursor", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=12), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("detail", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(
            ["connection_id"],
            ["connections.id"],
            name=op.f("fk_bank_transaction_feeds_connection_id_connections"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("connection_id", name=op.f("pk_bank_transaction_feeds")),
    )
    op.create_table(
        "spending_feed_accounts",
        sa.Column("connection_account_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("counts", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(
            ["connection_account_id"],
            ["connection_accounts.id"],
            name=op.f("fk_spending_feed_accounts_connection_account_id_connection_accounts"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("connection_account_id", name=op.f("pk_spending_feed_accounts")),
    )
    op.create_table(
        "spending_rules",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("match", sa.String(length=8), nullable=False),
        sa.Column("pattern", sa.String(length=160), nullable=False),
        sa.Column("label", sa.String(length=160), nullable=True),
        sa.Column("target", sa.String(length=12), nullable=False),
        sa.Column("category_id", sa.Integer(), nullable=True),
        sa.Column("person_id", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_spending_rules")),
        sa.UniqueConstraint("match", "pattern", name=op.f("uq_spending_rules_match")),
    )
    op.create_table(
        "spending_category_map",
        sa.Column("pfc", sa.String(length=96), nullable=False),
        sa.Column("primary", sa.String(length=64), nullable=False),
        sa.Column("target", sa.String(length=12), nullable=True),
        sa.Column("category_id", sa.Integer(), nullable=True),
        sa.Column("chosen_by", sa.String(length=10), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("pfc", name=op.f("pk_spending_category_map")),
    )
    op.create_table(
        "spending_sync_months",
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column(
            "recorded_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("batch_id", sa.String(length=36), nullable=False),
        sa.Column("refreshed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reader_saved_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "EXTRACT(DAY FROM month) = 1",
            name=op.f("ck_spending_sync_months_month_is_first_of_month"),
        ),
        sa.PrimaryKeyConstraint("month", name=op.f("pk_spending_sync_months")),
    )


def downgrade() -> None:
    """Downgrade schema.

    Drops the six tables, and with them every stored bank transaction, every placement the
    reader made, the reader's rules, the category list and the record of which months the job
    filled. The logins and their balances (f12026121701) are untouched; the next read after an
    upgrade pulls the transactions again from the start, but the reader's own decisions and
    rules are gone for good.
    """
    op.drop_table("spending_sync_months")
    op.drop_table("spending_category_map")
    op.drop_table("spending_rules")
    op.drop_table("spending_feed_accounts")
    op.drop_table("bank_transaction_feeds")
    op.drop_index(
        op.f("ix_bank_transactions_connection_account_id_spent_on"),
        table_name="bank_transactions",
    )
    op.drop_index(op.f("ix_bank_transactions_spent_on"), table_name="bank_transactions")
    op.drop_table("bank_transactions")
