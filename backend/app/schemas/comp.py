"""Wire shapes for the comp module (spec §5).

Money/shares/prices cross the wire as pydantic Decimals — JSON strings — at the column
scale the router quantized to: bases Numeric(12,2), RSU counts Numeric(12,4), prices
Numeric(14,4), the stated totals Numeric(14,2). The computed columns are 2dp money and 6dp
percentages.

A comp review stores what its STATEMENT says (2026-12-06 spec §4): share counts and the
conversion price are in statement units, which `split_factor` converts (1 statement share = N
shares today); grants are stored in today's units. Only `label`, `cycle`, `focal_year`,
`current_base` and `split_factor` are NOT NULL; everything else is nullable all the way down,
and the computed fields inherit that: `comp_calc.metrics` explains which null cascades where.
On PATCH an explicit null on one of the nullable columns really CLEARS it — that is the
deliberate difference from the espp lots table, where every null is a no-op.

The RSU grant shapes at the bottom follow the same split, with a different NOT NULL set:
only `focal_year`, `notes` and the four statement facts (grant date, grant value, award ID and
the review link — 2026-12-06 spec §3) are nullable there. Their vest columns are never stored —
`rsu_vesting` recomputes the schedule on every read (2026-08-21 spec §3).

The vesting-schedule payload after them is READ-ONLY and computed end to end: nothing in it
is stored, and every field that depends on a price is nullable, because the ticker -> security
-> quote/history chain is a soft link that breaks at any hop (spec §4).
"""

from datetime import date, datetime
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, BeforeValidator, Field, field_serializer

from app.schemas.espp import Pct9
from app.schemas.paycheck import ProfileIn


def _trimmed(value):
    """Strip a string BEFORE the width check: the router stores the trimmed value, so the
    column-width fence must judge that value — a padded one that fits once trimmed is fine."""
    return value.strip() if isinstance(value, str) else value


# A free-text field the router stores trimmed. Blank stays "" here: each router decides what a
# blank means (a 422 for a review label, null for a level or an award ID).
Trimmed = BeforeValidator(_trimmed)


class CompEventIn(BaseModel):
    # The review's name ("FY31 Focal") — the natural key. Absent on create means
    # "<focal_year> focal". max_length matches the String(60) column (RsuGrantIn.label's note).
    label: Annotated[str | None, Trimmed] = Field(default=None, max_length=60)
    # 'standard' | 'accelerated' | 'off_cycle' — the router's membership check is narrower than
    # the String(12) column, so it needs no max_length of its own.
    cycle: str = "standard"
    level: Annotated[str | None, Trimmed] = Field(default=None, max_length=60)
    # Absent -> the base effective date's year; one of the two is required.
    focal_year: int | None = None
    base_effective_date: date | None = None
    # The equity effective date: the day the review's grants were made.
    grant_date: date | None = None
    current_base: Decimal
    new_base: Decimal | None = None
    # Statement units (pre-split when split_factor > 1), as the statement prints them.
    unvested_rsus: Decimal | None = None
    # The stated total unvested value — it INCLUDES this review's grants.
    unvested_value: Decimal | None = None
    unvested_as_of: date | None = None
    refresh_rsus: Decimal | None = None
    # The statement's conversion price, statement units.
    grant_price: Decimal | None = None
    split_factor: int = 1
    stated_annual_pay: Decimal | None = None
    notes: str | None = None


class CompEventUpdate(BaseModel):
    # label / cycle / focal_year / current_base / split_factor are NOT NULL: an explicit null
    # is a no-op on those five. Every other field's null is a real "clear this column".
    label: Annotated[str | None, Trimmed] = Field(default=None, max_length=60)
    cycle: str | None = None
    level: Annotated[str | None, Trimmed] = Field(default=None, max_length=60)
    focal_year: int | None = None
    base_effective_date: date | None = None
    grant_date: date | None = None
    current_base: Decimal | None = None
    new_base: Decimal | None = None
    unvested_rsus: Decimal | None = None
    unvested_value: Decimal | None = None
    unvested_as_of: date | None = None
    refresh_rsus: Decimal | None = None
    grant_price: Decimal | None = None
    split_factor: int | None = None
    stated_annual_pay: Decimal | None = None
    notes: str | None = None


