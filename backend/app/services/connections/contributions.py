"""A person's new 401(k) money between two days (2026-12-17 spec §8.4).

Pure module — no DB, no HTTP, no clock (the pace walk's posture). The split estimate (§8.3)
needs to know how much of a plan total is this period's new money and which source it landed
in; the app has no per-paycheck ledger, so it is priced from the paycheck profiles, a STATED
ESTIMATE like every paycheck-derived figure in the app.

The rules are the pace walk's and limit_check's, so the Paycheck page and the split can never
disagree about one payday: each payday is priced by the profile in force on it; a payday on or
before the person's earliest profile credits nothing (2026-09-23 spec §W1); elective deferrals
stop at the year's 402(g) cap; the match is `limit_check.employer_match` on the year's
deferrals, re-earned on actual contributions rather than prorated.
"""

from collections.abc import Callable, Sequence
from datetime import date, timedelta
from decimal import Decimal

from app.services.business_days import semi_monthly_paydays
from app.services.limit_check import employer_match
from app.services.pace_walk import SEMI_MONTHLY, in_force
from app.services.paycheck_calc import half_up2

CONTRIBUTION_KINDS = ("pre_tax", "roth", "after_tax", "employer_match")

ZERO = Decimal("0")
DAYS_PER_YEAR = Decimal(365)
ONE_DAY = timedelta(days=1)


def _credits(profiles: Sequence[object], first: date, last: date):
    """`(day, profile, gross)` for every pay credit from `first` through `last`.

    A semi-monthly profile pays a check on each of its two paydays. Any other cadence has no
    payday calendar in this app, and a month's window is too short for the pace walk's
    one-twelfth-a-month basis to land where the money does, so it accrues by the day:
    `annual / 365` on every day, which sums to the spec's `annual x days / 365`. A day on or
    before the earliest profile pays nothing on either cadence."""
    earliest = min(p.effective_date for p in profiles)
    paydays: dict[tuple[int, int], tuple[date, date]] = {}
    day = max(first, earliest + ONE_DAY)
    while day <= last:
        profile = in_force(profiles, day)
        if profile.pay_periods_per_year == SEMI_MONTHLY:
            key = (day.year, day.month)
            if key not in paydays:
                paydays[key] = semi_monthly_paydays(day.year, day.month)
            if day in paydays[key]:
                yield day, profile, profile.annual_salary / Decimal(SEMI_MONTHLY)
        else:
            yield day, profile, profile.annual_salary / DAYS_PER_YEAR
        day += ONE_DAY


def contributions_between(
    profiles: Sequence[object],
    start: date,
    end: date,
    *,
    elective_limit: Callable[[int], Decimal | None],
) -> dict[str, Decimal]:
    """The four kinds of new money credited after `start` through `end`, cents half up.

    `profiles` is one person's paycheck profile rows (duck-typed); `elective_limit(year)` is
    that year's 402(g) cap, or None when none is on file (then nothing is capped, the pace
    strip's "at this rate" answer).

    Each calendar year the window touches is walked from its January 1, because both the cap
    and the match are measured on the YEAR's deferrals: a check is deferred only up to the
    room the cap leaves (so a check can be cut off partway), and that deferral is shared
    between traditional and Roth in the proportion of their rates on that check. The match is
    the employer's policy applied to the year's deferrals at the part's end less the same at
    its start, priced by the profile in force at the part's end for both, so a policy change
    can never make the difference negative; a window across New Year adds the two years'
    parts. After-tax money is not elective and is never capped (415(c) is not modelled here).
    """
    totals = dict.fromkeys(CONTRIBUTION_KINDS, ZERO)
    if not profiles or end <= start:
        return {kind: half_up2(value) for kind, value in totals.items()}

    for year in range(start.year, end.year + 1):
        part_end = min(end, date(year, 12, 31))
        limit = elective_limit(year)
        deferred = ZERO  # the year's elective deferrals so far, after the cap
        uncapped = ZERO  # the same before the cap: what limit_check's match is handed
        at_start = ZERO  # `uncapped` as it stood on `start`, for the match's difference
        for day, profile, gross in _credits(profiles, date(year, 1, 1), part_end):
            trad = profile.trad_401k_pct * gross
            roth = profile.roth_401k_pct * gross
            elective = trad + roth
            room = elective if limit is None else max(min(elective, limit - deferred), ZERO)
            deferred += room
            uncapped += elective
            if day <= start:
                at_start = uncapped
                continue
            if elective > ZERO:
                totals["pre_tax"] += room * trad / elective
                totals["roth"] += room * roth / elective
            totals["after_tax"] += profile.after_tax_401k_pct * gross
        policy = in_force(profiles, part_end)
        earned = employer_match(policy, uncapped, limit) - employer_match(policy, at_start, limit)
        totals["employer_match"] += earned
    return {kind: half_up2(value) for kind, value in totals.items()}
