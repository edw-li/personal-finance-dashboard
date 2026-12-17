"""Suggestions: what each of Plaid's categories becomes in the reader's books (2026-12-17
spending from transactions spec §6.4), and Plaid's codes in words (§9.1).

Pure module — no DB, no HTTP, no clock. A suggestion is computed once, when the category list
first meets a detailed code, and is only ever a starting point: the reader sees it on the
Connections page and can change it, and it never overrides the reader's decision or a rule.

Four families, in the order they are tried:

- **Never spending**: money moving between the reader's own accounts, a card payment (either
  side), a loan paid out, and income that is not pay. Counting any of them would count money
  twice (spec §3.10).
- **Pay**: take-home, in both of Plaid's vocabularies (`INCOME_WAGES` in v1, `INCOME_SALARY`
  in v2).
- **Left for the reader**: a cash withdrawal, a payment app or a wire says nothing about what
  it bought, and OTHER says less.
- **Everything else**: the first of the reader's categories whose name holds one of the
  code's keywords as a word or a word's beginning, keywords tried in order, so "grocer" finds
  "Groceries" and not "Ungrocery". A keyword of three letters or fewer must be the whole word
  or it with a plain plural ("pet", "pets"): as a beginning it would find "Petrol", "Care" for
  "car", "Emergency Fund" for "fun" and "Taxi" for "tax".
"""

from collections.abc import Sequence

from app.services.connections.placing import normalise

# Keywords this long or shorter match whole words (and plain plurals) only.
SHORT_KEYWORD = 3

PAY = frozenset({"INCOME_SALARY", "INCOME_WAGES"})
# Every detailed code under these is never spending, whatever Plaid adds to them later.
NEVER_SPENDING_PRIMARIES = ("TRANSFER_IN", "LOAN_DISBURSEMENTS")
INCOME = "INCOME"
NEVER_SPENDING = frozenset(
    {
        "TRANSFER_OUT_ACCOUNT_TRANSFER",
        "TRANSFER_OUT_SAVINGS",
        "TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS",
        "TRANSFER_OUT_CRYPTO",
        "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT",
    }
)
LEFT_FOR_THE_READER = frozenset(
    {
        "TRANSFER_OUT_WITHDRAWAL",
        "TRANSFER_OUT_TRANSFER_OUT_FROM_APPS",
        "TRANSFER_OUT_WIRE",
        "TRANSFER_OUT_OTHER_TRANSFER_OUT",
    }
)
OTHER = "OTHER"

# The spec's table (§6.4), in its order: a primary code, or a detailed code that needs words of
# its own. Each keyword is already in `normalise`'s form and is matched against the start of
# each word of a category's name.
KEYWORDS: dict[str, tuple[str, ...]] = {
    "FOOD_AND_DRINK": ("food", "dining", "restaurant", "grocer", "eat"),
    "FOOD_AND_DRINK_GROCERIES": ("grocer", "food", "dining"),
    "TRANSPORTATION": ("auto", "transport", "car", "gas", "transit", "commut"),
    "TRAVEL": ("travel", "vacation", "trip"),
    "RENT_AND_UTILITIES": ("utilit", "bill", "housing", "home"),
    "RENT_AND_UTILITIES_RENT": ("rent", "housing", "home"),
    "ENTERTAINMENT": ("entertain", "fun", "leisure", "recreation"),
    "GENERAL_MERCHANDISE": ("shopping", "merchandise", "general", "misc"),
    "GENERAL_MERCHANDISE_PET_SUPPLIES": ("pet", "shopping"),
    "HOME_IMPROVEMENT": ("home", "housing", "house", "shopping"),
    "MEDICAL": ("health", "medical", "doctor"),
    "MEDICAL_VETERINARY_SERVICES": ("pet", "vet", "health"),
    "PERSONAL_CARE": ("personal", "care", "health"),
    "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS": ("fitness", "gym", "health", "personal"),
    "GENERAL_SERVICES": ("service", "business", "bill", "misc"),
    "GENERAL_SERVICES_EDUCATION": ("education", "school", "tuition", "kid"),
    "GENERAL_SERVICES_CHILDCARE": ("kid", "child", "family"),
    "GENERAL_SERVICES_INSURANCE": ("insurance", "bill", "financial"),
    "GENERAL_SERVICES_AUTOMOTIVE": ("auto", "car", "transport"),
    "GOVERNMENT_AND_NON_PROFIT": ("government", "fee", "tax", "bill"),
    "GOVERNMENT_AND_NON_PROFIT_DONATIONS": ("donation", "gift", "charit", "giving"),
    "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT": ("tax",),
    "BANK_FEES": ("fee", "charge", "bank", "financial"),
    "LOAN_PAYMENTS_MORTGAGE_PAYMENT": ("mortgage", "housing", "home"),
    "LOAN_PAYMENTS_CAR_PAYMENT": ("auto", "car", "loan", "transport"),
    "LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT": ("student", "education", "loan"),
    "LOAN_PAYMENTS": ("loan", "debt"),
}


