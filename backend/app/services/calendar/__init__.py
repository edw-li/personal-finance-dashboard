"""The calendar engine (2026-09-03 calendar spec §5): generated events are computed on read
from the services the owning pages already use, folded per (type, date) for vests and
paydays, and overlaid with the user's overrides. `compose()` is the only public entry.

Pure — no DB, no HTTP, no clock (`today` is a PARAMETER). The ROUTER loads `Sources`;
pytest drives this with literals."""

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

from app.services.espp_calc import OfferingInfo, StoredPeriod
from app.services.month_status import MonthStatus

from .fold import fold_same_day
from .generators import cards, custom, dividends, espp, payroll, ritual, rsu, taxes
from .generators.cards import CardFacts
from .generators.custom import CustomRow
from .generators.dividends import ExDividend
from .generators.payroll import PaydaySource
from .generators.taxes import TaxFacts
from .model import Event, Window
from .overrides import Override
from .overrides import apply as apply_overrides


@dataclass
class Sources:
    """Everything the generators read, as plain values. `cards` and `tax_facts` are the
    two the ROUTER derives rather than reads straight off a table (card roster + credits,
    the withholding tracker) — see api/calendar.py's `_card_facts` / `_tax_facts`."""

    grants: list = field(default_factory=list)  # grant-shaped rows (rsu_vesting.schedule)
    # generators.rsu.resolve's parallel list, when the ROUTER already resolved the
    # schedules for its health footer; None = let the generator resolve them.
    vest_schedules: list | None = None
    # The company's moved vest days ({scheduled: actual}, 2026-12-06 spec §2.4) — what
    # `vest_schedules` was resolved through, and what the generator resolves through when it
    # does so itself. Empty = none moved.
    vest_exceptions: dict = field(default_factory=dict)
    quote: Decimal | None = None  # latest employer quote; None = vests unpriced
    stored_periods: list[StoredPeriod] = field(default_factory=list)
    offerings: list[OfferingInfo] = field(default_factory=list)
    unsold_lots: list[tuple[date, date]] = field(default_factory=list)
    ex_dividends: list[ExDividend] = field(default_factory=list)  # HELD securities only
    payday_sources: list[PaydaySource] = field(default_factory=list)
    custom_rows: list[CustomRow] = field(default_factory=list)
    due_day: int = 1
    # The monthly update's state on the router's day (services/month_status.py, 2026-09-23 spec
    # §T6): the reminder asks it which parts are pending — the rule GET /coverage answers, never a
    # second derivation. None = an empty book (the reminder then asks for the first balances).
    month_status: MonthStatus | None = None
    tax_facts: dict[int, TaxFacts] = field(default_factory=dict)
    cards: list[CardFacts] = field(default_factory=list)


def _order(event: Event) -> tuple[date, str, str]:
    """(date, type, label) — except the monthly reminders, which sort by the month they ask about
    (`entity_ref`, YYYY-MM), oldest first: a backlog re-dated to one day reads Oct, Nov, Dec, Jan,
    not alphabetically (lane T code review, minor 1)."""
    within = event.entity_ref if event.type == "update_due" else event.label
    return (event.event_date, event.type, within)


def compose(
    window: Window,
    *,
    today: date,
    sources: Sources,
    overrides: dict[str, Override] | None = None,
) -> list[Event]:
    """Every event in the window, folded, overlaid, sorted by (date, type, label) — the monthly
    reminders by their month (`_order`)."""
    events: list[Event] = []
    events += rsu.vest_events(
        sources.grants,
        window,
        quote=sources.quote,
        exceptions=sources.vest_exceptions,
        schedules=sources.vest_schedules,
    )
    events += espp.espp_events(
        sources.stored_periods, sources.offerings, sources.unsold_lots, window
    )
    events += dividends.ex_dividend_events(sources.ex_dividends, window)
    events += payroll.payday_events(sources.payday_sources, window)
    events += taxes.tax_deadline_events(window, today, sources.tax_facts)
    events += cards.card_events(sources.cards, window, today)
    events += ritual.ritual_events(window, today, sources.due_day, sources.month_status)
    events += custom.custom_events(sources.custom_rows, window)
    composed = apply_overrides(fold_same_day(events), overrides or {})
    composed.sort(key=_order)
    return composed


__all__ = ["Sources", "compose"]
