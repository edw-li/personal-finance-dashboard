"""The ESPP plan's rules as the dashboard checks them (2026-12-06 policy-conformance spec).

Pure functions only: no database, no clock. Every figure is invented (the repo is public).
The usual cast is an offering whose first trading day was Tue Sep 3, 2030 at a 40.00
subscription price, purchases on the last trading day of February and August, and the 15 %
plan discount. Weekdays the tests rely on: 2030-08-30 Fri, 2030-09-03 Tue, 2031-02-28 Fri,
2031-03-03 Mon, 2031-08-29 Fri, 2031-08-31 Sun, 2031-09-01 Mon (Labor Day), 2031-09-02 Tue,
2031-12-08 Mon, 2032-02-27 Fri, 2032-03-01 Mon, 2032-08-31 Tue.
"""

from dataclasses import replace
from datetime import date
from decimal import Decimal

import pytest

from app.models import EsppLot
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


# --- rule A, spec §3: coverage keys on the PURCHASE date ---

FIRST = calc.OfferingInfo(offering_start=date(2030, 9, 3), subscription_price=D("40.00"))
RESET = calc.OfferingInfo(offering_start=date(2031, 3, 3), subscription_price=D("30.00"))


def test_covering_offering_is_the_latest_start_on_or_before_the_purchase():
    offerings = [RESET, FIRST]  # input order does not matter
    assert calc.covering_offering(offerings, date(2030, 8, 30)) is None  # before both
    assert calc.covering_offering(offerings, date(2031, 2, 28)) == FIRST
    assert calc.covering_offering(offerings, date(2031, 3, 3)) == RESET  # on its start: <=
    assert calc.covering_offering(offerings, date(2031, 8, 29)) == RESET


def test_plan_year_rows_prices_each_purchase_from_the_offering_covering_its_purchase_date():
    # The derived rows START on the 1st (Sep 1, 2030 and Mar 1, 2031): days before each
    # offering's first trading day. Keyed on the start, the first row had no offering and
    # the second wore the old price. Keyed on the purchase, Feb 28 is covered by the Sep 3
    # offering and Aug 29 by the Mar 3 reset.
    rows, _ = calc.plan_year_rows(2031, [], [FIRST, RESET], None, None)
    assert [(r.period_end, r.subscription_price, r.offering_start) for r in rows] == [
        (date(2031, 2, 28), D("40.00"), date(2030, 9, 3)),
        (date(2031, 8, 29), D("30.00"), date(2031, 3, 3)),
    ]


# --- the stored closes, and the words a warning prints ---


def test_employer_closes_look_up_a_day_and_the_first_close_on_or_after_it():
    closes = calc.EmployerCloses(
        [
            (date(2031, 3, 3), D("31.2000")),  # Mon; Sat Mar 1 and Sun Mar 2 have none
            (date(2031, 3, 4), D("31.5000")),
            (date(2031, 3, 5), D("0.0000")),  # only a hand edit stores this: it prices nothing
        ]
    )
    assert (closes.oldest_day, closes.newest_day) == (date(2031, 3, 3), date(2031, 3, 4))
    assert closes.close_on(date(2031, 3, 4)) == D("31.5000")
    assert closes.close_on(date(2031, 3, 1)) is None
    assert closes.close_on(date(2031, 3, 5)) is None
    assert closes.first_close_on_or_after(date(2031, 3, 1)) == (date(2031, 3, 3), D("31.2000"))
    assert closes.first_close_on_or_after(date(2031, 3, 4)) == (date(2031, 3, 4), D("31.5000"))


def test_employer_closes_search_at_most_ten_days_ahead():
    closes = calc.EmployerCloses([(date(2031, 3, 12), D("33.0000"))])
    # Mar 2 + 10 days = Mar 12: found. Mar 1 + 10 days = Mar 11: not.
    assert closes.first_close_on_or_after(date(2031, 3, 2)) == (date(2031, 3, 12), D("33.0000"))
    assert closes.first_close_on_or_after(date(2031, 3, 1)) is None
    empty = calc.EmployerCloses()
    assert (empty.oldest_day, empty.newest_day) == (None, None)
    assert empty.first_close_on_or_after(date(2031, 3, 12)) is None


def test_price_text_prints_cents_unless_the_value_needs_more_places():
    assert calc.price_text(D("52.3000")) == "$52.30"
    assert calc.price_text(D("1234.5")) == "$1,234.50"
    assert calc.price_text(D("7.65375")) == "$7.65375"  # a split-adjusted price keeps its places


def test_pct_text_prints_a_rate_without_trailing_zeros():
    assert calc.pct_text(D("0.080000000")) == "8%"
    assert calc.pct_text(D("0.125")) == "12.5%"
    assert calc.pct_text(D("0.10")) == "10%"


def test_first_trading_day_estimate_skips_weekends_new_years_day_and_labor_day():
    assert calc.first_trading_day_estimate(2031, 9) == date(2031, 9, 2)  # Mon Sep 1: Labor Day
    assert calc.first_trading_day_estimate(2030, 9) == date(2030, 9, 3)  # Sun 1, Labor Day Mon 2
    assert calc.first_trading_day_estimate(2031, 3) == date(2031, 3, 3)  # Sat 1, Sun 2
    assert calc.first_trading_day_estimate(2033, 3) == date(2033, 3, 1)  # a Tuesday
    assert calc.first_trading_day_estimate(2031, 1) == date(2031, 1, 2)  # Wed Jan 1: New Year's
    assert calc.first_of_next_month(date(2031, 8, 29)) == date(2031, 9, 1)
    assert calc.first_of_next_month(date(2031, 12, 15)) == date(2032, 1, 1)


# --- rules B, C, H on a stored lot (spec §2, §4): findings, never refusals ---

DISCOUNT = D("0.15")
CLOSE_AUG_29 = calc.EmployerCloses([(date(2031, 8, 29), D("52.3000"))])


def stored_lot(
    purchase_date: date = date(2031, 8, 29),
    qualifying_date: date = date(2032, 9, 4),
    subscription_price: str = "40.00",
    purchase_fmv: str = "52.30",
    purchase_price: str = "34.00",
) -> EsppLot:
    """A transient (never-flushed) espp_lots row; lot_checks only reads its attributes."""
    return EsppLot(
        purchase_date=purchase_date,
        qualifying_date=qualifying_date,
        shares=D("100.0000"),
        subscription_price=D(subscription_price),
        purchase_fmv=D(purchase_fmv),
        purchase_price=D(purchase_price),
    )


def test_lot_checks_are_quiet_on_a_lot_that_follows_the_rules():
    # Grant Sep 3, 2030 and purchase Aug 29, 2031: the first qualifying day is Sep 4, 2032.
    # The FMV is the close, and ceil2(0.85 x min(40.00, 52.30)) = 34.00 is the stored price.
    check = calc.lot_checks(stored_lot(), [FIRST], CLOSE_AUG_29, DISCOUNT)
    assert check == calc.LotCheck(date(2032, 9, 4), None, [])


