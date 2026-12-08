"""The marriage rules (2026-12-07 filing-status spec §4-§5): marital status on Dec 31 decides
the whole year, the marriage date is the evidence, and with no date on file the year's stored
status is believed. Pure functions, so there is no database here."""

from datetime import date

import pytest

from app.services.filing_status import (
    MARRIED_BASIS_DATE,
    MARRIED_BASIS_STATUS,
    default_status_for_new_year,
    married_at_year_end,
    unavailable_reason,
)
from app.tax_keys import FILING_STATUSES, MARRIED_JOINT, MARRIED_SEPARATE, SINGLE

# An invented wedding day, mid-year, so that both sides of it are easy to name.
WEDDING = date(2025, 6, 14)


def test_the_marriage_date_decides_whatever_the_status_says():
    assert married_at_year_end(2025, WEDDING, SINGLE) == (True, MARRIED_BASIS_DATE)
    assert married_at_year_end(2030, WEDDING, SINGLE) == (True, MARRIED_BASIS_DATE)
    assert married_at_year_end(2024, WEDDING, MARRIED_JOINT) == (False, MARRIED_BASIS_DATE)


def test_new_years_eve_counts_and_new_years_day_does_not():
    assert married_at_year_end(2025, date(2025, 12, 31), SINGLE) == (True, MARRIED_BASIS_DATE)
    assert married_at_year_end(2025, date(2026, 1, 1), MARRIED_JOINT) == (False, MARRIED_BASIS_DATE)


@pytest.mark.parametrize(
    ("status", "married"),
    [(SINGLE, False), (MARRIED_JOINT, True), (MARRIED_SEPARATE, True)],
)
def test_without_a_date_the_stored_status_is_believed(status, married):
    assert married_at_year_end(2025, None, status) == (married, MARRIED_BASIS_STATUS)


def test_a_married_year_refuses_single_and_says_why():
    assert unavailable_reason(2025, WEDDING, SINGLE) == (
        "Single isn't available for 2025: you were married on Dec 31 (marriage date June 14, 2025)."
    )
    assert unavailable_reason(2025, WEDDING, MARRIED_JOINT) is None
    assert unavailable_reason(2025, WEDDING, MARRIED_SEPARATE) is None


def test_a_year_before_the_wedding_refuses_both_married_statuses():
    assert unavailable_reason(2024, WEDDING, SINGLE) is None
    assert unavailable_reason(2024, WEDDING, MARRIED_JOINT) == (
        "Married filing jointly isn't available for 2024: your marriage date, "
        "June 14, 2025, is after this year ended."
    )
    assert unavailable_reason(2024, WEDDING, MARRIED_SEPARATE) == (
        "Married filing separately isn't available for 2024: your marriage date, "
        "June 14, 2025, is after this year ended."
    )


def test_the_reasons_spell_the_boundary_days_out_in_full():
    assert unavailable_reason(2025, date(2026, 1, 1), MARRIED_JOINT) == (
        "Married filing jointly isn't available for 2025: your marriage date, "
        "January 1, 2026, is after this year ended."
    )
    assert unavailable_reason(2025, date(2025, 12, 31), SINGLE) == (
        "Single isn't available for 2025: you were married on Dec 31 "
        "(marriage date December 31, 2025)."
    )


@pytest.mark.parametrize("status", FILING_STATUSES)
def test_without_a_date_nothing_is_refused(status):
    assert unavailable_reason(2025, None, status) is None


@pytest.mark.parametrize(
    ("year", "marriage_date", "expected"),
    [
        (2025, WEDDING, MARRIED_JOINT),
        (2030, WEDDING, MARRIED_JOINT),
        (2024, WEDDING, SINGLE),
        (2025, None, SINGLE),
    ],
)
def test_a_new_year_starts_married_joint_only_when_the_date_says_so(year, marriage_date, expected):
    assert default_status_for_new_year(year, marriage_date) == expected
