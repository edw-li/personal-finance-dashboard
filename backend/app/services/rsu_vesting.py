"""Computed RSU vest schedules (2026-08-21 spec §3; 2026-12-06 spec §2). Pure module — no DB,
no HTTP, no clock (tax_whatif's posture).

Whole-share tranches by CUMULATIVE FLOOR so every grant's vests sum exactly to its share count.
Dates ride the company vest grid — the 3rd Wednesday of March, June and September, and the 2nd
Wednesday of December (December's day verified against four consecutive Decembers of broker
records) — except the stored first_vest_date, which is always taken verbatim (off-convention
grants stay expressible; their later vests keep the same day rule in their own months), and any
company-wide exception the caller passes in (a grid day the company moved).

Each grant carries its own step (2026-12-06 spec §2.2): the cumulative share at vest k is
cliff + step x k. 6.25%/6.25% is the 4-year quarterly grant, 25%/6.25% the 1-year cliff,
12.5%/12.5% a 2-year special grant.

Preconditions (enforced at the API boundary): cliff_pct and step_pct are fenced into (0, 1].
The engine still guards the hand-edited rows that would otherwise give a WRONG schedule rather
than an error — a cliff at or below zero (`vest_count`), a quantum below 1 (`vest_shares`: a
zero divides and a negative silently CEILINGS) — so they land in the computed GETs' ValueError
degradation rather than a 500 or a quietly wrong vest.
"""

from bisect import bisect_left
from calendar import monthrange
from collections.abc import Mapping
from datetime import date, timedelta
from decimal import Decimal

ONE = Decimal("1")
QUARTERLY_STEP = Decimal("0.0625")  # 6.25% — exact at Numeric(7,4)
# The months the company vests in — the first-vest SUGGESTION and the vest-date-exception
# validator read this; a stored schedule steps quarterly from its own first vest.
COMPANY_VEST_MONTHS = (3, 6, 9, 12)
# A typo fence for the writer (a 0.0001 step would be 10,000 vests), not a plan.
MAX_VESTS = 64


def third_wednesday(year: int, month: int) -> date:
    """weekday(): Monday=0 ... Wednesday=2."""
    offset = (2 - date(year, month, 1).weekday()) % 7
    return date(year, month, 1 + offset + 14)


def vest_grid_date(year: int, month: int) -> date:
    """The company's vest day in a month: the 3rd Wednesday, except December's 2nd."""
    third = third_wednesday(year, month)
    return third - timedelta(days=7) if month == 12 else third


def step_label(step_pct: Decimal) -> str:
    """The step as a percentage with trailing zeros trimmed: 6.25, 12.5, 25."""
    return format((step_pct * 100).normalize(), "f")


def vest_count(cliff_pct: Decimal, step_pct: Decimal = QUARTERLY_STEP) -> int:
    """1 cliff vest + the steps that finish the grant. Raises ValueError when (1 - cliff) does
    not divide into whole steps — the API maps that to a 422, the GETs to a warning — and on a
    cliff at or below zero, which only a hand edit can store: -6.25% would vest more shares than
    the grant holds, and 0% would silently drop the stored first vest."""
    if cliff_pct <= 0:
        raise ValueError("cliff_pct must be in (0, 1]")
    remainder = ONE - cliff_pct
    if step_pct <= 0 or remainder < 0 or remainder % step_pct != 0:
        raise ValueError(f"(1 - cliff_pct) must be a whole number of {step_label(step_pct)}% steps")
    return 1 + int(remainder / step_pct)


