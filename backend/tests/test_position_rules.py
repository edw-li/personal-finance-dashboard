"""The rules for one holding of a linked brokerage account (2026-12-18 positions spec §5).

Pure module, so no database. Every ticker, fund and figure is invented: `ACME` is the employer's
stock, `PLN1`/`PLN2` plan funds, `ACMT`/`ACMX` public tickers.
"""

import random
from dataclasses import replace
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

import pytest

from app.services.connections.position_rules import (
    ALL,
    AWARD_CLOSE,
    AWARD_NONE,
    CARRIED,
    COST,
    ESPP,
    LOTS,
    MAIN,
    MANUAL_PRICED,
    MISSING,
    NONE,
    OTHER,
    QUOTE_FED,
    REPORTED,
    REST,
    SHARES,
    UNREAD,
    UNVALUED,
    Added,
    Context,
    LotHeld,
    Outcome,
    Remembered,
    added_cost,
    is_whole,
    lapse_day,
    row_figures,
    switch_cost,
    work_out,
)
from app.services.connections.providers.base import Deposit, Holding

D = Decimal
TODAY = date(2026, 12, 18)


def held(
    symbol: str = "ACMT",
    units: str | None = "10",
    price: str | None = "20.00",
    *,
    cost: str | None = None,
    exchange: str | None = "XNAS",
    kind: str | None = "etf",
    cash: bool = False,
    name: str | None = None,
) -> Holding:
    return Holding(
        symbol=symbol,
        name=name,
        units=None if units is None else D(units),
        price=None if price is None else D(price),
        cost=None if cost is None else D(cost),
        cash_equivalent=cash,
        kind=kind,
        exchange=exchange,
    )


def plan_fund(symbol: str = "PLN1", units: str | None = "10", price: str | None = "150.00"):
    return held(symbol, units, price, exchange=None, kind="other")


def context(**overrides) -> Context:
    return replace(Context(today=TODAY), **overrides)


def remembered(symbol: str = "ACMT", part: str = ALL, **fields) -> Remembered:
    return Remembered(part=part, symbol=symbol, **fields)


def outcome(outcomes: list[Outcome], symbol: str = "ACMT", part: str = ALL) -> Outcome:
    (found,) = [o for o in outcomes if o.symbol == symbol and o.part == part]
    return found


def awards(**overrides) -> Context:
    return context(awards=True, employer="ACME", **overrides)


LOTS_HELD = (LotHeld(units=D("40"), price=D("10.00")), LotHeld(units=D("20"), price=D("12.50")))


# --- the cost table (§5.5) -----------------------------------------------------------------------


def test_a_reported_cost_per_share_makes_a_cost_of_units_times_it():
    (result,) = work_out([held(units="12", cost="20.5")], [], context())
    assert (result.cost_source, result.follow_cost, result.cost) == (
        REPORTED,
        D("246.00"),
        D("246.00"),
    )
    assert (result.follow_shares, result.shares, result.reported_cost) == (
        D("12"),
        D("12"),
        D("20.5"),
    )


def test_a_reported_cost_is_kept_to_the_cent_half_up():
    (result,) = work_out([held(units="3", cost="10.12345678")], [], context())
    assert result.cost == D("30.37")


def test_the_espp_part_costs_what_its_unsold_lots_paid():
    outcomes = work_out([held("ACME", "100", "30.00")], [], awards(lots=LOTS_HELD))
    espp = outcome(outcomes, "ACME", ESPP)
    assert (espp.units, espp.cost_source, espp.cost, espp.account) == (
        D("60"),
        LOTS,
        D("650.00"),
        MAIN,
    )
    assert (espp.held, espp.lot_units) == (D("100"), D("60"))


def test_the_espp_part_holding_fewer_shares_than_the_lots_scales_their_cost():
    outcomes = work_out([held("ACME", "30", "30.00")], [], awards(lots=LOTS_HELD))
    espp = outcome(outcomes, "ACME", ESPP)
    # 650.00 × 30 ÷ 60.
    assert (espp.units, espp.cost) == (D("30"), D("325.00"))
    # The rest holds nothing and was never kept: there is nothing to say about it.
    assert [o.part for o in outcomes] == [ESPP]


def test_without_lots_every_share_of_the_employer_is_the_rest():
    outcomes = work_out([held("ACME", "100", "30.00")], [], awards(award_cost=AWARD_NONE))
    rest = outcome(outcomes, "ACME", REST)
    assert (rest.units, rest.account, rest.cost_source) == (D("100"), OTHER, NONE)
    assert [o.part for o in outcomes] == [REST]


def test_the_rest_with_no_award_cost_costs_nothing():
    outcomes = work_out(
        [held("ACME", "100", "30.00")], [], awards(lots=LOTS_HELD, award_cost=AWARD_NONE)
    )
    rest = outcome(outcomes, "ACME", REST)
    assert (rest.units, rest.cost_source, rest.follow_cost, rest.cost) == (
        D("40"),
        NONE,
        D("0"),
        D("0"),
    )


def test_the_rest_reports_its_cost_when_the_brokerage_does():
    outcomes = work_out([held("ACME", "100", "30.00", cost="25")], [], awards(lots=LOTS_HELD))
    rest = outcome(outcomes, "ACME", REST)
    assert (rest.cost_source, rest.cost) == (REPORTED, D("1000.00"))
    # The ESPP part is costed by its lots whatever the brokerage says.
    assert outcome(outcomes, "ACME", ESPP).cost_source == LOTS


def test_a_holding_with_no_reported_cost_is_carried_from_the_reads_price():
    (result,) = work_out([plan_fund(units="10", price="150.00")], [], context())
    assert (result.cost_source, result.carried_cost, result.carried_units) == (
        CARRIED,
        D("1500.00"),
        D("10"),
    )
    assert result.cost == D("1500.00")
    assert result.added == (
        Added(on=None, units=D("10"), of=None, close=D("150.00"), cost=D("1500.00")),
    )


