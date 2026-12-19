"""The three tables that keep Portfolio positions up to date from linked brokerage accounts
(2026-12-18 portfolio positions spec §4). Invented institutions, tickers and figures only."""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.database import Base
from app.models import (
    AWARD_COSTS,
    CHANGE_KINDS,
    COST_SOURCES,
    LINK_STATUSES,
    POSITION_PARTS,
    ConnectionAccount,
    PortfolioLink,
    PortfolioLinkChange,
    PortfolioLinkPosition,
)
from app.services.snapshot import EXCLUDED_TABLES, EXPORTED_TABLES
from tests import connections_factories as cf

POSITION_TABLES = {"portfolio_links", "portfolio_link_positions", "portfolio_link_changes"}
# Every table on the connection side: the six of the account connections spec, the six of
# spending from transactions, and these three. A foreign key may point at any of them.
CONNECTION_SIDE = {
    "connections",
    "connection_accounts",
    "connection_split_members",
    "balance_readings",
    "account_rules",
    "sync_months",
    *POSITION_TABLES,
}
NOW = datetime(2027, 1, 4, 14, 0, tzinfo=UTC)


def test_vocabularies_are_the_spec_lists():
    assert LINK_STATUSES == ("active", "paused")
    assert AWARD_COSTS == ("close", "none")
    assert POSITION_PARTS == ("all", "espp", "rest")
    assert COST_SOURCES == ("reported", "lots", "carried", "none")
    assert CHANGE_KINDS == (
        "linked",
        "unlinked",
        "paused",
        "added",
        "removed",
        "shares",
        "cost",
        "lapsed",
        "set",
    )


def test_the_three_tables_are_neither_exported_nor_restored():
    assert POSITION_TABLES <= set(Base.metadata.tables)
    assert POSITION_TABLES <= EXCLUDED_TABLES
    assert not POSITION_TABLES & {name for _, name in EXPORTED_TABLES}


def test_every_foreign_key_stays_on_the_connection_side():
    """Spec §4: a restore TRUNCATEs every exported table with CASCADE, which would empty any
    table holding a foreign key into one of them. A Portfolio account is named by its label and
    a security by its ticker instead."""
    exported = {name for _, name in EXPORTED_TABLES}
    seen = set()
    for name in sorted(POSITION_TABLES):
        for fk in Base.metadata.tables[name].foreign_keys:
            target = fk.column.table.name
            seen.add((name, fk.parent.name, target))
            assert target not in exported, f"{name}.{fk.parent.name} references {target}"
            assert target in CONNECTION_SIDE, f"{name}.{fk.parent.name} references {target}"
    assert seen == {
        ("portfolio_links", "connection_account_id", "connection_accounts"),
        ("portfolio_link_positions", "link_id", "portfolio_links"),
        ("portfolio_link_changes", "link_id", "portfolio_links"),
        ("portfolio_link_changes", "position_id", "portfolio_link_positions"),
    }


def test_labels_and_tickers_are_plain_strings():
    for table, column in (
        ("portfolio_links", "account"),
        ("portfolio_links", "rest_account"),
        ("portfolio_link_positions", "symbol"),
        ("portfolio_link_positions", "shown_as"),
        ("portfolio_link_changes", "account"),
        ("portfolio_link_changes", "ticker"),
    ):
        assert not Base.metadata.tables[table].c[column].foreign_keys


def test_constraint_and_index_names_are_distinct_and_fit_postgres():
    names = []
    for table in POSITION_TABLES:
        t = Base.metadata.tables[table]
        names += [c.name for c in t.constraints] + [i.name for i in t.indexes]
    assert len(names) == len(set(names))
    assert all(len(name.encode()) <= 63 for name in names), names
    assert {
        "uq_portfolio_links_connection_account_id",
        "uq_portfolio_link_positions_link_id",
        "ix_portfolio_link_changes_link_id_at",
        "fk_portfolio_link_changes_position_id_portfolio_link_positions",
    } <= set(names)