def vest_dates(
    first_vest_date: date, count: int, exceptions: Mapping[date, date] | None = None
) -> list[date]:
    """First vest verbatim; vest k is the grid date of month(first) + 3k, mapped through the
    company's exceptions (a moved vest day moves every grant's tranche on it). The first vest
    is never mapped: it is stored exactly as the grant states it."""
    moved = exceptions or {}
    serial = first_vest_date.year * 12 + (first_vest_date.month - 1)
    dates = [first_vest_date]
    for k in range(1, count):
        month_serial = serial + 3 * k
        grid = vest_grid_date(month_serial // 12, month_serial % 12 + 1)
        dates.append(moved.get(grid, grid))
    return dates


def vest_shares(
    total: int, cliff_pct: Decimal, quantum: int = 1, step_pct: Decimal = QUARTERLY_STEP
) -> list[int]:
    """Cumulative floor TO A MULTIPLE OF `quantum`: vest_k = floor_q(total x cum%_k) - already
    vested, and the FINAL vest trues up to `total` itself (so conservation holds even when total
    is not a multiple of the quantum). quantum=1 is the plain cumulative floor.

    The quantum is real broker behavior (2026-08-21 spec §8.2; 2026-12-06 spec §1): a grant made
    before a stock split vests in whole PRE-split shares, i.e. multiples of the split factor."""
    if quantum < 1:
        # A zero divides below and a NEGATIVE silently ceilings — both are hand-edit-only
        # states, and both must degrade like a bad cliff (the computed GETs catch ValueError).
        raise ValueError("vest_quantum must be a positive integer")
    count = vest_count(cliff_pct, step_pct)
    shares: list[int] = []
    vested = 0
    for k in range(count):
        cum_pct = cliff_pct + step_pct * k
        if k == count - 1:
            cum_shares = total  # the true-up: everything granted has vested by the last date
        else:
            # positive Decimals: int() truncation IS floor, and flooring the floor to the
            # quantum is flooring to the quantum.
            cum_shares = int(total * cum_pct) // quantum * quantum
        shares.append(cum_shares - vested)
        vested = cum_shares
    return shares


def schedule(grant, exceptions: Mapping[date, date] | None = None) -> list[tuple[date, int]]:
    """(date, shares) per REAL vest of a grant-shaped object (shares, cliff_pct, step_pct,
    first_vest_date, vest_quantum).

    Zero-share tranches are dropped (2026-12-06 spec §2.3): with a quantum above 1 a small grant
    floors some quarters to nothing, and a vest that deposits nothing is not a vest — the broker
    lists none, and the calendar must not show a $0 event. `vest_count` still reports the
    grant's full term."""
    counts = vest_shares(grant.shares, grant.cliff_pct, grant.vest_quantum, grant.step_pct)
    dates = vest_dates(grant.first_vest_date, len(counts), exceptions)
    return [(day, shares) for day, shares in zip(dates, counts, strict=True) if shares > 0]


def prior_close(
    days: list[date], closes: list[Decimal], vest_date: date
) -> tuple[date, Decimal] | None:
    """The employer's taxable value of a vest: the last stored close strictly BEFORE the vest
    date (2026-12-06 spec §1 — the prior trading day's close reproduces two years of W-2 RSU
    income to the cent; the vest-day close does not). `days` is ascending. bisect_left lands on
    the first bar dated >= vest_date, so index-1 is the last bar before it; -1 means none."""
    index = bisect_left(days, vest_date) - 1
    return (days[index], closes[index]) if index >= 0 else None


def _add_months(day: date, months: int) -> date:
    serial = day.year * 12 + (day.month - 1) + months
    year, month0 = divmod(serial, 12)
    month = month0 + 1
    return date(year, month, min(day.day, monthrange(year, month)[1]))


def actual_vest_day(scheduled: date, exceptions: Mapping[date, date] | None) -> date:
    """The day a company grid vest really happens, for a date about to become a stored FIRST
    vest — which `vest_dates` never maps, so a moved grid day must be moved before it is stored,
    or that grant would vest a day apart from every other. Only within its month: the first vest
    anchors the quarterly walk (vest k is the grid day of month(first) + 3k), and an actual day in
    another month would shift every later tranche to the wrong months — the grid day is the
    lesser error there."""
    actual = (exceptions or {}).get(scheduled, scheduled)
    return actual if (actual.year, actual.month) == (scheduled.year, scheduled.month) else scheduled


def suggest_first_vest(
    grant_date: date,
    cliff_pct: Decimal,
    step_pct: Decimal = QUARTERLY_STEP,
    exceptions: Mapping[date, date] | None = None,
) -> date:
    """The first company vest date on or after grant_date + 3 x (cliff / step) months
    (2026-12-06 spec §5.3): 3 months for a 6.25%- or 12.5%-a-quarter grant, 12 for a 25% one-year
    cliff. A form PREFILL only — the stored first vest stays verbatim, which is why the company's
    moved days apply here (`actual_vest_day`)."""
    quarters = max(int(cliff_pct / step_pct), 1) if step_pct > 0 else 1
    earliest = _add_months(grant_date, 3 * quarters)
    serial = earliest.year * 12 + (earliest.month - 1)
    while True:
        year, month0 = divmod(serial, 12)
        if month0 + 1 in COMPANY_VEST_MONTHS:
            candidate = vest_grid_date(year, month0 + 1)
            if candidate >= earliest:
                return actual_vest_day(candidate, exceptions)
        serial += 1
