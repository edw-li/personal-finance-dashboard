"""Which external accounts count as spending (2026-12-17 spending from transactions spec §6.1):
the default by type, the reader's override either way, the answer for every account a stored
transaction can hang from, gone ones and removed logins included, and one real account seen
through two logins counting once. Invented names only."""

from datetime import date

import pytest
from sqlalchemy import select

from app.models import SpendingFeedAccount
from app.services.connections.feed_accounts import (
    COUNTING_SUBTYPES,
    counting_by_account,
    default_counts,
    fills_before,
    set_counts,
    standing_behind,
)
from tests.connections_factories import configure_plaid, external, login
from tests.spending_feed_factories import bank_txn, counts


def test_the_counting_subtypes_are_the_specs():
    assert COUNTING_SUBTYPES == frozenset({"checking", "cash management", "prepaid", "paypal"})


@pytest.mark.parametrize(
    ("kind", "subtype", "expected"),
    [
        # A card is spending whatever its subtype says.
        ("credit", "credit card", True),
        ("credit", "paypal", True),
        ("credit", None, True),
        # A depository account only with a subtype whose traffic is spending.
        ("depository", "checking", True),
        ("depository", "cash management", True),
        ("depository", "prepaid", True),
        ("depository", "paypal", True),
        ("depository", "savings", False),
        ("depository", "money market", False),
        ("depository", "cd", False),
        ("depository", "hsa", False),
        ("depository", None, False),
        ("depository", "", False),
        # Everything else never counts by default.
        ("investment", "brokerage", False),
        ("investment", "checking", False),
        ("loan", "mortgage", False),
        ("loan", "student", False),
        ("other", None, False),
        (None, "checking", False),
        (None, None, False),
        ("", "", False),
    ],
)
def test_default_counts_by_type(kind, subtype, expected):
    assert default_counts(kind, subtype) is expected


@pytest.mark.parametrize(
    ("kind", "subtype"),
    [
        ("CREDIT", None),
        ("Credit", "Credit Card"),
        ("Depository", "Checking"),
        ("DEPOSITORY", "CASH MANAGEMENT"),
        ("depository", "PayPal"),
    ],
)
def test_default_counts_ignores_case(kind, subtype):
    assert default_counts(kind, subtype) is True


def test_default_counts_does_not_take_a_near_miss():
    assert default_counts("depository", "checkings") is False
    assert default_counts("depository", "cash-management") is False
    assert default_counts("credits", None) is False


async def _accounts(db):
    bank = await login(db, "item-1")
    checking = await external(db, bank, "chk")
    checking.subtype = "checking"
    savings = await external(db, bank, "sav", name="Rainy Day Savings")
    savings.subtype = "savings"
    card = await external(db, bank, "card", kind="credit", name="Rewards Card")
    await db.flush()
    return bank, checking, savings, card


async def test_counting_by_account_with_no_row_is_the_default(db):
    _, checking, savings, card = await _accounts(db)
    assert await counting_by_account(db) == {checking.id: True, savings.id: False, card.id: True}


async def test_counting_by_account_with_nothing_linked_is_empty(db):
    assert await counting_by_account(db) == {}


async def test_the_readers_row_overrides_the_default_either_way(db):
    _, checking, savings, card = await _accounts(db)
    await counts(db, checking, False)
    await counts(db, savings, True)
    assert await counting_by_account(db) == {checking.id: False, savings.id: True, card.id: True}


async def test_a_gone_account_and_a_removed_logins_accounts_still_have_an_answer(db):
    """Their stored transactions still need placing, so every connection_accounts row is
    answered, whatever its login's state."""
    _, checking, _, _ = await _accounts(db)
    checking.is_gone = True
    old = await login(db, "item-2", status="removed")
    old_card = await external(db, old, "old-card", kind="credit", is_gone=True)
    old_savings = await external(db, old, "old-sav")
    old_savings.subtype = "savings"
    await counts(db, old_savings, True)
    brokerage = await login(db, "auth-1", provider="snaptrade", institution="Example Brokerage")
    plan = await external(db, brokerage, "plan", kind="investment")
    await db.flush()

    answer = await counting_by_account(db)
    assert answer[checking.id] is True
    assert answer[old_card.id] is True
    assert answer[old_savings.id] is True
    assert answer[plan.id] is False


