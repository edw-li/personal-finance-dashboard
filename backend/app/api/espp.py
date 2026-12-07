"""ESPP API: the lots table, the periods editor, and the chained 25k modeler (spec §5).

Three column families meet here, and each one has its own quantum: `espp_lots` prices are
Numeric(14,5) — the one place in the app that is NOT 4dp, because a lot bought before a
stock split carries its split-adjusted price (a 61.23 purchase after a 2-for-1 and a
4-for-1 split is 61.23 / 8 = 7.65375) — shares are Numeric(12,4),
period money is Numeric(12,2) and contribution_pct is Numeric(10,9). Writers quantize to
the column scale BEFORE the first insert (money.py's bounds vocabulary), so an over-scale
value can never surface as a bare sqlstate 22003.

Reads never reject stored data: `espp_calc` quantizes computed outputs with a plain
`Decimal.quantize`, never money.py's bounded quantizers, and every hop of the espp_ticker
soft link degrades to null instead of raising (Plan 1 note: a clean seed has the setting
but no matching securities row). The modeler's price params carry the LATEST_PRICES bound
(Numeric(14,4), 10^10) rather than the lot family's 10^9 for the same reason: those params
default to a stored quote, and no quote the price job could have written may 422 a GET.

Every write is change-logged (2026-09-25 polish spec §6.1): one ChangeBatch per request, an
Activity label, and the X-Change-Batch header, so the Activity card — and the page's own
toast — can undo it exactly, id included. Undoing a delete after a new row took the same
purchase date, period label or offering start refuses with the replay sentence: the unique
index is the conflict, and an undo never overwrites the newer row.
"""

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.app_settings import read_espp_discount
from app.api.deps import get_current_user
from app.database import get_db
from app.models import (
    EsppLot,
    EsppOffering,
    EsppPeriod,
    LatestPrice,
    PaycheckProfile,
    PriceHistory,
    Security,
)
from app.schemas.espp import (
    BelowSubscriptionOut,
    HeldTotalsOut,
    LotIn,
    LotOut,
    LotsOut,
    LotTotalsOut,
    LotUpdate,
    ModelerOut,
    ModelerPeriodOut,
    ModelerTotalsOut,
    OfferingIn,
    OfferingOut,
    OfferingUpdate,
    PeriodIn,
    PeriodOut,
    PeriodUpdate,
    ResetSuggestionOut,
    ResetWatchOut,
    SoldTotalsOut,
)
from app.services import clock
from app.services.changelog import ChangeBatch, batch_header, change_batch, row_image
from app.services.day_labels import long_day
from app.services.employer_ticker import read_employer_ticker
from app.services.espp_calc import (
    ESPP_PCT_MAX,
    ESPP_PCT_MIN,
    ESPP_PCT_RANGE_MESSAGE,
    EmployerCloses,
    LotCheck,
    OfferingInfo,
    RecordedLot,
    ResetWatch,
    StoredPeriod,
    assume_resets,
    carry_into_year,
    ceil2,
    covering_offering,
    earliest_qualifying_day,
    first_qualifying_day,
    grant_date,
    last_weekday_of,
    lot_checks,
    lot_metrics,
    offering_checks,
    period_rate_check,
    plan_year_rows,
    position_totals,
    price_row_fmvs,
    purchase_dates,
    reset_watch,
    reset_watch_warning,
    run_modeler,
    running_avg_paid,
)
from app.services.money import (
    DATE_MAX,
    DATE_MIN,
    MONEY_MAX_ABS_12_2,
    MONEY_MAX_ABS_14_4,
    _quantize_bounded,
    quantize_money,
    quantize_price,
    require_reasonable_date,
)

router = APIRouter(prefix="/espp", tags=["espp"], dependencies=[Depends(get_current_user)])

ZERO = Decimal("0")
# espp_lots prices: Numeric(14,5) keeps 9 integer digits.
ESPP_PRICE_QUANTUM = Decimal("0.00001")
ESPP_PRICE_MAX_ABS = Decimal(10) ** 9
# The modeler's price knobs are never stored, so they wear their SOURCE's bound instead:
# latest_prices.price is Numeric(14,4) (10 integer digits), and a stored quote must never
# be able to 422 the no-param GET that reads it.
MODELER_PRICE_MAX_ABS = MONEY_MAX_ABS_14_4
# espp_lots.shares: Numeric(12,4) keeps 8.
SHARES_MAX_ABS = Decimal(10) ** 8
PCT_QUANTUM_9 = Decimal("0.000000001")
# Numeric(10,9) really only holds ONE integer digit, but the plan-range check below is what
# enforces that — this bound is only the NaN/absurd-magnitude fence, kept loose so a
# `contribution_pct=14` (meaning 14%) reports the plan's range, not a "10^1" complaint.
PCT_INPUT_MAX_ABS = Decimal(10) ** 10

# Both PKs are int4: an out-of-range id would reach asyncpg as a bare DataError (a 500),
# so it is fenced at the boundary — paycheck.py's IdPath, taxes.py's YearPath precedent.
INT32_MAX = 2**31 - 1
IdPath = Annotated[int, Path(ge=1, le=INT32_MAX)]

# The modeler's year filter runs over period_end.year, and every period date went
# through money.py's century guard — so the query param wears the same bounds.
YearQuery = Annotated[int | None, Query(ge=DATE_MIN.year, le=DATE_MAX.year)]


