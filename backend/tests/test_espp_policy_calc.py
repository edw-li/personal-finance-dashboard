"""The ESPP plan's rules as the dashboard checks them (2026-12-06 policy-conformance spec).

Pure functions only: no database, no clock. Every figure is invented (the repo is public).
The usual cast is an offering whose first trading day was Tue Sep 3, 2030 at a 40.00
subscription price, purchases on the last trading day of February and August, and the 15 %
plan discount. Weekdays the tests rely on: 2030-08-30 Fri, 2030-09-03 Tue, 2031-02-28 Fri,
2031-03-03 Mon, 2031-08-29 Fri, 2031-08-31 Sun, 2031-09-01 Mon (Labor Day), 2031-09-02 Tue,
2031-12-08 Mon, 2032-02-27 Fri, 2032-03-01 Mon, 2032-08-31 Tue.
"""

from datetime import date
from decimal import Decimal

import pytest

from app.services import espp_calc as calc

D = Decimal


# --- rule H: the first qualifying day (spec §2) ---


def test_anniversary_moves_feb_29_to_feb_28_in_a_non_leap_year():
    assert calc.anniversary(date(2030, 9, 3), 2) == date(2032, 9, 3)
    assert calc.anniversary(date(2032, 2, 29), 1) == date(2033, 2, 28)
    assert calc.anniversary(date(2032, 2, 29), 4) == date(2036, 2, 29)  # a leap year keeps it


@pytest.mark.parametrize(
    ("purchase", "grant", "first_day"),
    [
        # max(2032-09-03, 2032-08-29) + 1 day: the grant's 2nd anniversary binds.
        (date(2031, 8, 29), date(2030, 9, 3), date(2032, 9, 4)),
        # max(2032-09-03, 2033-02-27) + 1 day: the purchase's 1st anniversary binds.
        (date(2032, 2, 27), date(2030, 9, 3), date(2033, 2, 28)),
        # A Feb 29 purchase: max(2033-09-02, 2033-02-28) + 1 day.
        (date(2032, 2, 29), date(2031, 9, 2), date(2033, 9, 3)),
        # A Feb 29 purchase from an older grant: max(2032-03-01, 2033-02-28) + 1 day.
        (date(2032, 2, 29), date(2030, 3, 1), date(2033, 3, 1)),
    ],
)
def test_first_qualifying_day_is_the_later_anniversary_plus_one_day(purchase, grant, first_day):
    assert calc.first_qualifying_day(purchase, grant) == first_day


# --- rule A, spec §3: coverage keys on the PURCHASE date ---

FIRST = calc.OfferingInfo(offering_start=date(2030, 9, 3), subscription_price=D("40.00"))
RESET = calc.OfferingInfo(offering_start=date(2031, 3, 3), subscription_price=D("30.00"))


def test_covering_offering_is_the_latest_start_on_or_before_the_purchase():
    offerings = [RESET, FIRST]  # input order does not matter
    assert calc.covering_offering(offerings, date(2030, 8, 30)) is None  # before both
    assert calc.covering_offering(offerings, date(2031, 2, 28)) == FIRST
    assert calc.covering_offering(offerings, date(2031, 3, 3)) == RESET  # on its start: <=
    assert calc.covering_offering(offerings, date(2031, 8, 29)) == RESET


def test_plan_year_rows_prices_each_purchase_from_the_offering_covering_its_purchase_date():
    # The derived rows START on the 1st (Sep 1, 2030 and Mar 1, 2031): days before each
    # offering's first trading day. Keyed on the start, the first row had no offering and
    # the second wore the old price. Keyed on the purchase, Feb 28 is covered by the Sep 3
    # offering and Aug 29 by the Mar 3 reset.
    rows, _ = calc.plan_year_rows(2031, [], [FIRST, RESET], None, None)
    assert [(r.period_end, r.subscription_price, r.offering_start) for r in rows] == [
        (date(2031, 2, 28), D("40.00"), date(2030, 9, 3)),
        (date(2031, 8, 29), D("30.00"), date(2031, 3, 3)),
    ]


# --- the stored closes, and the words a warning prints ---


def test_employer_closes_look_up_a_day_and_the_first_close_on_or_after_it():
    closes = calc.EmployerCloses(
        [
            (date(2031, 3, 3), D("31.2000")),  # Mon; Sat Mar 1 and Sun Mar 2 have none
            (date(2031, 3, 4), D("31.5000")),
            (date(2031, 3, 5), D("0.0000")),  # only a hand edit stores this: it prices nothing
        ]
    )
    assert (closes.oldest_day, closes.newest_day) == (date(2031, 3, 3), date(2031, 3, 4))
    assert closes.close_on(date(2031, 3, 4)) == D("31.5000")
    assert closes.close_on(date(2031, 3, 1)) is None
    assert closes.close_on(date(2031, 3, 5)) is None
    assert closes.first_close_on_or_after(date(2031, 3, 1)) == (date(2031, 3, 3), D("31.2000"))
    assert closes.first_close_on_or_after(date(2031, 3, 4)) == (date(2031, 3, 4), D("31.5000"))


def test_employer_closes_search_at_most_ten_days_ahead():
    closes = calc.EmployerCloses([(date(2031, 3, 12), D("33.0000"))])
    # Mar 2 + 10 days = Mar 12: found. Mar 1 + 10 days = Mar 11: not.
    assert closes.first_close_on_or_after(date(2031, 3, 2)) == (date(2031, 3, 12), D("33.0000"))
    assert closes.first_close_on_or_after(date(2031, 3, 1)) is None
    empty = calc.EmployerCloses()
    assert (empty.oldest_day, empty.newest_day) == (None, None)
    assert empty.first_close_on_or_after(date(2031, 3, 12)) is None


def test_price_text_prints_cents_unless_the_value_needs_more_places():
    assert calc.price_text(D("52.3000")) == "$52.30"
    assert calc.price_text(D("1234.5")) == "$1,234.50"
    assert calc.price_text(D("7.65375")) == "$7.65375"  # a split-adjusted price keeps its places


def test_pct_text_prints_a_rate_without_trailing_zeros():
    assert calc.pct_text(D("0.080000000")) == "8%"
    assert calc.pct_text(D("0.125")) == "12.5%"
    assert calc.pct_text(D("0.10")) == "10%"


def test_first_trading_day_estimate_skips_weekends_new_years_day_and_labor_day():
    assert calc.first_trading_day_estimate(2031, 9) == date(2031, 9, 2)  # Mon Sep 1: Labor Day
    assert calc.first_trading_day_estimate(2030, 9) == date(2030, 9, 3)  # Sun 1, Labor Day Mon 2
    assert calc.first_trading_day_estimate(2031, 3) == date(2031, 3, 3)  # Sat 1, Sun 2
    assert calc.first_trading_day_estimate(2033, 3) == date(2033, 3, 1)  # a Tuesday
    assert calc.first_trading_day_estimate(2031, 1) == date(2031, 1, 2)  # Wed Jan 1: New Year's
    assert calc.first_of_next_month(date(2031, 8, 29)) == date(2031, 9, 1)
    assert calc.first_of_next_month(date(2031, 12, 15)) == date(2032, 1, 1)
