"""reading share counts — three columns on balance_readings for a split by ESPP shares

The 2026-12-17 account connections spec §8.5: a brokerage lists a stock plan as one account,
and the books keep it in two rows (the purchase plan's shares, and everything else). To divide
the one total, a reading of a brokerage account now also carries the account's holding of the
employer's stock: which stock (`stock_symbol`), how many shares (`stock_units`) and what the
provider says one is worth (`stock_price`). All three null = not asked or not answered.

Additive and nullable: it rewrites no row, every reading stored before it simply has no share
count, and the old code never names the columns.

Revision ID: f12026121703
Revises: f12026121702
Create Date: 2026-12-17 03:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f12026121703"
down_revision: str | Sequence[str] | None = "f12026121702"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "balance_readings", sa.Column("stock_symbol", sa.String(length=20), nullable=True)
    )
    op.add_column(
        "balance_readings",
        sa.Column("stock_units", sa.Numeric(precision=18, scale=6), nullable=True),
    )
    op.add_column(
        "balance_readings",
        sa.Column("stock_price", sa.Numeric(precision=14, scale=4), nullable=True),
    )


def downgrade() -> None:
    """Drop the share counts. The readings themselves stay; what is lost is the share count on
    each, so a split by ESPP shares has nothing to divide by until the next read stores one
    (its two rows fall back to a rule or last month's value meanwhile). The mappings are not
    touched: a split stored with the kinds `espp` and `rest` is still there, and code from
    before this revision would treat it as a contribution split, so unmap it before running
    older code."""
    op.drop_column("balance_readings", "stock_price")
    op.drop_column("balance_readings", "stock_units")
    op.drop_column("balance_readings", "stock_symbol")