def test_every_other_holding_of_an_awards_link_goes_to_the_rest_account():
    outcomes = work_out([held("ACMT", cost="5")], [], awards())
    assert outcome(outcomes).account == OTHER
    assert work_out([held("ACMT", cost="5")], [], context())[0].account == MAIN


# --- the carry rule (§5.5) ----------------------------------------------------------------------


def carried(units: str = "10", cost: str = "1000.00", **fields) -> Remembered:
    return remembered("PLN1", carried_cost=D(cost), carried_units=D(units), **fields)


def test_a_carried_cost_with_the_same_units_is_unchanged():
    (result,) = work_out([plan_fund(units="10")], [carried()], context())
    assert (result.carried_cost, result.carried_units, result.added) == (D("1000.00"), D("10"), ())
    assert result.cost == D("1000.00")


def test_units_that_leave_take_their_average_cost():
    (result,) = work_out([plan_fund(units="4")], [carried()], context())
    assert (result.carried_cost, result.carried_units, result.cost) == (
        D("400.00"),
        D("4"),
        D("400.00"),
    )


def test_a_shrinking_carried_cost_is_rounded_half_up_to_the_cent():
    (result,) = work_out([plan_fund(units="1")], [carried(units="3", cost="100.00")], context())
    assert result.carried_cost == D("33.33")


def test_new_units_add_their_cost_at_the_reads_price():
    (result,) = work_out([plan_fund(units="12", price="150.00")], [carried()], context())
    assert (result.carried_cost, result.carried_units) == (D("1300.00"), D("12"))
    assert result.added == (Added(None, D("2"), None, D("150.00"), D("300.00")),)


def test_with_no_price_for_new_units_nothing_is_carried_this_read():
    (result,) = work_out([plan_fund(units="12", price=None)], [carried()], context())
    assert (result.carried_cost, result.carried_units, result.added) == (D("1000.00"), D("10"), ())
    assert (result.follow_shares, result.cost) == (D("12"), D("1000.00"))


def test_a_new_holding_with_no_price_has_no_cost_and_no_row_yet():
    (result,) = work_out([plan_fund(units="12", price=None)], [], context())
    assert (result.carried_cost, result.follow_cost, result.shares, result.cost) == (
        None,
        None,
        None,
        None,
    )


def test_a_carried_cost_with_no_units_recorded_covers_the_units_read_now():
    (result,) = work_out(
        [plan_fund(units="12")], [remembered("PLN1", carried_cost=D("900"))], context()
    )
    assert (result.carried_cost, result.carried_units, result.added) == (D("900"), D("12"), ())


def reported_last(**fields) -> Remembered:
    """ACMT as the last read left it: 10 units the brokerage reported at 100.00 each."""
    return remembered(
        units=D("10"),
        reported_cost=D("100"),
        follow_shares=D("10"),
        follow_cost=D("1000.00"),
        shares=D("10"),
        cost=D("1000.00"),
        **fields,
    )


def test_a_cost_the_brokerage_stops_reporting_is_carried_from_the_last_one_known():
    (result,) = work_out([held(units="10", price="120.00")], [reported_last()], context())
    assert (result.cost_source, result.carried_cost, result.carried_units, result.added) == (
        CARRIED,
        D("1000.00"),
        D("10"),
        (),
    )
    assert (result.shares, result.cost) == (D("10"), D("1000.00"))


def test_units_added_as_the_cost_stops_being_reported_add_at_the_reads_price():
    (result,) = work_out([held(units="12", price="110.00")], [reported_last()], context())
    assert (result.carried_cost, result.carried_units, result.cost) == (
        D("1220.00"),
        D("12"),
        D("1220.00"),
    )
    assert [(part.units, part.close) for part in result.added] == [(D("2"), D("110.00"))]


def test_units_that_leave_as_the_cost_stops_being_reported_take_the_last_average():
    (result,) = work_out([held(units="4", price="110.00")], [reported_last()], context())
    assert (result.carried_cost, result.carried_units) == (D("400.00"), D("4"))


def test_a_stale_carried_cost_from_before_the_brokerage_reported_one_is_ignored():
    stale = reported_last(carried_cost=D("50.00"), carried_units=D("2"))
    (result,) = work_out([held(units="10", price="120.00")], [stale], context())
    assert (result.carried_cost, result.carried_units, result.cost) == (
        D("1000.00"),
        D("10"),
        D("1000.00"),
    )


def test_the_readers_average_cost_is_what_is_carried_on_when_the_brokerage_stops_reporting():
    # Their 80.00 a share was the row's cost (800.00), not the 100.00 the brokerage reported.
    mine = replace(
        reported_last(own_cost=D("80"), own_cost_on=date(2026, 12, 3), own_cost_keep=True),
        cost=D("800.00"),
    )
    (result,) = work_out([held(units="10", price="120.00")], [mine], context(lapse=True))
    assert (result.cost_source, result.carried_cost, result.carried_units, result.cost) == (
        CARRIED,
        D("800.00"),
        D("10"),
        D("800.00"),
    )
    # Theirs stays stored and stands aside while the cost is a dollar total: it is the cost
    # again when the brokerage reports one again.
    assert (result.own_cost, result.own_cost_on, result.own_cost_keep, result.lapsed) == (
        D("80"),
        date(2026, 12, 3),
        True,
        (),
    )


def carried_from_mine(**fields) -> Remembered:
    """ACMT after a read with no reported cost: 12 units, 1,020.00 carried on from the reader's
    80.00 a share, which is still stored."""
    values = {
        "units": D("12"),
        "carried_cost": D("1020.00"),
        "carried_units": D("12"),
        "follow_shares": D("12"),
        "follow_cost": D("1020.00"),
        "shares": D("12"),
        "cost": D("1020.00"),
        "own_cost": D("80"),
        "own_cost_on": date(2026, 12, 3),
        "own_cost_keep": True,
    }
    return remembered(**(values | fields))


