"""The database side of the month's spending proposal (2026-12-17 spending from transactions
spec §7, §7.1, §7.2): what spending_store.py loads for placing, which logins it hands the
proposal as feeds, what the month's books hold, and the flags it derives (recorded
automatically, recorded on, differs). The engine's own sums and sentences are pinned in
test_spending_proposal.py and test_spending_placing.py; these pin what the store hands them.
Invented names and figures only."""

import uuid
from datetime import UTC, date, datetime

import pytest
from fastapi import HTTPException
from sqlalchemy import delete

from app.models import (
    ChangeLog,
    MonthlyCashflow,
    MonthlySpending,
    MonthReview,
    Person,
    SpendingCategory,
    SpendingSyncMonth,
)
from app.services.connections.feed_accounts import set_counts
from app.services.connections.placing import Placement
from app.services.connections.spending_store import (
    as_txn,
    feed_facts,
    load_context,
    load_spending_proposal,
    place_row,
    placed_all,
    placed_month,
)
from tests.connections_factories import D, configure_plaid, external, login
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
DEC_6 = date(2026, 12, 6)
# The morning of Dec 6, product time (14:00 UTC is 06:00 in Los Angeles).
READ = datetime(2026, 12, 6, 14, 0, tzinfo=UTC)
NOW = datetime(2026, 12, 6, 15, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def _production(monkeypatch):
    # The seeded logins are Plaid production ones; on the dev default (sandbox) none is read.
    configure_plaid(monkeypatch)


async def checking_of(db, bank, external_id: str = "a-1", **kwargs):
    row = await external(db, bank, external_id, **kwargs)
    row.subtype = "checking"
    await db.flush()
    return row


async def household(db):
    """Groceries and Dining, Alex's Example Bank login with a checking account and a card,
    its feed read on the morning of Dec 6."""
    groceries = await category(db, "Groceries")
    dining = await category(db, "Dining")
    alex = await person(db, "Alex")
    bank = await login(db, "item-1", person_id=alex.id)
    checking = await checking_of(db, bank)
    card = await external(db, bank, "c-1", kind="credit", name="Example Card")
    await feed(db, bank, read_at=READ)
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=groceries.id)
    return groceries, dining, alex, bank, checking, card


async def month_of(db, month=NOV, *, today=DEC_6, now=NOW):
    return await load_spending_proposal(db, month, today=today, now=now)


# --- the placing context -------------------------------------------------------------------


async def test_load_context_reads_rules_list_categories_people_counts_and_owners(db):
    groceries, dining, alex, bank, checking, card = await household(db)
    retired = await category(db, "Old Hobby", active=False)
    sam = await person(db, "Sam")
    savings = await external(db, bank, "s-1", name="Rainy Day Savings")
    savings.subtype = "savings"
    unowned = await login(db, "item-2", institution="Example Credit Union")
    other_card = await external(db, unowned, "c-2", kind="credit")
    made = await rule(
        db, match="merchant", pattern="example cafe", target="category", category_id=dining.id
    )
    await counts(db, card, False)
    await db.commit()

    ctx = await load_context(db)

    assert [r.id for r in ctx.rules] == [made.id]
    assert ctx.rules[0].pattern == "example cafe"
    assert ctx.category_map["FOOD_AND_DRINK_GROCERIES"].category_id == groceries.id
    assert ctx.category_map["FOOD_AND_DRINK_GROCERIES"].chosen_by == "suggested"
    # Every category, retired ones too, in the reader's order.
    assert ctx.categories == frozenset({groceries.id, dining.id, retired.id})
    assert ctx.category_order == (groceries.id, dining.id, retired.id)
    assert ctx.people == frozenset({alex.id, sam.id})
    assert ctx.counts == {checking.id: True, card.id: False, savings.id: False, other_card.id: True}
    assert ctx.owners == {
        checking.id: alex.id,
        card.id: alex.id,
        savings.id: alex.id,
        other_card.id: None,
    }


async def test_load_context_after_a_category_and_a_person_were_deleted(db):
    groceries, dining, alex, bank, checking, _ = await household(db)
    await rule(
        db, match="merchant", pattern="example cafe", target="category", category_id=dining.id
    )
    await rule(
        db, match="text", pattern="example corp payroll", target="take_home", person_id=alex.id
    )
    row = await bank_txn(
        db, checking, spent_on=date(2026, 11, 3), amount="20.00", merchant="Example Cafe"
    )
    await db.commit()
    await db.execute(delete(SpendingCategory).where(SpendingCategory.id == dining.id))
    await db.execute(delete(Person).where(Person.id == alex.id))
    await db.commit()

    ctx = await load_context(db)

    assert dining.id not in ctx.categories and ctx.people == frozenset()
    # The rule for a category that is gone does not apply; the list places it instead.
    assert place_row(ctx, row) == Placement("category", groceries.id, None, "suggested")