def _quantize5(value: Decimal, field: str, max_abs: Decimal = ESPP_PRICE_MAX_ABS) -> Decimal:
    """The espp price family. money.py owns the 422 vocabulary and the NaN / over-bound
    pre-checks; it just has no public 5dp quantizer, and its module is out of this task's
    scope — calling the shared helper beats minting a second phrasing for the same error.
    The `+ ZERO` is belt-and-braces, not load-bearing: collapsing the signed zero a tiny
    negative would keep is the house convention for anything that reaches the wire, but no
    current call order can reach one — `_positive_price` rejects <= 0 immediately after,
    and the only other caller stores the plan's price of two already-positive prices."""
    return _quantize_bounded(value, field, ESPP_PRICE_QUANTUM, max_abs) + ZERO


def _positive_price(value: Decimal, field: str, max_abs: Decimal = ESPP_PRICE_MAX_ABS) -> Decimal:
    quantized = _quantize5(value, field, max_abs)
    if quantized <= 0:
        raise HTTPException(status_code=422, detail=f"{field} must be positive")
    return quantized


def _positive_shares(value: Decimal, field: str) -> Decimal:
    # quantize_price, not quantize_shares: money.py's PRICE_QUANTUM (4dp) is exactly the
    # espp_lots.shares scale, while quantize_shares is 6dp for portfolio's Numeric(16,6).
    quantized = quantize_price(value, field, max_abs=SHARES_MAX_ABS) + ZERO
    if quantized <= 0:
        raise HTTPException(status_code=422, detail=f"{field} must be positive")
    return quantized


def _non_negative_money(value: Decimal, field: str) -> Decimal:
    quantized = quantize_money(value, field, max_abs=MONEY_MAX_ABS_12_2) + ZERO
    # Check the RAW value too: "-0.001" quantizes to -0.00, which compares == 0
    # (portfolio.py's _validated_annual_dividend posture).
    if value < 0 or quantized < 0:
        raise HTTPException(status_code=422, detail=f"{field} must be >= 0")
    return quantized


def _validated_pct(value: Decimal, field: str, stored: Decimal | None = None) -> Decimal:
    """Rule F (2026-12-06 spec §7): 0 (not participating) or 1–25 % of eligible pay. It
    is also the Plan 1 mis-scale guard: a 14 meant as 14% must never reach the chain.

    `stored` is the rate already on the row (a PATCH). The range is write-only, as on the
    paycheck (api/paycheck.py's _validated_espp_pct): the modeler sends a row back whole,
    so a stored rate outside the range, sent back unchanged, never blocks an edit."""
    quantized = _quantize_bounded(value, field, PCT_QUANTUM_9, PCT_INPUT_MAX_ABS) + ZERO
    if value >= 0 and quantized == stored:
        return quantized
    # The RAW value too: "-0.0000000001" quantizes to a zero that would pass.
    if value < 0 or not (quantized == 0 or ESPP_PCT_MIN <= quantized <= ESPP_PCT_MAX):
        raise HTTPException(status_code=422, detail=ESPP_PCT_RANGE_MESSAGE)
    return quantized


async def _espp_quote(db: AsyncSession) -> tuple[str | None, Decimal | None, datetime | None]:
    """app_settings['espp_ticker'] -> securities -> latest_prices, degrading at every hop.

    The first hop is services/employer_ticker.read_employer_ticker, the one reader of the
    setting: an unexpected envelope shape reads as "no ticker" rather than raising, and a
    stored "nvda" resolves as NVDA.
    """
    ticker = await read_employer_ticker(db)
    if ticker is None:
        return None, None, None
    security = (
        (await db.execute(select(Security).where(Security.ticker == ticker))).scalars().first()
    )
    if security is None:
        return ticker, None, None
    latest = await db.get(LatestPrice, security.id)
    if latest is None:
        return ticker, None, None
    return ticker, latest.price, latest.quoted_at


async def _employer_closes(db: AsyncSession, ticker: str | None) -> EmployerCloses:
    """The espp_ticker security's whole stored close history, ONE query per request — the
    policy checks look days up in Python. Both hops of the soft link degrade to an empty
    history (api/comp.py's _employer_bars posture), which keeps every check quiet."""
    if ticker is None:
        return EmployerCloses()
    security = (
        (await db.execute(select(Security).where(Security.ticker == ticker))).scalars().first()
    )
    if security is None:
        return EmployerCloses()
    rows = (
        await db.execute(
            select(PriceHistory.price_date, PriceHistory.close).where(
                PriceHistory.security_id == security.id
            )
        )
    ).all()
    return EmployerCloses((row[0], row[1]) for row in rows)


async def _offering_infos(db: AsyncSession) -> list[OfferingInfo]:
    """Every stored offering, oldest first, as the pure rules read them."""
    rows = (await db.execute(select(EsppOffering).order_by(EsppOffering.offering_start))).scalars()
    return [
        OfferingInfo(offering_start=row.offering_start, subscription_price=row.subscription_price)
        for row in rows
    ]


