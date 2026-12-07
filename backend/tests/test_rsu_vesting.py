"""Pure vest-schedule math: the company's quarterly grid (the 3rd Wednesday, the 2nd in
December), per-grant steps, cumulative-floor tranches, vest-date exceptions, the prior-day close
and the first-vest suggestion.

No DB, no HTTP, no clock (`rsu_vesting`'s posture) — every date below is hand-derived from a
known weekday anchor and every tranche list is hand-floored, so nothing here depends on the day
the suite runs. The conservation assertions (`sum(shares) == total`) are the load-bearing ones:
per-vest rounding that did NOT ride a running cumulative would leak or invent shares on any
grant whose count does not divide evenly, and the leak would only surface in a tax figure.
"""

from dataclasses import dataclass
from datetime import date
from decimal import Decimal

import pytest

from app.services.rsu_vesting import (
    COMPANY_VEST_MONTHS,
    prior_close,
    schedule,
    step_label,
    suggest_first_vest,
    third_wednesday,
    vest_count,
    vest_dates,
    vest_grid_date,
    vest_shares,
)


@dataclass
class Grant:
    """The duck-typed grant `schedule` reads: exactly the ORM row's vest columns. The engine
    reads `step_pct` with no getattr fallback (2026-12-06 spec §2.2), so the fake carries it."""

    shares: int
    cliff_pct: Decimal
    first_vest_date: date
    vest_quantum: int = 1
    step_pct: Decimal = Decimal("0.0625")


def test_third_wednesday_known_dates():
    assert third_wednesday(2024, 9) == date(2024, 9, 18)  # Sep 1 2024 is a Sunday
    assert third_wednesday(2025, 6) == date(2025, 6, 18)
    assert third_wednesday(2025, 1) == date(2025, 1, 15)  # Jan 1 2025 IS a Wednesday
    assert third_wednesday(2025, 12) == date(2025, 12, 17)
    assert third_wednesday(2026, 3) == date(2026, 3, 18)
    assert third_wednesday(2026, 6) == date(2026, 6, 17)
    assert third_wednesday(2026, 9) == date(2026, 9, 16)
    assert third_wednesday(2026, 12) == date(2026, 12, 16)
    assert third_wednesday(2027, 3) == date(2027, 3, 17)


def test_vest_count_by_cliff():
    assert vest_count(Decimal("0.25")) == 13  # new-hire: 25% + 12 x 6.25%
    assert vest_count(Decimal("0.0625")) == 16  # refresh: 16 x 6.25%
    assert vest_count(Decimal("1")) == 1  # degenerate single-vest grant is legal
    with pytest.raises(ValueError):
        vest_count(Decimal("0.30"))  # (1 - 0.30) / 0.0625 = 11.2
    with pytest.raises(ValueError):
        # The remainder < 0 branch: a cliff over 100% would otherwise return a NEGATIVE
        # count and make `vest_shares` hand back an empty schedule instead of raising.
        vest_count(Decimal("1.5"))


def test_vest_count_refuses_a_cliff_at_or_below_zero():
    # Hand-edited rows only (the writer fences the cliff into (0, 1]): a -6.25% cliff would vest
    # 17 tranches of a 16-share grant, and a 0% one would silently drop the stored first vest.
    # Both refuse like any bad cliff, so every computed GET degrades instead.
    for cliff in ("0", "-0.0625"):
        with pytest.raises(ValueError, match=r"^cliff_pct must be in \(0, 1\]$"):
            vest_count(Decimal(cliff))
        with pytest.raises(ValueError, match=r"^cliff_pct must be in \(0, 1\]$"):
            vest_shares(16, Decimal(cliff))


def test_vest_dates_quarterly_grid_from_first_vest():
    dates = vest_dates(date(2024, 9, 18), 5)
    # First vest verbatim, then the company grid date of month+3k: the 3rd Wednesday, except
    # December's 2nd (Dec 1 2024 is a Sunday: its Wednesdays are the 4th, 11th and 18th).
    assert dates == [
        date(2024, 9, 18),
        date(2024, 12, 11),
        date(2025, 3, 19),
        date(2025, 6, 18),
        date(2025, 9, 17),
    ]


def test_vest_dates_respects_off_convention_first_vest():
    # A stored first vest that is NOT a 3rd Wednesday stays verbatim; later vests snap to grid.
    dates = vest_dates(date(2025, 6, 2), 2)
    assert dates == [date(2025, 6, 2), date(2025, 9, 17)]


def test_vest_shares_refresh_alternates_62_63():
    shares = vest_shares(1000, Decimal("0.0625"))
    assert shares == [62, 63] * 8
    assert sum(shares) == 1000


def test_vest_shares_new_hire_cliff_then_quarterly():
    shares = vest_shares(700, Decimal("0.25"))
    assert shares == [175, 43, 44, 44, 44, 43, 44, 44, 44, 43, 44, 44, 44]
    assert sum(shares) == 700


