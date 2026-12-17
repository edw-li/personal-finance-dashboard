"""The spending tables' soft references, the restore, and the reader's mark (2026-12-17 spending
from transactions spec §4.7, §4.8, §8).

Decisions and rules point at `spending_categories.id` and `people.id`, and the category list at
`spending_categories.id`, with plain integers: prune_dangling clears what is gone, and a restore
re-checks every reference by NAME, so a placement can never land on a different category or
person after restoring another server's snapshot. The restore cases run the real apply_restore
over a real export, edited the way another server's ids would differ.

The reader's mark: month_writes.write_spending marks a month the job recorded as the reader's
on any save that is not the job's own, changed figures or not. Invented names and figures only.
"""

import io
import json
import zipfile
from collections.abc import Callable
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from app.lifecycle.restore import RESTORE_PRESERVED_SETTINGS, apply_restore, load_snapshot
from app.models import (
    AppSetting,
    BankTransaction,
    BankTransactionFeed,
    MonthlySpending,
    Person,
    SpendingCategory,
    SpendingCategoryMap,
    SpendingFeedAccount,
    SpendingRule,
    SpendingSyncMonth,
    SyncMonth,
)
from app.schemas.spending import SpendingMonthUpsert
from app.services.changelog import ChangeBatch
from app.services.connections.books import (
    SpendingNames,
    note_reader_save,
    note_reader_spending_save,
    prune_dangling,
    relink_spending_after_restore,
    spending_reference_names,
)
from app.services.connections.keys import AUTO_RECORD_SPENDING_KEY, JOB_SOURCE
from app.services.month_writes import write_spending
from app.services.snapshot import build_snapshot_zip
from tests.connections_factories import external, login
from tests.spending_feed_factories import (
    bank_txn,
    category,
    counts,
    feed,
    map_row,
    person,
    rule,
)

NOV = date(2026, 11, 1)
DEC = date(2026, 12, 1)


async def _book(db) -> dict[str, int]:
    """Three categories (ids 1-3), two people (ids 1-2), and every kind of reference to them:
    decisions, rules and category-list rows, plus a hand-added transaction and the rows that
    hold no reference at all. Returns the referring rows' keys by label."""
    groceries = await category(db, "Groceries")
    dining = await category(db, "Dining")
    bills = await category(db, "Bills")
    alex = await person(db, "Alex")
    sam = await person(db, "Sam")
    assert (groceries.id, dining.id, bills.id, alex.id, sam.id) == (1, 2, 3, 1, 2)
    bank = await login(db, "item-1")
    checking = await external(db, bank, "chk")
    await feed(db, bank)
    await counts(db, checking, True)
    day = date(2026, 11, 12)
    rows = {
        "groceries": await bank_txn(
            db, checking, spent_on=day, amount="54.10", decision="category", decision_category_id=1
        ),
        "pay": await bank_txn(
            db,
            checking,
            spent_on=day,
            amount="-2600.00",
            description="EXAMPLE CORP PAYROLL",
            merchant="Example Corp Payroll",
            pfc_primary="INCOME",
            pfc_detailed="INCOME_SALARY",
            decision="take_home",
            decision_person_id=2,
        ),
        "pay_nobody": await bank_txn(
            db,
            checking,
            spent_on=day,
            amount="-100.00",
            decision="take_home",
        ),
        "undecided": await bank_txn(db, checking, spent_on=day, amount="12.00"),
        "hand": await bank_txn(
            db,
            spent_on=day,
            amount="30.00",
            description="Farmers market cash",
            merchant=None,
            decision="category",
            decision_category_id=2,
        ),
        "moved": await bank_txn(db, checking, spent_on=day, amount="8.00", decision="not_counted"),
    }
    rules = {
        "market": await rule(
            db,
            match="merchant",
            pattern="example market",
            label="Example Market",
            target="category",
            category_id=1,
        ),
        "payroll": await rule(
            db, match="text", pattern="example corp payroll", target="take_home", person_id=1
        ),
        "diner": await rule(
            db, match="text", pattern="example diner", target="category", category_id=2
        ),
        "transfer": await rule(db, match="text", pattern="online transfer", target="not_counted"),
    }
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=1, chosen_by="you")
    await map_row(db, "RENT_AND_UTILITIES_RENT", target="category", category_id=3)
    await map_row(db, "OTHER_OTHER", target=None)
    await map_row(db, "INCOME_SALARY", target="take_home")
    db.add(SpendingSyncMonth(month=NOV, batch_id="0b9f8c1e-0000-4000-8000-000000000001"))
    await db.commit()
    out = {f"txn:{label}": row.id for label, row in rows.items()}
    out.update({f"rule:{label}": row.id for label, row in rules.items()})
    return out