def test_the_readers_average_cost_is_the_cost_again_when_the_brokerage_reports_one_again():
    (result,) = work_out(
        [held(units="12", price="120.00", cost="100")], [carried_from_mine()], context(lapse=True)
    )
    assert (result.cost_source, result.follow_cost, result.cost) == (
        REPORTED,
        D("1200.00"),
        D("960.00"),
    )
    assert (result.own_cost, result.own_cost_keep, result.lapsed) == (D("80"), True, ())


def test_an_average_cost_standing_aside_lapses_like_any_other():
    mine = carried_from_mine(own_cost_on=date(2026, 11, 20), own_cost_keep=False)
    (result,) = work_out(
        [held(units="12", price="120.00")], [mine], context(today=date(2026, 12, 1), lapse=True)
    )
    # The dollar total it was carried on as stays: there is nothing reported to follow again.
    assert (result.lapsed, result.own_cost, result.cost) == ((COST,), None, D("1020.00"))


def test_an_average_cost_too_large_to_carry_on_leaves_the_brokerages_to_be_carried():
    # 5,000,000,000.00 a share for 1,000 shares is past what a cost basis can hold.
    huge = replace(
        reported_last(own_cost=D("5000000000"), own_cost_on=date(2026, 12, 3)),
        units=D("1000"),
        follow_shares=D("1000"),
        follow_cost=D("100000.00"),
        shares=D("1000"),
        cost=D("100000.00"),
    )
    assert switch_cost(huge, D("5000000000")) == D("100000.00")
    (result,) = work_out([held(units="1000", price="120.00")], [huge], context())
    assert (result.carried_cost, result.carried_units) == (D("100000.00"), D("1000"))


def test_the_cost_a_carry_starts_from_is_the_rows_cost_at_the_last_read():
    assert switch_cost(reported_last(), None) == D("1000.00")
    # 80.00 a share of the reader's for the 10 shares it followed.
    assert switch_cost(reported_last(), D("80")) == D("800.00")
    # Nothing was reported at the last read: there is no switch to start from.
    carrying = remembered(units=D("10"), carried_cost=D("5.00"), carried_units=D("10"))
    assert switch_cost(carrying, D("80")) is None


def test_units_added_as_the_cost_stops_being_reported_add_to_the_readers_average_cost():
    mine = replace(reported_last(own_cost=D("80"), own_cost_on=date(2026, 12, 3)), cost=D("800.00"))
    (result,) = work_out([held(units="12", price="110.00")], [mine], context())
    assert (result.carried_cost, result.carried_units, result.cost) == (
        D("1020.00"),
        D("12"),
        D("1020.00"),
    )


def test_the_readers_share_count_still_scales_their_average_cost_once_it_is_carried():
    mine = replace(
        reported_last(
            own_cost=D("80"),
            own_cost_on=date(2026, 12, 3),
            own_shares=D("5"),
            own_shares_on=date(2026, 12, 3),
        ),
        shares=D("5"),
        cost=D("400.00"),
    )
    (result,) = work_out([held(units="10", price="120.00")], [mine], context())
    # 80.00 a share for the 10 the brokerage counts is carried; their 5 hold half of it.
    assert (result.carried_cost, result.shares, result.cost) == (D("800.00"), D("5"), D("400.00"))


def test_an_average_cost_that_lapses_as_the_brokerage_stops_reporting_is_not_carried_on():
    mine = replace(
        reported_last(own_cost=D("80"), own_cost_on=date(2026, 11, 20)), cost=D("800.00")
    )
    (result,) = work_out(
        [held(units="10", price="120.00")], [mine], context(today=date(2026, 12, 1), lapse=True)
    )
    assert (result.lapsed, result.carried_cost, result.cost) == (
        (COST,),
        D("1000.00"),
        D("1000.00"),
    )


def test_a_carried_cost_that_would_grow_past_what_a_cost_basis_holds_does_not_grow():
    full = carried(units="10", cost="999999999999.99")
    (result,) = work_out([plan_fund(units="11", price="120.00")], [full], context())
    # Nothing is carried this read, as when new units have no price to cost them at.
    assert (result.carried_cost, result.carried_units, result.added) == (
        D("999999999999.99"),
        D("10"),
        (),
    )


def test_a_cost_carried_since_the_last_read_carries_on_as_before():
    # The read after the switch: nothing reported last time, so the carried figure stands.
    carrying = remembered(
        units=D("10"), carried_cost=D("1000.00"), carried_units=D("10"), follow_cost=D("1000.00")
    )
    (result,) = work_out([held(units="11", price="130.00")], [carrying], context())
    assert (result.carried_cost, result.carried_units) == (D("1130.00"), D("11"))


# --- the cost of units added (§5.5 added) --------------------------------------------------------

DEPOSITS = (
    Deposit(date(2026, 12, 9), D("5"), True),
    Deposit(date(2026, 11, 30), D("4"), False),
    Deposit(date(2026, 9, 8), D("10"), True),
)
CLOSES = {date(2026, 12, 9): D("31.00"), date(2026, 9, 8): D("22.00")}


def test_new_units_are_matched_to_award_deposits_newest_first_at_each_days_close():
    cost, parts = added_cost(
        D("8"), price=D("30.00"), deposits=DEPOSITS, closes=CLOSES, by_deposits=True
    ) or (None, ())
    assert parts == (
        Added(date(2026, 12, 9), D("5"), D("5"), D("31.00"), D("155.00")),
        Added(date(2026, 9, 8), D("3"), D("10"), D("22.00"), D("66.00")),
    )
    assert cost == D("221.00")


def test_deposits_out_of_order_are_still_matched_newest_first():
    shuffled = (DEPOSITS[2], DEPOSITS[0])
    _, parts = added_cost(
        D("5"), price=D("30.00"), deposits=shuffled, closes=CLOSES, by_deposits=True
    ) or (None, ())
    assert [part.on for part in parts] == [date(2026, 12, 9)]