async def test_set_counts_writes_the_readers_word_and_none_goes_back_to_the_default(db):
    _, checking, savings, _ = await _accounts(db)

    await set_counts(db, checking.id, False)
    await set_counts(db, savings.id, True)
    answer = await counting_by_account(db)
    assert (answer[checking.id], answer[savings.id]) == (False, True)

    await set_counts(db, checking.id, True)  # the same as the default, but said: a row stays
    assert (await db.get(SpendingFeedAccount, checking.id)).counts is True

    await set_counts(db, checking.id, None)
    await set_counts(db, savings.id, None)
    assert (await db.execute(select(SpendingFeedAccount))).scalars().all() == []
    answer = await counting_by_account(db)
    assert (answer[checking.id], answer[savings.id]) == (True, False)


async def test_set_counts_none_without_a_row_is_harmless(db):
    _, checking, _, _ = await _accounts(db)
    await set_counts(db, checking.id, None)
    assert (await counting_by_account(db))[checking.id] is True


async def test_set_counts_does_not_commit(db):
    _, checking, _, _ = await _accounts(db)
    checking_id = checking.id  # the rollback expires the instance
    await db.commit()
    await set_counts(db, checking_id, False)
    await db.rollback()
    assert (await counting_by_account(db))[checking_id] is True


async def test_set_counts_over_an_existing_row_flips_it(db):
    _, checking, _, _ = await _accounts(db)
    await counts(db, checking, True)
    await db.commit()
    await set_counts(db, checking.id, False)
    await db.commit()
    rows = (await db.execute(select(SpendingFeedAccount))).scalars().all()
    assert [(row.connection_account_id, row.counts) for row in rows] == [(checking.id, False)]


# --- one real account under two logins: money is counted once (§6.1) -----------------------

JUNE_1 = date(2026, 6, 1)
SEPT_1 = date(2026, 9, 1)


@pytest.fixture
def production(monkeypatch):
    # The logins below are Plaid production ones; on the dev default (sandbox) none is read.
    configure_plaid(monkeypatch)


async def _bank(db, external_id: str, *, institution_id: str | None = "ins_example", **kwargs):
    row = await login(db, external_id, **kwargs)
    row.institution_id = institution_id
    await db.flush()
    return row


async def _joint(
    db,
    bank,
    external_id: str,
    *,
    mask: str | None = "1234",
    kind: str = "depository",
    subtype: str | None = "checking",
):
    row = await external(db, bank, external_id, kind=kind, name="Joint Checking")
    row.subtype, row.mask = subtype, mask
    await db.flush()
    return row


async def test_the_same_account_under_two_logins_counts_once(db, production):
    alex = await _bank(db, "item-1")
    sam = await _bank(db, "item-2")
    first = await _joint(db, alex, "a-1")
    second = await _joint(db, sam, "b-1")
    own = await _joint(db, sam, "b-2", mask="9876")

    assert await standing_behind(db) == {second.id: first.id}
    answer = await counting_by_account(db)
    assert (answer[first.id], answer[second.id], answer[own.id]) == (True, False, True)
    # Nothing stored under the first yet: the one behind is the only record, for now.
    assert await fills_before(db) == {second.id: None}

    await bank_txn(db, first, spent_on=SEPT_1, amount="5.00")
    await bank_txn(db, first, spent_on=date(2026, 10, 3), amount="6.00")
    await bank_txn(db, second, spent_on=JUNE_1, amount="7.00")
    # From the day the first one's record begins, the one behind adds nothing.
    assert await fills_before(db) == {second.id: SEPT_1}