async def test_as_txn_carries_every_field_placing_reads(db):
    groceries, _, alex, _, checking, _ = await household(db)
    row = await bank_txn(
        db,
        checking,
        spent_on=date(2026, 11, 3),
        amount="12.34",
        currency="CAD",
        description="EXAMPLE MARKET 0042",
        merchant="Example Market",
        decision="category",
        decision_category_id=groceries.id,
    )
    txn = as_txn(row)
    assert txn.id == row.id
    assert txn.connection_account_id == checking.id
    assert txn.spent_on == date(2026, 11, 3)
    assert txn.amount == D("12.34")
    assert txn.currency == "CAD"
    assert (txn.description, txn.merchant) == ("EXAMPLE MARKET 0042", "Example Market")
    assert (txn.pfc_primary, txn.pfc_detailed) == ("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES")
    assert (txn.decision, txn.decision_category_id, txn.decision_person_id) == (
        "category",
        groceries.id,
        None,
    )


async def test_place_row_by_hand_on_a_non_counting_account_on_a_removed_login(db):
    groceries, dining, alex, bank, checking, card = await household(db)
    await counts(db, card, False)
    gone = await login(db, "item-2", institution="Example Credit Union", status="removed")
    gone_card = await external(db, gone, "c-9", kind="credit")
    by_hand = await bank_txn(
        db,
        spent_on=date(2026, 11, 3),
        amount="8.00",
        merchant=None,
        pfc_primary=None,
        pfc_detailed=None,
        decision="category",
        decision_category_id=dining.id,
    )
    on_card = await bank_txn(db, card, spent_on=date(2026, 11, 3), amount="30.00")
    on_gone = await bank_txn(db, gone_card, spent_on=date(2026, 11, 3), amount="40.00")
    pay = await bank_txn(
        db,
        checking,
        spent_on=date(2026, 11, 14),
        amount="-2500.00",
        merchant="Example Corp Payroll",
        pfc_primary="INCOME",
        pfc_detailed="INCOME_SALARY",
    )
    await map_row(db, "INCOME_SALARY", target="take_home")
    await db.commit()
    ctx = await load_context(db)

    # A hand-added transaction always counts and has no owner.
    assert place_row(ctx, by_hand) == Placement("category", dining.id, None, "you")
    assert place_row(ctx, on_card) == Placement("not_counted", None, None, "account")
    # A removed login's account keeps counting for what it already holds.
    assert place_row(ctx, on_gone) == Placement("category", groceries.id, None, "suggested")
    # Take-home's person is the login's.
    assert place_row(ctx, pay) == Placement("take_home", None, alex.id, "suggested")


async def test_a_hand_added_take_home_has_no_owner(db):
    *_, checking, _ = await household(db)
    await person(db, "Sam")
    row = await bank_txn(
        db,
        spent_on=date(2026, 11, 3),
        amount="-100.00",
        merchant=None,
        decision="take_home",
    )
    await db.commit()
    ctx = await load_context(db)
    assert place_row(ctx, row) == Placement("take_home", None, None, "you")


async def test_placed_month_holds_the_month_and_nothing_either_side(db):
    *_, checking, _ = await household(db)
    first = await bank_txn(db, checking, spent_on=date(2026, 11, 1), amount="1.00")
    last = await bank_txn(db, checking, spent_on=date(2026, 11, 30), amount="2.00")
    await bank_txn(db, checking, spent_on=date(2026, 10, 31), amount="3.00")
    await bank_txn(db, checking, spent_on=date(2026, 12, 1), amount="4.00")
    by_hand = await bank_txn(db, spent_on=date(2026, 11, 15), amount="5.00", merchant=None)
    await db.commit()
    ctx = await load_context(db)

    placed = await placed_month(db, ctx, NOV)
    assert {row.id for row, _ in placed} == {first.id, last.id, by_hand.id}
    assert all(isinstance(p, Placement) for _, p in placed)
    assert len(await placed_all(db, ctx)) == 5


