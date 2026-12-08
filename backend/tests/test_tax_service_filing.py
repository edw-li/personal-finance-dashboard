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
    materialize_household,
    salt_cap,
)
from app.tax_keys import MARRIED_JOINT, MARRIED_SEPARATE, SINGLE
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
def test_best_is_the_default_call(year):
    """Spec §7.1: `best` IS the default. Whole-object equality — the two new fields
    included — against the same golden year computed without the keyword. Both calls take
    the same path, so this cannot catch a change to that path: the real guard is the goldens
    (`test_golden_<year>` in test_tax_service.py), whose expected values stay untouched."""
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


# --------------------------------------------------------------------------------------
# The SALT cap's yearly steps (spec §7.3)
# --------------------------------------------------------------------------------------

# Past every threshold's phase-down: nothing is left but the floor.
FAR_ABOVE = D("10000000")


@pytest.mark.parametrize(
    ("year", "cap", "threshold"),
    [
        (2023, "10000", None),
        (2024, "10000", None),
        (2025, "40000", "500000"),
        (2026, "40400", "505000"),
        # 101% of the year before, compounded from 2026's pair and NOT rounded.
        (2027, "40804.00", "510050.00"),
        (2028, "41212.0400", "515150.5000"),
        (2029, "41624.160400", "520302.005000"),
        (2030, "10000", None),
        (2031, "10000", None),
    ],
)
def test_salt_cap_steps_by_year(year, cap, threshold):
    assert salt_cap(year, SINGLE, D("0")) == D(cap)
    # A joint return shares the single figures — it is not 2x single.
    assert salt_cap(year, MARRIED_JOINT, D("0")) == D(cap)
    if threshold is None:
        # No phase-down at any MAGI: the cap already sits at the floor.
        assert salt_cap(year, SINGLE, FAR_ABOVE) == D(cap)
        return
    # Strictly ">": MAGI AT the threshold keeps the whole cap; 1000 past it sheds 300.
    assert salt_cap(year, SINGLE, D(threshold)) == D(cap)
    assert salt_cap(year, SINGLE, D(threshold) + 1000) == D(cap) - 300
    assert salt_cap(year, SINGLE, FAR_ABOVE) == D("10000")


@pytest.mark.parametrize(
    ("year", "cap", "threshold"),
    [
        (2024, "5000", None),
        (2025, "20000", "250000"),
        (2026, "20200", "252500"),
        (2027, "20402", "255025"),
        (2028, "20606.02", "257575.25"),
        (2029, "20812.0802", "260151.0025"),
        (2030, "5000", None),
    ],
)
def test_mfs_takes_half_the_cap_phased_over_half_the_threshold(year, cap, threshold):
    """`cap` is half the year's cap and `threshold` half its threshold (§164(b)(6)(B),
    (7)(B)). The phase-down and the 10000 floor act on the FULL cap, which is halved last."""
    assert salt_cap(year, MARRIED_SEPARATE, D("0")) == D(cap)
    if threshold is None:
        assert salt_cap(year, MARRIED_SEPARATE, FAR_ABOVE) == D(cap)
        return
    assert salt_cap(year, MARRIED_SEPARATE, D(threshold)) == D(cap)
    # 1000 past the halved threshold sheds 30% x 1000 = 300 of the FULL cap: 150 of the half.
    assert salt_cap(year, MARRIED_SEPARATE, D(threshold) + 1000) == D(cap) - 150
    # Far past it the full cap sits at the 10000 floor, and half of that remains.
    assert salt_cap(year, MARRIED_SEPARATE, FAR_ABOVE) == D("5000")


@pytest.mark.parametrize(
    ("year", "magi", "cap"),
    [
        # ½ x (40000 - 30% x (300000 - 250000)) = ½ x 25000.
        (2025, "300000", "12500"),
        # ½ x (40400 - 30% x (300000 - 252500)) = ½ x 26150.
        (2026, "300000", "13075"),
        # ½ x max(40000 - 30% x 150000, 10000): the floor applies BEFORE the halving.
        (2025, "400000", "5000"),
        # At the halved threshold nothing is phased: ½ x 40000.
        (2025, "250000", "20000"),
        # No phase-down before 2025, at any MAGI: ½ x 10000.
        (2024, "10000000", "5000"),
    ],
)
def test_mfs_salt_cap_follows_the_irs_worksheet(year, magi, cap):
    """The 2025 Schedule A SALT worksheet's order: the full cap less 30% of MAGI over the
    threshold (halved for a separate return), never below 10000, and THEN half of it."""
    assert salt_cap(year, MARRIED_SEPARATE, D(magi)) == D(cap)


def test_the_steps_reach_the_itemized_total_and_the_engine():
    """Through `materialize_household` (at column scale, 4dp) and into the federal line."""
    salt = {"itemized_salt": D("50000")}
    assert materialize_household(2026, salt)["itemized_deduction"] == D("40400")
    assert materialize_household(2029, salt)["itemized_deduction"] == D("41624.1604")
    assert materialize_household(2030, salt)["itemized_deduction"] == D("10000")
    assert materialize_household(2026, salt, MARRIED_SEPARATE)["itemized_deduction"] == D("20200")
    capped = compute_breakdown(
        YEAR, WAGES | {"itemized_salt": D("45000")}, FLAT, deduction=DEDUCTION_ITEMIZED
    )
    assert capped.deduction_amount == D("40400")
