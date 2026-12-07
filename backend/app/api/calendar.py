"""The calendar router (2026-09-03 calendar spec §5, §13, §16): LOADERS only — every
rule lives in services/calendar, driven here as plain values. Regions, in order:

  1. loaders  → `_load_sources` (+ `_card_facts`, `_tax_facts`, `_held_ex_dividends`)
  2. `_compose_for` + GET /calendar
  3. custom events CRUD
  4. overrides PUT/DELETE
  5. ICS export, the token feed and token CRUD (Lane B)

GET-never-rejects: every degradable source degrades inside the loaders or compose();
nothing stored can 500 this."""

import hashlib
import logging
import secrets
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.espp import _espp_quote
from app.api.taxes import withholding_estimate
from app.config import settings
from app.database import get_db
from app.models import (
    CalendarEventOverride,
    CalendarFeedToken,
    CardCredit,
    CreditCard,
    CustomEvent,
    EsppLot,
    EsppOffering,
    EsppPeriod,
    PaycheckProfile,
    Person,
    PositionTransaction,
    RsuGrant,
    Security,
    SecurityDividendEvent,
    User,
)
from app.rate_limit import FEED_POLL, limiter
from app.schemas.calendar import (
    CalendarEventOut,
    CalendarItemOut,
    CalendarOut,
    CustomEventIn,
    CustomEventOut,
    FeedTokenCreated,
    FeedTokenIn,
    FeedTokenOut,
    LivingEstimateOut,
    OverrideIn,
    OverrideOut,
    SourceHealthOut,
)
from app.schemas.taxes import WithholdingOut
from app.services import clock
from app.services.business_days import next_business_day
from app.services.calendar import Sources, compose
from app.services.calendar.generators.cards import CardCreditFacts, CardFacts
from app.services.calendar.generators.custom import CustomRow
from app.services.calendar.generators.dividends import ExDividend
from app.services.calendar.generators.payroll import PaydaySource, PayRate
from app.services.calendar.generators.rsu import resolve as resolve_vests
from app.services.calendar.generators.taxes import TaxFacts
from app.services.calendar.ics import render
from app.services.calendar.model import KEY_RE, Event, Window
from app.services.calendar.overrides import Override
from app.services.changelog import ChangeBatch, batch_header, change_batch, pk_of, row_image
from app.services.coverage import load_coverage
from app.services.day_labels import long_day
from app.services.espp_calc import OfferingInfo, StoredPeriod
from app.services.living_estimate import living_estimates
from app.services.money import MONEY_MAX_ABS_12_2, quantize_money, require_reasonable_date
from app.services.paycheck_calc import breakdown, half_up2
from app.services.people import load_people, primary_person
from app.services.portfolio_calc import SHARE_Q, fold_transactions
from app.services.vest_exceptions import load_vest_exceptions

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/calendar", tags=["calendar"], dependencies=[Depends(get_current_user)])

ZERO = Decimal("0")
# A year plus wrap slack; the frontend asks for ~3-month windows, the fence is only
# against a runaway query composing decades of derived events.
MAX_SPAN_DAYS = 400
# The one cadence this calendar can date (spec §5). Any other cadence omits that person's
# paydays entirely — named in the health footer, never guessed here.
SEMI_MONTHLY_PERIODS = 24
# Used only when the roster has not been seeded at all, where there is exactly ONE payday
# source and the label is therefore never rendered.
UNNAMED_PERSON = "You"
# The overrides key grammar (spec §13), checked by the path parser so a malformed key 422s.
KEY_PATTERN = KEY_RE.pattern


# --- 1. loaders --------------------------------------------------------------------------


def _health(source: str, status: str, note: str | None = None) -> SourceHealthOut:
    return SourceHealthOut(source=source, status=status, note=note)


async def _held_ex_dividends(db: AsyncSession) -> list[ExDividend]:
    """(ticker, next_ex_div_date, held shares) for ACTIVE securities carrying an
    announcement that are actually HELD — folded shares > 0 summed across accounts
    (allocation()'s zero-share rule, SHARE_Q quantize included so dust does not count),
    priced at the LATEST stored per-share for the security (the announcement itself carries
    only a date, so the last declared dividend is the only estimate available)."""
    candidates = list(
        (
            await db.execute(
                select(Security)
                .where(Security.is_active.is_(True), Security.next_ex_div_date.is_not(None))
                .order_by(Security.ticker)
            )
        ).scalars()
    )
    if not candidates:
        return []
    txns = list(
        (
            await db.execute(
                select(PositionTransaction).order_by(
                    PositionTransaction.sort_index, PositionTransaction.id
                )
            )
        ).scalars()
    )
    shares_by_sec: dict[int, Decimal] = {}
    for pos in fold_transactions(txns).values():
        shares_by_sec[pos.security_id] = shares_by_sec.get(pos.security_id, ZERO) + pos.shares
    ids = [security.id for security in candidates]
    # Ascending by ex_date, so building the dict keeps the LATEST per-share per security.
    latest_per_share: dict[int, Decimal] = dict(
        (
            await db.execute(
                select(SecurityDividendEvent.security_id, SecurityDividendEvent.per_share)
                .where(SecurityDividendEvent.security_id.in_(ids))
                .order_by(SecurityDividendEvent.security_id, SecurityDividendEvent.ex_date)
            )
        ).all()
    )
    held: list[ExDividend] = []
    for security in candidates:
        shares = shares_by_sec.get(security.id, ZERO).quantize(SHARE_Q, rounding=ROUND_HALF_UP)
        if shares > 0:
            held.append(
                ExDividend(
                    security.ticker,
                    security.next_ex_div_date,
                    shares,
                    latest_per_share.get(security.id),
                )
            )
    return held


