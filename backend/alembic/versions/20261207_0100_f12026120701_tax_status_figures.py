"""per-status tax figures

The standard deduction, the CA standard deduction and the CA exemption credits are published
PER FILING STATUS (the joint figures are normally twice Single's), so a year priced under
three statuses needs three of each (2026-12-07 filing-status spec §6). Until now each was a
household `tax_inputs` row, which can only ever hold one status' figure. They move to the new
`tax_status_figures` table, one row per (year, filing status, key); the engine still reads
them under the same keys, merged in by the feed.

upgrade() copies each year's three household rows to that year's OWN stored status, then
deletes the rows, then their three definitions (`tax_inputs.key` references the definitions,
so the inputs go first). It REFUSES, before it changes anything, while a person-scoped row of
the three keys exists: neither the API nor the importer ever writes one, so such a row is a
hand edit, and it is named rather than silently dropped.

downgrade() re-creates the three definitions where they were and copies each year's figures
for its own status back to household inputs, then drops the table. Figures stored under any
other status are LOST, as is a row under any other key (only a hand edit can store one), and
their count is logged: the documented-lossy posture earlier migrations took.

A known gap, as with b8e1c5f7a204: Undo across the deploy. An Activity batch saved BEFORE this
upgrade that touched one of the three keys replays by `tax_inputs` id, but the rows now live
in `tax_status_figures` under new ids. Its Undo silently skips the figure rows it updated or
inserted while undoing the rest, and it refuses with a 409 where it would re-insert a deleted
one, because the definition is gone. The window is narrow: batches saved before the deploy,
in a single-user app.

Revision ID: f12026120701
Revises: f12026120601
Create Date: 2026-12-07 01:00:00.000000

"""

import logging
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# Alembic's own logger, as in b8e1c5f7a204: the counts land where the operator is watching.
logger = logging.getLogger("alembic.runtime.migration")

# revision identifiers, used by Alembic.
revision: str = "f12026120701"
down_revision: str | Sequence[str] | None = "f12026120601"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Spelled out rather than imported from app.tax_keys: a migration is a record of what ran
# against a database on a day (the b8e1c5f7a204 precedent), and the definitions below no
# longer exist in the code. They are the three exactly as app/tax_keys.py seeded them before
# 2026-12-07, so the downgrade restores them as they were.
_SECTION = "deductions"
_DEFINITIONS = (
    ("standard_deduction", "Standard Deduction", 80),
    ("state_standard_deduction", "State Standard Deduction", 150),
    ("state_exemption_credits", "State Exemption Credits", 160),
)
_FIGURE_KEYS = tuple(key for key, _label, _sort_order in _DEFINITIONS)


def _keys() -> sa.BindParameter:
    return sa.bindparam("keys", value=_FIGURE_KEYS, expanding=True)


def _refuse_person_scoped_rows(bind: sa.Connection) -> None:
    """Stop before anything changes while one of the three keys is stored for a person."""
    rows = bind.execute(
        sa.text(
            "SELECT year, key, person_id FROM tax_inputs "
            "WHERE key IN :keys AND person_id IS NOT NULL "
            "ORDER BY year, key, person_id"
        ).bindparams(_keys())
    ).all()
    if rows:
        named = ", ".join(f"{year}/{key}/person {person_id}" for year, key, person_id in rows)
        raise RuntimeError(
            "the per-status figures are household figures, but these tax_inputs rows belong "
            f"to a person: {named}. Delete them or make them household rows, then upgrade."
        )


def _copy_figures_up(bind: sa.Connection) -> int:
    """Each year's household rows of the three keys become figures of the year's own
    status; then the rows go, then their definitions. Returns the number of figures."""
    moved = bind.execute(
        sa.text(
            "INSERT INTO tax_status_figures (year, filing_status, key, value) "
            "SELECT i.year, y.filing_status, i.key, i.value "
            "FROM tax_inputs i JOIN tax_years y ON y.year = i.year "
            "WHERE i.key IN :keys AND i.person_id IS NULL"
        ).bindparams(_keys())
    ).rowcount
    bind.execute(sa.text("DELETE FROM tax_inputs WHERE key IN :keys").bindparams(_keys()))
    bind.execute(
        sa.text("DELETE FROM tax_input_definitions WHERE key IN :keys").bindparams(_keys())
    )
    return moved


def _move_figures_down(bind: sa.Connection) -> tuple[int, int]:
    """The three definitions come back where they were, and each year's figures for its OWN
    status become household rows again. Returns (restored, lost): a figure stored under any
    other status has nowhere to go, and nor has a row under any other key, which only a hand
    edit can have stored."""
    for key, label, sort_order in _DEFINITIONS:
        bind.execute(
            sa.text(
                "INSERT INTO tax_input_definitions "
                "(key, label, section, sort_order, is_derived, is_per_person) "
                "VALUES (:key, :label, :section, :sort_order, FALSE, FALSE) "
                "ON CONFLICT (key) DO NOTHING"
            ),
            {"key": key, "label": label, "section": _SECTION, "sort_order": sort_order},
        )
    # A plain INSERT: a household row that already holds one of the keys stops the downgrade
    # with a unique violation rather than being overwritten. The three keys only: a row under
    # any other key has no definition to go back under, and copying it would stop the
    # downgrade on the definitions FK. It stays behind with the table and counts as lost.
    restored = bind.execute(
        sa.text(
            "INSERT INTO tax_inputs (year, key, value, person_id) "
            "SELECT f.year, f.key, f.value, NULL FROM tax_status_figures f "
            "JOIN tax_years y ON y.year = f.year AND y.filing_status = f.filing_status "
            "WHERE f.key IN :keys"
        ).bindparams(_keys())
    ).rowcount
    stored = bind.execute(sa.text("SELECT count(*) FROM tax_status_figures")).scalar_one()
    return restored, stored - restored


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()
    _refuse_person_scoped_rows(bind)
    op.create_table(
        "tax_status_figures",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("filing_status", sa.String(length=20), nullable=False),
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("value", sa.Numeric(precision=14, scale=4), nullable=False),
        sa.ForeignKeyConstraint(
            ["year"],
            ["tax_years.year"],
            name=op.f("fk_tax_status_figures_year_tax_years"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_tax_status_figures")),
        sa.UniqueConstraint(
            "year", "filing_status", "key", name=op.f("uq_tax_status_figures_year_status_key")
        ),
    )
    moved = _copy_figures_up(bind)
    logger.info("tax status figures: moved %s input rows to their year's own status", moved)


def downgrade() -> None:
    """Downgrade schema.

    Lossy by design (spec §6.2): only each year's own-status figures have a household input
    row to go back to. The count of the others is logged before the table goes.
    """
    restored, lost = _move_figures_down(op.get_bind())
    logger.info(
        "tax status figures: restored %s as household inputs; %s under another filing "
        "status or key were lost",
        restored,
        lost,
    )
    op.drop_table("tax_status_figures")
