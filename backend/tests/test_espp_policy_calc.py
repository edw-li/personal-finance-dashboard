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