async def _other_environment_rows(db):
    """A sandbox login's row (on production settings), a hand-added row and a removed
    production login's row, all in November."""
    groceries, *_ = await household(db)
    sandbox = await login(db, "item-s", environment="sandbox", institution="Example Sandbox")
    sandbox_checking = await checking_of(db, sandbox, "s-1")
    elsewhere = await bank_txn(db, sandbox_checking, spent_on=date(2026, 11, 3), amount="9.00")
    by_hand = await bank_txn(db, spent_on=date(2026, 11, 4), amount="5.00", merchant=None)
    gone = await login(db, "item-g", institution="Example Credit Union", status="removed")
    gone_card = await external(db, gone, "c-9", kind="credit")
    on_gone = await bank_txn(db, gone_card, spent_on=date(2026, 11, 5), amount="7.00")
    await db.commit()
    return groceries, elsewhere, by_hand, on_gone


async def test_placed_month_leaves_out_the_other_plaid_environments_rows(db):
    groceries, elsewhere, by_hand, on_gone = await _other_environment_rows(db)
    ctx = await load_context(db)
    ids = {row.id for row, _ in await placed_month(db, ctx, NOV)}
    assert ids == {by_hand.id, on_gone.id}
    # place_row alone still places any row it is handed; the store never hands it this one.
    assert place_row(ctx, elsewhere) == Placement("category", groceries.id, None, "suggested")
    assert [fact.institution_name for fact in await feed_facts(db)] == ["Example Bank"]


async def test_placed_all_leaves_out_the_other_plaid_environments_rows(db):
    _, elsewhere, by_hand, on_gone = await _other_environment_rows(db)
    ids = {row.id for row, _ in await placed_all(db, await load_context(db))}
    assert ids == {by_hand.id, on_gone.id}
    assert elsewhere.id not in ids


async def test_rows_on_an_account_that_does_not_count_are_left_out_until_it_does(db):
    """A savings account's sweeps and a switched-off card's purchases are stored but neither
    listed nor counted; turning a switch on brings its rows back, and off takes them away."""
    groceries, _, _, bank, checking, card = await household(db)
    savings = await external(db, bank, "s-1", name="Rainy Day Savings")
    savings.subtype = "savings"
    await counts(db, card, False)
    kept = await bank_txn(db, checking, spent_on=date(2026, 11, 2), amount="1.00")
    swept = await bank_txn(db, savings, spent_on=date(2026, 11, 3), amount="500.00")
    on_card = await bank_txn(db, card, spent_on=date(2026, 11, 4), amount="30.00")
    # The reader's own decision on a row does not make its account count.
    decided = await bank_txn(
        db,
        card,
        spent_on=date(2026, 11, 5),
        amount="40.00",
        decision="category",
        decision_category_id=groceries.id,
    )
    by_hand = await bank_txn(db, spent_on=date(2026, 11, 6), amount="5.00", merchant=None)
    await db.commit()

    ctx = await load_context(db)
    assert {row.id for row, _ in await placed_month(db, ctx, NOV)} == {kept.id, by_hand.id}
    assert {row.id for row, _ in await placed_all(db, ctx)} == {kept.id, by_hand.id}
    assert all(p.how != "account" for _, p in await placed_all(db, ctx))
    # Stored all the same: place_row still says why each is out.
    assert place_row(ctx, swept) == Placement("not_counted", None, None, "account")
    assert place_row(ctx, decided) == Placement("not_counted", None, None, "account")

    await set_counts(db, savings.id, True)
    await set_counts(db, card.id, None)
    await db.commit()
    ctx = await load_context(db)
    everything = {kept.id, swept.id, on_card.id, decided.id, by_hand.id}
    assert {row.id for row, _ in await placed_month(db, ctx, NOV)} == everything
    by_id = {row.id: p for row, p in await placed_all(db, ctx)}
    assert set(by_id) == everything
    assert by_id[decided.id] == Placement("category", groceries.id, None, "you")

    await set_counts(db, checking.id, False)
    await db.commit()
    ctx = await load_context(db)
    assert kept.id not in {row.id for row, _ in await placed_month(db, ctx, NOV)}


async def test_the_proposal_never_counts_a_row_on_an_account_that_does_not_count(db):
    groceries, _, _, bank, checking, card = await household(db)
    await counts(db, card, False)
    await bank_txn(db, checking, spent_on=date(2026, 11, 2), amount="12.00")
    await bank_txn(db, card, spent_on=date(2026, 11, 4), amount="300.00")
    await db.commit()

    month = await month_of(db)

    assert month.proposal.active is True
    assert [(line.category_id, line.value, line.count) for line in month.proposal.lines] == [
        (groceries.id, D("12.00"), 1)
    ]
    # Neither a transaction of the month nor one "not counted": it is not the month's at all.
    assert (month.proposal.transactions, month.proposal.not_counted) == (1, 0)
    assert month.proposal.accounts == 1