# --- the checks against the statement (2026-12-06 spec §4.3), computed on every read.


class RsuCheckOut(BaseModel):
    """ceil(target value / conversion price) x split factor against the grant's shares."""

    grant_id: int
    label: str
    expected_shares: int  # today's units
    shares: int
    status: str  # 'match' | 'differs'


class UnvestedGrantOut(BaseModel):
    grant_id: int
    label: str
    unvested_shares: int


class UnvestedCheckOut(BaseModel):
    """The dashboard's unvested shares on the statement's as-of day against the stated count."""

    as_of: date
    stated_shares: int  # unvested_rsus x split_factor: today's units
    dashboard_shares: int
    difference: int  # dashboard - stated
    status: str  # 'match' | 'differs' | 'incomplete' (a grant is left out of the sum)
    by_grant: list[UnvestedGrantOut]
    # Grants left out of the sum: no grant date and a first vest after the as-of day, so it may
    # have been made either side of it (or a hand-edited row that cannot be scheduled).
    undated_grants: list[str]


class CompEventOut(BaseModel):
    id: int
    label: str
    cycle: str
    level: str | None
    focal_year: int
    base_effective_date: date | None
    grant_date: date | None
    current_base: Decimal
    new_base: Decimal | None
    unvested_rsus: Decimal | None
    unvested_value: Decimal | None
    unvested_as_of: date | None
    refresh_rsus: Decimal | None
    grant_price: Decimal | None
    split_factor: int
    stated_annual_pay: Decimal | None
    notes: str | None
    # --- computed (comp_calc.metrics), over the review's LINKED grants
    base_delta: Decimal | None
    base_delta_pct: Decimal | None
    # = unvested_value, as stated: it already includes this review's grants.
    unvested_equity: Decimal | None
    # The equity on the table before this review: the stated value less its new equity.
    unvested_before: Decimal | None
    equity_delta: Decimal | None
    equity_delta_pct: Decimal | None
    # The statement's "annual pay": the new base + the focal grants' value (specials excluded).
    # Never null: `current_base` is NOT NULL and a missing grant contributes 0.
    annual_pay: Decimal
    annual_pay_status: str | None  # 'match' | 'differs'; null when nothing is stated
    # Total comp proxy = base + unvested equity. Never null, for the same reason.
    tc_before: Decimal
    tc_after: Decimal
    # The grants that link to this review (rsu_grants.comp_event_id).
    grant_ids: list[int]
    rsu_checks: list[RsuCheckOut]
    unvested_check: UnvestedCheckOut | None


class RsuGrantIn(BaseModel):
    kind: str
    # max_length matches the String(60) column (espp.PeriodIn's precedent): 61 chars would
    # otherwise reach asyncpg as a StringDataRightTruncation, i.e. a 500. `kind` needs no
    # such guard — the router's GRANT_KINDS membership check is narrower than String(10).
    label: str = Field(min_length=1, max_length=60)
    focal_year: int | None = None
    shares: int
    grant_price: Decimal
    first_vest_date: date
    cliff_pct: Decimal
    # Shares-per-vest rounding (spec §8.2): cumulative entitlement floors to a multiple of
    # this, the final vest trues up. 1 (the default, so pre-§8.2 clients keep working) is
    # plain whole-share flooring; the user's real offer grant vests in tens.
    vest_quantum: int = 1
    # The grant's own quarterly step (2026-12-06 spec §2.2): 6.25% unless the statement says
    # otherwise — a 2-year special grant steps 12.5%.
    step_pct: Decimal = Decimal("0.0625")
    # Statement facts (spec §3): the equity effective date, the target value, the broker's
    # award ID, and the comp review the grant came from. max_length matches the String(40)
    # column and the id bounds the int4 FK, so neither can reach asyncpg as a 500.
    grant_date: date | None = None
    grant_value: Decimal | None = None
    award_id: Annotated[str | None, Trimmed] = Field(default=None, max_length=40)
    comp_event_id: int | None = Field(default=None, ge=1, le=2**31 - 1)
    notes: str | None = None