def test_units_no_deposit_explains_cost_the_reads_price():
    cost, parts = added_cost(
        D("20"), price=D("30.00"), deposits=DEPOSITS, closes=CLOSES, by_deposits=True
    ) or (None, ())
    assert parts[-1] == Added(None, D("5"), None, D("30.00"), D("150.00"))
    assert cost == D("155.00") + D("220.00") + D("150.00")


@pytest.mark.parametrize("deposits", [None, ()])
def test_with_no_deposits_every_unit_costs_the_reads_price(deposits):
    assert added_cost(
        D("4"), price=D("30.00"), deposits=deposits, closes=CLOSES, by_deposits=True
    ) == (D("120.00"), (Added(None, D("4"), None, D("30.00"), D("120.00")),))


def test_a_deposit_day_without_a_close_takes_the_nearest_earlier_one_within_a_week():
    closes = {date(2026, 12, 2): D("28.00"), date(2026, 12, 1): D("27.00")}
    _, parts = added_cost(
        D("5"), price=D("30.00"), deposits=DEPOSITS[:1], closes=closes, by_deposits=True
    ) or (None, ())
    assert parts[0].close == D("28.00")


def test_a_deposit_with_no_close_within_a_week_takes_the_reads_price():
    closes = {date(2026, 12, 1): D("27.00")}
    _, parts = added_cost(
        D("5"), price=D("30.00"), deposits=DEPOSITS[:1], closes=closes, by_deposits=True
    ) or (None, ())
    assert (parts[0].on, parts[0].close) == (date(2026, 12, 9), D("30.00"))


def test_with_no_close_and_no_price_the_cost_cannot_be_worked_out():
    assert (
        added_cost(D("5"), price=None, deposits=DEPOSITS[:1], closes={}, by_deposits=True) is None
    )
    assert added_cost(D("5"), price=None, deposits=None, closes={}, by_deposits=False) is None


def test_deposits_are_not_used_unless_asked():
    assert added_cost(
        D("5"), price=D("30.00"), deposits=DEPOSITS, closes=CLOSES, by_deposits=False
    ) == (D("150.00"), (Added(None, D("5"), None, D("30.00"), D("150.00")),))


def test_adding_no_units_costs_nothing():
    assert added_cost(D("0"), price=None, deposits=None, closes={}, by_deposits=False) == (
        D("0"),
        (),
    )


def test_the_award_shares_grow_their_carried_cost_by_the_deposits():
    kept = remembered("ACME", REST, carried_cost=D("500.00"), carried_units=D("32"))
    outcomes = work_out(
        [held("ACME", "100", "30.00")],
        [kept],
        awards(lots=LOTS_HELD, deposits=DEPOSITS, closes=CLOSES, award_cost=AWARD_CLOSE),
    )
    rest = outcome(outcomes, "ACME", REST)
    # 40 rest units now, 32 carried: 5 from the newest award at 31.00, 3 from the next at 22.00.
    assert (rest.cost_source, rest.carried_units, rest.carried_cost) == (
        CARRIED,
        D("40"),
        D("721.00"),
    )
    assert [part.on for part in rest.added] == [date(2026, 12, 9), date(2026, 9, 8)]


# --- figures of the reader's (§5.6) --------------------------------------------------------------


def test_the_readers_share_count_stands_and_the_cost_follows_the_brokerages_average():
    mine = remembered(own_shares=D("15"), own_shares_on=date(2026, 12, 3))
    (result,) = work_out([held(units="12", cost="20.5")], [mine], context(lapse=True))
    assert (result.follow_shares, result.follow_cost) == (D("12"), D("246.00"))
    assert (result.shares, result.cost) == (D("15"), D("307.50"))
    assert result.lapsed == ()


def test_the_readers_cost_per_share_stands():
    mine = remembered(own_cost=D("19.1234567891"), own_cost_on=date(2026, 12, 3))
    (result,) = work_out([held(units="12", cost="20.5")], [mine], context())
    assert result.cost == D("229.48")


def test_a_figure_set_in_an_earlier_month_lapses_at_a_read_applied_on_the_first():
    mine = remembered(
        own_shares=D("15"),
        own_shares_on=date(2026, 11, 20),
        own_cost=D("1"),
        own_cost_on=date(2026, 11, 30),
    )
    (result,) = work_out(
        [held(units="12", cost="20.5")], [mine], context(today=date(2026, 12, 1), lapse=True)
    )
    assert result.lapsed == (SHARES, COST)
    assert (result.own_shares, result.own_shares_on, result.own_cost, result.own_cost_on) == (
        None,
        None,
        None,
        None,
    )
    assert (result.shares, result.cost) == (D("12"), D("246.00"))


def test_a_kept_figure_does_not_lapse():
    mine = remembered(own_shares=D("15"), own_shares_on=date(2026, 10, 2), own_shares_keep=True)
    (result,) = work_out([held(units="12", cost="20.5")], [mine], context(lapse=True))
    assert (result.lapsed, result.own_shares, result.own_shares_keep, result.shares) == (
        (),
        D("15"),
        True,
        D("15"),
    )


def test_nothing_lapses_unless_a_read_is_being_applied():
    mine = remembered(own_shares=D("15"), own_shares_on=date(2026, 10, 2))
    (result,) = work_out([held(units="12", cost="20.5")], [mine], context(lapse=False))
    assert (result.lapsed, result.shares) == ((), D("15"))


def test_a_figure_set_this_month_stands_at_a_read():
    mine = remembered(own_cost=D("1"), own_cost_on=date(2026, 12, 1))
    (result,) = work_out([held(units="12", cost="20.5")], [mine], context(lapse=True))
    assert (result.lapsed, result.cost) == ((), D("12.00"))


def test_a_figure_lapses_on_the_first_of_the_month_after_it_was_set():
    assert lapse_day(date(2026, 11, 20)) == date(2026, 12, 1)
    assert lapse_day(date(2026, 12, 31)) == date(2027, 1, 1)
    assert lapse_day(date(2027, 1, 1)) == date(2027, 2, 1)