def test_lot_checks_flag_an_early_qualifying_date_and_an_fmv_off_the_close():
    lot = stored_lot(qualifying_date=date(2032, 9, 3), purchase_fmv="51.90")
    check = calc.lot_checks(lot, [FIRST], CLOSE_AUG_29, DISCOUNT)
    assert check.derived_qualifying_date == date(2032, 9, 4)
    assert check.suggested_fmv == D("52.30000")  # the close, at the lot price family's 5 dp
    assert check.warnings == [
        "Qualifies on Sep 4, 2032, not Sep 3, 2032 — the rule is more than 1 and 2 years",
        "Purchase FMV is the close on the purchase date: $52.30",
    ]


@pytest.mark.parametrize(
    ("purchase_fmv", "flagged"),
    [("52.305", False), ("52.30501", True), ("52.295", False), ("52.29499", True)],
)
def test_lot_checks_allow_the_fmv_half_a_cent_either_side_of_the_close(purchase_fmv, flagged):
    check = calc.lot_checks(stored_lot(purchase_fmv=purchase_fmv), [FIRST], CLOSE_AUG_29, DISCOUNT)
    assert (check.suggested_fmv is not None) == flagged


@pytest.mark.parametrize(
    ("purchase_price", "flagged"),
    [
        # The plan price is ceil2(0.85 x min(40.05, 52.30)) = ceil2(34.0425) = 34.05.
        ("34.05", False),
        ("34.0425", False),  # the old unrounded default, 0.0075 away
        ("34.041", False),  # 0.009 away
        ("34.04", True),  # a whole cent away
        ("34.00", True),
    ],
)
def test_lot_checks_flag_a_price_a_cent_or_more_off_the_plan_price(purchase_price, flagged):
    lot = stored_lot(subscription_price="40.05", purchase_price=purchase_price)
    check = calc.lot_checks(lot, [FIRST], CLOSE_AUG_29, DISCOUNT)
    assert check.warnings == (["Purchase price at the plan discount is $34.05"] if flagged else [])


def test_lot_checks_keep_a_split_adjusted_price_quiet():
    # Bought before a 2-for-1 and a 4-for-1 split at 80.10 / 104.60 / 68.09, so stored as
    # 10.0125 / 13.075 / 8.51125. ceil2(0.85 x 10.0125) = ceil2(8.510625) = 8.52, and 8.51125
    # is 0.00875 from it: under a cent, so no warning.
    lot = stored_lot(subscription_price="10.0125", purchase_fmv="13.075", purchase_price="8.51125")
    check = calc.lot_checks(lot, [FIRST], calc.EmployerCloses(), DISCOUNT)
    assert check.warnings == []


def test_lot_checks_stay_quiet_without_an_offering_or_a_close():
    lot = stored_lot(qualifying_date=date(2032, 8, 30), purchase_fmv="51.90")
    check = calc.lot_checks(lot, [], calc.EmployerCloses(), DISCOUNT)
    assert check == calc.LotCheck(None, None, [])


@pytest.mark.parametrize("offerings", [[], [FIRST]], ids=["no-offering", "covered"])
@pytest.mark.parametrize(
    "purchase",
    [date.max.replace(month=1, day=1), date.max.replace(year=date.max.year - 1)],
    ids=["no-next-year", "anniversary-is-the-last-day"],
)
def test_lot_checks_skip_the_qualifying_rule_where_its_anniversaries_do_not_exist(
    offerings, purchase
):
    # Only a hand edit or an imported typo stores such a year: its first anniversary is
    # past date.max (or is date.max, with no day after it). The list must not 500.
    lot = stored_lot(purchase_date=purchase, qualifying_date=date.max)
    check = calc.lot_checks(lot, offerings, calc.EmployerCloses(), DISCOUNT)
    assert (check.derived_qualifying_date, check.warnings) == (None, [])


def test_earliest_qualifying_day_is_the_day_after_the_purchases_first_anniversary():
    assert calc.earliest_qualifying_day(date(2031, 8, 29)) == date(2032, 8, 30)
    assert calc.earliest_qualifying_day(date(2032, 2, 29)) == date(2033, 3, 1)  # Feb 28 + 1


def test_lot_checks_hold_the_purchase_leg_even_without_an_offering():
    # No offering to derive the grant leg from, but a sale on the purchase's first
    # anniversary is still not MORE than 1 year after it.
    lot = stored_lot(qualifying_date=date(2032, 8, 29))
    check = calc.lot_checks(lot, [], calc.EmployerCloses(), DISCOUNT)
    assert check == calc.LotCheck(
        None,
        None,
        [
            "Qualifies no earlier than Aug 30, 2032, not Aug 29, 2032 — the rule is more than "
            "1 year after the purchase"
        ],
    )


# --- offerings against the stored closes (spec §3) ---

# Fri Aug 30, 2030 closes at 39.50; Sat 31, Sun Sep 1 and Labor Day (Mon Sep 2) have no
# close; Tue Sep 3 closes at 40.00.
GRANT_CLOSES = calc.EmployerCloses(
    [(date(2030, 8, 30), D("39.5000")), (date(2030, 9, 3), D("40.0000"))]
)


def test_offering_checks_move_a_non_trading_start_to_the_first_trading_day_and_its_close():
    check = calc.offering_checks(date(2030, 9, 1), D("39.50000"), GRANT_CLOSES)
    assert (check.suggested_start, check.suggested_price) == (date(2030, 9, 3), D("40.00000"))
    assert check.warnings == [
        "Sep 1, 2030 was not a trading day — the offering's grant date is its first trading "
        "day, Sep 3, 2030",
        "Subscription price is the close on the grant date: $40.00 on Sep 3, 2030",
    ]


def test_offering_checks_allow_half_a_cent_off_the_close():
    # |40.005 - 40.00| = 0.005: not MORE than half a cent.
    quiet = calc.offering_checks(date(2030, 9, 3), D("40.00500"), GRANT_CLOSES)
    assert quiet == calc.OfferingCheck(None, None, [])
    off = calc.offering_checks(date(2030, 9, 3), D("40.00600"), GRANT_CLOSES)
    assert (off.suggested_start, off.suggested_price) == (None, D("40.00000"))
    assert off.warnings == [
        "Subscription price is the close on the grant date: $40.00 on Sep 3, 2030"
    ]


def test_offering_checks_stay_quiet_when_the_closes_cannot_tell():
    # Thu Aug 29, 2030 is before the oldest stored close: nothing to compare against.
    assert calc.offering_checks(date(2030, 8, 29), D("1.00"), GRANT_CLOSES).warnings == []
    # No close from Sep 4 through Sep 14 (Sep 4 + 10 days).
    assert calc.offering_checks(date(2030, 9, 4), D("1.00"), GRANT_CLOSES).warnings == []
    assert calc.offering_checks(date(2030, 9, 3), D("1.00"), calc.EmployerCloses()).warnings == []


