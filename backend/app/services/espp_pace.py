"""The ESPP pace row: the PURCHASE year's two contribution windows (2026-09-06 spec §1).

Pure module — no DB, no HTTP, no clock (limit_check's posture). The caller hands over the
year's two `plan_year_rows` rows, the person's whole profile timeline, the scenario profile
that speaks for TODAY ONWARD, the entered §423 cap, the plan discount and `today`.

A window, not an annualization: 26 CFR 1.423-2(i) accrues the right to buy on each PURCHASE
date, so Sep–Dec checks fund next February's purchase and belong to NEXT year's cap — which is
why the strip models next year's window from September 1 (`purchase_year`).
A soft cap, because contribution dollars can never use the whole 25,000: the limit counts
shares at the SUBSCRIPTION price, and each costs the discount on the lower of that price and
the purchase-day price, rounded up to the cent (2026-12-06 spec §8, `_practical_cap`). The
TONE is judged there so the verdict can never disagree with the tick beside it. And every
figure is a STATED ESTIMATE, never a ledger (spec §5): the app has no per-paycheck history, so
a past payday is priced from the profile in force on it, and a payday on or before the person's
earliest profile credits nothing (2026-09-23 spec §W1) — `starts_on` says when the job starts.
"""

from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from app.limit_keys import LIMIT_ESPP_423, LIMIT_LABELS
from app.services.day_labels import month_year
from app.services.espp_calc import ceil2, covering_offering
from app.services.limit_check import OVER_ABOVE, RATIO_QUANTUM, WARN_AT, PaceHalf, PaceItem
from app.services.pace_walk import walk
from app.services.paycheck_calc import half_up2

ZERO = Decimal("0")
ONE = Decimal("1")
# From September 1 today's paychecks fund NEXT year's purchases (the Sep–Feb half).
NEXT_WINDOW_FROM_MONTH = 9


def purchase_year(today: date) -> int:
    """The purchase year today's paychecks fund (2026-12-06 spec §8): this year's through
    August, next year's from September 1, when the window that just closed has nothing left
    to fund."""
    return today.year + 1 if today.month >= NEXT_WINDOW_FROM_MONTH else today.year


def covering_subscription_price(offerings: list, rows: list, today: date) -> Decimal | None:
    """The subscription price of the window's NEXT purchase: the first half whose purchase is
    today or later, else the window's last. Its offering is the latest one starting on or
    before the PURCHASE date (2026-12-06 spec §3: coverage keys on the purchase, so a reset
    offering that starts after February's purchase prices August's). None without a window or
    without a covering offering; the cap then assumes the price holds."""
    if not rows:
        return None
    purchase = next(
        (row.period_end for row in rows if row.period_end >= today), rows[-1].period_end
    )
    # The one coverage rule (services/espp_calc.covering_offering), shared with the lots,
    # the purchase model and the qualifying dates.
    covering = covering_offering(offerings, purchase)
    return None if covering is None else covering.subscription_price


def _practical_cap(
    limit: Decimal | None,
    discount: Decimal,
    subscription_price: Decimal | None,
    quote: Decimal | None,
) -> tuple[Decimal | None, str | None]:
    """(soft limit, basis): the contribution dollars that can ever buy stock under `limit`.

    The limit counts shares at the subscription price (rule E), and each share costs the
    discount on the lower of that price and the purchase-day price, rounded UP to the cent
    (rule C). With both prices known: limit x ceil2((1 - d) x min(sub, quote)) / sub, at
    today's price ('quote'). Without them: limit x (1 - d), which holds while the price stays
    above the subscription price ('subscription'). Never above `limit`: the cent rounding
    makes a tiny (mistyped) subscription price buy shares at more than it, and the quotient
    would then exceed the limit it comes from. `half_up2`, not money.py's bounded
    quantizer: a pure module must never raise an HTTPException, and a GET must never 500 on
    data that is already stored."""
    if limit is None:
        return None, None
    if subscription_price is not None and quote is not None and min(subscription_price, quote) > 0:
        price = ceil2((ONE - discount) * min(subscription_price, quote))
        return half_up2(min(limit, limit * price / subscription_price)), "quote"
    return half_up2(limit * (ONE - discount)), "subscription"


def _stamp(day: date) -> str:
    """'Sep 2025' — `day_labels`' spelling, never strftime's locale-bound month names."""
    return month_year(day)