def test_a_carried_cost_the_reader_set_is_the_cost_of_record():
    mine = carried(units="10", cost="5000.00", own_cost=D("1"), own_cost_on=date(2026, 12, 3))
    (result,) = work_out([plan_fund(units="10")], [mine], context())
    # A carried cost has no per-share figure of the reader's: the carried total is theirs.
    assert (result.cost_source, result.cost) == (CARRIED, D("5000.00"))


def test_the_readers_share_count_scales_a_carried_cost():
    mine = carried(units="10", cost="1000.00", own_shares=D("5"), own_shares_on=date(2026, 12, 3))
    (result,) = work_out([plan_fund(units="10")], [mine], context())
    assert (result.shares, result.cost) == (D("5"), D("500.00"))


def test_settings_are_carried_through_unchanged():
    mine = remembered(left_off=True, own_shares_keep=True)
    (result,) = work_out([held(cost="1")], [mine], context(lapse=True))
    assert (result.left_off, result.own_shares_keep, result.shown_as) == (True, True, None)


# --- under which ticker (§5.2) -------------------------------------------------------------------


def test_a_public_holding_with_no_security_is_shown_as_itself_and_created_quote_fed():
    (result,) = work_out([held(cost="1")], [], context())
    assert (result.ticker, result.create, result.needs_choice, result.stand_in) == (
        "ACMT",
        QUOTE_FED,
        False,
        False,
    )


@pytest.mark.parametrize("manual", [True, False])
def test_a_public_holding_with_a_security_is_shown_as_it(manual):
    (result,) = work_out([held(cost="1")], [], context(manual={"ACMT": manual}))
    assert (result.ticker, result.create) == ("ACMT", None)


def test_a_holding_with_no_public_quote_and_no_security_is_created_manual_priced():
    (result,) = work_out([plan_fund()], [], context())
    assert (result.ticker, result.create, result.needs_choice) == ("PLN1", MANUAL_PRICED, False)


def test_a_holding_with_no_public_quote_is_shown_as_its_manual_priced_security():
    (result,) = work_out([plan_fund()], [], context(manual={"PLN1": True}))
    assert (result.ticker, result.create) == ("PLN1", None)


def test_a_holding_whose_symbol_is_a_quote_fed_security_needs_a_choice():
    (result,) = work_out([plan_fund()], [carried()], context(manual={"PLN1": False}))
    assert (result.ticker, result.needs_choice, result.shares, result.cost) == (
        None,
        True,
        None,
        None,
    )
    # Nothing is carried while it has no row.
    assert (result.carried_cost, result.carried_units) == (D("1000.00"), D("10"))


@pytest.mark.parametrize("symbol", ["PLN 1", "pln1", "-PLN", "P" * 21, "PLN/1"])
def test_a_holding_whose_symbol_cannot_be_a_ticker_needs_a_choice(symbol):
    (result,) = work_out([plan_fund(symbol)], [], context())
    assert (result.ticker, result.create, result.needs_choice) == (None, None, True)


def test_a_holding_named_with_a_dot_or_a_dash_can_be_a_ticker():
    for symbol in ("PLN.1", "PLN-A", "9" * 20):
        (result,) = work_out([plan_fund(symbol)], [], context())
        assert result.ticker == symbol


def test_a_holding_shown_as_a_security_that_no_longer_exists_needs_a_choice():
    mine = remembered("PLN1", shown_as="ACMX")
    (result,) = work_out([plan_fund()], [mine], context())
    assert (result.ticker, result.needs_choice, result.shown_as) == (None, True, "ACMX")


def test_a_holding_shown_as_its_own_symbol_is_shown_as_itself():
    mine = remembered("ACMT", shown_as="ACMT")
    (result,) = work_out([held(cost="1")], [mine], context(manual={"ACMT": False}))
    assert (result.ticker, result.stand_in, result.quote) == ("ACMT", False, None)


# --- stand-ins (§5.3) ----------------------------------------------------------------------------


def stand_in(units: str = "12.345678", price: str = "13.37", **fields) -> list[Outcome]:
    mine = remembered("PLN1", shown_as="ACMX", **fields)
    return work_out(
        [plan_fund(units=units, price=price)],
        [mine],
        context(manual={"ACMX": False}, quotes={"ACMX": D("50.25")}),
    )


def test_a_stand_in_holds_the_shares_of_its_ticker_worth_what_the_plan_units_are():
    (result,) = stand_in()
    assert (result.ticker, result.stand_in, result.quote, result.create) == (
        "ACMX",
        True,
        D("50.25"),
        None,
    )
    assert result.follow_shares == (D("12.345678") * D("13.37") / D("50.25")).quantize(
        D("0.000001")
    )
    assert abs(result.shares * D("50.25") - D("12.345678") * D("13.37")) < D("0.01")


def test_a_stand_ins_carried_cost_counts_plan_units_not_its_shares():
    (result,) = stand_in(
        units="12", price="150.00", carried_cost=D("1000.00"), carried_units=D("10")
    )
    assert (result.carried_units, result.carried_cost, result.cost) == (
        D("12"),
        D("1300.00"),
        D("1300.00"),
    )
    assert result.follow_shares == D("35.820896")


@pytest.mark.parametrize(("price", "quotes"), [(None, {"ACMX": D("50.25")}), ("13.37", {})])
def test_a_stand_in_without_a_price_or_a_quote_stays_as_it_was(price, quotes):
    before = remembered(
        "PLN1",
        shown_as="ACMX",
        units=D("11"),
        price=D("13.00"),
        shares=D("2.9"),
        cost=D("140.00"),
        follow_shares=D("2.9"),
        follow_cost=D("140.00"),
        quote=D("49.00"),
        carried_cost=D("140.00"),
        carried_units=D("11"),
        own_shares=D("3"),
        own_shares_on=date(2026, 10, 1),
        missing_since=date(2026, 12, 17),
    )
    (result,) = work_out(
        [plan_fund(units="12", price=price)],
        [before],
        context(manual={"ACMX": False}, quotes=quotes, lapse=True),
    )
    assert result.held_over == UNVALUED
    assert (result.units, result.price, result.shares, result.cost, result.quote) == (
        D("11"),
        D("13.00"),
        D("2.9"),
        D("140.00"),
        D("49.00"),
    )
    assert (result.carried_cost, result.carried_units, result.own_shares, result.lapsed) == (
        D("140.00"),
        D("11"),
        D("3"),
        (),
    )
    # It is listed, so it is no longer missing.
    assert (result.present, result.missing_since, result.remove) == (True, None, False)