async def _decision(db, txn_id: int) -> tuple:
    row = await db.get(BankTransaction, txn_id, populate_existing=True)
    return (
        row.decision,
        row.decision_category_id,
        row.decision_person_id,
        row.decided_at is not None,
    )


async def _rules(db) -> dict[str, tuple]:
    rows = (
        await db.execute(select(SpendingRule).execution_options(populate_existing=True))
    ).scalars()
    return {row.pattern: (row.target, row.category_id, row.person_id) for row in rows}


async def _map(db) -> dict[str, tuple]:
    rows = (
        await db.execute(select(SpendingCategoryMap).execution_options(populate_existing=True))
    ).scalars()
    return {row.pfc: (row.target, row.category_id, row.chosen_by) for row in rows}


HEALTHY_RULES = {
    "example market": ("category", 1, None),
    "example corp payroll": ("take_home", None, 1),
    "example diner": ("category", 2, None),
    "online transfer": ("not_counted", None, None),
}
HEALTHY_MAP = {
    "FOOD_AND_DRINK_GROCERIES": ("category", 1, "you"),
    "RENT_AND_UTILITIES_RENT": ("category", 3, "suggested"),
    "OTHER_OTHER": (None, None, "suggested"),
    "INCOME_SALARY": ("take_home", None, "suggested"),
}


async def _assert_healthy(db, ids) -> None:
    assert await _decision(db, ids["txn:groceries"]) == ("category", 1, None, True)
    assert await _decision(db, ids["txn:pay"]) == ("take_home", None, 2, True)
    assert await _decision(db, ids["txn:hand"]) == ("category", 2, None, True)
    assert await _decision(db, ids["txn:undecided"]) == (None, None, None, False)
    assert await _rules(db) == HEALTHY_RULES
    assert await _map(db) == HEALTHY_MAP


async def _drop_category(db, category_id: int) -> None:
    await db.delete(await db.get(SpendingCategory, category_id))
    await db.commit()


# ── prune_dangling ───────────────────────────────────────────────────────────────────


async def test_prune_leaves_healthy_references_alone(db):
    ids = await _book(db)
    assert await prune_dangling(db) == 0
    await _assert_healthy(db, ids)


async def test_a_decision_whose_category_is_gone_loses_the_whole_decision(db):
    ids = await _book(db)
    await _drop_category(db, 2)
    # The hand-added decision and the diner rule both named Dining.
    assert await prune_dangling(db) == 2
    assert await _decision(db, ids["txn:hand"]) == (None, None, None, False)
    assert await _decision(db, ids["txn:groceries"]) == ("category", 1, None, True)


async def test_a_rule_whose_category_is_gone_is_deleted(db):
    ids = await _book(db)
    await _drop_category(db, 2)
    await prune_dangling(db)
    expected = dict(HEALTHY_RULES)
    del expected["example diner"]
    assert await _rules(db) == expected
    assert await db.get(SpendingRule, ids["rule:diner"], populate_existing=True) is None


async def test_a_list_row_whose_category_is_gone_goes_back_to_asking(db):
    await _book(db)
    await _drop_category(db, 3)
    assert await prune_dangling(db) == 1
    assert (await _map(db))["RENT_AND_UTILITIES_RENT"] == (None, None, "suggested")


async def test_a_list_row_the_reader_chose_goes_back_to_suggested_when_its_category_goes(db):
    await _book(db)
    await _drop_category(db, 1)
    # Groceries: its decision, its rule and its list row.
    assert await prune_dangling(db) == 3
    assert (await _map(db))["FOOD_AND_DRINK_GROCERIES"] == (None, None, "suggested")


