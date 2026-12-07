"""Comp reviews hold their statement; grants gain a vest step, the special kind, grant facts and
a review link; company vest-date exceptions (2026-12-06 spec §10).

downgrade() re-creates uq_comp_events_focal_year and FAILS while two reviews share a focal
year — delete or re-year one first. unvested_price comes back as unvested_value /
unvested_rsus (4dp); a value with no RSU count comes back null.
"""

import sqlalchemy as sa

from alembic import op

revision = "f12026120601"
down_revision = "f12026092901"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # comp_events: label becomes the key, focal_year may repeat. The backfill names every
    # existing row after its (still unique) year, so the new unique constraint cannot collide.
    op.add_column("comp_events", sa.Column("label", sa.String(60), nullable=True))
    op.execute("UPDATE comp_events SET label = focal_year::text || ' focal'")
    op.alter_column("comp_events", "label", nullable=False)
    op.create_unique_constraint(op.f("uq_comp_events_label"), "comp_events", ["label"])
    op.drop_constraint("uq_comp_events_focal_year", "comp_events", type_="unique")
    op.add_column(
        "comp_events",
        sa.Column("cycle", sa.String(12), nullable=False, server_default="standard"),
    )
    op.add_column("comp_events", sa.Column("level", sa.String(60), nullable=True))
    op.add_column("comp_events", sa.Column("base_effective_date", sa.Date(), nullable=True))
    op.add_column("comp_events", sa.Column("grant_date", sa.Date(), nullable=True))
    op.add_column("comp_events", sa.Column("unvested_value", sa.Numeric(14, 2), nullable=True))
    op.add_column("comp_events", sa.Column("unvested_as_of", sa.Date(), nullable=True))
    op.add_column("comp_events", sa.Column("stated_annual_pay", sa.Numeric(14, 2), nullable=True))
    op.add_column(
        "comp_events",
        sa.Column("split_factor", sa.Integer(), nullable=False, server_default="1"),
    )
    # The statement's figure is the VALUE (the price was only ever value / count), so it is
    # what survives; a half-filled pair had no value to carry.
    op.execute(
        "UPDATE comp_events SET unvested_value = round(unvested_rsus * unvested_price, 2) "
        "WHERE unvested_rsus IS NOT NULL AND unvested_price IS NOT NULL"
    )
    op.drop_column("comp_events", "unvested_price")

    # rsu_grants: server_default so existing rows land on the quarterly 6.25% step in the same
    # statement — exactly the step every grant has vested on so far.
    op.add_column(
        "rsu_grants",
        sa.Column("step_pct", sa.Numeric(7, 4), nullable=False, server_default="0.0625"),
    )
    op.add_column("rsu_grants", sa.Column("grant_date", sa.Date(), nullable=True))
    op.add_column("rsu_grants", sa.Column("grant_value", sa.Numeric(14, 2), nullable=True))
    op.add_column("rsu_grants", sa.Column("award_id", sa.String(40), nullable=True))
    op.create_unique_constraint(op.f("uq_rsu_grants_award_id"), "rsu_grants", ["award_id"])
    op.add_column("rsu_grants", sa.Column("comp_event_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        op.f("fk_rsu_grants_comp_event_id_comp_events"),
        "rsu_grants",
        "comp_events",
        ["comp_event_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(op.f("ix_rsu_grants_comp_event_id"), "rsu_grants", ["comp_event_id"])

    op.create_table(
        "vest_date_exceptions",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("scheduled_date", sa.Date(), nullable=False),
        sa.Column("actual_date", sa.Date(), nullable=False),
        sa.Column("note", sa.String(200), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_vest_date_exceptions")),
        sa.UniqueConstraint("scheduled_date", name=op.f("uq_vest_date_exceptions_scheduled_date")),
    )


def downgrade() -> None:
    op.drop_table("vest_date_exceptions")
    op.drop_index(op.f("ix_rsu_grants_comp_event_id"), table_name="rsu_grants")
    op.drop_constraint(
        op.f("fk_rsu_grants_comp_event_id_comp_events"), "rsu_grants", type_="foreignkey"
    )
    op.drop_column("rsu_grants", "comp_event_id")
    op.drop_constraint(op.f("uq_rsu_grants_award_id"), "rsu_grants", type_="unique")
    for column in ("award_id", "grant_value", "grant_date", "step_pct"):
        op.drop_column("rsu_grants", column)

    op.add_column("comp_events", sa.Column("unvested_price", sa.Numeric(14, 4), nullable=True))
    op.execute(
        "UPDATE comp_events SET unvested_price = round(unvested_value / unvested_rsus, 4) "
        "WHERE unvested_value IS NOT NULL AND unvested_rsus IS NOT NULL AND unvested_rsus > 0"
    )
    for column in (
        "split_factor",
        "stated_annual_pay",
        "unvested_as_of",
        "unvested_value",
        "grant_date",
        "base_effective_date",
        "level",
        "cycle",
    ):
        op.drop_column("comp_events", column)
    op.create_unique_constraint("uq_comp_events_focal_year", "comp_events", ["focal_year"])
    op.drop_constraint(op.f("uq_comp_events_label"), "comp_events", type_="unique")
    op.drop_column("comp_events", "label")