def as_of_now(**fields) -> Remembered:
    """PLN1 shown as ACMX with a row of 2.9 shares at 140.00, and a carried cost of 900.00 the
    reader has since set with no count beside it ("as of now")."""
    values = {
        "shown_as": "ACMX",
        "units": D("11"),
        "price": D("13.00"),
        "shares": D("2.9"),
        "cost": D("140.00"),
        "follow_shares": D("2.9"),
        "follow_cost": D("140.00"),
        "quote": D("49.00"),
        "carried_cost": D("900.00"),
        "carried_units": None,
    }
    return remembered("PLN1", **(values | fields))


HELD_OVER = [
    ([plan_fund(units="12", price=None)], UNVALUED),
    ([plan_fund(units=None)], UNREAD),
    ([], MISSING),
]


@pytest.mark.parametrize(("holdings", "why"), HELD_OVER)
def test_a_carried_cost_set_as_of_now_is_the_cost_of_a_holding_held_over_at_once(holdings, why):
    known = context(manual={"ACMX": False}, quotes={"ACMX": D("50.25")}, whole=True)
    (result,) = work_out(holdings, [as_of_now()], known)
    assert result.held_over == why
    # The count and the shares stay as they were; the cost is the reader's, not the 140.00.
    assert (result.units, result.shares, result.cost, result.follow_cost) == (
        D("11"),
        D("2.9"),
        D("900.00"),
        D("900.00"),
    )
    # Still "as of now": the read that can next count it carries the figure on unchanged.
    assert (result.carried_cost, result.carried_units) == (D("900.00"), None)


def test_a_carried_cost_with_a_count_beside_it_waits_for_a_holding_held_over():
    known = context(manual={"ACMX": False}, quotes={"ACMX": D("50.25")})
    counted = as_of_now(carried_units=D("11"))
    (result,) = work_out([plan_fund(units="12", price=None)], [counted], known)
    assert (result.held_over, result.cost) == (UNVALUED, D("140.00"))


def test_a_carried_cost_set_as_of_now_gives_no_row_to_a_holding_held_over_without_one():
    known = context(manual={"ACMX": False}, quotes={"ACMX": D("50.25")})
    no_row = as_of_now(shares=None, cost=None, follow_shares=None, follow_cost=None)
    (result,) = work_out([plan_fund(units="12", price=None)], [no_row], known)
    assert (result.held_over, result.shares, result.cost) == (UNVALUED, None, None)


def test_a_carried_cost_set_under_a_share_count_of_the_readers_is_scaled_by_it_at_once():
    known = context(manual={"ACMX": False}, quotes={"ACMX": D("50.25")})
    mine = as_of_now(own_shares=D("3"), own_shares_on=date(2026, 12, 3), shares=D("3"))
    (result,) = work_out([plan_fund(units="12", price=None)], [mine], known)
    # Their 3 shares at the average 900.00 gives the 2.9 it last followed, as a read would.
    assert (result.held_over, result.shares, result.cost, result.follow_cost) == (
        UNVALUED,
        D("3"),
        D("931.03"),
        D("900.00"),
    )


def test_a_carried_cost_set_under_a_share_count_with_nothing_to_scale_it_by_is_the_cost():
    known = context(manual={"ACMX": False}, quotes={"ACMX": D("50.25")})
    never_valued = as_of_now(
        own_shares=D("3"),
        own_shares_on=date(2026, 12, 3),
        shares=D("3"),
        units=None,
        follow_shares=None,
        follow_cost=None,
    )
    (result,) = work_out([plan_fund(units="12", price=None)], [never_valued], known)
    assert (result.held_over, result.shares, result.cost) == (UNVALUED, D("3"), D("900.00"))


def awards_unread(**fields) -> list[Outcome]:
    """An awards link whose award shares are to cost nothing, at a read that could not count
    the employer's stock: the rest part was last 40 shares at a carried 450.00."""
    rest = {
        "units": D("40"),
        "shares": D("40"),
        "cost": D("450.00"),
        "follow_shares": D("40"),
        "follow_cost": D("450.00"),
        "carried_cost": D("450.00"),
        "carried_units": D("40"),
    }
    kept = (
        remembered("ACME", ESPP, units=D("60"), shares=D("60"), cost=D("650.00")),
        remembered("ACME", REST, **(rest | fields)),
    )
    return work_out(
        [held("ACME", None, "30.00")], list(kept), awards(lots=LOTS_HELD, award_cost=AWARD_NONE)
    )


def test_award_shares_set_to_cost_nothing_cost_nothing_at_once_while_their_count_is_unread():
    outcomes = awards_unread()
    rest = outcome(outcomes, "ACME", REST)
    assert (rest.held_over, rest.cost_source, rest.shares) == (UNREAD, NONE, D("40"))
    assert (rest.cost, rest.follow_cost) == (D("0.00"), D("0.00"))
    # The ESPP part is the lots' cost, which a read works out: it stays as it was.
    assert outcome(outcomes, "ACME", ESPP).cost == D("650.00")


def test_an_average_cost_of_the_readers_stands_over_no_cost_while_the_count_is_unread():
    mine = awards_unread(own_cost=D("5"), own_cost_on=date(2026, 12, 3), cost=D("200.00"))
    assert outcome(mine, "ACME", REST).cost == D("200.00")


# --- what is not a position ----------------------------------------------------------------------


