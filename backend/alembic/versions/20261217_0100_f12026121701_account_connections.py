"""account connections — six tables for linked logins and their readings

The 2026-12-17 account connections spec §4: the logins linked through Plaid and SnapTrade
(`connections`), the accounts each lists (`connection_accounts`), the dashboard accounts a
plan total is split across (`connection_split_members`), one reading per external account per
day (`balance_readings`), the accounts that follow a rule instead of a feed (`account_rules`),
and the months the job recorded (`sync_months`). Additive: it touches no existing table, and
the old code never reads the new ones, so the deploy is order-safe both ways.

References to `accounts.id` and `people.id` are plain integers, not foreign keys: a restore
TRUNCATEs every exported table with CASCADE, which would empty any table referencing them.

Revision ID: f12026121701
Revises: f12026120701
Create Date: 2026-12-17 01:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f12026121701"
down_revision: str | Sequence[str] | None = "f12026120701"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "connections",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("provider", sa.String(length=16), nullable=False),
        sa.Column("environment", sa.String(length=12), nullable=False),
        sa.Column("external_id", sa.String(length=120), nullable=False),
        sa.Column("institution_id", sa.String(length=80), nullable=True),
        sa.Column("institution_name", sa.String(length=120), nullable=False),
        sa.Column("person_id", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("status_detail", sa.Text(), nullable=True),
        sa.Column("secret", sa.Text(), nullable=True),
        sa.Column("consent_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_connections")),
        sa.UniqueConstraint(
            "provider", "environment", "external_id", name=op.f("uq_connections_provider")
        ),
    )
    op.create_table(
        "connection_accounts",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("connection_id", sa.Integer(), nullable=False),
        sa.Column("external_id", sa.String(length=120), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("official_name", sa.String(length=200), nullable=True),
        sa.Column("mask", sa.String(length=16), nullable=True),
        sa.Column("kind", sa.String(length=24), nullable=False),
        sa.Column("subtype", sa.String(length=40), nullable=True),
        sa.Column("currency", sa.String(length=8), nullable=True),
        sa.Column("mapping_mode", sa.String(length=10), nullable=False),
        sa.Column("account_id", sa.Integer(), nullable=True),
        sa.Column("invert_sign", sa.Boolean(), nullable=False),
        sa.Column("is_gone", sa.Boolean(), nullable=False),
        sa.Column("last_balance", sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column("last_balance_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["connection_id"],
            ["connections.id"],
            name=op.f("fk_connection_accounts_connection_id_connections"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_connection_accounts")),
        sa.UniqueConstraint(
            "connection_id", "external_id", name=op.f("uq_connection_accounts_connection_id")
        ),
    )
    op.create_table(
        "connection_split_members",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("connection_account_id", sa.Integer(), nullable=False),
        sa.Column("account_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.ForeignKeyConstraint(
            ["connection_account_id"],
            ["connection_accounts.id"],
            name=op.f("fk_connection_split_members_connection_account_id_connection_accounts"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_connection_split_members")),
        sa.UniqueConstraint(
            "connection_account_id",
            "account_id",
            name=op.f("uq_connection_split_members_connection_account_id"),
        ),
    )
    op.create_table(
        "balance_readings",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("connection_account_id", sa.Integer(), nullable=False),
        sa.Column("reading_date", sa.Date(), nullable=False),
        sa.Column("balance", sa.Numeric(precision=14, scale=2), nullable=False),
        sa.Column("currency", sa.String(length=8), nullable=True),
        sa.Column(
            "fetched_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("provider_as_of", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["connection_account_id"],
            ["connection_accounts.id"],
            name=op.f("fk_balance_readings_connection_account_id_connection_accounts"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_balance_readings")),
        sa.UniqueConstraint(
            "connection_account_id",
            "reading_date",
            name=op.f("uq_balance_readings_connection_account_id"),
        ),
    )
    op.create_table(
        "account_rules",
        sa.Column("account_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("amount", sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("account_id", name=op.f("pk_account_rules")),
    )
    op.create_table(
        "sync_months",
        sa.Column("month", sa.Date(), nullable=False),
        sa.Column(
            "recorded_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("filled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reader_saved_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "EXTRACT(DAY FROM month) = 1",
            name=op.f("ck_sync_months_month_is_first_of_month"),
        ),
        sa.PrimaryKeyConstraint("month", name=op.f("pk_sync_months")),
    )


def downgrade() -> None:
    """Downgrade schema.

    Drops the six tables, and with them every linked login. The Plaid access tokens are gone
    for good: linking those logins again spends new lifetime Plaid slots (the Trial plan never
    gives a removed slot back), and the record of the slots already spent goes too.
    """
    op.drop_table("sync_months")
    op.drop_table("account_rules")
    op.drop_table("balance_readings")
    op.drop_table("connection_split_members")
    op.drop_table("connection_accounts")
    op.drop_table("connections")