def _net_per_check(profile: PaycheckProfile) -> Decimal | None:
    """Net pay per check from the same waterfall the Paycheck page shows; a hand-edited
    cadence breakdown cannot divide by is left unpriced rather than invented."""
    if profile.pay_periods_per_year < 1:
        return None
    return half_up2(breakdown(profile)["net_pay"])


async def _payday_sources(
    db: AsyncSession, today: date, people: list[Person]
) -> tuple[list[PaydaySource], SourceHealthOut]:
    """Paydays follow EACH person's own timeline (2026-09-23 spec §W1): nothing on or before
    their first profile's date, and each payday priced by the profile in force on THAT day —
    so a raise shows from its first check and a September job has no August paydays. The
    source-level cadence and net are still the profile in force TODAY (the latest row effective
    today or earlier, else the earliest future one — paycheck.py's `_default_profile` rule,
    2026-08-27 spec §4.4), which is what the health footer names. One ordered pass. `people` is
    the caller's ONE roster read — the custom-event stamps need the same names."""
    primary = primary_person(people)
    in_force: dict[int | None, PaycheckProfile] = {}
    timelines: dict[int | None, list[PaycheckProfile]] = {}
    for profile in (
        await db.execute(select(PaycheckProfile).order_by(PaycheckProfile.effective_date))
    ).scalars():
        # A NULL person_id is the pre-household spelling of "the primary"; with no roster
        # every profile shares the one None bucket — the single unlabelled household.
        owner = (
            profile.person_id
            if profile.person_id is not None
            else (None if primary is None else primary.id)
        )
        timelines.setdefault(owner, []).append(profile)
        if profile.effective_date <= today or owner not in in_force:
            in_force[owner] = profile
    owners: list[int | None] = [person.id for person in people if person.id in in_force]
    if None in in_force:
        owners.append(None)
    names = {person.id: person.name for person in people}
    sources: list[PaydaySource] = []
    omitted: list[str] = []
    # Paid on another cadence under SOME profiles only: each payday follows the profile in
    # force on it (§W1), so the semi-monthly stretches still show — the footer says the rest
    # are left out rather than that all of them are.
    partly: list[str] = []
    for owner in owners:
        profile = in_force[owner]
        name = UNNAMED_PERSON if owner is None else names.get(owner, UNNAMED_PERSON)
        semi_monthly = profile.pay_periods_per_year == SEMI_MONTHLY_PERIODS
        timeline = timelines[owner]
        sources.append(
            PaydaySource(
                name,
                semi_monthly,
                _net_per_check(profile),
                owner,
                timeline=tuple(
                    PayRate(
                        row.effective_date,
                        row.pay_periods_per_year == SEMI_MONTHLY_PERIODS,
                        _net_per_check(row),
                    )
                    for row in timeline
                ),
                starts_on=timeline[0].effective_date,
            )
        )
        cadences = [row.pay_periods_per_year == SEMI_MONTHLY_PERIODS for row in timeline]
        if not any(cadences):
            omitted.append(name)
        elif not all(cadences):
            partly.append(name)
    if not sources:
        return sources, _health("payroll", "off", "no paycheck profile")
    notes = []
    if omitted:
        notes.append(f"{', '.join(omitted)}: paid on another cadence — paydays omitted")
    if partly:
        notes.append(
            f"{', '.join(partly)}: paid on another cadence for part of the time — those "
            "paydays omitted"
        )
    if notes:
        return sources, _health("payroll", "partial", "; ".join(notes))
    return sources, _health("payroll", "ok")