# --- one real account under two logins is counted once (§6.1) ------------------------------


async def joint_books(db, *, first_status: str = "active"):
    """Groceries, and one joint checking account (same bank, same last digits) under Alex's
    login and under Sam's, both feeds read on the morning of Dec 6."""
    groceries = await category(db, "Groceries")
    await map_row(db, "FOOD_AND_DRINK_GROCERIES", target="category", category_id=groceries.id)
    alex = await person(db, "Alex")
    sam = await person(db, "Sam")
    one = await login(db, "item-1", person_id=alex.id, status=first_status)
    two = await login(db, "item-2", person_id=sam.id)
    one.institution_id = two.institution_id = "ins_example"
    first = await checking_of(db, one, "a-1", name="Joint Checking")
    second = await checking_of(db, two, "b-1", name="Joint Checking")
    first.mask = second.mask = "1234"
    await feed(db, one, read_at=READ)
    await feed(db, two, read_at=READ)
    await db.flush()
    return groceries, first, second


async def test_a_joint_account_under_two_logins_is_summed_once(db):
    groceries, first, second = await joint_books(db)
    mine = [
        await bank_txn(db, first, spent_on=date(2026, 11, day), amount=amount)
        for day, amount in ((3, "20.00"), (14, "35.50"), (28, "9.25"))
    ]
    for day, amount in ((3, "20.00"), (14, "35.50"), (28, "9.25")):
        await bank_txn(db, second, spent_on=date(2026, 11, day), amount=amount)
    await db.commit()

    ctx = await load_context(db)
    assert {row.id for row, _ in await placed_month(db, ctx, NOV)} == {row.id for row in mine}
    assert {row.id for row, _ in await placed_all(db, ctx)} == {row.id for row in mine}
    month = await month_of(db)
    assert [(line.category_id, line.value, line.count) for line in month.proposal.lines] == [
        (groceries.id, D("64.75"), 3)
    ]
    assert (month.proposal.transactions, month.proposal.accounts) == (3, 1)
    assert month.proposal.active is True and month.proposal.waiting == []


async def test_the_one_behind_fills_only_the_days_before_the_firsts_record_begins(db):
    groceries, first, second = await joint_books(db)
    # The first login's history begins on Nov 10; the second's reaches back further.
    on_first = [
        await bank_txn(db, first, spent_on=date(2026, 11, 10), amount="10.00"),
        await bank_txn(db, first, spent_on=date(2026, 11, 20), amount="20.00"),
    ]
    early = await bank_txn(db, second, spent_on=date(2026, 11, 3), amount="3.00")
    october = await bank_txn(db, second, spent_on=date(2026, 10, 12), amount="12.00")
    await bank_txn(db, second, spent_on=date(2026, 11, 10), amount="10.00")
    await bank_txn(db, second, spent_on=date(2026, 11, 20), amount="20.00")
    await db.commit()

    ctx = await load_context(db)
    assert ctx.fills == {second.id: date(2026, 11, 10)}
    ids = {row.id for row, _ in await placed_month(db, ctx, NOV)}
    assert ids == {early.id, *(row.id for row in on_first)}
    assert {row.id for row, _ in await placed_month(db, ctx, date(2026, 10, 1))} == {october.id}
    month = await month_of(db)
    assert [(line.value, line.count) for line in month.proposal.lines] == [(D("33.00"), 3)]
    # Take-home of the one behind keeps its own login's person.
    assert place_row(ctx, early) == Placement("category", groceries.id, None, "suggested")


async def test_a_bank_linked_again_after_its_login_was_removed_counts_each_month_once(db):
    """The removed login's rows keep explaining the months before the new login's history;
    where both hold a month, only the new login's rows count."""
    groceries, old, new = await joint_books(db, first_status="removed")
    before = await bank_txn(db, old, spent_on=date(2026, 9, 9), amount="90.00")
    await bank_txn(db, old, spent_on=date(2026, 11, 3), amount="20.00")
    await bank_txn(db, old, spent_on=date(2026, 11, 14), amount="35.50")
    again = [
        await bank_txn(db, new, spent_on=date(2026, 10, 2), amount="15.00"),
        await bank_txn(db, new, spent_on=date(2026, 11, 3), amount="20.00"),
        await bank_txn(db, new, spent_on=date(2026, 11, 14), amount="35.50"),
        await bank_txn(db, new, spent_on=date(2026, 11, 29), amount="4.00"),
    ]
    await db.commit()

    ctx = await load_context(db)
    assert (ctx.counts[new.id], ctx.counts[old.id]) == (True, False)
    assert ctx.fills == {old.id: date(2026, 10, 2)}
    assert {row.id for row, _ in await placed_all(db, ctx)} == {
        before.id,
        *(row.id for row in again),
    }
    month = await month_of(db)
    assert [(line.value, line.count) for line in month.proposal.lines] == [(D("59.50"), 3)]