class RsuGrantUpdate(BaseModel):
    # kind/label/shares/grant_price/first_vest_date/cliff_pct/vest_quantum/step_pct are NOT
    # NULL: explicit null is the house no-op on those. focal_year, notes and the four statement
    # facts are nullable: their null really CLEARS.
    kind: str | None = None
    label: str | None = Field(default=None, min_length=1, max_length=60)
    focal_year: int | None = None
    shares: int | None = None
    grant_price: Decimal | None = None
    first_vest_date: date | None = None
    cliff_pct: Decimal | None = None
    vest_quantum: int | None = None
    step_pct: Decimal | None = None
    grant_date: date | None = None
    grant_value: Decimal | None = None
    award_id: Annotated[str | None, Trimmed] = Field(default=None, max_length=40)
    comp_event_id: int | None = Field(default=None, ge=1, le=2**31 - 1)
    notes: str | None = None


class RsuGrantOut(BaseModel):
    id: int
    kind: str
    label: str
    focal_year: int | None
    shares: int
    grant_price: Decimal
    first_vest_date: date
    cliff_pct: Decimal
    vest_quantum: int
    step_pct: Decimal
    grant_date: date | None
    grant_value: Decimal | None
    award_id: str | None
    comp_event_id: int | None
    notes: str | None
    # --- computed (rsu_vesting); the vested split is judged on the product-zone day the
    # ROUTE reads, never a clock inside the helper.
    vest_count: int  # the grant's term: grid dates, zero-share quarters included
    vested_shares: int
    unvested_shares: int
    # The statement has committed the grant but its grant date is still ahead (spec §3). It
    # vests in the schedule all the same — the statement commits it.
    pending: bool
    # grant_value, or else shares x grant_price at 2dp. Never null for a stored grant; typed
    # nullable anyway, for the GET-degrade law.
    value_at_grant: Decimal | None
    # Empty for every grant the writer produced. A hand-edited row the vest engine refuses still
    # lists (GETs never reject stored data) with zero computed shares and one sentence here.
    warnings: list[str] = []


# --- POST /comp/reviews and /comp/reviews/preview (2026-12-06 spec §5): a review statement in
# one step. Share counts and the conversion price come in STATEMENT units, as the statement
# prints them; the router converts them with the review's split factor, so everything that
# comes back is in today's units.


class ReviewGrantIn(BaseModel):
    # Trimmed before the String(60) width check, and blank is let through: the router refuses
    # it ("label must not be blank"), so the PREVIEW can name a half-typed row among its
    # problems instead of failing the whole form.
    label: Annotated[str, Trimmed] = Field(max_length=60)
    kind: str = "refresh"
    shares: int  # statement units
    grant_value: Decimal | None = None
    # Absent -> the suggested first company vest date after the review's grant date.
    first_vest_date: date | None = None
    cliff_pct: Decimal = Decimal("0.0625")
    step_pct: Decimal = Decimal("0.0625")
    award_id: Annotated[str | None, Trimmed] = Field(default=None, max_length=40)
    notes: str | None = None


class ReviewIn(CompEventIn):
    # A statement lists a handful of grants; ten is a typo fence, not a plan.
    grants: list[ReviewGrantIn] = Field(default_factory=list, max_length=10)


class VestPreviewOut(BaseModel):
    vest_date: date
    shares: int


class ReviewGrantPreviewOut(BaseModel):
    """One statement grant as Save would store it. A row the grant writer would refuse (its
    sentence is in the preview's `problems`) still says where it would start, and computes
    nothing else: no expected shares, no vests."""

    label: str
    kind: str
    shares: int  # today's units
    grant_price: Decimal  # today's units
    vest_quantum: int  # the split factor: a pre-split grant vests in whole statement shares
    first_vest_date: date  # as typed, else the suggestion
    suggested_first_vest_date: date
    expected_shares: int | None  # today's units; null without a stated value
    shares_status: str | None  # 'match' | 'differs'
    vest_count: int
    vests: list[VestPreviewOut]