def _reset_watch_out(watch: ResetWatch) -> ResetWatchOut:
    below = watch.below_subscription
    return ResetWatchOut(
        below_subscription=(
            None
            if below is None
            else BelowSubscriptionOut(
                purchase_date=below.purchase_date,
                subscription_price=below.subscription_price,
                quote=below.quote,
                gap_pct=below.gap_pct,
            )
        ),
        suggested_offerings=[
            ResetSuggestionOut(
                after_purchase=item.after_purchase,
                offering_start=item.offering_start,
                subscription_price=item.subscription_price,
            )
            for item in watch.suggested_offerings
        ],
    )


# --- lots ---


def _validated_lot(
    purchase_date: date,
    qualifying_date: date | None,
    shares: Decimal,
    subscription_price: Decimal,
    purchase_fmv: Decimal,
    purchase_price: Decimal | None,
    sold_date: date | None,
    sold_price: Decimal | None,
    discount: Decimal,
    offerings: list[OfferingInfo],
    closes: EmployerCloses,
    check_qualifying: bool = True,
) -> dict:
    """One lot's stored columns, validated as a WHOLE row (Plan 4 house law) so a PATCH
    can hand over the merged values and get the same cross-field rules as a POST.

    The qualifying date (rule H, 2026-12-06 spec §2): blank derives the first qualifying
    day from the covering offering's grant date — its first trading day when the stored
    `closes` reach its start (rule A); a typed date EARLIER than it is refused, because a
    sale between the two would be labelled qualifying when it is not; a later one is kept
    (a broker record that is stricter wins). With no covering offering there is no grant
    leg to derive, but a typed date still has to be more than 1 year after the purchase
    (the rule's purchase leg). `check_qualifying` is False for a PATCH that carries
    neither date, so a stored early date never blocks an unrelated edit — the lots list
    warns about it instead.

    Raises before it returns anything, so a rejected request leaves no partial state.
    """
    require_reasonable_date(purchase_date, "purchase_date")
    covering = covering_offering(offerings, purchase_date)
    first_day = (
        None
        if covering is None
        else first_qualifying_day(purchase_date, grant_date(covering.offering_start, closes))
    )
    if qualifying_date is None:
        if first_day is None:
            raise HTTPException(
                status_code=422,
                detail="Add the offering this purchase belongs to, or type the qualifying date",
            )
        qualifying_date = first_day
    require_reasonable_date(qualifying_date, "qualifying_date")
    if qualifying_date < purchase_date:
        raise HTTPException(
            status_code=422, detail="qualifying_date must be on or after purchase_date"
        )
    if check_qualifying and first_day is not None and qualifying_date < first_day:
        raise HTTPException(
            status_code=422,
            detail=(
                f"The first qualifying day is {long_day(first_day)}: more than 2 years after "
                "the offering's first trading day and more than 1 year after the purchase"
            ),
        )
    if check_qualifying and first_day is None:
        floor = earliest_qualifying_day(purchase_date)
        if qualifying_date < floor:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"The earliest qualifying day is {long_day(floor)}: more than 1 year after "
                    "the purchase"
                ),
            )
    quantity = _positive_shares(shares, "shares")
    subscription = _positive_price(subscription_price, "subscription_price")
    fmv = _positive_price(purchase_fmv, "purchase_fmv")
    if purchase_price is None:
        # The plan's price (rule C): (1 - discount) x the lower price, ROUNDED UP to the
        # cent, stored at the column's 5 dp. Both operands are already positive, so this
        # is at least 0.01. A typed price is kept as typed (a pre-split lot's is 5 dp).
        price = _quantize5(
            ceil2((Decimal("1") - discount) * min(subscription, fmv)), "purchase_price"
        )
    else:
        price = _positive_price(purchase_price, "purchase_price")
    # A half-filled disposition is the one shape the computed columns cannot read.
    if (sold_date is None) != (sold_price is None):
        raise HTTPException(status_code=422, detail="sold_date and sold_price must be set together")
    if sold_date is not None:
        require_reasonable_date(sold_date, "sold_date")
        if sold_date < purchase_date:
            raise HTTPException(
                status_code=422, detail="sold_date must be on or after purchase_date"
            )
        sold_price = _positive_price(sold_price, "sold_price")
    return {
        "purchase_date": purchase_date,
        "qualifying_date": qualifying_date,
        "shares": quantity,
        "subscription_price": subscription,
        "purchase_fmv": fmv,
        "purchase_price": price,
        "sold_date": sold_date,
        "sold_price": sold_price,
    }


def _lot_out(
    lot: EsppLot, metrics: dict, avg_paid_to_date: Decimal | None, check: LotCheck
) -> LotOut:
    return LotOut(
        id=lot.id,
        purchase_date=lot.purchase_date,
        qualifying_date=lot.qualifying_date,
        shares=lot.shares,
        subscription_price=lot.subscription_price,
        purchase_fmv=lot.purchase_fmv,
        purchase_price=lot.purchase_price,
        sold_date=lot.sold_date,
        sold_price=lot.sold_price,
        notes=lot.notes,
        avg_paid_to_date=avg_paid_to_date,
        derived_qualifying_date=check.derived_qualifying_date,
        suggested_fmv=check.suggested_fmv,
        warnings=check.warnings,
        **metrics,
    )


async def _ordered_lots(db: AsyncSession) -> list[EsppLot]:
    """The chain in its one order, (purchase_date, id) — the list, the running average and
    the totals all read this same sequence."""
    return list(
        (await db.execute(select(EsppLot).order_by(EsppLot.purchase_date, EsppLot.id))).scalars()
    )