async def test_before_the_first_login_has_stored_anything_the_one_behind_is_the_record(db):
    _, first, second = await joint_books(db)
    only = await bank_txn(db, second, spent_on=date(2026, 11, 3), amount="20.00")
    await db.commit()
    ctx = await load_context(db)
    assert ctx.fills == {second.id: None}
    assert {row.id for row, _ in await placed_month(db, ctx, NOV)} == {only.id}


async def test_the_readers_switch_on_the_one_behind_counts_it_in_full(db):
    """Two accounts that only look alike: the reader says so and both count."""
    _, first, second = await joint_books(db)
    rows = [
        await bank_txn(db, first, spent_on=date(2026, 11, 3), amount="20.00"),
        await bank_txn(db, second, spent_on=date(2026, 11, 3), amount="20.00"),
    ]
    await set_counts(db, second.id, True)
    await db.commit()
    ctx = await load_context(db)
    assert ctx.fills == {}
    assert {row.id for row, _ in await placed_month(db, ctx, NOV)} == {row.id for row in rows}

    # And switched off, neither its early days nor anything else of it counts.
    await set_counts(db, second.id, False)
    await db.commit()
    ctx = await load_context(db)
    assert {row.id for row, _ in await placed_month(db, ctx, NOV)} == {rows[0].id}


# --- feeds ---------------------------------------------------------------------------------


async def test_feed_facts_name_live_plaid_logins_of_this_environment_in_order(db):
    *_, bank, checking, card = await household(db)
    await counts(db, card, False)
    second = await login(db, "item-2", institution="Example Credit Union", status="needs_reconnect")
    await checking_of(db, second, "a-2")
    third = await login(db, "item-3", institution="Example Savings Bank")
    savings = await external(db, third, "s-3", name="Rainy Day Savings")
    savings.subtype = "savings"
    await feed(db, third, status="none", read_at=None)
    gone = await login(db, "item-4", institution="Example Gone Bank", status="removed")
    await checking_of(db, gone, "a-4")
    await feed(db, gone)
    await login(db, "item-5", environment="sandbox", institution="Example Sandbox")
    await login(db, "snap-1", provider="snaptrade", institution="Example Brokerage")
    await db.commit()

    facts = await feed_facts(db)

    assert [(f.connection_id, f.institution_name) for f in facts] == [
        (bank.id, "Example Bank"),
        (second.id, "Example Credit Union"),
        (third.id, "Example Savings Bank"),
    ]
    first, credit_union, savings_bank = facts
    assert (first.login_status, first.feed_status, first.read_at) == ("active", "complete", READ)
    assert first.counting_accounts == 1  # the card was switched off
    assert (credit_union.login_status, credit_union.feed_status) == ("needs_reconnect", None)
    assert credit_union.counting_accounts == 1
    assert (savings_bank.feed_status, savings_bank.counting_accounts) == ("none", 0)


# --- the proposal --------------------------------------------------------------------------


async def test_inactive_with_nothing_linked_ignores_hand_added_transactions(db):
    groceries = await category(db, "Groceries")
    await bank_txn(
        db,
        spent_on=date(2026, 11, 3),
        amount="8.00",
        decision="category",
        decision_category_id=groceries.id,
    )
    await db.commit()
    found = await month_of(db)
    assert found.proposal.active is False
    assert found.proposal.lines == [] and found.proposal.waiting == []
    assert found.differs == 0 and found.recorded_automatically is False


async def test_inactive_with_only_a_waiting_feed_or_no_counting_account(db):
    await category(db, "Groceries")
    bank = await login(db, "item-1")
    await checking_of(db, bank)
    await feed(db, bank, status="waiting")
    other = await login(db, "item-2", institution="Example Credit Union")
    savings = await external(db, other, "s-1", name="Rainy Day Savings")
    savings.subtype = "savings"
    await feed(db, other, read_at=READ)
    await db.commit()
    assert (await month_of(db)).proposal.active is False