def test_the_grant_date_is_the_offerings_first_trading_day_by_the_calendar():
    # Stored Sun Sep 1, 2030, the day before Labor Day: the grant was Tue Sep 3 (rule A),
    # with the closes or without them.
    assert calc.grant_date(date(2030, 9, 1), GRANT_CLOSES) == date(2030, 9, 3)
    assert calc.grant_date(date(2030, 9, 1), calc.EmployerCloses()) == date(2030, 9, 3)
    assert calc.grant_date(date(2030, 9, 3), GRANT_CLOSES) == date(2030, 9, 3)
    # A trading day stands whether or not the history holds its close.
    assert calc.grant_date(date(2030, 8, 29), GRANT_CLOSES) == date(2030, 8, 29)
    assert calc.grant_date(date(2030, 9, 4), GRANT_CLOSES) == date(2030, 9, 4)


def test_a_missing_close_on_the_grant_day_never_moves_the_grant_date():
    # Tue Sep 3, 2030 traded, but the history skips it: the next close (Wed Sep 4) is a gap,
    # not a holiday, so the first qualifying day still counts from Sep 3 (Sep 4, 2032).
    gap = calc.EmployerCloses([(date(2030, 8, 30), D("39.5000")), (date(2030, 9, 4), D("40.2000"))])
    assert calc.grant_date(date(2030, 9, 3), gap) == date(2030, 9, 3)
    assert calc.first_qualifying_day(date(2031, 8, 29), calc.grant_date(date(2030, 9, 3), gap)) == (
        date(2032, 9, 4)
    )
    # Nor does the offering check call the day "not a trading day", or price it from Sep 4.
    assert calc.offering_checks(date(2030, 9, 3), D("1.00"), gap) == calc.OfferingCheck(
        None, None, []
    )


def test_a_close_on_a_day_the_calendar_calls_closed_still_dates_the_grant():
    # A trade the calendar cannot know of (a stored close on Labor Day, Mon Sep 2, 2030)
    # plainly happened: it is the grant day.
    traded = calc.EmployerCloses(
        [(date(2030, 9, 2), D("39.9000")), (date(2030, 9, 3), D("40.0000"))]
    )
    assert calc.grant_date(date(2030, 9, 1), traded) == date(2030, 9, 2)


def test_lot_checks_count_the_two_years_from_the_offerings_first_trading_day():
    # The offering stored Sun Sep 1, 2030 granted on Tue Sep 3: the first qualifying day of
    # the Aug 29, 2031 purchase is max(2032-09-03, 2032-08-29) + 1 day = Sat Sep 4, 2032.
    sunday = calc.OfferingInfo(offering_start=date(2030, 9, 1), subscription_price=D("40.00"))
    lot = stored_lot(qualifying_date=date(2032, 9, 2))  # from the stored Sunday
    check = calc.lot_checks(lot, [sunday], GRANT_CLOSES, DISCOUNT)
    assert check.derived_qualifying_date == date(2032, 9, 4)
    assert check.warnings == [
        "Qualifies on Sep 4, 2032, not Sep 2, 2032 — the rule is more than 1 and 2 years"
    ]
    # No closes at all: the exchange's calendar still dates the grant Tue Sep 3.
    blind = calc.lot_checks(lot, [sunday], calc.EmployerCloses(), DISCOUNT)
    assert (blind.derived_qualifying_date, blind.warnings) == (date(2032, 9, 4), check.warnings)


# --- the price-reset watch (spec §5) ---

WATCH_TODAY = date(2031, 12, 8)  # a Monday
# Feb 28, 2031 closed at 52.30; Aug 29, 2031 at 38.00, below FIRST's 40.00; Mon Sep 1 was
# Labor Day, so September's first close is Tue Sep 2 at 37.50.
WATCH_CLOSES = calc.EmployerCloses(
    [
        (date(2031, 2, 28), D("52.3000")),
        (date(2031, 8, 29), D("38.0000")),
        (date(2031, 9, 2), D("37.5000")),
    ]
)


def test_purchase_dates_add_this_and_next_years_calendar_purchases():
    dates = calc.purchase_dates([date(2030, 8, 30)], [date(2031, 2, 28)], WATCH_TODAY)
    assert dates == {
        date(2030, 8, 30),  # the lot
        date(2031, 2, 28),  # the period end, and Feb 2031's last weekday
        date(2031, 8, 29),
        date(2032, 2, 27),
        date(2032, 8, 31),
    }


def test_reset_watch_flags_the_next_purchase_below_its_subscription_price():
    purchases = calc.purchase_dates([], [], WATCH_TODAY)
    watch = calc.reset_watch([FIRST], purchases, WATCH_CLOSES, D("36.00"), WATCH_TODAY)
    below = watch.below_subscription
    # The next purchase on or after Dec 8, 2031 is Feb 27, 2032, covered by FIRST at 40.00.
    assert (below.purchase_date, below.subscription_price, below.quote) == (
        date(2032, 2, 27),
        D("40.00"),
        D("36.00"),
    )
    assert str(below.gap_pct) == "0.100000"  # (40.00 - 36.00) / 40.00
    # Aug 29, 2031 closed at 38.00 < 40.00 and no offering starts by Oct 13: suggest Tue
    # Sep 2 at its close. Feb 28, 2031 closed above 40.00, so it suggests nothing.
    assert watch.suggested_offerings == [
        calc.ResetSuggestion(date(2031, 8, 29), date(2031, 9, 2), D("37.50000"))
    ]
    assert str(watch.suggested_offerings[0].subscription_price) == "37.50000"


def test_reset_watch_suggests_nothing_once_the_reset_offering_is_stored():
    reset = calc.OfferingInfo(offering_start=date(2031, 9, 2), subscription_price=D("37.50"))
    purchases = calc.purchase_dates([], [], WATCH_TODAY)
    watch = calc.reset_watch([FIRST, reset], purchases, WATCH_CLOSES, D("36.00"), WATCH_TODAY)
    assert watch.suggested_offerings == []  # Sep 2 is within 45 days after Aug 29
    # Feb 27, 2032 is now covered by the reset at 37.50: (37.50 - 36.00) / 37.50 = 0.04.
    assert watch.below_subscription.subscription_price == D("37.50")
    assert str(watch.below_subscription.gap_pct) == "0.040000"


def test_reset_watch_estimates_the_first_trading_day_when_no_close_is_stored_for_it():
    closes = calc.EmployerCloses([(date(2031, 8, 29), D("38.0000"))])
    watch = calc.reset_watch([FIRST], {date(2031, 8, 29)}, closes, None, WATCH_TODAY)
    assert watch.below_subscription is None  # no quote, nothing to compare
    # No close is stored for September, so the start is estimated: Mon Sep 1, 2031 is Labor
    # Day, so Tue Sep 2 — never the holiday itself.
    assert watch.suggested_offerings == [
        calc.ResetSuggestion(date(2031, 8, 29), date(2031, 9, 2), None)
    ]


