"""What a recorded comp review implies elsewhere (2026-12-06 spec §5.4) — pure arithmetic; the
route reads the rows.

ESPP eligible pay over a purchase window = the salary each paycheck in the window paid, summed:
semi-monthly payroll pays on the real paydays (`business_days.semi_monthly_paydays`, the pace
strip's and the calendar's dates), any other cadence is prorated by day. A paycheck on or after
the raise's effective date pays the new base until a later stored profile takes over; an earlier
one pays the profile in force that day, else the review's own current base. The sum is exact,
then quantized to the cent half-up.
"""

from collections.abc import Sequence
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

from app.services.business_days import semi_monthly_paydays

MONEY = Decimal("0.01")
SEMI_MONTHLY = 24
DAYS_PER_YEAR = 365


def _salary_on(
    day: date,
    *,
    new_base: Decimal,
    effective: date,
    current_base: Decimal,
    profiles: Sequence,
) -> Decimal:
    """The annual salary a paycheck on `day` paid. `profiles` are ordered by effective date.

    From the raise's effective date on, the review's new base — until a stored profile that
    takes effect strictly LATER (a later raise) is in force: the timeline, not this review, says
    what those paychecks paid. A profile dated the raise's own day is the raise (or a stale copy
    of it) and does not override it. Before the raise, the profile in force that day, else the
    review's own current base."""
    in_force = [profile for profile in profiles if profile.effective_date <= day]
    if day >= effective:
        later = [profile for profile in in_force if profile.effective_date > effective]
        return later[-1].annual_salary if later else new_base
    return in_force[-1].annual_salary if in_force else current_base


def eligible_pay(
    start: date,
    end: date,
    *,
    new_base: Decimal,
    effective: date,
    current_base: Decimal,
    profiles: Sequence,
) -> Decimal:
    """Eligible pay over [start, end], both ends included. `profiles` are the person's paycheck
    profiles (anything with effective_date / annual_salary / pay_periods_per_year), in any
    order; the cadence is the one in force when the raise takes effect (else the latest
    profile's, else semi-monthly)."""
    ordered = sorted(profiles, key=lambda profile: profile.effective_date)
    in_force = [profile for profile in ordered if profile.effective_date <= effective] or ordered
    periods = in_force[-1].pay_periods_per_year if in_force else SEMI_MONTHLY

    def salary(day: date) -> Decimal:
        return _salary_on(
            day,
            new_base=new_base,
            effective=effective,
            current_base=current_base,
            profiles=ordered,
        )

    total = Decimal(0)
    if periods == SEMI_MONTHLY:
        year, month = start.year, start.month
        while (year, month) <= (end.year, end.month):
            for payday in semi_monthly_paydays(year, month):
                if start <= payday <= end:
                    total += salary(payday)
            year, month = (year + 1, 1) if month == 12 else (year, month + 1)
        return (total / SEMI_MONTHLY).quantize(MONEY, rounding=ROUND_HALF_UP)
    day = start
    while day <= end:
        total += salary(day)
        day += timedelta(days=1)
    return (total / DAYS_PER_YEAR).quantize(MONEY, rounding=ROUND_HALF_UP)
