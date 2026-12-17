"""Suggestions: Plaid's categories as the reader's (2026-12-17 spending from transactions spec
§6.4, and §9.1's words for a code).

Pure module, so no database. Category lists are invented: a generic household list of the kind
budgeting apps start with, and small lists built to show one rule at a time.
"""

import pytest

from app.services.connections.suggest import KEYWORDS, category_words, suggest

GENERIC = [
    (1, "Food & Dining"),
    (2, "Auto & Transport"),
    (3, "Bills & Utilities"),
    (4, "Shopping"),
    (5, "Health & Fitness"),
    (6, "Travel"),
    (7, "Entertainment"),
    (8, "Gifts & Donations"),
    (9, "Fees & Charges"),
    (10, "Home"),
    (11, "Kids"),
    (12, "Pets"),
    (13, "Education"),
    (14, "Taxes"),
    (15, "Uncategorized"),
]


# --- never spending ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "detailed",
    [
        "TRANSFER_IN_ACCOUNT_TRANSFER",
        "TRANSFER_IN_CASH_ADVANCES_AND_LOANS",
        "TRANSFER_IN_DEPOSIT",
        "TRANSFER_IN_INVESTMENT_AND_RETIREMENT_FUNDS",
        "TRANSFER_IN_SAVINGS",
        "TRANSFER_IN_OTHER_TRANSFER_IN",
        "TRANSFER_IN_SOMETHING_NEW",
    ],
)
def test_every_transfer_in_is_never_spending(detailed):
    assert suggest("TRANSFER_IN", detailed, GENERIC) == ("not_counted", None)


@pytest.mark.parametrize(
    "detailed",
    [
        "TRANSFER_OUT_ACCOUNT_TRANSFER",
        "TRANSFER_OUT_SAVINGS",
        "TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS",
        "TRANSFER_OUT_CRYPTO",
    ],
)
def test_transfers_out_to_the_readers_own_money_are_never_spending(detailed):
    assert suggest("TRANSFER_OUT", detailed, GENERIC) == ("not_counted", None)


def test_a_card_payment_is_never_spending():
    assert suggest("LOAN_PAYMENTS", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", GENERIC) == (
        "not_counted",
        None,
    )


@pytest.mark.parametrize(
    "detailed",
    [
        "LOAN_DISBURSEMENTS_MORTGAGE",
        "LOAN_DISBURSEMENTS_AUTO",
        "LOAN_DISBURSEMENTS_OTHER_DISBURSEMENT",
    ],
)
def test_every_loan_disbursement_is_never_spending(detailed):
    assert suggest("LOAN_DISBURSEMENTS", detailed, GENERIC) == ("not_counted", None)


@pytest.mark.parametrize(
    "detailed",
    [
        "INCOME_DIVIDENDS",
        "INCOME_INTEREST_EARNED",
        "INCOME_RETIREMENT_PENSION",
        "INCOME_TAX_REFUND",
        "INCOME_UNEMPLOYMENT",
        "INCOME_OTHER_INCOME",
        "INCOME_SOMETHING_NEW",
    ],
)
def test_income_that_is_not_pay_is_never_spending(detailed):
    assert suggest("INCOME", detailed, GENERIC) == ("not_counted", None)


@pytest.mark.parametrize("primary", ["TRANSFER_IN", "LOAN_DISBURSEMENTS"])
def test_a_never_spending_primary_without_a_detailed_code(primary):
    assert suggest(primary, None, GENERIC) == ("not_counted", None)


# --- pay ------------------------------------------------------------------------------------


@pytest.mark.parametrize("detailed", ["INCOME_SALARY", "INCOME_WAGES"])
def test_pay_in_both_vocabularies_is_take_home(detailed):
    assert suggest("INCOME", detailed, GENERIC) == ("take_home", None)


def test_pay_is_take_home_with_no_categories_at_all():
    assert suggest("INCOME", "INCOME_SALARY", []) == ("take_home", None)


def test_income_without_a_detailed_code_is_left_for_the_reader():
    # It may be pay or it may not; nothing says which.
    assert suggest("INCOME", None, GENERIC) == (None, None)


# --- left for the reader --------------------------------------------------------------------


@pytest.mark.parametrize(
    "detailed",
    [
        "TRANSFER_OUT_WITHDRAWAL",
        "TRANSFER_OUT_TRANSFER_OUT_FROM_APPS",
        "TRANSFER_OUT_WIRE",
        "TRANSFER_OUT_OTHER_TRANSFER_OUT",
    ],
)
def test_transfers_out_that_may_be_spending_are_left_for_the_reader(detailed):
    assert suggest("TRANSFER_OUT", detailed, GENERIC) == (None, None)


