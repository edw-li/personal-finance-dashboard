"""The f12026120701 migration (2026-12-07 filing-status spec §6.2): the three per-status
figures move from household `tax_inputs` rows to `tax_status_figures` under each year's OWN
status, and back. The test database is create_all-built (the new table exists and the three
definitions do not), so these tests drive the migration's data steps on the session's own
connection; the batch's final task runs the file itself through alembic on a scratch
database. Invented figures only."""

import importlib.util
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import delete, select

from app.models import Person, TaxInput, TaxInputDefinition, TaxStatusFigure, TaxYear
from app.seed import seed_tax_definitions
from app.tax_keys import DEDUCTIONS, STATUS_FIGURE_KEYS, TAX_INPUT_DEFINITIONS
from tests.status_figures import FLAT_TABLES, JOINT_FIGURES, SINGLE_FIGURES, put_brackets

SUMMARY = "/api/v1/taxes/summary"
MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "20261207_0100_f12026120701_tax_status_figures.py"
)


def _migration():
    """The migration module, loaded from its file as test_tax_keys loads b8e1c5f7a204."""
    spec = importlib.util.spec_from_file_location("_tax_status_figures_migration", MIGRATION)
    assert spec is not None and spec.loader is not None, MIGRATION
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


async def _run(db, step):
    """One of the migration's data steps, on the session's own connection."""
    return await db.run_sync(lambda session: step(session.connection()))


async def _upgrade_data(db, migration) -> int:
    """upgrade()'s data steps in upgrade()'s order: the refusal, then the copy."""
    await _run(db, migration._refuse_person_scoped_rows)
    moved = await _run(db, migration._copy_figures_up)
    await db.commit()
    return moved


async def _legacy_definitions(db) -> None:
    """The definitions as a database from before this batch holds them: today's seed plus
    the three the migration removes, from the migration's own record of them."""
    await seed_tax_definitions(db)
    migration = _migration()
    db.add_all(
        TaxInputDefinition(
            key=key,
            label=label,
            section=migration._SECTION,
            sort_order=sort_order,
            is_derived=False,
            is_per_person=False,
        )
        for key, label, sort_order in migration._DEFINITIONS
    )
    await db.commit()


async def _legacy_year(db, year: int, status: str, figures: dict[str, str]) -> None:
    """A year as it stood before this batch: 95,000 of 1099 income and its figures, all
    household input rows."""
    db.add(TaxYear(year=year, filing_status=status))
    await db.flush()
    values = {"other_income_1099": "95000", **figures}
    db.add_all(TaxInput(year=year, key=key, value=Decimal(value)) for key, value in values.items())
    await db.commit()


def _figure(year: int, status: str, key: str, value: str) -> TaxStatusFigure:
    return TaxStatusFigure(year=year, filing_status=status, key=key, value=Decimal(value))


async def _figures(db) -> dict[tuple[int, str, str], Decimal]:
    columns = (TaxStatusFigure.year, TaxStatusFigure.filing_status, TaxStatusFigure.key)
    rows = await db.execute(select(*columns, TaxStatusFigure.value))
    return {(year, status, key): value for year, status, key, value in rows}


async def _inputs(db) -> dict[tuple[int, str, int | None], Decimal]:
    columns = (TaxInput.year, TaxInput.key, TaxInput.person_id)
    rows = await db.execute(select(*columns, TaxInput.value))
    return {(year, key, person_id): value for year, key, person_id, value in rows}


def test_the_migration_records_the_three_definitions_it_removes():
    """Spelled out, not imported (a migration is a record of what ran, the b8e1c5f7a204
    precedent), so pinned here: the keys are the figures the app now stores per status, the
    rows are the definitions as they were seeded, and their old sort orders are still free
    for the downgrade to put them back."""
    migration = _migration()
    assert (migration.revision, migration.down_revision) == ("f12026120701", "f12026120601")
    assert migration._FIGURE_KEYS == STATUS_FIGURE_KEYS
    assert migration._SECTION == DEDUCTIONS
    assert migration._DEFINITIONS == (
        ("standard_deduction", "Standard Deduction", 80),
        ("state_standard_deduction", "State Standard Deduction", 150),
        ("state_exemption_credits", "State Exemption Credits", 160),
    )
    taken = {
        order for _key, _label, section, order, _ in TAX_INPUT_DEFINITIONS if section == DEDUCTIONS
    }
    assert not taken & {order for _key, _label, order in migration._DEFINITIONS}


async def test_the_upgrade_moves_each_years_rows_to_its_own_status(db):
    migration = _migration()
    await _legacy_definitions(db)
    figures_2024 = {"standard_deduction": "14000", "state_exemption_credits": "100"}
    await _legacy_year(db, 2024, "single", figures_2024)
    await _legacy_year(db, 2025, "married_joint", {"standard_deduction": "28000"})

    assert await _upgrade_data(db, migration) == 3

    assert await _figures(db) == {
        (2024, "single", "standard_deduction"): Decimal("14000"),
        (2024, "single", "state_exemption_credits"): Decimal("100"),
        (2025, "married_joint", "standard_deduction"): Decimal("28000"),
    }
    # The three keys left the inputs and every other row stayed.
    assert await _inputs(db) == {
        (2024, "other_income_1099", None): Decimal("95000"),
        (2025, "other_income_1099", None): Decimal("95000"),
    }
    # Their definitions went after them; the others stayed.
    defined = set((await db.execute(select(TaxInputDefinition.key))).scalars())
    assert not defined & set(STATUS_FIGURE_KEYS)
    assert "other_income_1099" in defined