async def test_a_decision_whose_person_is_gone_keeps_its_target(db):
    ids = await _book(db)
    (await db.get(BankTransaction, ids["txn:pay"])).decision_person_id = 99  # nobody
    await db.commit()
    assert await prune_dangling(db) == 1
    assert await _decision(db, ids["txn:pay"]) == ("take_home", None, None, True)


async def test_a_rule_whose_person_is_gone_keeps_its_target(db):
    ids = await _book(db)
    (await db.get(SpendingRule, ids["rule:payroll"])).person_id = 99
    await db.commit()
    assert await prune_dangling(db) == 1
    assert (await _rules(db))["example corp payroll"] == ("take_home", None, None)


async def test_a_deleted_person_is_pruned_from_decisions_and_rules_alike(db):
    ids = await _book(db)
    await db.delete(await db.get(Person, 2))
    await db.commit()
    assert await prune_dangling(db) == 1
    assert await _decision(db, ids["txn:pay"]) == ("take_home", None, None, True)
    assert (await _rules(db))["example corp payroll"] == ("take_home", None, 1)


async def test_every_kind_pruned_together(db):
    ids = await _book(db)
    (await db.get(BankTransaction, ids["txn:pay"])).decision_person_id = 98
    (await db.get(SpendingRule, ids["rule:payroll"])).person_id = 99
    await db.commit()
    for category_id in (1, 2, 3):
        await _drop_category(db, category_id)

    # Decisions: groceries, hand (2); rules: market, diner (2); list rows: groceries, rent (2);
    # people: the pay decision and the payroll rule (2).
    assert await prune_dangling(db) == 8
    assert await _decision(db, ids["txn:groceries"]) == (None, None, None, False)
    assert await _decision(db, ids["txn:hand"]) == (None, None, None, False)
    assert await _decision(db, ids["txn:pay"]) == ("take_home", None, None, True)
    assert await _decision(db, ids["txn:moved"]) == ("not_counted", None, None, True)
    assert await _rules(db) == {
        "example corp payroll": ("take_home", None, None),
        "online transfer": ("not_counted", None, None),
    }
    assert await _map(db) == {
        "FOOD_AND_DRINK_GROCERIES": (None, None, "suggested"),
        "RENT_AND_UTILITIES_RENT": (None, None, "suggested"),
        "OTHER_OTHER": (None, None, "suggested"),
        "INCOME_SALARY": ("take_home", None, "suggested"),
    }
    assert await prune_dangling(db) == 0  # nothing left to prune


async def test_prune_with_nothing_stored_is_harmless(db):
    assert await prune_dangling(db) == 0


async def test_prune_does_not_commit(db):
    ids = await _book(db)
    await _drop_category(db, 1)
    assert await prune_dangling(db) == 3
    await db.rollback()
    assert await _decision(db, ids["txn:groceries"]) == ("category", 1, None, True)


# ── spending_reference_names / relink_spending_after_restore ────────────────────────


async def test_reference_names_name_every_referenced_category_and_person_that_exists(db):
    ids = await _book(db)
    (await db.get(SpendingRule, ids["rule:transfer"])).category_id = 77  # dangling
    await db.commit()
    names = await spending_reference_names(db)
    assert names == SpendingNames(
        categories={1: "Groceries", 2: "Dining", 3: "Bills"},
        people={1: "Alex", 2: "Sam"},
    )


async def test_reference_names_leave_out_what_nothing_references(db):
    await category(db, "Groceries")
    await person(db, "Alex")
    await db.commit()
    assert await spending_reference_names(db) == SpendingNames(categories={}, people={})


async def test_relink_prunes_a_reference_it_has_no_name_for(db):
    """An id that named nothing before the restore must not land on whatever the restore puts
    at that id."""
    ids = await _book(db)
    await relink_spending_after_restore(
        db, SpendingNames(categories={1: "Groceries", 3: "Bills"}, people={1: "Alex"})
    )
    assert await _decision(db, ids["txn:groceries"]) == ("category", 1, None, True)
    assert await _decision(db, ids["txn:hand"]) == (None, None, None, False)  # Dining: no name
    assert await _decision(db, ids["txn:pay"]) == ("take_home", None, None, True)  # Sam: none
    assert "example diner" not in await _rules(db)
    assert (await _rules(db))["example corp payroll"] == ("take_home", None, 1)


