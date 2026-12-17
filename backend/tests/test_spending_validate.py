"""The spending routes' shared refusals and the one way a rule is saved (2026-12-17 spending
from transactions spec §9.3, §9.4). Invented names only."""

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from app.models import SpendingRule
from app.services.connections.spending_validate import (
    PATTERN_LENGTH,
    check_target,
    coded,
    rule_pattern_for,
    save_rule,
)
from tests.spending_feed_factories import category, person, rule


def _code(error: pytest.ExceptionInfo[HTTPException]) -> tuple[int, str]:
    return error.value.status_code, error.value.detail["code"]


def test_a_coded_refusal_carries_its_code_its_sentence_and_what_else_it_was_given():
    refusal = coded(409, "not_yours", "That one came from your bank.", transaction_id=7)
    assert refusal.status_code == 409
    assert refusal.detail == {
        "code": "not_yours",
        "message": "That one came from your bank.",
        "transaction_id": 7,
    }


async def test_each_whole_triple_passes(db):
    groceries = await category(db, "Groceries")
    alex = await person(db, "Alex")
    await check_target(db, "category", groceries.id, None, allow_null_target=False)
    await check_target(db, "take_home", None, alex.id, allow_null_target=False)
    await check_target(db, "take_home", None, None, allow_null_target=False)
    await check_target(db, "not_counted", None, None, allow_null_target=False)
    await check_target(db, None, None, None, allow_null_target=True)


async def test_a_retired_category_is_still_a_category(db):
    old = await category(db, "Old Hobby", active=False)
    await check_target(db, "category", old.id, None, allow_null_target=False)


@pytest.mark.parametrize(
    ("target", "with_category", "with_person", "allow_null", "code"),
    [
        (None, False, False, False, "target_required"),
        ("somewhere", False, False, False, "target_unknown"),
        ("", False, False, True, "target_unknown"),
        ("category", False, False, False, "category_required"),
        ("take_home", True, False, False, "category_not_allowed"),
        ("not_counted", True, False, False, "category_not_allowed"),
        (None, True, False, True, "category_not_allowed"),
        ("category", True, True, False, "person_not_allowed"),
        ("not_counted", False, True, False, "person_not_allowed"),
        (None, False, True, True, "person_not_allowed"),
    ],
)
async def test_a_triple_that_does_not_hold_together_is_refused_by_code(
    db, target, with_category, with_person, allow_null, code
):
    groceries = await category(db, "Groceries")
    alex = await person(db, "Alex")
    with pytest.raises(HTTPException) as error:
        await check_target(
            db,
            target,
            groceries.id if with_category else None,
            alex.id if with_person else None,
            allow_null_target=allow_null,
        )
    assert _code(error) == (422, code)


async def test_a_category_or_a_person_that_does_not_exist_is_refused(db):
    groceries = await category(db, "Groceries")
    alex = await person(db, "Alex")
    with pytest.raises(HTTPException) as error:
        await check_target(db, "category", groceries.id + 1000, None, allow_null_target=False)
    assert _code(error) == (422, "category_unknown")
    with pytest.raises(HTTPException) as error:
        await check_target(db, "take_home", None, alex.id + 1000, allow_null_target=False)
    assert _code(error) == (422, "person_unknown")


def test_a_pattern_is_stored_normalised():
    assert rule_pattern_for("merchant", "  Example-Market  ") == "example market"
    # A text rule keeps its digits: only the rule a transaction OFFERS drops them.
    assert rule_pattern_for("text", "CITY WATER #42") == "city water 42"


@pytest.mark.parametrize("pattern", ["", "  ", "ab", "a!", "--", "é"])
def test_a_pattern_shorter_than_three_characters_is_refused(pattern):
    with pytest.raises(HTTPException) as error:
        rule_pattern_for("text", pattern)
    assert _code(error) == (422, "pattern_too_short")


def test_three_characters_are_enough():
    assert rule_pattern_for("merchant", "A&B 1") == "a b 1"
    assert rule_pattern_for("text", "abc") == "abc"


def test_an_unknown_match_is_refused():
    with pytest.raises(HTTPException) as error:
        rule_pattern_for("regex", "example market")
    assert _code(error) == (422, "match_unknown")