async def test_the_upgrade_refuses_a_person_scoped_row_and_names_it(db):
    """Neither the API nor the importer stores these keys for a person, so such a row is a
    hand edit: the upgrade stops and names it rather than drop it (spec §6.2)."""
    migration = _migration()
    await _legacy_definitions(db)
    await _legacy_year(db, 2024, "single", {"standard_deduction": "14000"})
    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.flush()
    db.add(TaxInput(year=2024, key="standard_deduction", person_id=me.id, value=Decimal("1")))
    await db.commit()

    with pytest.raises(RuntimeError, match=f"2024/standard_deduction/person {me.id}"):
        await _upgrade_data(db, migration)

    # It stopped before the copy: nothing moved and every row is where it was.
    assert await _figures(db) == {}
    assert len(await _inputs(db)) == 3


async def test_the_downgrade_restores_the_own_status_figures_and_counts_the_rest(db):
    """Each year's figures for its OWN status become household inputs again, under their
    old definitions. One stored under another status has nowhere to go, and the count of
    those is what the downgrade logs (spec §6.2)."""
    migration = _migration()
    await seed_tax_definitions(db)
    db.add_all(
        [
            TaxYear(year=2024, filing_status="single"),
            TaxYear(year=2025, filing_status="married_joint"),
        ]
    )
    await db.flush()
    db.add_all(
        [
            _figure(2024, "single", "standard_deduction", "14000"),
            _figure(2024, "married_joint", "standard_deduction", "28000"),
            _figure(2025, "married_joint", "state_exemption_credits", "200"),
        ]
    )
    await db.commit()

    assert await _run(db, migration._move_figures_down) == (2, 1)
    await db.commit()

    assert await _inputs(db) == {
        (2024, "standard_deduction", None): Decimal("14000"),
        (2025, "state_exemption_credits", None): Decimal("200"),
    }
    restored = await db.execute(
        select(
            TaxInputDefinition.key,
            TaxInputDefinition.label,
            TaxInputDefinition.section,
            TaxInputDefinition.sort_order,
            TaxInputDefinition.is_derived,
            TaxInputDefinition.is_per_person,
        )
        .where(TaxInputDefinition.key.in_(STATUS_FIGURE_KEYS))
        .order_by(TaxInputDefinition.sort_order)
    )
    assert [tuple(row) for row in restored] == [
        ("standard_deduction", "Standard Deduction", "deductions", 80, False, False),
        ("state_standard_deduction", "State Standard Deduction", "deductions", 150, False, False),
        ("state_exemption_credits", "State Exemption Credits", "deductions", 160, False, False),
    ]


async def test_the_downgrade_copies_back_only_the_three_keys(db):
    """A row under any other key was added outside the app (neither the PUT nor the importer
    writes one), and it has no definition to go back under: copying it would abort the
    downgrade on the definitions FK. It goes with the table, counted as lost."""
    migration = _migration()
    await seed_tax_definitions(db)
    db.add(TaxYear(year=2024, filing_status="single"))
    await db.flush()
    db.add_all(
        [
            _figure(2024, "single", "standard_deduction", "14000"),
            _figure(2024, "single", "hand_typed_key", "1"),
        ]
    )
    await db.commit()

    assert await _run(db, migration._move_figures_down) == (1, 1)
    await db.commit()

    assert await _inputs(db) == {(2024, "standard_deduction", None): Decimal("14000")}


async def test_a_round_trip_prices_every_year_as_before(auth_client, db):
    """Upgrade, downgrade, upgrade: every figure comes back to the same year, status and
    value, and at every step the trend feed prices every year exactly as it did before the
    first upgrade, while the figures were still household input rows."""
    migration = _migration()
    await _legacy_definitions(db)
    await _legacy_year(db, 2024, "single", SINGLE_FIGURES)
    await _legacy_year(db, 2025, "married_joint", JOINT_FIGURES)
    await put_brackets(auth_client, 2024, FLAT_TABLES)
    await put_brackets(auth_client, 2025, FLAT_TABLES, status="married_joint")

    # The baseline is read BEFORE the upgrade, off the input rows.
    before = (await auth_client.get(SUMMARY)).json()
    # Each year priced its own status' standard deduction: 95,000 less 14,000, less 28,000.
    taxable = [year["federal"]["taxable_income"] for year in before["years"]]
    assert taxable == ["81000.00", "67000.00"]

    assert await _upgrade_data(db, migration) == 6
    figures = await _figures(db)
    assert (await auth_client.get(SUMMARY)).json() == before

    assert await _run(db, migration._move_figures_down) == (6, 0)
    await db.execute(delete(TaxStatusFigure))  # what dropping the table does to its rows
    await db.commit()
    assert (await auth_client.get(SUMMARY)).json() == before

    assert await _upgrade_data(db, migration) == 6
    assert await _figures(db) == figures
    assert (await auth_client.get(SUMMARY)).json() == before