async def test_the_proposal_sums_the_months_placed_transactions(db):
    groceries, dining, alex, bank, checking, card = await household(db)
    await bank_txn(db, card, spent_on=date(2026, 11, 2), amount="60.00")
    await bank_txn(db, card, spent_on=date(2026, 11, 20), amount="-10.00")  # a refund
    await bank_txn(
        db,
        card,
        spent_on=date(2026, 11, 21),
        amount="25.50",
        merchant="Example Cafe",
        pfc_detailed="FOOD_AND_DRINK_RESTAURANT",
        decision="category",
        decision_category_id=dining.id,
    )
    await bank_txn(
        db,
        checking,
        spent_on=date(2026, 11, 14),
        amount="-2500.00",
        merchant="Example Corp Payroll",
        pfc_primary="INCOME",
        pfc_detailed="INCOME_SALARY",
    )
    await map_row(db, "INCOME_SALARY", target="take_home")
    await bank_txn(
        db, card, spent_on=date(2026, 11, 22), amount="99.00", pfc_detailed="OTHER_OTHER"
    )
    await bank_txn(
        db, spent_on=date(2026, 11, 23), amount="7.00", merchant=None, decision="not_counted"
    )
    # Authorised in November, posted in December: November's.
    await bank_txn(
        db,
        card,
        spent_on=date(2026, 11, 30),
        posted_on=date(2026, 12, 2),
        authorized_on=date(2026, 11, 30),
        amount="5.00",
    )
    await db.commit()

    found = await month_of(db)
    proposal = found.proposal

    assert proposal.active is True
    assert [(line.category_id, line.value, line.count) for line in proposal.lines] == [
        (groceries.id, D("55.00"), 3),
        (dining.id, D("25.50"), 1),
    ]
    assert proposal.take_home.value == D("2500.00")
    assert proposal.take_home.by_person == {alex.id: D("2500.00")}
    assert (proposal.unplaced_count, proposal.unplaced_value) == (1, D("99.00"))
    assert proposal.not_counted == 1
    assert proposal.transactions == 7
    assert proposal.accounts == 2
    assert proposal.ready_on == date(2026, 12, 5)
    assert proposal.waiting == []


async def test_rows_of_the_other_environment_never_reach_the_proposal(db):
    """Sandbox data never reaches real books (spec §3.7): a row stored under a login of the
    other Plaid environment is placed for the list but left out of the month's figures."""
    groceries, *_, card = await household(db)
    await bank_txn(db, card, spent_on=date(2026, 11, 2), amount="60.00")
    sandbox = await login(db, "item-s", environment="sandbox", institution="Example Sandbox")
    sandbox_checking = await checking_of(db, sandbox, "s-1")
    await feed(db, sandbox, read_at=READ)
    await bank_txn(db, sandbox_checking, spent_on=date(2026, 11, 3), amount="1000.00")
    await db.commit()
    proposal = (await month_of(db)).proposal
    assert [(line.category_id, line.value, line.count) for line in proposal.lines] == [
        (groceries.id, D("60.00"), 1)
    ]
    assert proposal.transactions == 1 and proposal.accounts == 1


async def test_a_removed_logins_rows_still_count_toward_the_month(db):
    groceries, *_ = await household(db)
    gone = await login(db, "item-2", institution="Example Credit Union", status="removed")
    gone_card = await external(db, gone, "c-9", kind="credit")
    await bank_txn(db, gone_card, spent_on=date(2026, 11, 3), amount="40.00")
    await db.commit()
    proposal = (await month_of(db)).proposal
    assert [(line.category_id, line.value) for line in proposal.lines] == [
        (groceries.id, D("40.00"))
    ]


async def test_waiting_sentences_come_from_the_stored_feeds(db):
    *_, bank, checking, _ = await household(db)
    other = await login(db, "item-2", institution="Example Credit Union")
    await checking_of(db, other, "a-2")
    await feed(db, other, status="waiting", read_at=None)
    await db.commit()
    proposal = (await month_of(db)).proposal
    assert proposal.waiting == ["Example Credit Union's transactions are still arriving."]
    # Before the 5th, the month's own sentence.
    early = await load_spending_proposal(
        db, NOV, today=date(2026, 12, 2), now=datetime(2026, 12, 2, 15, tzinfo=UTC)
    )
    assert early.proposal.waiting[-1] == (
        "Purchases from the last days of November may still be posting."
    )


async def test_the_month_must_be_a_first(db):
    with pytest.raises(HTTPException):
        await load_spending_proposal(db, date(2026, 11, 2), today=DEC_6, now=NOW)


async def test_today_and_now_default_to_the_product_clock(db, monkeypatch):
    from app.services import clock

    monkeypatch.setattr(clock, "product_today", lambda: date(2026, 11, 20))
    *_, card = await household(db)
    await db.commit()
    found = await load_spending_proposal(db, NOV)
    assert found.proposal.waiting == ["November has not ended."]


