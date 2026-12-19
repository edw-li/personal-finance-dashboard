"""Dividing a brokerage account's total by one of its holdings (2026-12-17 account connections
spec §8.6).

Pure module, so no database. Every figure and ticker is invented.
"""

from datetime import date
from decimal import Decimal

import pytest

from app.services.connections.holding import (
    BY_CONTRIBUTION,
    BY_HOLDING,
    BY_SHARES,
    HOLDING,
    HOLDING_KINDS,
    HoldingDivision,
    costs_read,
    deposits_from_json,
    deposits_to_json,
    divide_by_holding,
    divide_reading,
    holding_of,
    holdings_from_json,
    holdings_to_json,
    holds_none,
    is_holding_split,
    loan_from,
    names_holding,
    split_type,
)
from app.services.connections.providers.base import Deposit, Holding
from app.services.connections.shares import REST, is_share_split, names_shares

D = Decimal


def divide(total, units, price, loan="0"):
    return divide_by_holding(
        D(total),
        None if units is None else D(units),
        None if price is None else D(price),
        D(loan),
    )


def test_the_holding_is_its_shares_at_the_reported_price_and_the_rest_is_what_is_left():
    # 120.5 shares at 100.43 = 12101.815 -> 12101.82, in an account worth 50101.82.
    assert divide("50101.82", "120.5", "100.43") == HoldingDivision(
        holding=D("12101.82"), rest=D("38000.00")
    )


def test_the_loan_comes_out_of_the_holding_and_goes_to_the_rest():
    assert divide("50101.82", "120.5", "100.43", "325.12") == HoldingDivision(
        holding=D("11776.70"), rest=D("38325.12")
    )


def test_a_loan_larger_than_the_holding_leaves_the_holding_at_zero():
    assert divide("5000.00", "10", "100.00", "1500.00") == HoldingDivision(
        holding=D("0.00"), rest=D("5000.00")
    )


def test_a_holding_worth_more_than_the_account_is_capped_at_the_total():
    # An account that owes on margin is worth less than its shares.
    assert divide("800.00", "10", "100.00") == HoldingDivision(holding=D("800.00"), rest=D("0.00"))


def test_zero_shares_need_no_price_and_everything_is_the_rest():
    for price in (None, "0", "100.00"):
        assert divide("250.00", "0", price) == HoldingDivision(holding=D("0.00"), rest=D("250.00"))


@pytest.mark.parametrize("price", [None, "0", "-1", "NaN", "Infinity"])
def test_shares_without_a_usable_price_cannot_be_divided(price):
    assert divide("250.00", "3", price) is None


@pytest.mark.parametrize(
    ("total", "units", "loan"),
    [
        ("-1.00", "3", "0"),
        ("NaN", "3", "0"),
        ("Infinity", "3", "0"),
        ("250.00", "-3", "0"),
        ("250.00", "NaN", "0"),
        ("250.00", "3", "-1"),
        ("250.00", "3", "NaN"),
    ],
)
def test_a_negative_or_non_finite_figure_cannot_be_divided(total, units, loan):
    assert divide(total, units, "10.00", loan) is None


def test_a_count_that_was_not_read_cannot_be_divided():
    assert divide("250.00", None, "10.00") is None


def test_fractional_shares_round_half_up_to_the_cent():
    # 10.5 x 3.3333 = 34.99965 -> 35.00
    assert divide("100.00", "10.5", "3.3333") == HoldingDivision(
        holding=D("35.00"), rest=D("65.00")
    )


def test_the_two_always_add_up_to_the_total_and_neither_is_negative():
    for total, units, price, loan in [
        ("50101.82", "120.5", "100.43", "325.12"),
        ("1234.56", "17.3333", "61.2345", "0.005"),
        ("0.00", "0", None, "0"),
        ("0.00", "5", "10.00", "3.00"),
        ("10.00", "5", "10.00", "999999.99"),
        ("99999999.99", "123456.789", "810.0001", "12.34"),
    ]:
        division = divide(total, units, price, loan)
        assert division is not None
        assert division.holding + division.rest == D(total).quantize(D("0.01"))
        assert division.holding >= 0 and division.rest >= 0
        assert division.holding == division.holding.quantize(D("0.01"))
        assert division.rest == division.rest.quantize(D("0.01"))


def test_a_zero_result_is_a_plain_zero():
    division = divide("5000.00", "10", "100.00", "1500.00")
    assert division is not None and str(division.holding) == "0.00"


