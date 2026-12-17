"""Which external accounts count as spending (2026-12-17 spending from transactions spec §6.1):
the default by type, the reader's override either way, and the answer for every account a
stored transaction can hang from, gone ones and removed logins included. Invented names only."""

import pytest
from sqlalchemy import select

from app.models import SpendingFeedAccount
from app.services.connections.feed_accounts import (
    COUNTING_SUBTYPES,
    counting_by_account,
    default_counts,
    set_counts,
)
from tests.connections_factories import external, login
from tests.spending_feed_factories import counts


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