@pytest.mark.parametrize(("primary", "detailed"), [("OTHER", "OTHER_OTHER"), ("OTHER", None)])
def test_everything_under_other_is_left_for_the_reader(primary, detailed):
    # "Uncategorized" would match nothing anyway; OTHER is never matched to a category.
    assert suggest(primary, detailed, [(1, "Other"), *GENERIC]) == (None, None)


def test_an_unknown_primary_and_detailed_code_is_left_for_the_reader():
    assert suggest("SOMETHING_NEW", "SOMETHING_NEW_THING", GENERIC) == (None, None)


def test_nothing_at_all_is_left_for_the_reader():
    assert suggest(None, None, GENERIC) == (None, None)


def test_an_unknown_transfer_out_code_is_left_for_the_reader():
    assert suggest("TRANSFER_OUT", "TRANSFER_OUT_SOMETHING_NEW", GENERIC) == (None, None)


# --- keywords against a generic list --------------------------------------------------------


@pytest.mark.parametrize(
    ("primary", "detailed", "expected"),
    [
        ("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", 1),
        ("FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT", 1),
        ("FOOD_AND_DRINK", "FOOD_AND_DRINK_COFFEE", 1),
        ("TRANSPORTATION", "TRANSPORTATION_GAS", 2),
        ("TRANSPORTATION", "TRANSPORTATION_PUBLIC_TRANSIT", 2),
        ("TRAVEL", "TRAVEL_FLIGHTS", 6),
        ("RENT_AND_UTILITIES", "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY", 3),
        ("RENT_AND_UTILITIES", "RENT_AND_UTILITIES_RENT", 10),
        ("ENTERTAINMENT", "ENTERTAINMENT_MUSIC_AND_AUDIO", 7),
        ("GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_CLOTHING_AND_ACCESSORIES", 4),
        ("GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_PET_SUPPLIES", 12),
        ("HOME_IMPROVEMENT", "HOME_IMPROVEMENT_HARDWARE", 10),
        ("MEDICAL", "MEDICAL_PRIMARY_CARE", 5),
        ("MEDICAL", "MEDICAL_VETERINARY_SERVICES", 12),
        ("PERSONAL_CARE", "PERSONAL_CARE_HAIR_AND_BEAUTY", 5),
        ("PERSONAL_CARE", "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS", 5),
        ("GENERAL_SERVICES", "GENERAL_SERVICES_EDUCATION", 13),
        ("GENERAL_SERVICES", "GENERAL_SERVICES_CHILDCARE", 11),
        ("GENERAL_SERVICES", "GENERAL_SERVICES_INSURANCE", 3),
        ("GENERAL_SERVICES", "GENERAL_SERVICES_AUTOMOTIVE", 2),
        ("GENERAL_SERVICES", "GENERAL_SERVICES_POSTAGE_AND_SHIPPING", 3),
        ("GOVERNMENT_AND_NON_PROFIT", "GOVERNMENT_AND_NON_PROFIT_DONATIONS", 8),
        ("GOVERNMENT_AND_NON_PROFIT", "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT", 14),
        ("GOVERNMENT_AND_NON_PROFIT", "GOVERNMENT_AND_NON_PROFIT_GOVERNMENT_DEPARTMENTS", 9),
        ("BANK_FEES", "BANK_FEES_OVERDRAFT_FEES", 9),
        ("LOAN_PAYMENTS", "LOAN_PAYMENTS_MORTGAGE_PAYMENT", 10),
        ("LOAN_PAYMENTS", "LOAN_PAYMENTS_CAR_PAYMENT", 2),
        ("LOAN_PAYMENTS", "LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT", 13),
    ],
)
def test_keywords_against_a_generic_list(primary, detailed, expected):
    assert suggest(primary, detailed, GENERIC) == ("category", expected)


def test_a_loan_payment_with_no_loan_or_debt_category_is_left_for_the_reader():
    assert suggest("LOAN_PAYMENTS", "LOAN_PAYMENTS_PERSONAL_LOAN_PAYMENT", GENERIC) == (None, None)


def test_a_loan_payment_finds_a_debt_category():
    categories = [*GENERIC, (20, "Debt Payments")]
    assert suggest("LOAN_PAYMENTS", "LOAN_PAYMENTS_PERSONAL_LOAN_PAYMENT", categories) == (
        "category",
        20,
    )


# --- how a keyword matches ------------------------------------------------------------------


def test_a_keyword_matches_a_words_beginning():
    assert suggest("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", [(4, "Groceries")]) == (
        "category",
        4,
    )


def test_a_keyword_does_not_match_inside_a_word():
    assert suggest("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", [(4, "Ungrocery")]) == (
        None,
        None,
    )


