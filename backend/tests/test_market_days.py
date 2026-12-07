"""The stock market's calendar (services/market_days): NYSE full-day closures. Every date
is the exchange's published calendar."""

from datetime import date

import pytest

from app.services import market_days


@pytest.mark.parametrize(
    "easter",
    [
        date(2024, 3, 31),
        date(2025, 4, 20),
        date(2026, 4, 5),
        date(2027, 3, 28),
        date(2031, 4, 13),
        date(2032, 3, 28),
        date(2038, 4, 25),  # the latest a Gregorian Easter falls
        date(2285, 3, 22),  # the earliest
    ],
)
def test_easter_sunday(easter):
    assert market_days.easter_sunday(easter.year) == easter


def test_the_2026_and_2027_closures_are_the_exchanges():
    assert market_days.nyse_holidays(2026) == {
        date(2026, 1, 1),
        date(2026, 1, 19),
        date(2026, 2, 16),
        date(2026, 4, 3),  # Good Friday
        date(2026, 5, 25),
        date(2026, 6, 19),
        date(2026, 7, 3),  # Independence Day falls on a Saturday
        date(2026, 9, 7),
        date(2026, 11, 26),
        date(2026, 12, 25),
    }
    assert market_days.nyse_holidays(2027) == {
        date(2027, 1, 1),
        date(2027, 1, 18),
        date(2027, 2, 15),
        date(2027, 3, 26),  # Good Friday
        date(2027, 5, 31),
        date(2027, 6, 18),  # Juneteenth falls on a Saturday
        date(2027, 7, 5),  # Independence Day falls on a Sunday
        date(2027, 9, 6),
        date(2027, 11, 25),
        date(2027, 12, 24),  # Christmas falls on a Saturday
    }


def test_a_saturday_new_years_day_closes_nothing_and_a_sunday_one_closes_monday():
    assert market_days.is_trading_day(date(2021, 12, 31))  # Jan 1, 2022 was a Saturday
    assert not market_days.is_trading_day(date(2023, 1, 2))  # Jan 1, 2023 was a Sunday


def test_the_exchange_keeps_its_own_holidays_not_the_banks():
    assert market_days.is_trading_day(date(2026, 10, 12))  # Columbus Day
    assert market_days.is_trading_day(date(2026, 11, 11))  # Veterans Day
    assert not market_days.is_trading_day(date(2026, 4, 3))  # Good Friday
    assert market_days.is_trading_day(date(2021, 6, 18))  # no Juneteenth closure before 2022
    assert not market_days.is_trading_day(date(2022, 6, 20))  # Sun Jun 19, 2022 → Monday


def test_an_unscheduled_closure_is_no_trading_day():
    assert not market_days.is_trading_day(date(2025, 1, 9))  # national day of mourning


def test_the_first_trading_day_on_or_after_a_day():
    assert market_days.first_trading_day_on_or_after(date(2023, 9, 1)) == date(2023, 9, 1)
    assert market_days.first_trading_day_on_or_after(date(2025, 9, 1)) == date(2025, 9, 2)
    assert market_days.first_trading_day_on_or_after(date(2031, 3, 1)) == date(2031, 3, 3)
    assert market_days.first_trading_day_on_or_after(date(2026, 4, 3)) == date(2026, 4, 6)