# --- what the books hold, and the flags ----------------------------------------------------


async def stored_spending(db, month, amounts: dict[int, str], net_pay=None, by_person=None):
    for category_id, value in amounts.items():
        db.add(MonthlySpending(month=month, category_id=category_id, amount=D(value)))
    if net_pay is not None:
        db.add(MonthlyCashflow(month=month, net_pay=D(net_pay), net_pay_by_person=by_person))
    await db.flush()


async def test_stored_spending_and_take_home(db):
    groceries, dining, alex, *_ = await household(db)
    await stored_spending(
        db,
        NOV,
        {groceries.id: "50.00", dining.id: "0.00"},
        net_pay="2500.00",
        by_person={str(alex.id): "2500.00"},
    )
    await db.commit()
    stored = (await month_of(db)).stored
    assert stored.amounts == {groceries.id: D("50.00"), dining.id: D("0.00")}
    assert stored.take_home == D("2500.00")
    assert stored.take_home_by_person == {alex.id: D("2500.00")}


async def test_nothing_stored(db):
    await household(db)
    await db.commit()
    found = await month_of(db)
    assert found.stored.amounts == {}
    assert found.stored.take_home is None
    assert found.stored.take_home_by_person == {}
    assert (found.recorded_automatically, found.recorded_on) == (False, None)


RECORD_BATCH = uuid.UUID("00000000-0000-0000-0000-000000000001")


async def marker(db, month=NOV, **kwargs):
    """The job's marker, with one change-log row of its record batch: without the batch's rows
    nothing proves nobody else wrote since, and the month is not the job's."""
    row = SpendingSyncMonth(
        month=month,
        recorded_at=kwargs.pop("recorded_at", datetime(2026, 12, 5, 14, tzinfo=UTC)),
        batch_id=str(RECORD_BATCH),
        **kwargs,
    )
    db.add(row)
    db.add(
        ChangeLog(
            batch_id=RECORD_BATCH,
            source="scheduler",
            actor=None,
            label="Recorded Nov 2026 spending automatically",
            table_name="monthly_spending",
            pk={},
            op="insert",
            month=month,
            at=datetime(2026, 12, 5, 14, tzinfo=UTC),
        )
    )
    await db.flush()
    return row


async def test_not_recorded_automatically_without_the_record_batchs_log_rows(db):
    groceries, *_ = await household(db)
    await stored_spending(db, NOV, {groceries.id: "60.00"})
    db.add(SpendingSyncMonth(month=NOV, batch_id=str(uuid.uuid4())))
    await db.commit()
    assert (await month_of(db)).recorded_automatically is False


async def test_not_recorded_automatically_with_an_unreadable_batch_id(db):
    groceries, *_ = await household(db)
    await stored_spending(db, NOV, {groceries.id: "60.00"})
    db.add(SpendingSyncMonth(month=NOV, batch_id="not-a-batch"))
    await db.commit()
    assert (await month_of(db)).recorded_automatically is False


async def test_recorded_automatically_beside_a_balances_only_review_row(db):
    groceries, *_ = await household(db)
    await stored_spending(db, NOV, {groceries.id: "60.00"})
    await marker(db)
    db.add(MonthReview(month=NOV, balances_reviewed=True))
    await db.commit()
    assert (await month_of(db)).recorded_automatically is True


@pytest.mark.parametrize(
    "fields",
    [
        {"spending_reviewed": True},
        {"take_home_reviewed": True},
        {"zero_spending_confirmed": True},
        {"closed_at": datetime(2026, 12, 6, tzinfo=UTC), "closed_by": "reader"},
    ],
)
async def test_not_recorded_automatically_beside_a_spending_mark(db, fields):
    groceries, dining, _, _, _, card = await household(db)
    await bank_txn(db, card, spent_on=date(2026, 11, 2), amount="60.00")
    await stored_spending(db, NOV, {groceries.id: "60.00", dining.id: "20.00"})
    await marker(db)
    db.add(MonthReview(month=NOV, **fields))
    await db.commit()
    found = await month_of(db)
    assert found.recorded_automatically is False
    assert found.differs == 0  # Dining is the reader's business now


async def test_not_recorded_automatically_after_someone_else_wrote(db):
    groceries, *_ = await household(db)
    await stored_spending(db, NOV, {groceries.id: "60.00"})
    await marker(db)
    db.add(
        ChangeLog(
            batch_id=uuid.uuid4(),
            source="ui",
            actor=None,
            label="Saved Nov 2026 spending",
            table_name="monthly_spending",
            pk={},
            op="update",
            month=NOV,
            at=datetime(2026, 12, 6, tzinfo=UTC),
        )
    )
    await db.commit()
    assert (await month_of(db)).recorded_automatically is False


