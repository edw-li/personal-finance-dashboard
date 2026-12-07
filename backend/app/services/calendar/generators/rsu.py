"""RSU vests (2026-09-03 calendar spec §6 rsu row): one event per grant tranche, priced at
the latest employer quote — the fold merges same-day tranches into one chip with items."""

import logging
from collections.abc import Mapping
from datetime import date
from decimal import Decimal

from app.services import rsu_vesting
from app.services.withholding_calc import CA_SUPPLEMENTAL, FED_SUPPLEMENTAL

from ..model import Event, Item, Window, make_event, money

logger = logging.getLogger(__name__)

# The sell-to-cover legs withholding_calc prices a vest with. Marginal FICA is NOT here: it
# depends on year-to-date wages, which no single event can know — so the detail says
# "≈" and the gross stays the amount (spec §6).
SUPPLEMENTAL = FED_SUPPLEMENTAL + CA_SUPPLEMENTAL


def after_sell_to_cover(gross: Decimal) -> Decimal:
    return money(gross * (1 - SUPPLEMENTAL))


def resolve(
    grants: list, exceptions: Mapping[date, date]
) -> tuple[list[list[tuple[date, int]] | None], list[str]]:
    """ONE `rsu_vesting.schedule` call per grant, IN ORDER: each row's tranches, or None
    where the scheduler refuses a hand-edited row, plus those rows' labels. The router names
    the refusals in its health footer and hands this same list to `vest_events`, so the
    footer and the events cannot disagree — and the schedule is computed once per read.
    `exceptions` is the company's moved vest days (2026-12-06 spec §2.4), REQUIRED so no caller
    can schedule past them: event keys and ICS UIDs then follow the ACTUAL date. `{}` says
    "none moved"."""
    schedules: list[list[tuple[date, int]] | None] = []
    refused: list[str] = []
    for grant in grants:
        try:
            schedules.append(rsu_vesting.schedule(grant, exceptions))
        except (ValueError, OverflowError) as exc:
            # GET-never-rejects: name it in the log and drop its events.
            logger.warning("calendar: grant %r cannot be scheduled — %s", grant.label, exc)
            schedules.append(None)
            refused.append(grant.label)
    return schedules, refused


def vest_events(
    grants: list,
    window: Window,
    *,
    quote: Decimal | None,
    exceptions: Mapping[date, date],
    schedules: list[list[tuple[date, int]] | None] | None = None,
) -> list[Event]:
    """`grants` are grant-shaped rows (label, shares, cliff_pct, step_pct, first_vest_date,
    vest_quantum); `schedules` is `resolve`'s parallel list when the caller already has it
    (the router does, for its health footer) and is resolved here otherwise — through
    `exceptions`, the company's moved vest days, which every caller must hand over so the
    fallback can never schedule past them. A row rsu_vesting refuses contributes nothing, and
    `rsu_vesting.schedule` drops zero-share tranches (2026-12-06 spec §2.3): no $0 vest event."""
    if schedules is None:
        schedules, _refused = resolve(grants, exceptions)
    events: list[Event] = []
    for grant, tranches in zip(grants, schedules, strict=True):
        if tranches is None:
            continue
        for vest_date, shares in tranches:
            if not window.contains(vest_date):
                continue
            value = None if quote is None else money(quote * shares)
            detail = f"{shares} sh — {grant.label}"
            if value is not None:
                detail += f" · ≈ ${after_sell_to_cover(value):,.2f} after sell-to-cover"
            events.append(
                make_event(
                    vest_date,
                    "rsu_vest",
                    "vest",  # ONE ref per date: the fold merges the grants (spec §6 key note)
                    f"RSU vest — {grant.label}",
                    "RSU vest",
                    detail=detail,
                    amount=value,
                    direction="in",
                    basis="estimated",
                    href="/comp",
                    items=(Item(grant.label, value, None, f"{shares} sh"),),
                )
            )
    return events
