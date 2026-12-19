"""The f12026121801 migration (2026-12-18 portfolio positions spec §4, §12): three tables for the
links, a nullable column on balance_readings and a partial unique index on position_transactions,
exactly as the models declare them; its downgrade turns every sync row into a typed row first,
then drops the index, the column and the three tables, and keeps every ledger row and reading.

The test database is create_all-built, so everything the revision adds already exists there.
The proof runs inside ONE transaction that is always rolled back (Postgres DDL is
transactional): store a link, a reading and ledger rows, run the file's downgrade() through
Alembic's operations (the state the revision starts from), run its upgrade(), and compare the
tables with Base.metadata the way `alembic check` does. Invented names and figures only."""

import importlib.util
from datetime import date
from decimal import Decimal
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
    / "20261218_0100_f12026121801_portfolio_links.py"
)
THREE = {"portfolio_links", "portfolio_link_positions", "portfolio_link_changes"}
ALTERED = {"balance_readings", "position_transactions"}
INDEX = "ux_position_txn_sync"


def _migration():
    spec = importlib.util.spec_from_file_location("_portfolio_links_migration", MIGRATION)
    assert spec is not None and spec.loader is not None, MIGRATION
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def test_the_revision_chains_on_the_reading_holdings():
    migration = _migration()
    assert (migration.revision, migration.down_revision) == ("f12026121801", "f12026121705")


def test_the_downgrade_says_what_is_lost():
    doc = _migration().downgrade.__doc__ or ""
    assert "typed row" in doc and "record of what the reads changed" in doc


def _about_the_tables(diff) -> bool:
    """Whether a compare_metadata entry is about one of the tables the revision touches
    (entries are tuples, or lists of tuples for column modifications)."""
    entry = diff[0] if isinstance(diff, list) else diff
    tables = THREE | ALTERED
    for part in entry[1:]:
        if isinstance(part, str) and part in tables:
            return True
        if getattr(part, "name", None) in tables:
            return True
        if getattr(getattr(part, "table", None), "name", None) in tables:
            return True
    return False


def _shape(sync_conn) -> dict[str, object]:
    inspector = inspect(sync_conn)
    tables = set(inspector.get_table_names())
    return {
        "tables": tables & THREE,
        "columns": {
            name: {
                column["name"]: (str(column["type"]), column["nullable"])
                for column in inspector.get_columns(name)
            }
            for name in sorted((THREE & tables) | {"balance_readings"})
        },
        "index": sync_conn.execute(
            text("SELECT indexdef FROM pg_indexes WHERE indexname = :name"), {"name": INDEX}
        ).scalar(),
    }


def _seed(sync_conn) -> None:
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
            "mapping_mode, invert_sign, is_gone, holding_less_loan) SELECT id, 'acct-1', "
            "'Individual', 'investment', 'unmapped', false, false, false FROM connections"
        )
    )
    sync_conn.execute(
        text(
            "INSERT INTO balance_readings (connection_account_id, reading_date, balance, "
            "deposits) SELECT id, :day, 1700.00, "
            '\'[{"on": "2027-01-04", "units": "42", "award": true}]\'::jsonb '
            "FROM connection_accounts"
        ),
        {"day": date(2027, 1, 4)},
    )
    sync_conn.execute(
        text(
            "INSERT INTO portfolio_links (connection_account_id, account) "
            "SELECT id, 'Example Taxable' FROM connection_accounts"
        )
    )
    sync_conn.execute(
        text(
            "INSERT INTO securities (ticker, name, holding_type, is_manual_priced, is_active) "
            "VALUES ('ACMT', 'Acme Total Market', 'etf', false, true)"
        )
    )
    sync_conn.execute(text("INSERT INTO portfolio_accounts (label) VALUES ('Example Taxable')"))
    for source, shares in (("ui", "10"), ("sync", "12")):
        sync_conn.execute(
            text(
                "INSERT INTO position_transactions (security_id, portfolio_account_id, type, "
                "shares, price, sort_index, source) SELECT s.id, a.id, 'buy', :shares, 20, "
                "10, :source FROM securities s, portfolio_accounts a"
            ),
            {"shares": Decimal(shares), "source": source},
        )


def _ledger(sync_conn) -> list[tuple[Decimal, str]]:
    return [
        tuple(row)
        for row in sync_conn.execute(
            text("SELECT shares, source FROM position_transactions ORDER BY shares")
        )
    ]


def _prove(sync_conn) -> dict[str, object]:
    migration = _migration()
    _seed(sync_conn)
    created = _shape(sync_conn)  # what create_all built from the models
    context = MigrationContext.configure(sync_conn, opts={"target_metadata": Base.metadata})
    with Operations.context(context):
        migration.downgrade()
    before = _shape(sync_conn)
    kept = {
        "ledger": _ledger(sync_conn),
        "readings": sync_conn.execute(
            text("SELECT reading_date, balance FROM balance_readings")
        ).all(),
    }
    with Operations.context(context):
        migration.upgrade()
    after = _shape(sync_conn)
    drift = [diff for diff in compare_metadata(context, Base.metadata) if _about_the_tables(diff)]
    return {
        "created": created,
        "before": before,
        "kept": kept,
        "after": after,
        "drift": drift,
        "deposits": sync_conn.execute(text("SELECT deposits FROM balance_readings")).all(),
    }


async def test_downgrade_keeps_the_rows_as_typed_rows_and_upgrade_builds_the_models(db, engine):
    async with engine.connect() as conn:
        transaction = await conn.begin()
        try:
            seen = await conn.run_sync(_prove)
        finally:
            await transaction.rollback()
    created, before, after = seen["created"], seen["before"], seen["after"]
    assert created["tables"] == THREE
    assert "WHERE ((source)::text = 'sync'::text)" in created["index"]
    # The downgrade: the three tables, the column and the index gone, nothing else.
    assert before["tables"] == set() and before["index"] is None
    readings_before = set(before["columns"]["balance_readings"])
    assert set(created["columns"]["balance_readings"]) - readings_before == {"deposits"}
    # Every ledger row stays; the link's row is a typed row now.
    assert seen["kept"]["ledger"] == [(Decimal("10.000000"), "ui"), (Decimal("12.000000"), "ui")]
    assert seen["kept"]["readings"] == [(date(2027, 1, 4), Decimal("1700.00"))]
    # The upgrade: the same tables, types, nullability and index as the models'.
    assert after == created
    assert seen["drift"] == []  # what `alembic check` would report for these tables
    assert seen["deposits"] == [(None,)]  # a reading stored before has no deposits
