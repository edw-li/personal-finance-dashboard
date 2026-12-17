"""The shared provider types (spec §6.1): money parsing and the error family."""

from decimal import Decimal

import pytest

from app.services.connections.providers.base import (
    ProviderError,
    ProviderUnavailable,
    ReconnectRequired,
    parse_money,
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