class ReviewMetricsOut(BaseModel):
    """`CompEventOut`'s computed fields, over the statement's grants (comp_calc.metrics)."""

    base_delta: Decimal | None
    base_delta_pct: Decimal | None
    unvested_equity: Decimal | None
    unvested_before: Decimal | None
    equity_delta: Decimal | None
    equity_delta_pct: Decimal | None
    annual_pay: Decimal
    annual_pay_status: str | None
    tc_before: Decimal
    tc_after: Decimal


class ReviewPreviewOut(BaseModel):
    review: ReviewMetricsOut
    grants: list[ReviewGrantPreviewOut]
    # Every stored grant plus the statement's own, on the statement's as-of day.
    unvested_check: UnvestedCheckOut | None
    # What Save would refuse, in the order it would say it: refused grant rows (prefixed with
    # the row's label, or "Grant <n>" when the label is blank), then conflicts with stored rows
    # or within the statement. Empty means Save will succeed.
    problems: list[str]


class ReviewCreatedOut(BaseModel):
    event: CompEventOut
    grants: list[RsuGrantOut]


# --- GET /comp/events/{id}/follow-ups (2026-12-06 spec §5.4): what a recorded review implies
# elsewhere. A pure read — the UI applies each item through that feature's own logged endpoint
# (POST /paycheck/profiles, PATCH /espp/periods/{id}), so validation, logging and Undo are theirs.


class PaycheckFollowUpOut(BaseModel):
    person_id: int
    person_name: str
    effective_date: date
    annual_salary: Decimal
    # A profile of this person already has this date AND this salary.
    exists: bool
    # This person's profile dated the raise's effective date, whatever its salary, else null.
    # Profiles are unique per person and date, so with one there `body` cannot be POSTed (a
    # 409): the UI updates that profile's annual_salary instead (PATCH /paycheck/profiles/{id}).
    existing_profile_id: int | None
    # That profile's annual salary — what the update overwrites, so the chip can say "$A -> $B".
    # Null exactly when existing_profile_id is.
    existing_salary: Decimal | None
    # The person's profile in force on the raise's effective date (else their earliest), copied
    # with the new date and salary: POST /paycheck/profiles takes it verbatim.
    body: ProfileIn

    @field_serializer("body", when_used="json")
    def _plain_body(self, body: ProfileIn) -> dict:
        """Every Decimal in plain notation: the copied pcts are Numeric(10,9), so a stored zero
        is Decimal("0E-9") — which no JS decimal parser reads as a number (`Pct9`'s note) — and
        no Decimal value can spell it otherwise, so the string is formatted here."""
        return {
            name: format(value, "f") if isinstance(value, Decimal) else value
            for name, value in body.model_dump().items()
        }


class EsppFollowUpOut(BaseModel):
    period_id: int
    label: str
    start_date: date
    end_date: date
    current_base: Decimal  # the period's stored semi_annual_base
    suggested_base: Decimal  # eligible pay over the window (comp_followups.eligible_pay)
    contribution_pct: Pct9


class ReviewFollowUpsOut(BaseModel):
    paycheck: PaycheckFollowUpOut | None
    # Periods still open once the raise lands whose eligible pay it moves, by start date.
    espp_periods: list[EsppFollowUpOut]
    # The year the raise takes effect: the UI links to its tax inputs, which stay manual.
    tax_year: int | None


# --- company vest-date exceptions (2026-12-06 spec §2.4): a grid day the company moved.


class VestDateExceptionIn(BaseModel):
    scheduled_date: date
    actual_date: date
    # max_length matches the String(200) column (RsuGrantIn.label's precedent).
    note: str | None = Field(default=None, max_length=200)