async def _running_average_for(db: AsyncSession, lot_id: int) -> Decimal | None:
    """The just-written lot's avg_paid_to_date, from the WHOLE chain — the write responses
    carry the same field the list does, so a client painting from one never meets a shape
    the other lacks (and a moved purchase_date re-slots the lot before this reads)."""
    rows = await _ordered_lots(db)
    for lot, average in zip(rows, running_avg_paid(rows), strict=True):
        if lot.id == lot_id:
            return average
    return None


async def _lot_response(db: AsyncSession, lot: EsppLot) -> LotOut:
    """A write's answer: every field the list carries, from the same readers — the
    warnings included, because a typed FMV or price that differs from the closes is kept
    and warned about, never refused (spec §4)."""
    ticker, current_price, _quoted_at = await _espp_quote(db)
    check = lot_checks(
        lot,
        await _offering_infos(db),
        await _employer_closes(db, ticker),
        await read_espp_discount(db),
    )
    return _lot_out(
        lot,
        lot_metrics(lot, current_price, clock.product_today()),
        await _running_average_for(db, lot.id),
        check,
    )


async def _get_lot(db: AsyncSession, lot_id: int) -> EsppLot:
    lot = await db.get(EsppLot, lot_id)
    if lot is None:
        raise HTTPException(status_code=404, detail="espp lot not found")
    return lot


async def _require_free_purchase_date(db: AsyncSession, purchase_date: date) -> None:
    taken = (
        (await db.execute(select(EsppLot).where(EsppLot.purchase_date == purchase_date)))
        .scalars()
        .first()
    )
    if taken is not None:
        raise HTTPException(
            status_code=409, detail=f"an espp lot for {purchase_date} already exists"
        )


@router.get("/lots", response_model=LotsOut)
async def list_lots(db: AsyncSession = Depends(get_db)) -> LotsOut:
    ticker, current_price, quoted_at = await _espp_quote(db)
    # One of the module's two clock reads (the modeler's year default is the other);
    # both are the PRODUCT day, so a PT evening cannot age a qualifying countdown a
    # day ahead of the calendar (audit item 31).
    today = clock.product_today()
    rows = await _ordered_lots(db)
    metrics = [lot_metrics(lot, current_price, today) for lot in rows]
    totals = position_totals(list(zip(rows, metrics, strict=True)))
    offerings = await _offering_infos(db)
    closes = await _employer_closes(db, ticker)
    discount = await read_espp_discount(db)
    period_ends = (await db.execute(select(EsppPeriod.period_end))).scalars().all()
    watch = reset_watch(
        offerings,
        purchase_dates([lot.purchase_date for lot in rows], period_ends, today),
        closes,
        current_price,
        today,
    )
    return LotsOut(
        espp_ticker=ticker,
        current_price=current_price,
        quoted_at=quoted_at,
        lots=[
            _lot_out(lot, m, average, lot_checks(lot, offerings, closes, discount))
            for lot, m, average in zip(rows, metrics, running_avg_paid(rows), strict=True)
        ],
        totals=LotTotalsOut(
            held=HeldTotalsOut(**totals["held"]), sold=SoldTotalsOut(**totals["sold"])
        ),
        reset_watch=_reset_watch_out(watch),
    )