def test_the_accounts_cash_position_is_left_out():
    (result,) = work_out([held("CASHX", "250", "1.00", cash=True, cost="1")], [], context())
    assert (result.cash, result.ticker, result.shares, result.remove, result.present) == (
        True,
        None,
        None,
        False,
        True,
    )
    assert (result.units, result.price) == (D("250"), D("1.00"))


def test_a_kept_holding_that_became_the_cash_position_is_removed():
    (result,) = work_out(
        [held("CASHX", "250", "1.00", cash=True)], [remembered("CASHX")], context()
    )
    assert (result.cash, result.remove) == (True, True)


def test_a_holding_whose_count_could_not_be_read_changes_nothing():
    before = remembered(
        units=D("10"),
        price=D("20.00"),
        reported_cost=D("2"),
        shares=D("10"),
        cost=D("20.00"),
        follow_shares=D("10"),
        follow_cost=D("20.00"),
        own_cost=D("3"),
        own_cost_on=date(2026, 10, 1),
    )
    (result,) = work_out([held(units=None, cost="9")], [before], context(lapse=True))
    assert result.held_over == UNREAD
    assert (result.units, result.reported_cost, result.shares, result.cost) == (
        D("10"),
        D("2"),
        D("10"),
        D("20.00"),
    )
    assert (result.own_cost, result.lapsed, result.remove, result.present) == (
        D("3"),
        (),
        False,
        True,
    )


def test_a_new_holding_whose_count_could_not_be_read_is_listed_with_nothing_held():
    (result,) = work_out([held(units=None, cost="9")], [], context())
    assert (result.held_over, result.shares, result.cost, result.ticker) == (
        UNREAD,
        None,
        None,
        "ACMT",
    )


# --- removing a holding (§5.7) -------------------------------------------------------------------


def test_a_listed_holding_with_zero_units_is_removed_at_once():
    (result,) = work_out([held(units="0", cost="1")], [remembered()], context(whole=False))
    assert (result.remove, result.present) == (True, True)


def test_a_listed_holding_with_zero_units_never_kept_has_nothing_to_say():
    assert work_out([held(units="0", cost="1")], [], context()) == []


def test_a_holding_missing_from_a_whole_answer_is_first_only_marked_missing():
    before = remembered(shares=D("10"), cost=D("20.00"), units=D("10"))
    (result,) = work_out([], [before], context(whole=True))
    assert (result.remove, result.present, result.missing_since, result.held_over) == (
        False,
        False,
        TODAY,
        MISSING,
    )
    assert (result.shares, result.cost, result.ticker) == (D("10"), D("20.00"), "ACMT")


def test_a_holding_missing_again_on_a_later_day_is_removed():
    before = remembered(missing_since=date(2026, 12, 17))
    (result,) = work_out([], [before], context(whole=True))
    assert (result.remove, result.present) == (True, False)


def test_a_holding_missing_twice_on_the_same_day_is_kept():
    before = remembered(missing_since=TODAY)
    (result,) = work_out([], [before], context(whole=True))
    assert (result.remove, result.missing_since) == (False, TODAY)


def test_a_holding_missing_is_marked_on_the_readings_day_not_the_day_it_is_applied():
    (result,) = work_out([], [remembered()], context(whole=True, read_on=date(2026, 12, 16)))
    assert (result.remove, result.missing_since) == (False, date(2026, 12, 16))


def test_the_same_reading_applied_again_on_a_later_day_does_not_remove_a_missing_holding():
    # Marked missing by the reading of Dec 17; that same reading applied again on Dec 18 (a
    # setting changed before the day's read) is still one reading, not two.
    before = remembered(missing_since=date(2026, 12, 17))
    (result,) = work_out([], [before], context(whole=True, read_on=date(2026, 12, 17)))
    assert (result.remove, result.missing_since, result.held_over) == (
        False,
        date(2026, 12, 17),
        MISSING,
    )


def test_a_reading_of_a_later_day_that_still_misses_a_holding_removes_it():
    before = remembered(missing_since=date(2026, 12, 17))
    (result,) = work_out([], [before], context(whole=True, read_on=TODAY))
    assert (result.remove, result.present) == (True, False)


@pytest.mark.parametrize("since", [None, date(2026, 12, 1)])
def test_a_holding_missing_from_an_answer_that_is_not_whole_is_never_removed(since):
    (result,) = work_out([], [remembered(missing_since=since)], context(whole=False))
    assert (result.remove, result.missing_since) == (False, since)


def test_a_holding_listed_again_is_no_longer_missing():
    before = remembered(missing_since=date(2026, 12, 1))
    (result,) = work_out([held(cost="2")], [before], context(whole=True))
    assert (result.missing_since, result.present, result.remove, result.held_over) == (
        None,
        True,
        False,
        None,
    )


def test_a_missing_holding_keeps_its_figures_of_its_own():
    before = remembered(own_shares=D("4"), own_shares_on=date(2026, 10, 1))
    (result,) = work_out([], [before], context(whole=True, lapse=True))
    assert (result.own_shares, result.lapsed) == (D("4"), ())


def test_an_awards_part_that_holds_nothing_now_is_removed_at_once():
    kept = remembered("ACME", REST, carried_cost=D("100"), carried_units=D("5"))
    outcomes = work_out([held("ACME", "60", "30.00")], [kept], awards(lots=LOTS_HELD, whole=False))
    assert outcome(outcomes, "ACME", REST).remove is True
    assert outcome(outcomes, "ACME", ESPP).units == D("60")


def test_a_kept_part_the_link_no_longer_divides_by_is_removed():
    kept = remembered("ACME", ESPP)
    outcomes = work_out([held("ACME", "60", "30.00", cost="1")], [kept], context())
    assert outcome(outcomes, "ACME", ESPP).remove is True
    assert outcome(outcomes, "ACME", ALL).shares == D("60")


