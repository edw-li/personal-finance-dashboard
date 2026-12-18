"""snaptrade amounts owed — a card or loan read through SnapTrade is stored as the amount owed

The 2026-12-17 account connections spec §6.3. SnapTrade reports an account's net value, so
what is owed on a card or a loan arrives negative. Until this revision the reader stored that
figure as it came, and the sign flip such an account gets by default (written for Plaid, which
reports a positive amount owed) turned the debt into an asset. The reader now turns the figure
into the amount owed for those kinds, and this revision brings what is already stored into
line with it:

- every stored reading and last balance of a SnapTrade account of one of those kinds is
  negated (net value to amount owed);
- the sign flip is set on those accounts, so each is stored negative whatever the box said
  while the figure was signed the other way.

Data only: no table or column changes, and no Plaid account is touched.

Revision ID: f12026121704
Revises: f12026121703
Create Date: 2026-12-17 04:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f12026121704"
down_revision: str | Sequence[str] | None = "f12026121703"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The kinds stored with their sign flipped (models.connections.INVERTED_KINDS when this was
# written; spelled out, as a revision must not follow later edits to the code).
OWED = (
    "SELECT a.id FROM connection_accounts a JOIN connections c ON c.id = a.connection_id "
    "WHERE c.provider = 'snaptrade' "
    "AND a.kind IN ('credit', 'loan', 'line_of_credit', 'mortgage')"
)


def _negate() -> None:
    op.execute(
        f"UPDATE balance_readings SET balance = -balance WHERE connection_account_id IN ({OWED})"
    )
    op.execute(f"UPDATE connection_accounts SET last_balance = -last_balance WHERE id IN ({OWED})")


def upgrade() -> None:
    """Upgrade schema."""
    _negate()
    op.execute(f"UPDATE connection_accounts SET invert_sign = true WHERE id IN ({OWED})")


def downgrade() -> None:
    """Negate the stored figures back to SnapTrade's net value, which is what code from before
    this revision reads and writes. The sign flip stays set: which accounts had it is not
    recorded. With it set, that older code stores the debt as an asset (the fault this revision
    corrected), so clear "Stored as negative" on such an account before running older code."""
    _negate()