def test_the_loan_is_what_is_borrowed_on_margin():
    assert loan_from(D("-325.12")) == D("325.12")
    assert loan_from(D("25.00")) == D("0")
    assert str(loan_from(D("0.00"))) in ("0", "0.00")


# --- a reading divided by a symbol ------------------------------------------------------------

HELD = (
    Holding("ACMT", "Acme Treasury Fund", D("120.5"), D("100.43")),
    Holding("ACME", None, D("300"), D("20.00")),
    Holding("ACMX", None, None, D("5.00")),
)


def test_a_reading_is_divided_by_the_holding_it_names():
    assert divide_reading(D("50101.82"), HELD, None, "ACMT", False) == HoldingDivision(
        D("12101.82"), D("38000.00")
    )


def test_the_loan_is_taken_from_the_cash_only_when_asked():
    cash = D("-325.12")
    assert divide_reading(D("50101.82"), HELD, cash, "ACMT", True) == HoldingDivision(
        D("11776.70"), D("38325.12")
    )
    assert divide_reading(D("50101.82"), HELD, cash, "ACMT", False) == HoldingDivision(
        D("12101.82"), D("38000.00")
    )
    # Cash in hand is no loan.
    assert divide_reading(D("50101.82"), HELD, D("900.00"), "ACMT", True) == HoldingDivision(
        D("12101.82"), D("38000.00")
    )


def test_the_loan_wanted_and_no_cash_read_cannot_be_divided():
    assert divide_reading(D("50101.82"), HELD, None, "ACMT", True) is None


def test_holdings_not_read_cannot_be_divided():
    assert divide_reading(D("50101.82"), None, D("0"), "ACMT", False) is None


def test_a_symbol_whose_count_was_not_read_cannot_be_divided():
    assert divide_reading(D("50101.82"), HELD, None, "ACMX", False) is None


def test_a_symbol_the_account_does_not_hold_is_zero_shares():
    assert divide_reading(D("50101.82"), HELD, None, "ZZZZ", False) == HoldingDivision(
        D("0.00"), D("50101.82")
    )
    assert holds_none(HELD, "ZZZZ")
    assert not holds_none(HELD, "ACMT")
    assert not holds_none(None, "ZZZZ")  # not read is not "holds none"
    assert holding_of(HELD, "ACME") == HELD[1]


# --- which split is which --------------------------------------------------------------------


def test_a_split_by_a_holding_is_one_holding_and_one_rest():
    assert HOLDING_KINDS == ("holding", "rest")
    assert is_holding_split([HOLDING, REST])
    assert is_holding_split([REST, HOLDING])
    assert not is_holding_split([HOLDING])
    assert not is_holding_split([HOLDING, HOLDING])
    assert not is_holding_split([HOLDING, "espp"])
    assert not is_holding_split([HOLDING, REST, REST])
    assert not is_holding_split([HOLDING, "pre_tax"])
    assert not is_holding_split([])
    assert names_holding([HOLDING, "espp"])
    assert not names_holding([REST, "espp"])


def test_the_three_splits_are_told_apart():
    assert split_type(["holding", "rest"]) == BY_HOLDING
    assert split_type(["espp", "rest"]) == BY_SHARES
    assert split_type(["pre_tax", "roth"]) == BY_CONTRIBUTION
    # A mix that names a holding is never read as either other split.
    assert split_type(["holding", "espp"]) == BY_HOLDING
    assert split_type(["holding", "pre_tax"]) == BY_HOLDING
    # A split by a holding that lost its holding member is still one, by its stored symbol;
    # without one, a lone `rest` is half a split by shares, as it was before.
    assert split_type(["rest"], "ACMT") == BY_HOLDING
    assert split_type(["rest"]) == BY_SHARES


def test_a_whole_split_by_a_holding_is_no_split_by_shares():
    assert not is_share_split(["holding", "rest"])
    # names_shares says only that a share kind is named; split_type makes the call.
    assert names_shares(["holding", "rest"])


# --- the stored form -------------------------------------------------------------------------


def test_the_stored_form_reads_back_as_it_was_written():
    stored = holdings_to_json(HELD)
    bare = {"cost": None, "cash_equivalent": False, "kind": None, "exchange": None}
    assert stored == [
        {"symbol": "ACMT", "name": "Acme Treasury Fund", "units": "120.5", "price": "100.43"}
        | bare,
        {"symbol": "ACME", "name": None, "units": "300", "price": "20.00"} | bare,
        {"symbol": "ACMX", "name": None, "units": None, "price": "5.00"} | bare,
    ]
    assert holdings_from_json(stored) == HELD
    assert holdings_to_json(None) is None
    assert holdings_to_json(()) == []


