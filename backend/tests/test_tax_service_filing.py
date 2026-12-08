"""The engine options the filing-status comparison needs (2026-12-07 filing-status spec §7):
the deduction mode with the two fields that report it, and the SALT cap's yearly steps.

Invented, deliberately round figures throughout. The golden years are only ever compared
with THEMSELVES (a forced `best` against the default call), so no expected value here is
derived from them.
"""

from dataclasses import fields
from decimal import Decimal

import pytest

from app.services.tax_service import (
    DEDUCTION_BEST,
    DEDUCTION_ITEMIZED,
    DEDUCTION_MISSING_WARNING,
    DEDUCTION_MODES,
    DEDUCTION_STANDARD,
    TaxBreakdown,
    compute_breakdown,
)
from app.tax_keys import MARRIED_SEPARATE
from tests.test_tax_service import YEAR_BRACKETS, YEAR_INPUTS, YEARS

D = Decimal
YEAR = 2026

# Flat tables, so the federal line reads off ONE product: 10% of (wages - deduction - §199A).
FLAT = {
    "federal": [(D("0.10"), D("0"))],
    "state": [(D("0.05"), D("0"))],
    "medicare": [(D("0.0145"), D("0"))],
    "social_security": [(D("0.062"), D("0"))],
    "disability": [(D("0.01"), D("0"))],
    "capital_gains": [(D("0"), D("0"))],
}
# 90000 of W-2 wages (a 90000 salary, all 24 checks) and a 15000 standard deduction.
WAGES = {
    "annual_salary": D("90000"),
    "pay_periods": D("24"),
    "standard_deduction": D("15000"),
    "state_standard_deduction": D("5000"),
    "state_exemption_credits": D("0"),
}
# 20000 itemized: 9000 of SALT (under every year's cap) and 11000 of gifts.
ITEMIZING = WAGES | {"itemized_salt": D("9000"), "itemized_donations": D("11000")}


def test_standard_forces_the_standard_deduction_even_when_itemizing_is_larger():
    breakdown = compute_breakdown(YEAR, ITEMIZING, FLAT, deduction=DEDUCTION_STANDARD)
    assert breakdown.federal.tax == D("7500")  # 10% x (90000 - 15000)
    assert breakdown.deduction_method == DEDUCTION_STANDARD
    assert breakdown.deduction_amount == D("15000")


def test_itemized_forces_the_itemized_deduction_even_when_it_is_smaller():
    small = WAGES | {"itemized_salt": D("4000")}
    breakdown = compute_breakdown(YEAR, small, FLAT, deduction=DEDUCTION_ITEMIZED)
    assert breakdown.federal.tax == D("8600")  # 10% x (90000 - 4000)
    assert breakdown.deduction_method == DEDUCTION_ITEMIZED
    assert breakdown.deduction_amount == D("4000")


def test_best_takes_the_larger_and_says_which():
    itemizes = compute_breakdown(YEAR, ITEMIZING, FLAT)
    assert itemizes.federal.tax == D("7000")  # 10% x (90000 - 20000)
    assert itemizes.deduction_method == DEDUCTION_ITEMIZED
    assert itemizes.deduction_amount == D("20000")
    standard_wins = compute_breakdown(YEAR, WAGES | {"itemized_salt": D("4000")}, FLAT)
    assert standard_wins.deduction_method == DEDUCTION_STANDARD
    assert standard_wins.deduction_amount == D("15000")


def test_a_tie_reads_standard_as_max_always_resolved_it():
    tie = compute_breakdown(YEAR, WAGES | {"itemized_donations": D("15000")}, FLAT)
    assert tie.deduction_method == DEDUCTION_STANDARD
    assert tie.deduction_amount == D("15000")
    assert tie.federal.tax == D("7500")


@pytest.mark.parametrize(
    ("deduction", "expected_tax", "expected_amount"),
    [
        (DEDUCTION_STANDARD, "7400", "15000"),  # 10% x (90000 - 15000 - 1000)
        (DEDUCTION_ITEMIZED, "6900", "20000"),  # 10% x (90000 - 20000 - 1000)
        (DEDUCTION_BEST, "6900", "20000"),
    ],
)
def test_sec199a_rides_on_top_of_every_mode_and_stays_out_of_the_amount(
    deduction, expected_tax, expected_amount
):
    inputs = ITEMIZING | {"itemized_sec199a_div": D("1000")}
    breakdown = compute_breakdown(YEAR, inputs, FLAT, deduction=deduction)
    assert breakdown.federal.tax == D(expected_tax)
    assert breakdown.deduction_amount == D(expected_amount)


def test_an_unknown_mode_raises():
    with pytest.raises(ValueError, match="must be one of best, standard, itemized; got 'cheapest'"):
        compute_breakdown(YEAR, WAGES, FLAT, deduction="cheapest")


def test_a_forced_mode_moves_nothing_but_the_deduction():
    """The comparison runs every separate return under both forced modes, so the
    missing-deduction headline must not depend on which one ran."""
    nothing = {key: value for key, value in WAGES.items() if key != "standard_deduction"}
    for deduction in DEDUCTION_MODES:
        breakdown = compute_breakdown(
            YEAR, nothing, FLAT, filing_status=MARRIED_SEPARATE, deduction=deduction
        )
        assert breakdown.deduction_amount == 0
        assert breakdown.federal.tax == D("9000")  # 10% of 90000, nothing deducted
        assert DEDUCTION_MISSING_WARNING.format(year=YEAR) in breakdown.warnings


@pytest.mark.parametrize("year", YEARS)
def test_best_is_the_default_call_byte_for_byte(year):
    """Spec §7.1: the default path is byte-identical. Whole-object equality — the two new
    fields included — against the same golden year computed without the keyword."""
    default = compute_breakdown(year, YEAR_INPUTS[year], YEAR_BRACKETS[year])
    forced = compute_breakdown(
        year, YEAR_INPUTS[year], YEAR_BRACKETS[year], deduction=DEDUCTION_BEST
    )
    assert forced == default


def test_the_new_fields_are_defaulted():
    """A breakdown built anywhere but `compute_breakdown` needs no change (spec §7.2)."""
    defaults = {field.name: field.default for field in fields(TaxBreakdown)}
    assert defaults["deduction_method"] == DEDUCTION_STANDARD
    assert defaults["deduction_amount"] == 0
