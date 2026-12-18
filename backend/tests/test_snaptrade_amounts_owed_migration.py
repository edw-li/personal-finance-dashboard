"""The f12026121704 migration (2026-12-17 account connections spec §6.3): data only. A card or
loan read through SnapTrade was stored as SnapTrade's net value (a debt is negative); the
reader now stores the amount owed, and the revision negates what is already stored for those
accounts and sets their sign flip, so each is stored negative. Nothing else is touched: not a
SnapTrade investment account, not a Plaid card.

The proof runs inside ONE transaction that is always rolled back: store the rows the way the
older code left them, run the file's upgrade() through Alembic's operations, read them, run
its downgrade(), read them again."""

import importlib.util
from datetime import date
from decimal import Decimal
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text

from app.database import Base
from app.models.connections import INVERTED_KINDS

D = Decimal
MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "20261217_0400_f12026121704_snaptrade_amounts_owed.py"
)

# (login, account, kind, the sign flip, what the older code stored)
BEFORE = [
    ("snaptrade", "card", "line_of_credit", True, D("-120.50")),  # left at the default
    ("snaptrade", "card-unticked", "line_of_credit", False, D("-80.00")),  # the box cleared
    ("snaptrade", "loan", "mortgage", True, D("-250000.00")),
    ("snaptrade", "paid-off", "line_of_credit", True, D("0.00")),
    ("snaptrade", "brokerage", "investment", False, D("900.00")),
    ("snaptrade", "margin", "investment", False, D("-15.25")),  # not a liability kind
    ("plaid", "plaid-card", "credit", True, D("75.25")),  # already an amount owed
]


def _migration():
    spec = importlib.util.spec_from_file_location("_snaptrade_amounts_owed_migration", MIGRATION)
    assert spec is not None and spec.loader is not None, MIGRATION
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def test_the_revision_chains_on_the_reading_share_counts():
    migration = _migration()
    assert (migration.revision, migration.down_revision) == ("f12026121704", "f12026121703")


def test_the_revision_names_every_kind_stored_with_its_sign_flipped():
    owed = _migration().OWED
    assert all(f"'{kind}'" in owed for kind in INVERTED_KINDS)
    assert owed.count("'") == 2 * (len(INVERTED_KINDS) + 1)  # those kinds, and the provider


def test_the_downgrade_says_what_is_not_restored():
    doc = _migration().downgrade.__doc__ or ""
    assert "sign flip stays set" in doc and "Stored as negative" in doc


def _stored(sync_conn) -> dict[str, tuple[bool, Decimal, list[Decimal]]]:
    """Each account's sign flip, last balance and readings, by its external id."""
    rows = sync_conn.execute(
        text(
            "SELECT a.external_id, a.invert_sign, a.last_balance, "
            "array_agg(r.balance ORDER BY r.reading_date) FROM connection_accounts a "
            "JOIN balance_readings r ON r.connection_account_id = a.id "
            "GROUP BY a.external_id, a.invert_sign, a.last_balance"
        )
    ).all()
    return {name: (flip, last, list(readings)) for name, flip, last, readings in rows}


def _prove(sync_conn) -> dict[str, object]:
    migration = _migration()
    for provider in ("snaptrade", "plaid"):
        sync_conn.execute(
            text(
                "INSERT INTO connections (provider, environment, external_id, institution_name, "
                "status) VALUES (:provider, 'production', :login, 'Example', 'active')"
            ),
            {"provider": provider, "login": f"login-{provider}"},
        )
    for provider, name, kind, flip, value in BEFORE:
        sync_conn.execute(
            text(
                "INSERT INTO connection_accounts (connection_id, external_id, name, kind, "
                "mapping_mode, invert_sign, is_gone, last_balance) SELECT id, :name, :name, "
                ":kind, 'unmapped', :flip, false, :value FROM connections "
                "WHERE provider = :provider"
            ),
            {"provider": provider, "name": name, "kind": kind, "flip": flip, "value": value},
        )
        # Two days' readings: the same figure, and one a dollar further from zero.
        for day, reading in ((1, value), (2, value + (D(1) if value >= 0 else D(-1)))):
            sync_conn.execute(
                text(
                    "INSERT INTO balance_readings (connection_account_id, reading_date, "
                    "balance) SELECT id, :day, :reading FROM connection_accounts "
                    "WHERE external_id = :name"
                ),
                {"day": date(2027, 1, day), "reading": reading, "name": name},
            )
    before = _stored(sync_conn)
    context = MigrationContext.configure(sync_conn, opts={"target_metadata": Base.metadata})
    with Operations.context(context):
        migration.upgrade()
    after = _stored(sync_conn)
    with Operations.context(context):
        migration.downgrade()
    back = _stored(sync_conn)
    return {"before": before, "after": after, "back": back}


async def test_upgrade_stores_the_amount_owed_and_downgrade_the_net_value_again(db, engine):
    async with engine.connect() as conn:
        transaction = await conn.begin()
        try:
            seen = await conn.run_sync(_prove)
        finally:
            await transaction.rollback()
    before, after, back = seen["before"], seen["after"], seen["back"]

    # A SnapTrade card or loan: the amount owed, with the flip set, so it is stored negative.
    assert after["card"] == (True, D("120.50"), [D("120.50"), D("121.50")])
    assert after["card-unticked"] == (True, D("80.00"), [D("80.00"), D("81.00")])
    assert after["loan"] == (True, D("250000.00"), [D("250000.00"), D("250001.00")])
    # A card that owes nothing stays zero; one in credit (a positive net value) is owed to.
    assert after["paid-off"] == (True, D("0.00"), [D("0.00"), D("-1.00")])
    for name in ("card", "card-unticked", "loan"):
        flip, last, _ = after[name]
        assert (-last if flip else last) < 0  # what the dashboard would store

    # Everything else is exactly as it was.
    for name in ("brokerage", "margin", "plaid-card"):
        assert after[name] == before[name]

    # Back: the figures as the older code wrote them; the flip stays set.
    for name, (_, last, readings) in before.items():
        assert back[name][1:] == (last, readings)
    assert back["card-unticked"][0] is True
    assert {name: back[name][0] for name in ("brokerage", "margin", "plaid-card")} == {
        "brokerage": False,
        "margin": False,
        "plaid-card": True,
    }
