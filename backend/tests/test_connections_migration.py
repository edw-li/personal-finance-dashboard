"""The f12026121701 migration (2026-12-17 account connections spec §4.9): it creates the six
tables exactly as the models declare them, touches nothing else, and its downgrade drops them.

The test database is create_all-built, so the six tables already exist there. The proof runs
inside ONE transaction that is always rolled back (Postgres DDL is transactional): drop the six,
run the file's upgrade() through Alembic's operations, compare the result with Base.metadata
the way `alembic check` does, run downgrade(), and see the six gone. The full chain was also
run through the alembic CLI on a scratch database (upgrade head, check, downgrade -1).

f12026121703 later added three columns to one of the six (a reading's share count), and
f12026121705 four more to two of them (what a reading held, and the holding a split is by), and
f12026121801 one more (a reading's deposits), so the comparison with the models is made after
those revisions' upgrades too, as the chain runs them. f12026121801 also creates the portfolio
link tables, which hold a foreign key into the six, and an index on position_transactions; both
are dropped first, as a downgrade past that revision would drop them."""

import importlib.util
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
    / "20261217_0100_f12026121701_account_connections.py"
)
SIX = (
    "connections",
    "connection_accounts",
    "connection_split_members",
    "balance_readings",
    "account_rules",
    "sync_months",
)
LATER = (
    "bank_transactions",
    "bank_transaction_feeds",
    "spending_feed_accounts",
    "portfolio_link_changes",
    "portfolio_link_positions",
    "portfolio_links",
)
# The later revisions that alter the six.
SHARE_COUNTS = MIGRATION.with_name("20261217_0300_f12026121703_reading_share_counts.py")
HOLDINGS = MIGRATION.with_name("20261217_0500_f12026121705_reading_holdings.py")
PORTFOLIO_LINKS = MIGRATION.with_name("20261218_0100_f12026121801_portfolio_links.py")


def _migration(path: Path = MIGRATION):
    spec = importlib.util.spec_from_file_location(f"_migration_{path.stem}", path)
    assert spec is not None and spec.loader is not None, path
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


def test_the_revision_chains_on_the_filing_status_figures():
    migration = _migration()
    assert (migration.revision, migration.down_revision) == ("f12026121701", "f12026120701")


def test_the_downgrade_says_what_is_lost():
    doc = _migration().downgrade.__doc__ or ""
    assert "Plaid" in doc and "slot" in doc


def _prove(sync_conn) -> dict[str, object]:
    migration = _migration()
    # The spending-from-transactions tables (f12026121702) hold foreign keys into these six,
    # so they go too, as a downgrade past that revision would drop them first.
    tables = [Base.metadata.tables[name] for name in (*SIX, *LATER)]
    Base.metadata.drop_all(sync_conn, tables=tables)
    sync_conn.execute(text("DROP INDEX ux_position_txn_sync"))
    before = set(inspect(sync_conn).get_table_names())
    context = MigrationContext.configure(sync_conn, opts={"target_metadata": Base.metadata})
    share_counts = _migration(SHARE_COUNTS)
    holdings = _migration(HOLDINGS)
    portfolio_links = _migration(PORTFOLIO_LINKS)
    with Operations.context(context):
        migration.upgrade()
    after_up = set(inspect(sync_conn).get_table_names())
    with Operations.context(context):
        share_counts.upgrade()
        holdings.upgrade()
        portfolio_links.upgrade()
    drift = [diff for diff in compare_metadata(context, Base.metadata) if _table_of(diff)]
    with Operations.context(context):
        portfolio_links.downgrade()
        holdings.downgrade()
        share_counts.downgrade()
        migration.downgrade()
    after_down = set(inspect(sync_conn).get_table_names())
    return {"before": before, "up": after_up, "drift": drift, "down": after_down}


async def test_upgrade_builds_the_models_and_downgrade_drops_them(db, engine):
    async with engine.connect() as conn:
        transaction = await conn.begin()
        try:
            seen = await conn.run_sync(_prove)
        finally:
            await transaction.rollback()
    assert not seen["before"] & set(SIX)
    assert seen["up"] - seen["before"] == set(SIX)  # the six, and nothing else
    assert seen["drift"] == []  # what `alembic check` would report for the six
    assert seen["down"] == seen["before"]
