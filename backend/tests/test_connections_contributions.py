"""A person's new 401(k) money between two days (2026-12-17 account connections spec §8.4).

Pure module, so no database: plain objects stand in for the paycheck profile rows (the pace
walk's tests do the same). Every figure is invented. The base profile pays 120,000 over 24
checks, so one check's gross is 5,000.00: 10 % traditional (500.00), 5 % Roth (250.00) and
2 % after-tax (100.00).

Paydays used below (the 15th and the month end, pulled back over weekends and bank holidays):
2027-01-15 and 2027-01-29 (the 31st is a Sunday); 2027-02-12 (the 15th is Presidents' Day)
and 2027-02-26; 2027-11-15 and 2027-11-30; 2026-12-15 and 2026-12-31.
"""

from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from app.services.connections.contributions import CONTRIBUTION_KINDS, contributions_between

D = Decimal


@dataclass
class FakeProfile:
    effective_date: date
    annual_salary: Decimal = D("120000.00")
    pay_periods_per_year: int = 24
    trad_401k_pct: Decimal = D("0.100000000")
    roth_401k_pct: Decimal = D("0.050000000")
    after_tax_401k_pct: Decimal = D("0.020000000")
    match_rate_1: Decimal = D("0")
    match_band_1: Decimal = D("0.00")
    match_rate_2: Decimal = D("0")
    match_band_2: Decimal = D("0.00")


# 100 % of the first 1,000 of the year's deferrals, then 50 % of the next 2,000.
MATCHED = {
    "match_rate_1": D("1.000000000"),
    "match_band_1": D("1000.00"),
    "match_rate_2": D("0.500000000"),
    "match_band_2": D("2000.00"),
}


def no_limit(_year: int) -> Decimal | None:
    return None


def between(profiles, start, end, limit=no_limit):
    return contributions_between(profiles, start, end, elective_limit=limit)


def amounts(pre_tax="0.00", roth="0.00", after_tax="0.00", employer_match="0.00"):
    return {
        "pre_tax": D(pre_tax),
        "roth": D(roth),
        "after_tax": D(after_tax),
        "employer_match": D(employer_match),
    }


def test_the_kinds_are_the_four_new_money_sources():
    assert CONTRIBUTION_KINDS == ("pre_tax", "roth", "after_tax", "employer_match")


def test_two_semi_monthly_paydays_in_a_month_window():
    profiles = [FakeProfile(date(2026, 1, 1))]
    got = between(profiles, date(2027, 1, 1), date(2027, 2, 1))
    assert got == amounts("1000.00", "500.00", "200.00")


def test_paydays_after_start_and_on_or_before_end():
    profiles = [FakeProfile(date(2026, 1, 1))]
    # Jan 15 is the start (not after it); Jan 29 is the end (on it): one check.
    assert between(profiles, date(2027, 1, 15), date(2027, 1, 29)) == amounts(
        "500.00", "250.00", "100.00"
    )
    # A day short at the end: nothing.
    assert between(profiles, date(2027, 1, 15), date(2027, 1, 28)) == amounts()


def test_a_raise_mid_window_prices_each_payday_by_the_profile_in_force_on_it():
    profiles = [
        FakeProfile(date(2026, 1, 1)),
        FakeProfile(date(2027, 1, 20), annual_salary=D("144000.00")),
    ]
    # Jan 15 at 5,000 gross, Jan 29 at 6,000.
    got = between(profiles, date(2027, 1, 1), date(2027, 2, 1))
    assert got == amounts("1100.00", "550.00", "220.00")


def test_a_payday_on_or_before_the_earliest_profile_credits_nothing():
    profiles = [FakeProfile(date(2027, 1, 15))]
    got = between(profiles, date(2027, 1, 1), date(2027, 2, 1))
    assert got == amounts("500.00", "250.00", "100.00")


def test_the_match_follows_the_years_deferrals_through_both_bands():
    profiles = [FakeProfile(date(2026, 1, 1), **MATCHED)]
    # The year's deferrals go 0 -> 1,500: 1,000 at 100 % and 500 at 50 %.
    got = between(profiles, date(2027, 1, 1), date(2027, 2, 1))
    assert got["employer_match"] == D("1250.00")


def test_the_match_across_the_first_bands_edge():
    profiles = [FakeProfile(date(2026, 1, 1), **MATCHED)]
    # Before: 750 deferred, all inside the first band.
    assert between(profiles, date(2027, 1, 1), date(2027, 1, 20))["employer_match"] == D("750.00")
    # Then 750 -> 1,500: the first band's last 250 at 100 %, 500 at 50 %.
    assert between(profiles, date(2027, 1, 20), date(2027, 2, 1))["employer_match"] == D("500.00")
    # Then 1,500 -> 3,000 is all second band: 1,500 at 50 %.
    assert between(profiles, date(2027, 2, 1), date(2027, 3, 1))["employer_match"] == D("750.00")


def test_the_match_ends_with_the_second_band():
    profiles = [FakeProfile(date(2026, 1, 1), **MATCHED)]
    # By May 1 the year has 8 checks, 6,000 deferred: both bands are full (1,000 + 1,000).
    assert between(profiles, date(2027, 5, 1), date(2027, 6, 1))["employer_match"] == D("0.00")


