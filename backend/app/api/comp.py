"""Comp API: comp REVIEWS — one row per review statement, with its metrics and its checks
against the statement computed on read (2026-12-06 spec §4; the Focal History table of spec §5
before it).

Writers quantize to the column scale BEFORE the first insert (money.py's bounds
vocabulary): bases Numeric(12,2) -> 10^10, RSU counts Numeric(12,4) -> 10^8, prices
Numeric(14,4) -> 10^10, the stated totals Numeric(14,2) -> 10^12. Reads never reject stored
data — `comp_calc` uses plain quantizes and degrades every missing/zero input to null instead
of raising.

Only `label`, `cycle`, `focal_year`, `current_base` and `split_factor` are NOT NULL. On PATCH
that splits the null semantics: a null on those five is the house no-op, while a null on any
other column really CLEARS it (a raise that never happened, a grant that was withdrawn).
That is the deliberate difference from the espp lots router, where nothing clears. The label
is the natural key; a focal year may repeat (an accelerated focal can share a calendar year
with that year's standard one).

/reviews records a statement in one step (2026-12-06 spec §5): the review and the grants it
made, converted to today's units, in ONE batch — and /reviews/preview runs the very same
conversion and checks without writing. /events/{id}/follow-ups says what a recorded raise
implies elsewhere (a paycheck profile, ESPP eligible pay, the year's tax inputs).

The second half of the file is /rsu-grants (2026-08-21 spec §3): grant PARAMETERS in,
`rsu_vesting`'s schedule out. No vest row is ever stored, so every echo recomputes — and
the vested/unvested split is judged on the product clock, read at the route.

Then /vest-date-exceptions (2026-12-06 spec §2.4): the company-wide grid days that moved. Every
caller of `rsu_vesting.schedule` loads that map once per request and passes it in.

The last is /vesting-schedule (spec §4), the whole Comp card set in one computed payload.
It is a pure READ over stored rows, so it degrades where the CRUD half raises: an unpriced
vest, an unconfigured ticker, even a hand-edited grant `_validated_grant` would refuse all
come back 200 with a warning. A past vest is worth the prior trading day's close — the
employer's taxable FMV (2026-12-06 spec §2.5).

Every write is change-logged (2026-09-25 polish spec §6.1): one ChangeBatch per request, an
Activity label, and the X-Change-Batch header, so the Activity card — and the page's own
toast — can undo a create, an edit or a delete exactly, id included. Undoing a delete after a
new row took the same review label or grant label refuses with the replay sentence: the unique
index is the conflict, and an undo never overwrites the newer row.
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from itertools import groupby
from types import SimpleNamespace
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user

# The espp router owns the espp_ticker -> securities -> latest_prices soft link; the vest
# calendar borrows it rather than minting a second copy (taxes.py imports it on the same
# precedent — the employer ticker is one setting, not one per feature).
from app.api.espp import _espp_quote
from app.database import get_db
from app.models import (
    CompEvent,
    EsppPeriod,
    PaycheckProfile,
    PriceHistory,
    RsuGrant,
    Security,
    VestDateException,
)
from app.schemas.comp import (
    CompEventIn,
    CompEventOut,
    CompEventUpdate,
    EsppFollowUpOut,
    NextVestOut,
    PaycheckFollowUpOut,
    ReviewCreatedOut,
    ReviewFollowUpsOut,
    ReviewGrantPreviewOut,
    ReviewIn,
    ReviewMetricsOut,
    ReviewPreviewOut,
    RsuGrantIn,
    RsuGrantOut,
    RsuGrantUpdate,
    SeedCandidateOut,
    VestDateExceptionIn,
    VestDateExceptionOut,
    VestDateExceptionUpdate,
    VestDayOut,
    VestingScheduleOut,
    VestingTilesOut,
    VestOut,
    VestPreviewOut,
)
from app.schemas.paycheck import ProfileIn
from app.services import clock, rsu_vesting
from app.services.changelog import (
    ChangeBatch,
    batch_header,
    change_batch,
    lock_children,
    lock_parent,
    row_image,
)
from app.services.comp_calc import metrics, rsu_checks, unvested_check
from app.services.comp_followups import eligible_pay
from app.services.money import (
    MONEY_MAX_ABS_12_2,
    MONEY_MAX_ABS_14_4,
    MONEY_QUANTUM,
    PRICE_QUANTUM,
    quantize_money,
    quantize_price,
    require_reasonable_date,
)
from app.services.people import load_people, primary_person
from app.services.vest_exceptions import load_vest_exceptions

router = APIRouter(prefix="/comp", tags=["comp"], dependencies=[Depends(get_current_user)])

ZERO = Decimal("0")
# The sheet's history starts in the 2020s; this is the mistyped-year fence (money.py's
# century guard, narrowed — a comp event has no business in 1900).
MIN_FOCAL_YEAR = 1990
MAX_FOCAL_YEAR = 2100
# comp_events.unvested_rsus / refresh_rsus are Numeric(12,4): eight integer digits.
RSU_MAX_ABS = Decimal(10) ** 8
# The PK is an int4: an out-of-range id would reach asyncpg as a bare DataError (a 500),
# so it is fenced at the boundary — taxes.py's YearPath precedent, Plan 1 forward note.
INT32_MAX = 2**31 - 1
IdPath = Annotated[int, Path(ge=1, le=INT32_MAX)]

# --- comp_events (2026-12-06 spec §4.1)
REVIEW_CYCLES = ("standard", "accelerated", "off_cycle")
# 1 statement share = N shares today. Real splits are single digits to tens; past this it is a
# typo, not a split (rsu_grants.vest_quantum's fence, same number — the factor becomes the
# quantum of every grant the review converts).
SPLIT_FACTOR_MAX = 1000
# Every stored column but id and notes: the WHOLE row `_validated_event` reads, so a PATCH hands
# over the merged values and gets the POST's rules.
REVIEW_COLUMNS = (
    "label",
    "cycle",
    "level",
    "focal_year",
    "base_effective_date",
    "grant_date",
    "current_base",
    "new_base",
    "unvested_rsus",
    "unvested_value",
    "unvested_as_of",
    "refresh_rsus",
    "grant_price",
    "split_factor",
    "stated_annual_pay",
)
# NOT NULL, so a PATCH's explicit null is the house no-op (`_merged`); every other column clears.
REVIEW_NOT_NULL = ("label", "cycle", "focal_year", "current_base", "split_factor")
# The nullable equity columns, split by the bound each family wears.
RSU_FIELDS = ("unvested_rsus", "refresh_rsus")
PRICE_FIELDS = ("grant_price",)
# The statement's stated totals: Numeric(14,2), money.py's default bound.
STATED_MONEY_FIELDS = ("unvested_value", "stated_annual_pay")
REVIEW_DATE_FIELDS = ("base_effective_date", "grant_date", "unvested_as_of")
# The first-vest suggestion a seed candidate prefills assumes the 4-year quarterly grant.
QUARTERLY = rsu_vesting.QUARTERLY_STEP

# --- rsu_grants
# `refresh` is the stored value the UI calls "Focal"; `special` is an out-of-cycle grant,
# often on a 2-year 12.5% step (2026-12-06 spec §3).
GRANT_KINDS = ("new_hire", "refresh", "special")
# rsu_grants.shares is a whole-share int4; this is the modelling fence, well under 2^31.
GRANT_SHARES_MAX = 10**8
# rsu_grants.cliff_pct and step_pct are Numeric(7,4): three integer digits. The (0, 1] rules
# below are the real ones — this bound exists so the quantize itself cannot trap (money.py's
# note: pydantic hands "1e26" through, and Decimal.quantize() raises InvalidOperation on it,
# i.e. a 500).
CLIFF_MAX_ABS = Decimal(10) ** 3
# Real-world vest quanta are 1 (refresh grants) and 10 (the offer grant, broker-verified);
# anything past this is a typo fence, not a plan.
VEST_QUANTUM_MAX = 1000


def _positive_base(value: Decimal, field: str) -> Decimal:
    quantized = quantize_money(value, field, max_abs=MONEY_MAX_ABS_12_2) + ZERO
    if quantized <= 0:
        raise HTTPException(status_code=422, detail=f"{field} must be positive")
    return quantized


def _non_negative_4dp(value: Decimal, field: str, max_abs: Decimal) -> Decimal:
    # quantize_price, not quantize_shares: money.py's PRICE_QUANTUM (4dp) is exactly the
    # scale of BOTH families here — Numeric(12,4) counts and Numeric(14,4) prices — while
    # quantize_shares is 6dp for portfolio's Numeric(16,6).
    quantized = quantize_price(value, field, max_abs=max_abs) + ZERO
    # Check the RAW value too: "-0.00001" quantizes to -0.0000, which compares == 0
    # (portfolio.py's _validated_annual_dividend posture).
    if value < 0 or quantized < 0:
        raise HTTPException(status_code=422, detail=f"{field} must be >= 0")
    return quantized


def _non_negative_money(value: Decimal, field: str) -> Decimal:
    """A stated total at Numeric(14,2) (money.py's default bound), zero allowed — a statement
    can say nothing is left unvested."""
    quantized = quantize_money(value, field) + ZERO
    # Both sides, `_non_negative_4dp`'s posture: "-0.001" quantizes to -0.00, which compares == 0.
    if value < 0 or quantized < 0:
        raise HTTPException(status_code=422, detail=f"{field} must be >= 0")
    return quantized


def _validated_event(row: dict) -> dict:
    """One review's stored columns, validated as a WHOLE row (Plan 4 house law) so a PATCH
    can hand over the merged values and get the same rules as a POST. `row` carries every
    column in REVIEW_COLUMNS; on create `label` and `focal_year` may be None and take their
    defaults here ("<year> focal"; the base effective date's year).

    Raises before it returns anything, so a rejected request leaves no partial state.
    """
    label = row["label"]
    if label is not None:
        label = label.strip()
        if not label:
            raise HTTPException(status_code=422, detail="label must not be blank")
    if row["cycle"] not in REVIEW_CYCLES:
        raise HTTPException(
            status_code=422, detail="cycle must be 'standard', 'accelerated' or 'off_cycle'"
        )
    # The century fence first: a mistyped effective date would otherwise default the focal year
    # to 1026 and surface as the year's error instead of its own.
    for name in REVIEW_DATE_FIELDS:
        if row[name] is not None:
            require_reasonable_date(row[name], name)
    focal_year = row["focal_year"]
    if focal_year is None:
        if row["base_effective_date"] is None:
            raise HTTPException(
                status_code=422, detail="focal_year or base_effective_date is required"
            )
        focal_year = row["base_effective_date"].year
    if not MIN_FOCAL_YEAR <= focal_year <= MAX_FOCAL_YEAR:
        raise HTTPException(
            status_code=422,
            detail=f"focal_year must be between {MIN_FOCAL_YEAR} and {MAX_FOCAL_YEAR}",
        )
    split_factor = row["split_factor"]
    if not 1 <= split_factor <= SPLIT_FACTOR_MAX:
        raise HTTPException(
            status_code=422, detail=f"split_factor must be between 1 and {SPLIT_FACTOR_MAX}"
        )
    return {
        "label": f"{focal_year} focal" if label is None else label,
        "cycle": row["cycle"],
        # Free text ("Engineer IV · IC4"); trimmed, and blank is null.
        "level": (row["level"] or "").strip() or None,
        "focal_year": focal_year,
        **{name: row[name] for name in REVIEW_DATE_FIELDS},
        "current_base": _positive_base(row["current_base"], "current_base"),
        # Nullable, but a stored zero would be a raise TO nothing — reject it like the
        # current base, and let null be the way to say "no new base this year".
        "new_base": None
        if row["new_base"] is None
        else _positive_base(row["new_base"], "new_base"),
        **{
            name: None if row[name] is None else _non_negative_4dp(row[name], name, RSU_MAX_ABS)
            for name in RSU_FIELDS
        },
        **{
            name: (
                None
                if row[name] is None
                else _non_negative_4dp(row[name], name, MONEY_MAX_ABS_14_4)
            )
            for name in PRICE_FIELDS
        },
        **{
            name: None if row[name] is None else _non_negative_money(row[name], name)
            for name in STATED_MONEY_FIELDS
        },
        "split_factor": split_factor,
    }


def _review_order(event: CompEvent) -> tuple:
    """Reviews read as a trajectory (2026-12-06 spec §4.1): the base effective date, falling
    back to Jan 1 of the focal year, then the year, then id — an accelerated focal sorts after
    the same year's standard one by its date. Compared as (year, month, day) tuples rather than
    dates: a hand-edited focal_year outside 1..9999 has no date(), and a GET never rejects
    stored data."""
    day = event.base_effective_date
    anchor = (event.focal_year, 1, 1) if day is None else (day.year, day.month, day.day)
    return (anchor, event.focal_year, event.id)


async def _all_grants(db: AsyncSession) -> list[RsuGrant]:
    """Every grant, in the grant list's order (first vest, then id)."""
    return list(
        (
            await db.execute(select(RsuGrant).order_by(RsuGrant.first_vest_date, RsuGrant.id))
        ).scalars()
    )


def _event_out(
    event: CompEvent,
    linked: list[RsuGrant],
    grants: list[RsuGrant],
    exceptions: Mapping[date, date],
) -> CompEventOut:
    """`linked` are the review's own grants (the metrics and the RSU checks read those); `grants`
    is every grant, because the statement's unvested total covers everything held."""
    return CompEventOut(
        id=event.id,
        label=event.label,
        cycle=event.cycle,
        level=event.level,
        focal_year=event.focal_year,
        base_effective_date=event.base_effective_date,
        grant_date=event.grant_date,
        current_base=event.current_base,
        new_base=event.new_base,
        unvested_rsus=event.unvested_rsus,
        unvested_value=event.unvested_value,
        unvested_as_of=event.unvested_as_of,
        refresh_rsus=event.refresh_rsus,
        grant_price=event.grant_price,
        split_factor=event.split_factor,
        stated_annual_pay=event.stated_annual_pay,
        notes=event.notes,
        grant_ids=[grant.id for grant in linked],
        rsu_checks=rsu_checks(event, linked),
        unvested_check=unvested_check(event, grants, exceptions),
        **metrics(event, linked),
    )


async def _echo_event(db: AsyncSession, event: CompEvent) -> CompEventOut:
    """A write's echo, read after its commit: the links and the checks are what the next GET
    will say."""
    grants = await _all_grants(db)
    linked = [grant for grant in grants if grant.comp_event_id == event.id]
    return _event_out(event, linked, grants, await load_vest_exceptions(db))


async def _get_event(db: AsyncSession, event_id: int, *, lock: bool = False) -> CompEvent:
    """`lock`: a dependent delete's first read, FOR UPDATE (changelog.lock_parent)."""
    event = (
        await lock_parent(db, CompEvent, event_id) if lock else await db.get(CompEvent, event_id)
    )
    if event is None:
        raise HTTPException(status_code=404, detail="comp event not found")
    return event


async def _require_free_review_label(
    db: AsyncSession, label: str, exclude_id: int | None = None
) -> None:
    """The label is the review's natural key; a PATCH excludes its own row, so re-sending its
    own label is no conflict."""
    query = select(CompEvent.id).where(CompEvent.label == label)
    if exclude_id is not None:
        query = query.where(CompEvent.id != exclude_id)
    if (await db.execute(query)).first() is not None:
        raise HTTPException(status_code=409, detail=f"a comp review named {label!r} already exists")


def _merged(provided: dict, key: str, current):
    """PATCH merge for a NOT NULL column: absent keeps it, and an explicit null reads as
    a no-op request rather than an error (portfolio.py's update_security posture). Only the
    NOT NULL columns go through this — a review's label/cycle/focal_year/current_base/
    split_factor, a grant's kind/label/shares/grant_price/first_vest_date/cliff_pct/
    vest_quantum/step_pct, a vest-date exception's two dates. Every other column is nullable,
    so its null is taken literally."""
    value = provided.get(key, current)
    return current if value is None else value


@router.get("/events", response_model=list[CompEventOut])
async def list_events(db: AsyncSession = Depends(get_db)) -> list[CompEventOut]:
    # The reviews, every grant and the company's exception map, each read ONCE for the page:
    # every row's checks see the same grants and the same moved vest days.
    events = sorted((await db.execute(select(CompEvent))).scalars(), key=_review_order)
    grants = await _all_grants(db)
    exceptions = await load_vest_exceptions(db)
    return [
        _event_out(
            event,
            [grant for grant in grants if grant.comp_event_id == event.id],
            grants,
            exceptions,
        )
        for event in events
    ]


@router.post("/events", response_model=CompEventOut, status_code=201)
async def create_event(
    body: CompEventIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> CompEventOut:
    fields = _validated_event(body.model_dump(include=set(REVIEW_COLUMNS)))
    # The label is the natural key. Plain check-then-409: two concurrent creates of the same
    # label would race into an IntegrityError, an accepted house class for a single-user app.
    await _require_free_review_label(db, fields["label"])
    event = CompEvent(notes=body.notes, **fields)
    db.add(event)
    await db.flush()
    batch.record_insert(event)
    batch.label = f'Added the comp review "{event.label}"'
    response.headers.update(batch_header(await batch.commit()))
    return await _echo_event(db, event)


@router.patch("/events/{event_id}", response_model=CompEventOut)
async def update_event(
    event_id: IdPath,
    body: CompEventUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> CompEventOut:
    event = await _get_event(db, event_id)
    provided = body.model_dump(exclude_unset=True)
    fields = _validated_event(
        {
            name: (
                _merged(provided, name, getattr(event, name))
                if name in REVIEW_NOT_NULL
                # NOT `_merged`: these columns ARE nullable, so an explicit null clears them.
                else provided.get(name, getattr(event, name))
            )
            for name in REVIEW_COLUMNS
        }
    )
    await _require_free_review_label(db, fields["label"], exclude_id=event.id)
    # Every raise is behind us — mutate only now, or a 422 halfway through a multi-field
    # PATCH would leave part of the row dirty for the next autoflush.
    before = row_image(event)
    for name, value in fields.items():
        setattr(event, name, value)
    if "notes" in provided:
        event.notes = provided["notes"]
    batch.record_update(event, before)
    batch.label = f'Edited the comp review "{event.label}"'
    response.headers.update(batch_header(await batch.commit()))
    return await _echo_event(db, event)


@router.delete("/events/{event_id}", status_code=204)
async def delete_event(
    event_id: IdPath,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    """The review goes; its grants stay (2026-12-06 spec §4.4). Each linked grant's link is
    nulled — the end state the FK's ON DELETE SET NULL would leave — through the ORM and imaged
    BEFORE the review's own delete, so the batch's Undo (which replays in reverse) brings the
    review back first and then relinks its grants. The review is read FOR UPDATE first, so a
    grant another tab links to it meanwhile waits rather than leaving unimaged
    (net_worth.delete_account's posture)."""
    event = await _get_event(db, event_id, lock=True)
    linked = await lock_children(
        db, select(RsuGrant).where(RsuGrant.comp_event_id == event_id).order_by(RsuGrant.id)
    )
    for grant in linked:
        before = row_image(grant)
        grant.comp_event_id = None
        batch.record_update(grant, before)
    # Out before the review's own DELETE, so the statements run in the order they were imaged.
    await db.flush()
    batch.record_delete(event)
    batch.label = f'Deleted the comp review "{event.label}"'
    await db.delete(event)
    return Response(status_code=204, headers=batch_header(await batch.commit()))


# --- a review statement in one step (2026-12-06 spec §5): the review and the grants it made.

GRANTS_NEED_PRICE_AND_DATE = "A review with grants needs its conversion price and grant date"


@dataclass(slots=True)
class _PlannedGrant:
    """One statement grant row, converted to today's units. `fields` are the grant writer's
    stored columns plus notes — or None, with `problem` naming why the writer refuses the row.
    Either way the row knows where it would start."""

    label: str
    kind: str
    shares: int
    grant_price: Decimal
    first_vest_date: date
    suggested_first_vest_date: date
    fields: dict | None
    problem: str | None


@dataclass(slots=True)
class _ReviewPlan:
    review: dict
    grants: list[_PlannedGrant]
    # Stored rows (or the statement's own rows) a save would collide with; valid rows only.
    conflicts: list[str]

    @property
    def refused(self) -> list[str]:
        return [grant.problem for grant in self.grants if grant.problem is not None]

    @property
    def problems(self) -> list[str]:
        """Everything Save would refuse, in the order it would say it: a refused row is its
        422, checked before any conflict's 409."""
        return self.refused + self.conflicts


def _grant_problem(position: int, label: str, detail: str) -> str:
    """A refused row's sentence: the grant writer's own, prefixed with the row's label — or its
    position, when the label is what is missing."""
    return f"{label.strip() or f'Grant {position}'}: {detail}"


async def _review_plan(
    db: AsyncSession, body: ReviewIn, exceptions: Mapping[date, date]
) -> _ReviewPlan:
    """The review's validated columns, each grant converted to today's units and run through
    the grant writer's own validation (`_validated_grant`), and the conflicts a save would hit —
    the ONE conversion both /reviews/preview and /reviews run, so the preview shows exactly what
    Save will store (2026-12-06 spec §5).

    A review-level error raises: both routes answer it with the same 422. A refused grant row
    does not — it carries its sentence, for the preview to list among its problems (the form is
    mid-edit) and for the create to raise.

    Every grant takes the review's grant date and focal year, its conversion price divided by
    the split factor, its share count multiplied by it, and the split factor as its vest
    quantum: a pre-split grant vests in whole statement shares. A row without a typed first
    vest takes the suggestion, which already lands on a moved company vest day — the engine
    never maps a stored first vest through the exceptions."""
    review = _validated_event(body.model_dump(include=set(REVIEW_COLUMNS)))
    price, grant_date = review["grant_price"], review["grant_date"]
    if body.grants and (price is None or price <= 0 or grant_date is None):
        raise HTTPException(status_code=422, detail=GRANTS_NEED_PRICE_AND_DATE)
    split = review["split_factor"]
    planned: list[_PlannedGrant] = []
    for position, item in enumerate(body.grants, start=1):
        today_price = (price / split).quantize(PRICE_QUANTUM, rounding=ROUND_HALF_UP) + ZERO
        try:
            cliff, step = _validated_vesting(item.cliff_pct, item.step_pct)
        except HTTPException:
            # The row's own vesting cannot be read (and could not walk a date): the suggestion
            # assumes the quarterly grant. The row is refused below with the vesting's sentence.
            cliff, step = QUARTERLY, QUARTERLY
        suggested = rsu_vesting.suggest_first_vest(grant_date, cliff, step, exceptions)
        first_vest = item.first_vest_date or suggested
        shares = item.shares * split
        try:
            fields = _validated_grant(
                kind=item.kind,
                label=item.label,
                focal_year=review["focal_year"],
                shares=shares,
                grant_price=today_price,
                first_vest_date=first_vest,
                cliff_pct=item.cliff_pct,
                vest_quantum=split,
                step_pct=item.step_pct,
                grant_date=grant_date,
                grant_value=item.grant_value,
                award_id=item.award_id,
            )
        except HTTPException as exc:
            fields, problem = None, _grant_problem(position, item.label, exc.detail)
        else:
            fields, problem = fields | {"notes": item.notes}, None
        planned.append(
            _PlannedGrant(
                label=item.label if fields is None else fields["label"],
                kind=item.kind,
                shares=shares,
                grant_price=today_price,
                first_vest_date=first_vest,
                suggested_first_vest_date=suggested,
                fields=fields,
                problem=problem,
            )
        )
    return _ReviewPlan(review, planned, await _review_conflicts(db, review, planned))


async def _review_conflicts(
    db: AsyncSession, review: dict, planned: list[_PlannedGrant]
) -> list[str]:
    """The unique keys a save would collide on: the review's label, then per valid row (in
    statement order) its grant label and its award ID — taken by a stored grant, or by an
    earlier row of the same statement. The unique indexes would refuse each one as a 500."""
    conflicts: list[str] = []
    if (
        await db.execute(select(CompEvent.id).where(CompEvent.label == review["label"]))
    ).first() is not None:
        conflicts.append(f"A comp review named {review['label']!r} already exists")
    valid = [grant.fields for grant in planned if grant.fields is not None]
    labels = {fields["label"] for fields in valid}
    awards = {fields["award_id"] for fields in valid} - {None}
    taken_labels = (
        set((await db.execute(select(RsuGrant.label).where(RsuGrant.label.in_(labels)))).scalars())
        if labels
        else set()
    )
    taken_awards = (
        set(
            (
                await db.execute(select(RsuGrant.award_id).where(RsuGrant.award_id.in_(awards)))
            ).scalars()
        )
        if awards
        else set()
    )
    for fields in valid:
        label, award = fields["label"], fields["award_id"]
        if label in taken_labels:
            conflicts.append(f"A grant named {label!r} already exists")
        taken_labels.add(label)
        if award is not None:
            if award in taken_awards:
                conflicts.append(f"Award ID {award!r} is already on another grant")
            taken_awards.add(award)
    return conflicts


@router.post("/reviews/preview", response_model=ReviewPreviewOut)
async def preview_review(body: ReviewIn, db: AsyncSession = Depends(get_db)) -> ReviewPreviewOut:
    """What Save would store and what the statement checks would say — written nowhere (spec
    §5.1). A review-level error is the create's 422; a grant row the writer would refuse is
    listed among `problems` instead, keeps its dates, and computes nothing else; a conflict is
    listed rather than a 409. The statement's grants stand in as transient rows (review id 0,
    grant ids -1, -2, …) for the same `comp_calc` functions the stored review reads."""
    exceptions = await load_vest_exceptions(db)
    plan = await _review_plan(db, body, exceptions)
    review = SimpleNamespace(id=0, **plan.review)
    standins = [
        None
        if grant.fields is None
        else SimpleNamespace(id=-position, comp_event_id=0, **grant.fields)
        for position, grant in enumerate(plan.grants, start=1)
    ]
    valid = [standin for standin in standins if standin is not None]
    checks = {check["grant_id"]: check for check in rsu_checks(review, valid)}
    rows: list[ReviewGrantPreviewOut] = []
    for grant, standin in zip(plan.grants, standins, strict=True):
        check = None if standin is None else checks.get(standin.id)
        rows.append(
            ReviewGrantPreviewOut(
                label=grant.label,
                kind=grant.kind,
                shares=grant.shares,
                grant_price=grant.grant_price,
                vest_quantum=plan.review["split_factor"],
                first_vest_date=grant.first_vest_date,
                suggested_first_vest_date=grant.suggested_first_vest_date,
                expected_shares=None if check is None else check["expected_shares"],
                shares_status=None if check is None else check["status"],
                vest_count=(
                    0
                    if standin is None
                    else rsu_vesting.vest_count(standin.cliff_pct, standin.step_pct)
                ),
                vests=(
                    []
                    if standin is None
                    else [
                        VestPreviewOut(vest_date=day, shares=shares)
                        for day, shares in rsu_vesting.schedule(standin, exceptions)
                    ]
                ),
            )
        )
    return ReviewPreviewOut(
        review=ReviewMetricsOut(**metrics(review, valid)),
        grants=rows,
        # The statement's total covers everything held: every stored grant, plus its own.
        unvested_check=unvested_check(review, [*await _all_grants(db), *valid], exceptions),
        problems=plan.problems,
    )


@router.post("/reviews", response_model=ReviewCreatedOut, status_code=201)
async def create_review(
    body: ReviewIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> ReviewCreatedOut:
    """The review and the grants its statement made, in ONE batch, so one Undo removes them all
    (spec §5.2). Each grant links to the review. A refused grant row is a 422 with its sentence;
    then a conflict is a 409 naming the first — `/reviews/preview`'s `problems[0]` either way."""
    exceptions = await load_vest_exceptions(db)
    plan = await _review_plan(db, body, exceptions)
    if plan.refused:
        raise HTTPException(status_code=422, detail=plan.refused[0])
    if plan.conflicts:
        raise HTTPException(status_code=409, detail=plan.conflicts[0])
    event = CompEvent(notes=body.notes, **plan.review)
    db.add(event)
    await db.flush()
    batch.record_insert(event)
    grants: list[RsuGrant] = []
    for planned in plan.grants:
        grant = RsuGrant(comp_event_id=event.id, **planned.fields)
        db.add(grant)
        await db.flush()
        batch.record_insert(grant)
        grants.append(grant)
    batch.label = f'Added the comp review "{event.label}"' + (
        f" with {len(grants)} grant{'' if len(grants) == 1 else 's'}" if grants else ""
    )
    response.headers.update(batch_header(await batch.commit()))
    today = clock.product_today()
    return ReviewCreatedOut(
        event=await _echo_event(db, event),
        grants=[_grant_out(grant, today, exceptions) for grant in grants],
    )


# --- what a recorded review implies elsewhere (2026-12-06 spec §5.4).

# The paycheck follow-up copies every ProfileIn field of its source profile but these four.
PROFILE_COPY = tuple(
    name
    for name in ProfileIn.model_fields
    if name not in ("person_id", "effective_date", "annual_salary", "notes")
)
# A suggested ESPP base this close to the stored one is the same base.
ESPP_BASE_TOLERANCE = Decimal("0.01")


@router.get("/events/{event_id}/follow-ups", response_model=ReviewFollowUpsOut)
async def review_follow_ups(
    event_id: IdPath, db: AsyncSession = Depends(get_db)
) -> ReviewFollowUpsOut:
    """What a recorded raise implies elsewhere (spec §5.4), for the household's primary person —
    comp is household-level and the first earner is the review's subject:
      - `paycheck`: a new profile from the raise's effective date at the new base, copied from the
        profile in force that day (else the earliest), when the person has a profile at all —
        or, when a profile is already dated that day (`existing_profile_id`, with the salary
        it holds as `existing_salary`), that profile to update instead, since a second one on
        the date is the paycheck router's 409;
      - `espp_periods`: the periods still open once the raise lands (ending on or after both
        today and its effective date) whose eligible pay it moves by a cent or more;
      - `tax_year`: the year to revisit — tax inputs stay manual (a standing user rule), so only
        the year is named.
    A pure read: each is applied through that feature's own logged endpoint."""
    review = await _get_event(db, event_id)
    new_base, effective = review.new_base, review.base_effective_date
    tax_year = None if effective is None else effective.year
    if new_base is None or effective is None:
        return ReviewFollowUpsOut(paycheck=None, espp_periods=[], tax_year=tax_year)
    person = primary_person(await load_people(db))
    profiles = (
        []
        if person is None
        else list(
            (
                await db.execute(
                    select(PaycheckProfile)
                    .where(PaycheckProfile.person_id == person.id)
                    .order_by(PaycheckProfile.effective_date, PaycheckProfile.id)
                )
            ).scalars()
        )
    )
    paycheck = None
    if person is not None and profiles:
        in_force = [profile for profile in profiles if profile.effective_date <= effective]
        source = in_force[-1] if in_force else profiles[0]
        # (person, effective date) is the profiles' natural key: at most one is dated the raise.
        same_day = next(
            (profile for profile in profiles if profile.effective_date == effective), None
        )
        paycheck = PaycheckFollowUpOut(
            person_id=person.id,
            person_name=person.name,
            effective_date=effective,
            annual_salary=new_base,
            exists=same_day is not None and same_day.annual_salary == new_base,
            existing_profile_id=None if same_day is None else same_day.id,
            existing_salary=None if same_day is None else same_day.annual_salary,
            body=ProfileIn(
                **{name: getattr(source, name) for name in PROFILE_COPY},
                person_id=person.id,
                effective_date=effective,
                annual_salary=new_base,
                notes=None,
            ),
        )
    periods = (
        await db.execute(
            select(EsppPeriod)
            .where(EsppPeriod.period_end >= max(clock.product_today(), effective))
            .order_by(EsppPeriod.period_start, EsppPeriod.id)
        )
    ).scalars()
    espp_periods: list[EsppFollowUpOut] = []
    for period in periods:
        suggested = eligible_pay(
            period.period_start,
            period.period_end,
            new_base=new_base,
            effective=effective,
            current_base=review.current_base,
            profiles=profiles,
        )
        if (suggested - period.semi_annual_base).copy_abs() >= ESPP_BASE_TOLERANCE:
            espp_periods.append(
                EsppFollowUpOut(
                    period_id=period.id,
                    label=period.label,
                    start_date=period.period_start,
                    end_date=period.period_end,
                    current_base=period.semi_annual_base,
                    suggested_base=suggested,
                    contribution_pct=period.contribution_pct,
                )
            )
    return ReviewFollowUpsOut(paycheck=paycheck, espp_periods=espp_periods, tax_year=tax_year)


# --- RSU grants: stored parameters in, computed vest schedule out (2026-08-21 spec §3).
# Only `focal_year`, `notes` and the four statement facts (grant date, grant value, award ID,
# review link — 2026-12-06 spec §3) are nullable here, so the null split lands differently from
# the events table above: those clear, every other column takes the house no-op.


def _validated_vesting(cliff_pct: Decimal, step_pct: Decimal) -> tuple[Decimal, Decimal]:
    """A grant's cliff and quarterly step, quantized and checked: each in (0, 1], the rest of
    the grant a whole number of steps after the cliff, at most MAX_VESTS vests in all.
    `_validated_grant`'s vesting half — the one-step review also reads it alone, to know whether
    a row's own vesting can drive its first-vest suggestion."""
    quantized_cliff = quantize_price(cliff_pct, "cliff_pct", max_abs=CLIFF_MAX_ABS)
    if not 0 < quantized_cliff <= 1:
        raise HTTPException(status_code=422, detail="cliff_pct must be in (0, 1]")
    quantized_step = quantize_price(step_pct, "step_pct", max_abs=CLIFF_MAX_ABS)
    if not 0 < quantized_step <= 1:
        raise HTTPException(status_code=422, detail="step_pct must be in (0, 1]")
    try:
        count = rsu_vesting.vest_count(quantized_cliff, quantized_step)
    except ValueError:
        raise HTTPException(
            status_code=422,
            detail=(
                "cliff_pct must leave a whole number of "
                f"{rsu_vesting.step_label(quantized_step)}% quarterly vests"
            ),
        ) from None
    if count > rsu_vesting.MAX_VESTS:
        raise HTTPException(
            status_code=422, detail=f"a grant may have at most {rsu_vesting.MAX_VESTS} vests"
        )
    return quantized_cliff, quantized_step


def _validated_grant(
    kind: str,
    label: str,
    focal_year: int | None,
    shares: int,
    grant_price: Decimal,
    first_vest_date: date,
    cliff_pct: Decimal,
    vest_quantum: int,
    step_pct: Decimal,
    grant_date: date | None,
    grant_value: Decimal | None,
    award_id: str | None,
) -> dict:
    """One grant's stored columns, validated as a WHOLE row (`_validated_event`'s posture) so
    a PATCH gets the same rules as a POST, and raising before anything is returned. The review
    link is checked by the route (`_require_review`): it needs the database."""
    if kind not in GRANT_KINDS:
        raise HTTPException(
            status_code=422, detail="kind must be 'new_hire', 'refresh' or 'special'"
        )
    clean_label = label.strip()
    if not clean_label:
        raise HTTPException(status_code=422, detail="label must not be blank")
    if focal_year is not None and not MIN_FOCAL_YEAR <= focal_year <= MAX_FOCAL_YEAR:
        raise HTTPException(
            status_code=422,
            detail=f"focal_year must be between {MIN_FOCAL_YEAR} and {MAX_FOCAL_YEAR}",
        )
    if not 1 <= shares <= GRANT_SHARES_MAX:
        raise HTTPException(
            status_code=422, detail=f"shares must be between 1 and {GRANT_SHARES_MAX}"
        )
    price = quantize_price(grant_price, "grant_price", max_abs=MONEY_MAX_ABS_14_4) + ZERO
    # Both sides, `_non_negative_4dp`'s posture: this is a positive-CENT fence, not a sign
    # check — "0.00001" is signed positive and still quantizes away to nothing.
    if grant_price <= 0 or price <= 0:
        raise HTTPException(status_code=422, detail="grant_price must be positive")
    # The century fence is load-bearing, not decorative: `vest_dates` walks up to 63 quarters
    # past the first vest, and a mistyped 9999 lands past year 10000 — unrepresentable as a date.
    require_reasonable_date(first_vest_date, "first_vest_date")
    quantized_cliff, quantized_step = _validated_vesting(cliff_pct, step_pct)
    # The statement facts (spec §3). A grant cannot vest before it is granted.
    if grant_date is not None:
        require_reasonable_date(grant_date, "grant_date")
        if first_vest_date < grant_date:
            raise HTTPException(
                status_code=422, detail="first_vest_date must be on or after grant_date"
            )
    value = None
    if grant_value is not None:
        value = quantize_money(grant_value, "grant_value") + ZERO
        # Both sides, `_non_negative_4dp`'s posture: "-0.001" quantizes to -0.00, which
        # compares == 0.
        if grant_value < 0 or value < 0:
            raise HTTPException(status_code=422, detail="grant_value must be >= 0")
    # Trimmed, and blank is null: the award ID only exists once the broker shows the grant.
    clean_award = (award_id or "").strip() or None
    # A quantum past the fence would be a typo, not a plan (real values: 1, or the offer
    # grant's 10). No divisibility rule — the final vest trues up whatever remainder the
    # flooring leaves (rsu_vesting.vest_shares' note).
    if not 1 <= vest_quantum <= VEST_QUANTUM_MAX:
        raise HTTPException(
            status_code=422,
            detail=f"vest_quantum must be between 1 and {VEST_QUANTUM_MAX}",
        )
    return {
        "kind": kind,
        "label": clean_label,
        "focal_year": focal_year,
        "shares": shares,
        "grant_price": price,
        "first_vest_date": first_vest_date,
        "cliff_pct": quantized_cliff,
        "vest_quantum": vest_quantum,
        "step_pct": quantized_step,
        "grant_date": grant_date,
        "grant_value": value,
        "award_id": clean_award,
    }


def _grant_out(
    grant: RsuGrant, today: date, exceptions: Mapping[date, date] | None = None
) -> RsuGrantOut:
    """Vest rows are never stored — every echo recomputes the schedule. `today` is a
    PARAMETER (espp_calc's posture): the route owns the clock, this stays pure; so is the
    company's vest-date exception map, which the route loads once per request.

    Never raises on a stored row: a hand-edited grant the engine refuses (the writer enforces
    its preconditions, so nothing else reaches it) still echoes — the list must show it for the
    user to fix or delete it — with the shares that cannot be computed at zero, the term at zero
    if even that cannot be, and a warning naming why. /vesting-schedule drops such a grant with
    the same sentence."""
    warnings: list[str] = []
    try:
        events = rsu_vesting.schedule(grant, exceptions)
    except (ValueError, OverflowError) as exc:
        events = None
        warnings.append(f"{grant.label}: stored grant cannot be scheduled — {exc}")
    try:
        # The grant's TERM, not its non-empty tranches: schedule() drops zero-share quarters.
        count = rsu_vesting.vest_count(grant.cliff_pct, grant.step_pct)
    except ValueError:
        count = 0
    vested = (
        0 if events is None else sum(shares for vest_date, shares in events if vest_date <= today)
    )
    return RsuGrantOut(
        id=grant.id,
        kind=grant.kind,
        label=grant.label,
        focal_year=grant.focal_year,
        shares=grant.shares,
        grant_price=grant.grant_price,
        first_vest_date=grant.first_vest_date,
        cliff_pct=grant.cliff_pct,
        vest_quantum=grant.vest_quantum,
        step_pct=grant.step_pct,
        grant_date=grant.grant_date,
        grant_value=grant.grant_value,
        award_id=grant.award_id,
        comp_event_id=grant.comp_event_id,
        notes=grant.notes,
        vest_count=count,
        vested_shares=vested,
        # Zero, not the whole grant, when the schedule is unknown: `_unvested_shares` (the tile
        # and net worth's chips) counts nothing for such a grant either.
        unvested_shares=0 if events is None else grant.shares - vested,
        # Committed by the statement, granted later (spec §3) — it still vests in the schedule.
        pending=grant.grant_date is not None and grant.grant_date > today,
        # The statement's target value when it is stated, else what the shares cost at grant.
        value_at_grant=(
            grant.grant_value
            if grant.grant_value is not None
            else (Decimal(grant.shares) * grant.grant_price).quantize(
                MONEY_QUANTUM, rounding=ROUND_HALF_UP
            )
            + ZERO
        ),
        warnings=warnings,
    )


async def _get_grant(db: AsyncSession, grant_id: int) -> RsuGrant:
    grant = await db.get(RsuGrant, grant_id)
    if grant is None:
        raise HTTPException(status_code=404, detail="rsu grant not found")
    return grant


async def _require_free_label(db: AsyncSession, label: str) -> None:
    taken = (await db.execute(select(RsuGrant).where(RsuGrant.label == label))).scalars().first()
    if taken is not None:
        raise HTTPException(status_code=409, detail=f"a grant labeled {label!r} already exists")


async def _require_free_award_id(
    db: AsyncSession, award_id: str | None, exclude_id: int | None = None
) -> None:
    """award_id is unique (Postgres allows many NULLs). The same check-then-409 as the label,
    on the TRIMMED value; a PATCH excludes its own row, so re-sending its own ID is no conflict."""
    if award_id is None:
        return
    query = select(RsuGrant).where(RsuGrant.award_id == award_id)
    if exclude_id is not None:
        query = query.where(RsuGrant.id != exclude_id)
    if (await db.execute(query)).scalars().first() is not None:
        raise HTTPException(
            status_code=409, detail=f"award ID {award_id!r} is already on another grant"
        )


async def _require_review(db: AsyncSession, comp_event_id: int | None) -> None:
    """The review link must name a stored comp review — a 422, not the FK's IntegrityError."""
    if comp_event_id is not None and await db.get(CompEvent, comp_event_id) is None:
        raise HTTPException(status_code=422, detail="comp_event_id does not name a comp review")


@router.get("/rsu-grants", response_model=list[RsuGrantOut])
async def list_grants(db: AsyncSession = Depends(get_db)) -> list[RsuGrantOut]:
    # Ascending by first vest — the page reads as a timeline — with an id tiebreak, because
    # two grants can share a vest date (label is the unique column, not the date).
    rows = (
        await db.execute(select(RsuGrant).order_by(RsuGrant.first_vest_date, RsuGrant.id))
    ).scalars()
    # One clock for the whole page: the product-zone day, never the container's UTC
    # day (services/clock.py; the prod container runs UTC).
    today = clock.product_today()
    exceptions = await load_vest_exceptions(db)
    return [_grant_out(grant, today, exceptions) for grant in rows]


@router.post("/rsu-grants", response_model=RsuGrantOut, status_code=201)
async def create_grant(
    body: RsuGrantIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> RsuGrantOut:
    fields = _validated_grant(
        kind=body.kind,
        label=body.label,
        focal_year=body.focal_year,
        shares=body.shares,
        grant_price=body.grant_price,
        first_vest_date=body.first_vest_date,
        cliff_pct=body.cliff_pct,
        vest_quantum=body.vest_quantum,
        step_pct=body.step_pct,
        grant_date=body.grant_date,
        grant_value=body.grant_value,
        award_id=body.award_id,
    )
    await _require_review(db, body.comp_event_id)
    # The TRIMMED label, i.e. the value that would be stored: checking the raw one would let a
    # padded duplicate past the pre-select and onto the unique index as a 500. Plain
    # check-then-409, `_require_free_review_label`'s accepted race for a single-user app. The
    # award ID likewise.
    await _require_free_label(db, fields["label"])
    await _require_free_award_id(db, fields["award_id"])
    grant = RsuGrant(notes=body.notes, comp_event_id=body.comp_event_id, **fields)
    db.add(grant)
    await db.flush()
    batch.record_insert(grant)
    batch.label = f"Added RSU grant {grant.label}"
    response.headers.update(batch_header(await batch.commit()))
    return _grant_out(grant, clock.product_today(), await load_vest_exceptions(db))


@router.patch("/rsu-grants/{grant_id}", response_model=RsuGrantOut)
async def update_grant(
    grant_id: IdPath,
    body: RsuGrantUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> RsuGrantOut:
    grant = await _get_grant(db, grant_id)
    provided = body.model_dump(exclude_unset=True)
    fields = _validated_grant(
        kind=_merged(provided, "kind", grant.kind),
        label=_merged(provided, "label", grant.label),
        # NOT `_merged`: focal_year IS nullable, so an explicit null clears it.
        focal_year=provided.get("focal_year", grant.focal_year),
        shares=_merged(provided, "shares", grant.shares),
        grant_price=_merged(provided, "grant_price", grant.grant_price),
        first_vest_date=_merged(provided, "first_vest_date", grant.first_vest_date),
        cliff_pct=_merged(provided, "cliff_pct", grant.cliff_pct),
        vest_quantum=_merged(provided, "vest_quantum", grant.vest_quantum),
        step_pct=_merged(provided, "step_pct", grant.step_pct),
        # NOT `_merged`: the statement facts are nullable, so an explicit null clears them.
        grant_date=provided.get("grant_date", grant.grant_date),
        grant_value=provided.get("grant_value", grant.grant_value),
        award_id=provided.get("award_id", grant.award_id),
    )
    comp_event_id = provided.get("comp_event_id", grant.comp_event_id)
    await _require_review(db, comp_event_id)
    if fields["label"] != grant.label:
        await _require_free_label(db, fields["label"])
    await _require_free_award_id(db, fields["award_id"], exclude_id=grant.id)
    # Every raise is behind us — mutate only now (see update_event).
    before = row_image(grant)
    for name, value in fields.items():
        setattr(grant, name, value)
    grant.comp_event_id = comp_event_id
    if "notes" in provided:
        grant.notes = provided["notes"]
    batch.record_update(grant, before)
    batch.label = f"Edited RSU grant {grant.label}"
    response.headers.update(batch_header(await batch.commit()))
    return _grant_out(grant, clock.product_today(), await load_vest_exceptions(db))


@router.delete("/rsu-grants/{grant_id}", status_code=204)
async def delete_grant(
    grant_id: IdPath,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    grant = await _get_grant(db, grant_id)
    batch.record_delete(grant)
    batch.label = f"Deleted RSU grant {grant.label}"
    await db.delete(grant)
    return Response(status_code=204, headers=batch_header(await batch.commit()))


# --- company vest-date exceptions (2026-12-06 spec §2.4): one row moves EVERY grant's tranche
# on a grid day the company moved. Small, logged CRUD — the schedule reads the map on every GET.

EXCEPTION_WINDOW_DAYS = 45
NOT_A_GRID_DATE = (
    "Scheduled date must be a company vest date — the 3rd Wednesday of March, June or "
    "September, or the 2nd Wednesday of December"
)


def _validated_exception(scheduled_date: date, actual_date: date) -> None:
    """The WHOLE row (`_validated_grant`'s posture): a PATCH hands over the merged pair. A
    scheduled day that is not a company vest date — off the grid, or a 3rd Wednesday outside
    March, June and September — could never match a grid tranche: the row would silently move
    nothing, so it is refused rather than stored."""
    require_reasonable_date(scheduled_date, "scheduled_date")
    require_reasonable_date(actual_date, "actual_date")
    if scheduled_date.month not in rsu_vesting.COMPANY_VEST_MONTHS or (
        scheduled_date != rsu_vesting.vest_grid_date(scheduled_date.year, scheduled_date.month)
    ):
        raise HTTPException(status_code=422, detail=NOT_A_GRID_DATE)
    if actual_date == scheduled_date:
        raise HTTPException(
            status_code=422, detail="Actual date must differ from the scheduled date"
        )
    if abs((actual_date - scheduled_date).days) > EXCEPTION_WINDOW_DAYS:
        raise HTTPException(
            status_code=422,
            detail=f"Actual date must be within {EXCEPTION_WINDOW_DAYS} days of the scheduled date",
        )


def _exception_out(exception: VestDateException) -> VestDateExceptionOut:
    return VestDateExceptionOut(
        id=exception.id,
        scheduled_date=exception.scheduled_date,
        actual_date=exception.actual_date,
        note=exception.note,
    )


async def _get_exception(db: AsyncSession, exception_id: int) -> VestDateException:
    exception = await db.get(VestDateException, exception_id)
    if exception is None:
        raise HTTPException(status_code=404, detail="vest-date exception not found")
    return exception


async def _require_free_scheduled_date(db: AsyncSession, scheduled_date: date) -> None:
    taken = (
        (
            await db.execute(
                select(VestDateException).where(VestDateException.scheduled_date == scheduled_date)
            )
        )
        .scalars()
        .first()
    )
    if taken is not None:
        raise HTTPException(
            status_code=409, detail=f"an exception for {scheduled_date} already exists"
        )


@router.get("/vest-date-exceptions", response_model=list[VestDateExceptionOut])
async def list_vest_date_exceptions(
    db: AsyncSession = Depends(get_db),
) -> list[VestDateExceptionOut]:
    # scheduled_date is unique, so the order needs no tiebreak.
    rows = (
        await db.execute(select(VestDateException).order_by(VestDateException.scheduled_date))
    ).scalars()
    return [_exception_out(row) for row in rows]


@router.post("/vest-date-exceptions", response_model=VestDateExceptionOut, status_code=201)
async def create_vest_date_exception(
    body: VestDateExceptionIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> VestDateExceptionOut:
    _validated_exception(body.scheduled_date, body.actual_date)
    # scheduled_date is the natural key. Plain check-then-409, `_require_free_label`'s
    # accepted race for a single-user app.
    await _require_free_scheduled_date(db, body.scheduled_date)
    exception = VestDateException(
        scheduled_date=body.scheduled_date, actual_date=body.actual_date, note=body.note
    )
    db.add(exception)
    await db.flush()
    batch.record_insert(exception)
    batch.label = (
        f"Added the vest-date exception {exception.scheduled_date} → {exception.actual_date}"
    )
    response.headers.update(batch_header(await batch.commit()))
    return _exception_out(exception)


@router.patch("/vest-date-exceptions/{exception_id}", response_model=VestDateExceptionOut)
async def update_vest_date_exception(
    exception_id: IdPath,
    body: VestDateExceptionUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> VestDateExceptionOut:
    exception = await _get_exception(db, exception_id)
    provided = body.model_dump(exclude_unset=True)
    scheduled_date = _merged(provided, "scheduled_date", exception.scheduled_date)
    actual_date = _merged(provided, "actual_date", exception.actual_date)
    _validated_exception(scheduled_date, actual_date)
    if scheduled_date != exception.scheduled_date:
        await _require_free_scheduled_date(db, scheduled_date)
    # Every raise is behind us — mutate only now (see update_event).
    before = row_image(exception)
    exception.scheduled_date = scheduled_date
    exception.actual_date = actual_date
    if "note" in provided:
        exception.note = provided["note"]  # nullable: a null really clears it
    batch.record_update(exception, before)
    batch.label = (
        f"Edited the vest-date exception {exception.scheduled_date} → {exception.actual_date}"
    )
    response.headers.update(batch_header(await batch.commit()))
    return _exception_out(exception)


@router.delete("/vest-date-exceptions/{exception_id}", status_code=204)
async def delete_vest_date_exception(
    exception_id: IdPath,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> Response:
    exception = await _get_exception(db, exception_id)
    batch.record_delete(exception)
    batch.label = (
        f"Deleted the vest-date exception {exception.scheduled_date} → {exception.actual_date}"
    )
    await db.delete(exception)
    return Response(status_code=204, headers=batch_header(await batch.commit()))


# --- the vest calendar: grants + comp reviews + prices, computed into one payload (spec §4).
# Nothing below is stored, and this is where the "GETs never reject stored data" law binds
# hardest: the employer ticker is a SOFT link that can break at any hop, and a grant row can
# predate — or sidestep — `_validated_grant`. Every one of those degrades to null + warning.

NO_TICKER_WARNING = "no ESPP/employer ticker configured — vest values are unavailable"


def _vest_value(price: Decimal | None, shares: int) -> Decimal | None:
    """price x shares at 2dp, null-safe. A PLAIN quantize (taxes.py's `_money` posture): a read
    serializer must not trap on stored data the way money.py's bounded quantizers would.

    `+ ZERO` completes that precedent: a hand-stored negative price (or a -0.00001 one) would
    otherwise quantize to a SIGNED zero and reach the wire as "-0.00"."""
    if price is None:
        return None
    return (price * shares).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP) + ZERO


async def _employer_bars(db: AsyncSession, ticker: str | None) -> tuple[list[date], list[Decimal]]:
    """The employer security's whole close history as parallel (days, closes) lists, oldest
    first — ONE query for the page, with the per-vest lookup done in Python below. Both hops of
    the soft link degrade to an empty history rather than raising."""
    if ticker is None:
        return [], []
    security = (
        (await db.execute(select(Security).where(Security.ticker == ticker))).scalars().first()
    )
    if security is None:
        return [], []
    rows = (
        await db.execute(
            select(PriceHistory.price_date, PriceHistory.close)
            .where(PriceHistory.security_id == security.id)
            .order_by(PriceHistory.price_date)
        )
    ).all()
    return [row[0] for row in rows], [row[1] for row in rows]


def _unvested_shares(grants: list[RsuGrant], today: date, exceptions: Mapping[date, date]) -> int:
    """Shares not yet vested as of `today`, summed across every SCHEDULABLE grant — the one
    definition behind both the /vesting-schedule tile and net-worth's suggestion chips.

    A grant `rsu_vesting` refuses is skipped exactly as the schedule route drops it (there
    is no honest share count for a row whose schedule cannot be computed); the route names
    it in a warning, which is why nothing is raised here."""
    total = 0
    for grant in grants:
        try:
            vest_events = rsu_vesting.schedule(grant, exceptions)
        except (ValueError, OverflowError):
            continue
        total += sum(shares for vest_date, shares in vest_events if vest_date > today)
    return total


@router.get("/vesting-schedule", response_model=VestingScheduleOut)
async def vesting_schedule(db: AsyncSession = Depends(get_db)) -> VestingScheduleOut:
    # One clock for the whole payload (list_grants' note): every `is_past` flag, the grant
    # echoes and the this-year tile have to agree with each other.
    today = clock.product_today()
    warnings: list[str] = []
    ticker, latest_price, quoted_at = await _espp_quote(db)
    if ticker is None:
        warnings.append(NO_TICKER_WARNING)
    grants = list(
        (
            await db.execute(select(RsuGrant).order_by(RsuGrant.first_vest_date, RsuGrant.id))
        ).scalars()
    )
    bar_days, bar_closes = await _employer_bars(db, ticker)
    # ONE exception map for the whole payload: the grant echoes, the vest rows and the
    # unvested tile must all see the same moved days.
    exceptions = await load_vest_exceptions(db)
    moved_from = {actual: scheduled for scheduled, actual in exceptions.items()}

    grant_rows: list[RsuGrantOut] = []
    vests: list[VestOut] = []
    unpriced: set[date] = set()
    for grant in grants:
        try:
            vest_events = rsu_vesting.schedule(grant, exceptions)
            grant_rows.append(_grant_out(grant, today, exceptions))
        except (ValueError, OverflowError) as exc:
            # `rsu_vesting`'s precondition is enforced by the WRITER, so only a hand-edited row
            # reaches this branch — and spec §4 promises the page still answers. Name the grant
            # and drop it from BOTH lists (it cannot be echoed without its computed fields);
            # that absence plus this warning IS the degradation.
            warnings.append(f"{grant.label}: stored grant cannot be scheduled — {exc}")
            continue
        for vest_date, shares in vest_events:
            is_past = vest_date <= today
            # A past vest is worth the prior trading day's close — the employer's taxable FMV
            # (2026-12-06 spec §2.5), so a vest dated today is priced at yesterday's known close.
            # A future one is left unpriced here and valued at the latest quote by the tiles,
            # never off a stale bar.
            priced = rsu_vesting.prior_close(bar_days, bar_closes, vest_date) if is_past else None
            fmv = priced[1] if priced else None
            if is_past and fmv is None:
                unpriced.add(vest_date)
            vests.append(
                VestOut(
                    vest_date=vest_date,
                    grant_id=grant.id,
                    label=grant.label,
                    shares=shares,
                    fmv=fmv,
                    fmv_date=priced[0] if priced else None,
                    # `schedule()` drops zero-share tranches (spec §2.3): every row here
                    # deposits shares.
                    value=_vest_value(fmv, shares),
                    is_past=is_past,
                    moved_from=moved_from.get(vest_date),
                )
            )
    # Chronological across grants, with the same id tiebreak the grant list uses.
    vests.sort(key=lambda vest: (vest.vest_date, vest.grant_id))
    # One warning per unpriced DATE, not per row: two grants vesting the same day is one hole.
    # Suppressed entirely when there is no ticker (Task 4 review): every past vest is unpriced
    # then, and each line would just restate the no-ticker warning above. With a ticker
    # configured they are the ONLY signal — a hole in the history the user can actually fix.
    if ticker is not None:
        warnings.extend(
            f"vest on {day} has no stored price — value unknown" for day in sorted(unpriced)
        )

    # The table's rows: one per DATE (2026-08-21 revision — four grants share every quarter,
    # so the per-tranche list quadrupled visually while saying one date four times). Every
    # past tranche on a day priced at the SAME `prior_close(day)`, so the day's fmv
    # is that one close and the day's value is close x summed shares — the better figure,
    # though it can sit up to half a cent per tranche off the SUM of the individually
    # quantized tranche values (4dp closes, 2dp rows). A future day's value is the latest
    # quote x summed shares, flagged as the estimate it is; the per-grant breakdown stays in
    # `vests`, which the UI expands a date into.
    vest_days: list[VestDayOut] = []
    for day, group_iter in groupby(vests, key=lambda vest: vest.vest_date):
        group = list(group_iter)
        day_shares = sum(vest.shares for vest in group)
        is_past = group[0].is_past
        day_fmv = group[0].fmv if is_past else latest_price
        vest_days.append(
            VestDayOut(
                vest_date=day,
                is_past=is_past,
                tranche_count=len(group),
                shares=day_shares,
                fmv=day_fmv,
                value=_vest_value(day_fmv, day_shares),
                value_is_estimate=not is_past and day_fmv is not None,
                # One date, one company vest day: every tranche on it moved together.
                moved_from=group[0].moved_from,
            )
        )

    in_year = [vest for vest in vests if vest.is_past and vest.vest_date.year == today.year]
    priced_in_year = [vest.value for vest in in_year if vest.value is not None]
    # Through the shared helper rather than summing `vests` in place: net-worth's suggestion
    # chips serve this same number, and ONE definition is what keeps the chip and this tile
    # from ever disagreeing. It reschedules the grants a second time — pure arithmetic over a
    # handful of rows, no extra query — which is the cheap half of that trade.
    unvested_shares = _unvested_shares(grants, today, exceptions)
    # DAY-scoped, matching the grouped table (2026-08-21 revision review): with overlapping
    # grants every quarter carries several tranches, and a tile that named one tranche's
    # shares beside a badged row summing four of them would disagree with itself.
    next_day = next((day for day in vest_days if not day.is_past), None)
    tiles = VestingTilesOut(
        next_vest=(
            NextVestOut(
                vest_date=next_day.vest_date,
                shares=next_day.shares,
                est_value=_vest_value(latest_price, next_day.shares),
            )
            if next_day is not None
            else None
        ),
        unvested_shares=unvested_shares,
        unvested_value=_vest_value(latest_price, unvested_shares),
        vested_this_year_shares=sum(vest.shares for vest in in_year),
        # Null rather than 0.00 when nothing in the year could be priced: those vests happened
        # and their value is unknown (the warnings above name them). A confident zero would be
        # the different claim "no vest income this year".
        vested_this_year_income=sum(priced_in_year) if priced_in_year else None,
    )

    # Seed candidates and drift follow the review LINKS (2026-12-06 spec §3): with a focal year
    # free to repeat, the old year-keyed reading could not tell two reviews of one year apart.
    linked_by_review: dict[int, list[RsuGrant]] = {}
    for grant in grants:
        if grant.comp_event_id is not None:
            linked_by_review.setdefault(grant.comp_event_id, []).append(grant)
    # An UNLINKED focal grant (one entered before grants could link) still claims its year,
    # schedulable or not: offering to seed a second grant beside it would be worse than the
    # warning an unschedulable one already got.
    unlinked_focal_years = {
        grant.focal_year
        for grant in grants
        if grant.comp_event_id is None and grant.kind != "special"
    }
    seed_candidates: list[SeedCandidateOut] = []
    drift_warnings: list[str] = []
    for review in sorted((await db.execute(select(CompEvent))).scalars(), key=_review_order):
        focal_grants = [g for g in linked_by_review.get(review.id, []) if g.kind != "special"]
        if focal_grants:
            # The statement's focal RSU count, in today's units, against what its linked focal
            # grants hold. Decimal(held): grants count WHOLE shares and comp_events keeps
            # Numeric(12,4) — 480 and 480.0000 have to compare equal.
            if review.refresh_rsus is not None:
                expected = review.refresh_rsus * review.split_factor
                held = sum(grant.shares for grant in focal_grants)
                if Decimal(held) != expected:
                    drift_warnings.append(
                        f"{review.label}: its focal grants hold {held} shares; "
                        f"the statement lists {format(expected.normalize(), 'f')}"
                    )
            continue
        if not (
            # The writers' fences, load-bearing here rather than decorative: `vest_grid_date`
            # calls date(year, 6, 1), which raises on a hand-inserted year outside 1..9999, and
            # the split divides the price — a zero would be a 500 on a GET.
            MIN_FOCAL_YEAR <= review.focal_year <= MAX_FOCAL_YEAR
            and 1 <= review.split_factor <= SPLIT_FACTOR_MAX
            and review.focal_year not in unlinked_focal_years
            and review.refresh_rsus is not None
            and review.refresh_rsus > ZERO
            and review.grant_price is not None
            # `> ZERO`, not just "present": a stored 0.0000 price would prefill a grant POST that
            # `_validated_grant` then 422s ("grant_price must be positive") — a dead-end offer.
            and review.grant_price > ZERO
        ):
            continue
        try:
            # Through the payload's one exception map: the seed becomes a verbatim first vest.
            first_vest = (
                rsu_vesting.suggest_first_vest(review.grant_date, QUARTERLY, QUARTERLY, exceptions)
                if review.grant_date is not None
                else rsu_vesting.actual_vest_day(
                    rsu_vesting.vest_grid_date(review.focal_year, 6), exceptions
                )
            )
        except (ValueError, OverflowError):
            # Only a hand-edited grant date near year 9999 lands here (the writer fences 2100):
            # the suggestion walks past the last representable date. Named, not offered.
            warnings.append(
                f"{review.label}: stored grant date {review.grant_date} cannot be scheduled "
                "— no grant to seed"
            )
            continue
        split = review.split_factor
        seed_candidates.append(
            SeedCandidateOut(
                comp_event_id=review.id,
                review_label=review.label,
                focal_year=review.focal_year,
                label=f"{review.label} grant"[:60],
                kind="refresh",
                # Statement units -> today's: N times the shares at 1/N the price, vesting in
                # whole pre-split shares (spec §5.1's conversion, which /reviews applies too).
                shares=(review.refresh_rsus * split).quantize(PRICE_QUANTUM),
                grant_price=(review.grant_price / split).quantize(
                    PRICE_QUANTUM, rounding=ROUND_HALF_UP
                ),
                vest_quantum=split,
                grant_date=review.grant_date,
                first_vest_date=first_vest,
            )
        )

    return VestingScheduleOut(
        ticker=ticker,
        latest_price=latest_price,
        quoted_at=quoted_at,
        grants=grant_rows,
        vests=vests,
        vest_days=vest_days,
        tiles=tiles,
        seed_candidates=seed_candidates,
        drift_warnings=drift_warnings,
        warnings=warnings,
    )
