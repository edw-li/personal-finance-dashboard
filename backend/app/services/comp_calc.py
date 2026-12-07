"""A comp review's computed columns and its checks against the statement (2026-12-06 spec §4).

Pure module — no DB, no HTTP, no FastAPI, no clock. Unlike `paycheck_calc` (whose net
must stay full-precision so the displayed lines can disagree with it by a cent), these
columns are independent of each other, so this module quantizes its own outputs the way
`espp_calc.lot_metrics` does: money 2dp, percentages 6dp, both with a PLAIN quantize —
never money.py's bounded quantizers, because a GET must not reject stored data.

What a review statement says, and so what the metrics read (spec §1, §4.2):
  - "Total unvested" (count and value, as of a date just after the grant) ALREADY INCLUDES the
    review's new grants. `unvested_equity` is that value as stated, the equity on the table
    BEFORE the review is the stated value less this review's new equity, and `tc_after` is base
    + the stated value — adding the grant on top would count it twice.
  - "Annual pay" is the new base + the FOCAL grant's target value; a special grant is excluded.
  - The review's new equity comes from its LINKED grants (`rsu_grants.comp_event_id`): each is
    worth its stated target value, else shares x grant price. A legacy review with no linked
    grant falls back to its own `refresh_rsus x grant_price` pair.

Null-tolerance IS the contract. Only `current_base` is NOT NULL, so every other column is
a maybe:
  - a delta needs its "after" value (`new_base`, a linked grant or the legacy pair),
  - a product needs BOTH operands — a half-filled pair is null, never zero,
  - a ratio needs a non-zero, non-absurd denominator — stored data may hold a zero the
    writer would reject today (defensive: a GET must never 500),
  - but annual pay and the two TC lines always compute: a missing side simply contributes 0,
    which is what makes the open year (base only) render as base -> base.

The checks (spec §4.3) compare the dashboard with the document: each linked grant's RSU count
against ceil(value / conversion price) in statement units, and the dashboard's unvested shares
on the statement's as-of day against the stated count. The stated unvested VALUE is shown, never
checked: the employer prices the already-held portion at a price the documents do not give.
"""

from collections.abc import Mapping, Sequence
from datetime import date
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal

from app.services import rsu_vesting

ZERO = Decimal("0")
MONEY_QUANTUM = Decimal("0.01")
PCT_QUANTUM = Decimal("0.000001")
# Above this a ratio is nonsense anyway (a near-zero denominator), and quantize_pct would
# need more digits than the Decimal context has — taxes.py's RATE_MAX_ABS, same value.
PCT_MAX_ABS = Decimal("1e12")
# A statement's annual pay is printed to the dollar: a computed figure within a dollar of it
# absorbs that rounding and still reads as a match.
ANNUAL_PAY_TOLERANCE = Decimal("1")


def half_up2(value: Decimal) -> Decimal:
    """2dp, with the house `+ ZERO` collapse: a base CUT is a real shape, and a delta
    that rounds to zero from below would otherwise render as "-0.00"."""
    return value.quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP) + ZERO


def pct6(value: Decimal) -> Decimal:
    """6dp, same collapse: a one-cent cut against a six-figure base is -6e-8, i.e.
    Decimal("-0.000000")."""
    return value.quantize(PCT_QUANTUM, rounding=ROUND_HALF_UP) + ZERO


def _product(left: Decimal | None, right: Decimal | None) -> Decimal | None:
    """Full precision, and null unless BOTH operands are there."""
    return None if left is None or right is None else left * right


def _ratio(numerator: Decimal | None, denominator: Decimal | None) -> Decimal | None:
    """A 6dp percentage, or null when it cannot be one.

    Null on a missing/zero denominator (the plan's contract) — and ALSO past
    `PCT_MAX_ABS`, which is taxes.py's `_effective_rate` posture: the writer bounds each
    column separately, so a full-precision denominator of 0.0001 under a ~1e8 numerator is
    storable, and a ratio past the fence would print more digits than the column ever means.
    """
    if numerator is None or denominator is None or denominator == 0:
        return None
    value = numerator / denominator
    return None if value.copy_abs() >= PCT_MAX_ABS else pct6(value)


def grant_value(grant) -> Decimal:
    """The statement's target value when it is stated, else shares x grant price (both in
    today's units, so the split cancels)."""
    if grant.grant_value is not None:
        return grant.grant_value
    return Decimal(grant.shares) * grant.grant_price


