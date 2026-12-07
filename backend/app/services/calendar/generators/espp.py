"""ESPP dates (spec §6 espp row): purchase period ends (stored + derived), unsold lots'
qualifying dates, offering starts, and around every purchase the plan's two election dates
(2026-12-06 spec §10): the withdrawal deadline and open enrollment. The purchase carries the
modeler's `contribution` — eligible earnings x the period's rate — which needs no share price,
so the calendar and the ESPP modeler cannot disagree about it. The other dates carry no money.
"""

from datetime import MAXYEAR, date, timedelta

from app.services.day_labels import long_day
from app.services.espp_calc import OfferingInfo, StoredPeriod, half_up2, plan_year_rows

from ..model import Event, Window, make_event

# Rule G: a participant may withdraw up to 10 days before a purchase, and open enrollment runs
# about the 14th–28th of the month before a period starts. Both are the plan documents' own
# approximations, so the events say "(about)" and are estimated, never confirmed.
WITHDRAWAL_LEAD_DAYS = 10
ENROLLMENT_DAY = 14


def _enrollment_day(period_start: date) -> date:
    """The 14th of the month before the period starts: Feb 14 for March, Aug 14 for September."""
    if period_start.month == 1:
        return date(period_start.year - 1, 12, ENROLLMENT_DAY)
    return date(period_start.year, period_start.month - 1, ENROLLMENT_DAY)


def espp_events(
    stored_periods: list[StoredPeriod],
    offerings: list[OfferingInfo],
    unsold_lots: list[tuple[date, date]],  # (purchase_date, qualifying_date)
    window: Window,
) -> list[Event]:
    events: list[Event] = []
    # Pricing inputs deliberately empty: the calendar needs labels and dates only. One year
    # past the window, because a period that starts in September funds NEXT year's purchases
    # and its enrollment falls in this year's August; capped where date() ends.
    for year in range(window.start.year, min(window.end.year + 1, MAXYEAR) + 1):
        rows, _warnings = plan_year_rows(year, stored_periods, [], None, None)
        for row in rows:
            if window.contains(row.period_end):
                # run_modeler's contribution line — eligible earnings x the period's rate —
                # needs no price, so the calendar computes exactly the figure the modeler
                # would (spec §6 espp row). A derived row with nothing to seed from is
                # unknowable, never $0.00.
                eligible = row.semi_annual_base + row.additional_payments
                contribution = half_up2(eligible * row.contribution_pct) if eligible > 0 else None
                events.append(
                    make_event(
                        row.period_end,
                        "espp_purchase",
                        "purchase",
                        f"ESPP purchase — {row.label}",
                        "ESPP purchase",
                        detail=(
                            row.label
                            if contribution is None
                            else f"{row.label} · contribution ≈ ${contribution:,.2f}"
                        ),
                        amount=contribution,
                        direction="neutral",  # converts already-deducted pay (spec §6)
                        basis="estimated",
                        href="/espp",
                    )
                )
            withdrawal = row.period_end - timedelta(days=WITHDRAWAL_LEAD_DAYS)
            if window.contains(withdrawal):
                events.append(
                    make_event(
                        withdrawal,
                        "espp_withdrawal",
                        "withdrawal",
                        "ESPP withdrawal deadline (about)",
                        "ESPP withdrawal deadline",
                        detail=(
                            f"Last day to withdraw before the {long_day(row.period_end)} purchase"
                        ),
                        basis="estimated",
                        href="/espp",
                    )
                )
            enrollment = _enrollment_day(row.period_start)
            if window.contains(enrollment):
                events.append(
                    make_event(
                        enrollment,
                        "espp_enrollment",
                        "enrollment",
                        "ESPP open enrollment (about)",
                        "ESPP open enrollment",
                        detail=(
                            "Open enrollment runs about the 14th–28th: the time to raise your "
                            f"rate for the period starting {long_day(row.period_start)}"
                        ),
                        basis="estimated",
                        href="/espp",
                    )
                )
    for purchase_date, qualifying_date in unsold_lots:
        if window.contains(qualifying_date):
            events.append(
                make_event(
                    qualifying_date,
                    "espp_qualify",
                    f"qualify-{purchase_date.isoformat()}",
                    f"ESPP lot qualifies — {purchase_date.isoformat()}",
                    "ESPP lot qualifies",
                    detail=f"{purchase_date.isoformat()} lot qualifies",
                    basis="confirmed",
                    href="/espp",
                )
            )
    for offering in offerings:
        if window.contains(offering.offering_start):
            events.append(
                make_event(
                    offering.offering_start,
                    "offering_start",
                    "offering",
                    "ESPP offering starts",
                    "ESPP offering",
                    detail=f"subscription price {offering.subscription_price}",
                    basis="confirmed",
                    href="/espp",
                )
            )
    return events
