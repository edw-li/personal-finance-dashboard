"""The f12026121705 migration (2026-12-17 account connections spec §4.9, §8.6): two nullable
columns on balance_readings (what a reading held, and its cash) and two on connection_accounts
(the symbol a split by a holding is by, and whether its loan comes out of that row), exactly as
the models declare them, and nothing else; its downgrade drops the four and keeps every reading
and every mapping.

The test database is create_all-built, so the columns already exist there. The proof runs
inside ONE transaction that is always rolled back (Postgres DDL is transactional): store a
reading and a mapping, run the file's downgrade() through Alembic's operations (the state the
revision starts from), run its upgrade(), and compare the two tables with Base.metadata the way
`alembic check` does."""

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
    / "20261217_0500_f12026121705_reading_holdings.py"
)
READINGS = "balance_readings"
ACCOUNTS = "connection_accounts"
ADDED = {READINGS: {"holdings", "cash"}, ACCOUNTS: {"holding_symbol", "holding_less_loan"}}


def _migration():
    spec = importlib.util.spec_from_file_location("_reading_holdings_migration", MIGRATION)
    assert spec is not None and spec.loader is not None, MIGRATION
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def test_the_revision_chains_on_the_snaptrade_amounts_owed():
    migration = _migration()
    assert (migration.revision, migration.down_revision) == ("f12026121705", "f12026121704")


def test_the_downgrade_says_what_is_lost():
    doc = _migration().downgrade.__doc__ or ""
    assert "readings themselves stay" in doc and "Nothing yet" in doc


def _about_the_tables(diff) -> bool:
    """Whether a compare_metadata entry is about one of the two tables (entries are tuples, or
    lists of tuples for column modifications)."""
    entry = diff[0] if isinstance(diff, list) else diff
    return any(
        part in ADDED or getattr(getattr(part, "table", None), "name", None) in ADDED
        for part in entry[1:]
    )


def _columns(sync_conn) -> dict[str, dict[str, tuple[str, bool]]]:
    return {
        table: {
            column["name"]: (str(column["type"]), column["nullable"])
            for column in inspect(sync_conn).get_columns(table)
        }
        for table in ADDED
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
            "mapping_mode, invert_sign, is_gone, holding_symbol, holding_less_loan) SELECT id, "
            "'acct-1', 'Individual', 'investment', 'split', false, false, 'ACMT', true "
            "FROM connections"
        )
    )
    sync_conn.execute(
        text(
            "INSERT INTO balance_readings (connection_account_id, reading_date, balance, "
            "holdings, cash) SELECT id, :day, 50101.82, "
            '\'[{"symbol": "ACMT", "name": null, "units": "120.5", '
            '"price": "100.43"}]\'::jsonb, -325.12 FROM connection_accounts'
        ),
        {"day": date(2027, 1, 2)},
    )
    created = _columns(sync_conn)  # what create_all built from the models
    context = MigrationContext.configure(sync_conn, opts={"target_metadata": Base.metadata})
    with Operations.context(context):
        migration.downgrade()
    before = _columns(sync_conn)
    kept = {
        "readings": sync_conn.execute(
            text("SELECT reading_date, balance FROM balance_readings")
        ).all(),
        "mappings": sync_conn.execute(
            text("SELECT mapping_mode, external_id FROM connection_accounts")
        ).all(),
    }
    with Operations.context(context):
        migration.upgrade()
    after = _columns(sync_conn)
    drift = [diff for diff in compare_metadata(context, Base.metadata) if _about_the_tables(diff)]
    empty = {
        "readings": sync_conn.execute(text("SELECT holdings, cash FROM balance_readings")).all(),
        "mappings": sync_conn.execute(
            text("SELECT holding_symbol, holding_less_loan FROM connection_accounts")
        ).all(),
    }
    return {
        "created": created,
        "before": before,
        "kept": kept,
        "after": after,
        "drift": drift,
        "empty": empty,
    }


async def test_downgrade_drops_the_four_columns_and_upgrade_adds_them_back(db, engine):
    async with engine.connect() as conn:
        transaction = await conn.begin()
        try:
            seen = await conn.run_sync(_prove)
        finally:
            await transaction.rollback()
    for table, added in ADDED.items():
        assert added <= set(seen["created"][table])
        # These columns, and nothing else.
        assert set(seen["created"][table]) - set(seen["before"][table]) == added
    assert seen["kept"]["readings"] == [(date(2027, 1, 2), Decimal("50101.82"))]
    assert seen["kept"]["mappings"] == [("split", "acct-1")]
    assert seen["after"] == seen["created"]  # the same types and nullability as the models'
    assert seen["after"][READINGS]["holdings"][1] and seen["after"][READINGS]["cash"][1]
    assert seen["after"][ACCOUNTS]["holding_symbol"][1]
    assert seen["after"][ACCOUNTS]["holding_less_loan"][1] is False  # not null, default false
    assert seen["drift"] == []  # what `alembic check` would report for the two tables
    # A reading stored before has nothing held, and a mapping is no split by a holding.
    assert seen["empty"] == {"readings": [(None, None)], "mappings": [(None, False)]}