@pytest.mark.parametrize(
    "other",
    [
        {"mask": "9876"},
        {"mask": None},
        {"mask": "  "},
        {"subtype": "savings"},
        {"kind": "credit"},
    ],
)
async def test_accounts_that_differ_are_two_accounts(db, production, other):
    alex = await _bank(db, "item-1")
    sam = await _bank(db, "item-2")
    await _joint(db, alex, "a-1")
    await _joint(db, sam, "b-1", **other)
    assert await standing_behind(db) == {}
    assert await fills_before(db) == {}


async def test_no_mask_or_no_institution_is_never_matched(db, production):
    alex = await _bank(db, "item-1")
    sam = await _bank(db, "item-2")
    first = await _joint(db, alex, "a-1", mask=None)
    second = await _joint(db, sam, "b-1", mask=None)
    elsewhere = await _bank(db, "item-3", institution_id="ins_other")
    third = await _joint(db, elsewhere, "c-1")
    unknown = await _bank(db, "item-4", institution_id=None)
    fourth = await _joint(db, unknown, "d-1")
    nowhere = await _bank(db, "item-5", institution_id=None)
    fifth = await _joint(db, nowhere, "e-1")

    assert await standing_behind(db) == {}
    answer = await counting_by_account(db)
    assert all(answer[row.id] for row in (first, second, third, fourth, fifth))


async def test_type_and_last_digits_match_whatever_their_case_and_spacing(db, production):
    alex = await _bank(db, "item-1")
    sam = await _bank(db, "item-2")
    first = await _joint(db, alex, "a-1", kind="Depository", subtype="Checking", mask="1234 ")
    second = await _joint(db, sam, "b-1", kind="depository", subtype="checking", mask=" 1234")
    assert await standing_behind(db) == {second.id: first.id}


async def test_two_accounts_under_one_login_are_two_accounts(db, production):
    alex = await _bank(db, "item-1")
    sam = await _bank(db, "item-2")
    first = await _joint(db, alex, "a-1")
    twin = await _joint(db, alex, "a-2")
    second = await _joint(db, sam, "b-1")

    # The twin under the same login is its own account; the other login's stands behind the
    # first.
    assert await standing_behind(db) == {second.id: first.id}
    answer = await counting_by_account(db)
    assert (answer[first.id], answer[twin.id], answer[second.id]) == (True, True, False)


async def test_a_live_login_comes_before_a_removed_one_whenever_it_was_linked(db, production):
    """The bank linked again after its login was removed: the new login is the record from
    the day its history begins, and the removed one's rows fill the days before."""
    gone = await _bank(db, "item-1", status="removed")
    again = await _bank(db, "item-2")
    old = await _joint(db, gone, "a-1")
    new = await _joint(db, again, "b-1")
    await bank_txn(db, old, spent_on=JUNE_1, amount="5.00")
    await bank_txn(db, new, spent_on=SEPT_1, amount="6.00")

    assert await standing_behind(db) == {old.id: new.id}
    answer = await counting_by_account(db)
    assert (answer[new.id], answer[old.id]) == (True, False)
    assert await fills_before(db) == {old.id: SEPT_1}


async def test_among_removed_logins_the_one_linked_first_comes_first(db, production):
    one = await _bank(db, "item-1", status="removed")
    two = await _bank(db, "item-2", status="removed")
    first = await _joint(db, one, "a-1")
    second = await _joint(db, two, "b-1")
    assert await standing_behind(db) == {second.id: first.id}


async def test_a_login_in_need_of_repair_still_comes_first(db, production):
    broken = await _bank(db, "item-1", status="needs_reconnect")
    well = await _bank(db, "item-2")
    first = await _joint(db, broken, "a-1")
    second = await _joint(db, well, "b-1")
    assert await standing_behind(db) == {second.id: first.id}