async def test_recorded_automatically_while_nobody_has_taken_the_month_over(db):
    groceries, *_, card = await household(db)
    await bank_txn(db, card, spent_on=date(2026, 11, 2), amount="60.00")
    await stored_spending(db, NOV, {groceries.id: "60.00"})
    # 05:30 UTC on Dec 6 is still Dec 5 in Los Angeles.
    await marker(db, recorded_at=datetime(2026, 12, 6, 5, 30, tzinfo=UTC))
    await db.commit()
    found = await month_of(db)
    assert found.recorded_automatically is True
    assert found.recorded_on == date(2026, 12, 5)
    assert found.differs == 0


async def test_not_recorded_automatically_after_a_readers_save(db):
    groceries, *_ = await household(db)
    await stored_spending(db, NOV, {groceries.id: "60.00"})
    await marker(db, reader_saved_at=datetime(2026, 12, 6, tzinfo=UTC))
    await db.commit()
    found = await month_of(db)
    assert found.recorded_automatically is False
    assert found.recorded_on == date(2026, 12, 5)  # the marker still says when


async def test_not_recorded_automatically_after_a_confirm(db):
    groceries, *_ = await household(db)
    await stored_spending(db, NOV, {groceries.id: "60.00"})
    await marker(db)
    db.add(MonthReview(month=NOV, spending_reviewed=True))
    await db.commit()
    assert (await month_of(db)).recorded_automatically is False


async def test_not_recorded_automatically_when_the_rows_are_gone(db):
    await household(db)
    await marker(db)
    await db.commit()
    assert (await month_of(db)).recorded_automatically is False


async def test_differs_for_a_typed_month_leaves_extra_typed_categories_out(db):
    groceries, dining, _, _, _, card = await household(db)
    travel = await category(db, "Travel")
    await bank_txn(db, card, spent_on=date(2026, 11, 2), amount="60.00")
    await bank_txn(
        db,
        card,
        spent_on=date(2026, 11, 3),
        amount="20.00",
        decision="category",
        decision_category_id=dining.id,
    )
    # Groceries typed differently, Dining typed the same, Travel typed with no line.
    await stored_spending(db, NOV, {groceries.id: "64.00", dining.id: "20.00", travel.id: "300.00"})
    await db.commit()
    assert (await month_of(db)).differs == 1


async def test_differs_counts_a_line_the_month_has_no_row_for(db):
    groceries, dining, _, _, _, card = await household(db)
    await bank_txn(db, card, spent_on=date(2026, 11, 2), amount="60.00")
    await bank_txn(
        db,
        card,
        spent_on=date(2026, 11, 3),
        amount="20.00",
        decision="category",
        decision_category_id=dining.id,
    )
    await stored_spending(db, NOV, {groceries.id: "60.00"})
    await db.commit()
    assert (await month_of(db)).differs == 1


async def test_differs_for_a_job_written_month_counts_a_category_with_no_line(db):
    groceries, dining, _, _, _, card = await household(db)
    await bank_txn(db, card, spent_on=date(2026, 11, 2), amount="60.00")
    # The job wrote Dining too; its one transaction has since been placed as not counted.
    await stored_spending(db, NOV, {groceries.id: "60.00", dining.id: "20.00"})
    await marker(db)
    await db.commit()
    found = await month_of(db)
    assert found.recorded_automatically is True
    assert found.differs == 1


async def test_differs_ignores_a_zeroed_category_the_job_already_emptied(db):
    groceries, dining, _, _, _, card = await household(db)
    await bank_txn(db, card, spent_on=date(2026, 11, 2), amount="60.00")
    await stored_spending(db, NOV, {groceries.id: "60.00", dining.id: "0.00"})
    await marker(db)
    await db.commit()
    assert (await month_of(db)).differs == 0


async def test_an_inactive_month_differs_in_nothing(db):
    groceries = await category(db, "Groceries")
    await stored_spending(db, NOV, {groceries.id: "60.00"})
    await marker(db)
    await db.commit()
    found = await month_of(db)
    assert found.proposal.active is False
    assert found.differs == 0


async def test_the_store_writes_nothing(db):
    *_, card = await household(db)
    await bank_txn(db, card, spent_on=date(2026, 11, 2), amount="60.00")
    await db.commit()
    await month_of(db)
    assert not db.new and not db.dirty and not db.deleted