def test_a_decimal_is_stored_without_an_exponent():
    (entry,) = holdings_to_json((Holding("ACMT", None, D("1E+2"), D("1E-4")),)) or []
    assert (entry["units"], entry["price"]) == ("100", "0.0001")


@pytest.mark.parametrize(
    "stored",
    [None, "x", {"symbol": "ACMT"}, [{"units": "1"}], [None], [{"symbol": 7}]],
)
def test_a_stored_form_that_cannot_be_read_whole_is_not_read(stored):
    assert holdings_from_json(stored) is None


def test_a_stored_figure_that_is_not_a_number_is_no_figure():
    (held,) = (
        holdings_from_json([{"symbol": "ACMT", "name": 5, "units": "many", "price": "NaN"}]) or ()
    )
    assert held == Holding("ACMT", None, None, None)


def test_the_cost_cash_flag_kind_and_exchange_are_stored_and_read_back():
    held = (
        Holding("ACMT", "Acme Total Market", D("12"), D("20.50"), D("1E-8"), False, "etf", "ARCX"),
        Holding("CASHX", None, D("250"), D("1.00"), D("1"), True, "mutualfund", None),
    )
    stored = holdings_to_json(held) or []
    assert [(e["cost"], e["cash_equivalent"], e["kind"], e["exchange"]) for e in stored] == [
        ("0.00000001", False, "etf", "ARCX"),
        ("1", True, "mutualfund", None),
    ]
    assert holdings_from_json(stored) == held


def test_an_entry_stored_before_costs_were_read_reads_back_with_none_of_them():
    stored = [{"symbol": "ACMT", "name": None, "units": "10", "price": "100.00"}]
    assert holdings_from_json(stored) == (Holding("ACMT", None, D("10"), D("100.00")),)


@pytest.mark.parametrize(
    ("extra", "expected"),
    [
        ({"cost": "abc", "cash_equivalent": "yes", "kind": 5, "exchange": ["X"]}, (None, False)),
        ({"cost": 12, "cash_equivalent": 1}, (None, False)),
        ({"cost": "-1", "cash_equivalent": True}, (None, True)),
    ],
)
def test_a_stored_cost_or_flag_of_the_wrong_kind_reads_as_none_or_false(extra, expected):
    entry = {"symbol": "ACMT", "name": None, "units": "10", "price": "100.00"} | extra
    (held,) = holdings_from_json([entry]) or ()
    assert (held.cost, held.cash_equivalent) == expected
    assert (held.kind, held.exchange) == (None, None)


@pytest.mark.parametrize(
    ("stored", "expected"),
    [
        (holdings_to_json(HELD), True),
        ([{"symbol": "ACMT", "units": "1"}, {"symbol": "ACME", "units": "2", "cost": None}], True),
        ([{"symbol": "ACMT", "name": None, "units": "10", "price": "100.00"}], False),
        ([], True),
        (None, False),
        ("x", False),
        ([None], False),
    ],
)
def test_costs_were_read_when_any_stored_entry_has_a_cost_key(stored, expected):
    # A list read before costs were read has no entry with the key, and cannot seed a link. An
    # account that holds nothing has nothing to cost, so its empty list can.
    assert costs_read(stored) is expected


DEPOSITS = (
    Deposit(date(2026, 12, 9), D("42"), True),
    Deposit(date(2026, 11, 30), D("1E+1"), False),
)


def test_deposits_are_stored_newest_first_and_read_back():
    stored = deposits_to_json(DEPOSITS)
    assert stored == [
        {"on": "2026-12-09", "units": "42", "award": True},
        {"on": "2026-11-30", "units": "10", "award": False},
    ]
    assert deposits_from_json(stored) == DEPOSITS
    assert deposits_to_json(None) is None
    assert deposits_to_json(()) == []
    assert deposits_from_json([]) == ()


@pytest.mark.parametrize(
    "stored",
    [
        None,
        "x",
        {"on": "2026-12-09"},
        [None],
        [{"on": "2026-12-09", "units": "42"}],
        [{"on": "yesterday", "units": "42", "award": True}],
        [{"on": "2026-12-09", "units": "many", "award": True}],
        [{"on": "2026-12-09", "units": "0", "award": True}],
        [{"on": 20261209, "units": "42", "award": True}],
    ],
)
def test_stored_deposits_that_cannot_be_read_whole_are_not_read(stored):
    # A deposit passed over would cost its shares at the day's price, so none is read.
    assert deposits_from_json(stored) is None