async def test_the_other_environment_and_other_providers_are_never_matched(db, production):
    alex = await _bank(db, "item-1")
    sandbox = await _bank(db, "item-2", environment="sandbox")
    brokerage = await _bank(db, "auth-3", provider="snaptrade")
    first = await _joint(db, alex, "a-1")
    second = await _joint(db, sandbox, "b-1")
    third = await _joint(db, brokerage, "c-1")

    assert await standing_behind(db) == {}
    answer = await counting_by_account(db)
    assert (answer[first.id], answer[second.id], answer[third.id]) == (True, True, True)


async def test_without_production_settings_production_logins_are_never_matched(db):
    alex = await _bank(db, "item-1")
    sam = await _bank(db, "item-2")
    await _joint(db, alex, "a-1")
    await _joint(db, sam, "b-1")
    assert await standing_behind(db) == {}


async def test_the_readers_word_on_the_one_behind_wins(db, production):
    alex = await _bank(db, "item-1")
    sam = await _bank(db, "item-2")
    first = await _joint(db, alex, "a-1")
    second = await _joint(db, sam, "b-1")
    await bank_txn(db, first, spent_on=SEPT_1, amount="5.00")

    # Switched on: the reader says they are two accounts, and it counts in full.
    await set_counts(db, second.id, True)
    assert (await counting_by_account(db))[second.id] is True
    assert await fills_before(db) == {}
    assert await standing_behind(db) == {second.id: first.id}  # still said on the card

    # Switched off: not counted for any day.
    await set_counts(db, second.id, False)
    assert (await counting_by_account(db))[second.id] is False
    assert await fills_before(db) == {}

    await set_counts(db, second.id, None)
    assert (await counting_by_account(db))[second.id] is False
    assert await fills_before(db) == {second.id: SEPT_1}


async def test_an_account_the_reader_switched_off_is_not_counted_through_another_login(
    db, production
):
    alex = await _bank(db, "item-1")
    sam = await _bank(db, "item-2")
    first = await _joint(db, alex, "a-1")
    second = await _joint(db, sam, "b-1")
    await set_counts(db, first.id, False)

    answer = await counting_by_account(db)
    assert (answer[first.id], answer[second.id]) == (False, False)
    assert await fills_before(db) == {}

    # The first switched on by the reader's own word is the same as the default.
    await set_counts(db, first.id, True)
    assert await fills_before(db) == {second.id: None}


async def test_a_type_that_does_not_count_fills_nothing(db, production):
    alex = await _bank(db, "item-1")
    sam = await _bank(db, "item-2")
    first = await _joint(db, alex, "a-1", subtype="savings")
    second = await _joint(db, sam, "b-1", subtype="savings")
    assert await standing_behind(db) == {second.id: first.id}
    answer = await counting_by_account(db)
    assert (answer[first.id], answer[second.id]) == (False, False)
    assert await fills_before(db) == {}
    # Switched on by the reader, the first counts; the one behind still does not.
    await set_counts(db, first.id, True)
    answer = await counting_by_account(db)
    assert (answer[first.id], answer[second.id]) == (True, False)
    assert await fills_before(db) == {}


async def test_three_logins_each_fill_only_the_days_nobody_ahead_holds(db, production):
    one = await _bank(db, "item-1")
    two = await _bank(db, "item-2")
    three = await _bank(db, "item-3", status="removed")
    first = await _joint(db, one, "a-1")
    second = await _joint(db, two, "b-1")
    third = await _joint(db, three, "c-1")
    await bank_txn(db, first, spent_on=SEPT_1, amount="5.00")
    await bank_txn(db, second, spent_on=JUNE_1, amount="6.00")
    await bank_txn(db, third, spent_on=date(2026, 1, 5), amount="7.00")

    assert await standing_behind(db) == {second.id: first.id, third.id: first.id}
    # The second fills June to August; the third only what is older than the second's record.
    assert await fills_before(db) == {second.id: SEPT_1, third.id: JUNE_1}

    # With the second switched off by the reader, nothing behind it fills either.
    await set_counts(db, second.id, False)
    assert await fills_before(db) == {}