def test_an_unread_employer_count_leaves_both_parts_as_they_were():
    kept = (
        remembered("ACME", ESPP, units=D("60"), shares=D("60"), cost=D("650.00")),
        remembered("ACME", REST, units=D("40"), shares=D("40"), cost=D("0")),
    )
    outcomes = work_out([held("ACME", None, "30.00")], list(kept), awards(lots=LOTS_HELD))
    assert [(o.part, o.held_over, o.shares, o.remove) for o in outcomes] == [
        (ESPP, UNREAD, D("60"), False),
        (REST, UNREAD, D("40"), False),
    ]


# --- whether an answer is whole (§5.7) -----------------------------------------------------------


def test_an_answer_whose_holdings_and_cash_add_up_to_the_balance_is_whole():
    holdings = [held(units="10", price="100.00"), held("CASHX", "250", "1.00", cash=True)]
    assert is_whole(holdings, D("50"), D("1300.00"))
    # Within 10% of the balance.
    assert is_whole(holdings, D("50"), D("1430.00"))
    assert not is_whole(holdings, D("50"), D("1450.00"))


def test_a_small_balance_is_allowed_five_dollars():
    holdings = [held(units="1", price="10.00")]
    assert is_whole(holdings, None, D("15.00"))
    assert not is_whole(holdings, None, D("15.01"))


def test_an_answer_with_a_holding_missing_a_count_or_a_price_is_not_whole():
    assert not is_whole([held(units=None)], D("0"), D("0"))
    assert not is_whole([held(price=None)], D("0"), D("200.00"))


def test_an_answer_with_no_holdings_or_no_balance_is_not_whole():
    assert not is_whole(None, D("0"), D("0"))
    assert not is_whole([], D("0"), None)
    assert is_whole([], None, D("0"))


def test_a_symbol_too_long_to_remember_is_not_a_position():
    # portfolio_link_positions.symbol holds 64 characters: one more could not be stored, and
    # failing the whole link over it would stop every other holding with it.
    long = "A" * 65
    outcomes = work_out([held(long, cost="5.00"), held("ACMT", cost="5.00")], [], context())
    assert [o.symbol for o in outcomes] == ["ACMT"]
    widest = "A" * 64
    (kept,) = work_out([plan_fund(widest)], [], context())
    # Remembered, though no ticker: it waits for the reader to choose what it is shown as.
    assert (kept.symbol, kept.needs_choice) == (widest, True)


# --- the ledger row's figures (§4.6) -------------------------------------------------------------


@pytest.mark.parametrize(
    "shares", ["3", "7", "0.333333", "1234.567891", "1", "0.000001", "98765.4321"]
)
@pytest.mark.parametrize("cost", ["100.00", "0.01", "999999.99", "1.00", "12345.67", "0.00"])
def test_a_rows_price_and_fees_give_its_cost_back_to_the_cent(shares, cost):
    price, fees = row_figures(D(shares), D(cost))
    assert price == price.quantize(D("0.0001"))
    assert fees is None or (fees > 0 and fees == fees.quantize(D("0.01")))
    folded = D(shares) * price + (fees or D("0"))
    assert as_holdings_shows(folded) == D(cost)


def as_holdings_shows(cost_basis: Decimal) -> Decimal:
    """A fold's cost basis as Holdings shows it (portfolio_calc: to the cent, half up)."""
    return cost_basis.quantize(D("0.01"), rounding=ROUND_HALF_UP)


def assert_folds_to(shares: Decimal, cost: Decimal) -> None:
    price, fees = row_figures(shares, cost)
    assert fees is None or fees > 0, (shares, cost, fees)
    assert as_holdings_shows(shares * price + (fees or D("0"))) == cost, (shares, cost)


def test_a_remainder_of_exactly_half_a_cent_does_not_fold_a_cent_high():
    # 150 × 10.0001 = 1500.015: half a cent is left; as fees rounded up it would fold to
    # 1500.025, which Holdings shows as 1500.03. Left out, the fold is 1500.015, shown 1500.02.
    assert row_figures(D("150"), D("1500.02")) == (D("10.0001"), None)
    assert_folds_to(D("150"), D("1500.02"))


def test_a_rows_figures_fold_to_its_cost_across_many_shares_and_costs():
    rng = random.Random(20261218)
    for _ in range(4000):
        if rng.random() < 0.5:
            shares = D(rng.randint(1, 50000))
        else:
            shares = D(rng.randint(1, 50_000_000_000)) / D(1_000_000)
        cost = D(rng.randint(0, 100_000_000)) / D(100)
        assert_folds_to(shares, cost)


def test_a_rows_figures_fold_to_its_cost_when_the_remainder_is_a_half_cent_tie():
    # Shares and a price chosen so that cost − shares × price is exactly n + ½ cents.
    ties = 0
    for shares_int in (10, 50, 150, 250, 1000, 5000):
        shares = D(shares_int)
        for price_ten_thousandths in range(1, 2000, 7):
            price = D(price_ten_thousandths) / D(10000) + D("10")
            for half_cents in (1, 3, 5, 9):
                cost = shares * price + D(half_cents) / D(200)
                if cost != cost.quantize(D("0.01")):
                    continue
                remainder = cost - shares * row_figures(shares, cost)[0]
                ties += remainder * 200 % 2 == 1
                assert_folds_to(shares, cost)
    assert ties > 100


def test_a_rows_price_is_rounded_down_and_the_rest_is_fees():
    # 3 × 33.3333 = 99.9999: the 0.0001 left is no fee at the cent.
    assert row_figures(D("3"), D("100.00")) == (D("33.3333"), None)
    assert row_figures(D("7"), D("1.00")) == (D("0.1428"), None)
    # 1234.567891 × 809.9999 = 999999.86825…: 0.12 is left over as fees.
    assert row_figures(D("1234.567891"), D("999999.99")) == (D("809.9999"), D("0.12"))
    assert row_figures(D("1000"), D("0.05")) == (D("0.0000"), D("0.05"))


def test_a_row_with_whole_cents_per_share_has_no_fees():
    assert row_figures(D("12"), D("246.00")) == (D("20.5000"), None)