async def _card_facts(db: AsyncSession) -> tuple[list[CardFacts], SourceHealthOut]:
    """Active cards with their COUNTED credits. A card without `opened_on` still resets its
    calendar-cadence credits but has no fee or anniversary — the footer counts those."""
    cards = list(
        (
            await db.execute(
                select(CreditCard)
                .where(CreditCard.is_active.is_(True))
                .order_by(CreditCard.sort_order, CreditCard.id)
            )
        ).scalars()
    )
    if not cards:
        return [], _health("card", "off", "no cards entered")
    credits_by_card: dict[int, list[CardCreditFacts]] = {}
    for credit in (
        await db.execute(
            select(CardCredit)
            .where(
                CardCredit.card_id.in_([card.id for card in cards]),
                CardCredit.counts.is_(True),
            )
            .order_by(CardCredit.id)
        )
    ).scalars():
        credits_by_card.setdefault(credit.card_id, []).append(
            CardCreditFacts(credit.id, credit.label, credit.annual_value, credit.reset_cadence)
        )
    facts = [
        CardFacts(
            card.id,
            card.name,
            card.annual_fee,
            card.opened_on,
            tuple(credits_by_card.get(card.id, [])),
        )
        for card in cards
    ]
    undated = sum(1 for card in cards if card.opened_on is None)
    if undated:
        return facts, _health(
            "card",
            "partial",
            f"{undated} card(s) without an opened date — no fee, anniversary or "
            "anniversary-cadence credit events",
        )
    return facts, _health("card", "ok")


def _harbor_facts(
    year: int, estimate: WithholdingOut, prior_year_balance: Decimal | None = None
) -> TaxFacts:
    """One year's withholding estimate reduced to what the generator prices with. The
    prior-year LEG won only if it is the lesser of the two, which is exactly when the
    effective threshold is it — the sentence the detail then names."""
    harbor = estimate.safe_harbor
    if harbor is None:
        return TaxFacts(year, None, estimate.total.projected, None, prior_year_balance)
    leg = (
        "prior-year"
        if harbor.threshold is not None and harbor.threshold == harbor.effective_threshold
        else "current-year"
    )
    return TaxFacts(
        year, harbor.effective_threshold, estimate.total.projected, leg, prior_year_balance
    )


def _prior_note(note: str, prior_facts: TaxFacts | None) -> str:
    """A current-year note qualified by what the PRIOR year can still price. "dates only"
    is a lie standing beside a Jan 15 chip carrying money, so the note names it."""
    if prior_facts is None or prior_facts.effective_threshold is None:
        return note
    return f"{note}; Jan 15 is priced from {prior_facts.year}"


async def _tax_facts(
    db: AsyncSession, window: Window, today: date
) -> tuple[dict[int, TaxFacts], SourceHealthOut]:
    """At most ONE withholding computation per year touching the window (spec §16, §20):
    the current year's whenever the window still holds future dates, and the prior year's
    whenever one of ITS dates is both ahead and inside the window — Apr 15, the filing, or
    Jan 15, the prior year's Q4 estimated payment.

    The filing balance comes FIRST because it is a settled fact about LAST year: a missing
    current-year row costs the estimated-payment split and nothing else, so Apr 15 still
    carries what the return owes.

    Jan 15 is tax year `year - 1`'s Q4 (the generator's mapping), so only the PRIOR year's
    harbor can price it. Returning the current year alone left that payment amountless from
    Jan 1 to Jan 15 every year (2026-09-09 audit item 7) — the one date still able to close
    last year's shortfall, and therefore the one carrying all of it."""
    if window.end < today:
        return {}, _health(
            "tax", "ok", "statutory dates; amounts are estimated for the current year only"
        )
    prior_year = today.year - 1
    prior_balance: Decimal | None = None
    prior_facts: TaxFacts | None = None
    filing = next_business_day(date(today.year, 4, 15))
    # payment_dates(prior_year)[-1] — spelled here so the two dates read alike.
    prior_q4 = next_business_day(date(today.year, 1, 15))
    wants_filing = filing >= today and window.contains(filing)
    wants_q4 = prior_q4 >= today and window.contains(prior_q4)
    if wants_filing or wants_q4:
        try:
            prior = await withholding_estimate(db, prior_year, today)
        except HTTPException:
            prior = None
        if prior is not None:
            balance = prior.balance_projected
            if wants_filing and balance is not None and balance > 0:
                prior_balance = balance
            if wants_q4:
                # No prior-year balance on THIS one: that field is what the year's own
                # filing owes, and 2024's return is nobody's business on 2025's Q4.
                prior_facts = _harbor_facts(prior_year, prior)
    facts_by_year: dict[int, TaxFacts] = {} if prior_facts is None else {prior_year: prior_facts}
    try:
        current = await withholding_estimate(db, today.year, today)
    except HTTPException:
        # No current year: the shortfall split is unknowable, the filing balance is not.
        facts = TaxFacts(today.year, None, None, None, prior_balance)
        note = _prior_note(f"no {today.year} tax year entered — dates only", prior_facts)
        return facts_by_year | {today.year: facts}, _health("tax", "partial", note)
    harbor = current.safe_harbor
    if harbor is None:
        facts = TaxFacts(today.year, None, current.total.projected, None, prior_balance)
        note = _prior_note("no safe-harbor leg yet — estimated payments unknown", prior_facts)
        return facts_by_year | {today.year: facts}, _health("tax", "partial", note)
    facts = _harbor_facts(today.year, current, prior_balance)
    note = (
        "safe harbor met"
        if harbor.met
        else f"safe-harbor shortfall split across the remaining {today.year} payments"
    )
    return facts_by_year | {today.year: facts}, _health("tax", "ok", note)