def test_a_keyword_that_is_a_whole_word_of_a_two_word_name():
    assert suggest("FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT", [(5, "Dining Out")]) == (
        "category",
        5,
    )
    assert suggest("TRAVEL", "TRAVEL_LODGING", [(6, "Summer Vacation")]) == ("category", 6)


def test_a_keyword_matches_whatever_the_names_case_and_punctuation():
    assert suggest("BANK_FEES", "BANK_FEES_ATM_FEES", [(9, "BANK-FEES!")]) == ("category", 9)


def test_keywords_are_tried_in_order_before_categories():
    # "food" is FOOD_AND_DRINK's first keyword, so the category that holds it wins even though
    # "Dining" comes first in the reader's order.
    categories = [(5, "Dining"), (1, "Food")]
    assert suggest("FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT", categories) == ("category", 1)


def test_among_categories_for_one_keyword_the_first_in_order_wins():
    categories = [(5, "Dining Out"), (6, "Dining In")]
    assert suggest("FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT", categories) == ("category", 5)


def test_a_detailed_codes_own_keywords_come_before_its_primarys():
    # FOOD_AND_DRINK_GROCERIES tries "grocer" first; its primary would try "food" first.
    categories = [(1, "Food & Dining"), (4, "Groceries")]
    assert suggest("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", categories) == ("category", 4)
    assert suggest("FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT", categories) == ("category", 1)


def test_a_detailed_code_with_its_own_keywords_does_not_use_its_primarys():
    # PET_SUPPLIES says pet, shopping; its primary's "general" or "misc" are not tried.
    assert suggest("GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_PET_SUPPLIES", [(1, "Misc")]) == (
        None,
        None,
    )


def test_an_unknown_detailed_code_under_a_known_primary_uses_the_primarys_keywords():
    assert suggest("TRAVEL", "TRAVEL_SOMETHING_NEW", GENERIC) == ("category", 6)


def test_a_missing_primary_leaves_only_what_the_detailed_code_says_itself():
    # A detailed code the table names keeps its answer; one it does not name has no primary
    # to fall back on, and is left for the reader.
    assert suggest(None, "INCOME_SALARY", GENERIC) == ("take_home", None)
    assert suggest(None, "TRANSFER_IN_DEPOSIT", GENERIC) == ("not_counted", None)
    assert suggest(None, "FOOD_AND_DRINK_GROCERIES", GENERIC) == ("category", 1)
    assert suggest(None, "TRAVEL_FLIGHTS", GENERIC) == (None, None)


def test_a_primary_alone_uses_its_keywords():
    assert suggest("TRAVEL", None, GENERIC) == ("category", 6)


def test_no_category_matching():
    assert suggest("TRAVEL", "TRAVEL_FLIGHTS", [(1, "Groceries"), (2, "Dining")]) == (None, None)


def test_no_categories_at_all():
    assert suggest("TRAVEL", "TRAVEL_FLIGHTS", []) == (None, None)


def test_only_the_categories_given_are_ever_offered():
    # The caller passes the reader's active categories; a name it leaves out (a retired
    # "Travel", say) is never returned, whatever would have matched it.
    active = [(1, "Groceries"), (2, "Dining")]
    for primary, detailed in [
        ("TRAVEL", "TRAVEL_FLIGHTS"),
        ("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES"),
        ("ENTERTAINMENT", "ENTERTAINMENT_CASINOS_AND_GAMBLING"),
    ]:
        target, category_id = suggest(primary, detailed, active)
        assert category_id in (None, 1, 2)


def test_an_empty_or_punctuation_name_matches_nothing():
    assert suggest("TRAVEL", "TRAVEL_FLIGHTS", [(1, ""), (2, "& / -")]) == (None, None)


# --- the table itself -----------------------------------------------------------------------


def test_the_keyword_table_is_the_specs_in_its_order():
    assert KEYWORDS["FOOD_AND_DRINK"] == ("food", "dining", "restaurant", "grocer", "eat")
    assert KEYWORDS["FOOD_AND_DRINK_GROCERIES"] == ("grocer", "food", "dining")
    assert KEYWORDS["TRANSPORTATION"] == ("auto", "transport", "car", "gas", "transit", "commut")
    assert KEYWORDS["LOAN_PAYMENTS"] == ("loan", "debt")
    assert len(KEYWORDS) == 27


def test_every_keyword_is_already_normalised():
    from app.services.connections.placing import normalise

    for words in KEYWORDS.values():
        for word in words:
            assert normalise(word) == word and " " not in word


