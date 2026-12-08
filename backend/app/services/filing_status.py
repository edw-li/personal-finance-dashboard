"""Who the household was on Dec 31: the marriage rules every filing-status decision reads
(2026-12-07 filing-status spec §4-§5).

Marital status on the LAST day of the year decides the filing status for the whole year (IRS
Pub 501): married on Dec 31, the year is filed MFJ or MFS; not married then, Single. The
marriage date (Settings -> Household) is the evidence. With no date on file the app cannot
know, so it believes the year's stored status and refuses nothing, which is exactly the
behaviour every household had before the rule existed.

Pure on purpose. The status options, the year PATCH, `_ensure_year`, the Inputs and preview
columns, the brackets payload and the filing comparison all ask these questions, and a module
with no database in it is the one way they can never answer two ways. The caller reads the
date (`services.people.read_marriage_date`) and hands it in.
"""

from datetime import date
from typing import Literal

from app.services.day_labels import LONG_MONTH_NAMES
from app.tax_keys import FILING_STATUS_LABELS, MARRIED_JOINT, MARRIED_SEPARATE, SINGLE

# What `married_at_year_end` based its answer on, as the wire spells it (`married_basis`).
MARRIED_BASIS_DATE = "marriage_date"
MARRIED_BASIS_STATUS = "filing_status"
MarriedBasis = Literal["marriage_date", "filing_status"]

# The statuses a married household files under; Single is the unmarried one.
MARRIED_STATUSES: tuple[str, ...] = (MARRIED_JOINT, MARRIED_SEPARATE)


def _married_by_year_end(year: int, marriage_date: date) -> bool:
    """Married on Dec 31 of `year`: the one comparison every rule below makes."""
    return marriage_date <= date(year, 12, 31)


def _spelled_out(day: date) -> str:
    """'June 14, 2025': the reasons' date, with the month written out in full."""
    return f"{LONG_MONTH_NAMES[day.month - 1]} {day.day}, {day.year}"


def married_at_year_end(
    year: int, marriage_date: date | None, filing_status: str
) -> tuple[bool, MarriedBasis]:
    """Was the household married on Dec 31 of `year`, and on what evidence?

    The marriage date decides whenever there is one, whatever the year's stored status says.
    Without one the stored status is believed: a year filed MFJ or MFS is a married year.
    """
    if marriage_date is not None:
        return _married_by_year_end(year, marriage_date), MARRIED_BASIS_DATE
    return filing_status in MARRIED_STATUSES, MARRIED_BASIS_STATUS


def unavailable_reason(year: int, marriage_date: date | None, status: str) -> str | None:
    """Why `status` cannot be chosen for `year`, or None when it can.

    Only a marriage date refuses anything: without one the app cannot know, and refusing on
    a guess would lock a household out of the status it really files. Married on Dec 31
    rules out Single; not married then rules out both married statuses.
    """
    if marriage_date is None:
        return None
    if _married_by_year_end(year, marriage_date):
        if status == SINGLE:
            return (
                f"Single isn't available for {year}: you were married on Dec 31 "
                f"(marriage date {_spelled_out(marriage_date)})."
            )
        return None
    if status in MARRIED_STATUSES:
        return (
            f"{FILING_STATUS_LABELS[status]} isn't available for {year}: your marriage date, "
            f"{_spelled_out(marriage_date)}, is after this year ended."
        )
    return None


def default_status_for_new_year(year: int, marriage_date: date | None) -> str:
    """The status a year is CREATED with (`_ensure_year`): married filing jointly when the
    marriage date says the household was married on its Dec 31, otherwise Single, the
    column default every year has had. Joint rather than separate because it is the usual
    choice; the Filing status view says when separate would be cheaper."""
    if marriage_date is not None and _married_by_year_end(year, marriage_date):
        return MARRIED_JOINT
    return SINGLE
