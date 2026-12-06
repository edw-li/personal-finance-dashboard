from datetime import date
from decimal import Decimal

from app.services.withholding_calc import (
    WithholdingEstimate,
    additional_medicare_tier,
    check_dates,
    estimate,
)

D = Decimal

MEDICARE = [(D("0.0145"), D("0"))]
SS = [(D("0.062"), D("0")), (D("0"), D("168600"))]
SDI = [(D("0.011"), D("0"))]
ZERO_D = D("0")

# Module-level singletons because ruff's B008 bans call expressions in argument defaults;
# Decimal is immutable, so these are the same values the defaults would have held.
WITHHOLDING = D("0.30")
TRAD = D("0.05")
DENTAL_VISION = D("50")
HSA = D("100")


class Profile:
    def __init__(
        self,
        effective,
        salary,
        periods=24,
        withholding=WITHHOLDING,
        trad=TRAD,
        dv=DENTAL_VISION,
        hsa=HSA,
        fed=None,
        state=None,
    ):
        self.effective_date = effective
        self.annual_salary = salary
        self.pay_periods_per_year = periods
        self.trad_401k_pct = trad
        self.roth_401k_pct = D("0")
        self.after_tax_401k_pct = D("0")
        self.espp_pct = D("0")
        self.withholding_pct = withholding
        self.dental_vision_per_check = dv
        self.hsa_per_check = hsa
        # The per-jurisdiction split (2026-09-09 audit item 3): None is the stored default,
        # and it is what makes `jurisdictions` unavailable on every pre-split profile.
        self.fed_withholding_pct = fed
        self.state_withholding_pct = state


def test_check_dates_p24_are_the_real_semi_monthly_paydays():
    # The 15th and the month's last day, each moved BACK to a business day
    # (business_days.semi_monthly_paydays) — the dates the pace strip and calendar use.
    dates = check_dates(2026, 24)
    assert len(dates) == 24
    assert dates[:6] == [
        date(2026, 1, 15),  # Thu
        date(2026, 1, 30),  # Jan 31 is a Saturday -> Fri
        date(2026, 2, 13),  # Feb 15 is a Sunday -> Fri (backward, never into Mon's holiday)
        date(2026, 2, 27),  # Feb 28 is a Saturday -> Fri
        date(2026, 3, 13),  # Mar 15 is a Sunday -> Fri
        date(2026, 3, 31),  # Tue
    ]
    assert dates[-2:] == [date(2026, 12, 15), date(2026, 12, 31)]
    assert dates == sorted(dates)


def test_salary_leg_single_profile():
    # gross 10000; taxable 10000 - (500 + 50 + 100) = 9350; withholding/check 2805.
    # The real paydays on or before Jul 1: Jan 15, Jan 30, Feb 13, Feb 27, Mar 13, Mar 31,
    # Apr 15, Apr 30, May 15, May 29 (May 31 is a Sunday), Jun 15, Jun 30 — 12; Jul 15 is next.
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.checks_elapsed == 12
    assert result.checks_total == 24
    assert result.salary_ytd == D("33660.00")  # 12 x 2805
    assert result.salary_projected == D("67320.00")  # 24 x 2805