def test_reset_watch_names_the_first_trading_day_even_when_the_history_skips_it():
    # September's closes skip Tue Sep 2, 2031 (a gap: Labor Day was Sep 1) and resume Wed
    # Sep 3. The suggestion is still the first trading day, Sep 2, with no price to offer —
    # never Sep 3 at its close.
    closes = calc.EmployerCloses(
        [(date(2031, 8, 29), D("38.0000")), (date(2031, 9, 3), D("37.0000"))]
    )
    watch = calc.reset_watch([FIRST], {date(2031, 8, 29)}, closes, None, WATCH_TODAY)
    assert watch.suggested_offerings == [
        calc.ResetSuggestion(date(2031, 8, 29), date(2031, 9, 2), None)
    ]


def test_reset_watch_stays_quiet_at_the_subscription_price_or_without_an_offering():
    purchases = calc.purchase_dates([], [], WATCH_TODAY)
    empty = calc.ResetWatch(None, [])
    at_price = calc.reset_watch([FIRST], purchases, calc.EmployerCloses(), D("40.00"), WATCH_TODAY)
    assert at_price == empty  # 40.00 is not below 40.00
    assert calc.reset_watch([], purchases, WATCH_CLOSES, D("36.00"), WATCH_TODAY) == empty


def test_reset_watch_warning_names_the_ticker_the_prices_and_the_purchase():
    below = calc.BelowSubscription(date(2032, 2, 27), D("40.00000"), D("36.0000"), D("0.100000"))
    assert calc.reset_watch_warning(below, "ACME") == (
        "ACME $36.00 is below your $40.00 subscription price. If the Feb 27, 2032 purchase "
        "closes below it, the plan's reset rule may move you to the next offering"
    )
    assert calc.reset_watch_warning(below, None).startswith("The stock $36.00 is below your")


# --- the planner with recorded purchases (spec §6) ---

# Two recorded purchases under FIRST (40.00): Fri Feb 28, 2031 at an FMV of 52.30, so the
# price is ceil2(0.85 x 40.00) = 34.00; Fri Aug 29, 2031 at 38.00, so ceil2(0.85 x 38.00)
# = 32.30.
LOT_FEB = calc.RecordedLot(
    purchase_date=date(2031, 2, 28),
    shares=D("441.0000"),
    subscription_price=D("40.00000"),
    purchase_fmv=D("52.30000"),
    purchase_price=D("34.00000"),
)
LOT_AUG = calc.RecordedLot(
    purchase_date=date(2031, 8, 29),
    shares=D("184.0000"),
    subscription_price=D("40.00000"),
    purchase_fmv=D("38.00000"),
    purchase_price=D("32.30000"),
)
H1_2031 = "Sep 2030–Feb 2031"
H2_2031 = "Mar–Aug 2031"


def stored_period(
    period_id: int,
    label: str,
    start: date,
    end: date,
    base: str = "60000.00",
    pct: str = "0.250000000",
) -> calc.StoredPeriod:
    return calc.StoredPeriod(
        id=period_id,
        label=label,
        period_start=start,
        period_end=end,
        semi_annual_base=D(base),
        additional_payments=D("0.00"),
        contribution_pct=D(pct),
    )


def test_a_year_with_lots_and_no_stored_periods_models_the_recorded_purchases():
    rows, warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_AUG, LOT_FEB], today=WATCH_TODAY
    )
    assert warnings == []
    assert [(r.label, r.recorded) for r in rows] == [(H1_2031, LOT_FEB), (H2_2031, LOT_AUG)]
    feb = rows[0]
    assert feb.period_id is None and not feb.stored
    assert not feb.illustrative and not feb.contribution_known
    assert (feb.period_start, feb.period_end) == (date(2030, 9, 1), date(2031, 2, 28))
    # The lot's own prices; the covering offering is provenance only.
    assert feb.subscription_price == D("40.00000")
    assert (feb.subscription_source, feb.offering_start) == ("offering", date(2030, 9, 3))
    assert (feb.purchase_fmv, feb.fmv_source) == (D("52.30000"), "lot")
    # No contribution inputs: zeros at the columns' scale.
    assert (f"{feb.semi_annual_base:f}", f"{feb.contribution_pct:f}") == ("0.00", "0.000000000")


def test_a_recorded_purchase_keeps_its_own_prices_under_a_typed_subscription_price():
    rows, _ = calc.plan_year_rows(
        2031, [], [FIRST], None, D("55.00"), lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    assert [(r.subscription_price, r.subscription_source) for r in rows] == [
        (D("40.00000"), "offering"),
        (D("40.00000"), "offering"),
    ]


def test_a_lot_year_omits_a_past_half_with_nothing_bought_and_derives_a_future_one():
    past, warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB], today=WATCH_TODAY
    )
    # Aug 29, 2031 is before Dec 8 and no lot is recorded for it: no row to model, and
    # the page says so rather than dropping the half silently.
    assert [r.label for r in past] == [H1_2031]
    assert warnings == ["No lot is recorded for the Aug 29, 2031 purchase."]
    # On Mon Jun 2, 2031 the August purchase is still ahead: an illustrative row, seeded
    # at 0 because nothing is stored.
    ahead, ahead_warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB], today=date(2031, 6, 2)
    )
    assert [(r.label, r.illustrative, r.recorded) for r in ahead] == [
        (H1_2031, False, LOT_FEB),
        (H2_2031, True, None),
    ]
    assert ahead_warnings == [
        "no stored purchase periods yet — derived rows are seeded at 0; edit and save them below"
    ]


def test_a_stored_period_ending_on_a_lot_is_recorded_and_keeps_its_contributions():
    stored = [stored_period(7, H1_2031, date(2030, 9, 1), date(2031, 2, 28))]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB], today=WATCH_TODAY
    )
    assert warnings == ["No lot is recorded for the Aug 29, 2031 purchase."]
    assert len(rows) == 1  # Aug 29 is past and no lot is recorded for it
    row = rows[0]
    assert (row.period_id, row.stored, row.recorded) == (7, True, LOT_FEB)
    assert row.contribution_known
    assert (row.semi_annual_base, row.contribution_pct) == (D("60000.00"), D("0.250000000"))
    assert (row.purchase_fmv, row.fmv_source) == (D("52.30000"), "lot")


def test_a_stored_period_ending_on_its_calendar_month_end_still_takes_its_lot():
    # Stored with the calendar end, Sun Aug 31, 2031, while the purchase was the last
    # trading day, Fri Aug 29. A period buys in the 10 days up to its end, so the lot is
    # still that period's recorded row; equality would have dropped a real purchase.
    stored = [stored_period(8, H2_2031, date(2031, 3, 1), date(2031, 8, 31))]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    assert warnings == []
    feb, aug = rows
    assert (feb.period_id, feb.recorded, feb.contribution_known) == (None, LOT_FEB, False)
    assert (aug.period_id, aug.stored, aug.recorded) == (8, True, LOT_AUG)
    assert aug.contribution_known
    assert (aug.semi_annual_base, aug.contribution_pct) == (D("60000.00"), D("0.250000000"))
    assert (aug.purchase_fmv, aug.fmv_source) == (D("38.00000"), "lot")
    # The row echoes the STORED period's dates, not the lot's day: the modeler's Save sends
    # a row's dates back, and must not move the period's end.
    assert (aug.period_start, aug.period_end) == (date(2031, 3, 1), date(2031, 8, 31))