def _estimate(
    profiles: list, scenario, today: date, start: date, end: date
) -> tuple[Decimal, Decimal, str, date | None]:
    """One window's (amount, so_far, basis, starts_on), payday by payday.

    The walk itself is `pace_walk.walk` — ONE payday calendar for every pace row, so this
    window and the 401(k) / HSA rows beside it can never disagree about which paydays a year
    has or who priced them. This reads its 'espp' leg and nothing else.
    """
    walked = walk(profiles, scenario, today, start, end)
    return (
        walked.projected["espp"],
        walked.so_far["espp"],
        walked.basis,
        walked.starts_on,
    )


def espp_pace_item(
    *,
    rows: list,
    profiles: list,
    scenario_from_today,
    limit: Decimal | None,
    discount: Decimal,
    today: date,
    subscription_price: Decimal | None = None,
    quote: Decimal | None = None,
) -> PaceItem | None:
    """The ESPP row for the purchase year `rows` describes, or None when there is no row.

    `rows` is `plan_year_rows(Y, stored, [], None, None)` — the calendar generator's own call,
    so the strip and the calendar can never disagree about which halves exist. None comes back
    when the whole window AND the current rate are zero: a 0-of-25,000 meter is noise, which
    is today's "not enrolled" rule widened from the rate to the window.

    `subscription_price` (`covering_subscription_price`) and `quote` (the employer's latest
    price) price the practical cap at today's price; without both it stays limit x (1 - d).
    """
    if not rows or not profiles:
        return None
    halves: list[PaceHalf] = []
    starts_on: date | None = None
    # The window's own §2.6 figure: what is already behind today.
    so_far = ZERO
    for row in rows:
        if row.stored and row.period_end < today:
            # The purchase happened and the user typed the contribution: their number wins
            # over any estimate this module could build (spec §1.3).
            entered = half_up2(
                (row.semi_annual_base + row.additional_payments) * row.contribution_pct
            )
            halves.append(
                PaceHalf(
                    label=row.label,
                    start=row.period_start,
                    end=row.period_end,
                    amount=entered,
                    source="entered",
                    basis=None,
                )
            )
            # Wholly behind us: the purchase is done, so second-guessing it with an estimate
            # of the same months would be the one thing this module must never do.
            so_far += entered
            continue
        amount, half_so_far, basis, start = _estimate(
            profiles, scenario_from_today, today, row.period_start, row.period_end
        )
        so_far += half_so_far
        # One start for the whole window: both halves walk the same timeline, so the earliest
        # profile they cut paydays at is one date (§W1).
        if start is not None:
            starts_on = start
        halves.append(
            PaceHalf(
                label=row.label,
                start=row.period_start,
                end=row.period_end,
                amount=amount,
                source="estimated",
                basis=basis,
            )
        )

    window = half_up2(sum((half.amount for half in halves), ZERO))
    if window <= ZERO and scenario_from_today.espp_pct <= ZERO:
        return None
    projected = half_up2(scenario_from_today.espp_pct * scenario_from_today.annual_salary)
    shared = {
        "key": LIMIT_ESPP_423,
        "label": LIMIT_LABELS[LIMIT_ESPP_423],
        "annualized": window,
        "so_far": half_up2(so_far),
        "measure": "window",
        "window_label": f"{_stamp(halves[0].start)} – {_stamp(halves[-1].end)} purchases",
        "halves": halves,
        "backfilled_from": None,
        "starts_on": starts_on,
        "projected_full_year": projected,
        # The rate behind `projected_full_year`, stated rather than left for the client to
        # re-derive (the strip's own "server figures only" rule).
        "current_rate": scenario_from_today.espp_pct,
    }
    soft_limit, soft_limit_basis = _practical_cap(limit, discount, subscription_price, quote)
    if soft_limit is None or soft_limit <= ZERO:
        # No cap entered (or a 100 % discount, which the setting's bounds forbid): the UI
        # renders a call-to-action, never a fabricated meter.
        return PaceItem(limit=None, ratio=None, tone="ok", **shared)
    ratio = (window / limit).quantize(RATIO_QUANTUM, rounding=ROUND_HALF_UP)
    soft_ratio = (window / soft_limit).quantize(RATIO_QUANTUM, rounding=ROUND_HALF_UP)
    if soft_ratio > OVER_ABOVE:
        tone = "over"
    elif soft_ratio >= WARN_AT:
        tone = "warn"
    else:
        tone = "ok"
    return PaceItem(
        limit=limit,
        ratio=ratio,
        tone=tone,
        soft_limit=soft_limit,
        soft_limit_basis=soft_limit_basis,
        soft_ratio=soft_ratio,
        projected_excess=max(ZERO, projected - soft_limit),
        **shared,
    )
