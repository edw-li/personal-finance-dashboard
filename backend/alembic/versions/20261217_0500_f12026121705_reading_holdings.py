"""reading holdings — what a brokerage account held, and a split by one of its holdings

The 2026-12-17 account connections spec §8.6: a brokerage account can hold one position the
books keep in a row of its own (a treasury fund used as savings, say), and a split by a holding
gives that row the holding's value and another row the rest. So a reading of a brokerage
account now also carries what the account held (`holdings`, one object per symbol with its
name, share count and price) and its cash (`cash`, negative when money is borrowed on margin),
and an external account carries the holding it is split by (`holding_symbol`) and whether the
loan comes out of that holding's row (`holding_less_loan`).

Additive: the three nullable columns rewrite no row, and `holding_less_loan` is false on every
row already stored (its server default), which is what every mapping stored before it means.

Revision ID: f12026121705
Revises: f12026121704
Create Date: 2026-12-17 05:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f12026121705"
down_revision: str | Sequence[str] | None = "f12026121704"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "balance_readings",
        sa.Column("holdings", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.add_column(
        "balance_readings", sa.Column("cash", sa.Numeric(precision=14, scale=2), nullable=True)
    )
    op.add_column(
        "connection_accounts", sa.Column("holding_symbol", sa.String(length=20), nullable=True)
    )
    op.add_column(
        "connection_accounts",
        sa.Column(
            "holding_less_loan", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
    )


def downgrade() -> None:
    """Drop the four columns. The readings themselves stay; what is lost is what each held and
    its cash (the next read brings them back), and the symbol each split by a holding was split
    by, with whether its loan came out of the holding's row. The mappings are not touched
    otherwise: a split by a holding saved meanwhile is still stored with the kinds `holding`
    and `rest`, has nothing to divide by, and code from before this revision would estimate
    its two rows as a contribution split, so set it back to Nothing yet before running older
    code."""
    op.drop_column("connection_accounts", "holding_less_loan")
    op.drop_column("connection_accounts", "holding_symbol")
    op.drop_column("balance_readings", "cash")
    op.drop_column("balance_readings", "holdings")