def test_salary_leg_profile_switch_mid_year():
    # Raise effective Jul 1: paydays on/after Jul 1 use the new profile.
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[Profile(date(2025, 1, 1), D("240000")), Profile(date(2026, 7, 1), D("360000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    # New gross 15000; taxable 15000 - (750 + 50 + 100) = 14100; withholding 4230.
    # Paydays Jan 15 … Jun 30 (12) old profile; Jul 15 … Dec 31 (12) new: 12x2805 + 12x4230.
    assert result.salary_projected == D("84420.00")


def test_a_raise_on_the_first_prices_that_months_mid_month_check_not_the_one_before():
    # Old: gross 10000, taxable 10000 - (500 + 50 + 100) = 9350, withholding 2805.
    # New: gross 15000, taxable 15000 - (750 + 50 + 100) = 14100, withholding 4230.
    # Real paydays: Jan 15, Jan 30, Feb 13, Feb 27 pay the old salary; Mar 13 onward the new:
    # 4 x 2805 + 20 x 4230 = 95820. (The synthetic grid's Mar 2 check made it 3 + 21 = 97245.)
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[Profile(date(2025, 1, 1), D("240000")), Profile(date(2026, 3, 1), D("360000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.checks_total == 24
    assert result.salary_projected == D("95820.00")


def test_a_december_raise_reaches_only_the_two_december_checks():
    # Nov 30 is the old salary's last check; Dec 15 and Dec 31 pay the new one:
    # 22 x 2805 + 2 x 4230 = 70170. (The synthetic grid's Dec 1 check made it 21 + 3 = 71595.)
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[Profile(date(2025, 1, 1), D("240000")), Profile(date(2026, 12, 1), D("360000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.salary_projected == D("70170.00")


def test_vest_legs_supplemental_and_marginal_fica():
    # One past vest: 100 sh @ 500 = 50000 income. Salary gross YTD: 12 checks x 10000 = 120000.
    # Supplemental: 50000 x 0.3223 = 16115. Marginal FICA on top of 120000:
    #   medicare 50000 x 0.0145 = 725
    #   ss: min(170000,168600)x0.062 - 120000x0.062 = 10453.20 - 7440 = 3013.20 (cap bites)
    #   sdi 50000 x 0.011 = 550                      -> 4288.20 total
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        past_vests=[(date(2026, 6, 17), 100, D("500"))],
        future_vests=[(date(2026, 9, 16), 100, D("520"))],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.vest_income_ytd == D("50000.00")
    assert result.vest_supplemental_ytd == D("16115.00")
    assert result.vest_fica_ytd == D("4288.20")
    # Projection adds the future vest at its given price (52000) on top of full-year salary
    # gross 240000: ss cap bites — full salary gross = 240000; vest income total = 102000
    #   FICA(240000) ss = 168600x0.062 = 10453.20 (capped); FICA(342000) ss = 10453.20 -> marginal 0
    #   medicare marginal = 102000 x 0.0145 = 1479; sdi marginal = 102000 x 0.011 = 1122
    assert result.vest_income_projected == D("102000.00")
    assert result.vest_supplemental_projected == D("32874.60")  # 102000 x 0.3223
    assert result.vest_fica_projected == D("2601.00")  # 1479 + 1122 + 0


def test_no_profiles_degrades_with_warning():
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.salary_ytd == D("0.00")
    assert result.checks_total == 0
    assert any("paycheck profile" in w for w in result.warnings)


# --- extra pins (self-review): grid edges, cadence choice, the early-checks fallback ---


def test_check_dates_leap_year_and_biweekly_still_end_dec_31():
    leap = check_dates(2028, 24)
    assert len(leap) == 24
    assert leap[0] == date(2028, 1, 14)  # Jan 15 2028 is a Saturday -> Fri
    assert leap[-1] == date(2028, 12, 29)  # Dec 31 2028 is a Sunday -> Fri
    biweekly = check_dates(2026, 26)
    assert len(biweekly) == 26
    assert biweekly[0] == date(2026, 1, 15)  # ceil(365/26) = 15
    assert biweekly[-1] == date(2026, 12, 31)


def test_grid_follows_the_current_profiles_cadence_not_the_old_one():
    # Old profile is biweekly (P=26, gross 8000 -> taxable 7450 -> withholding 2235); the
    # CURRENT one is semi-monthly, so the grid is the 24 real paydays and the old rate is
    # applied to the 12 pre-Jul-1 ones of THAT grid (Jan 15 … Jun 30).
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[
            Profile(date(2026, 7, 1), D("360000")),
            Profile(date(2025, 1, 1), D("208000"), periods=26),
        ],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert isinstance(result, WithholdingEstimate)
    assert result.warnings == []
    assert result.checks_total == 24
    assert result.salary_projected == D("77580.00")  # 12 x 2235 + 12 x 4230
    assert result.salary_gross_projected == D("276000.00")  # 12 x 8000 + 12 x 15000


# --- one payroll start (2026-09-23 spec §W1): a grid check ON OR BEFORE a person's first
# profile's effective date pays nothing and is not counted — a real semi-monthly check pays the
# half-month that ENDS on it, so a job that starts on the 1st is first paid on the 15th (or the
# business day before it). The 2026 paydays open Jan 15, Jan 30, Feb 13, Feb 27, Mar 13, Mar 31, …

EARLY_MAR1 = (
    "your checks on or before Mar 1, the first paycheck profile's start, count as $0 — add a "
    "profile for an earlier job or salary to include them"
)


def test_checks_on_or_before_the_first_profile_count_as_zero_and_are_not_counted():
    # A profile effective Mar 1 prices nothing before it: Jan 15, Jan 30, Feb 13 and Feb 27 are
    # fenced, the first counted check is Mar 13 (Mar 15 is a Sunday), and 20 of the 24 paydays
    # count. today == the final check date, so every counted check is elapsed (boundary
    # inclusive).
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[Profile(date(2026, 3, 1), D("240000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert (result.checks_elapsed, result.checks_total) == (20, 20)
    assert result.salary_ytd == D("56100.00")  # 20 x 2805, not 24 x 2805
    assert result.salary_gross_projected == D("200000.00")  # 20 x 10000
    assert result.salary_first_check == date(2026, 3, 13)
    assert result.salary_starts_on == date(2026, 3, 1)
    assert result.warnings == [EARLY_MAR1]
    assert result.salary_early_note == EARLY_MAR1


def test_a_first_profile_after_the_tax_year_names_its_own_year():
    # A job that starts next Jan 1 pays nothing this year — and "on or before Jan 1" alone
    # would read as this year's Jan 1 (review nit).
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2027, 1, 1), D("240000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert (result.checks_elapsed, result.checks_total) == (0, 0)
    assert result.salary_early_note == (
        "your checks on or before Jan 1, 2027, the first paycheck profile's start, count as $0 "
        "— add a profile for an earlier job or salary to include them"
    )


def test_a_check_dated_on_the_start_day_is_not_counted():
    # Mar 13 is a payday (Mar 15 is a Sunday, moved back to Fri): the fence is inclusive, so a
    # job starting Mar 13 is not paid on it. Jan 15, Jan 30, Feb 13, Feb 27 and Mar 13 count as
    # $0, 24 - 5 = 19 checks count, and the first is Mar 31.
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[Profile(date(2026, 3, 13), D("240000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.checks_total == 19
    assert result.salary_first_check == date(2026, 3, 31)
    assert result.salary_starts_on == date(2026, 3, 13)


def test_a_future_start_profile_has_no_elapsed_checks():
    # today precedes every check AND the profile: nothing has been paid, and the projection
    # counts only the 20 paydays after the start, Mar 13 … Dec 31 (never a borrowed full year).
    result = estimate(
        year=2026,
        today=date(2026, 1, 5),
        profiles=[Profile(date(2026, 3, 1), D("240000"))],
        past_vests=[],
        future_vests=[(date(2026, 9, 16), 100, D("520"))],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert (result.checks_elapsed, result.checks_total) == (0, 20)
    assert result.salary_ytd == D("0.00")
    assert result.salary_gross_ytd == D("0.00")
    assert result.salary_projected == D("56100.00")  # 20 x 2805
    assert result.vest_fica_ytd == D("0.00")


def test_the_published_grid_facts_are_sums_over_the_counted_checks():
    # W2: each counted check is gross 10000, traditional 5 % = 500, Roth 0, HSA 100 — over the
    # 20 paydays after a Mar 1 start (Mar 13 … Dec 31).
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2026, 3, 1), D("240000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.salary_gross_projected == D("200000.00")  # 20 x 10000
    assert result.salary_trad_401k_projected == D("10000.00")  # 20 x 500
    assert result.salary_roth_401k_projected == D("0.00")
    assert result.salary_hsa_projected == D("2000.00")  # 20 x 100


def test_a_mid_year_raise_is_still_priced_by_date_and_starts_nothing():
    # A first profile before Jan 15 excludes nothing; the Jul 1 raise prices the checks from
    # Jul 15 on (a switch keeps "on or after") — the switch pin above, restated under W1:
    # 12 x 2805 + 12 x 4230 = 84420.
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[Profile(date(2025, 1, 1), D("240000")), Profile(date(2026, 7, 1), D("360000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.salary_projected == D("84420.00")
    assert result.salary_first_check == date(2026, 1, 15)
    assert result.salary_starts_on is None
    assert result.salary_early_note is None
    assert result.warnings == []


def test_vests_without_any_profile_still_compute_against_a_zero_gross():
    # The degraded shape the router hits when every stored profile is fenced out: the salary
    # leg zeroes and warns, but the vest legs are still real money and must be estimated —
    # against a gross of 0, so the whole vest income sits in the FIRST FICA bracket.
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[],
        past_vests=[(date(2026, 6, 17), 100, D("500"))],
        future_vests=[(date(2026, 9, 16), 100, D("520"))],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.salary_ytd == D("0.00")
    assert result.salary_gross_projected == D("0.00")
    assert (result.checks_elapsed, result.checks_total) == (0, 0)
    assert any("paycheck profile" in w for w in result.warnings)
    assert result.vest_income_ytd == D("50000.00")
    assert result.vest_supplemental_ytd == D("16115.00")  # 50000 x 0.3223
    # 50000 x (0.0145 + 0.062 + 0.011): nothing has used the SS cap, so it applies in full.
    assert result.vest_fica_ytd == D("4375.00")
    assert result.vest_income_projected == D("102000.00")
    assert result.vest_supplemental_projected == D("32874.60")  # 102000 x 0.3223
    # 102000 x 0.0145 + 102000 x 0.011 + 102000 x 0.062 = 1479 + 1122 + 6324.
    assert result.vest_fica_projected == D("8925.00")


def test_additional_medicare_tier_rides_the_bracket_walk():
    # Medicare with the 0.9% surtax tier at 200000; salary gross YTD 120000 + a 100000 vest
    # crosses it. medicare: (200000 x 0.0145 + 20000 x 0.0235) - 120000 x 0.0145 = 1630;
    # ss: 168600 x 0.062 (capped) - 120000 x 0.062 = 3013.20; sdi: 100000 x 0.011 = 1100.
    addl_medicare = [(D("0.0145"), D("0")), (D("0.0235"), D("200000"))]
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        past_vests=[(date(2026, 6, 17), 100, D("1000"))],
        future_vests=[],
        medicare=addl_medicare,
        social_security=SS,
        disability=SDI,
    )
    assert result.salary_gross_ytd == D("120000.00")  # 12 paydays by Jul 1 x 10000
    assert result.vest_supplemental_ytd == D("32230.00")  # 100000 x 0.3223
    assert result.vest_fica_ytd == D("5743.20")  # 1630 + 3013.20 + 1100


# --- two-earner block (2026-08-26 spec §5.6) ---

# An MFJ medicare table: 1.45% base, then the 0.9% surtax folded into a 2.35% row at the
# JOINT threshold. The single table below carries the same tier at 200,000.
MEDICARE_MFJ = [(D("0.0145"), D("0")), (D("0.0235"), D("250000"))]
MEDICARE_SINGLE = [(D("0.0145"), D("0")), (D("0.0235"), D("200000"))]

PARTNER_MISSING = (
    "partner withholding not entered — their W-2 withholding counts as 0 until you enter it"
)


def run(**over):
    """`estimate` with the salary/vest legs SILENCED — these tests are about the two-earner
    block only, and `warnings` is most of what they assert on.

    Silenced, not empty: `profiles=[]` is not neutral, it raises NO_PROFILES_WARNING, which
    would sit in every list below and hide the one warning under test. One ordinary profile
    and no vests is the quiet configuration.
    """
    kwargs = dict(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    kwargs.update(over)
    return estimate(**kwargs)


def test_additional_medicare_tier_is_read_off_the_stored_table():
    assert additional_medicare_tier(MEDICARE_MFJ) == (D("0.0090"), D("250000"))
    assert additional_medicare_tier(MEDICARE_SINGLE) == (D("0.0090"), D("200000"))
    # A flat table has no tier at all, and neither does an empty one.
    assert additional_medicare_tier(MEDICARE) is None
    assert additional_medicare_tier([]) is None
    # A terminal 0-rate row (the SS wage-base shape) is a CAP, not a surtax tier.
    assert additional_medicare_tier(SS) is None


def test_additional_medicare_gap_is_the_two_earner_trap_in_dollars():
    # 240k + 150k = 390k combined. Owed on a joint return: (390000 - 250000) x 0.9% = 1260.
    # Withheld by the two employers: only the 40k above ONE employer's 200k = 360. The
    # 900.00 difference is the trap: neither salary alone crosses 200k of its own employer's
    # wages far enough to cover a joint liability that starts at 250k.
    result = run(medicare=MEDICARE_MFJ, primary_wages=D("240000"), partner_wages=D("150000"))
    assert result.additional_medicare_gap == D("900.00")


def test_additional_medicare_gap_is_zero_for_one_earner_on_a_single_table():
    # The self-cancelling case, and the reason the single path needs no branch: one earner's
    # owed side and their employer's withheld side are the SAME expression.
    result = run(medicare=MEDICARE_SINGLE, primary_wages=D("390000"), partner_wages=ZERO_D)
    assert result.additional_medicare_gap == D("0.00")


def test_additional_medicare_gap_goes_negative_when_one_earner_carries_the_household():
    # 390k from one job on a JOINT table: the employer withholds above its own 200k while
    # the return only owes above 250k, so 450.00 is over-withheld. Signed, not clamped.
    result = run(medicare=MEDICARE_MFJ, primary_wages=D("390000"), partner_wages=ZERO_D)
    assert result.additional_medicare_gap == D("-450.00")


def test_additional_medicare_gap_is_zero_without_a_surtax_tier():
    result = run(medicare=MEDICARE, primary_wages=D("240000"), partner_wages=D("150000"))
    assert result.additional_medicare_gap == D("0.00")


def test_partner_withholding_sums_both_jurisdictions():
    result = run(
        medicare=MEDICARE_MFJ,
        primary_wages=D("240000"),
        partner_wages=D("150000"),
        partner_withheld_fed=D("18000"),
        partner_withheld_state=D("6000"),
    )
    assert result.partner_withheld_total == D("24000.00")
    assert result.warnings == []


def test_partner_with_wages_but_no_withholding_entered_warns_and_counts_zero():
    # Entered-not-simulated is the whole asymmetry of this leg: an empty field is a 0, and
    # a silent 0 here would understate the household's withholding without saying so.
    result = run(medicare=MEDICARE_MFJ, primary_wages=D("240000"), partner_wages=D("150000"))
    assert result.partner_withheld_total == D("0.00")
    assert result.warnings == [PARTNER_MISSING]


def test_one_entered_jurisdiction_is_enough_to_silence_the_warning():
    # Zero state withholding is a real answer (a no-income-tax state, or a W-4 that zeroed
    # it); only BOTH fields being unset means "not entered".
    result = run(
        medicare=MEDICARE_MFJ,
        primary_wages=D("240000"),
        partner_wages=D("150000"),
        partner_withheld_fed=D("18000"),
    )
    assert result.partner_withheld_total == D("18000.00")
    assert result.warnings == []


def test_no_partner_means_no_warning_and_no_partner_total():
    result = run(medicare=MEDICARE_MFJ, primary_wages=D("240000"))
    assert result.partner_withheld_total == D("0.00")
    assert result.warnings == []


def test_single_earner_defaults_leave_the_estimate_byte_identical():
    # The whole point of the defaults: the existing single-earner call site passes none of
    # the new arguments and gets exactly today's object back.
    base = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert base.salary_ytd == D("33660.00")  # 12 paydays by Jul 1 x 2805
    assert base.salary_projected == D("67320.00")
    assert base.partner_withheld_total == D("0.00")
    assert base.additional_medicare_gap == D("0.00")
    assert base.warnings == []


# --- the SIMULATED partner leg (2026-08-27 spec §4.2) ---

PARTNER_EARLY = (
    "your partner's checks on or before Mar 1, the first paycheck profile's start, count as $0 "
    "— add a profile for an earlier job or salary to include them"
)
PARTNER_TRACKER_IGNORED = (
    "partner withholding simulated from their paycheck profile — the entered "
    "w2_fed_withholding / w2_state_withholding rows are ignored"
)


def partner_profile(effective=date(2025, 1, 1)):
    """The partner's check, chosen to be hand-derivable next to the primary's: 150000 / 24
    = 6250 gross, NOTHING pre-tax, 20% all-in -> 1250.00 withheld a check."""
    return Profile(
        effective,
        D("150000"),
        withholding=D("0.20"),
        trad=D("0"),
        dv=D("0"),
        hsa=D("0"),
    )


def test_partner_profile_simulates_their_leg_exactly_like_the_primarys():
    result = run(
        medicare=MEDICARE_MFJ,
        primary_wages=D("240000"),
        partner_wages=D("150000"),
        partner_profiles=[partner_profile()],
    )
    assert result.partner_source == "simulated"
    # 12 of 24 paydays have landed on 2026-07-01, Jan 15 … Jun 30 (the salary-leg tests' own
    # grid).
    assert result.partner_checks_elapsed == 12
    assert result.partner_checks_total == 24
    assert result.partner_salary_ytd == D("15000.00")  # 12 x 1250
    assert result.partner_salary_projected == D("30000.00")  # 24 x 1250
    # The primary's leg does not move: two legs, one grid rule, no interference.
    assert result.salary_ytd == D("33660.00")  # 12 x 2805
    assert result.salary_projected == D("67320.00")
    # The gap reads WAGES, never the simulation — 240k + 150k against the 250k MFJ tier.
    assert result.additional_medicare_gap == D("900.00")
    assert result.warnings == []


def test_a_partner_profile_silences_the_not_entered_nag():
    # The nag exists to say "we counted zero because you told us nothing". With a profile
    # there IS an answer, so the sentence would be a lie.
    result = run(
        medicare=MEDICARE_MFJ,
        primary_wages=D("240000"),
        partner_wages=D("150000"),
        partner_profiles=[partner_profile()],
    )
    assert PARTNER_MISSING not in result.warnings


def test_a_partner_profile_ignores_their_entered_tracker_rows_with_a_note():
    # ONE source of truth at a time (spec §4.2): no blending, and the note says so rather
    # than letting 24000 quietly vanish from a total the user has been watching.
    result = run(
        medicare=MEDICARE_MFJ,
        primary_wages=D("240000"),
        partner_wages=D("150000"),
        partner_withheld_fed=D("18000"),
        partner_withheld_state=D("6000"),
        partner_profiles=[partner_profile()],
    )
    assert result.partner_source == "simulated"
    assert result.partner_withheld_total == D("0.00")
    assert result.partner_salary_projected == D("30000.00")
    assert result.warnings == [PARTNER_TRACKER_IGNORED]


def test_a_partner_profile_effective_mid_year_zeroes_their_earlier_checks():
    # The primary's own W1 rule, worded for the other person: the checks before the partner's
    # first profile pay nothing and are not counted (2026-09-23 spec §W1).
    result = run(
        medicare=MEDICARE_MFJ,
        primary_wages=D("240000"),
        partner_wages=D("150000"),
        partner_profiles=[partner_profile(date(2026, 3, 1))],
    )
    assert result.warnings == [PARTNER_EARLY]
    assert result.partner_early_note == PARTNER_EARLY
    # Mar 13 … Jun 30 have landed by Jul 1: 8 of the 20 counted checks (Mar 13 … Dec 31).
    assert (result.partner_checks_elapsed, result.partner_checks_total) == (8, 20)
    assert result.partner_salary_ytd == D("10000.00")  # 8 x 1250
    assert result.partner_salary_projected == D("25000.00")  # 20 x 1250
    assert result.partner_gross_projected == D("125000.00")  # 20 x 6250
    assert result.partner_first_check == date(2026, 3, 13)
    assert result.partner_starts_on == date(2026, 3, 1)


def test_the_early_check_sentences_name_the_people_when_the_router_does():
    result = run(
        profiles=[Profile(date(2026, 3, 1), D("240000"))],
        partner_profiles=[partner_profile(date(2026, 9, 1))],
        partner_wages=D("150000"),
        primary_name="Edward",
        partner_name="Grace",
    )
    assert result.warnings == [
        "Edward's checks on or before Mar 1, the first paycheck profile's start, count as $0 "
        "— add a profile for an earlier job or salary to include them",
        "Grace's checks on or before Sep 1, the first paycheck profile's start, count as $0 "
        "— add a profile for an earlier job or salary to include them",
    ]
    assert result.salary_early_note == result.warnings[0]
    assert result.partner_early_note == result.warnings[1]
    # Grace from Sep 1: 8 paydays from Sep 15, none of them landed by Jul 1.
    assert (result.partner_checks_elapsed, result.partner_checks_total) == (0, 8)


def test_no_partner_profile_leaves_the_entered_fallback_exactly_as_it_was():
    # THE pin: absent a profile, every partner field reads as it did before this plan.
    result = run(
        medicare=MEDICARE_MFJ,
        primary_wages=D("240000"),
        partner_wages=D("150000"),
        partner_withheld_fed=D("18000"),
        partner_withheld_state=D("6000"),
    )
    assert result.partner_source == "entered"
    assert result.partner_withheld_total == D("24000.00")
    assert result.partner_salary_ytd == D("0.00")
    assert result.partner_salary_projected == D("0.00")
    assert result.partner_checks_elapsed == 0
    assert result.partner_checks_total == 0
    assert result.warnings == []


# --- the per-jurisdiction split (2026-09-09 audit item 3) and the bonus leg (4c/4d) ------
#
# The rates are deliberately 0.20 + 0.06 against an all-in 0.30: the payroll remainder is
# then a real 4% of taxable rather than the zero an exactly-adding pair would hide.
FED = D("0.20")
STATE = D("0.06")


def test_jurisdiction_legs_split_the_salary_checks():
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"), fed=FED, state=STATE)],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    legs = result.jurisdictions
    assert legs is not None
    # Taxable 9350 a check: federal 1870, state 561, and the all-in 2805 leaves 374 of
    # payroll. 12 checks elapsed (Jan 15 … Jun 30), 24 in the year.
    assert legs.federal_ytd == D("22440.00")  # 12 x 1870
    assert legs.federal_projected == D("44880.00")
    assert legs.state_ytd == D("6732.00")  # 12 x 561
    assert legs.state_projected == D("13464.00")
    assert legs.payroll_ytd == D("4488.00")  # 12 x 374
    assert legs.payroll_projected == D("8976.00")
    # The three legs are a PARTITION of the combined total, to the cent.
    assert legs.federal_ytd + legs.state_ytd + legs.payroll_ytd == result.salary_ytd
    assert (
        legs.federal_projected + legs.state_projected + legs.payroll_projected
        == result.salary_projected
    )


def test_vest_and_bonus_legs_land_in_their_own_jurisdictions():
    # One past vest (100 sh @ 500 = 50000) and 20000 of W-2 bonuses.
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"), fed=FED, state=STATE)],
        past_vests=[(date(2026, 6, 17), 100, D("500"))],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
        bonuses=D("20000"),
    )
    legs = result.jurisdictions
    assert legs is not None
    # Federal: salary 22440 (12 x 1870) + vest 22% of 50000 + bonus 22% of 20000.
    assert legs.federal_ytd == D("22440.00") + D("11000.00") + D("4400.00")
    # State: salary 6732 (12 x 561) + vest 10.23% of 50000 + bonus 6.6% of 20000 (the CA bonus
    # rate, not the 10.23% stock one).
    assert legs.state_ytd == D("6732.00") + D("5115.00") + D("1320.00")
    # Payroll gets what is left: the salary remainder (12 x 374) plus BOTH marginal FICA legs —
    # the bonus's 20000 x 0.0875 = 1750 over 120000 of gross, still under the SS cap.
    assert legs.payroll_ytd == D("4488.00") + result.vest_fica_ytd + D("1750.00")


def test_bonus_leg_is_22_and_6_6_plus_marginal_fica():
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
        bonuses=D("50000"),
    )
    assert result.bonus_income == D("50000.00")
    # 22% federal + 6.6% CA = 14300, plus marginal FICA on top of the 120000 of salary
    # gross behind today (12 paydays): medicare 50000 x 0.0145 = 725, SDI 50000 x 0.011 = 550,
    # and SS only up to the 168600 cap — (168600 - 120000) x 0.062 = 3013.20 — so 4288.20.
    assert result.bonus_withheld_ytd == D("18588.20")
    # The PROJECTION stacks the same bonus on the full year's 240000 of gross, where the
    # SS wage base is already spent: medicare + SDI only, 50000 x 0.0255 = 1275.
    assert result.bonus_withheld_projected == D("15575.00")
    assert result.bonus_source == "estimated"


def test_bonus_leg_stacks_under_the_vests_in_the_fica_walk():
    # The vest leg's FICA is computed ON TOP of salary + bonuses, so the two legs still
    # telescope to one year's FICA rather than both claiming the same wage-base room.
    without = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        past_vests=[(date(2026, 6, 17), 100, D("500"))],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    withb = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        past_vests=[(date(2026, 6, 17), 100, D("500"))],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
        bonuses=D("50000"),
    )
    # gross 120000 + bonus 50000 = 170000 is already past the 168600 SS cap, so the vest leg
    # keeps no SS base at all: 50000 x 0.0255 = 1275. Without the bonus it stacks on 120000
    # alone and keeps 48600 of base: 725 + 48600 x 0.062 + 550 = 725 + 3013.20 + 550.
    assert withb.vest_fica_ytd == D("1275.00")
    assert without.vest_fica_ytd == D("4288.20")
    # Whoever claims which slice, the two legs telescope to ONE walk over the year's
    # wages: FICA(120000 + 50000 + 50000) - FICA(120000) = 1450 + 3013.20 + 1100 = 5563.20.
    assert (withb.bonus_withheld_ytd - D("14300.00")) + withb.vest_fica_ytd == D("5563.20")


def test_entered_bonus_withholding_overrides_the_computed_leg():
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"), fed=FED, state=STATE)],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
        bonuses=D("50000"),
        bonus_withholding=D("20000"),
    )
    # The entered actual IS the leg, in both columns — a paystub is not a projection.
    assert result.bonus_withheld_ytd == D("20000.00")
    assert result.bonus_withheld_projected == D("20000.00")
    assert result.bonus_source == "entered"
    legs = result.jurisdictions
    assert legs is not None
    # It is split in the proportions the estimate would have used: 11000 : 3300 : 4288.20 of
    # 18588.20 (the bonus's FICA over 120000 of gross, the SS cap biting) -> federal
    # 20000 x 11000 / 18588.20 = 11835.47 on top of the salary leg's 22440 (12 x 1870).
    assert legs.federal_ytd == D("22440.00") + D("11835.47")
    partition = legs.federal_ytd + legs.state_ytd + legs.payroll_ytd
    assert partition == result.salary_ytd + D("20000.00")


def test_supplemental_tier_switches_to_37_percent_above_a_million():
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        # 1000 sh @ 200 = 200000 of vest income, on top of 900000 of bonuses.
        past_vests=[(date(2026, 3, 16), 1000, D("200"))],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
        bonuses=D("900000"),
    )
    # Bonuses come first in the year's cumulative supplemental wages, so they are all under
    # the line: 900000 x 0.22. The vest then splits 100000 at 22% and 100000 at 37%.
    assert result.vest_supplemental_ytd == D("59000.00") + D("20460.00")
    assert any("1,000,000" in w and "37%" in w for w in result.warnings)


def test_supplemental_tier_is_silent_below_the_line():
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"))],
        past_vests=[(date(2026, 6, 17), 100, D("500"))],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    # The pre-batch figure, unmoved: 50000 x (0.22 + 0.1023).
    assert result.vest_supplemental_ytd == D("16115.00")
    assert result.warnings == []
    assert result.bonus_income == D("0.00")
    assert result.bonus_withheld_ytd == D("0.00")


def test_two_rates_bigger_than_the_all_in_one_warn_instead_of_clamping():
    # 25% federal + 10% state against an all-in 30%: payroll is the REMAINDER, so it comes
    # out negative — which is not a number to hide, it means one of the three rates is wrong.
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"), fed=D("0.25"), state=D("0.10"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    legs = result.jurisdictions
    assert legs is not None
    # 9350 taxable a check: 2337.50 federal + 935.00 state against 2805.00 all-in leaves
    # -467.50 a check, x 12 elapsed.
    assert legs.payroll_ytd == D("-5610.00")
    assert legs.payroll_projected == D("-11220.00")  # x 24
    assert any("payroll (FICA) leg is negative" in w for w in result.warnings)
    # Still a partition, sign and all — the card shows what the rates actually say.
    assert legs.federal_ytd + legs.state_ytd + legs.payroll_ytd == result.salary_ytd


def test_no_split_when_either_rate_is_missing():
    for fed, state in ((FED, None), (None, STATE), (None, None)):
        result = estimate(
            year=2026,
            today=date(2026, 7, 1),
            profiles=[Profile(date(2025, 1, 1), D("240000"), fed=fed, state=state)],
            past_vests=[],
            future_vests=[],
            medicare=MEDICARE,
            social_security=SS,
            disability=SDI,
        )
        assert result.jurisdictions is None


def test_no_split_without_a_paycheck_profile_at_all():
    # Nobody has entered a rate, so there is nothing to split BY — and a federal tile built
    # from the vest leg alone would look like an answer about the whole household.
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[],
        past_vests=[(date(2026, 6, 17), 100, D("500"))],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.jurisdictions is None


def test_one_unsplit_profile_on_the_grid_withdraws_the_whole_split():
    # The July raise carries no rates, and it prices half the year's checks: a split that
    # covered only the first eleven would be a federal figure for part of a year.
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[
            Profile(date(2025, 1, 1), D("240000"), fed=FED, state=STATE),
            Profile(date(2026, 7, 1), D("360000")),
        ],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.jurisdictions is None


def test_entered_partner_withholding_lands_in_its_own_jurisdiction():
    result = estimate(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"), fed=FED, state=STATE)],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
        primary_wages=D("240000"),
        partner_wages=D("150000"),
        partner_withheld_fed=D("18000"),
        partner_withheld_state=D("6000"),
    )
    legs = result.jurisdictions
    assert legs is not None
    # Their two figures are literally a federal one and a state one — nothing to model. The
    # salary side is 12 elapsed checks of 1870 / 561 / 374.
    assert legs.federal_ytd == D("22440.00") + D("18000.00")
    assert legs.state_ytd == D("6732.00") + D("6000.00")
    assert legs.payroll_ytd == D("4488.00")


def test_a_simulated_partner_must_carry_rates_too():
    kwargs = dict(
        year=2026,
        today=date(2026, 7, 1),
        profiles=[Profile(date(2025, 1, 1), D("240000"), fed=FED, state=STATE)],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
        partner_wages=D("150000"),
    )
    unsplit = estimate(**kwargs, partner_profiles=[Profile(date(2025, 1, 1), D("120000"))])
    # Their whole all-in leg would otherwise fall into payroll and call it FICA.
    assert unsplit.jurisdictions is None
    split = estimate(
        **kwargs,
        partner_profiles=[Profile(date(2025, 1, 1), D("120000"), fed=FED, state=STATE)],
    )
    legs = split.jurisdictions
    assert legs is not None
    # Their gross is 5000 a check, taxable 4600: federal 920, state 276, all-in 1380 (184 of
    # payroll). Both legs have 12 elapsed checks: 12 x 920, 12 x 276, 12 x 184.
    assert legs.federal_ytd == D("22440.00") + D("11040.00")
    assert legs.state_ytd == D("6732.00") + D("3312.00")
    assert legs.payroll_ytd == D("4488.00") + D("2208.00")
