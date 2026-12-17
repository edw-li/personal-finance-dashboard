"""Placing a bank transaction: the reader's choice, then a rule, then the category list
(2026-12-17 spending from transactions spec §6, §6.3, §9.4's rule offer).

Pure module, so no database: transactions, rules and list rows are plain dataclasses. Every
merchant, description, category and person is invented.
"""

from datetime import date
from decimal import Decimal

import pytest

from app.services.connections.placing import (
    MIN_PATTERN,
    MapRow,
    Placement,
    Rule,
    Txn,
    matching_rule,
    normalise,
    place,
    placeable,
    rule_offer,
    rule_pattern,
)

GROCERIES, DINING, BILLS = 4, 5, 6
CATEGORIES = frozenset({GROCERIES, DINING, BILLS})
ALEX, SAM = 1, 2
PEOPLE = frozenset({ALEX, SAM})


def txn(
    *,
    id=1,
    account=7,
    spent_on=date(2026, 11, 12),
    amount="54.10",
    currency=None,
    description="EXAMPLE MARKET 0042",
    merchant="Example Market",
    primary="FOOD_AND_DRINK",
    detailed="FOOD_AND_DRINK_GROCERIES",
    decision=None,
    decision_category_id=None,
    decision_person_id=None,
):
    return Txn(
        id=id,
        connection_account_id=account,
        spent_on=spent_on,
        amount=Decimal(amount),
        currency=currency,
        description=description,
        merchant=merchant,
        pfc_primary=primary,
        pfc_detailed=detailed,
        decision=decision,
        decision_category_id=decision_category_id,
        decision_person_id=decision_person_id,
    )


def rule(id, match, pattern, target="category", category_id=DINING, person_id=None):
    if target != "category":
        category_id = None
    return Rule(
        id=id,
        match=match,
        pattern=pattern,
        target=target,
        category_id=category_id,
        person_id=person_id,
    )


GROCERIES_ROW = {"FOOD_AND_DRINK_GROCERIES": MapRow("category", GROCERIES, "suggested")}


def placed(
    t, *, counts=True, owner=None, rules=(), category_map=None, categories=CATEGORIES, people=PEOPLE
):
    return place(
        t,
        counts=counts,
        owner_person_id=owner,
        rules=list(rules),
        category_map=GROCERIES_ROW if category_map is None else category_map,
        categories=categories,
        people=people,
    )


# --- normalise and rule_pattern -------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (None, ""),
        ("", ""),
        ("   ", ""),
        ("--- ** !!", ""),
        ("Example Market", "example market"),
        ("EXAMPLE   MARKET", "example market"),
        ("  Example-Market #0042 ", "example market 0042"),
        ("Example.Market/Online*Store", "example market online store"),
        ("Café Example", "café example"),
        # A decomposed accent (e + combining acute) composes to the same letter.
        ("Cafe\u0301 Example", "café example"),
        ("STRASSE Straße", "strasse strasse"),
        # Full-width letters and digits fold to their plain forms.
        ("ＥＸＡＭＰＬＥ　１２３", "example 123"),
        ("Example's Corner", "example s corner"),
        ("under_score", "under score"),
        ("tab\tand\nnewline", "tab and newline"),
    ],
)
def test_normalise(text, expected):
    assert normalise(text) == expected


@pytest.mark.parametrize(
    ("description", "expected"),
    [
        (None, ""),
        ("", ""),
        ("EXAMPLE MARKET 0042", "example market"),
        ("EXAMPLE MARKET #0042 11/12", "example market"),
        ("POS 4417 EXAMPLE MARKET STORE42 CA", "pos example market ca"),
        ("Example Corp Payroll PPD ID: 99881", "example corp payroll ppd id"),
        ("ＥＸＡＭＰＬＥ ＭＡＲＫＥＴ １２", "example market"),
        ("123 456-789 #0042", ""),
        ("A1 B2 C3", ""),
        ("City Water", "city water"),
    ],
)
def test_rule_pattern(description, expected):
    assert rule_pattern(description) == expected


def test_min_pattern_is_three():
    assert MIN_PATTERN == 3


# --- step 1: the account does not count -----------------------------------------------------


