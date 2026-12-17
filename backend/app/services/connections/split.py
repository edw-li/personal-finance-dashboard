"""Estimating a 401(k) plan total by contribution source (2026-12-17 spec §8.3).

Pure module — no DB, no HTTP, no clock. No aggregator reports a plan's balance by source, yet
the books keep it that way (traditional, Roth, after-tax, match…), so the one total a provider
reads is divided here: old money grows at the plan's rate and this period's new money lands in
its own source. It is a STATED ESTIMATE the reader reviews, never a ledger, and where the inputs
cannot support one (a negative figure, nothing to divide by) the answer is None so the members
fall through to a rule or last month's value rather than to a made-up number.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal

ZERO = Decimal("0")
CENT = Decimal("0.01")


@dataclass(frozen=True)
class SplitInput:
    account_id: int
    prior: Decimal | None  # last month's value; None = no value
    contribution: Decimal  # this period's new money, >= 0


def _cents(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP) + ZERO


def estimate_split(total: Decimal, members: Sequence[SplitInput]) -> dict[int, Decimal] | None:
    """`{account id: estimate}` summing to `total` exactly, or None when there is no estimate.

    With P the members' prior total and C their contributions:

    - P > 0 and T >= C: `est = prior x (T - C) / P + contribution`;
    - otherwise, P + C > 0: `est = T x (prior + contribution) / (P + C)`;
    - otherwise, or with any negative input: None.

    A member whose prior is None held nothing last month (a source added since), so it counts as
    zero; when NO member has a prior there is nothing to grow and the answer is None, the "last
    month has no snapshot" case.

    Each estimate is rounded to cents half up and the remainder goes to the largest member
    (lowest account id on a tie). The remainder is a few cents at most, so that member absorbs
    it whole on any real balance; only on totals of a few cents could taking it away push the
    largest member below zero, and then the excess passes on to the next largest, so no member
    is ever negative and the sum still holds.
    """
    if not members or total < ZERO:
        return None
    if all(m.prior is None for m in members):
        return None
    priors = {m.account_id: ZERO if m.prior is None else m.prior for m in members}
    if any(value < ZERO for value in priors.values()):
        return None
    if any(m.contribution < ZERO for m in members):
        return None
    total = _cents(total)
    prior_sum = sum(priors.values(), ZERO)
    new_sum = sum((m.contribution for m in members), ZERO)

    if prior_sum > ZERO and total >= new_sum:
        growth = (total - new_sum) / prior_sum
        raw = {m.account_id: priors[m.account_id] * growth + m.contribution for m in members}
    elif prior_sum + new_sum > ZERO:
        base = prior_sum + new_sum
        raw = {
            m.account_id: total * (priors[m.account_id] + m.contribution) / base for m in members
        }
    else:
        return None

    estimate = {account_id: _cents(value) for account_id, value in raw.items()}
    remainder = total - sum(estimate.values(), ZERO)
    # Largest first, lowest id among equals: the member that absorbs the remainder.
    order = sorted(estimate, key=lambda account_id: (-estimate[account_id], account_id))
    if remainder >= ZERO:
        estimate[order[0]] += remainder
        return estimate
    for account_id in order:
        taken = min(-remainder, estimate[account_id])
        estimate[account_id] -= taken
        remainder += taken
        if remainder == ZERO:
            break
    return estimate