def test_a_period_stored_to_feb_29_takes_the_purchase_of_fri_feb_27():
    # 2032 is a leap year: a period stored with its calendar end, Sun Feb 29, still takes
    # the purchase made on the last trading day, Fri Feb 27.
    lot = replace(LOT_FEB, purchase_date=date(2032, 2, 27))
    stored = [stored_period(9, "Sep 2031–Feb 2032", date(2031, 9, 1), date(2032, 2, 29))]
    rows, _ = calc.plan_year_rows(2032, stored, [FIRST], None, None, lots=[lot], today=WATCH_TODAY)
    assert (rows[0].period_id, rows[0].recorded, rows[0].period_end) == (9, lot, date(2032, 2, 29))


def test_a_lot_on_no_periods_purchase_date_is_left_out_with_a_warning():
    # The stored period ends Thu Feb 27, 2031; the lot was bought Fri Feb 28.
    stored = [stored_period(7, H1_2031, date(2030, 9, 1), date(2031, 2, 27))]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB], today=WATCH_TODAY
    )
    assert [(r.period_id, r.recorded) for r in rows] == [(7, None)]
    assert warnings == [
        "No lot is recorded for the Aug 29, 2031 purchase.",
        "the lot purchased Feb 28, 2031 is on no period's purchase date, so the chain leaves "
        "it out — set its period's end to the purchase date",
    ]


def test_a_second_lot_in_one_periods_purchase_window_is_left_out_with_a_warning():
    # Thu Feb 27 and Fri Feb 28, 2031 both fall in the 10 days up to the stored period's
    # end. A period buys once: the later lot is its purchase, and the earlier one says so.
    thursday = replace(LOT_FEB, purchase_date=date(2031, 2, 27), shares=D("10.0000"))
    stored = [stored_period(7, H1_2031, date(2030, 9, 1), date(2031, 2, 28))]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB, thursday], today=WATCH_TODAY
    )
    assert [(r.period_id, r.recorded) for r in rows] == [(7, LOT_FEB)]
    assert warnings == [
        "No lot is recorded for the Aug 29, 2031 purchase.",
        "the lot purchased Feb 27, 2031 is a second purchase for Sep 2030–Feb 2031, so the "
        "chain leaves it out — a period buys once",
    ]


def test_a_period_with_a_mistyped_start_never_takes_the_february_purchase():
    # "Mar–Aug 2031" stored from Sep 1, 2030 by mistake: its dates hold Fri Feb 28, but a
    # period buys at its end — in the 10 days to Aug 29 — so the February lot stays the
    # Sep–Feb half's purchase.
    stored = [stored_period(8, H2_2031, date(2030, 9, 1), date(2031, 8, 29))]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB], today=WATCH_TODAY
    )
    assert warnings == []
    assert [(r.label, r.period_id, r.recorded) for r in rows] == [
        (H1_2031, None, LOT_FEB),
        (H2_2031, 8, None),
    ]


def test_overlapping_periods_never_chain_the_august_lot_before_the_february_one():
    # Two periods stored over August 2031 (anomalous data, passed through verbatim), the
    # later-ending one typed from Sep 1, 2030. The first takes the Aug 29 lot; the second's
    # purchase window (Aug 21–31) holds no other, so the Feb 28 lot is never chained after
    # August: it is left out, and said so.
    stored = [
        stored_period(1, H2_2031, date(2031, 3, 1), date(2031, 8, 29)),
        stored_period(2, "Sep 2030–Aug 2031", date(2030, 9, 1), date(2031, 8, 31)),
    ]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    assert [(r.period_id, r.recorded) for r in rows] == [(1, LOT_AUG), (2, None)]
    assert warnings == [
        "the lot purchased Feb 28, 2031 is on no period's purchase date, so the chain leaves "
        "it out — set its period's end to the purchase date"
    ]


def test_two_lots_in_one_half_each_get_a_row_named_by_purchase_day():
    january = calc.RecordedLot(
        purchase_date=date(2031, 1, 31),  # a Friday
        shares=D("10.0000"),
        subscription_price=D("40.00000"),
        purchase_fmv=D("45.00000"),
        purchase_price=D("34.00000"),
    )
    rows, warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB, january], today=WATCH_TODAY
    )
    assert warnings == ["No lot is recorded for the Aug 29, 2031 purchase."]
    assert [r.label for r in rows] == [
        "Sep 2030–Feb 2031 · Jan 31, 2031",
        "Sep 2030–Feb 2031 · Feb 28, 2031",
    ]


def test_planned_rows_say_where_their_subscription_price_came_from():
    offering_rows, _ = calc.plan_year_rows(2031, [], [FIRST], None, None)
    assert [(r.subscription_source, r.illustrative) for r in offering_rows] == [
        ("offering", True),
        ("offering", True),
    ]
    assert all(r.contribution_known for r in offering_rows)  # nothing recorded
    override_rows, _ = calc.plan_year_rows(2031, [], [FIRST], None, D("55.00"))
    assert {r.subscription_source for r in override_rows} == {"override"}
    quote_rows, _ = calc.plan_year_rows(2031, [], [], D("36.00"), None)
    assert {r.subscription_source for r in quote_rows} == {"latest_price"}


# --- the chain: per-row FMV, recorded rows, the share cap (spec §6) ---


def figures(row: calc.PeriodResult) -> str:
    """A chained row in one line: FMV, price, available, shares, 25k max, over the limit,
    cost, 25k value, carry out, refund."""
    return " ".join(
        str(value)
        for value in (
            row.purchase_fmv,
            row.purchase_price,
            row.available,
            row.shares,
            row.max_shares_25k,
            row.over_limit,
            row.cost,
            row.value_25k,
            row.carry_forward_out,
            row.refund,
        )
    )


def totals(result: calc.ModelerResult) -> str:
    """25k value, out of pocket, FMV of shares, 25k remaining, shares, contributions,
    refunds, contributions complete."""
    t = result.totals
    return " ".join(
        str(value)
        for value in (
            t.total_25k_value,
            t.out_of_pocket_cost,
            t.fmv_of_shares,
            t.remaining_25k,
            t.total_shares,
            t.total_contribution,
            t.total_refund,
            t.contributions_complete,
        )
    )