def test_an_account_that_does_not_count_wins_over_everything():
    t = txn(decision="category", decision_category_id=DINING)
    assert placed(t, counts=False, rules=[rule(1, "merchant", "example market")]) == Placement(
        target="not_counted", category_id=None, person_id=None, how="account"
    )


def test_a_hand_added_transaction_always_counts():
    t = txn(account=None, decision="category", decision_category_id=DINING)
    assert placed(t, counts=False) == Placement("category", DINING, None, "you")


# --- step 2: not US dollars -----------------------------------------------------------------


@pytest.mark.parametrize("currency", ["CAD", "EUR", "cad"])
def test_another_currency_is_not_counted(currency):
    t = txn(currency=currency, decision="category", decision_category_id=DINING)
    assert placed(t) == Placement("not_counted", None, None, "currency")


@pytest.mark.parametrize("currency", [None, "USD", "usd"])
def test_us_dollars_or_no_currency_are_placed(currency):
    assert placed(txn(currency=currency)).how == "suggested"


def test_the_account_step_comes_before_the_currency_step():
    assert placed(txn(currency="CAD"), counts=False).how == "account"


def test_a_hand_added_transaction_in_another_currency_is_not_counted():
    assert placed(txn(account=None, currency="EUR")).how == "currency"


# --- step 3: the reader's decision ----------------------------------------------------------


def test_the_readers_category_decision_wins_over_a_rule_and_the_list():
    t = txn(decision="category", decision_category_id=BILLS)
    assert placed(t, rules=[rule(1, "merchant", "example market")]) == Placement(
        "category", BILLS, None, "you"
    )


def test_a_decision_for_an_inactive_category_still_stands():
    # `categories` holds every category that exists, active or not; the caller decides that.
    t = txn(decision="category", decision_category_id=99)
    assert placed(t, categories=CATEGORIES | {99}) == Placement("category", 99, None, "you")


def test_a_category_decision_whose_category_is_gone_falls_through_to_a_rule():
    t = txn(decision="category", decision_category_id=99)
    result = placed(t, rules=[rule(3, "merchant", "example market", category_id=BILLS)])
    assert result == Placement("category", BILLS, None, "rule", rule_id=3)


def test_a_category_decision_whose_category_is_gone_falls_through_to_the_list():
    t = txn(decision="category", decision_category_id=99)
    assert placed(t) == Placement("category", GROCERIES, None, "suggested")


def test_a_category_decision_without_a_category_falls_through():
    assert placed(txn(decision="category")).how == "suggested"


def test_a_not_counted_decision_stands_with_no_categories_at_all():
    t = txn(decision="not_counted")
    assert placed(t, category_map={}, categories=frozenset()) == Placement(
        "not_counted", None, None, "you"
    )


def test_a_not_counted_decision_wins_over_the_list():
    assert placed(txn(decision="not_counted")) == Placement("not_counted", None, None, "you")


def test_a_take_home_decision_with_its_own_person():
    t = txn(amount="-2500.00", decision="take_home", decision_person_id=SAM)
    assert placed(t, owner=ALEX) == Placement("take_home", None, SAM, "you")


def test_a_take_home_decision_without_a_person_takes_the_logins_owner():
    t = txn(amount="-2500.00", decision="take_home")
    assert placed(t, owner=ALEX) == Placement("take_home", None, ALEX, "you")


def test_a_take_home_decision_without_any_person():
    t = txn(amount="-2500.00", decision="take_home")
    assert placed(t, owner=None) == Placement("take_home", None, None, "you")


def test_a_take_home_decision_whose_person_is_gone_falls_back_to_the_owner():
    # Pruning (§4.7) clears a gone person and keeps the target, which then means the owner;
    # placing a not-yet-pruned row gives the same answer.
    t = txn(amount="-2500.00", decision="take_home", decision_person_id=42)
    assert placed(t, owner=ALEX) == Placement("take_home", None, ALEX, "you")


def test_a_take_home_owner_who_is_gone_is_no_person():
    t = txn(amount="-2500.00", decision="take_home", decision_person_id=42)
    assert placed(t, owner=43) == Placement("take_home", None, None, "you")


