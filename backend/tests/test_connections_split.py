"""Estimating a 401(k) plan total by source (2026-12-17 account connections spec §8.3).

Pure module, so no database. Every figure is invented.
"""

import random
from decimal import Decimal

import pytest

from app.services.connections.split import SplitInput, estimate_split

D = Decimal


def member(account_id: int, prior: str | None, contribution: str = "0") -> SplitInput:
    return SplitInput(
        account_id=account_id,
        prior=None if prior is None else D(prior),
        contribution=D(contribution),
    )


def test_old_money_grows_at_the_plans_rate_and_new_money_lands_in_its_own_source():
    # P = 4,000, C = 100, T = 4,500: g = (4,500 - 100) / 4,000 = 1.1.
    estimate = estimate_split(D("4500.00"), [member(1, "1000.00", "100.00"), member(2, "3000.00")])
    assert estimate == {1: D("1200.00"), 2: D("3300.00")}


def test_a_total_below_the_contributions_is_shared_in_proportion_to_prior_plus_new_money():
    # T = 900 < C = 1,000, so the growth formula would shrink old money below zero; the
    # proportional one shares 900 as 1,600 : 400.
    estimate = estimate_split(
        D("900.00"), [member(1, "1000.00", "600.00"), member(2, "0.00", "400.00")]
    )
    assert estimate == {1: D("720.00"), 2: D("180.00")}


def test_zero_prior_shares_the_total_by_contributions():
    estimate = estimate_split(D("500.00"), [member(1, "0", "300.00"), member(2, "0", "100.00")])
    assert estimate == {1: D("375.00"), 2: D("125.00")}


def test_zero_prior_and_no_contributions_has_nothing_to_share_by():
    assert estimate_split(D("500.00"), [member(1, "0"), member(2, "0")]) is None


def test_the_rounding_remainder_goes_to_the_largest_member_lowest_id_on_a_tie():
    # Three equal thirds of 100.00 round to 33.33 each; the cent left over goes to id 1, the
    # lowest of three tied members, whatever order they arrive in.
    estimate = estimate_split(D("100.00"), [member(3, "10"), member(1, "10"), member(2, "10")])
    assert estimate == {1: D("33.34"), 2: D("33.33"), 3: D("33.33")}
    assert sum(estimate.values()) == D("100.00")


def test_the_remainder_goes_to_the_largest_member_not_the_lowest_id():
    # 2 : 1 of 100.00 is 66.666… and 33.333…, which round to 66.67 and 33.33: no remainder.
    # 1 : 1 : 1 : 3 of 1.00 is 0.1666…, 0.1666…, 0.1666…, 0.5: 0.17 x 3 + 0.50 = 1.01, so a
    # cent comes OFF the largest (id 4), not off id 1.
    estimate = estimate_split(
        D("1.00"), [member(1, "1"), member(2, "1"), member(3, "1"), member(4, "3")]
    )
    assert estimate == {1: D("0.17"), 2: D("0.17"), 3: D("0.17"), 4: D("0.49")}


def test_estimates_round_half_up_to_cents():
    # 0.125 and 0.375 of 1.00: 0.13 (half up) and 0.38 (half up), plus 0.50, is 1.01; the
    # largest (id 3, 0.50) gives the cent back.
    estimate = estimate_split(D("1.00"), [member(1, "1"), member(2, "3"), member(3, "4")])
    assert estimate == {1: D("0.13"), 2: D("0.38"), 3: D("0.49")}


def test_one_member_holding_everything_keeps_everything():
    estimate = estimate_split(D("5500.00"), [member(1, "5000.00"), member(2, "0.00")])
    assert estimate == {1: D("5500.00"), 2: D("0.00")}


def test_a_falling_market_shrinks_old_money_but_keeps_the_new():
    # T = 3,700 >= C = 100, P = 4,000: g = 0.9.
    estimate = estimate_split(D("3700.00"), [member(1, "1000.00", "100.00"), member(2, "3000.00")])
    assert estimate == {1: D("1000.00"), 2: D("2700.00")}


def test_a_zero_total_is_zero_everywhere():
    estimate = estimate_split(D("0.00"), [member(1, "10.00"), member(2, "20.00", "5.00")])
    assert estimate == {1: D("0.00"), 2: D("0.00")}


@pytest.mark.parametrize(
    ("total", "members"),
    [
        ("-1.00", [member(1, "10.00"), member(2, "10.00")]),
        ("100.00", [member(1, "-0.01"), member(2, "10.00")]),
        ("100.00", [member(1, "10.00"), member(2, "10.00", "-1.00")]),
    ],
    ids=["negative-total", "negative-prior", "negative-contribution"],
)
def test_a_negative_input_makes_no_estimate(total, members):
    assert estimate_split(D(total), members) is None


def test_no_prior_value_for_every_member_makes_no_estimate():
    # Last month recorded none of the members: nothing to grow, and new money alone would be
    # a guess at how the rest of the plan is divided.
    assert estimate_split(D("100.00"), [member(1, None, "50.00"), member(2, None)]) is None


def test_a_member_with_no_prior_value_counts_as_holding_nothing():
    # A source added this month: it receives its new money and no growth.
    estimate = estimate_split(D("4500.00"), [member(1, "4000.00"), member(2, None, "100.00")])
    assert estimate == {1: D("4400.00"), 2: D("100.00")}


def test_no_members_makes_no_estimate():
    assert estimate_split(D("100.00"), []) is None


def test_tiny_totals_never_push_a_member_below_zero():
    # Four equal quarters of 0.02 are 0.005 each, which round half up to 0.01: 0.04 against
    # 0.02. Two cents come back, and no member can give more than it holds.
    estimate = estimate_split(
        D("0.02"), [member(1, "1"), member(2, "1"), member(3, "1"), member(4, "1")]
    )
    assert estimate is not None
    assert sum(estimate.values()) == D("0.02")
    assert all(value >= 0 for value in estimate.values())


def test_generated_splits_always_sum_to_the_total_and_never_go_negative():
    rng = random.Random(20261217)
    estimated = 0
    for _ in range(3000):
        count = rng.randint(1, 6)
        ids = rng.sample(range(1, 60), count)
        members = []
        for account_id in ids:
            roll = rng.random()
            if roll < 0.1:
                prior = None
            elif roll < 0.25:
                prior = D("0.00")
            else:
                prior = D(rng.randint(0, 50_000_000)) / 100
            contribution = D(rng.choice([0, 0, rng.randint(0, 500_000)])) / 100
            members.append(SplitInput(account_id, prior, contribution))
        scale = rng.choice([1, 100, 10_000, 100_000_000])
        total = D(rng.randint(0, scale)) / 100
        estimate = estimate_split(total, members)
        if estimate is None:
            continue
        estimated += 1
        assert set(estimate) == set(ids)
        assert sum(estimate.values()) == total
        assert all(value >= 0 for value in estimate.values())
        assert all(value == value.quantize(D("0.01")) for value in estimate.values())
    # The loop must exercise the property, not skip past it.
    assert estimated > 2000