def test_price_row_fmvs_takes_the_close_on_a_reached_purchase_date_else_the_fallback():
    this_year, _ = calc.plan_year_rows(2031, [], [FIRST], None, None)  # Feb 28, Aug 29
    next_year, _ = calc.plan_year_rows(2032, [], [FIRST], None, None)  # Feb 27, Aug 31
    priced, warnings = calc.price_row_fmvs(this_year + next_year, WATCH_CLOSES, D("36.00"), "quote")
    assert warnings == []
    assert [(r.purchase_fmv, r.fmv_source) for r in priced] == [
        (D("52.3000"), "close"),
        (D("38.0000"), "close"),
        (D("36.00"), "quote"),  # 2032 is past the newest stored close (Sep 2, 2031)
        (D("36.00"), "quote"),
    ]
    typed, _ = calc.price_row_fmvs(next_year, WATCH_CLOSES, D("45.00"), "override")
    assert {(r.purchase_fmv, r.fmv_source) for r in typed} == {(D("45.00"), "override")}
    recorded, _ = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    unchanged, _ = calc.price_row_fmvs(recorded, WATCH_CLOSES, D("36.00"), "quote")
    assert unchanged == recorded  # a lot's FMV is the fact


def test_price_row_fmvs_prices_a_calendar_end_at_the_last_close_in_its_purchase_window():
    # A stored period ending on Sun Aug 31, 2031 bought on Fri Aug 29: no close is stored
    # for a Sunday, so the purchase is the last close in its window — Aug 29's 38.00.
    stored = [stored_period(8, H2_2031, date(2031, 3, 1), date(2031, 8, 31))]
    rows, _ = calc.plan_year_rows(2031, stored, [FIRST], None, None)
    priced, warnings = calc.price_row_fmvs(rows, WATCH_CLOSES, D("36.00"), "quote")
    assert warnings == []
    assert (priced[1].purchase_fmv, priced[1].fmv_source) == (D("38.0000"), "close")
    # On Sat Aug 30 the history ends at Fri Aug 29's close, and that is the purchase too.
    through_friday = calc.EmployerCloses(
        [(date(2031, 2, 28), D("52.3000")), (date(2031, 8, 29), D("38.0000"))]
    )
    priced, warnings = calc.price_row_fmvs(rows, through_friday, D("36.00"), "quote")
    assert (priced[1].purchase_fmv, priced[1].fmv_source, warnings) == (D("38.0000"), "close", [])


def test_price_row_fmvs_says_when_a_reached_purchase_has_no_close_in_its_window():
    # The history reaches past the Aug 29, 2031 purchase (Sep 2) but holds no close from
    # Aug 19 to Aug 29: a gap, so the row takes the quote and says so.
    gap = calc.EmployerCloses([(date(2031, 2, 28), D("52.3000")), (date(2031, 9, 2), D("37.5000"))])
    rows, _ = calc.plan_year_rows(2031, [], [FIRST], None, None)
    priced, warnings = calc.price_row_fmvs(rows, gap, D("36.00"), "quote")
    assert (priced[1].purchase_fmv, priced[1].fmv_source) == (D("36.00"), "quote")
    assert warnings == [
        "no stored close from Aug 19, 2031 to Aug 29, 2031 for Mar–Aug 2031; its FMV is the "
        "latest quote"
    ]


def test_price_row_fmvs_says_when_the_window_misses_the_purchase_days_own_close():
    # The history reaches past the Fri Aug 29, 2031 purchase but skips that day: Mon Aug 25's
    # 40.00 is the last close in the window. Nearer the purchase than the quote, so it
    # prices the row — and says which day it is, never passing for the purchase's own.
    stale = calc.EmployerCloses(
        [
            (date(2031, 2, 28), D("52.3000")),
            (date(2031, 8, 25), D("40.0000")),
            (date(2031, 9, 2), D("37.5000")),
        ]
    )
    rows, _ = calc.plan_year_rows(2031, [], [FIRST], None, None)
    priced, warnings = calc.price_row_fmvs(rows, stale, D("36.00"), "quote")
    assert (priced[1].purchase_fmv, priced[1].fmv_source) == (D("40.0000"), "close")
    assert warnings == [
        "no stored close on Aug 29, 2031 for Mar–Aug 2031; its FMV is the Aug 25, 2031 close"
    ]


def test_overlapping_windows_never_chain_a_later_lot_before_an_earlier_one():
    # "Mar–Aug 2031" mistyped as Feb 20–Mar 5, 2031: its purchase window (Feb 23–Mar 5)
    # overlaps the Sep–Feb period's (Feb 18–28). The Sep–Feb period takes its latest lot, Fri
    # Feb 28; the mistyped one may only take a lot bought after that, so Thu Feb 27's is
    # never chained behind Feb 28's — it is left out, and said so.
    thursday = replace(LOT_FEB, purchase_date=date(2031, 2, 27), shares=D("10.0000"))
    stored = [
        stored_period(7, H1_2031, date(2030, 9, 1), date(2031, 2, 28)),
        stored_period(8, H2_2031, date(2031, 2, 20), date(2031, 3, 5)),
    ]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB, thursday], today=WATCH_TODAY
    )
    assert [(r.period_id, r.recorded) for r in rows] == [(7, LOT_FEB), (8, None)]
    assert warnings == [
        "the lot purchased Feb 27, 2031 is a second purchase for Sep 2030–Feb 2031, so the "
        "chain leaves it out — a period buys once"
    ]


def test_a_lot_left_out_for_its_price_is_still_a_recorded_purchase():
    # Fri Feb 28, 2031's lot has no positive subscription price, so the chain leaves it out —
    # but it IS the half's recorded purchase: no "No lot is recorded" beside it, and no
    # illustrative row for a half that is already behind today.
    zero = replace(LOT_FEB, subscription_price=D("0.00000"))
    left_out = (
        "the lot purchased Feb 28, 2031 has no positive subscription price, so the chain "
        "leaves it out — correct the lot's subscription price"
    )
    rows, warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[zero, LOT_AUG], today=WATCH_TODAY
    )
    assert [(r.label, r.recorded) for r in rows] == [(H2_2031, LOT_AUG)]
    assert warnings == [left_out]
    # The year's only lot left out: both halves are past, neither is modeled.
    rows, warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[zero], today=WATCH_TODAY
    )
    assert rows == []
    assert warnings == ["No lot is recorded for the Aug 29, 2031 purchase.", left_out]


def test_the_reset_watch_never_names_a_calendar_end_that_already_bought_as_coming():
    # Sat Aug 30, 2031: the period stored to Sun Aug 31 bought on Fri Aug 29, yesterday. The
    # next purchase is Feb 27, 2032, never "the Aug 31 purchase".
    today = date(2031, 8, 30)
    purchases = calc.purchase_dates([], [date(2031, 8, 31)], today)
    assert date(2031, 8, 31) not in purchases
    assert date(2031, 8, 29) in purchases
    watch = calc.reset_watch([FIRST], purchases, WATCH_CLOSES, D("36.00"), today)
    assert watch.below_subscription.purchase_date == date(2032, 2, 27)