def test_a_hand_added_take_home_has_no_owner_to_fall_back_on():
    t = txn(account=None, amount="-100.00", decision="take_home")
    assert placed(t, owner=None) == Placement("take_home", None, None, "you")


def test_an_unknown_decision_is_no_decision():
    assert placed(txn(decision="something_else")).how == "suggested"


# --- step 4: a rule -------------------------------------------------------------------------


def test_a_merchant_rule_places_the_transaction():
    result = placed(txn(), rules=[rule(1, "merchant", "example market")])
    assert result == Placement("category", DINING, None, "rule", rule_id=1)


def test_a_merchant_rule_needs_the_whole_merchant():
    rules = [rule(1, "merchant", "example")]
    assert matching_rule(txn(merchant="Example Market"), rules, CATEGORIES) is None
    rules = [rule(1, "merchant", "example market online")]
    assert matching_rule(txn(merchant="Example Market"), rules, CATEGORIES) is None


def test_a_merchant_rule_matches_however_the_merchant_is_written():
    rules = [rule(1, "merchant", "example market")]
    assert matching_rule(txn(merchant="  EXAMPLE-market "), rules, CATEGORIES) == rules[0]


def test_a_merchant_rule_never_matches_a_transaction_without_a_merchant():
    rules = [rule(1, "merchant", "example market")]
    assert matching_rule(txn(merchant=None), rules, CATEGORIES) is None


def test_a_merchant_rule_does_not_read_the_description():
    rules = [rule(1, "merchant", "example market")]
    t = txn(merchant="Another Shop", description="EXAMPLE MARKET 0042")
    assert matching_rule(t, rules, CATEGORIES) is None


def test_a_text_rule_matches_inside_the_description():
    rules = [rule(1, "text", "city water")]
    t = txn(merchant=None, description="ACH DEBIT CITY WATER DEPT 0099")
    assert matching_rule(t, rules, CATEGORIES) == rules[0]


@pytest.mark.parametrize(
    ("description", "matches"),
    [
        ("ART SUPPLY", True),
        ("EXAMPLE ART", True),
        ("ART", True),
        ("PARTY STORE", False),
        ("ARTS AND CRAFTS", False),
        ("SMART", False),
        ("THE ART-SHOP", True),
    ],
)
def test_a_text_rule_matches_on_word_boundaries(description, matches):
    rules = [rule(1, "text", "art")]
    t = txn(merchant=None, description=description)
    assert (matching_rule(t, rules, CATEGORIES) is not None) is matches


def test_a_text_rule_with_two_words_needs_them_together():
    rules = [rule(1, "text", "city water")]
    t = txn(merchant=None, description="CITY OF EXAMPLE WATER")
    assert matching_rule(t, rules, CATEGORIES) is None


def test_a_text_rule_does_not_read_the_merchant():
    rules = [rule(1, "text", "example market")]
    t = txn(merchant="Example Market", description="POS PURCHASE 0042")
    assert matching_rule(t, rules, CATEGORIES) is None


def test_merchant_rules_are_tried_before_text_rules():
    rules = [
        rule(1, "text", "example market", category_id=BILLS),
        rule(9, "merchant", "example market", category_id=DINING),
    ]
    assert matching_rule(txn(), rules, CATEGORIES).id == 9


def test_among_text_rules_the_longest_pattern_wins():
    rules = [
        rule(1, "text", "example"),
        rule(2, "text", "example market"),
        rule(3, "text", "market"),
    ]
    assert matching_rule(txn(merchant=None), rules, CATEGORIES).id == 2


def test_among_text_rules_of_one_length_the_lowest_id_wins():
    rules = [rule(5, "text", "market"), rule(4, "text", "exampl"), rule(2, "text", "market")]
    t = txn(merchant=None, description="EXAMPL MARKET")
    assert matching_rule(t, rules, CATEGORIES).id == 2


def test_a_rule_whose_category_is_gone_does_not_apply():
    rules = [rule(1, "merchant", "example market", category_id=99), rule(2, "text", "example")]
    assert matching_rule(txn(), rules, CATEGORIES).id == 2
    assert placed(txn(), rules=rules[:1]).how == "suggested"


