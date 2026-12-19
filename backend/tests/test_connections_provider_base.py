"""The shared provider types (spec §6.1): money parsing and the error family."""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest

from app.services.connections.providers.base import (
    Deposit,
    Holding,
    ProviderAccount,
    ProviderError,
    ProviderUnavailable,
    ReconnectRequired,
    optional_str,
    parse_money,
    parse_timestamp,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (0.1 + 0.2, Decimal("0.30")),
        (1234.5, Decimal("1234.50")),
        (12, Decimal("12.00")),
        ("98.765", Decimal("98.77")),
        ("-0.005", Decimal("-0.01")),
        (2.675, Decimal("2.68")),
        (Decimal("7.125"), Decimal("7.13")),
        (0, Decimal("0.00")),
        (-45.1, Decimal("-45.10")),
    ],
)
def test_parse_money_gives_exact_cents_rounded_half_up(raw, expected):
    parsed = parse_money(raw)
    assert parsed == expected
    assert parsed.as_tuple().exponent == -2


@pytest.mark.parametrize(
    "raw",
    [
        None,
        float("nan"),
        float("inf"),
        float("-inf"),
        "NaN",
        "Infinity",
        "",
        "twelve",
        "1,234.00",
        True,
        False,
        [1],
        {"amount": 1},
        Decimal("sNaN"),
        1e20,
    ],
)
def test_parse_money_answers_none_for_anything_that_is_not_a_usable_amount(raw):
    # None, never zero: a zero would read as a real balance of nothing.
    assert parse_money(raw) is None


def test_the_error_family_carries_a_code_a_reader_message_and_a_status():
    error = ReconnectRequired("ITEM_LOGIN_REQUIRED", "Sign in to Example Bank again.", status=400)
    assert isinstance(error, ProviderError)
    assert error.code == "ITEM_LOGIN_REQUIRED"
    assert error.message == "Sign in to Example Bank again."
    assert error.status == 400
    assert str(error) == "Sign in to Example Bank again."
    assert issubclass(ProviderUnavailable, ProviderError)
    assert ProviderUnavailable("timeout", "Try later.").status is None


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("abc", "abc"),
        ("  abc ", "abc"),
        (42, "42"),
        ("", None),
        ("   ", None),
        (None, None),
        (True, None),
        ({}, None),
    ],
)
def test_optional_str_keeps_text_and_numeric_ids_only(raw, expected):
    assert optional_str(raw) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("2026-12-17T14:30:00Z", datetime(2026, 12, 17, 14, 30, tzinfo=UTC)),
        ("2026-12-17T14:30:00.5+00:00", datetime(2026, 12, 17, 14, 30, 0, 500000, tzinfo=UTC)),
        ("2026-12-17T09:30:00-05:00", datetime(2026, 12, 17, 14, 30, tzinfo=UTC)),
        ("2026-12-17T14:30:00", datetime(2026, 12, 17, 14, 30, tzinfo=UTC)),
        ("2026-12-17", datetime(2026, 12, 17, tzinfo=UTC)),
        ("yesterday", None),
        ("", None),
        (None, None),
        (1700000000, None),
    ],
)
def test_parse_timestamp_answers_aware_utc_or_none(raw, expected):
    parsed = parse_timestamp(raw)
    assert parsed == expected
    if parsed is not None:
        assert parsed.utcoffset().total_seconds() == 0


def test_a_holding_built_from_its_first_four_fields_reports_no_cost_kind_or_exchange():
    # Every holding built before the portfolio positions change still builds, and says nothing
    # of what it did not read.
    held = Holding("ACMT", "Acme Total Market", Decimal("12"), Decimal("20.50"))
    assert (held.cost, held.cash_equivalent, held.kind, held.exchange) == (None, False, None, None)


def test_a_deposit_is_a_day_a_count_and_whether_it_was_an_award():
    deposit = Deposit(on=date(2026, 12, 9), units=Decimal("42"), award=True)
    assert (deposit.on, deposit.units, deposit.award) == (date(2026, 12, 9), Decimal("42"), True)


def test_an_account_carries_no_deposits_unless_they_were_read():
    account = ProviderAccount(
        external_id="acct-1",
        name="Individual",
        official_name=None,
        mask=None,
        kind="investment",
        subtype=None,
        currency="USD",
        balance=Decimal("10.00"),
        as_of=None,
    )
    assert account.deposits is None