async def _brokerage(db, external_id: str = "acct-1") -> ConnectionAccount:
    login = await cf.login(
        db, f"login-{external_id}", provider="snaptrade", institution="Example Brokerage"
    )
    return await cf.external(db, login, external_id, kind="investment", name="Individual")


async def test_a_link_its_positions_and_changes_round_trip_with_their_defaults(db):
    row = await _brokerage(db)
    link = PortfolioLink(connection_account_id=row.id, account="Example Taxable")
    db.add(link)
    await db.flush()
    position = PortfolioLinkPosition(
        link_id=link.id, part="all", symbol="ACMT", cost_source="reported"
    )
    db.add(position)
    await db.flush()
    db.add(
        PortfolioLinkChange(
            link_id=link.id,
            position_id=position.id,
            account="Example Taxable",
            ticker="ACMT",
            kind="added",
            text="Added 12 shares",
        )
    )
    await db.commit()

    stored = (await db.execute(select(PortfolioLink))).scalar_one()
    assert (stored.status, stored.award_cost, stored.rest_account) == ("active", "close", None)
    assert stored.linked_at is not None and stored.linked_at.tzinfo is not None
    assert stored.before is None and stored.applied_at is None and stored.problem is None
    held = (await db.execute(select(PortfolioLinkPosition))).scalar_one()
    assert held.left_off is False and held.needs_choice is False
    assert held.own_shares_keep is False and held.own_cost_keep is False
    assert held.updated_at is not None
    change = (await db.execute(select(PortfolioLinkChange))).scalar_one()
    assert change.at is not None and change.detail is None


async def test_one_link_per_brokerage_account(db):
    row = await _brokerage(db)
    db.add(PortfolioLink(connection_account_id=row.id, account="Example Taxable"))
    await db.commit()
    db.add(PortfolioLink(connection_account_id=row.id, account="Example Other"))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_one_position_per_link_part_and_symbol(db):
    row = await _brokerage(db)
    link = PortfolioLink(connection_account_id=row.id, account="Example Awards")
    db.add(link)
    await db.flush()
    db.add_all(
        [
            PortfolioLinkPosition(link_id=link.id, part="espp", symbol="ACME", cost_source="lots"),
            PortfolioLinkPosition(link_id=link.id, part="rest", symbol="ACME", cost_source="none"),
        ]
    )
    await db.commit()
    db.add(PortfolioLinkPosition(link_id=link.id, part="rest", symbol="ACME", cost_source="none"))
    with pytest.raises(IntegrityError):
        await db.commit()
    await db.rollback()


async def test_removing_the_account_removes_its_link_and_a_position_leaves_its_lines(db):
    row = await _brokerage(db)
    link = PortfolioLink(
        connection_account_id=row.id,
        account="Example Taxable",
        before=[{"ticker": "ACMT", "shares": "10"}],
        applied_reading=date(2027, 1, 4),
        applied_at=NOW,
    )
    db.add(link)
    await db.flush()
    position = PortfolioLinkPosition(
        link_id=link.id,
        part="all",
        symbol="PLN1",
        shown_as="ACMX",
        units=Decimal("100.5"),
        carried_cost=Decimal("1500.00"),
        cost_source="carried",
    )
    db.add(position)
    await db.flush()
    db.add(
        PortfolioLinkChange(
            link_id=link.id,
            position_id=position.id,
            account="Example Taxable",
            kind="cost",
            text="Cost 1,500.00",
        )
    )
    await db.commit()
    assert (await db.execute(select(PortfolioLink.before))).scalar_one() == [
        {"ticker": "ACMT", "shares": "10"}
    ]

    await db.delete(position)
    await db.commit()
    line = (
        await db.execute(select(PortfolioLinkChange).execution_options(populate_existing=True))
    ).scalar_one()
    assert line.position_id is None  # ON DELETE SET NULL: the record of what changed stays

    await db.delete(await db.get(ConnectionAccount, row.id))
    await db.commit()
    assert (await db.execute(select(PortfolioLink))).first() is None
    assert (await db.execute(select(PortfolioLinkChange))).first() is None