def test_a_text_pattern_too_long_for_its_column_is_cut_at_a_word():
    words = " ".join(["example"] * 40)  # 319 characters
    cut = rule_pattern_for("text", words)
    assert len(cut) <= PATTERN_LENGTH
    assert not cut.endswith(" ")
    assert cut.split() == ["example"] * len(cut.split())  # whole words only
    assert f" {cut} " in f" {words} "  # still found in what it was made from


def test_one_long_word_is_cut_to_the_column():
    assert rule_pattern_for("text", "x" * 400) == "x" * PATTERN_LENGTH


def test_a_merchant_pattern_too_long_is_refused_rather_than_cut():
    with pytest.raises(HTTPException) as error:
        rule_pattern_for("merchant", "example " * 40)
    assert _code(error) == (422, "pattern_too_long")
    assert rule_pattern_for("merchant", "m" * PATTERN_LENGTH) == "m" * PATTERN_LENGTH


async def test_saving_a_rule_stores_it_with_its_label(db):
    groceries = await category(db, "Groceries")
    saved = await save_rule(
        db,
        match="merchant",
        pattern="Example Market",
        label="  Example Market  ",
        target="category",
        category_id=groceries.id,
        person_id=None,
    )
    assert saved.id is not None
    assert (saved.match, saved.pattern, saved.label) == (
        "merchant",
        "example market",
        "Example Market",
    )
    assert (saved.target, saved.category_id, saved.person_id) == ("category", groceries.id, None)


@pytest.mark.parametrize("label", [None, "", "   "])
async def test_a_rule_without_a_label_stores_none(db, label):
    saved = await save_rule(
        db,
        match="text",
        pattern="city water",
        label=label,
        target="not_counted",
        category_id=None,
        person_id=None,
    )
    assert saved.label is None


async def test_a_long_label_is_cut_to_its_column(db):
    saved = await save_rule(
        db,
        match="text",
        pattern="city water",
        label="W" * 300,
        target="not_counted",
        category_id=None,
        person_id=None,
    )
    assert saved.label == "W" * 160


async def test_the_same_match_and_pattern_replaces_the_rule_in_place(db):
    groceries = await category(db, "Groceries")
    alex = await person(db, "Alex")
    first = await rule(
        db, match="merchant", pattern="example market", target="category", category_id=groceries.id
    )
    again = await save_rule(
        db,
        match="merchant",
        pattern="EXAMPLE  MARKET",  # the same pattern once normalised
        label="Example Market",
        target="take_home",
        category_id=None,
        person_id=alex.id,
    )
    assert again.id == first.id
    assert (again.target, again.category_id, again.person_id) == ("take_home", None, alex.id)
    assert await db.scalar(select(func.count()).select_from(SpendingRule)) == 1


async def test_the_same_pattern_under_the_other_match_is_another_rule(db):
    await rule(db, match="merchant", pattern="example market", target="not_counted")
    other = await save_rule(
        db,
        match="text",
        pattern="example market",
        label=None,
        target="not_counted",
        category_id=None,
        person_id=None,
    )
    assert other.match == "text"
    assert await db.scalar(select(func.count()).select_from(SpendingRule)) == 2


async def test_a_refused_rule_stores_nothing(db):
    with pytest.raises(HTTPException) as error:
        await save_rule(
            db,
            match="merchant",
            pattern="example market",
            label=None,
            target="category",
            category_id=None,
            person_id=None,
        )
    assert _code(error) == (422, "category_required")
    with pytest.raises(HTTPException) as error:
        await save_rule(
            db,
            match="merchant",
            pattern="ab",
            label=None,
            target="not_counted",
            category_id=None,
            person_id=None,
        )
    assert _code(error) == (422, "pattern_too_short")
    with pytest.raises(HTTPException) as error:
        await save_rule(
            db,
            match="merchant",
            pattern="example market",
            label=None,
            target=None,  # type: ignore[arg-type]
            category_id=None,
            person_id=None,
        )
    assert _code(error) == (422, "target_required")
    assert await db.scalar(select(func.count()).select_from(SpendingRule)) == 0