def _family(primary: str | None, detailed: str | None) -> tuple[bool, str | None]:
    """(decided, target) for the three families that need no category: decided is False when
    the code is left to the keywords."""
    if detailed in PAY:
        return True, "take_home"
    code = detailed or ""
    if primary in NEVER_SPENDING_PRIMARIES or code.startswith(
        tuple(f"{p}_" for p in NEVER_SPENDING_PRIMARIES)
    ):
        return True, "not_counted"
    if code.startswith(f"{INCOME}_"):
        return True, "not_counted"
    if code in NEVER_SPENDING:
        return True, "not_counted"
    # Income without a detailed code may be pay or not: the reader says.
    if code in LEFT_FOR_THE_READER or primary in (OTHER, INCOME) or code.startswith(f"{OTHER}_"):
        return True, None
    return False, None


def _word_matches(keyword: str, word: str) -> bool:
    if len(keyword) <= SHORT_KEYWORD:
        return word in (keyword, f"{keyword}s", f"{keyword}es")
    return word.startswith(keyword)


def _matches(keyword: str, name: str) -> bool:
    return any(_word_matches(keyword, word) for word in normalise(name).split())


def suggest(
    pfc_primary: str | None,
    pfc_detailed: str | None,
    categories: Sequence[tuple[int, str]],
) -> tuple[str | None, int | None]:
    """(target, category_id) for a Plaid code; (None, None) leaves it for the reader.

    `categories` is the reader's ACTIVE categories in their order, as (id, name): a retired
    category is never suggested, because the caller leaves it out."""
    decided, target = _family(pfc_primary, pfc_detailed)
    if decided:
        return target, None
    keywords = KEYWORDS.get(pfc_detailed or "") or KEYWORDS.get(pfc_primary or "") or ()
    for keyword in keywords:
        for category_id, name in categories:
            if _matches(keyword, name):
                return "category", category_id
    return None, None


def _words(code: str) -> str:
    """ "GAS_AND_ELECTRICITY" as "Gas and electricity"."""
    return code.replace("_", " ").strip().capitalize()


def category_words(pfc_primary: str | None, pfc_detailed: str | None) -> tuple[str, str]:
    """(primary_label, label) for the Connections page (§9.1): "Food and drink" and "Food and
    drink · Groceries". A detailed code that does not start with its primary keeps its whole
    self in words; a missing primary is "Other"; a missing detailed code is the primary alone."""
    primary_label = _words(pfc_primary) if pfc_primary else "Other"
    if not pfc_detailed:
        return primary_label, primary_label
    rest = pfc_detailed
    if pfc_primary and pfc_detailed.startswith(f"{pfc_primary}_"):
        rest = pfc_detailed[len(pfc_primary) + 1 :]
    elif pfc_detailed == pfc_primary:
        return primary_label, primary_label
    return primary_label, f"{primary_label} · {_words(rest)}"