def test_run_modeler_prices_each_row_at_its_own_fmv():
    # Seeded from a 2030 period: 50000.00 a half at 10%, so each 2031 row contributes
    # 5000.00. Feb 28 closed at 52.30; Aug 29 is past this history, so it takes the quote.
    seed = stored_period(
        1, "Mar–Aug 2030", date(2030, 3, 1), date(2030, 8, 30), base="50000.00", pct="0.10"
    )
    rows, _ = calc.plan_year_rows(2031, [seed], [FIRST], None, None)
    closes = calc.EmployerCloses([(date(2031, 2, 28), D("52.3000"))])
    rows, _ = calc.price_row_fmvs(rows, closes, D("36.00"), "quote")
    result = calc.run_modeler(
        rows, purchase_fmv=D("36.00"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    h1, h2 = result.periods
    # H1: ceil2(0.85 x min(40.00, 52.30)) = 34.00; floor(5000.00 / 34.00) = 147 shares under
    # a floor(25000 / 40.00) = 625 limit; cost 147 x 34.00 = 4998.00; 25k value
    # 147 x 40.00 = 5880.00; carry 5000.00 - 4998.00 = 2.00.
    assert figures(h1) == "52.3000 34.00 5000.00 147 625 False 4998.00 5880.00 2.00 0.00"
    # H2: ceil2(0.85 x min(40.00, 36.00)) = 30.60; available 5000.00 + 2.00 = 5002.00;
    # floor(5002.00 / 30.60) = 163 under floor((25000 - 5880) / 40.00) = 478; cost
    # 163 x 30.60 = 4987.80; 25k value 6520.00; carry 5002.00 - 4987.80 = 14.20.
    assert figures(h2) == "36.00 30.60 5002.00 163 478 False 4987.80 6520.00 14.20 0.00"
    # FMV of shares at each row's own FMV: 147 x 52.30 + 163 x 36.00 = 7688.10 + 5868.00.
    assert totals(result) == "12400.00 9985.80 13556.10 12600.00 310 10000.00 0.00 True"


def test_run_modeler_chains_recorded_purchases_into_the_25k_cap():
    # Both periods 60000.00 at 25% (15000.00 each), each ending on its lot's purchase date.
    stored = [
        stored_period(1, H1_2031, date(2030, 9, 1), date(2031, 2, 28)),
        stored_period(2, H2_2031, date(2031, 3, 1), date(2031, 8, 29)),
    ]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    assert warnings == []
    result = calc.run_modeler(
        rows, purchase_fmv=D("36.00"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    h1, h2 = result.periods
    # H1: the lot's 441 shares at 34.00; cost 441 x 34.00 = 14994.00 of 15000.00, so 6.00
    # carries; 25k value 441 x 40.00 = 17640.00.
    assert figures(h1) == "52.30000 34.00000 15000.00 441 625 False 14994.00 17640.00 6.00 0.00"
    # H2: floor((25000 - 17640) / 40.00) = 184 = the lot's shares, so the cap binds: cost
    # 184 x 32.30 = 5943.20 of 15006.00 and 15006.00 - 5943.20 = 9062.80 is refunded.
    assert figures(h2) == "38.00000 32.30000 15006.00 184 184 True 5943.20 7360.00 0.00 9062.80"
    assert (h1.shares_before_limit, h2.shares_before_limit) == (441, 464)  # floor(15006/32.30)
    # FMV of shares: 441 x 52.30 + 184 x 38.00 = 23064.30 + 6992.00 = 30056.30.
    assert totals(result) == "25000.00 20937.20 30056.30 0.00 625 30000.00 9062.80 True"


def test_run_modeler_takes_a_recorded_purchase_without_a_period_as_shares_only():
    rows, _ = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    result = calc.run_modeler(
        rows, purchase_fmv=D("36.00"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    h1, h2 = result.periods
    assert figures(h1) == "52.30000 34.00000 None 441 625 False None 17640.00 None None"
    assert figures(h2) == "38.00000 32.30000 None 184 184 True None 7360.00 None None"
    assert h1.contribution is None
    # The cash sums cover no row, so they are 0.00 and the totals say they are incomplete.
    assert totals(result) == "25000.00 0.00 30056.30 0.00 625 0.00 0.00 False"


def test_run_modeler_caps_a_purchase_at_120000_shares():
    row = calc.RowPlan(
        period_id=None,
        stored=False,
        label=H2_2031,
        period_start=date(2031, 3, 1),
        period_end=date(2031, 8, 29),
        semi_annual_base=D("200000.00"),
        additional_payments=D("0.00"),
        contribution_pct=D("0.25"),
        subscription_price=D("0.20"),
        offering_start=None,
    )
    result = calc.run_modeler(
        [row], purchase_fmv=D("0.25"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    (only,) = result.periods
    # ceil2(0.85 x 0.20) = 0.17; floor(50000.00 / 0.17) = 294117 shares of cash, the 25k
    # limit allows floor(25000 / 0.20) = 125000, and the plan caps a purchase at 120000.
    # Cost 120000 x 0.17 = 20400.00; 25k value 120000 x 0.20 = 24000.00; the cap binds, so
    # 50000.00 - 20400.00 = 29600.00 is refunded.
    assert only.shares_before_limit == 294117
    assert figures(only) == "0.25 0.17 50000.00 120000 125000 True 20400.00 24000.00 0.00 29600.00"


def test_run_modeler_clamps_a_recorded_purchase_its_period_could_not_have_paid_for():
    # 4000.00 at 25% puts in 1000.00; the lot cost 441 x 34.00 = 14994.00.
    stored = [stored_period(1, H1_2031, date(2030, 9, 1), date(2031, 2, 28), base="4000.00")]
    rows, _ = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB], today=WATCH_TODAY
    )
    result = calc.run_modeler(
        rows, purchase_fmv=D("36.00"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    assert (result.periods[0].carry_forward_out, result.periods[0].refund) == (
        D("0.00"),
        D("0.00"),
    )
    assert result.warnings == [
        "Sep 2030–Feb 2031: the recorded purchase cost $14,994.00, more than the $1,000.00 "
        "its stored period put in — check the period's pay and rate"
    ]


def test_run_modeler_never_plans_negative_shares_after_a_recorded_purchase_over_the_limit():
    # The February lot typed with a zero too many (625 x 10 shares at 40.00): a fact the
    # chain counts in full, so nothing of the limit is left for the stored Mar–Aug period.
    typo = replace(LOT_FEB, shares=D("625") * 10)
    stored = [stored_period(2, H2_2031, date(2031, 3, 1), date(2031, 8, 29))]
    rows, _ = calc.plan_year_rows(2031, stored, [FIRST], None, None, lots=[typo], today=WATCH_TODAY)
    result = calc.run_modeler(
        rows, purchase_fmv=D("36.00"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    h1, h2 = result.periods
    assert h1.period.recorded == typo
    # H2: 15000.00 put in buys floor(15000.00 / 30.60) = 490 shares of cash, but no share
    # of the limit: 0 shares at 0.00, and all of the 15000.00 is refunded.
    assert h2.shares_before_limit == 490
    assert figures(h2) == "36.00 30.60 15000.00 0 0 True 0.00 0.00 0.00 15000.00"
    assert result.warnings == [
        "Sep 2030–Feb 2031: the recorded purchase counts $250,000.00 toward the $25,000.00 "
        "limit, more than the $25,000.00 left — check the lot's shares and subscription price"
    ]


def test_run_modeler_refuses_a_row_without_an_fmv():
    rows, _ = calc.plan_year_rows(2032, [], [FIRST], None, None)
    with pytest.raises(ValueError, match="without an FMV"):
        calc.run_modeler(rows, purchase_fmv=None, carry_forward=D("0.00"), discount=DISCOUNT)


# --- the "assume a reset" toggle (spec §5) ---


def test_assume_resets_moves_later_purchases_to_a_hypothetical_offering():
    rows, _ = calc.plan_year_rows(2032, [], [FIRST], None, None)  # Feb 27, Aug 31, 2032
    rows, _ = calc.price_row_fmvs(rows, calc.EmployerCloses(), D("36.0000"), "quote")
    reset = calc.assume_resets(rows, WATCH_TODAY)
    assert reset[0] == rows[0]  # the purchase that would trigger it keeps its offering
    aug = reset[1]
    # The Feb 27 FMV (36.00) is below its 40.00 subscription price: the next offering's
    # price is that FMV, granted Mon Mar 1, 2032 (estimated: no close is stored yet).
    assert (aug.subscription_price, aug.offering_start, aug.subscription_source) == (
        D("36.0000"),
        date(2032, 3, 1),
        "assumed_reset",
    )


def test_assume_resets_leaves_past_typed_and_at_price_purchases_alone():
    rows, _ = calc.plan_year_rows(2032, [], [FIRST], None, None)
    rows, _ = calc.price_row_fmvs(rows, calc.EmployerCloses(), D("36.0000"), "quote")
    # On Mon Mar 15, 2032 the February purchase has happened: no assumption about it.
    assert calc.assume_resets(rows, date(2032, 3, 15)) == rows
    # A typed subscription price prices every row: nothing to reset.
    typed, _ = calc.plan_year_rows(2032, [], [FIRST], None, D("40.00"))
    typed, _ = calc.price_row_fmvs(typed, calc.EmployerCloses(), D("36.0000"), "quote")
    assert calc.assume_resets(typed, WATCH_TODAY) == typed
    # An FMV at the subscription price is not below it.
    at_price, _ = calc.price_row_fmvs(rows, calc.EmployerCloses(), D("40.00"), "quote")
    assert calc.assume_resets(at_price, WATCH_TODAY) == at_price


def test_assume_resets_keeps_a_reset_offering_the_user_stored():
    # On Wed Jan 15, 2031 the Feb 28 purchase is ahead and below FIRST's 40.00, but Aug 29
    # belongs to the stored RESET offering (Mar 3, 2031 at 30.00) already.
    rows, _ = calc.plan_year_rows(2031, [], [FIRST, RESET], None, None)
    rows, _ = calc.price_row_fmvs(rows, calc.EmployerCloses(), D("36.0000"), "quote")
    assert calc.assume_resets(rows, date(2031, 1, 15)) == rows


# --- the carry into a year (spec §6) ---


def carry_lot(day: date, shares: str, fmv: str, price: str) -> calc.RecordedLot:
    return calc.RecordedLot(day, D(shares), D("40.00000"), D(fmv), D(price))


# 2031 at 60000.00 a half and 15%: 9000.00 per purchase.
CARRY_PERIODS = [
    stored_period(1, H1_2031, date(2030, 9, 1), date(2031, 2, 28), pct="0.15"),
    stored_period(2, H2_2031, date(2031, 3, 1), date(2031, 8, 29), pct="0.15"),
]
CARRY_LOTS = [
    carry_lot(date(2031, 2, 28), "264", "52.30", "34.00"),
    carry_lot(date(2031, 8, 29), "279", "38.00", "32.30"),
]


def carry_into_2032(periods, lots, offerings=None, quote: str | None = "36.00") -> Decimal:
    return calc.carry_into_year(
        2032,
        periods,
        [FIRST] if offerings is None else offerings,
        lots,
        calc.EmployerCloses(),
        None if quote is None else D(quote),
        DISCOUNT,
        WATCH_TODAY,
    )


def test_carry_into_year_is_the_previous_years_last_known_carry():
    # 264 x 34.00 = 8976.00 of 9000.00 leaves 24.00; 279 x 32.30 = 9011.70 of 9024.00
    # leaves 12.30.
    assert str(carry_into_2032(CARRY_PERIODS, CARRY_LOTS)) == "12.30"


def test_carry_into_year_is_zero_when_the_last_carry_is_not_known():
    assert str(carry_into_2032([], [])) == "0.00"  # nothing stored or recorded
    # The lots alone: no stored period says what was contributed.
    assert carry_into_2032([], CARRY_LOTS) == D("0")
    # Only the February period is stored: August 2031 is a derived row, not a fact.
    assert carry_into_2032(CARRY_PERIODS[:1], []) == D("0")
    # Nothing can price 2031: no offering and no quote.
    assert carry_into_2032(CARRY_PERIODS, [], offerings=[], quote=None) == D("0")
    # Only February 2031 is recorded: the year's chain stops before its August purchase,
    # so February's leftover is not what carried into 2032.
    assert carry_into_2032(CARRY_PERIODS[:1], CARRY_LOTS[:1]) == D("0")


# --- the period's rate against the paycheck (spec §7) ---

# The participant's paycheck rate: 10% from Jan 1, 2031, then 20% from Jan 1, 2032. Any order.
TIMELINE = [(date(2032, 1, 1), D("0.200000000")), (date(2031, 1, 1), D("0.100000000"))]


def test_period_rate_check_names_a_coming_period_stored_at_another_rate():
    # Sep 2031–Feb 2032 starts under the 10% profile and is stored at 8%.
    profile_pct, warning = calc.period_rate_check(
        date(2031, 9, 1), date(2032, 2, 27), D("0.080000000"), TIMELINE, WATCH_TODAY
    )
    assert profile_pct == D("0.100000000")
    assert warning == "This period is stored at 8% but your paycheck deducts 10%"


def test_period_rate_check_is_quiet_when_the_rates_agree():
    # Mar–Aug 2032 starts under the 20% profile and is stored at 20%.
    assert calc.period_rate_check(
        date(2032, 3, 1), date(2032, 8, 31), D("0.200000000"), TIMELINE, WATCH_TODAY
    ) == (D("0.200000000"), None)


def test_period_rate_check_is_null_for_a_purchased_period_or_no_profile_in_force():
    # Aug 29, 2031 is before Dec 8, 2031: that period has purchased.
    assert calc.period_rate_check(
        date(2031, 3, 1), date(2031, 8, 29), D("0.080000000"), TIMELINE, WATCH_TODAY
    ) == (None, None)
    # Only the 2032 profile exists, and it starts after Sep 1, 2031: it funded none of it.
    later_only = TIMELINE[:1]
    assert calc.period_rate_check(
        date(2031, 9, 1), date(2032, 2, 27), D("0.080000000"), later_only, WATCH_TODAY
    ) == (None, None)
    assert calc.period_rate_check(
        date(2031, 9, 1), date(2032, 2, 27), D("0.080000000"), [], WATCH_TODAY
    ) == (None, None)