@router.post("/lots", response_model=LotOut, status_code=201)
async def create_lot(
    body: LotIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> LotOut:
    fields = _validated_lot(
        purchase_date=body.purchase_date,
        qualifying_date=body.qualifying_date,
        shares=body.shares,
        subscription_price=body.subscription_price,
        purchase_fmv=body.purchase_fmv,
        purchase_price=body.purchase_price,
        sold_date=body.sold_date,
        sold_price=body.sold_price,
        discount=await read_espp_discount(db),
        offerings=await _offering_infos(db),
        closes=await _employer_closes(db, await read_employer_ticker(db)),
    )
    # purchase_date is the natural key. Plain check-then-409: two concurrent creates of
    # the same date would race into an IntegrityError, an accepted house class for a
    # single-user app.
    await _require_free_purchase_date(db, fields["purchase_date"])
    lot = EsppLot(notes=body.notes, **fields)
    db.add(lot)
    await db.flush()
    batch.record_insert(lot)
    batch.label = f"Added the lot purchased {long_day(lot.purchase_date)}"
    response.headers.update(batch_header(await batch.commit()))
    return await _lot_response(db, lot)


def _merged(provided: dict, key: str, current):
    """PATCH merge for a NOT NULL column: absent keeps it, and an explicit null reads as
    a no-op request rather than an error (portfolio.py's update_security posture)."""
    value = provided.get(key, current)
    return current if value is None else value


@router.patch("/lots/{lot_id}", response_model=LotOut)
async def update_lot(
    lot_id: IdPath,
    body: LotUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> LotOut:
    lot = await _get_lot(db, lot_id)
    provided = body.model_dump(exclude_unset=True)
    # Spec §2: the qualifying rule runs only when the body CARRIES a date — an explicit
    # null is the house no-op, so it carries nothing.
    dates_sent = any(provided.get(key) is not None for key in ("purchase_date", "qualifying_date"))
    fields = _validated_lot(
        purchase_date=_merged(provided, "purchase_date", lot.purchase_date),
        qualifying_date=_merged(provided, "qualifying_date", lot.qualifying_date),
        shares=_merged(provided, "shares", lot.shares),
        subscription_price=_merged(provided, "subscription_price", lot.subscription_price),
        purchase_fmv=_merged(provided, "purchase_fmv", lot.purchase_fmv),
        # NOT `_merged`: an explicit null here means "re-derive the plan's price from the
        # merged subscription/fmv pair", which is the only useful reading for a column
        # that cannot store a null.
        purchase_price=provided.get("purchase_price", lot.purchase_price),
        # The sold pair IS nullable, so an explicit null clears it — but only when both
        # halves are cleared together (_validated_lot rejects the half-filled row).
        sold_date=provided.get("sold_date", lot.sold_date),
        sold_price=provided.get("sold_price", lot.sold_price),
        discount=await read_espp_discount(db),
        offerings=await _offering_infos(db),
        closes=await _employer_closes(db, await read_employer_ticker(db)),
        check_qualifying=dates_sent,
    )
    if fields["purchase_date"] != lot.purchase_date:
        await _require_free_purchase_date(db, fields["purchase_date"])
    # Every raise is behind us — mutate only now, or a 422 halfway through a multi-field
    # PATCH would leave part of the row dirty for the next autoflush.
    before = row_image(lot)
    for name, value in fields.items():
        setattr(lot, name, value)
    if "notes" in provided:
        lot.notes = provided["notes"]
    batch.record_update(lot, before)
    batch.label = f"Edited the lot purchased {long_day(lot.purchase_date)}"
    response.headers.update(batch_header(await batch.commit()))
    return await _lot_response(db, lot)


@router.delete("/lots/{lot_id}", status_code=204)
async def delete_lot(
    lot_id: IdPath,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    lot = await _get_lot(db, lot_id)
    batch.record_delete(lot)
    batch.label = f"Deleted the lot purchased {long_day(lot.purchase_date)}"
    await db.delete(lot)
    return Response(status_code=204, headers=batch_header(await batch.commit()))


# --- periods ---


def _validated_period(
    label: str,
    period_start: date,
    period_end: date,
    semi_annual_base: Decimal,
    additional_payments: Decimal,
    contribution_pct: Decimal,
    stored_pct: Decimal | None = None,
) -> dict:
    trimmed = label.strip()
    if not trimmed:
        # A whitespace-only label passes min_length=1 and would render as a blank column
        # header in the modeler (portfolio.py's _validated_name posture).
        raise HTTPException(status_code=422, detail="label must not be blank")
    require_reasonable_date(period_start, "period_start")
    require_reasonable_date(period_end, "period_end")
    if period_end <= period_start:
        raise HTTPException(status_code=422, detail="period_end must be after period_start")
    return {
        "label": trimmed,
        "period_start": period_start,
        "period_end": period_end,
        "semi_annual_base": _non_negative_money(semi_annual_base, "semi_annual_base"),
        "additional_payments": _non_negative_money(additional_payments, "additional_payments"),
        "contribution_pct": _validated_pct(contribution_pct, "contribution_pct", stored_pct),
    }


async def _get_period(db: AsyncSession, period_id: int) -> EsppPeriod:
    period = await db.get(EsppPeriod, period_id)
    if period is None:
        raise HTTPException(status_code=404, detail="espp period not found")
    return period


async def _rate_timeline(db: AsyncSession, today: date) -> list[tuple[date, Decimal]]:
    """The ESPP participant's (effective_date, espp_pct) pairs — the person the stored
    periods belong to (api/paycheck.py's _espp_participants, primary first). Empty when
    the roster is, and when that person's own profiles have never deducted for the ESPP:
    _espp_participants falls back to the primary when no profile in force today deducts,
    and the primary's 0% is then "rate never entered", not a rate to compare with — "Use
    0%" would offer to zero every period. It is the chosen person's rates that must hold
    one, not anyone's: a partner's enrollment dated next January says nothing about the
    primary's paycheck."""
    # Imported here, not at the top: api/paycheck.py's pace reads this module's quote, and
    # a top-level import each way would make the two routers a circular import.
    from app.api.paycheck import _espp_participants

    participants = await _espp_participants(db, today)
    if not participants:
        return []
    rows = (
        await db.execute(
            select(PaycheckProfile.effective_date, PaycheckProfile.espp_pct).where(
                PaycheckProfile.person_id == participants[0].id
            )
        )
    ).all()
    timeline = [(row[0], row[1]) for row in rows]
    if not any(pct > 0 for _, pct in timeline):
        return []
    return timeline


def _period_out(period: EsppPeriod, timeline: list[tuple[date, Decimal]], today: date) -> PeriodOut:
    profile_pct, rate_warning = period_rate_check(
        period.period_start, period.period_end, period.contribution_pct, timeline, today
    )
    return PeriodOut(
        id=period.id,
        label=period.label,
        period_start=period.period_start,
        period_end=period.period_end,
        semi_annual_base=period.semi_annual_base,
        additional_payments=period.additional_payments,
        contribution_pct=period.contribution_pct,
        profile_pct=profile_pct,
        rate_warning=rate_warning,
    )


async def _period_response(db: AsyncSession, period: EsppPeriod) -> PeriodOut:
    today = clock.product_today()
    return _period_out(period, await _rate_timeline(db, today), today)


async def _require_free_label(db: AsyncSession, label: str) -> None:
    taken = (
        (await db.execute(select(EsppPeriod).where(EsppPeriod.label == label))).scalars().first()
    )
    if taken is not None:
        raise HTTPException(status_code=409, detail=f"espp period {label!r} already exists")


@router.get("/periods", response_model=list[PeriodOut])
async def list_periods(db: AsyncSession = Depends(get_db)) -> list[PeriodOut]:
    today = clock.product_today()
    timeline = await _rate_timeline(db, today)
    periods = (
        await db.execute(select(EsppPeriod).order_by(EsppPeriod.period_end, EsppPeriod.id))
    ).scalars()
    return [_period_out(period, timeline, today) for period in periods]


@router.post("/periods", response_model=PeriodOut, status_code=201)
async def create_period(
    body: PeriodIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> PeriodOut:
    """The modeler's Save on a derived row is what lands here — the row materializes — so the
    Activity label says "Saved", not "Added"."""
    fields = _validated_period(
        label=body.label,
        period_start=body.period_start,
        period_end=body.period_end,
        semi_annual_base=body.semi_annual_base,
        additional_payments=body.additional_payments,
        contribution_pct=body.contribution_pct,
    )
    await _require_free_label(db, fields["label"])
    period = EsppPeriod(**fields)
    db.add(period)
    await db.flush()
    batch.record_insert(period)
    batch.label = f"Saved the {period.label} purchase period"
    response.headers.update(batch_header(await batch.commit()))
    return await _period_response(db, period)


@router.patch("/periods/{period_id}", response_model=PeriodOut)
async def update_period(
    period_id: IdPath,
    body: PeriodUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> PeriodOut:
    period = await _get_period(db, period_id)
    provided = body.model_dump(exclude_unset=True)
    fields = _validated_period(
        label=_merged(provided, "label", period.label),
        period_start=_merged(provided, "period_start", period.period_start),
        period_end=_merged(provided, "period_end", period.period_end),
        semi_annual_base=_merged(provided, "semi_annual_base", period.semi_annual_base),
        additional_payments=_merged(provided, "additional_payments", period.additional_payments),
        contribution_pct=_merged(provided, "contribution_pct", period.contribution_pct),
        # Only a rate that CHANGES meets the plan's range (the paycheck's rule).
        stored_pct=period.contribution_pct,
    )
    if fields["label"] != period.label:
        await _require_free_label(db, fields["label"])
    before = row_image(period)
    for name, value in fields.items():
        setattr(period, name, value)
    batch.record_update(period, before)
    batch.label = f"Edited the {period.label} purchase period"
    response.headers.update(batch_header(await batch.commit()))
    return await _period_response(db, period)


@router.delete("/periods/{period_id}", status_code=204)
async def delete_period(
    period_id: IdPath,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    """The modeler's "Reset … to its derived values": without its stored row the period is
    planned from the chain again, so the Activity label says Reset."""
    period = await _get_period(db, period_id)
    batch.record_delete(period)
    batch.label = f"Reset the {period.label} purchase period"
    await db.delete(period)
    return Response(status_code=204, headers=batch_header(await batch.commit()))


# --- offerings ---


async def _get_offering(db: AsyncSession, offering_id: int) -> EsppOffering:
    offering = await db.get(EsppOffering, offering_id)
    if offering is None:
        raise HTTPException(status_code=404, detail="espp offering not found")
    return offering


def _offering_out(offering: EsppOffering, closes: EmployerCloses) -> OfferingOut:
    check = offering_checks(offering.offering_start, offering.subscription_price, closes)
    return OfferingOut(
        id=offering.id,
        offering_start=offering.offering_start,
        subscription_price=offering.subscription_price,
        notes=offering.notes,
        warnings=check.warnings,
        suggested_start=check.suggested_start,
        suggested_price=check.suggested_price,
    )


async def _offering_response(db: AsyncSession, offering: EsppOffering) -> OfferingOut:
    """Create and update stay permissive (spec §3): a start or price the closes disagree
    with is stored and warned about in the answer."""
    return _offering_out(offering, await _employer_closes(db, await read_employer_ticker(db)))


async def _require_free_offering_start(db: AsyncSession, start: date) -> None:
    taken = (
        (await db.execute(select(EsppOffering).where(EsppOffering.offering_start == start)))
        .scalars()
        .first()
    )
    if taken is not None:
        raise HTTPException(
            status_code=409, detail=f"espp offering starting {start.isoformat()} already exists"
        )


@router.get("/offerings", response_model=list[OfferingOut])
async def list_offerings(db: AsyncSession = Depends(get_db)) -> list[OfferingOut]:
    # Ascending offering_start: display order, and the modeler's first-purchase-year
    # math reads offerings[0] as the earliest (resolution itself is order-free).
    closes = await _employer_closes(db, await read_employer_ticker(db))
    offerings = (
        await db.execute(select(EsppOffering).order_by(EsppOffering.offering_start))
    ).scalars()
    return [_offering_out(offering, closes) for offering in offerings]


@router.post("/offerings", response_model=OfferingOut, status_code=201)
async def create_offering(
    body: OfferingIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> OfferingOut:
    require_reasonable_date(body.offering_start, "offering_start")
    price = _positive_price(body.subscription_price, "subscription_price")
    await _require_free_offering_start(db, body.offering_start)
    offering = EsppOffering(
        offering_start=body.offering_start, subscription_price=price, notes=body.notes
    )
    db.add(offering)
    await db.flush()
    batch.record_insert(offering)
    batch.label = f"Added the offering starting {long_day(offering.offering_start)}"
    response.headers.update(batch_header(await batch.commit()))
    return await _offering_response(db, offering)


@router.patch("/offerings/{offering_id}", response_model=OfferingOut)
async def update_offering(
    offering_id: IdPath,
    body: OfferingUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> OfferingOut:
    offering = await _get_offering(db, offering_id)
    provided = body.model_dump(exclude_unset=True)
    start = _merged(provided, "offering_start", offering.offering_start)
    require_reasonable_date(start, "offering_start")
    raw_price = _merged(provided, "subscription_price", offering.subscription_price)
    price = _positive_price(raw_price, "subscription_price")
    if start != offering.offering_start:
        await _require_free_offering_start(db, start)
    # Every raise is behind us — mutate only now (update_lot's posture).
    before = row_image(offering)
    offering.offering_start = start
    offering.subscription_price = price
    if "notes" in provided:
        offering.notes = provided["notes"]  # explicit null clears (nullable column)
    batch.record_update(offering, before)
    batch.label = f"Edited the offering starting {long_day(offering.offering_start)}"
    response.headers.update(batch_header(await batch.commit()))
    return await _offering_response(db, offering)


@router.delete("/offerings/{offering_id}", status_code=204)
async def delete_offering(
    offering_id: IdPath,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    offering = await _get_offering(db, offering_id)
    batch.record_delete(offering)
    batch.label = f"Deleted the offering starting {long_day(offering.offering_start)}"
    await db.delete(offering)
    return Response(status_code=204, headers=batch_header(await batch.commit()))


# --- modeler ---


def _recorded(lot: EsppLot) -> RecordedLot:
    return RecordedLot(
        purchase_date=lot.purchase_date,
        shares=lot.shares,
        subscription_price=lot.subscription_price,
        purchase_fmv=lot.purchase_fmv,
        purchase_price=lot.purchase_price,
    )


def _summary(sources: set[str | None], words: dict[str, str]) -> str:
    """One payload-level word for the rows' own sources: the shared one when every row
    agrees and the payload vocabulary has a word for it, else "mixed"."""
    if len(sources) == 1:
        (source,) = sources
        if source in words:
            return words[source]
    return "mixed"


@router.get("/modeler", response_model=ModelerOut)
async def modeler(
    subscription_price: Decimal | None = None,
    purchase_fmv: Decimal | None = None,
    carry_forward: Decimal | None = None,
    year: YearQuery = None,
    assume_reset: bool = False,
    db: AsyncSession = Depends(get_db),
) -> ModelerOut:
    """One calendar year chained against the 25k limit, rows planned by stored-wins /
    recorded-is-fact / derive-to-fill (spec 2026-08-23 §3.3, §5.2; 2026-12-06 §6).
    Nothing here is stored; a derived row materializes only when the user saves it.

    Knobs: blank subscription = per-purchase offering resolution (quote fallback +
    warning); blank FMV = the latest quote. Either FMV moves only purchases that have not
    happened — a recorded lot keeps its FMV and a past purchase takes its stored close.
    Blank carry = the previous year's last carry when it is known, else 0.
    `assume_reset=true` prices the year's later purchases from a hypothetical reset
    offering after a future purchase below its subscription price (off by default: the
    rule is the plan's, not its documents').
    """
    stored = list(
        (
            await db.execute(select(EsppPeriod).order_by(EsppPeriod.period_end, EsppPeriod.id))
        ).scalars()
    )
    offerings = await _offering_infos(db)
    lots = [_recorded(lot) for lot in await _ordered_lots(db)]
    today = clock.product_today()
    discount = await read_espp_discount(db)
    target_year = year if year is not None else today.year
    ticker, latest_price, quoted_at = await _espp_quote(db)
    if latest_price is not None and latest_price <= 0:
        # run_modeler's documented precondition is a POSITIVE price (it divides by both
        # the subscription price and the derived purchase price). A quote that cannot
        # price a purchase reads as NO quote — the 422s below then name the param that
        # fixes it, which is the honest answer and never a 500 on a GET. The typed knobs
        # keep their own `_positive_price` fence.
        latest_price, quoted_at = None, None
    # MODELER_PRICE_MAX_ABS, not the lot family's 10^9: these values are never stored, and
    # they DEFAULT to latest_prices.price — a 10^9 fence here would let the price job write
    # a quote that 422s a no-param GET. Lots keep 10^9, which is their real column limit.
    sub_override = (
        None
        if subscription_price is None
        else _positive_price(subscription_price, "subscription_price", MODELER_PRICE_MAX_ABS)
    )
    fmv_override = (
        None
        if purchase_fmv is None
        else _positive_price(purchase_fmv, "purchase_fmv", MODELER_PRICE_MAX_ABS)
    )
    fmv = fmv_override if fmv_override is not None else latest_price
    if fmv is None:
        raise HTTPException(
            status_code=422,
            detail=f"no live price for {ticker or 'the espp ticker'}; pass purchase_fmv",
        )
    typed_carry = (
        None if carry_forward is None else _non_negative_money(carry_forward, "carry_forward")
    )
    closes = await _employer_closes(db, ticker)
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
        for row in stored
    ]

    rows, warnings = plan_year_rows(
        target_year, stored_periods, offerings, latest_price, sub_override, lots=lots, today=today
    )
    unpriced = [row.label for row in rows if row.subscription_price is None]
    if unpriced:
        raise HTTPException(
            status_code=422,
            detail=(
                f"no offering covers {', '.join(unpriced)} and no live price for "
                f"{ticker or 'the espp ticker'}; pass subscription_price"
            ),
        )
    rows, fmv_warnings = price_row_fmvs(
        rows, closes, fmv, "override" if fmv_override is not None else "quote"
    )
    warnings.extend(fmv_warnings)
    # A typed subscription price prices every row, so there is nothing left to reset.
    reset_applied = assume_reset and sub_override is None
    if reset_applied:
        rows = assume_resets(rows, today)
    carry = (
        typed_carry
        if typed_carry is not None
        else carry_into_year(
            target_year, stored_periods, offerings, lots, closes, latest_price, discount, today
        )
    )

    result = run_modeler(rows, purchase_fmv=fmv, carry_forward=carry, discount=discount)
    warnings.extend(result.warnings)
    watch = reset_watch(
        offerings,
        purchase_dates([lot.purchase_date for lot in lots], [p.period_end for p in stored], today),
        closes,
        latest_price,
        today,
    )
    below = watch.below_subscription
    if below is not None and target_year >= below.purchase_date.year:
        warnings.append(reset_watch_warning(below, ticker))

    # Year chips (spec §5.2): stored years ∪ recorded years ∪ offering-covered purchase
    # years ∪ now/next.
    years = (
        {row.period_end.year for row in stored}
        | {lot.purchase_date.year for lot in lots}
        | {today.year, today.year + 1}
    )
    if offerings:
        first = offerings[0].offering_start
        # An offering's first purchase is the first Feb/Aug purchase on or after its start
        # (coverage keys on the purchase date, 2026-12-06 spec §3): a start up to the last
        # weekday of August still buys that year; any later one waits for next February.
        first_purchase_year = (
            first.year if first <= last_weekday_of(first.year, 8) else first.year + 1
        )
        years.update(range(first_purchase_year, today.year + 1))

    subscription_source = _summary(
        {row.period.subscription_source for row in result.periods},
        {"override": "override", "offering": "offering", "latest_price": "latest_price"},
    )
    fmv_source = _summary(
        {row.period.fmv_source for row in result.periods},
        {"override": "override", "quote": "latest_price"},
    )
    if sub_override is not None and fmv_source == "override":
        price_source = "params"
    elif fmv_source == "mixed":
        price_source = "mixed"
    else:
        price_source = "latest_price"
    # Provenance, not data: the quote is only behind these numbers when a value actually
    # fell back to it.
    used_quote = any(
        row.period.fmv_source == "quote" or row.period.subscription_source == "latest_price"
        for row in result.periods
    )
    return ModelerOut(
        year=target_year,
        espp_ticker=ticker,
        price_source=price_source,
        subscription_source=subscription_source,
        fmv_source=fmv_source,
        quoted_at=quoted_at if used_quote else None,
        subscription_price=sub_override,
        purchase_fmv=fmv,
        carry_forward=result.carry_forward,
        discount_pct=discount,
        available_years=sorted(years),
        warnings=warnings,
        periods=[
            ModelerPeriodOut(
                id=row.period.period_id,
                stored=row.period.stored,
                label=row.period.label,
                period_start=row.period.period_start,
                period_end=row.period.period_end,
                semi_annual_base=row.period.semi_annual_base,
                additional_payments=row.period.additional_payments,
                contribution_pct=row.period.contribution_pct,
                subscription_price=row.period.subscription_price,
                offering_start=row.period.offering_start,
                subscription_source=row.period.subscription_source,
                purchase_fmv=row.purchase_fmv,
                fmv_source=row.period.fmv_source,
                recorded=row.period.recorded is not None,
                contribution_known=row.period.contribution_known,
                illustrative=row.period.illustrative,
                eligible_earnings=row.eligible_earnings,
                contribution=row.contribution,
                available=row.available,
                purchase_price=row.purchase_price,
                shares_before_limit=row.shares_before_limit,
                unused_25k=row.unused_25k,
                max_shares_25k=row.max_shares_25k,
                over_limit=row.over_limit,
                shares=row.shares,
                cost=row.cost,
                carry_forward_out=row.carry_forward_out,
                refund=row.refund,
                value_25k=row.value_25k,
            )
            for row in result.periods
        ],
        totals=ModelerTotalsOut(
            total_25k_value=result.totals.total_25k_value,
            out_of_pocket_cost=result.totals.out_of_pocket_cost,
            fmv_of_shares=result.totals.fmv_of_shares,
            remaining_25k=result.totals.remaining_25k,
            total_shares=Decimal(result.totals.total_shares),
            total_contribution=result.totals.total_contribution,
            total_refund=result.totals.total_refund,
            contributions_complete=result.totals.contributions_complete,
        ),
        assume_reset=reset_applied,
        reset_watch=_reset_watch_out(watch),
    )