async def test_relink_with_every_name_in_place_changes_nothing(db):
    ids = await _book(db)
    await relink_spending_after_restore(db, await spending_reference_names(db))
    await _assert_healthy(db, ids)


# ── apply_restore ────────────────────────────────────────────────────────────────────


def _edited(payload: bytes, edit: Callable[[dict], None]) -> bytes:
    """A copy of an export ZIP with its JSON tables edited: how another server's book,
    holding the same categories and people under other ids, would arrive."""
    src = zipfile.ZipFile(io.BytesIO(payload))
    export = json.loads(src.read("finance-export.json"))
    edit(export["tables"])
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as dst:
        for name in src.namelist():
            if name == "finance-export.json":
                dst.writestr(name, json.dumps(export))
            else:
                dst.writestr(name, src.read(name))
    return out.getvalue()


def _renumber(tables: dict, table: str, ids: dict[int, int]) -> None:
    for row in tables[table]:
        row["id"] = ids.get(row["id"], row["id"])


async def _restore(db, payload: bytes, user_id: int) -> None:
    await apply_restore(
        db,
        load_snapshot(payload),
        user_id=user_id,
        actor="me@example.com",
        server_head=None,
        source_name="finance-export.zip",
        size_bytes=len(payload),
    )


async def _counts(db) -> dict[str, int]:
    out = {}
    for model in (
        BankTransaction,
        BankTransactionFeed,
        SpendingFeedAccount,
        SpendingRule,
        SpendingCategoryMap,
        SpendingSyncMonth,
    ):
        out[model.__tablename__] = (
            await db.execute(select(func.count()).select_from(model))
        ).scalar_one()
    return out


async def _exported(db, seeded_user) -> tuple[dict[str, int], bytes, int]:
    user_id = seeded_user.id  # read before the export expires the instance
    ids = await _book(db)
    snap = await build_snapshot_zip(db)
    return ids, snap.payload, user_id


async def test_a_restore_keeps_the_six_tables_and_every_reference_whose_name_stayed(
    db, seeded_user
):
    ids, payload, user_id = await _exported(db, seeded_user)
    before = await _counts(db)
    assert all(before.values())

    await _restore(db, payload, user_id)
    assert await _counts(db) == before  # TRUNCATE … CASCADE never reached them
    await _assert_healthy(db, ids)


async def test_a_restore_follows_each_category_and_person_to_their_new_ids(db, seeded_user):
    ids, payload, user_id = await _exported(db, seeded_user)

    def edit(tables: dict) -> None:
        # Another server's book: the same names, Groceries and Dining swapped, Bills at a
        # fresh id, and the two people swapped. A swap re-points references onto ids other
        # references held, so nothing may be moved one value at a time.
        _renumber(tables, "spending_categories", {1: 2, 2: 1, 3: 9})
        _renumber(tables, "people", {1: 2, 2: 1})

    await _restore(db, _edited(payload, edit), user_id)
    assert await _decision(db, ids["txn:groceries"]) == ("category", 2, None, True)
    assert await _decision(db, ids["txn:hand"]) == ("category", 1, None, True)
    assert await _decision(db, ids["txn:pay"]) == ("take_home", None, 1, True)
    assert await _decision(db, ids["txn:pay_nobody"]) == ("take_home", None, None, True)
    assert await _rules(db) == {
        "example market": ("category", 2, None),
        "example corp payroll": ("take_home", None, 2),
        "example diner": ("category", 1, None),
        "online transfer": ("not_counted", None, None),
    }
    assert await _map(db) == {
        **HEALTHY_MAP,
        "FOOD_AND_DRINK_GROCERIES": ("category", 2, "you"),
        "RENT_AND_UTILITIES_RENT": ("category", 9, "suggested"),
    }


