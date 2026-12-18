"""Dividing a stock plan account's total by ESPP shares (2026-12-17 account connections spec
§8.5).

Pure module, so no database. Every figure is invented.
"""

from datetime import date
from decimal import Decimal

import pytest

from app.services.connections.shares import (
    SHARE_KINDS,
    Lot,
    SharesDivision,
    divide_by_shares,
    is_share_split,
    names_shares,
    unsold_units,
)

D = Decimal


def divide(total, units, price, lots):
    return divide_by_shares(
        D(total),
        None if units is None else D(units),
        None if price is None else D(price),
        D(lots),
    )


def test_the_lots_are_valued_at_the_reported_price_and_the_rest_is_what_is_left():
    # 300 shares at 20.00 and 150.00 in cash: 200 of the shares are ESPP lots.
    division = divide("6150.00", "300", "20.00", "200")
    assert division == SharesDivision(
        espp=D("4000.00"), rest=D("2150.00"), counted=D("200"), short=False
    )


def test_the_two_always_add_up_to_the_total():
    for total, units, price, lots in [
        ("6150.00", "300", "20.00", "200"),
        ("1234.56", "17.3333", "61.2345", "9.25"),
        ("0.00", "0", None, "0"),
        ("99999999.99", "123456.789", "810.0001", "100000"),
    ]:
        division = divide(total, units, price, lots)
        assert division is not None
        assert division.espp + division.rest == D(total)
        assert division.espp == division.espp.quantize(D("0.01"))
        assert division.rest == division.rest.quantize(D("0.01"))


def test_fractional_shares_round_half_up_to_the_cent():
    # 10.5 x 3.3333 = 34.99965 -> 35.00
    division = divide("100.00", "20", "3.3333", "10.5")
    assert division is not None
    assert (division.espp, division.rest) == (D("35.00"), D("65.00"))


def test_no_lots_puts_everything_in_the_rest():
    division = divide("6150.00", "300", "20.00", "0")
    assert division == SharesDivision(
        espp=D("0.00"), rest=D("6150.00"), counted=D("0"), short=False
    )


def test_every_share_an_espp_share_leaves_the_cash_in_the_rest():
    division = divide("6150.00", "300", "20.00", "300")
    assert division == SharesDivision(
        espp=D("6000.00"), rest=D("150.00"), counted=D("300"), short=False
    )


def test_more_lot_shares_than_the_account_holds_counts_only_what_it_holds_and_says_so():
    # A lot was sold and not marked sold: 500 lot shares, 300 held.
    division = divide("6150.00", "300", "20.00", "500")
    assert division == SharesDivision(
        espp=D("6000.00"), rest=D("150.00"), counted=D("300"), short=True
    )


def test_lots_over_the_count_by_a_rounding_sliver_are_not_short():
    # Lots are kept to four places, a provider counts to six: 100.1235 against 100.123456.
    division = divide("2100.00", "100.123456", "20.00", "100.1235")
    assert (division.counted, division.short) == (D("100.123456"), False)
    # A hundredth of a share is still rounding; more than that is shares that went somewhere.
    assert divide("2100.00", "100", "20.00", "100.01").short is False
    assert divide("2100.00", "100", "20.00", "100.02").short is True


def test_an_account_that_holds_none_of_the_stock_gives_the_rest_everything():
    # No price is reported for a stock that is not held, and none is needed.
    assert divide("150.00", "0", None, "0") == SharesDivision(
        espp=D("0.00"), rest=D("150.00"), counted=D("0"), short=False
    )
    # Lots on file, none held: said, like any other shortfall.
    assert divide("150.00", "0", None, "200") == SharesDivision(
        espp=D("0.00"), rest=D("150.00"), counted=D("0"), short=True
    )


def test_the_espp_share_never_exceeds_the_total():
    # The account owes cash (a debit), so its total is below its shares' value: the ESPP
    # account takes the whole total, never more, and the rest is nothing rather than negative.
    division = divide("3900.00", "200", "20.00", "200")
    assert division == SharesDivision(
        espp=D("3900.00"), rest=D("0.00"), counted=D("200"), short=False
    )


@pytest.mark.parametrize(
    ("total", "units", "price", "lots"),
    [
        ("6150.00", None, None, "200"),  # the share count was not read
        ("6150.00", None, "20.00", "200"),
        ("6150.00", "300", None, "200"),  # shares held, no price for them
        ("6150.00", "300", "0", "200"),
        ("6150.00", "300", "-20.00", "200"),
        ("6150.00", "-300", "20.00", "200"),  # a short position is not a holding
        ("-10.00", "300", "20.00", "200"),  # a negative total has nothing to divide
        ("6150.00", "300", "20.00", "-1"),
        ("6150.00", "NaN", "20.00", "200"),
        ("6150.00", "300", "Infinity", "200"),
        ("NaN", "300", "20.00", "200"),
    ],
)
def test_what_cannot_be_divided_answers_none(total, units, price, lots):
    assert divide(total, units, price, lots) is None


def test_a_share_split_is_exactly_one_espp_member_and_one_rest_member():
    assert SHARE_KINDS == ("espp", "rest")
    assert is_share_split(["espp", "rest"])
    assert is_share_split(["rest", "espp"])
    assert not is_share_split(["espp"])
    assert not is_share_split(["espp", "espp"])
    assert not is_share_split(["espp", "rest", "rest"])
    assert not is_share_split(["espp", "none"])
    assert not is_share_split(["pre_tax", "roth"])
    assert not is_share_split([])


def lot(bought: str, shares: str, sold: str | None = None) -> Lot:
    return Lot(
        purchase_date=date.fromisoformat(bought),
        sold_date=None if sold is None else date.fromisoformat(sold),
        shares=D(shares),
    )


def test_the_unsold_shares_are_those_bought_by_the_day_and_not_sold_before_it():
    lots = [
        lot("2026-02-27", "100"),
        lot("2026-08-31", "40.5", sold="2027-01-02"),  # sold on the day: still held that morning
        lot("2025-08-29", "30", sold="2027-01-01"),  # sold the day before
        lot("2027-01-02", "20"),  # bought on the day
        lot("2027-01-03", "10"),  # bought after it
    ]
    assert unsold_units(lots, date(2027, 1, 2)) == D("160.5")
    assert unsold_units(lots, date(2027, 1, 3)) == D("130")
    assert unsold_units(lots, date(2025, 1, 1)) == D("0")
    assert unsold_units([], date(2027, 1, 2)) == D("0")


def test_a_split_that_names_a_share_kind_is_meant_as_a_split_by_shares():
    assert names_shares(["espp"])
    assert names_shares(["rest", "none"])
    assert names_shares(["espp", "rest"])
    assert not names_shares(["pre_tax", "roth", "none"])
    assert not names_shares([])