async def _custom_rows(db: AsyncSession, window: Window, names: dict[int, str]) -> list[CustomRow]:
    """Rows whose occurrences CAN land in the window: a single date inside it, or a series
    that started on or before the window end and has not ended before the window start."""
    rows = (
        await db.execute(
            select(CustomEvent)
            .where(
                CustomEvent.event_date <= window.end,
                (CustomEvent.recurrence != "none") | (CustomEvent.event_date >= window.start),
                (CustomEvent.until.is_(None)) | (CustomEvent.until >= window.start),
            )
            .order_by(CustomEvent.event_date, CustomEvent.id)
        )
    ).scalars()
    return [
        CustomRow(
            event_id=row.id,
            event_date=row.event_date,
            label=row.label,
            detail=row.detail,
            person_id=row.person_id,
            # A tag pointing at a person who is somehow absent degrades to UNSTAMPED rather
            # than 500ing (GET-never-rejects) — the row still renders, without its name.
            person_name=None if row.person_id is None else names.get(row.person_id),
            amount=row.amount,
            direction=row.direction,
            recurrence=row.recurrence,
            until=row.until,
        )
        for row in rows
    ]


async def _load_sources(
    db: AsyncSession, window: Window, today: date, *, priced: bool = True
) -> tuple[Sources, list[SourceHealthOut], datetime | None]:
    """Every generator input as plain values, plus the health footer and the quote stamp.
    Health rows come out in SOURCE_FAMILIES order — `card` between tax and ritual.

    `priced=False` skips the withholding tracker, the costliest loader: it prices the tax
    deadlines and never names one ("Tax deadline — {which}" is fixed words), so the override
    labels (`_event_name`) load without it — and without its health row."""
    health: list[SourceHealthOut] = []
    # ONE roster read for these loaders: the payday owners and the custom-event person
    # stamps are the same people, and two reads are two chances to disagree. (`_tax_facts`
    # below reads its own inside the withholding tracker — that is the tracker's
    # computation, not this footer's, and it is skipped entirely without a tax year.)
    people = await load_people(db)
    names = {person.id: person.name for person in people}

    grants = list(
        (
            await db.execute(select(RsuGrant).order_by(RsuGrant.first_vest_date, RsuGrant.id))
        ).scalars()
    )
    ticker, quote, quoted_at = await _espp_quote(db)
    # The ONE schedule pass for the calendar's own events: `vest_schedules` below hands
    # the result to the generator, so the health note and the vests agree without paying
    # for the arithmetic twice. (The withholding tracker schedules for its own card.) Through
    # the company's vest-date exceptions, so a moved vest is keyed on the day it really vests.
    vest_exceptions = await load_vest_exceptions(db)
    vest_schedules, unschedulable = resolve_vests(grants, vest_exceptions)
    # BOTH gaps, not the first one found: fixing the ticker must not then reveal a refused
    # grant for the first time on the next load.
    gaps: list[str] = []
    if quote is None:
        gaps.append(
            "no ESPP/employer ticker configured — vest values unknown"
            if ticker is None
            else f"no current {ticker} price — vest values unknown"
        )
    if unschedulable:
        gaps.append(f"{len(unschedulable)} grant(s) cannot be scheduled")
    if not grants:
        health.append(_health("rsu", "off", "no RSU grants entered"))
    elif gaps:
        health.append(_health("rsu", "partial", "; ".join(gaps)))
    else:
        health.append(_health("rsu", "ok", f"valued at the {ticker} quote"))

    stored_periods = [
        StoredPeriod(
            id=row.id,
            label=row.label,
            period_start=row.period_start,
            period_end=row.period_end,
            semi_annual_base=row.semi_annual_base,
            additional_payments=row.additional_payments,
            contribution_pct=row.contribution_pct,
        )
        for row in (
            await db.execute(select(EsppPeriod).order_by(EsppPeriod.period_end, EsppPeriod.id))
        ).scalars()
    ]
    offerings = [
        OfferingInfo(offering_start=row.offering_start, subscription_price=row.subscription_price)
        for row in (
            await db.execute(select(EsppOffering).order_by(EsppOffering.offering_start))
        ).scalars()
    ]
    unsold_lots = [
        (row.purchase_date, row.qualifying_date)
        for row in (
            await db.execute(
                select(EsppLot).where(EsppLot.sold_date.is_(None)).order_by(EsppLot.purchase_date)
            )
        ).scalars()
    ]
    health.append(
        _health("espp", "ok")
        if stored_periods
        else _health("espp", "partial", "no purchase periods stored — purchase dates are derived")
    )

    ex_dividends = await _held_ex_dividends(db)
    unpriced = sum(1 for item in ex_dividends if item.per_share is None)
    if not ex_dividends:
        health.append(
            _health("dividend", "off", "no announced ex-dividend dates on held securities")
        )
    elif unpriced:
        health.append(
            _health(
                "dividend",
                "partial",
                f"{unpriced} announced date(s) without a stored per-share amount",
            )
        )
    else:
        health.append(_health("dividend", "ok"))

    payday_sources, payroll_health = await _payday_sources(db, today, people)
    health.append(payroll_health)

    tax_facts: dict[int, TaxFacts] = {}
    if priced:
        tax_facts, tax_health = await _tax_facts(db, window, today)
        health.append(tax_health)
    cards, card_health = await _card_facts(db)
    health.append(card_health)

    # The monthly update's two parts on the SAME product day this router read once (2026-09-23
    # spec §T6): the reminder lists what is pending from the month status coverage computes —
    # K3's rule, never re-derived here — and on the reminder day that status already read.
    month_status = (await load_coverage(db, today=today)).status
    due_day = month_status.reminder_day
    health.append(_health("ritual", "ok", f"reminder on day {due_day} of each month"))

    custom_rows = await _custom_rows(db, window, names)
    health.append(_health("custom", "ok"))

    sources = Sources(
        grants=grants,
        vest_schedules=vest_schedules,
        vest_exceptions=vest_exceptions,
        quote=quote,
        stored_periods=stored_periods,
        offerings=offerings,
        unsold_lots=unsold_lots,
        ex_dividends=ex_dividends,
        payday_sources=payday_sources,
        custom_rows=custom_rows,
        due_day=due_day,
        month_status=month_status,
        tax_facts=tax_facts,
        cards=cards,
    )
    return sources, health, quoted_at