class VestDateExceptionUpdate(BaseModel):
    # scheduled_date/actual_date are NOT NULL: explicit null is the house no-op; note clears.
    scheduled_date: date | None = None
    actual_date: date | None = None
    note: str | None = Field(default=None, max_length=200)


class VestDateExceptionOut(BaseModel):
    id: int
    scheduled_date: date
    actual_date: date
    note: str | None


# --- GET /comp/vesting-schedule: one payload for the whole Comp card set (spec §4).


class VestOut(BaseModel):
    # vest_date, NOT date: a field literally named `date` shadows the datetime.date it is
    # annotated with, inside the class body (the hazard PriceHistory.price_date documents,
    # and the reason prices' PricePoint uses `d`/`c`). Do not rename.
    vest_date: date
    grant_id: int
    label: str
    shares: int
    # The last stored close strictly BEFORE the vest date — the prior trading day's, the
    # employer's taxable FMV (2026-12-06 spec §2.5); null when there is none, or in the future.
    fmv: Decimal | None
    # The day of the close `fmv` used, so the UI can say "Dec 8 close"; null with `fmv`.
    fmv_date: date | None
    value: Decimal | None  # fmv x shares, 2dp; null when fmv is
    is_past: bool
    # The company grid day a vest-date exception moved this vest FROM (spec §2.4); null when
    # the vest sits on its own grid day.
    moved_from: date | None


class VestDayOut(BaseModel):
    """One vest DATE across every grant — the table's summary row (2026-08-21 revision: the
    per-tranche list grew four rows per quarter and the user asked for date grouping). All
    tranches on one past day price at the SAME close (one bar per security per day), so a
    single fmv/value pair is exact, not an average; the per-grant breakdown stays in `vests`.
    """

    vest_date: date
    is_past: bool
    tranche_count: int
    shares: int  # every grant's tranche on this date, summed
    # Past day: the day's shared close (null when the history has no bar behind it).
    # Future day: the latest quote the estimate below was priced at (null without one).
    fmv: Decimal | None
    # Past day: fmv x shares, 2dp. Future day: latest quote x shares — an ESTIMATE, and
    # `value_is_estimate` is how the UI knows to say so.
    value: Decimal | None
    value_is_estimate: bool
    # The grid day an exception moved this date from (every tranche on a moved day shares it).
    moved_from: date | None


class NextVestOut(BaseModel):
    vest_date: date
    shares: int
    est_value: Decimal | None  # at the latest quote


class VestingTilesOut(BaseModel):
    next_vest: NextVestOut | None
    unvested_shares: int
    unvested_value: Decimal | None
    vested_this_year_shares: int
    vested_this_year_income: Decimal | None


class SeedCandidateOut(BaseModel):
    """A review with a focal RSU count but no linked focal grant offers to create one
    (2026-12-06 spec §3) — a form PREFILL in today's units, linked back to its review."""

    comp_event_id: int
    review_label: str
    focal_year: int
    label: str  # "<review label> grant"
    kind: str  # always 'refresh' (the UI's "Focal")
    # refresh_rsus x split_factor at 4dp — a form prefill; the grant writer enforces whole shares.
    shares: Decimal
    grant_price: Decimal  # the conversion price / split_factor, 4dp
    vest_quantum: int  # the split factor: a pre-split grant vests in whole pre-split shares
    grant_date: date | None
    # The first-vest suggestion from the grant date, or the June grid date of the focal year.
    first_vest_date: date


class VestingScheduleOut(BaseModel):
    ticker: str | None
    latest_price: Decimal | None
    quoted_at: datetime | None
    grants: list[RsuGrantOut]
    vests: list[VestOut]
    # `vests` grouped by date, chronological — the table renders THESE rows and expands a
    # date into its `vests` entries on demand (2026-08-21 revision).
    vest_days: list[VestDayOut]
    tiles: VestingTilesOut
    seed_candidates: list[SeedCandidateOut]
    # Informational only: a review's linked focal grants disagreeing with its statement's RSU
    # count is a hint, never an error — the grant is the vesting truth (2026-12-06 spec §3).
    drift_warnings: list[str]
    warnings: list[str]