def test_a_category_rule_without_a_category_does_not_apply():
    rules = [Rule(1, "merchant", "example market", "category", None, None)]
    assert matching_rule(txn(), rules, CATEGORIES) is None


def test_an_empty_pattern_never_matches():
    rules = [rule(1, "text", ""), rule(2, "merchant", "")]
    assert matching_rule(txn(merchant="", description=""), rules, CATEGORIES) is None


def test_no_rules_match_nothing():
    assert matching_rule(txn(), [], CATEGORIES) is None


def test_a_not_counted_rule():
    rules = [rule(1, "text", "online transfer", target="not_counted")]
    t = txn(merchant=None, description="ONLINE TRANSFER TO SAVINGS 0042")
    assert placed(t, rules=rules) == Placement("not_counted", None, None, "rule", rule_id=1)


def test_a_not_counted_rule_applies_with_no_categories_at_all():
    rules = [rule(1, "merchant", "example market", target="not_counted")]
    assert placed(txn(), rules=rules, categories=frozenset()).target == "not_counted"


def test_a_take_home_rule_with_its_own_person():
    rules = [rule(1, "text", "example corp payroll", target="take_home", person_id=SAM)]
    t = txn(amount="-2500.00", merchant=None, description="EXAMPLE CORP PAYROLL 1130")
    assert placed(t, rules=rules, owner=ALEX) == Placement("take_home", None, SAM, "rule", 1)


def test_a_take_home_rule_with_no_person_falls_back_to_the_logins_owner():
    rules = [rule(1, "text", "example corp payroll", target="take_home")]
    t = txn(amount="-2500.00", merchant=None, description="EXAMPLE CORP PAYROLL 1130")
    assert placed(t, rules=rules, owner=ALEX) == Placement("take_home", None, ALEX, "rule", 1)


def test_a_take_home_rule_whose_person_is_gone_falls_back_to_the_owner():
    rules = [rule(1, "text", "example corp payroll", target="take_home", person_id=42)]
    t = txn(amount="-2500.00", merchant=None, description="EXAMPLE CORP PAYROLL 1130")
    assert placed(t, rules=rules, owner=SAM).person_id == SAM
    assert placed(t, rules=rules, owner=None).person_id is None


def test_a_rule_places_a_transaction_the_list_would_ask_about():
    rules = [rule(1, "merchant", "example market")]
    assert placed(txn(), rules=rules, category_map={}).how == "rule"


# --- step 5: the category list --------------------------------------------------------------


def test_a_suggested_list_row():
    assert placed(txn()) == Placement("category", GROCERIES, None, "suggested")


def test_a_list_row_the_reader_chose():
    rows = {"FOOD_AND_DRINK_GROCERIES": MapRow("category", DINING, "you")}
    assert placed(txn(), category_map=rows) == Placement("category", DINING, None, "list")


def test_a_list_row_whose_category_is_gone_does_not_apply():
    rows = {"FOOD_AND_DRINK_GROCERIES": MapRow("category", 99, "you")}
    assert placed(txn(), category_map=rows) == Placement(None, None, None, "none")


def test_a_category_list_row_without_a_category_does_not_apply():
    rows = {"FOOD_AND_DRINK_GROCERIES": MapRow("category", None, "suggested")}
    assert placed(txn(), category_map=rows).how == "none"


def test_a_list_row_that_asks_each_time():
    rows = {"FOOD_AND_DRINK_GROCERIES": MapRow(None, None, "you")}
    assert placed(txn(), category_map=rows) == Placement(None, None, None, "none")


def test_a_not_counted_list_row():
    rows = {"TRANSFER_IN_ACCOUNT_TRANSFER": MapRow("not_counted", None, "suggested")}
    t = txn(amount="-300.00", detailed="TRANSFER_IN_ACCOUNT_TRANSFER", primary="TRANSFER_IN")
    assert placed(t, category_map=rows) == Placement("not_counted", None, None, "suggested")


def test_a_take_home_list_row_names_the_logins_owner():
    rows = {"INCOME_SALARY": MapRow("take_home", None, "suggested")}
    t = txn(amount="-2500.00", primary="INCOME", detailed="INCOME_SALARY", merchant=None)
    assert placed(t, category_map=rows, owner=ALEX) == Placement(
        "take_home", None, ALEX, "suggested"
    )
    assert placed(t, category_map=rows, owner=None).person_id is None
    assert placed(t, category_map=rows, owner=42).person_id is None