async def test_a_restore_prunes_a_reference_whose_name_is_gone(db, seeded_user):
    ids, payload, user_id = await _exported(db, seeded_user)

    def edit(tables: dict) -> None:
        # Ids 1 and 2 still exist in the restored book, under other names: nothing may stay
        # on them.
        for row in tables["spending_categories"]:
            if row["id"] == 1:
                row["name"], row["slug"] = "Household", "household"
        for row in tables["people"]:
            if row["id"] == 2:
                row["name"] = "Someone Else"

    await _restore(db, _edited(payload, edit), user_id)
    assert await _decision(db, ids["txn:groceries"]) == (None, None, None, False)
    assert await _decision(db, ids["txn:pay"]) == ("take_home", None, None, True)
    assert await _decision(db, ids["txn:hand"]) == ("category", 2, None, True)
    rules = await _rules(db)
    assert "example market" not in rules
    assert rules["example corp payroll"] == ("take_home", None, 1)
    assert (await _map(db))["FOOD_AND_DRINK_GROCERIES"] == (None, None, "suggested")


async def test_a_failed_restore_relinks_nothing(db, seeded_user, monkeypatch):
    ids, payload, user_id = await _exported(db, seeded_user)
    payload = _edited(payload, lambda t: _renumber(t, "spending_categories", {1: 2, 2: 1}))

    def explode(*args, **kwargs):
        raise RuntimeError("disk on fire")

    monkeypatch.setattr("app.lifecycle.restore.LifecycleRun", explode)
    with pytest.raises(RuntimeError, match="disk on fire"):
        await _restore(db, payload, user_id)
    await db.rollback()  # what the router does
    await _assert_healthy(db, ids)


async def test_a_restore_brings_back_the_spending_preference_from_the_snapshot(db, seeded_user):
    assert AUTO_RECORD_SPENDING_KEY not in RESTORE_PRESERVED_SETTINGS
    user_id = seeded_user.id
    db.add(AppSetting(key=AUTO_RECORD_SPENDING_KEY, value={"value": False}))
    await db.commit()
    snap = await build_snapshot_zip(db)
    (await db.get(AppSetting, AUTO_RECORD_SPENDING_KEY)).value = {"value": True}
    await db.commit()

    await _restore(db, snap.payload, user_id)
    stored = await db.get(AppSetting, AUTO_RECORD_SPENDING_KEY, populate_existing=True)
    assert stored.value == {"value": False}  # a preference: the snapshot's


# ── note_reader_spending_save ────────────────────────────────────────────────────────


async def _marker(db, month: date) -> SpendingSyncMonth | None:
    return await db.get(SpendingSyncMonth, month, populate_existing=True)


async def test_the_mark_is_set_once_and_only_on_an_unmarked_row(db):
    earlier = datetime(2026, 12, 6, 9, 0, tzinfo=UTC)
    db.add_all(
        [
            SpendingSyncMonth(month=NOV, batch_id="b-nov"),
            SpendingSyncMonth(month=DEC, batch_id="b-dec", reader_saved_at=earlier),
        ]
    )
    await db.commit()

    await note_reader_spending_save(db, NOV)
    await db.commit()
    first = (await _marker(db, NOV)).reader_saved_at
    assert first is not None

    await note_reader_spending_save(db, NOV)  # a second save keeps the first mark
    await note_reader_spending_save(db, DEC)  # an already-marked month keeps its mark
    await db.commit()
    assert (await _marker(db, NOV)).reader_saved_at == first
    assert (await _marker(db, DEC)).reader_saved_at == earlier


async def test_the_mark_touches_only_its_own_month_and_needs_no_row(db):
    db.add(SpendingSyncMonth(month=NOV, batch_id="b-nov"))
    await db.commit()
    await note_reader_spending_save(db, DEC)  # the job never recorded December
    await db.commit()
    assert await _marker(db, DEC) is None
    assert (await _marker(db, NOV)).reader_saved_at is None


async def test_the_mark_does_not_commit(db):
    db.add(SpendingSyncMonth(month=NOV, batch_id="b-nov"))
    await db.commit()
    await note_reader_spending_save(db, NOV)
    await db.rollback()
    assert (await _marker(db, NOV)).reader_saved_at is None