async def _overrides(db: AsyncSession) -> dict[str, Override]:
    rows = (await db.execute(select(CalendarEventOverride))).scalars()
    return {
        row.event_key: Override(
            row.event_key, row.done_at is not None, row.hidden, row.note, row.amount
        )
        for row in rows
    }


# --- 2. compose + GET --------------------------------------------------------------------


async def _compose_for(
    db: AsyncSession, start: date, end: date, today: date, *, priced: bool = True
) -> tuple[list[Event], list[SourceHealthOut], datetime | None]:
    """Shared by GET /calendar and Lane B's ICS routes: load, compose, overlay. `priced=False`
    is the override labels' path (`_load_sources` says what it skips)."""
    window = Window(start, end)
    sources, health, quoted_at = await _load_sources(db, window, today, priced=priced)
    events = compose(window, today=today, sources=sources, overrides=await _overrides(db))
    return events, health, quoted_at


def _event_out(event: Event) -> CalendarEventOut:
    return CalendarEventOut(
        date=event.event_date,
        type=event.type,
        source=event.source,
        key=event.key,
        entity_ref=event.entity_ref,
        label=event.label,
        short_label=event.short_label,
        detail=event.detail,
        amount=event.amount,
        direction=event.direction,
        basis=event.basis,
        items=[
            CalendarItemOut(
                label=item.label, amount=item.amount, person_id=item.person_id, detail=item.detail
            )
            for item in event.items
        ],
        href=event.href,
        id=event.event_id,
        person_id=event.person_id,
        recurrence=event.recurrence,
        until=event.until,
        series_start=event.series_start,
        done=event.done,
        hidden=event.hidden,
        note=event.note,
        amount_overridden=event.amount_overridden,
    )


def _validated_span(start: date, end: date) -> None:
    # The house century fence first: the generators step a little past the window on either
    # side, and at year 1 or 9999 that date arithmetic raises (a 500, not a 422).
    require_reasonable_date(start, "start")
    require_reasonable_date(end, "end")
    if start > end:
        raise HTTPException(status_code=422, detail="start must be on or before end")
    if (end - start).days > MAX_SPAN_DAYS:
        raise HTTPException(
            status_code=422, detail=f"start to end must span at most {MAX_SPAN_DAYS} days"
        )


@router.get("", response_model=CalendarOut)
async def get_calendar(start: date, end: date, db: AsyncSession = Depends(get_db)) -> CalendarOut:
    """{events, sources, quote_as_of} for [start, end] INCLUSIVE, sorted by (date, type,
    label) — same-day monthly reminders by their month, oldest first. 422 on a day outside
    1900–2100, a reversed pair or a span past 400 days."""
    _validated_span(start, end)
    # The product clock, never the container's UTC day, read ONCE: the reminder date, the
    # fold's "today" and the living estimate's current month must all be the same
    # product-zone day (services/clock.py).
    today = clock.product_today()
    events, health, quoted_at = await _compose_for(db, start, end, today)
    # The day-to-day spending the dated events never include (2026-09-23 spec §B2).
    living = await living_estimates(db, start, end, today)
    return CalendarOut(
        events=[_event_out(event) for event in events],
        sources=health,
        quote_as_of=quoted_at,
        living=[
            LivingEstimateOut(
                month=item.month,
                amount=item.amount,
                basis=item.basis,
                months_in_average=item.months_in_average,
            )
            for item in living
        ],
    )


# --- 3. custom events: the one stored, user-owned source (spec §9.3 + money §6) ---------