def test_vest_shares_conserves_prime_totals():
    shares = vest_shares(997, Decimal("0.0625"))
    assert len(shares) == 16
    assert sum(shares) == 997
    assert all(s >= 0 for s in shares)


def test_vest_shares_leaves_real_zero_tranches_on_a_tiny_grant():
    # 5 shares over 16 vests: the cumulative floor cannot advance most quarters, so the
    # per-position list genuinely contains 0-share entries. That is deliberate, not a rounding
    # bug — every position is a grid date of the grant's term, and collapsing them here would
    # break the conservation sum. `schedule()` is what drops them (2026-12-06 spec §2.3).
    shares = vest_shares(5, Decimal("0.0625"))
    assert sum(shares) == 5
    assert len(shares) == 16
    assert 0 in shares


def test_schedule_zips_dates_and_shares():
    events = schedule(
        Grant(shares=320, cliff_pct=Decimal("0.0625"), first_vest_date=date(2025, 6, 18))
    )
    assert len(events) == 16
    assert events[0] == (date(2025, 6, 18), 20)
    assert events[-1][0] == date(2029, 3, 21)  # Mar 2029: Mar 1 is a Thursday -> 3rd Wed = 21st
    assert sum(s for _, s in events) == 320


def test_vest_shares_quantum_ten_floors_a_new_hire_grant_to_whole_tens():
    # The broker behavior spec §8.2 verified on a real offer grant, here on invented figures (a
    # 1300-share new-hire grant, 25% cliff): cumulative entitlement floors to whole TENS, and the
    # two 90s land exactly where the cumulative crosses a clean multiple — 650 at the fourth
    # quarterly, 1300 at the close.
    shares = vest_shares(1300, Decimal("0.25"), quantum=10)
    assert shares == [320, 80, 80, 80, 90, 80, 80, 80, 80, 80, 80, 80, 90]
    assert sum(shares) == 1300


def test_vest_shares_quantum_true_up_conserves_non_multiple_totals():
    # A total that is NOT a multiple of the quantum: the final vest carries the remainder
    # (1305 x 93.75% = 1223.4375 -> floored to 1220; the close trues up to 1305).
    shares = vest_shares(1305, Decimal("0.25"), quantum=10)
    assert sum(shares) == 1305
    assert shares[-1] == 85


def test_vest_shares_quantum_one_is_the_historical_behavior():
    # Explicit quantum=1 must be bit-for-bit the old cumulative floor.
    assert vest_shares(1000, Decimal("0.0625"), quantum=1) == vest_shares(1000, Decimal("0.0625"))
    assert vest_shares(700, Decimal("0.25"), quantum=1) == vest_shares(700, Decimal("0.25"))


# --- 2026-12-06 spec §2: the December grid day, per-grant steps, zero-share tranches,
# company vest-date exceptions, the prior-day close and the first-vest suggestion. Every date
# below was re-derived from a calendar, not read off the engine.


def test_december_vests_on_the_second_wednesday_other_months_the_third():
    assert vest_grid_date(2026, 12) == date(2026, 12, 9)
    assert vest_grid_date(2027, 12) == date(2027, 12, 8)
    assert vest_grid_date(2027, 3) == date(2027, 3, 17)
    assert vest_grid_date(2026, 9) == date(2026, 9, 16)


def test_vest_dates_walk_the_company_grid_and_keep_the_first_verbatim():
    dates = vest_dates(date(2026, 6, 17), 4)
    assert dates == [date(2026, 6, 17), date(2026, 9, 16), date(2026, 12, 9), date(2027, 3, 17)]


def test_exceptions_move_grid_dates_but_never_the_stored_first_vest():
    moved = {date(2026, 9, 16): date(2026, 9, 15), date(2026, 6, 17): date(2026, 6, 1)}
    dates = vest_dates(date(2026, 6, 17), 3, moved)
    assert dates == [date(2026, 6, 17), date(2026, 9, 15), date(2026, 12, 9)]


def test_two_year_step_vests_eight_times_by_cumulative_floor():
    # 45 shares at 12.5%/12.5%: cum floors 5, 11, 16, 22, 28, 33, 39, then the true-up to 45.
    assert vest_count(Decimal("0.125"), Decimal("0.125")) == 8
    assert vest_shares(45, Decimal("0.125"), 1, Decimal("0.125")) == [5, 6, 5, 6, 6, 5, 6, 6]


def test_step_errors_name_the_step():
    assert step_label(Decimal("0.0625")) == "6.25"
    assert step_label(Decimal("0.125")) == "12.5"
    assert step_label(Decimal("0.25")) == "25"
    with pytest.raises(ValueError, match=r"whole number of 12\.5% steps"):
        vest_count(Decimal("0.0625"), Decimal("0.125"))
    # The historical 6.25% sentence is byte-identical (projection/API pins read it).
    with pytest.raises(
        ValueError, match=r"^\(1 - cliff_pct\) must be a whole number of 6\.25% steps$"
    ):
        vest_count(Decimal("0.3"))


