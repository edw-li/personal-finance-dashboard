"""The stock market's calendar: NYSE full-day closures (2026-12-06 spec §3, ESPP rule A).

Pure module — no DB, no HTTP, no clock. services/business_days.py owns the BANK calendar
(paydays, tax deadlines); the exchange's differs — it trades on Columbus Day and Veterans
Day, closes on Good Friday, and moves a Saturday holiday to the Friday before, except New
Year's Day, whose Friday is the last trading day of the year before.

An ESPP offering is granted on its first trading day, so a grant date must never depend on
whether the stored price history happens to hold that day's close: a gap would push every
qualifying date counted from it a day later.
"""

from datetime import date, timedelta

from app.services.business_days import last_weekday_in_month, nth_weekday

_MONDAY = 0
_THURSDAY = 3
_FRIDAY = 4
_SATURDAY = 5
_SUNDAY = 6

# Closures no rule derives (NYSE notices): national days of mourning and emergencies. One
# announced after this list was written reads as a trading day here; the ESPP checks then
# count from it, a day early at worst, and the stored dates stay the user's record.
SPECIAL_CLOSURES = frozenset(
    {
        date(2001, 9, 11),  # September 11
        date(2001, 9, 12),
        date(2001, 9, 13),
        date(2001, 9, 14),
        date(2004, 6, 11),  # President Reagan
        date(2007, 1, 2),  # President Ford
        date(2012, 10, 29),  # Hurricane Sandy
        date(2012, 10, 30),
        date(2018, 12, 5),  # President George H. W. Bush
        date(2025, 1, 9),  # President Carter
    }
)


def easter_sunday(year: int) -> date:
    """Gregorian Easter Sunday (the anonymous Gregorian algorithm, Meeus's form)."""
    golden = year % 19
    century, year_of_century = divmod(year, 100)
    leap_centuries, century_rest = divmod(century, 4)
    correction = (century + 8) // 25
    moon = (century - correction + 1) // 3
    epact = (19 * golden + century - leap_centuries - moon + 15) % 30
    leap_years, year_rest = divmod(year_of_century, 4)
    weekday = (32 + 2 * century_rest + 2 * leap_years - epact - year_rest) % 7
    shift = (golden + 11 * epact + 22 * weekday) // 451
    month, day = divmod(epact + weekday - 7 * shift + 114, 31)
    return date(year, month, day + 1)


def _observed(day: date) -> date:
    """A fixed-date holiday's closure: a Saturday one closes the Friday before, a Sunday one
    the Monday after."""
    if day.weekday() == _SATURDAY:
        return day - timedelta(days=1)
    if day.weekday() == _SUNDAY:
        return day + timedelta(days=1)
    return day


def nyse_holidays(year: int) -> set[date]:
    """The year's scheduled full-day closures, as observed."""
    closed = {
        nth_weekday(year, 1, _MONDAY, 3),  # Martin Luther King Jr. Day
        nth_weekday(year, 2, _MONDAY, 3),  # Washington's Birthday
        easter_sunday(year) - timedelta(days=2),  # Good Friday
        last_weekday_in_month(year, 5, _MONDAY),  # Memorial Day
        _observed(date(year, 7, 4)),  # Independence Day
        nth_weekday(year, 9, _MONDAY, 1),  # Labor Day
        nth_weekday(year, 11, _THURSDAY, 4),  # Thanksgiving Day
        _observed(date(year, 12, 25)),  # Christmas Day
    }
    if year >= 2022:
        closed.add(_observed(date(year, 6, 19)))  # Juneteenth
    new_years = date(year, 1, 1)
    if new_years.weekday() == _SUNDAY:
        closed.add(new_years + timedelta(days=1))
    elif new_years.weekday() != _SATURDAY:
        # A Saturday New Year's Day closes nothing: the Friday before ends the old year.
        closed.add(new_years)
    return closed


def is_trading_day(day: date) -> bool:
    return (
        day.weekday() <= _FRIDAY
        and day not in SPECIAL_CLOSURES
        and day not in nyse_holidays(day.year)
    )


def first_trading_day_on_or_after(day: date) -> date:
    while not is_trading_day(day):
        day += timedelta(days=1)
    return day
