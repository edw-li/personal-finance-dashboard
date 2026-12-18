"""The f12026121703 migration (2026-12-17 account connections spec §8.5): three nullable
columns on balance_readings, exactly as the model declares them, and nothing else; its
downgrade drops them and keeps every reading.

The test database is create_all-built, so the columns already exist there. The proof runs
inside ONE transaction that is always rolled back (Postgres DDL is transactional): store a
reading, run the file's downgrade() through Alembic's operations (the state the revision
starts from), run its upgrade(), and compare the table with Base.metadata the way
`alembic check` does."""

import importlib.util
from datetime import date
from pathlib import Path

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import inspect, text

from app.database import Base

MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "20261217_0300_f12026121703_reading_share_counts.py"
)
TABLE = "balance_readings"
ADDED = {"stock_symbol", "stock_units", "stock_price"}


def _migration():
    spec = importlib.util.spec_from_file_location("_reading_share_counts_migration", MIGRATION)
    assert spec is not None and spec.loader is not None, MIGRATION
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def test_the_revision_chains_on_spending_from_transactions():
    migration = _migration()
    assert (migration.revision, migration.down_revision) == ("f12026121703", "f12026121702")


def test_the_downgrade_says_what_is_lost():
    doc = _migration().downgrade.__doc__ or ""
    assert "share count" in doc and "readings themselves stay" in doc


def _about_the_table(diff) -> bool:
    """Whether a compare_metadata entry is about balance_readings (entries are tuples, or
    lists of tuples for column modifications)."""
    entry = diff[0] if isinstance(diff, list) else diff
    return any(
        part == TABLE or getattr(getattr(part, "table", None), "name", None) == TABLE
        for part in entry[1:]
    )


def _columns(sync_conn) -> dict[str, tuple[str, bool]]:
    return {
        column["name"]: (str(column["type"]), column["nullable"])
        for column in inspect(sync_conn).get_columns(TABLE)
    }


def _prove(sync_conn) -> dict[str, object]:
    migration = _migration()
    sync_conn.execute(
        text(
            "INSERT INTO connections (provider, environment, external_id, institution_name, "
            "status) VALUES ('snaptrade', 'production', 'login-1', 'Example Brokerage', "
            "'active')"
        )
    )
    sync_conn.execute(
        text(
            "INSERT INTO connection_accounts (connection_id, external_id, name, kind, "
            "mapping_mode, invert_sign, is_gone) SELECT id, 'acct-1', 'Stock Plan', "
            "'investment', 'unmapped', false, false FROM connections"
        )
    )
    sync_conn.execute(
        text(
            "INSERT INTO balance_readings (connection_account_id, reading_date, balance, "
            "stock_symbol, stock_units, stock_price) SELECT id, :day, 6150.00, 'ACME', "
            "300, 20.5 FROM connection_accounts"
        ),
        {"day": date(2027, 1, 2)},
    )
    created = _columns(sync_conn)  # what create_all built from the model
    context = MigrationContext.configure(sync_conn, opts={"target_metadata": Base.metadata})
    with Operations.context(context):
        migration.downgrade()
    before = _columns(sync_conn)
    kept = sync_conn.execute(text("SELECT reading_date, balance FROM balance_readings")).all()
    with Operations.context(context):
        migration.upgrade()
    after = _columns(sync_conn)
    drift = [diff for diff in compare_metadata(context, Base.metadata) if _about_the_table(diff)]
    empty = sync_conn.execute(
        text("SELECT stock_symbol, stock_units, stock_price FROM balance_readings")
    ).all()
    return {
        "created": created,
        "before": before,
        "kept": kept,
        "after": after,
        "drift": drift,
        "empty": empty,
    }


async def test_downgrade_drops_the_three_columns_and_upgrade_adds_them_back(db, engine):
    async with engine.connect() as conn:
        transaction = await conn.begin()
        try:
            seen = await conn.run_sync(_prove)
        finally:
            await transaction.rollback()
    assert ADDED <= set(seen["created"])
    assert set(seen["created"]) - set(seen["before"]) == ADDED  # the three, and nothing else
    assert len(seen["kept"]) == 1  # the reading itself survives a downgrade
    assert seen["after"] == seen["created"]  # the same types and nullability as the model's
    assert all(seen["after"][name][1] for name in ADDED)  # nullable: no row is rewritten
    assert seen["drift"] == []  # what `alembic check` would report for the table
    assert seen["empty"] == [(None, None, None)]  # an old reading simply has no share count