def test_schedule_omits_zero_share_tranches():
    # 30 shares vesting in whole tens at 6.25%: cumulative floors are 0 until 11.25 -> 10, then
    # 20 at 20.625, then the true-up. Three real vests; thirteen empty quarters are not vests.
    # Vest k lands on the grid date of Jun 2026 + 3k: k=5 Sep 2027 (3rd Wed, the 15th), k=10
    # Dec 2028 (2nd Wed, the 13th), k=15 Mar 2030 (3rd Wed, the 20th).
    grant = Grant(
        shares=30, cliff_pct=Decimal("0.0625"), first_vest_date=date(2026, 6, 17), vest_quantum=10
    )
    assert schedule(grant) == [
        (date(2027, 9, 15), 10),
        (date(2028, 12, 13), 10),
        (date(2030, 3, 20), 10),
    ]
    assert vest_count(grant.cliff_pct, grant.step_pct) == 16  # the term is still 16 quarters


def test_schedule_applies_exceptions_to_every_tranche_on_the_moved_day():
    grant = Grant(shares=160, cliff_pct=Decimal("0.0625"), first_vest_date=date(2026, 6, 17))
    moved = {date(2026, 12, 9): date(2026, 12, 8)}
    days = [day for day, _ in schedule(grant, moved)]
    assert date(2026, 12, 8) in days and date(2026, 12, 9) not in days


def test_prior_close_is_the_last_bar_strictly_before_the_vest():
    days = [date(2026, 12, 4), date(2026, 12, 7), date(2026, 12, 8), date(2026, 12, 9)]
    closes = [Decimal("10"), Decimal("11"), Decimal("12"), Decimal("13")]
    assert prior_close(days, closes, date(2026, 12, 9)) == (date(2026, 12, 8), Decimal("12"))
    # A missing Tuesday bar (holiday) falls back to Monday's close.
    assert prior_close(days[:2], closes[:2], date(2026, 12, 9)) == (
        date(2026, 12, 7),
        Decimal("11"),
    )
    assert prior_close(days, closes, date(2026, 12, 4)) is None  # nothing before the first bar


@pytest.mark.parametrize(
    ("grant_date", "cliff", "step", "expected"),
    [
        (date(2025, 4, 7), "0.0625", "0.0625", date(2025, 9, 17)),  # Jun 18 < Jul 7 -> Sep
        (date(2026, 3, 11), "0.0625", "0.0625", date(2026, 6, 17)),
        (date(2026, 12, 10), "0.125", "0.125", date(2027, 3, 17)),
        (date(2023, 9, 5), "0.25", "0.0625", date(2024, 9, 18)),  # one-year cliff
        (date(2024, 12, 20), "0.0625", "0.0625", date(2025, 6, 18)),  # Mar 19 < Mar 20 -> Jun
        (date(2025, 9, 12), "0.0625", "0.0625", date(2026, 3, 18)),  # Dec 10 < Dec 12 -> Mar
        (date(2025, 11, 30), "0.0625", "0.0625", date(2026, 3, 18)),  # Feb 28 (clamped) -> Mar
    ],
)
def test_suggest_first_vest(grant_date, cliff, step, expected):
    assert suggest_first_vest(grant_date, Decimal(cliff), Decimal(step)) == expected
    assert expected.month in COMPANY_VEST_MONTHS


def test_suggest_first_vest_lands_on_the_day_the_company_moved_it_to():
    """A review's grant stores the suggestion as its VERBATIM first vest, which the engine never
    maps — so the suggestion itself must read the company's exceptions, or that grant would vest
    on the grid day while every other grant's tranche moved."""
    q = Decimal("0.0625")
    # Dec 11 2030 + 3 months = Mar 11 2031 -> the grid day, Mar 19 (Mar 1 2031 is a Saturday).
    assert suggest_first_vest(date(2030, 12, 11), q, q) == date(2031, 3, 19)
    assert suggest_first_vest(date(2030, 12, 11), q, q, {date(2031, 3, 19): date(2031, 3, 18)}) == (
        date(2031, 3, 18)
    )
    # An exception on another day changes nothing.
    assert suggest_first_vest(date(2030, 12, 11), q, q, {date(2031, 6, 18): date(2031, 6, 17)}) == (
        date(2031, 3, 19)
    )
    # A move into another MONTH keeps the grid day: the first vest anchors the quarterly walk
    # (vest k is the grid day of month(first) + 3k), so a February first vest would put every
    # later tranche in May, August and November.
    assert suggest_first_vest(date(2030, 12, 11), q, q, {date(2031, 3, 19): date(2031, 2, 28)}) == (
        date(2031, 3, 19)
    )