def _custom_out(row: CustomEvent) -> CustomEventOut:
    return CustomEventOut(
        id=row.id,
        date=row.event_date,
        label=row.label,
        detail=row.detail,
        person_id=row.person_id,
        amount=row.amount,
        direction=row.direction,
        recurrence=row.recurrence,
        until=row.until,
    )


async def _get_custom_event(db: AsyncSession, event_id: int) -> CustomEvent:
    row = (
        await db.execute(select(CustomEvent).where(CustomEvent.id == event_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="custom event not found")
    return row


async def _validated_person_id(db: AsyncSession, person_id: int | None) -> int | None:
    """422 with the net-worth router's sentence, checked before the write so a bad id never
    surfaces as asyncpg's ForeignKeyViolationError inside a 500."""
    if person_id is not None and (await db.get(Person, person_id)) is None:
        raise HTTPException(status_code=422, detail=f"unknown person_id: {person_id}")
    return person_id


def _validated_amount(value: Decimal | None) -> Decimal | None:
    # Numeric(12,2): quantize_money's bounded quantize 422s a figure the column cannot hold.
    return None if value is None else quantize_money(value, "amount", max_abs=MONEY_MAX_ABS_12_2)


@router.post("/events", response_model=CustomEventOut, status_code=201)
async def create_custom_event(
    body: CustomEventIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> CustomEventOut:
    row = CustomEvent(
        event_date=body.date,
        label=body.label,
        detail=body.detail,
        person_id=await _validated_person_id(db, body.person_id),
        amount=_validated_amount(body.amount),
        direction=body.direction,
        recurrence=body.recurrence,
        until=body.until,
    )
    db.add(row)
    await db.flush()
    batch.record_insert(row)
    batch.label = f"Added calendar event {row.label}"
    response.headers.update(batch_header(await batch.commit()))
    return _custom_out(row)


@router.patch("/events/{event_id}", response_model=CustomEventOut)
async def update_custom_event(
    event_id: int,
    body: CustomEventIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> CustomEventOut:
    """Full replace — the form always submits every field. Whole-series edits only: a
    recurring row is one row, so this moves every occurrence at once (spec §2)."""
    row = await _get_custom_event(db, event_id)
    person_id = await _validated_person_id(db, body.person_id)
    amount = _validated_amount(body.amount)
    before = row_image(row)
    row.person_id = person_id
    row.event_date = body.date
    row.label = body.label
    row.detail = body.detail
    row.amount = amount
    row.direction = body.direction
    row.recurrence = body.recurrence
    row.until = body.until
    batch.record_update(row, before)
    batch.label = f"Edited calendar event {row.label}"
    response.headers.update(batch_header(await batch.commit()))
    return _custom_out(row)


@router.delete("/events/{event_id}", status_code=204)
async def delete_custom_event(
    event_id: int,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    """Imaged, so an Undo brings the row back under its id — and any override keyed
    `custom:<id>:<date>`, which this leaves standing, matches it again."""
    row = await _get_custom_event(db, event_id)
    batch.record_delete(row)
    batch.label = f"Deleted calendar event {row.label}"
    await db.delete(row)
    batch_id = await batch.commit()
    return Response(status_code=204, headers=batch_header(batch_id))


# --- 4. overrides: the user's edits on generated events (spec §13) ----------------------


async def _find_override(db: AsyncSession, key: str) -> CalendarEventOverride | None:
    where = CalendarEventOverride.event_key == key
    return (await db.execute(select(CalendarEventOverride).where(where))).scalar_one_or_none()


def _override_out(row: CalendarEventOverride) -> OverrideOut:
    return OverrideOut(
        key=row.event_key,
        done=row.done_at is not None,
        hidden=row.hidden,
        note=row.note,
        amount=row.amount,
    )


async def _event_name(db: AsyncSession, key: str) -> str:
    """How an Activity label names the event an override sits on: the calendar's own label and
    the day in its key — "Payday of Sep 15, 2026". Composed for that day as GET /calendar would,
    minus the tax pricing, which names nothing (`priced=False`); the overdue monthly reminder
    sits on today while its key keeps the nominal day, so a ritual key's window runs on to today.
    A key no event carries (or a day no calendar has — KEY_RE admits 2026-02-30) is named by the
    key itself. The label is the only reason an override route composes anything, so callers ask
    only once the write has recorded a row.

    A label is a nicety and must never cost the write it describes. The compose runs inside a
    SAVEPOINT, so a loader's database error cannot abort the write's transaction; and any
    failure at all — a loader that raises, a year the generators cannot step past (KEY_RE
    admits 0001 and 9999) — names the event by its key, with a warning in the log."""
    by_key = f"calendar event {key}"
    source, _ref, day_text = key.split(":")
    try:
        day = date.fromisoformat(day_text)
    except ValueError:
        return by_key
    today = clock.product_today()
    end = max(day, today) if source == "ritual" else day
    if (end - day).days > MAX_SPAN_DAYS:
        return by_key
    try:
        async with db.begin_nested():
            events, _health, _quoted_at = await _compose_for(db, day, end, today, priced=False)
    except Exception:
        logger.warning(
            "could not name calendar event %s; labelling it by its key", key, exc_info=True
        )
        return by_key
    for event in events:
        if event.key == key:
            return f"{event.label} of {long_day(day)}"
    return by_key


# The overlay a first PUT is judged against: what "no override row" means.
_NO_OVERRIDE: dict[str, object] = {"done_at": None, "hidden": False, "note": None, "amount": None}


def _override_label(before: dict[str, object] | None, after: dict[str, object], name: str) -> str:
    """The Activity sentence for one override write, read off its images: the drawer sends one
    verb at a time (Mark done, Hide, "Your figure" — which carries its note — and "Use the
    estimate"), so one change names its verb; several at once read as an edit."""
    was = before or _NO_OVERRIDE
    verbs: list[str] = []
    if (was["done_at"] is None) != (after["done_at"] is None):
        verbs.append(f"Marked {name} done" if after["done_at"] is not None else f"Reopened {name}")
    if was["hidden"] != after["hidden"]:
        verbs.append(f"Hid {name}" if after["hidden"] else f"Unhid {name}")
    if was["amount"] != after["amount"]:
        verbs.append(
            f"Set your figure for {name}"
            if after["amount"] is not None
            else f"Cleared your figure for {name}"
        )
    if not verbs and was["note"] != after["note"]:
        verbs.append(f"Edited the note on {name}")
    return verbs[0] if len(verbs) == 1 else f"Edited {name}"


@router.put("/overrides/{key}", response_model=OverrideOut)
async def put_override(
    body: OverrideIn,
    response: Response,
    key: str = Path(pattern=KEY_PATTERN, max_length=120),
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> OverrideOut:
    """Upsert, full replace (the house law): a PUT without an amount clears the figure.
    Logged as the one row's insert or update, so its Undo puts the overlay back as it was."""
    amount = _validated_amount(body.amount)
    row = await _find_override(db, key)
    before = None if row is None else row_image(row)
    if row is None:
        row = CalendarEventOverride(event_key=key)
        db.add(row)
    # done_at keeps WHEN it was ticked; a re-PUT with done=True on an already-done row
    # leaves the original stamp alone.
    if body.done and row.done_at is None:
        row.done_at = datetime.now(tz=UTC)
    elif not body.done:
        row.done_at = None
    row.hidden = body.hidden
    row.note = body.note
    row.amount = amount
    await db.flush()
    # updated_at is the server's (a default on insert, onupdate on update): the flush leaves
    # it expired and an async lazy load would raise, so read the row back before imaging it.
    await db.refresh(row)
    after = row_image(row)
    if before is None:
        batch.record_insert(row)
    else:
        batch.record_update(row, before)
    if batch.rows:  # a PUT that changed nothing records nothing, and composes nothing to name it
        batch.label = _override_label(before, after, await _event_name(db, key))
    response.headers.update(batch_header(await batch.commit()))
    return _override_out(row)


@router.delete("/overrides/{key}", status_code=204)
async def delete_override(
    key: str = Path(pattern=KEY_PATTERN, max_length=120),
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    """No client calls this today (the drawer PUTs a cleared overlay instead); logged all the
    same, so every write in the router answers to an Undo."""
    row = await _find_override(db, key)
    if row is None:
        raise HTTPException(status_code=404, detail="override not found")
    batch.label = f"Cleared your edits on {await _event_name(db, key)}"
    batch.record_delete(row)
    await db.delete(row)
    batch_id = await batch.commit()
    return Response(status_code=204, headers=batch_header(batch_id))


# --- 5. ICS: the download, the token feed, the tokens (spec §11) — Lane B --------------

ICS_MEDIA_TYPE = "text/calendar"  # Starlette appends "; charset=utf-8" to text/* itself
ICS_FILENAME = "financial-calendar.ics"
FEED_BACK_DAYS = 30
FEED_FORWARD_DAYS = 365
LAST_USED_BUMP = timedelta(hours=1)
# token_urlsafe(32) renders 43 characters; the window is wide either side so a future
# token size still fits. Checked IN THE HANDLER rather than as Query(min_length=...):
# FastAPI's 422 echoes the offending value straight back to the caller (and into any
# error log), and a malformed token must be indistinguishable from an unknown one.
FEED_TOKEN_MIN = 16
FEED_TOKEN_MAX = 128
# The one 200 body neither route declares through a response_model.
ICS_RESPONSES: dict[int | str, dict[str, object]] = {200: {"content": {ICS_MEDIA_TYPE: {}}}}

# The feed router carries NO auth dependency: the token in the URL is the credential, and a
# calendar app holds nothing else. Included separately by main.py.
feed_router = APIRouter(prefix="/calendar", tags=["calendar"])


def _hash_token(plaintext: str) -> str:
    return hashlib.sha256(plaintext.encode()).hexdigest()


def _ics_response(text: str, extra_headers: dict[str, str]) -> Response:
    return Response(content=text.encode("utf-8"), media_type=ICS_MEDIA_TYPE, headers=extra_headers)


@router.get("/export.ics", responses=ICS_RESPONSES)
async def export_ics(start: date, end: date, db: AsyncSession = Depends(get_db)) -> Response:
    """The "Add to calendar (.ics)" download: the same window fence as GET /calendar, the
    same composer, rendered once."""
    _validated_span(start, end)
    events, _health, _quoted_at = await _compose_for(db, start, end, clock.product_today())
    return _ics_response(
        render(events, public_url=settings.public_url),
        {"Content-Disposition": f'attachment; filename="{ICS_FILENAME}"'},
    )


@feed_router.get("/feed.ics", responses=ICS_RESPONSES)
@limiter.limit(FEED_POLL)
async def feed_ics(
    request: Request,
    token: str = Query(),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """The subscription feed: 30 days back, 365 forward. Unknown or revoked tokens 404 with
    one sentence — no oracle for token existence. The body's sha256 is the ETag; a matching
    If-None-Match is a 304 with no body, which is what makes a 12-hour poll cheap."""
    if not FEED_TOKEN_MIN <= len(token) <= FEED_TOKEN_MAX:
        raise HTTPException(status_code=404, detail="feed not found")
    presented_hash = _hash_token(token)
    row = (
        await db.execute(
            select(CalendarFeedToken).where(CalendarFeedToken.token_hash == presented_hash)
        )
    ).scalar_one_or_none()
    # The indexed equality NARROWS, compare_digest DECIDES: the credential verdict must not
    # rest on the database's collation semantics (a case-insensitive collation would widen
    # `=`) nor on an early-returning byte compare. Both sides are already hashes of a
    # 256-bit random token, so no secret is in the timing either way — this keeps it so.
    if row is None or not secrets.compare_digest(row.token_hash, presented_hash):
        raise HTTPException(status_code=404, detail="feed not found")
    now = datetime.now(tz=UTC)
    # At most one write per hour per token: a calendar app polls on its own schedule and an
    # UPDATE per poll would make a read endpoint a writer for no extra information.
    if row.last_used_at is None or now - row.last_used_at >= LAST_USED_BUMP:
        row.last_used_at = now
        await db.commit()
    today = clock.product_today()
    events, _health, _quoted_at = await _compose_for(
        db, today - timedelta(days=FEED_BACK_DAYS), today + timedelta(days=FEED_FORWARD_DAYS), today
    )
    body = render(events, public_url=settings.public_url).encode("utf-8")
    etag = f'"{hashlib.sha256(body).hexdigest()}"'
    headers = {"ETag": etag, "Cache-Control": "private, max-age=3600"}
    presented_etags = {
        candidate.strip().removeprefix("W/")
        for candidate in request.headers.get("if-none-match", "").split(",")
    }
    if etag in presented_etags:
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type=ICS_MEDIA_TYPE, headers=headers)


def _token_out(row: CalendarFeedToken) -> FeedTokenOut:
    return FeedTokenOut(
        id=row.id, label=row.label, created_at=row.created_at, last_used_at=row.last_used_at
    )


@router.get("/feed-tokens", response_model=list[FeedTokenOut])
async def list_feed_tokens(
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> list[FeedTokenOut]:
    rows = (
        await db.execute(
            select(CalendarFeedToken)
            .where(CalendarFeedToken.user_id == user.id)
            .order_by(CalendarFeedToken.created_at, CalendarFeedToken.id)
        )
    ).scalars()
    return [_token_out(row) for row in rows]


@router.post("/feed-tokens", response_model=FeedTokenCreated, status_code=201)
async def create_feed_token(
    body: FeedTokenIn,
    response: Response,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> FeedTokenCreated:
    """Mint, store the hash, hand back the plaintext ONCE. Logged, so an Undo can take a new
    link back — deleting the row is always safe. The image leaves the hash out: an Undo of that
    Undo then has no credential to put back and refuses, so no chain of Undos can revive a link
    (the reason revoke_feed_token is exempt)."""
    plaintext = secrets.token_urlsafe(32)
    row = CalendarFeedToken(user_id=user.id, token_hash=_hash_token(plaintext), label=body.label)
    db.add(row)
    await db.flush()
    await db.refresh(row)  # created_at is a server default
    image = {column: value for column, value in row_image(row).items() if column != "token_hash"}
    batch.record(row.__tablename__, pk_of(row), None, image)
    batch.label = f"Added calendar feed link {row.label}"
    response.headers.update(batch_header(await batch.commit()))
    return FeedTokenCreated(
        id=row.id, label=row.label, created_at=row.created_at, last_used_at=None, token=plaintext
    )


@router.delete("/feed-tokens/{token_id}", status_code=204)
async def revoke_feed_token(
    token_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> Response:
    row = await db.get(CalendarFeedToken, token_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(status_code=404, detail="feed token not found")
    await db.delete(row)
    await db.commit()
    return Response(status_code=204)
