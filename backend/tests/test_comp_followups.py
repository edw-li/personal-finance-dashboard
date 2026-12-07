"""comp_followups.eligible_pay (2026-12-06 spec §5.4): the salary each paycheck in an ESPP window
paid, summed — semi-monthly payroll on its real paydays (`business_days.semi_monthly_paydays`,
the pace strip's and the calendar's dates), any other cadence prorated by day.

Invented figures throughout (the repository is public)."""

from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from app.services.comp_followups import eligible_pay


def profile(effective, salary, periods=24):
    return SimpleNamespace(
        effective_date=effective, annual_salary=Decimal(salary), pay_periods_per_year=periods
    )


def test_eligible_pay_sums_real_paydays_with_the_raise_from_its_effective_date():
    # Sep 1 2026 – Feb 26 2027 holds 12 semi-monthly paydays: Sep 15, Sep 30, Oct 15, Oct 30,
    # Nov 13 (the 15th is a Sunday), Nov 30, Dec 15, Dec 31, Jan 15, Jan 29, Feb 12 and Feb 26
    # (the month-end payday, moved back from Sunday the 28th). Sep–Nov at 120000, Dec–Feb at
    # 132000: (6 x 120000 + 6 x 132000) / 24 = 1512000 / 24 = 63000.00
    got = eligible_pay(
        date(2026, 9, 1),
        date(2027, 2, 26),
        new_base=Decimal("132000"),
        effective=date(2026, 12, 1),
        current_base=Decimal("120000"),
        profiles=[profile(date(2026, 1, 1), "120000")],
    )
    assert got == Decimal("63000.00")


def test_eligible_pay_reads_older_profiles_before_the_raise():
    # A Jan 1 profile at 96000 and a Mar 1 one at 120000; the raise to 132000 is effective Jun 1.
    # Over Jan 1 – Jun 30 2026: Jan 15, Jan 30, Feb 13, Feb 27 = 4 checks at 96000; Mar 13, Mar
    # 31, Apr 15, Apr 30, May 15, May 29 = 6 at 120000; Jun 15 and Jun 30 = 2 at 132000:
    # (4 x 96000 + 6 x 120000 + 2 x 132000) / 24 = 1368000 / 24 = 57000.00
    got = eligible_pay(
        date(2026, 1, 1),
        date(2026, 6, 30),
        new_base=Decimal("132000"),
        effective=date(2026, 6, 1),
        current_base=Decimal("120000"),
        # Out of order on purpose: the profiles are read by effective date.
        profiles=[profile(date(2026, 3, 1), "120000"), profile(date(2026, 1, 1), "96000")],
    )
    assert got == Decimal("57000.00")


def test_a_later_profile_supersedes_the_raise_from_its_own_date():
    # A raise to 150000 from Mar 1 2030, then a later stored raise to 165000 from Dec 1 2030:
    # the timeline, not this review, says what the later paychecks paid. Over Sep 1 2030 – Feb
    # 28 2031: Sep 13, Sep 30, Oct 15, Oct 31, Nov 15, Nov 29 at 150000; Dec 13, Dec 31, Jan 15,
    # Jan 31, Feb 14, Feb 28 at 165000: (6 x 150000 + 6 x 165000) / 24 = 1890000 / 24 = 78750.00
    # (the review's new base alone would say 12 x 150000 / 24 = 75000.00).
    got = eligible_pay(
        date(2030, 9, 1),
        date(2031, 2, 28),
        new_base=Decimal("150000"),
        effective=date(2030, 3, 1),
        current_base=Decimal("140000"),
        profiles=[
            profile(date(2030, 1, 1), "140000"),
            profile(date(2030, 3, 1), "150000"),
            profile(date(2030, 12, 1), "165000"),
        ],
    )
    assert got == Decimal("78750.00")


def test_a_profile_on_the_raise_date_itself_does_not_override_the_raise():
    # A stored profile dated the raise's own day is the raise (or a stale copy of it): the
    # review's new base pays. Jan 15 – Feb 26 2027 holds Jan 15, Jan 29, Feb 12 and Feb 26:
    # 4 x 132000 / 24 = 22000.00
    got = eligible_pay(
        date(2027, 1, 15),
        date(2027, 2, 26),
        new_base=Decimal("132000"),
        effective=date(2027, 1, 1),
        current_base=Decimal("120000"),
        profiles=[profile(date(2026, 1, 1), "120000"), profile(date(2027, 1, 1), "125000")],
    )
    assert got == Decimal("22000.00")


def test_without_a_profile_the_review_s_own_current_base_pays_before_the_raise():
    # Jan 1 – Mar 31 2027: Jan 15 and Jan 29 at 100000, then Feb 12, Feb 26, Mar 15 and Mar 31
    # at 110000: (2 x 100000 + 4 x 110000) / 24 = 640000 / 24 = 26666.666… -> 26666.67
    got = eligible_pay(
        date(2027, 1, 1),
        date(2027, 3, 31),
        new_base=Decimal("110000"),
        effective=date(2027, 2, 1),
        current_base=Decimal("100000"),
        profiles=[],
    )
    assert got == Decimal("26666.67")


def test_a_payday_on_either_edge_of_the_window_counts():
    # Jan 15 – Jan 29 2027 holds exactly its two paydays: 2 x 90000 / 24 = 7500.00
    got = eligible_pay(
        date(2027, 1, 15),
        date(2027, 1, 29),
        new_base=Decimal("90000"),
        effective=date(2026, 12, 1),
        current_base=Decimal("80000"),
        profiles=[profile(date(2026, 1, 1), "80000")],
    )
    assert got == Decimal("7500.00")


def test_non_semi_monthly_cadence_prorates_by_day():
    # 26 periods: salary x days / 365 over Jan 1 – Jan 31 2027 (31 days) at 73000 = 6200.00
    got = eligible_pay(
        date(2027, 1, 1),
        date(2027, 1, 31),
        new_base=Decimal("73000"),
        effective=date(2026, 12, 1),
        current_base=Decimal("70000"),
        profiles=[profile(date(2026, 1, 1), "70000", periods=26)],
    )
    assert got == Decimal("6200.00")


def test_the_prorate_is_piecewise_across_the_raise():
    # Nov 16 – Dec 15 2026 at 26 periods: Nov 16–30 (15 days) at 70000, Dec 1–15 (15 days) at
    # 73000: (15 x 70000 + 15 x 73000) / 365 = 2145000 / 365 = 5876.7123… -> 5876.71
    got = eligible_pay(
        date(2026, 11, 16),
        date(2026, 12, 15),
        new_base=Decimal("73000"),
        effective=date(2026, 12, 1),
        current_base=Decimal("70000"),
        profiles=[profile(date(2026, 1, 1), "70000", periods=26)],
    )
    assert got == Decimal("5876.71")