def test_elective_deferrals_stop_at_the_cap_partway_through_a_check():
    # 20 % traditional + 10 % Roth = 1,500 a check. Twenty checks by Nov 1 are 30,000, so a
    # 31,000 cap leaves 1,000 of the Nov 15 check and nothing of the Nov 30 one, shared 2 : 1.
    profiles = [
        FakeProfile(
            date(2026, 1, 1),
            trad_401k_pct=D("0.200000000"),
            roth_401k_pct=D("0.100000000"),
            match_rate_1=D("0.500000000"),
            match_band_1=D("100000.00"),
        )
    ]

    def limit(year: int) -> Decimal | None:
        return D("31000.00") if year == 2027 else None

    got = between(profiles, date(2027, 11, 1), date(2027, 12, 1), limit)
    # After-tax money is not elective: both checks pay it in full. The match follows what was
    # actually deferred: half of 31,000 less half of 30,000.
    assert got == amounts("666.67", "333.33", "200.00", "500.00")


def test_a_cap_already_reached_defers_nothing():
    profiles = [FakeProfile(date(2026, 1, 1))]

    def limit(_year: int) -> Decimal | None:
        return D("1000.00")

    # Jan 15 and Jan 29 at 750 each: the second check fills only 250 of the 1,000.
    got = between(profiles, date(2027, 1, 1), date(2027, 2, 1), limit)
    assert got == amounts("666.67", "333.33", "200.00")
    assert between(profiles, date(2027, 2, 1), date(2027, 3, 1), limit) == amounts(
        after_tax="200.00"
    )


def test_a_window_across_new_year_adds_the_two_years_parts():
    # 750 a check. By Dec 1 2026 the year has 22 checks, 16,500; a 17,000 cap for 2026 leaves
    # 500 of the Dec 15 check and nothing of the Dec 31 one. 2027 starts over: Jan's two
    # checks are 1,500, under its own cap.
    profiles = [
        FakeProfile(
            date(2026, 1, 1),
            match_rate_1=D("1.000000000"),
            match_band_1=D("1000.00"),
        )
    ]

    def limit(_year: int) -> Decimal | None:
        return D("17000.00")

    got = between(profiles, date(2026, 12, 1), date(2027, 2, 1), limit)
    # 2026's match was used up long before Dec 1 (1,000 of 16,500), so only 2027's counts.
    assert got == amounts("1333.33", "666.67", "400.00", "1000.00")


def test_no_profile_contributes_nothing():
    assert between([], date(2027, 1, 1), date(2027, 2, 1)) == amounts()


def test_an_empty_or_backward_window_contributes_nothing():
    profiles = [FakeProfile(date(2026, 1, 1), **MATCHED)]
    assert between(profiles, date(2027, 2, 1), date(2027, 2, 1)) == amounts()
    assert between(profiles, date(2027, 2, 1), date(2027, 1, 1)) == amounts()


def test_another_cadence_is_prorated_by_days():
    # 26 checks a year has no payday calendar here: 31 days (Jan 2 through Feb 1) of the
    # annual rate. 13,000 x 31 / 365 = 1,104.109…; 6,500 x 31 / 365 = 552.054…;
    # 2,600 x 31 / 365 = 220.821…
    profiles = [
        FakeProfile(date(2026, 1, 1), annual_salary=D("130000.00"), pay_periods_per_year=26)
    ]
    got = between(profiles, date(2027, 1, 1), date(2027, 2, 1))
    assert got == amounts("1104.11", "552.05", "220.82")


def test_another_cadence_credits_nothing_on_or_before_the_earliest_profile():
    # Jan 21 through Feb 1 is 12 days: 13,000 x 12 / 365 = 427.397…
    profiles = [
        FakeProfile(date(2027, 1, 20), annual_salary=D("130000.00"), pay_periods_per_year=12)
    ]
    got = between(profiles, date(2027, 1, 1), date(2027, 2, 1))
    assert got["pre_tax"] == D("427.40")


def test_another_cadence_reaches_the_match_bands_by_the_day():
    # 12,000 a year of elective money is 32.876… a day; Jan 1 through Jan 31 is the year's
    # first 31 days, 1,019.18 deferred: 1,000 at 100 % and 19.18 at 50 %.
    profiles = [
        FakeProfile(
            date(2026, 1, 1),
            pay_periods_per_year=26,
            trad_401k_pct=D("0.100000000"),
            roth_401k_pct=D("0"),
            **MATCHED,
        )
    ]
    got = between(profiles, date(2026, 12, 31), date(2027, 1, 31))
    assert got["pre_tax"] == D("1019.18")
    assert got["employer_match"] == D("1009.59")
    # The day a window starts on belongs to the window before it: Jan 1's 32.88 is already in
    # the year's deferrals at the start of this one, which moves the match by its band.
    # 32.876… -> 1,052.054…: 967.12 more of the first band, 52.05 of the second at 50 %.
    later = between(profiles, date(2027, 1, 1), date(2027, 2, 1))
    assert later["pre_tax"] == D("1019.18")
    assert later["employer_match"] == D("993.15")


def test_the_match_is_priced_by_the_policy_in_force_at_the_windows_end():
    # One policy for both ends of the difference, limit_check's "one policy for the year so
    # far" convention, so a policy change can never make the match negative. A policy that
    # starts mid-window therefore earns on the window's earlier deferrals as well.
    profiles = [FakeProfile(date(2026, 1, 1)), FakeProfile(date(2027, 1, 20), **MATCHED)]
    got = between(profiles, date(2027, 1, 1), date(2027, 2, 1))
    assert got["employer_match"] == D("1250.00")
    assert between(profiles, date(2027, 1, 1), date(2027, 1, 19))["employer_match"] == D("0.00")