async def test_the_balances_mark_and_the_spending_mark_are_separate(db):
    db.add_all([SyncMonth(month=NOV), SpendingSyncMonth(month=NOV, batch_id="b-nov")])
    await db.commit()
    await note_reader_save(db, NOV)
    await db.commit()
    assert (await _marker(db, NOV)).reader_saved_at is None
    await note_reader_spending_save(db, NOV)
    await db.commit()
    assert (await db.get(SyncMonth, NOV, populate_existing=True)).reader_saved_at is not None


# ── write_spending marks the month ───────────────────────────────────────────────────


async def _recorded_month(db) -> int:
    """November as the job left it: one category's amount and the marker."""
    groceries = await category(db, "Groceries")
    db.add(MonthlySpending(month=NOV, category_id=groceries.id, amount=Decimal("612.40")))
    db.add(SpendingSyncMonth(month=NOV, batch_id="0b9f8c1e-0000-4000-8000-000000000001"))
    await db.commit()
    return groceries.id


def _body(category_id: int, amount: str) -> SpendingMonthUpsert:
    return SpendingMonthUpsert(amounts=[{"category_id": category_id, "amount": amount}])


async def test_a_readers_save_that_changes_nothing_marks_the_month(db):
    groceries = await _recorded_month(db)
    batch = ChangeBatch(db, source="ui", actor="me@example.com")
    result = await write_spending(NOV, _body(groceries, "612.40"), db, batch)
    assert (result.created, result.updated, result.unchanged) == (0, 0, 1)
    assert batch.rows == 0  # nothing to tell the save by in the log...
    await db.commit()
    assert (await _marker(db, NOV)).reader_saved_at is not None  # ...so the marker carries it


async def test_a_readers_save_that_changes_a_figure_marks_the_month(db):
    groceries = await _recorded_month(db)
    await write_spending(NOV, _body(groceries, "640.00"), db, ChangeBatch(db, source="repair"))
    await db.commit()
    assert (await _marker(db, NOV)).reader_saved_at is not None


async def test_the_jobs_own_save_never_marks_the_month(db):
    groceries = await _recorded_month(db)
    batch = ChangeBatch(db, source=JOB_SOURCE)
    await write_spending(NOV, _body(groceries, "650.00"), db, batch)
    await db.commit()
    assert (await _marker(db, NOV)).reader_saved_at is None


async def test_a_refused_save_does_not_mark_the_month(db):
    groceries = await _recorded_month(db)
    with pytest.raises(HTTPException):
        await write_spending(NOV, _body(groceries, "0.00"), db, ChangeBatch(db, source="ui"))
    await db.rollback()
    assert (await _marker(db, NOV)).reader_saved_at is None


async def test_a_save_of_another_month_leaves_the_marker_alone(db):
    groceries = await _recorded_month(db)
    await write_spending(DEC, _body(groceries, "10.00"), db, ChangeBatch(db, source="ui"))
    await db.commit()
    assert (await _marker(db, NOV)).reader_saved_at is None


async def test_the_spending_route_marks_the_month(db, auth_client):
    groceries = await _recorded_month(db)
    response = await auth_client.put(
        f"/api/v1/spending/months/{NOV}",
        json={"amounts": [{"category_id": groceries, "amount": "612.40"}]},
    )
    assert response.status_code == 200, response.text
    assert response.json()["unchanged"] == 1
    assert (await _marker(db, NOV)).reader_saved_at is not None


async def test_prune_reads_each_referenced_id_once(db):
    """Many decisions name the same few categories: the read that checks them asks for each id
    once, not one row per decided transaction."""
    from sqlalchemy import event

    ids = await _book(db)
    statements: list[str] = []

    def seen(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    bind = db.sync_session.get_bind()
    event.listen(bind, "before_cursor_execute", seen)
    try:
        assert await prune_dangling(db) == 0
    finally:
        event.remove(bind, "before_cursor_execute", seen)
    await _assert_healthy(db, ids)
    reads = [s for s in statements if "bank_transactions.decision_category_id" in s]
    assert reads and all("SELECT DISTINCT" in s for s in reads)