def metrics(event, grants: Sequence = ()) -> dict:
    """One review's computed columns (2026-12-06 spec §4.2). `event` is the ORM row (or anything
    with its columns); `grants` are the review's LINKED grants. The keys are exactly the
    computed fields of `schemas.comp.CompEventOut`, so the router can splat them."""
    current_base = event.current_base
    new_base = event.new_base
    # No new base means the year's base did not move — "after" keeps the current one, so the
    # open year reads base -> base rather than base -> 0.
    base_after = current_base if new_base is None else new_base
    if grants:
        focal = [g for g in grants if g.kind != "special"]
        special = [g for g in grants if g.kind == "special"]
        focal_value = sum((grant_value(g) for g in focal), ZERO) if focal else None
        special_value = sum((grant_value(g) for g in special), ZERO) if special else None
    else:
        # A legacy review (entered before grants could link to it): its own pair stands in for
        # the focal grant, and it knows of no special.
        focal_value = _product(event.refresh_rsus, event.grant_price)
        special_value = None
    # Spelled out rather than `or ZERO` throughout: a real 0.00 is falsy too.
    equity_delta = (
        None
        if focal_value is None and special_value is None
        else (ZERO if focal_value is None else focal_value)
        + (ZERO if special_value is None else special_value)
    )
    unvested = event.unvested_value
    # The equity already on the table before this review. Floored at 0: a stated total below
    # the review's own new equity is a typo on one side, and negative equity is not a reading.
    unvested_before = (
        None
        if unvested is None
        else max(ZERO, unvested - (ZERO if equity_delta is None else equity_delta))
    )
    base_delta = None if new_base is None else new_base - current_base
    annual_pay = base_after + (ZERO if focal_value is None else focal_value)
    stated = event.stated_annual_pay
    return {
        "base_delta": None if base_delta is None else half_up2(base_delta),
        "base_delta_pct": _ratio(base_delta, current_base),
        "unvested_equity": None if unvested is None else half_up2(unvested),
        "unvested_before": None if unvested_before is None else half_up2(unvested_before),
        "equity_delta": None if equity_delta is None else half_up2(equity_delta),
        # The canonical shape (the sheet's r3/r4; plan D4): the new equity measured against the
        # equity already on the table, NOT against base.
        "equity_delta_pct": _ratio(equity_delta, unvested_before),
        "annual_pay": half_up2(annual_pay),
        "annual_pay_status": (
            None
            if stated is None
            else ("match" if (annual_pay - stated).copy_abs() < ANNUAL_PAY_TOLERANCE else "differs")
        ),
        "tc_before": half_up2(
            current_base + (ZERO if unvested_before is None else unvested_before)
        ),
        "tc_after": half_up2(base_after + (ZERO if unvested is None else unvested)),
    }


def rsu_checks(event, grants: Sequence) -> list[dict]:
    """ceil(target value / conversion price) per linked grant with a stated value, in STATEMENT
    units, scaled to today's by the split factor (2026-12-06 spec §4.3): $50,000 at a $123.45
    conversion price is ceil(405.02) = 406 RSUs. Nothing to check without a usable price."""
    price = event.grant_price
    if price is None or price <= 0:
        return []
    out: list[dict] = []
    for grant in grants:
        if grant.grant_value is None:
            continue
        statement_shares = int(
            (grant.grant_value / price).to_integral_value(rounding=ROUND_CEILING)
        )
        expected = statement_shares * event.split_factor
        out.append(
            {
                "grant_id": grant.id,
                "label": grant.label,
                "expected_shares": expected,
                "shares": grant.shares,
                "status": "match" if expected == grant.shares else "differs",
            }
        )
    return out


def unvested_check(event, grants: Sequence, exceptions: Mapping[date, date]) -> dict | None:
    """The dashboard's unvested shares on the statement's as-of day against the stated count
    (spec §4.3). `grants` is EVERY grant: the statement's total covers everything held, not just
    this review's. A grant made after the as-of day was not on that statement. A grant with no
    grant date is placed by its first vest: no grant vests before it is made (the writer holds
    first_vest_date >= grant_date), so a first vest on or before the as-of day puts it on the
    statement. One first vesting later could have been made either side of the day, so it is
    named and left out (`incomplete` until it has a grant date). The company's vest-date
    exceptions apply, as they do to every schedule."""
    if event.unvested_rsus is None or event.unvested_as_of is None:
        return None
    as_of = event.unvested_as_of
    stated = int(
        (event.unvested_rsus * event.split_factor).to_integral_value(rounding=ROUND_HALF_UP)
    )
    undated: list[str] = []
    by_grant: list[dict] = []
    total = 0
    for grant in grants:
        if grant.grant_date is None:
            if grant.first_vest_date > as_of:
                undated.append(grant.label)
                continue
        elif grant.grant_date > as_of:
            continue
        try:
            tranches = rsu_vesting.schedule(grant, exceptions)
        except (ValueError, OverflowError):
            # A hand-edited row the writer would refuse: no honest count, so it is named like
            # an undated grant rather than raised (a read never rejects stored data).
            undated.append(f"{grant.label} (cannot be scheduled)")
            continue
        unvested = sum(shares for day, shares in tranches if day > as_of)
        if unvested:
            by_grant.append(
                {"grant_id": grant.id, "label": grant.label, "unvested_shares": unvested}
            )
        total += unvested
    status = "incomplete" if undated else ("match" if total == stated else "differs")
    return {
        "as_of": as_of,
        "stated_shares": stated,
        "dashboard_shares": total,
        "difference": total - stated,
        "status": status,
        "by_grant": by_grant,
        "undated_grants": undated,
    }