# --- category_words -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("primary", "detailed", "expected"),
    [
        (
            "FOOD_AND_DRINK",
            "FOOD_AND_DRINK_GROCERIES",
            ("Food and drink", "Food and drink · Groceries"),
        ),
        (
            "RENT_AND_UTILITIES",
            "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY",
            ("Rent and utilities", "Rent and utilities · Gas and electricity"),
        ),
        ("INCOME", "INCOME_WAGES", ("Income", "Income · Wages")),
        ("OTHER", "OTHER_OTHER", ("Other", "Other · Other")),
        # A code the table does not know is still put in words.
        ("SOMETHING_NEW", "SOMETHING_NEW_THING", ("Something new", "Something new · Thing")),
        # A detailed code that does not start with its primary keeps its whole self.
        ("TRAVEL", "FOOD_AND_DRINK_COFFEE", ("Travel", "Travel · Food and drink coffee")),
        # A missing detailed code is its primary alone.
        ("TRAVEL", None, ("Travel", "Travel")),
        # A missing primary is "Other".
        (None, "TRAVEL_FLIGHTS", ("Other", "Other · Travel flights")),
        (None, None, ("Other", "Other")),
        # A detailed code equal to its primary says it once.
        ("TRAVEL", "TRAVEL", ("Travel", "Travel")),
    ],
)
def test_category_words(primary, detailed, expected):
    assert category_words(primary, detailed) == expected


# --- short keywords match whole words -------------------------------------------------------


@pytest.mark.parametrize(
    ("primary", "detailed", "name"),
    [
        ("TRANSPORTATION", "TRANSPORTATION_PARKING", "Personal Care"),
        ("TRANSPORTATION", "TRANSPORTATION_PARKING", "Gift Cards"),
        ("ENTERTAINMENT", "ENTERTAINMENT_MUSIC_AND_AUDIO", "Emergency Fund"),
        ("GOVERNMENT_AND_NON_PROFIT", "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT", "Taxi"),
        ("MEDICAL", "MEDICAL_VETERINARY_SERVICES", "Veterans"),
        ("GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_PET_SUPPLIES", "Petrol"),
        ("BANK_FEES", "BANK_FEES_ATM_FEES", "Feed"),
    ],
)
def test_a_short_keyword_does_not_match_a_longer_word(primary, detailed, name):
    assert suggest(primary, detailed, [(1, name)]) == (None, None)


@pytest.mark.parametrize(
    ("primary", "detailed", "name"),
    [
        ("TRANSPORTATION", "TRANSPORTATION_PARKING", "Car"),
        ("TRANSPORTATION", "TRANSPORTATION_PARKING", "Cars"),
        ("TRANSPORTATION", "TRANSPORTATION_GAS", "Gas"),
        ("TRANSPORTATION", "TRANSPORTATION_GAS", "Gases"),
        ("GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_PET_SUPPLIES", "Pets"),
        ("GENERAL_SERVICES", "GENERAL_SERVICES_CHILDCARE", "Kids"),
        ("BANK_FEES", "BANK_FEES_ATM_FEES", "Fees"),
        ("GOVERNMENT_AND_NON_PROFIT", "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT", "Taxes"),
        ("GOVERNMENT_AND_NON_PROFIT", "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT", "Tax"),
        ("PERSONAL_CARE", "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS", "Gym membership"),
        ("FOOD_AND_DRINK", "FOOD_AND_DRINK_RESTAURANT", "Eat out"),
        ("ENTERTAINMENT", "ENTERTAINMENT_MUSIC_AND_AUDIO", "Fun money"),
    ],
)
def test_a_short_keyword_matches_its_word_and_plain_plurals(primary, detailed, name):
    assert suggest(primary, detailed, [(1, name)]) == ("category", 1)


@pytest.mark.parametrize(
    ("primary", "detailed", "name"),
    [
        ("RENT_AND_UTILITIES", "RENT_AND_UTILITIES_RENT", "Rental"),
        ("FOOD_AND_DRINK", "FOOD_AND_DRINK_GROCERIES", "Groceries"),
        ("GENERAL_MERCHANDISE", "GENERAL_MERCHANDISE_OTHER_GENERAL_MERCHANDISE", "Miscellaneous"),
        ("RENT_AND_UTILITIES", "RENT_AND_UTILITIES_WATER", "Utilities"),
        ("TRANSPORTATION", "TRANSPORTATION_PUBLIC_TRANSIT", "Commuting"),
    ],
)
def test_a_keyword_of_four_letters_or_more_still_matches_a_words_beginning(primary, detailed, name):
    assert suggest(primary, detailed, [(1, name)]) == ("category", 1)


def test_with_no_auto_category_transport_skips_a_care_category():
    categories = [(1, "Personal Care"), (2, "Cars & Gas")]
    assert suggest("TRANSPORTATION", "TRANSPORTATION_GAS", categories) == ("category", 2)
