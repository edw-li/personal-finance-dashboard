"""The f12026121702 migration (2026-12-17 spending from transactions spec §4.9): it creates the
six tables exactly as the models declare them, touches nothing else, its downgrade drops them,
and an upgrade after the downgrade builds them again.

The test database is create_all-built, so the six tables already exist there. The proof runs
inside ONE transaction that is always rolled back (Postgres DDL is transactional), the
f12026121701 test's pattern: drop the six, run the file's upgrade() through Alembic's
operations, compare the result with Base.metadata the way `alembic check` does, downgrade, and
upgrade once more."""

import importlib.util
from pathlib import Path

from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import inspect

from app.database import Base
from app.services.snapshot import EXCLUDED_TABLES, EXPORTED_TABLES

MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "20261217_0200_f12026121702_spending_from_transactions.py"
)
SIX = (
    "bank_transactions",
    "bank_transaction_feeds",
    "spending_feed_accounts",
    "spending_rules",
    "spending_category_map",
    "spending_sync_months",
)


def _migration():
    spec = importlib.util.spec_from_file_location("_spending_feed_migration", MIGRATION)
    assert spec is not None and spec.loader is not None, MIGRATION
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def _table_of(diff) -> str | None:
    """The table a compare_metadata entry is about (entries are tuples, or lists of tuples
    for column modifications)."""
    entry = diff[0] if isinstance(diff, list) else diff
    for part in entry[1:]:
        name = getattr(part, "name", None)
        table = getattr(part, "table", None)
        if table is not None and getattr(table, "name", None) in SIX:
            return table.name
        if name in SIX:
            return name
        if isinstance(part, str) and part in SIX:
            return part
    return None


def test_the_revision_chains_on_account_connections():
    migration = _migration()
    assert (migration.revision, migration.down_revision) == ("f12026121702", "f12026121701")


def test_the_downgrade_says_what_is_lost():
    doc = _migration().downgrade.__doc__ or ""
    assert "transactions" in doc and "rules" in doc


def test_the_six_tables_stay_out_of_the_export():
    assert set(SIX) <= EXCLUDED_TABLES
    assert not set(SIX) & {name for _, name in EXPORTED_TABLES}


def _names(sync_conn) -> set[str]:
    return set(inspect(sync_conn).get_table_names())


def _shape(sync_conn) -> dict[str, object]:
    """Every index and unique constraint of the six, by name: what a second upgrade must
    rebuild exactly."""
    inspector = inspect(sync_conn)
    shape: dict[str, object] = {}
    for name in SIX:
        shape[name] = (
            sorted(ix["name"] for ix in inspector.get_indexes(name)),
            sorted(uq["name"] for uq in inspector.get_unique_constraints(name)),
            sorted(ck["name"] for ck in inspector.get_check_constraints(name)),
            sorted(fk["name"] for fk in inspector.get_foreign_keys(name)),
        )
    return shape


def _prove(sync_conn) -> dict[str, object]:
    migration = _migration()
    created = _shape(sync_conn)  # what create_all built from the models
    tables = [Base.metadata.tables[name] for name in SIX]
    Base.metadata.drop_all(sync_conn, tables=tables)
    before = _names(sync_conn)
    context = MigrationContext.configure(sync_conn, opts={"target_metadata": Base.metadata})
    with Operations.context(context):
        migration.upgrade()
    after_up = _names(sync_conn)
    drift = [diff for diff in compare_metadata(context, Base.metadata) if _table_of(diff)]
    shape_up = _shape(sync_conn)
    with Operations.context(context):
        migration.downgrade()
    after_down = _names(sync_conn)
    with Operations.context(context):
        migration.upgrade()
    after_again = _names(sync_conn)
    shape_again = _shape(sync_conn)
    return {
        "created": created,
        "before": before,
        "up": after_up,
        "drift": drift,
        "shape_up": shape_up,
        "down": after_down,
        "again": after_again,
        "shape_again": shape_again,
    }


async def test_upgrade_downgrade_and_upgrade_again(db, engine):
    async with engine.connect() as conn:
        transaction = await conn.begin()
        try:
            seen = await conn.run_sync(_prove)
        finally:
            await transaction.rollback()
    assert not seen["before"] & set(SIX)
    assert seen["up"] - seen["before"] == set(SIX)  # the six, and nothing else
    assert seen["drift"] == []  # what `alembic check` would report for the six
    assert seen["shape_up"] == seen["created"]  # the same names the models give them
    assert seen["down"] == seen["before"]
    assert seen["again"] == seen["up"]
    assert seen["shape_again"] == seen["shape_up"]