def test_a_transaction_without_a_detailed_code_is_not_on_the_list():
    assert placed(txn(detailed=None, primary=None)) == Placement(None, None, None, "none")


def test_a_code_with_no_list_row_needs_the_reader():
    assert placed(txn(), category_map={}) == Placement(None, None, None, "none")


# --- step 6 and the order of the steps ------------------------------------------------------


def test_nothing_applies():
    assert placed(txn(), category_map={}, rules=[]) == Placement(None, None, None, "none")


def test_rule_id_is_set_only_for_a_rule():
    rules = [rule(1, "merchant", "example market")]
    assert placed(txn(), rules=rules).rule_id == 1
    assert placed(txn()).rule_id is None
    assert placed(txn(decision="not_counted"), rules=rules).rule_id is None


@pytest.mark.parametrize(
    ("counts", "currency", "decision", "with_rule", "with_row", "how"),
    [
        (False, "CAD", "not_counted", True, True, "account"),
        (True, "CAD", "not_counted", True, True, "currency"),
        (True, None, "not_counted", True, True, "you"),
        (True, None, None, True, True, "rule"),
        (True, None, None, False, True, "suggested"),
        (True, None, None, False, False, "none"),
    ],
)
def test_the_first_step_that_applies_wins(counts, currency, decision, with_rule, with_row, how):
    t = txn(currency=currency, decision=decision)
    rules = [rule(1, "merchant", "example market")] if with_rule else []
    rows = GROCERIES_ROW if with_row else {}
    assert placed(t, counts=counts, rules=rules, category_map=rows).how == how


def test_a_category_placement_carries_no_person_even_with_an_owner():
    assert placed(txn(), owner=ALEX).person_id is None
    rules = [rule(1, "merchant", "example market")]
    assert placed(txn(), rules=rules, owner=ALEX).person_id is None


# --- placeable ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("account", "counts", "currency", "expected"),
    [
        (7, True, None, True),
        (7, True, "USD", True),
        (7, False, None, False),
        (7, True, "CAD", False),
        (None, False, None, True),
        (None, True, "EUR", False),
    ],
)
def test_placeable(account, counts, currency, expected):
    assert placeable(txn(account=account, currency=currency), counts=counts) is expected


# --- rule_offer -----------------------------------------------------------------------------


def test_rule_offer_by_merchant():
    assert rule_offer(txn()) == ("merchant", "example market", "Example Market")


def test_rule_offer_keeps_the_merchant_as_written_but_trimmed():
    t = txn(merchant="  Example Market #12 ")
    assert rule_offer(t) == ("merchant", "example market 12", "Example Market #12")


def test_rule_offer_by_description_when_there_is_no_merchant():
    t = txn(merchant=None, description="CITY WATER DEPT 0099")
    assert rule_offer(t) == ("text", "city water dept", "CITY WATER DEPT 0099")


def test_rule_offer_by_description_when_the_merchant_is_too_short():
    t = txn(merchant="X.", description="EXAMPLE CORP PAYROLL 1130")
    assert rule_offer(t) == ("text", "example corp payroll", "EXAMPLE CORP PAYROLL 1130")


def test_rule_offer_merchant_of_exactly_three_characters():
    assert rule_offer(txn(merchant="Abc")) == ("merchant", "abc", "Abc")


def test_rule_offer_description_of_exactly_three_characters():
    t = txn(merchant=None, description="ABC 0042")
    assert rule_offer(t) == ("text", "abc", "ABC 0042")


def test_rule_offer_none_when_the_pattern_is_too_short():
    assert rule_offer(txn(merchant=None, description="AB 0042")) is None
    assert rule_offer(txn(merchant="", description="")) is None


def test_rule_offer_none_for_an_all_digits_description():
    assert rule_offer(txn(merchant=None, description="0042 1130 #99")) is None


def test_rule_offer_for_a_hand_added_transaction():
    t = txn(account=None, merchant=None, description="Farmers market")
    assert rule_offer(t) == ("text", "farmers market", "Farmers market")
