"""Taxes API: the inputs/brackets editors, the engine-computed summaries, and the
nothing-stored what-if sandbox (spec §5).

The stored `tax_inputs` / `tax_brackets` / `tax_status_figures` rows are the engine's only
feed, so this router is deliberately thin: validate at the boundary (money.py's vocabulary),
hand full-precision Decimals to `tax_service`, and quantize on the way out.

Write endpoints are bounded by the column families they land in — inputs and per-status
figures Numeric(14,4), bracket rates Numeric(7,4) with the 0..1 mis-scale guard, thresholds
Numeric(12,2) — while READ endpoints must never reject stored data: `_money` /
`_effective_rate` below explain why the summary serializer cannot reuse money.py's bounded
quantizers.

The last endpoint, `/years/{year}/withholding` (2026-08-21 spec §4), is the one place this
router reaches outside its own three tables: paycheck profiles, RSU grants and employer prices,
all read through the routers that own them. It is a pure read with four soft links, so it
degrades where the editors above raise — see its section comment.
"""

from bisect import bisect_right
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from itertools import zip_longest
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from sqlalchemy import delete, func, select, union
from sqlalchemy.ext.asyncio import AsyncSession

# Cross-router borrows, on app_settings.py's precedent (it imports portfolio.py's
# _normalize_ticker): the espp router owns the espp_ticker -> securities -> latest_prices soft
# link, the comp router owns the employer close history the vest calendar reads (priced through
# rsu_vesting.prior_close, the one vest-value rule), and the paycheck router owns THE
# divide-by-zero rule for a stored profile. Every one of them is one concept with one owner — a
# second copy here could only drift.
from app.api.app_settings import read_espp_discount
from app.api.comp import _employer_bars
from app.api.deps import get_current_user
from app.api.espp import _employer_closes, _espp_quote, _offering_infos
from app.api.paycheck import (
    MAX_PAY_PERIODS,
    MIN_PAY_PERIODS,
    PAY_PERIODS_MESSAGE,
    _default_profile,
    _limits_for,
)
from app.database import get_db
from app.limit_keys import HSA_LIMIT_KEY_BY_COVERAGE, LIMIT_401K_ELECTIVE
from app.models import (
    EsppLot,
    PaycheckProfile,
    Person,
    RsuGrant,
    TaxBracket,
    TaxInput,
    TaxInputDefinition,
    TaxStatusFigure,
    TaxYear,
)
from app.schemas.taxes import (
    BracketIn,
    BracketOut,
    BracketReviewFlags,
    BracketsIn,
    BracketsOut,
    CapitalGainsTaxOut,
    ChangedInput,
    ClonedBracketsOut,
    ComparisonLinesOut,
    ComparisonReturnOut,
    ComparisonScenarioOut,
    DerivedPreviewItemOut,
    DerivedPreviewOut,
    EsppSaleDetailOut,
    FilingComparisonOut,
    FilingStatus,
    IncomeTaxOut,
    IncompleteYearOut,
    PersonBracketsOut,
    PersonWageTaxOut,
    ReconciliationOut,
    SafeHarborOut,
    SaleDetailOut,
    SaleSummaryOut,
    StatusFigureOut,
    StatusFiguresIn,
    TaxInputItemOut,
    TaxInputRowIn,
    TaxInputSectionOut,
    TaxInputsIn,
    TaxInputsOut,
    TaxPersonOut,
    TaxStatusOptionOut,
    TaxStatusOptionsOut,
    TaxSummariesOut,
    TaxSummaryOut,
    TaxTotalsOut,
    TaxYearOut,
    TaxYearUpdate,
    WageTaxOut,
    WhatIfDelta,
    WhatIfIn,
    WhatIfOut,
    WithholdingGridOut,
    WithholdingJurisdictionOut,
    WithholdingJurisdictionsOut,
    WithholdingLegOut,
    WithholdingOut,
    WithholdingPartnerLegOut,
    WithholdingVestOut,
)
from app.services import clock, filing_comparison, rsu_vesting, withholding_calc
from app.services.changelog import ChangeBatch, batch_header, change_batch, row_image
from app.services.day_labels import long_day
from app.services.employer_ticker import read_employer_ticker
from app.services.espp_calc import (
    EmployerCloses,
    OfferingInfo,
    covering_offering,
    qualifying_bounds,
)
from app.services.filing_status import (
    MarriedBasis,
    default_status_for_new_year,
    married_at_year_end,
    unavailable_reason,
)
from app.services.limit_check import employer_hsa
from app.services.money import (
    MONEY_MAX_ABS_12_2,
    MONEY_MAX_ABS_14_4,
    MONEY_QUANTUM,
    quantize_money,
    quantize_pct,
    quantize_price,
    quantize_shares,
    require_reasonable_date,
)
from app.services.people import load_people, primary_person, read_marriage_date
from app.services.portfolio_calc import SHARE_Q, fold_transactions, load_portfolio
from app.services.read_cache import cached_withholding
from app.services.tax_reconciliation import (
    ESPP_LONG_KEY,
    ESPP_SHORT_KEY,
    RSU_KEY,
    EsppFacts,
    PaycheckFacts,
    PersonFacts,
    RsuFacts,
    cap_401k,
    cap_hsa,
    reconcile,
)
from app.services.tax_service import (
    JURISDICTION_WARN_MISSING,
    SUGGESTION_QUANTUM,
    W2_INCOME_KEY,
    Bracket,
    EarnerWages,
    JurisdictionResult,
    TaxBreakdown,
    compute_breakdown,
    derive_suggestions,
    earner_from_inputs,
    materialize_household,
    materialize_person,
    shift_earners,
)
from app.services.tax_whatif import (
    EsppSaleDetail,
    SaleDetail,
    apply_scenario,
    classify_sale,
    decompose_espp,
)
from app.services.vest_exceptions import load_vest_exceptions
from app.tax_keys import (
    COUNT,
    DERIVED_COMPONENTS,
    DERIVED_KEYS,
    FILING_STATUS_LABELS,
    FILING_STATUSES,
    FORMULA_CAPTIONS,
    JURISDICTIONS,
    MARRIED_JOINT,
    MARRIED_SEPARATE,
    MAX_INPUT_COUNT,
    MIN_INPUT_COUNT,
    PER_PERSON_DERIVED_KEYS,
    PER_PERSON_KEYS,
    PER_WORKER_JURISDICTIONS,
    PERCENT,
    SECTIONS,
    SINGLE,
    STATUS_FIGURE_KEYS,
    STATUS_FIGURE_LABELS,
    TAX_INPUT_DEFINITIONS,
    component_labels,
    is_derived_key,
    label_for,
    unit_for,
)

router = APIRouter(prefix="/taxes", tags=["taxes"], dependencies=[Depends(get_current_user)])

# Century guard on every route, not just the writers: `tax_years.year` is an int4, so a
# mistyped 99999999999 would surface as a bare asyncpg DataError 500 on a plain GET.
YEAR_MIN = 1900
YEAR_MAX = 2100
YearPath = Annotated[int, Path(ge=YEAR_MIN, le=YEAR_MAX)]
# The what-if carries its year in the BODY, where a Path() bound cannot reach it, so the
# same guard is spelled out there — with a sentence of its own, because pydantic's is not
# available off the path.
YEAR_MESSAGE = f"year must be between {YEAR_MIN} and {YEAR_MAX}"

MAX_BRACKETS = 12
FilingStatusQuery = Annotated[FilingStatus, Query()]
# See BracketReviewFlags: per-PERSON parameters clone verbatim, per-RETURN thresholds do not.
# The SAME tuple the per-person tables are gated on (spec §2.1) — one fact, one spelling.
VERBATIM_OK_JURISDICTIONS = PER_WORKER_JURISDICTIONS
REVIEW_JURISDICTIONS = ("federal", "state", "capital_gains", "medicare")
ZERO = Decimal("0")
# Above this the ratio is nonsense anyway (near-zero denominator), and quantize_pct would
# need more digits than the Decimal context has.
RATE_MAX_ABS = Decimal("1e12")
# Spelled once: the ONE per-person key whose suggestion comes from outside tax_inputs.
ANNUAL_SALARY_KEY = "annual_salary"
# The standard deduction and the two state figures were offered here as last year's chips
# until 2026-12-07 (2026-09-09 spec 4e). They are per-status figures now, and the Tax tables
# card offers last year's value for the same status (`last_year` on the brackets payload,
# filing-status spec §9-§10.2).


async def _require_year(db: AsyncSession, year: int) -> TaxYear:
    """The year's row, or the 404. Returned for a caller that needs the row as well: the
    session's identity map holds a row only while something references it, so a caller that
    drops it and asks again reads it again."""
    row = await db.get(TaxYear, year)
    if row is None:
        raise HTTPException(status_code=404, detail=f"tax year {year} not found")
    return row


async def _ensure_year(db: AsyncSession, year: int) -> None:
    """Auto-create the parent row so the editors never need a separate "add year" call.

    A new year starts on the status the marriage date gives it (2026-12-07 filing-status
    spec §5): married filing jointly when the household was married on its Dec 31, Single
    otherwise, and Single whenever no date is on file, exactly as before. An existing year is
    never touched. The workbook importer creates its own years, always Single.
    """
    if await db.get(TaxYear, year) is None:
        status = default_status_for_new_year(year, await read_marriage_date(db))
        db.add(TaxYear(year=year, filing_status=status))
        await db.flush()  # the inputs/brackets FK to it inside this same transaction


BRACKETS_MISSING_WARNING = (
    "{year} is filed as {status} and has no {status} bracket table for: {jurisdictions}"
)
# A sentinel, not None: None is a legal person column (the pre-household spelling), so
# "this row belongs to somebody else" needs its own value.
OFF_RETURN = object()


@dataclass(frozen=True)
class _InputRow:
    """A (key, person, value) triple that is NOT a database row.

    The preview overlays the form's current cells onto the stored ones IN MEMORY and hands
    the result to the same assembly the GET uses, so that assembly has to accept something
    row-shaped that the session has never seen. A detached `TaxInput` would work until the
    day somebody's autoflush decided otherwise; this cannot be written by accident.
    """

    key: str
    person_id: int | None
    value: Decimal


@dataclass
class EngineFeed:
    """Everything `compute_breakdown` needs for one year, resolved ONCE.

    The summary, the trend feed, the what-if, the withholding card and the Overview
    money-flow all read this, so they can never disagree about which filing status was
    assumed, which bracket tables were selected, or whose W-2 rows were counted.
    """

    year: int
    filing_status: str
    inputs: dict[str, Decimal]
    earners: list[EarnerWages] | None
    tables: dict[str, list[Bracket]]
    # The materialized per-person buckets in COLUMN order (2026-09-11 spec §1.4) — the one
    # answer to "what are this person's figures", replacing every downstream re-bucketing of
    # `rows`. A derived total re-derived from a bucket of one person's rows is that person's;
    # re-derived from the household's summed rows it is nobody's.
    person_inputs: dict[int | None, dict[str, Decimal]] = dataclass_field(default_factory=dict)
    # The per-worker tables stored against a PERSON, by person id (2026-09-11 spec §2.3).
    # `tables` above stays the year's defaults; these are the overlays, already attached to
    # the bundles in `earners` — the field is here for the withholding card, which walks the
    # primary's tables outside the engine.
    person_tables: dict[int, dict[str, list[Bracket]]] = dataclass_field(default_factory=dict)
    # WHOSE bundle is whose: (person id, name) per entry of `earners`, in bundle order —
    # the summary's per-earner payroll lines are labelled from it (2026-09-11 spec §2.5).
    # Built from the same list as `earners` (`_assemble_earners` returns the pairs), never
    # from `columns` positionally: on the SYNTHESIS path there is no bundle per column at
    # all, just the one the engine sums out of whichever column has rows. (None, None) is a
    # database with no roster.
    earner_people: list[tuple[int | None, str | None]] = dataclass_field(default_factory=list)
    brackets_missing_for_status: list[str] = dataclass_field(default_factory=list)
    # What the feed was ASSEMBLED from (2026-09-23 spec §W3): the year's stored rows and the
    # full roster, so a caller can overlay a what-if-shaped change on the rows in memory and
    # re-assemble through `_engine_feed_from_rows` — one engine run, never another query.
    rows: list = dataclass_field(default_factory=list)
    roster: list[Person] = dataclass_field(default_factory=list)
    # The per-status figures merged into `inputs` (2026-12-07 filing-status spec §8): the
    # year's OWN status', kept beside the rows for the same reason as they are. A caller that
    # re-assembles over overlaid rows hands them back to `_engine_feed_from_rows`, or the
    # re-run would price the year with no standard deduction at all.
    figures: dict[str, Decimal] = dataclass_field(default_factory=dict)

    @property
    def primary_column(self) -> int | None:
        """The PRIMARY person's column — the first one, in `_return_people` order.

        `person_inputs` is built from that list, so its first key is the primary's under
        every filing status; a roster-less database spells the same column None.
        """
        return next(iter(self.person_inputs), None)

    @property
    def computable(self) -> bool:
        """One rule for every status: a year with a reported missing table refuses.

        WHICH tables count is `_missing_for_status`' business — a married year needs all
        six, and a single year is judged by the calendar (2026-09-09 spec 4g).
        """
        return not self.brackets_missing_for_status

    def primary_payroll_table(self, name: str) -> list[Bracket]:
        """The table the PRIMARY person's own payroll walks use — theirs, else the year's.

        The withholding card's marginal-FICA legs are the primary's supplemental income, so
        they meet the primary's schedule; `_payroll_line`'s rule, spelled once more here
        because that walk happens in `withholding_calc` rather than in the engine.

        PER-WORKER names only. Medicare's additional tier is assessed on COMBINED wages by
        statute, so nobody can hold a Medicare table of their own — asking for one here
        would always answer with the year's table, under a name that promises a person's.
        """
        assert name in PER_WORKER_JURISDICTIONS, f"{name} is not a per-worker jurisdiction"
        own = self.person_tables.get(self.primary_column, {}).get(name)
        return own if own else self.tables.get(name, [])

    def warning(self) -> str:
        return BRACKETS_MISSING_WARNING.format(
            year=self.year,
            status=self.filing_status,
            jurisdictions=", ".join(self.brackets_missing_for_status),
        )


def _withholding_people(people: list[Person], filing_status: str) -> list[Person]:
    """Whose withholding the Will I owe? card counts: the primary's simulated leg, plus the
    partner leg of everyone else on THIS status' return — `_return_people`, the rule the card's
    liability is computed over. One helper for the card and for the status dialog (§W8), so the
    dialog's "joins / leaves the card" can never disagree with the card."""
    return _return_people(people, filing_status)


def _return_people(people: list[Person], filing_status: str) -> list[Person]:
    """The people whose per-person rows belong on THIS year's return.

    Married-joint is one return for two people, so both columns count. Single and MFS are
    one return for ONE person: an MFS return carries only that spouse's wages (the
    community-property caveat the page renders is exactly about what this does NOT model),
    and a partner's rows entered for a later year must never leak into a settled single
    year. An empty roster is a database older than the household migration — every row is
    simply the primary person's, spelled NULL.
    """
    if not people:
        return []
    return list(people) if filing_status == MARRIED_JOINT else people[:1]


async def _married_for_year(
    db: AsyncSession, year: int, filing_status: str
) -> tuple[bool, MarriedBasis, date | None]:
    """(married on Dec 31, on what basis, the marriage date) for `year` filed as
    `filing_status`: `services.filing_status.married_at_year_end` over the household's stored
    date (2026-12-07 filing-status spec §4). Pass the YEAR's own stored status whenever the
    answer describes the year rather than one tab of it: with no marriage date on file, that
    status is the only evidence there is."""
    marriage_date = await read_marriage_date(db)
    married, basis = married_at_year_end(year, marriage_date, filing_status)
    return married, basis, marriage_date


def _input_people(people: list[Person], married: bool) -> list[Person]:
    """Whose columns the Inputs form and its preview show (2026-12-07 filing-status spec §9):
    everyone on the roster when the household was married on the year's Dec 31, the primary
    alone otherwise. A married-separate year therefore shows the spouse's column, which the
    filing comparison reads. The engine feed behind the Summary keeps `_return_people`."""
    return list(people) if married else people[:1]


def _form_columns(
    roster: list[Person], filing_status: str, married: bool
) -> tuple[list[Person], list[int | None], list[int | None]]:
    """The Inputs form's people, its columns, and the columns of the people ON the return.

    The form shows `_input_people`; the household totals sum the return (`_return_people`,
    the engine feed's rule), so the form's computed lines are the figures the Summary taxes.
    The GET and the preview both call this, so they can never disagree about a column. A
    roster-less database is one NULL column either way, the pre-household spelling.
    """
    people = _input_people(roster, married)
    columns: list[int | None] = [person.id for person in people] or [None]
    on_return = _return_people(roster, filing_status)
    return_columns: list[int | None] = [person.id for person in on_return] or [None]
    return people, columns, return_columns


# One spelling of "that id is on nobody's roster", shared by the two editors on the
# Taxes page: PUT inputs resolves a row's owner with it, PUT brackets a table's.
UNKNOWN_PERSON_MESSAGE = "unknown person {id}"


def _owner_column(person_id: int | None, columns: list[int | None]):
    """Which person column a stored row belongs to, or OFF_RETURN when it belongs to
    somebody this year's return does not cover.

    A NULL person_id on a PER-PERSON key is the pre-household spelling of "the primary
    person", so it folds onto the first column — which is what makes a `create_all` test
    database (no people at all) read exactly as it did before the migration.
    """
    if person_id is None:
        return columns[0]
    if person_id in columns:
        return person_id
    return OFF_RETURN


def _person_rows(
    rows: Sequence[TaxInput | _InputRow], columns: list[int | None]
) -> dict[int | None, dict[str, Decimal]]:
    """The STORED per-person rows, bucketed by owner column — columns with rows only.

    "Which columns have rows" is a real question with two askers: `_assemble_earners` reads
    it to decide whether this is a two-earner return at all, and the inputs payload reads it
    to tell an entered zero from an empty cell. Bucketed ONCE per request and passed on from
    there (`_input_views`), because re-bucketing is where two readers start disagreeing.
    """
    per_person: dict[int | None, dict[str, Decimal]] = {}
    for row in rows:
        if row.key not in PER_PERSON_KEYS:
            continue
        column = _owner_column(row.person_id, columns)
        if column is OFF_RETURN:
            continue
        bucket = per_person.setdefault(column, {})
        existing = bucket.get(row.key)
        bucket[row.key] = row.value if existing is None else existing + row.value
    return per_person


def _materialized_buckets(
    stored: dict[int | None, dict[str, Decimal]], columns: list[int | None]
) -> dict[int | None, dict[str, Decimal]]:
    """Each column's bucket with its four per-person totals rebuilt (2026-09-11 spec §1.4).

    THE assembly door: every per-person figure this module serves — the engine's flat dict,
    the wage bundles, the withholding card's partner side, the Overview's salary split —
    comes through here, so a person's total can only ever be their own components rolled up.

    It takes the ALREADY bucketed rows (`_person_rows`) rather than bucketing again: the
    stored view is a real answer this module's callers need beside the computed one, and
    two passes over the same rows is two chances to disagree about whose they are.

    A column with no rows stays EMPTY rather than materializing to four computed zeros:
    "this year has no inputs at all" is a state the money-flow card and the summary both
    read, and four zeros would answer it wrongly.
    """
    return {
        column: materialize_person(stored[column]) if column in stored else {} for column in columns
    }


def _assemble_inputs(
    year: int,
    household: dict[str, Decimal],
    buckets: dict[int | None, dict[str, Decimal]],
    filing_status: str,
) -> dict[str, Decimal]:
    """The engine's flat input dict: household keys verbatim, per-person keys SUMMED across
    the people on this return (spec §5.4), every derived total COMPUTED (2026-09-11 §1.4).

    Per-person totals come from the materialized buckets, so the summed `latest_w2_income`
    is Σ pᵢ·sᵢ/24 rather than a product of household sums; the five household totals are
    rebuilt over the summed dict, because their MAGI reads the return's wages. The engine
    would rebuild both again — it trusts nobody — but every OTHER reader of this dict
    (the money-flow card's investment-income node, the Overview's salary split) reads the
    totals straight, and they must be the same figures the engine taxed.

    A year with NOTHING stored stays empty: five computed zeros would answer "has this year
    been filled in?" with a confident yes, and the money-flow card asks exactly that. A year
    holding only its per-status figures is NOT empty here, though: `_input_views` merges them
    into `household` before this runs (2026-12-07 filing-status spec §8). So the callers that
    ask the question, the trend feed and the Overview's money flow, read the stored rows
    (`EngineFeed.rows`) rather than this dict.
    """
    values: dict[str, Decimal] = dict(household)
    for bucket in buckets.values():
        for key, value in bucket.items():
            existing = values.get(key)
            values[key] = value if existing is None else existing + value
    if not values:
        return values
    values = materialize_household(year, values, filing_status)
    # The engine's synthetic wage key is plumbing, not an input: it has no definition row,
    # no label and no form line, so it must not reach a payload, a what-if diff or a log.
    values.pop(W2_INCOME_KEY, None)
    return values


def _assemble_earners(
    per_person: dict[int | None, dict[str, Decimal]],
    columns: list[int | None],
    person_tables: dict[int, dict[str, list[Bracket]]] | None = None,
) -> list[tuple[int | None, EarnerWages]] | None:
    """One wage bundle per person on the return, each labelled with WHOSE it is — or None
    when one column holds the rows and nobody on the return has a table of their own.

    None is not a fallback: it is the instruction to the engine to synthesize the single
    bundle from `inputs` exactly as it always has, which is what keeps every single-filer
    year byte-identical.

    The exception is a return where ANY column has its own per-worker table (2026-09-11
    spec §2.3): the engine's synthesized bundle carries no tables, so the spouse on an
    employer Voluntary Plan would silently be taxed on the year's default. Production's
    2026 is the primary alone with rows; a joint year whose only W-2 rows are the PARTNER's
    is the same statement about the same return, and both answer with a LIST.

    The list then covers EVERY column, in column order, and a column with no rows gets a
    zero-wage bundle. The two things it has to be are true together or not at all: the head
    is the PRIMARY's — the invariant `shift_earners` re-bases a what-if on, where a list
    headed by the partner would move the primary's sale onto the partner's wage base and
    cap it there — and every person walks their own table. A zero-wage bundle moves no
    money: every aggregate is a sum over the bundles and zero wages add zero, so a
    household with no person tables still cannot tell this path from the synthesis. What it
    adds is an honest zero LINE in `per_person` for the person with nothing entered.
    """
    person_tables = person_tables or {}
    # In COLUMN order (primary first), not sorted: `shift_earners` re-bases the what-if on
    # bundle[0] because that is the primary person's, and any other ordering silently moves
    # their sale onto the partner's wage base. A plain sort cannot express this — `sorted(…,
    # key=str)` would even put person 10 ahead of person 2 — while `columns` already carries
    # the order `_return_people` established, and mixes None in safely.
    with_rows = [column for column in columns if column in per_person]
    if len(with_rows) < 2 and not any(column in person_tables for column in columns):
        return None
    return [
        (column, earner_from_inputs(per_person.get(column, {}), person_tables.get(column)))
        for column in columns
    ]


def _derived_value(
    key: str, entered: Mapping[str, Decimal], source: Mapping[str, Decimal]
) -> Decimal | None:
    """One computed line's figure for one column — or null when NOTHING it is built from is
    stored there.

    A computed 0 beside a row nobody has touched reads as an entered zero, and absent is not
    zero, even for a total. ONE spelling of the rule, because the GET serves it and the
    preview answers with it while the user types: two would be a form previewing a figure
    the Save does not show.
    """
    if not any(component in entered for component in DERIVED_COMPONENTS[key]):
        return None
    return source.get(key)


@dataclass(frozen=True)
class _InputViews:
    """One year's rows in the four shapes the inputs payload and the preview both read.

    What is STORED in each column (which tells an entered zero from an empty cell), what
    each column COMPUTES from it, and the household's own pair — asked once, of one list of
    rows. The preview's whole contract is that it answers as the GET will after Save, so it
    reads the same views through the same builder rather than assembling its own.
    """

    stored: dict[int | None, dict[str, Decimal]]
    buckets: dict[int | None, dict[str, Decimal]]
    household: dict[str, Decimal]
    computed: dict[str, Decimal]

    def entered(self, column: int | None, per_person: bool) -> Mapping[str, Decimal]:
        """The cells actually STORED against this line — the column's, or the household's."""
        return self.stored.get(column, {}) if per_person else self.household

    def derived(self, key: str, column: int | None, per_person: bool) -> Decimal | None:
        """A computed total's figure for this line, under `_derived_value`'s null rule.

        Per-person totals come from the column's own materialized bucket; the household five
        come from the assembled dict, because their MAGI reads the return's summed wages.
        """
        source = self.buckets.get(column, {}) if per_person else self.computed
        return _derived_value(key, self.entered(column, per_person), source)


def _input_views(
    year: int,
    rows: Sequence[TaxInput | _InputRow],
    columns: list[int | None],
    filing_status: str,
    *,
    figures: Mapping[str, Decimal],
    return_columns: list[int | None] | None = None,
) -> _InputViews:
    """Bucket, materialize and assemble one year's rows — the whole chain, once.

    `figures` are one status' stored per-status figures (2026-12-07 filing-status spec §8),
    merged into the HOUSEHOLD dict exactly where the three household rows sat before they
    moved to `tax_status_figures`, so `computed` is the pre-migration dict for every stored
    year. Only stored figures arrive: a missing one stays absent, and the engine's
    missing-deduction warning reads as it always has. Required and keyword-only: a caller
    that forgot them would price the year with no standard deduction and say nothing, so
    forgetting them is a TypeError instead. The two form paths pass `{}` on purpose, since
    no computed form line reads a figure.

    `return_columns`, when given, are the columns of the people ON the return, where
    `columns` are the ones the Inputs form shows (spec §9). The household totals in
    `computed` sum the return's columns alone, so the form computes what the Summary taxes:
    a married-separate year shows the spouse's column without the spouse's wages moving the
    household's SALT cap. Every column of either list is bucketed, so a year stored joint
    that the marriage date rules out still sums the spouse the form no longer shows. None,
    which every engine caller passes, means the columns ARE the return."""
    every = columns if return_columns is None else list(dict.fromkeys(columns + return_columns))
    stored = _person_rows(rows, every)
    buckets = _materialized_buckets(stored, every)
    household = {row.key: row.value for row in rows if row.key not in PER_PERSON_KEYS}
    household.update(figures)
    summed = buckets
    if return_columns is not None:
        summed = {column: buckets[column] for column in return_columns}
    return _InputViews(
        stored=stored,
        buckets=buckets,
        household=household,
        computed=_assemble_inputs(year, household, summed, filing_status),
    )


async def _filing_status(db: AsyncSession, year: int) -> str:
    """A year that does not exist reads as single — the engine's default, and the answer
    every GET-never-rejects path needs for an unknown year."""
    row = await db.get(TaxYear, year)
    return SINGLE if row is None else row.filing_status


async def _status_figures(db: AsyncSession, year: int, filing_status: str) -> dict[str, Decimal]:
    """One (year, status)'s stored per-status figures by key (2026-12-07 filing-status spec
    §6.1). Only keys with a row: an absent figure stays absent all the way to the engine."""
    rows = await db.execute(
        select(TaxStatusFigure.key, TaxStatusFigure.value).where(
            TaxStatusFigure.year == year, TaxStatusFigure.filing_status == filing_status
        )
    )
    return dict(rows.all())


async def _figures_by_status(db: AsyncSession, year: int) -> dict[str, dict[str, Decimal]]:
    """Every status' stored figures for one year in ONE query: status -> key -> value, with a
    status that has none absent. The filing comparison prices a year under every status from
    one set of reads (spec §11)."""
    rows = await db.execute(
        select(TaxStatusFigure.filing_status, TaxStatusFigure.key, TaxStatusFigure.value)
        .where(TaxStatusFigure.year == year)
        .order_by(TaxStatusFigure.filing_status, TaxStatusFigure.key)
    )
    by_status: dict[str, dict[str, Decimal]] = {}
    for status, key, value in rows.all():
        by_status.setdefault(status, {})[key] = value
    return by_status


async def _engine_tables(
    db: AsyncSession, year: int, filing_status: str = SINGLE
) -> tuple[dict[str, list[Bracket]], dict[int, dict[str, list[Bracket]]]]:
    """One year+status's bracket tables in the shape `compute_breakdown` (and `walk`) take:
    the DEFAULTS everyone on the return walks, then the per-worker tables stored AGAINST A
    PERSON (2026-09-11 spec §2.3), by person and then jurisdiction.

    ONE loader for every engine caller — the summary, the what-if and the withholding card
    — so they can never disagree about which rows the engine saw, and ONE query for both
    halves, because every caller wants both: two round trips were two per YEAR in the
    all-years summary and two more on the withholding card. The full key order, not just
    bracket_index: `walk`/`stack` sort defensively, so this pins one table order across all
    of them rather than leaving it to whatever the planner returns.

    The `person_id is None` partition is load-bearing, not tidiness: a person's own
    Disability table is the same (year, jurisdiction, status, index) as the default it
    overrides, so rows allowed to land in one list would have every earner walking a table
    that is the union of two different rate schedules.
    """
    rows = (
        await db.execute(
            select(TaxBracket)
            .where(TaxBracket.year == year, TaxBracket.filing_status == filing_status)
            .order_by(TaxBracket.person_id, TaxBracket.jurisdiction, TaxBracket.bracket_index)
        )
    ).scalars()
    return _partition_tables(rows)


# One status' tables, as `_engine_tables` returns them: the defaults everyone on the return
# walks, then the per-worker tables stored against a person, by person id.
StatusTables = tuple[dict[str, list[Bracket]], dict[int, dict[str, list[Bracket]]]]


def _partition_tables(rows: Iterable[TaxBracket]) -> StatusTables:
    """Split one status' bracket rows into (defaults, per-person tables) — the
    `person_id is None` partition `_engine_tables` explains, spelled ONCE so the
    comparison's every-status loader cannot partition differently from the Summary's."""
    tables: dict[str, list[Bracket]] = {}
    person_tables: dict[int, dict[str, list[Bracket]]] = {}
    for row in rows:
        if row.person_id is None:
            tables.setdefault(row.jurisdiction, []).append((row.rate, row.threshold))
        else:
            owned = person_tables.setdefault(row.person_id, {})
            owned.setdefault(row.jurisdiction, []).append((row.rate, row.threshold))
    return tables, person_tables


async def _engine_tables_by_status(db: AsyncSession, year: int) -> dict[str, StatusTables]:
    """EVERY status' tables for one year in ONE query (2026-12-07 filing-status spec §11.1),
    keyed by status; a status with no rows is absent.

    The comparison walks three statuses at once, and three `_engine_tables` calls would be
    three round trips for one read. Within a status the order is `_engine_tables`' own, so
    each entry is exactly what the Summary loads for a year filed under that status.
    """
    rows = (
        await db.execute(
            select(TaxBracket)
            .where(TaxBracket.year == year)
            .order_by(
                TaxBracket.filing_status,
                TaxBracket.person_id,
                TaxBracket.jurisdiction,
                TaxBracket.bracket_index,
            )
        )
    ).scalars()
    by_status: dict[str, list[TaxBracket]] = {}
    for row in rows:
        by_status.setdefault(row.filing_status, []).append(row)
    return {status: _partition_tables(status_rows) for status, status_rows in by_status.items()}


CORE_JURISDICTIONS = ("federal", "state", "capital_gains")


def _current_tax_year() -> int:
    """This calendar year, by the product clock.

    `clock.product_today()` (the module, not the name — clock.py's own instruction), so a
    test moves the boundary by patching `app.services.clock.product_today` the way every
    other dated decision in this app is moved. THE only place a tax year meets "now".
    """
    return clock.product_today().year


def _missing_for_status(
    tables: dict[str, list[Bracket]], filing_status: str, year: int
) -> list[str]:
    """Jurisdictions with no table under this status, in tax_keys order — the list that
    makes a year refuse to compute (EngineFeed.computable).

    A married status needs all six: the single-filer tables are right there and walking a
    couple's income over them would produce a confident, wrong number.

    'single' used to return [] unconditionally, so a single year NEVER refused (spec 4g).
    That is right for imported history — a settled year whose payroll table was never
    typed in still has real, checked figures — and wrong for the year being lived in: a
    brand-new 2026 with no federal table reported a federal tax of 0.00 with a straight
    face, next to a warning in the muted list. So a single year BEFORE this calendar year
    is grandfathered, and the current or a future one is judged on the three CORE income
    tables. Missing only a payroll table there still computes: that jurisdiction reports 0
    with its own named warning, which is a gap the user can see rather than a wrong total.
    """
    missing = [name for name in JURISDICTIONS if not tables.get(name)]
    if filing_status != SINGLE:
        return missing
    if year < _current_tax_year():
        return []
    return missing if any(name in CORE_JURISDICTIONS for name in missing) else []


async def _engine_feed(
    db: AsyncSession, year: int, people: list[Person] | None = None
) -> EngineFeed:
    """One year's feed. `people` is an optional hoist for callers that loop over years —
    the roster is the same for all of them — and defaults to loading it here, so a
    single-year caller cannot forget it and read a stale one.

    The DB half of the feed; the assembly is `_engine_feed_from_rows`, pure, so the
    withholding card's reconciliation can re-assemble the same year over overlaid rows
    without reading anything again (2026-09-23 spec §W3)."""
    filing_status = await _filing_status(db, year)
    if people is None:
        people = await load_people(db)
    rows = list((await db.execute(select(TaxInput).where(TaxInput.year == year))).scalars())
    tables, person_tables = await _engine_tables(db, year, filing_status)
    # The figures of the status the tables above were selected for (2026-12-07 filing-status
    # spec §8), so the deduction and the brackets always belong to the same return.
    figures = await _status_figures(db, year, filing_status)
    return _engine_feed_from_rows(
        year, filing_status, people, rows, tables, person_tables, figures=figures
    )


def _engine_feed_from_rows(
    year: int,
    filing_status: str,
    people: list[Person],
    rows: Sequence[TaxInput | _InputRow],
    tables: dict[str, list[Bracket]],
    person_tables: dict[int, dict[str, list[Bracket]]],
    *,
    figures: Mapping[str, Decimal],
) -> EngineFeed:
    """The feed's pure assembly over rows already in hand — stored rows, or the preview's
    `_InputRow`s laid over them. Everything `_engine_feed` decides beyond the reads is here,
    so an overlaid feed and the stored one can only differ by the rows.

    `figures` are the per-status figures to price the year with (2026-12-07 filing-status
    spec §8), merged into the household dict by `_input_views`: `_engine_feed` passes the
    year's own status', a re-assembly passes `feed.figures` back, and the filing comparison
    passes each status' own. Required and keyword-only, as in `_input_views`: a feed
    assembled without them would price the year with no standard deduction, silently."""
    on_return = _return_people(people, filing_status)
    columns = [person.id for person in on_return] or [None]
    views = _input_views(year, rows, columns, filing_status, figures=figures)
    assembled = _assemble_earners(views.stored, columns, person_tables)
    names = {person.id: person.name for person in on_return}
    # The bundles and the names beside them are ONE list read twice, so a summary can never
    # put the primary's name on somebody else's wages. On the SYNTHESIS path there is no
    # list to read: the engine builds its own single bundle out of every stored row, and at
    # most one column can have any, so that column is whose it is — the primary's when
    # nothing is stored at all, the only column an empty bundle could belong to.
    if assembled is None:
        earners = None
        earner_columns = [next((c for c in columns if c in views.stored), columns[0])]
    else:
        earners = [bundle for _column, bundle in assembled]
        earner_columns = [column for column, _bundle in assembled]
    return EngineFeed(
        year=year,
        filing_status=filing_status,
        inputs=views.computed,
        earners=earners,
        tables=tables,
        person_inputs=views.buckets,
        person_tables=person_tables,
        earner_people=[(column, names.get(column)) for column in earner_columns],
        brackets_missing_for_status=_missing_for_status(tables, filing_status, year),
        rows=list(rows),
        roster=list(people),
        figures=dict(figures),
    )


def _breakdown_for(feed: EngineFeed) -> TaxBreakdown:
    return compute_breakdown(
        feed.year,
        feed.inputs,
        feed.tables,
        filing_status=feed.filing_status,
        earners=feed.earners,
    )


def _salary_as_of(year: int, today: date) -> date:
    """The day whose paycheck profile a tax year's salary chip reads: a PAST year's
    Dec 31 (the salary that year ended on), otherwise today — the current year's chip
    is "what you earn now", and a future year's starts from the same profile."""
    return date(year, 12, 31) if year < today.year else today


async def _profile_salaries(
    db: AsyncSession, columns: list[int | None], as_of: date, *, year_end: date
) -> dict[int, Decimal]:
    """Each person column's annual salary from THEIR paycheck profile in force on `as_of`,
    or no entry at all for a person who has none.

    `_default_profile` is the paycheck router's own "profile in force" rule, borrowed
    rather than re-derived (this module's cross-router note): the Paycheck page and the
    Taxes page must never disagree about which profile is current, which is also why the
    clock read for the current year is the PRODUCT day — the same one that router reads
    (`_salary_as_of` picks the day per tax year). One query per person on a household of
    two or three.

    `year_end` is the tax year's Dec 31. That router falls back to a person's earliest
    FUTURE profile, which is right for "the check that is coming" but not when that profile
    starts after the tax year ends: the year has no salary on file, so it gets no chip. For
    a past year `as_of` IS `year_end`, so only an in-force profile survives.
    """
    salaries: dict[int, Decimal] = {}
    for column in columns:
        if column is None:
            continue  # the roster-less column: no person, so no profile can exist
        profile = await _default_profile(db, column, as_of)
        if profile is None or profile.effective_date > year_end:
            continue
        salaries[column] = profile.annual_salary.quantize(
            SUGGESTION_QUANTUM, rounding=ROUND_HALF_UP
        )
    return salaries


async def _inputs_payload(db: AsyncSession, year: int) -> TaxInputsOut:
    """Every definition, one item per PERSON COLUMN, with that column's own figures.

    Columns are `_form_columns` (2026-12-07 filing-status spec §9): everybody on the roster
    when the household was married on the year's Dec 31, so a married-separate year shows
    the spouse's column the filing comparison reads; the primary alone otherwise; and a
    single NULL column on a database with no roster, which reproduces the pre-household
    payload byte for byte. Household keys always render exactly once, with person_id null,
    and their computed totals sum the RETURN's columns (`_return_people`), as the Summary
    does. `married_at_year_end` says which case the columns are.

    An ENTERED line carries what is stored; a COMPUTED line carries what the engine makes
    of that column's components, a `formula` caption and no chip (2026-09-11 spec §1.6).
    The per-status figures are not inputs: they live on the Tax tables card, so this payload
    does not merge them, and no line offers last year's value any more.
    """
    definitions = list((await db.execute(select(TaxInputDefinition))).scalars())
    filing_status = await _filing_status(db, year)
    # The year's own stored status, so the flag describes the YEAR, as on the brackets payload.
    married, _basis, _date = await _married_for_year(db, year, filing_status)
    roster = await load_people(db)
    people, columns, return_columns = _form_columns(roster, filing_status, married)

    rows = list((await db.execute(select(TaxInput).where(TaxInput.year == year))).scalars())
    # What is STORED in each column and what each column COMPUTES from it (spec §1.4), in
    # the views the preview reads too — so a cell previewed while the user types is the cell
    # this payload serves after Save. No figures, on purpose: no computed form line reads one.
    views = _input_views(
        year, rows, columns, filing_status, figures={}, return_columns=return_columns
    )

    # ONE suggestion left (spec §1.2) and it is a household key, so it is the same in every
    # column. The nine formulas it used to carry are computed values now, served as `value`
    # with a `formula` caption instead of as a chip. Off the MATERIALIZED dict: the netting
    # it suggests from reads the long-term line, and a stale total is what §1.1 removed.
    offered = derive_suggestions(year, views.computed, filing_status)
    suggestions: dict[int | None, dict[str, Decimal]] = {
        column: dict(offered) for column in columns
    }
    # The HEAD of the derived-W2 chain, and the last chip on it: `annual_salary` has no
    # formula of its own, but a person with a paycheck profile in force has already told
    # the app their salary, and this page should offer it rather than ask twice (2026-08-27
    # spec §4.1). Per column, from THAT person's profile in force in THIS tax year (a past
    # year's Dec 31, else today — 2026-12-06 spec §6); a column whose person has none
    # keeps an empty suggestion. Applying it now moves the two computed lines below it on
    # the next preview, which is the chain doing what it says.
    as_of = _salary_as_of(year, clock.product_today())
    salaries = await _profile_salaries(db, columns, as_of, year_end=date(year, 12, 31))
    for column, salary in salaries.items():
        suggestions[column][ANNUAL_SALARY_KEY] = salary
    by_section: dict[str, list[TaxInputItemOut]] = {}
    for definition in sorted(definitions, key=lambda d: (d.sort_order, d.key)):
        key = definition.key
        derived = is_derived_key(key)
        item_columns = columns if definition.is_per_person else [None]
        for column in item_columns:
            per_person = definition.is_per_person
            value = (
                views.derived(key, column, per_person)
                if derived
                else views.entered(column, per_person).get(key)
            )
            by_section.setdefault(definition.section, []).append(
                TaxInputItemOut(
                    key=key,
                    # From tax_keys when it knows the key: the seed is insert-only, so a row
                    # written before a relabel still carries the old text.
                    label=label_for(key, definition.label),
                    sort_order=definition.sort_order,
                    # From tax_keys, not from the row, for the same reason as the label and
                    # the unit: the column records what an old database was told, this file
                    # records what the engine does today (spec §1.1).
                    is_derived=derived,
                    # From tax_keys, not from the row: the unit is a property of the KEY,
                    # so an older database that never migrated one still renders the right
                    # box (see tax_keys.TAX_INPUT_UNITS).
                    unit=unit_for(key),
                    is_per_person=definition.is_per_person,
                    person_id=column if definition.is_per_person else None,
                    value=value,
                    # Presence here — not is_derived — is what the UI shows a chip for: the
                    # sheet computes capital_loss_deductions although it seeds as a plain
                    # input. A DERIVED key never has one: there is nothing to offer when the
                    # figure is already the answer.
                    suggested=(
                        None
                        if derived
                        else suggestions[column if definition.is_per_person else columns[0]].get(
                            key
                        )
                    ),
                    # The human formula, beside the figure, in place of the chip.
                    formula=FORMULA_CAPTIONS.get(key),
                )
            )
    # tax_keys order first; a section seeded later still renders (appended, name order).
    ordered = [name for name in SECTIONS if name in by_section]
    ordered += sorted(set(by_section) - set(SECTIONS))
    return TaxInputsOut(
        year=year,
        filing_status=filing_status,
        people=[TaxPersonOut(id=person.id, name=person.name) for person in people],
        sections=[TaxInputSectionOut(section=name, items=by_section[name]) for name in ordered],
        married_at_year_end=married,
    )


async def _statuses_with_rows(db: AsyncSession, year: int) -> list[str]:
    """Every filing status this YEAR has at least one stored bracket row or per-status
    figure for, sorted.

    The editor's status tabs read it: "which tables have I already entered" is a question
    about the year, not about the tab currently open, so it rides on every brackets
    payload rather than being re-derived per tab. A status' deductions & credits live on
    its tab too (2026-12-07 filing-status spec §10.2), so figures alone keep a tab open.
    """
    statuses = union(
        select(TaxBracket.filing_status).where(TaxBracket.year == year),
        select(TaxStatusFigure.filing_status).where(TaxStatusFigure.year == year),
    )
    return sorted((await db.execute(statuses)).scalars().all())


async def _brackets_payload(
    db: AsyncSession, year: int, filing_status: str = SINGLE
) -> BracketsOut:
    rows = (
        await db.execute(
            select(TaxBracket)
            .where(TaxBracket.year == year, TaxBracket.filing_status == filing_status)
            .order_by(TaxBracket.jurisdiction, TaxBracket.bracket_index)
        )
    ).scalars()
    tables: dict[str, list[BracketOut]] = {name: [] for name in JURISDICTIONS}
    owned: dict[int, dict[str, list[BracketOut]]] = {}
    for row in rows:
        out = BracketOut(bracket_index=row.bracket_index, rate=row.rate, threshold=row.threshold)
        if row.person_id is None:
            # setdefault, not [...]: the importer could carry a jurisdiction this API cannot
            # write, and a GET must still show it rather than silently drop it.
            tables.setdefault(row.jurisdiction, []).append(out)
        else:
            owned.setdefault(row.person_id, {}).setdefault(row.jurisdiction, []).append(out)
    # The roster THIS TAB's return covers (spec §2.4) — the same `_return_people` the engine
    # feed builds its columns from, so the strip shows exactly the earners whose tables that
    # status would walk. A person with rows under another status is not one of them.
    people = _return_people(await load_people(db), filing_status)
    # This status' deductions & credits beside last year's for the same status (2026-12-07
    # filing-status spec §10.2), and whether the YEAR is a married one. That flag reads the
    # year's own stored status, never this tab's: without a marriage date the status is the
    # only evidence, and the married tabs must not come and go with the tab being opened.
    current = await _status_figures(db, year, filing_status)
    prior = await _status_figures(db, year - 1, filing_status)
    married, _basis, _date = await _married_for_year(db, year, await _filing_status(db, year))
    return BracketsOut(
        year=year,
        filing_status=filing_status,
        statuses_with_rows=await _statuses_with_rows(db, year),
        jurisdictions=tables,
        people=[TaxPersonOut(id=person.id, name=person.name) for person in people],
        per_person=[
            PersonBracketsOut(
                person_id=person.id,
                name=person.name,
                jurisdictions={
                    name: owned.get(person.id, {}).get(name, [])
                    for name in PER_WORKER_JURISDICTIONS
                },
            )
            for person in people
        ],
        figures=[
            StatusFigureOut(
                key=key,
                label=STATUS_FIGURE_LABELS[key],
                value=current.get(key),
                last_year=prior.get(key),
            )
            for key in STATUS_FIGURE_KEYS
        ],
        married_at_year_end=married,
    )


async def _year_out(db: AsyncSession, row: TaxYear) -> TaxYearOut:
    inputs = (
        await db.execute(
            select(func.count()).select_from(TaxInput).where(TaxInput.year == row.year)
        )
    ).scalar_one()
    brackets = (
        await db.execute(
            select(func.count()).select_from(TaxBracket).where(TaxBracket.year == row.year)
        )
    ).scalar_one()
    return TaxYearOut(
        year=row.year,
        notes=row.notes,
        filing_status=row.filing_status,
        input_count=inputs,
        bracket_count=brackets,
    )


@router.get("/years", response_model=list[TaxYearOut])
async def list_years(db: AsyncSession = Depends(get_db)) -> list[TaxYearOut]:
    years = list((await db.execute(select(TaxYear).order_by(TaxYear.year))).scalars())
    input_counts = dict(
        (await db.execute(select(TaxInput.year, func.count()).group_by(TaxInput.year))).all()
    )
    bracket_counts = dict(
        (await db.execute(select(TaxBracket.year, func.count()).group_by(TaxBracket.year))).all()
    )
    return [
        TaxYearOut(
            year=row.year,
            notes=row.notes,
            filing_status=row.filing_status,
            input_count=input_counts.get(row.year, 0),
            bracket_count=bracket_counts.get(row.year, 0),
        )
        for row in years
    ]


@router.patch("/years/{year}", response_model=TaxYearOut)
async def update_year(
    year: YearPath,
    body: TaxYearUpdate,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> TaxYearOut:
    """Set a year's filing status — the one field on a year row the editors can change.

    NO auto-create (the PUTs own that affordance): a status is a statement ABOUT a year
    that must already exist. Bracket tables are NOT moved or copied: flipping 2026 to
    married_joint while only single-filer tables exist is a legitimate intermediate state,
    reported by the summary's `brackets_missing_for_status` and fixed by the clone helper,
    never guessed at here. Stored inputs are untouched too — the partner's rows simply
    come onto the return.

    CHANGE-LOGGED since 2026-09-23 (spec §W8): the status moves every figure the year
    computes — whose rows count, the tables, the harbor gates — so it is a deliberate setting
    with an Undo, like the inputs PUT beside it: the row image goes into the batch, the label
    names the change, and the batch id rides `X-Change-Batch`. An unchanged status records
    nothing and so offers no Undo.

    The Dec 31 rule (2026-12-07 filing-status spec §5): a status the marriage date rules out
    is refused with 422 and the sentence the status options show, before anything is
    written. That holds when the body repeats the stored status too, because a write says
    the status is right. With no marriage date nothing is refused. Reads never apply the
    rule: a year stored before the date was entered keeps its status and keeps computing.
    """
    row = await db.get(TaxYear, year)
    if row is None:
        raise HTTPException(status_code=404, detail=f"tax year {year} not found")
    # After the 404: a year that does not exist has no status to judge.
    reason = unavailable_reason(year, await read_marriage_date(db), body.filing_status)
    if reason is not None:
        raise HTTPException(status_code=422, detail=reason)
    before = row_image(row)
    row.filing_status = body.filing_status
    batch.record_update(row, before)
    batch.label = (
        f"Changed {year} filing status to "
        f"{FILING_STATUS_LABELS.get(body.filing_status, body.filing_status)}"
    )
    response.headers.update(batch_header(await batch.commit()))
    return await _year_out(db, row)


@router.get("/years/{year}/status-options", response_model=TaxStatusOptionsOut)
async def get_status_options(
    year: YearPath, db: AsyncSession = Depends(get_db)
) -> TaxStatusOptionsOut:
    """What each filing status would mean for this year (2026-09-23 spec §W8): whose rows
    count on the return and which bracket tables the engine would refuse the year without —
    read with the same `_return_people` and `_missing_for_status` the engine feed applies,
    so the Change… dialog states the server's rules rather than a client copy of them. One
    bracket query for every status.

    Each option also says whether the Dec 31 rule allows it (2026-12-07 filing-status spec
    §5), with the PATCH's own refusal sentence, and the payload says whether the year was a
    married one and on what evidence. The CURRENT status may be one the rule rules out
    (stored before the marriage date was entered): it is reported, never rejected."""
    row = await db.get(TaxYear, year)
    if row is None:
        raise HTTPException(status_code=404, detail=f"tax year {year} not found")
    roster = await load_people(db)
    married, basis, marriage_date = await _married_for_year(db, year, row.filing_status)
    by_status: dict[str, dict[str, list[Bracket]]] = {}
    for bracket in (
        await db.execute(
            select(TaxBracket).where(TaxBracket.year == year, TaxBracket.person_id.is_(None))
        )
    ).scalars():
        tables = by_status.setdefault(bracket.filing_status, {})
        tables.setdefault(bracket.jurisdiction, []).append((bracket.rate, bracket.threshold))
    options: list[TaxStatusOptionOut] = []
    # The card answers for the product year alone (its GET refuses any other), so only that
    # year's statuses move anybody's withholding on or off it.
    card_year = year == _current_tax_year()
    for status in FILING_STATUSES:
        missing = _missing_for_status(by_status.get(status, {}), status, year)
        reason = unavailable_reason(year, marriage_date, status)
        options.append(
            TaxStatusOptionOut(
                status=status,
                label=FILING_STATUS_LABELS[status],
                people=[
                    TaxPersonOut(id=person.id, name=person.name)
                    for person in _return_people(roster, status)
                ],
                tables_missing=missing,
                computable=not missing,
                withholding_people=[
                    TaxPersonOut(id=person.id, name=person.name)
                    for person in (_withholding_people(roster, status) if card_year else [])
                ],
                available=reason is None,
                unavailable_reason=reason,
            )
        )
    return TaxStatusOptionsOut(
        year=year,
        current=row.filing_status,
        options=options,
        married_at_year_end=married,
        married_basis=basis,
    )


@router.delete("/years/{year}", status_code=204)
async def delete_year(year: YearPath, db: AsyncSession = Depends(get_db)) -> Response:
    """Remove a tax year and everything under it — the exit for a typo'd year.

    Every write auto-creates its year (`_ensure_year`), so a mistyped 2103 would otherwise
    linger forever. Core DELETE, not an ORM cascade: all three child FKs (inputs, brackets,
    status figures) carry ondelete=CASCADE in Postgres and `TaxYear` declares no
    relationships, so one statement removes the whole year vertical (put_brackets'
    core-statement precedent). `tax_input_definitions` is
    year-independent seed data and is untouched. Deletion is not a tombstone either — any
    write path recreates the year, so empty-PUT-creates stays law. Re-import interplay: same
    sheet-wins posture as the PUTs — deleting an IMPORTED year is undone by the next workbook
    import, which recreates it from the sheet.
    """
    await _require_year(db, year)
    await db.execute(delete(TaxYear).where(TaxYear.year == year))
    await db.commit()
    return Response(status_code=204)


@router.get("/years/{year}/inputs", response_model=TaxInputsOut)
async def get_inputs(year: YearPath, db: AsyncSession = Depends(get_db)) -> TaxInputsOut:
    await _require_year(db, year)
    return await _inputs_payload(db, year)


async def _require_known_input_keys(db: AsyncSession, keys: Iterable[str]) -> None:
    """The definition table is the only place that knows which keys are seeded, so every
    endpoint that speaks the input vocabulary (PUT inputs, the what-if overrides) asks it
    the same question and reports an unknown key with the same sentence."""
    known = set((await db.execute(select(TaxInputDefinition.key))).scalars())
    unknown = sorted(set(keys) - known)
    if unknown:
        raise HTTPException(status_code=422, detail=f"unknown input key(s): {unknown}")


# ONE sentence behind two doors (2026-09-11 spec §1.5-1.6): the write door tells the user
# to edit the components, the what-if's override door tells them to override the components,
# because the remedy is the only thing that differs. Labels, not keys — every one of the
# named rows is a line the user can see on the form they are looking at.
#
# It has a singular, because one total has a single component (Gross Paycheck, from Annual
# Salary): "edit those instead" beside one named row reads like an instruction to go and
# find the rows the sentence did not name.
DERIVED_KEY_MESSAGE = (
    "{label} is computed from its components ({components}) — {remedy} those instead"
)
DERIVED_KEY_MESSAGE_ONE = (
    "{label} is computed from its component ({components}) — {remedy} that instead"
)
EDIT_REMEDY = "edit"
OVERRIDE_REMEDY = "override"


def _refuse_derived_key(key: str, remedy: str) -> None:
    """422 when `key` is one of the nine computed totals. Never a silent drop: a client that
    sends one has a stale idea of what it may write, and a 200 would look like it landed."""
    if is_derived_key(key):
        one = len(DERIVED_COMPONENTS[key]) == 1
        raise HTTPException(
            status_code=422,
            detail=(DERIVED_KEY_MESSAGE_ONE if one else DERIVED_KEY_MESSAGE).format(
                label=label_for(key, key), components=component_labels(key), remedy=remedy
            ),
        )


COUNT_MESSAGE = f"must be a whole number of checks between {MIN_INPUT_COUNT} and {MAX_INPUT_COUNT}"
PERCENT_MESSAGE = "must be a fraction between 0 and 1 (the form enters it as a percent)"


def _check_input_unit(key: str, value: Decimal) -> None:
    """The per-UNIT fence (2026-09-09 spec §2), over the already-quantized value.

    Money keys keep the column bound alone — every figure on a tax sheet is money and the
    engine has no opinion about its size. The two non-money keys DO have one: `pay_periods`
    counts the year's pay periods (a whole number; 53 is the most a weekly payroll can pay),
    and a percent key stores the FRACTION the engine multiplies by, so a
    stored 98 would have multiplied treasury dividends by ninety-eight. Same `values.{key}`
    vocabulary as the quantizer above, so a rejected input reads the same wherever it
    arrived.
    """
    unit = unit_for(key)
    if unit == COUNT:
        if value != value.to_integral_value() or not (MIN_INPUT_COUNT <= value <= MAX_INPUT_COUNT):
            raise HTTPException(status_code=422, detail=f"values.{key} {COUNT_MESSAGE}")
    elif unit == PERCENT and not (ZERO <= value <= Decimal("1")):
        raise HTTPException(status_code=422, detail=f"values.{key} {PERCENT_MESSAGE}")


def _validated_input_value(key: str, value: Decimal | None) -> Decimal | None:
    """One input value at the tax_inputs column scale, Numeric(14,4); null stays null.

    `+ ZERO` is tax_service._rate's trick: -0.00004 quantizes to Decimal("-0.0000"), and
    this session keeps the written object (expire_on_commit=False), so without the
    collapse the PUT echoes "-0.0000" where a later GET reads Postgres's plain "0.0000".

    The `values.` field prefix is the PUT's, kept verbatim for the what-if overrides too:
    one vocabulary means a bad input value is reported identically wherever it arrives.
    """
    if value is None:
        return None
    quantized = quantize_price(value, f"values.{key}", max_abs=MONEY_MAX_ABS_14_4) + ZERO
    _check_input_unit(key, quantized)
    return quantized


async def _resolve_input_rows(
    db: AsyncSession, body: TaxInputsIn
) -> tuple[dict[tuple[str, int | None], Decimal | None], list[Person]]:
    """The body's (key, person) slots, resolved, refused or quantized — and the roster.

    Everything that can say no says it HERE, before the caller writes anything: unknown
    keys, a computed total, a household key with a person on it, an unknown person, the
    same slot twice, a value outside its unit's range. The write path needs that
    (a 422 halfway through a bulk upsert would leave the year half-edited — the portfolio
    PATCH posture) and the PREVIEW needs the answers to be identical to the write's, or the
    form would preview a body the Save would reject.
    """
    submitted = [TaxInputRowIn(key=key, value=value) for key, value in body.values.items()]
    submitted += list(body.rows)
    await _require_known_input_keys(db, [row.key for row in submitted])

    definitions = {
        definition.key: definition
        for definition in (await db.execute(select(TaxInputDefinition))).scalars()
    }
    people = await load_people(db)
    known_people = {person.id for person in people}
    primary = primary_person(people)

    resolved: dict[tuple[str, int | None], Decimal | None] = {}
    for row in submitted:
        _refuse_derived_key(row.key, EDIT_REMEDY)
        definition = definitions[row.key]
        if not definition.is_per_person:
            if row.person_id is not None:
                raise HTTPException(
                    status_code=422,
                    detail=f"{row.key} is a household input — person_id must be null",
                )
            owner: int | None = None
        elif row.person_id is None:
            # Today's clients send no person at all; a per-person line with no owner is
            # the primary's, which is precisely what every stored row was before the
            # migration. On a roster-less database that is still NULL.
            owner = primary.id if primary is not None else None
        elif row.person_id not in known_people:
            raise HTTPException(
                status_code=422, detail=UNKNOWN_PERSON_MESSAGE.format(id=row.person_id)
            )
        else:
            owner = row.person_id
        slot = (row.key, owner)
        if slot in resolved:
            raise HTTPException(
                status_code=422, detail=f"{row.key} appears twice for the same person"
            )
        resolved[slot] = _validated_input_value(row.key, row.value)
    return resolved, people


def _stored_slot(
    existing: Mapping[tuple[str, int | None], object],
    key: str,
    owner: int | None,
    null_row_column: int | None,
) -> tuple[str, int | None]:
    """Which STORED slot a write to (key, owner) lands on — the adoption rule, in one place.

    A per-person row with person_id NULL is the pre-household spelling of the PRIMARY's
    slot, so the primary's line in a body ADOPTS it rather than inserting a second row the
    (year, key, person) unique key would rightly reject.

    Only the PRIMARY may, because every read path already attributes that row to them:
    letting a PARTNER write take it over would move a value out of the primary's column
    without the primary's line being touched, and a partner `null` would DELETE money the
    summary was counting as the primary's. A partner write of such a key therefore inserts
    its own row and leaves the NULL one alone.

    The PUT writes through this and the preview overlays through it, so the figure the form
    shows as the user types is the figure Save produces — 240000 REPLACING a legacy 120000
    rather than joining it, and a null emptying that line rather than uncovering it.
    """
    if (key, owner) in existing:
        return key, owner
    if owner is not None and owner == null_row_column and (key, None) in existing:
        return key, None
    return key, owner


@router.put("/years/{year}/inputs", response_model=TaxInputsOut)
async def put_inputs(
    year: YearPath,
    body: TaxInputsIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> TaxInputsOut:
    """Bulk upsert of the (key, person) slots in the body; a null value unsets one slot.

    Re-import interplay (Plan 2 forward note): the taxes import is sheet-wins within the
    years it covers, so edits made here to an imported year are clobbered by the next
    re-import — for the PRIMARY person's sheet-tracked keys only, since the importer's
    sweeps are scoped to the sheet's own vocabulary and to that one person.

    CHANGE-LOGGED since 2026-09-09: the Data-health card repairs a year's itemized total
    through this route (the §199A leftover, taxes spec 4h), and a repair that rewrites
    money has to be undoable like the zero-month delete beside it. The batch id rides the
    `X-Change-Batch` header rather than the body — `TaxInputsOut` is the GET's shape too,
    and the two payloads are pinned byte-for-byte.
    """
    resolved, people = await _resolve_input_rows(db, body)
    # Which column a legacy person_id-NULL row is ALREADY read as (`_stored_slot` adopts it).
    # `_owner_column` folds a per-person NULL onto columns[0], and `_return_people` only ever
    # truncates the roster, so under every filing status that column is people[0].
    null_row_column = people[0].id if people else None

    await _ensure_year(db, year)
    existing = {
        (row.key, row.person_id): row
        for row in (await db.execute(select(TaxInput).where(TaxInput.year == year))).scalars()
    }
    changed = 0
    for (key, owner), value in resolved.items():
        # POP, not get: one legacy row can only ever become ONE person's, and no slot is
        # resolved twice, so a row taken here is out of every later slot's reach.
        row = existing.pop(_stored_slot(existing, key, owner, null_row_column), None)
        if value is None:
            if row is not None:
                batch.record_delete(row)  # the image is needed BEFORE the delete
                await db.delete(row)  # null means "unset this line", not "store 0"
                changed += 1
        elif row is None:
            fresh = TaxInput(year=year, key=key, person_id=owner, value=value)
            db.add(fresh)
            await db.flush()  # the image needs the generated id
            batch.record_insert(fresh)
            changed += 1
        else:
            before = row_image(row)
            row.person_id = owner
            row.value = value
            # An unchanged pair records nothing (ChangeBatch.record's rule), so a re-save of
            # the same figures logs an empty batch and offers no Undo.
            batch.record_update(row, before)
            changed += 1
    batch.label = f"Saved {year} tax inputs — {changed} slot{'' if changed == 1 else 's'}"
    response.headers.update(batch_header(await batch.commit()))
    return await _inputs_payload(db, year)


@router.post("/years/{year}/inputs/preview", response_model=DerivedPreviewOut)
async def preview_inputs(
    year: YearPath, body: TaxInputsIn, db: AsyncSession = Depends(get_db)
) -> DerivedPreviewOut:
    """What the nine totals WOULD be for this body — no write, no batch, no log entry.

    The browser owns no formula (2026-09-11 spec, decision 2), so the form asks the server
    as the user types. The body is the PUT's, resolved through the PUT's own door, overlaid
    on the stored rows in memory — a null unsets a slot, exactly as saving it would — and
    run through the same assembly the GET serves, so the figure previewed is the figure that
    will be there after Save.
    """
    await _require_year(db, year)
    resolved, people = await _resolve_input_rows(db, body)
    filing_status = await _filing_status(db, year)
    # The GET's own columns (`_form_columns`, `_input_people` inside), so a spouse's computed
    # lines on a married-separate year move as the user types, and the household's totals
    # stay the return's.
    married, _basis, _date = await _married_for_year(db, year, filing_status)
    _shown, columns, return_columns = _form_columns(people, filing_status, married)
    # The PUT's own column, computed the PUT's way: a body line for the primary lands ON
    # their legacy NULL row, so the overlay below has to take that row out rather than stack
    # a second one beside it and preview the sum of both.
    null_row_column = people[0].id if people else None

    stored = list((await db.execute(select(TaxInput).where(TaxInput.year == year))).scalars())
    overlaid: dict[tuple[str, int | None], Decimal] = {
        (row.key, row.person_id): row.value for row in stored
    }
    for (key, owner), value in resolved.items():
        # Take out whichever slot the Save would rewrite, then put the body's value back
        # under the slot the Save would leave behind — for an adopted row, the primary's.
        overlaid.pop(_stored_slot(overlaid, key, owner, null_row_column), None)
        if value is not None:  # null means "unset this line", not "store 0"
            overlaid[(key, owner)] = value
    rows = [
        _InputRow(key=key, person_id=person_id, value=value)
        for (key, person_id), value in overlaid.items()
    ]

    # No figures, as on the GET this previews (`_inputs_payload`): no computed line reads one.
    views = _input_views(
        year, rows, columns, filing_status, figures={}, return_columns=return_columns
    )
    items: list[DerivedPreviewItemOut] = []
    for key in DERIVED_KEYS:
        per_person = key in PER_PERSON_DERIVED_KEYS
        for column in columns if per_person else [None]:
            items.append(
                DerivedPreviewItemOut(
                    key=key, person_id=column, value=views.derived(key, column, per_person)
                )
            )
    return DerivedPreviewOut(year=year, filing_status=filing_status, derived=items)


def _validated_table(name: str, table: list[BracketIn]) -> list[Bracket]:
    """One jurisdiction's replacement rows, as (rate, threshold) at column scale.

    An empty list is legal — it is a full replace with nothing, i.e. delete every row.
    """
    if len(table) > MAX_BRACKETS:
        raise HTTPException(
            status_code=422, detail=f"{name}: at most {MAX_BRACKETS} brackets per jurisdiction"
        )
    validated: list[Bracket] = []
    previous: Decimal | None = None
    for index, row in enumerate(table, start=1):
        field = f"jurisdictions.{name}[{index}]"
        # `+ ZERO` on both (tax_service._rate's collapse): a "-0.00004" rate / "-0.004"
        # threshold quantizes to a SIGNED zero, which renders "-0.0000"/"-0.00". Postgres
        # has no signed zero, so today the replaced rows are re-read clean anyway — this
        # keeps the written value itself out of the -0 vocabulary, like PUT inputs.
        rate = quantize_price(row.rate, f"{field}.rate") + ZERO
        if not 0 <= rate <= 1:
            # The Plan 1 mis-scale guard: a 37.43 meant as 37.43% must never reach a walk.
            raise HTTPException(status_code=422, detail=f"{field}.rate must be between 0 and 1")
        threshold = (
            quantize_money(row.threshold, f"{field}.threshold", max_abs=MONEY_MAX_ABS_12_2) + ZERO
        )
        if previous is None:
            if threshold != 0:
                raise HTTPException(
                    status_code=422, detail=f"{name}: the first bracket threshold must be 0"
                )
        elif threshold <= previous:
            raise HTTPException(
                status_code=422, detail=f"{name}: thresholds must be strictly ascending"
            )
        previous = threshold
        validated.append((rate, threshold))
    return validated


@router.get("/years/{year}/brackets", response_model=BracketsOut)
async def get_brackets(
    year: YearPath,
    filing_status: FilingStatusQuery = SINGLE,
    db: AsyncSession = Depends(get_db),
) -> BracketsOut:
    """One status's six tables. The default is 'single' rather than the YEAR's status on
    purpose: the editor renders status TABS and asks for the one it is showing, so the
    answer must depend on the request, not on a setting the user is mid-way through
    changing."""
    await _require_year(db, year)
    return await _brackets_payload(db, year, filing_status)


# The two per-person refusals (spec §2.4), quoted verbatim by the editor. " and ", not
# ", ": the tuple IS the sentence's list, so a third per-worker jurisdiction would rewrite
# the copy rather than leave it lying.
PER_WORKER_ONLY_MESSAGE = "{name}: per-person tables exist only for " + " and ".join(
    PER_WORKER_JURISDICTIONS
)
PERSON_OFF_RETURN_MESSAGE = "person {id} is not on a {status} return"


async def _validated_person(db: AsyncSession, body: BracketsIn) -> None:
    """Refuse a per-person body this API cannot honour, BEFORE anything is written.

    Three rules, and all of them are about meaning rather than shape: a per-RETURN
    threshold has no per-person reading at all (Medicare's additional tier is assessed on
    combined wages by statute), an id nobody on the roster has is a client bug, and a real
    person the body's status does not cover would be a row no engine feed ever loads —
    entered, stored, and silently inert.

    The last two are DIFFERENT sentences because they are different fixes: a stale id is
    for the developer console, while "not on a single return" tells the user to switch
    tabs. The unknown one is PUT inputs' own wording (`UNKNOWN_PERSON_MESSAGE`) — the same
    complaint about the same roster, made by the other editor on this page.
    """
    if body.person_id is None:
        return
    for name in body.jurisdictions:
        if name not in PER_WORKER_JURISDICTIONS:
            raise HTTPException(status_code=422, detail=PER_WORKER_ONLY_MESSAGE.format(name=name))
    people = await load_people(db)
    if body.person_id not in {person.id for person in people}:
        raise HTTPException(
            status_code=422, detail=UNKNOWN_PERSON_MESSAGE.format(id=body.person_id)
        )
    if body.person_id not in {person.id for person in _return_people(people, body.filing_status)}:
        raise HTTPException(
            status_code=422,
            detail=PERSON_OFF_RETURN_MESSAGE.format(id=body.person_id, status=body.filing_status),
        )


def _person_scope(person_id: int | None):
    """The WHERE term that pins a replace to ONE table: the default, or one person's.

    Both directions matter. Without it a default save would take every earner's own table
    with it, and a person's save would take the default — the full replace is per
    (year, jurisdiction, status, PERSON), never per (year, jurisdiction, status).
    """
    if person_id is None:
        return TaxBracket.person_id.is_(None)
    return TaxBracket.person_id == person_id


@router.put("/years/{year}/brackets", response_model=BracketsOut)
async def put_brackets(
    year: YearPath, body: BracketsIn, db: AsyncSession = Depends(get_db)
) -> BracketsOut:
    # Re-import interplay: same sheet-wins posture as PUT inputs — a SINGLE-status bracket
    # table edited here for an imported year is replaced by the next workbook import. The
    # married tables are invisible to the importer entirely.
    unknown = sorted(set(body.jurisdictions) - set(JURISDICTIONS))
    if unknown:
        raise HTTPException(status_code=422, detail=f"unknown jurisdiction(s): {unknown}")
    await _validated_person(db, body)
    # Validate every jurisdiction before touching any of them: a mixed body must write all
    # of its tables or none.
    validated = {name: _validated_table(name, table) for name, table in body.jurisdictions.items()}

    await _ensure_year(db, year)
    for name, table in validated.items():
        # Core DELETE rather than ORM deletes: the unit of work flushes INSERTs before
        # DELETEs, so replacing a table in place would trip the partial unique index on
        # (year, jurisdiction, filing_status[, person_id], bracket_index).
        await db.execute(
            delete(TaxBracket).where(
                TaxBracket.year == year,
                TaxBracket.jurisdiction == name,
                TaxBracket.filing_status == body.filing_status,
                _person_scope(body.person_id),
            )
        )
        for index, (rate, threshold) in enumerate(table, start=1):
            db.add(
                TaxBracket(
                    year=year,
                    jurisdiction=name,
                    filing_status=body.filing_status,
                    person_id=body.person_id,
                    bracket_index=index,  # 1-based array order, renumbered on every replace
                    rate=rate,
                    threshold=threshold,
                )
            )
    await db.commit()
    return await _brackets_payload(db, year, body.filing_status)


# The figures PUT's refusals beside the money bound (2026-12-07 filing-status spec §10.2), in
# the inputs PUT's vocabulary: an unknown key is named, a bad value is addressed by its field.
UNKNOWN_FIGURE_MESSAGE = "unknown figure key(s): {keys}"
NEGATIVE_FIGURE_MESSAGE = "figures.{key} must not be negative"


def _validated_figure(key: str, value: Decimal | None) -> Decimal | None:
    """One figure at the column scale, Numeric(14,4); null stays null (it deletes).

    `quantize_price` is the inputs PUT's own bound and rounding, so a figure is rounded or
    refused exactly as the input row it used to be; `+ ZERO` collapses a signed zero
    (`_validated_input_value` says why). A deduction or a credit is never negative, and the
    check runs AFTER rounding, so a value that rounds to zero is a zero.
    """
    if value is None:
        return None
    quantized = quantize_price(value, f"figures.{key}", max_abs=MONEY_MAX_ABS_14_4) + ZERO
    if quantized < 0:
        raise HTTPException(status_code=422, detail=NEGATIVE_FIGURE_MESSAGE.format(key=key))
    return quantized


@router.put("/years/{year}/figures", response_model=BracketsOut)
async def put_figures(
    year: YearPath,
    body: StatusFiguresIn,
    response: Response,
    db: AsyncSession = Depends(get_db),
    batch: ChangeBatch = Depends(change_batch),
) -> BracketsOut:
    """Upsert one status' deductions & credits (2026-12-07 filing-status spec §10.2). A null
    deletes a figure, and a key the body leaves out is untouched.

    Everything that can refuse runs BEFORE the first write, as in the inputs PUT: an unknown
    key, a negative value, a value past the money bound. The year is auto-created like every
    editor's (`_ensure_year`). CHANGE-LOGGED like the input rows these figures were until
    this batch, so a save offers Undo; an unchanged save records nothing and sends no batch
    header. Re-import interplay: a SINGLE figure of an imported year is the sheet's, so the
    next workbook import overwrites it (spec §13); other statuses' figures are invisible to
    the importer. Answers with the brackets payload for that status, which carries the card.
    """
    unknown = sorted(set(body.figures) - set(STATUS_FIGURE_KEYS))
    if unknown:
        raise HTTPException(status_code=422, detail=UNKNOWN_FIGURE_MESSAGE.format(keys=unknown))
    validated = {key: _validated_figure(key, value) for key, value in body.figures.items()}

    await _ensure_year(db, year)
    existing = {
        row.key: row
        for row in (
            await db.execute(
                select(TaxStatusFigure).where(
                    TaxStatusFigure.year == year,
                    TaxStatusFigure.filing_status == body.filing_status,
                )
            )
        ).scalars()
    }
    for key, value in validated.items():
        row = existing.get(key)
        if value is None:
            if row is not None:
                batch.record_delete(row)  # the image is needed BEFORE the delete
                await db.delete(row)
        elif row is None:
            fresh = TaxStatusFigure(
                year=year, filing_status=body.filing_status, key=key, value=value
            )
            db.add(fresh)
            await db.flush()  # the image needs the generated id
            batch.record_insert(fresh)
        else:
            before = row_image(row)
            row.value = value
            batch.record_update(row, before)  # an unchanged value records nothing
    label = FILING_STATUS_LABELS[body.filing_status]
    batch.label = f"Changed {year} {label} deductions & credits"
    response.headers.update(batch_header(await batch.commit()))
    return await _brackets_payload(db, year, body.filing_status)


async def _clone_figures(
    db: AsyncSession, source_year: int, year: int, target_status: str
) -> Literal["verbatim_ok", "review"] | None:
    """Copy the source year's SINGLE figures into (year, target_status), only when that
    target holds no figures at all (2026-12-07 filing-status spec §10.3). A partial set is
    the user's work in progress and a stored figure is never overwritten, so either way
    nothing is copied. Returns the card's review flag, or None when nothing was copied.

    `verbatim_ok` only for a year's own Single figures cloned into MFS, which equal Single's;
    `review` into MFJ (joint figures are normally twice Single's) and from any other year
    (those figures belong to that year)."""
    if await _status_figures(db, year, target_status):
        return None
    source = await _status_figures(db, source_year, SINGLE)
    if not source:
        return None
    db.add_all(
        TaxStatusFigure(year=year, filing_status=target_status, key=key, value=value)
        for key, value in source.items()
    )
    await db.flush()
    if source_year == year and target_status == MARRIED_SEPARATE:
        return "verbatim_ok"
    return "review"


@router.post("/years/{year}/clone-brackets-from/{source_year}", response_model=ClonedBracketsOut)
async def clone_brackets(
    year: YearPath,
    source_year: YearPath,
    target_status: FilingStatusQuery = SINGLE,
    db: AsyncSession = Depends(get_db),
) -> ClonedBracketsOut:
    """Seed a year+status from an existing year's SINGLE tables; then edited in place.

    The source is always 'single' — the helper's whole job is "start my married tables
    from my single ones", and the app ships no bracket values of its own (spec §2). The
    source year may be the target year: cloning 2026-single into 2026-married_joint is
    exactly the page's "Clone as MFJ" button, and the emptiness guard below is what keeps
    it from being a no-op or a duplicate.

    The source year's Single deductions & credits come across too, but only into a target
    status with none at all (2026-12-07 filing-status spec §10.3); `review_flags.figures`
    says whether any did and how far to trust them.
    """
    source_rows = list(
        (
            await db.execute(
                select(TaxBracket)
                .where(TaxBracket.year == source_year, TaxBracket.filing_status == SINGLE)
                .order_by(TaxBracket.jurisdiction, TaxBracket.bracket_index)
            )
        ).scalars()
    )
    if not source_rows:
        raise HTTPException(
            status_code=404, detail=f"no single-filer brackets to clone from {source_year}"
        )
    existing = (
        await db.execute(
            select(func.count())
            .select_from(TaxBracket)
            .where(TaxBracket.year == year, TaxBracket.filing_status == target_status)
        )
    ).scalar_one()
    if existing:
        # Never a silent merge: clear the target explicitly (PUT brackets with []) first.
        raise HTTPException(
            status_code=409,
            detail=f"tax year {year} already has {existing} {target_status} brackets",
        )

    await _ensure_year(db, year)
    for row in source_rows:
        db.add(
            TaxBracket(
                year=year,
                jurisdiction=row.jurisdiction,
                filing_status=target_status,
                # Person rows come across WITH their person (spec §2.3): a per-worker table
                # is a property of the job rather than of the return it is reported on, so
                # the copy is right — and a household that clones its single tables as MFJ
                # would otherwise silently lose every table it had entered per earner.
                person_id=row.person_id,
                bracket_index=row.bracket_index,
                rate=row.rate,
                threshold=row.threshold,
            )
        )
    # In the same transaction as the tables: a clone either lands whole or not at all.
    figures_flag = await _clone_figures(db, source_year, year, target_status)
    await db.commit()
    payload = await _brackets_payload(db, year, target_status)
    return ClonedBracketsOut(
        year=payload.year,
        filing_status=payload.filing_status,
        statuses_with_rows=payload.statuses_with_rows,
        jurisdictions=payload.jurisdictions,
        people=payload.people,
        per_person=payload.per_person,
        figures=payload.figures,
        married_at_year_end=payload.married_at_year_end,
        # The FIXED six-table classification, not "what happened to be in the source": the
        # flags describe which tables are status-SENSITIVE, which is a property of the tax
        # code rather than of this particular clone.
        review_flags=BracketReviewFlags(
            verbatim_ok=list(VERBATIM_OK_JURISDICTIONS),
            review=list(REVIEW_JURISDICTIONS),
            # The one flag that IS about this clone: which figures came across, if any.
            figures=figures_flag,
        ),
    )


def _money(value: Decimal | None) -> Decimal:
    """2dp with a PLAIN quantize — never money.py's bounded one (Task 1 review I3).

    Engine outputs are unbounded: two bound-legal inputs (|v| < 10^10) multiply into a
    ~10^20 state AGI, so a bounded quantizer would 422 a GET on data this very API
    accepted. The reachable maximum is ~10^21 (that product walked through 12 brackets),
    which still fits the 28-digit Decimal context at cents.

    `+ ZERO` mirrors tax_service._rate: a tiny negative (a state tax of -0.001 after
    exemption credits) quantizes to Decimal("-0.00"), which would serialize as "-0.00".
    """
    quantized = (ZERO if value is None else value).quantize(MONEY_QUANTUM, rounding=ROUND_HALF_UP)
    return quantized + ZERO


# The precision each input unit is SHOWN in (2026-09-23 spec §W10): a count is whole, a
# percent keeps the 4 dp of the fraction the engine multiplies by (0.9753 is 97.53 %), money
# is cents. `_money` quantized all three to cents, which printed 97.53 % as "$0.98".
UNIT_QUANTA = {COUNT: Decimal("1"), PERCENT: Decimal("0.0001")}


def _in_unit(value: Decimal, unit: str) -> Decimal:
    """One input value at its unit's precision — `_money`'s plain HALF_UP quantize and signed-
    zero collapse, never the bounded one (a what-if answers about any stored value)."""
    quantum = UNIT_QUANTA.get(unit)
    if quantum is None:
        return _money(value)
    return value.quantize(quantum, rounding=ROUND_HALF_UP) + ZERO


def _effective_rate(
    value: Decimal | None, jurisdiction: str, warnings: list[str]
) -> Decimal | None:
    """6dp effective rate, or None + a warning when the ratio is absurd.

    A near-zero denominator over a ~10^20 numerator reaches ~10^24, which quantize_pct
    cannot represent — degrade to null rather than 500 on stored data.
    """
    if value is None:
        return None
    if value.copy_abs() >= RATE_MAX_ABS:
        warnings.append(f"{jurisdiction} effective rate out of range")
        return None
    return quantize_pct(value)


def _income_out(result: JurisdictionResult, name: str, warnings: list[str]) -> IncomeTaxOut:
    return IncomeTaxOut(
        agi=_money(result.agi),
        taxable_income=_money(result.taxable_income),
        tax=_money(result.tax),
        effective_rate=_effective_rate(result.effective_rate, name, warnings),
    )


def _wage_out(
    result: JurisdictionResult,
    name: str,
    warnings: list[str],
    owners: Sequence[tuple[int | None, str | None]] = (),
) -> WageTaxOut:
    """One wage family's line, plus the earners behind it when the caller knows who they
    are (2026-09-11 spec §2.5).

    `owners` is the feed's `earner_people`, positional against the engine's bundles. A
    caller with no feed — and Medicare, whose result carries no lines — serves the empty
    list, which is the field's default and renders as today's single row.
    """
    return WageTaxOut(
        w2_income=_money(result.w2_income),
        taxable_wages=_money(result.taxable_wages),
        tax=_money(result.tax),
        effective_rate=_effective_rate(result.effective_rate, name, warnings),
        per_person=[
            PersonWageTaxOut(
                person_id=owner[0],
                name=owner[1],
                w2_income=_money(line.w2_income),
                taxable_wages=_money(line.taxable_wages),
                tax=_money(line.tax),
                effective_rate=_effective_rate(line.effective_rate, name, warnings),
                table="own" if line.own_table else "default",
            )
            for line, owner in zip_longest(
                result.per_person, owners[: len(result.per_person)], fillvalue=(None, None)
            )
        ],
    )


def _summary_out(breakdown: TaxBreakdown, feed: EngineFeed | None = None) -> TaxSummaryOut:
    warnings = list(breakdown.warnings)  # engine warnings first, serializer's appended after
    # The roster the engine's bundles belong to; empty without a feed, which is the only
    # state in which this module cannot say whose wages it just taxed.
    owners = () if feed is None else feed.earner_people
    federal = _income_out(breakdown.federal, "federal", warnings)
    state = _income_out(breakdown.state, "state", warnings)
    medicare = _wage_out(breakdown.medicare, "medicare", warnings)
    social_security = _wage_out(breakdown.social_security, "social_security", warnings, owners)
    disability = _wage_out(breakdown.disability, "disability", warnings, owners)
    gains = breakdown.capital_gains
    capital_gains = CapitalGainsTaxOut(
        taxable_income=_money(gains.taxable_income),
        gains_amount=_money(gains.gains_amount),
        tax=_money(gains.tax),
        effective_rate=_effective_rate(gains.effective_rate, "capital_gains", warnings),
    )
    niit_line = breakdown.niit
    niit = CapitalGainsTaxOut(
        taxable_income=_money(niit_line.taxable_income),
        gains_amount=_money(niit_line.gains_amount),
        tax=_money(niit_line.tax),
        effective_rate=_effective_rate(niit_line.effective_rate, "niit", warnings),
    )
    totals = TaxTotalsOut(
        gross_income=_money(breakdown.totals.gross_income),
        total_income=_money(breakdown.totals.total_income),
        total_tax=_money(breakdown.totals.total_tax),
        take_home=_money(breakdown.totals.take_home),
        effective_rate=_effective_rate(breakdown.totals.effective_rate, "totals", warnings),
    )
    return TaxSummaryOut(
        year=breakdown.year,
        filing_status=SINGLE if feed is None else feed.filing_status,
        federal=federal,
        state=state,
        medicare=medicare,
        social_security=social_security,
        disability=disability,
        capital_gains=capital_gains,
        niit=niit,
        totals=totals,
        warnings=warnings,
    )


def _missing_summary_out(feed: EngineFeed) -> TaxSummaryOut:
    """The refusal payload: the year, its status, the tables it is waiting for, and NO
    numbers at all. Computing this year against the tables that DO exist would walk a
    single filer's thresholds over two salaries and report the answer with a straight
    face — the one outcome the spec's risk table calls out by name."""
    return TaxSummaryOut(
        year=feed.year,
        filing_status=feed.filing_status,
        brackets_missing_for_status=feed.brackets_missing_for_status,
        warnings=[feed.warning()],
    )


@router.get("/years/{year}/summary", response_model=TaxSummaryOut)
async def get_summary(year: YearPath, db: AsyncSession = Depends(get_db)) -> TaxSummaryOut:
    await _require_year(db, year)
    feed = await _engine_feed(db, year)
    if not feed.computable:
        return _missing_summary_out(feed)
    return _summary_out(_breakdown_for(feed), feed)


@router.get("/summary", response_model=TaxSummariesOut)
async def get_all_summaries(db: AsyncSession = Depends(get_db)) -> TaxSummariesOut:
    """The trend feed: one summary per year that has at least one stored input. A stored
    `tax_inputs` row, that is: a year's per-status figures alone do not make it a data year.

    A year whose status has no tables is SKIPPED rather than served with null sections —
    `years` is consumed positionally by the chart builders — and named in `incomplete` so
    the page can offer the fix.
    """
    years = list((await db.execute(select(TaxYear.year).order_by(TaxYear.year))).scalars())
    # The roster is the one loop-invariant, so it is loaded once; the REST of `_engine_feed`
    # stays per-year on purpose — one resolver every caller shares is worth more than
    # batching a loop that is at most ~10 years long.
    people = await load_people(db)
    summaries: list[TaxSummaryOut] = []
    incomplete: list[IncompleteYearOut] = []
    for year in years:
        feed = await _engine_feed(db, year, people)
        # A year with no inputs computes an all-zero column — noise in a trend chart. The
        # STORED rows decide, never `feed.inputs`: the year's figures are merged into those
        # (2026-12-07 filing-status spec §8), so a year holding figures alone, as a clone
        # into a new year leaves it, would pass with a bogus total. Membership is anyone's
        # stored row, on the return or not — the rule overview's `available_years` applies
        # — so a year whose only rows are a spouse's, filed separately, still charts:
        # deliberately, since the year holds data even when the return it prices (the
        # primary's alone) carries none of it.
        if not feed.rows:
            continue
        if not feed.computable:
            incomplete.append(
                IncompleteYearOut(
                    year=year,
                    filing_status=feed.filing_status,
                    brackets_missing_for_status=feed.brackets_missing_for_status,
                )
            )
            continue
        summaries.append(_summary_out(_breakdown_for(feed), feed))
    return TaxSummariesOut(years=summaries, incomplete=incomplete)


# --- the filing-status comparison (2026-12-07 filing-status spec §11): one year priced under
# every status the household could file, from ONE set of reads. The rules live in
# `services/filing_comparison`; this router's share is the reads and the assembly. Every
# return goes through `_engine_feed_from_rows` — the Summary's own pure assembly — so a
# column and the Summary can only differ by the rows, tables and figures they were handed,
# and by the comparison's own rules, which the Summary lacks: the state line floored at zero
# on every return, and on MFS the deduction coupling and the 1,500 capital-loss clamp.


def _comparison_return(
    year: int,
    filing_status: str,
    people: list[Person],
    rows: Sequence[TaxInput | _InputRow],
    tables: dict[str, list[Bracket]],
    person_tables: dict[int, dict[str, list[Bracket]]],
    figures: Mapping[str, Decimal],
    owner: Person | None,
) -> filing_comparison.ReturnFeed:
    """One return of one scenario, assembled exactly as the Summary assembles a year filed
    under `filing_status` over `people` and `rows`. `owner` is whose return it is — None for
    the joint one, which is nobody's alone."""
    feed = _engine_feed_from_rows(
        year, filing_status, people, rows, tables, person_tables, figures=figures
    )
    return filing_comparison.ReturnFeed(
        person_id=None if owner is None else owner.id,
        name=None if owner is None else owner.name,
        inputs=feed.inputs,
        earners=feed.earners,
    )


def _comparison_scenarios(
    year: int,
    filing_status: str,
    married: bool,
    roster: list[Person],
    rows: Sequence[TaxInput | _InputRow],
    tables_by_status: Mapping[str, StatusTables],
    figures_by_status: Mapping[str, Mapping[str, Decimal]],
) -> list[filing_comparison.ScenarioFeed]:
    """Every column's returns, assembled (spec §11.2).

    MFJ and an unmarried year's Single are each ONE return, built by the Summary's own call
    over the whole roster and every row, so when the year is filed that way the column equals
    the Summary to the cent — except when the Summary's state line is negative, which the
    comparison floors at zero. That call's `_return_people` decides who is on the return: MFJ
    covers the whole roster, but the unmarried Single covers the PRIMARY alone, so a
    partner's per-person rows stay off it exactly as they stay off the Summary. The separate
    returns (MFS, and Single as a married year's reference) are one per roster person,
    primary first, each over `separate_rows`' share of the rows.

    Each column walks its own status' four status-sensitive tables, but payroll — the
    defaults AND every person's own tables — comes from the year's OWN status in every
    column, so a spouse without a table of their own walks the year-status default, never
    another person's schedule.
    """
    year_tables, year_person_tables = tables_by_status.get(filing_status, ({}, {}))
    plan = filing_comparison.SCENARIOS_MARRIED if married else filing_comparison.SCENARIOS_UNMARRIED
    scenarios: list[filing_comparison.ScenarioFeed] = []
    for status, role in plan:
        status_tables, _status_person_tables = tables_by_status.get(status, ({}, {}))
        tables = filing_comparison.scenario_tables(status_tables, year_tables)
        figures = figures_by_status.get(status, {})
        if status == MARRIED_JOINT or not married:
            owner = None if status == MARRIED_JOINT else next(iter(roster), None)
            returns = [
                _comparison_return(
                    year, status, roster, rows, tables, year_person_tables, figures, owner
                )
            ]
        else:
            people: list[Person | None] = list(roster) or [None]
            columns = [None if person is None else person.id for person in people]
            returns = [
                _comparison_return(
                    year,
                    status,
                    [] if person is None else [person],
                    own_rows,
                    tables,
                    year_person_tables,
                    figures,
                    person,
                )
                for person, own_rows in zip(
                    people, filing_comparison.separate_rows(rows, columns), strict=True
                )
            ]
        scenarios.append(
            filing_comparison.ScenarioFeed(
                filing_status=status,
                role=role,
                is_current=status == filing_status,
                returns=returns,
                tables=tables,
                figures=figures,
            )
        )
    return scenarios


def _comparison_lines_out(lines: filing_comparison.Lines) -> ComparisonLinesOut:
    return ComparisonLinesOut(
        federal=lines.federal,
        capital_gains=lines.capital_gains,
        niit=lines.niit,
        state=lines.state,
        medicare=lines.medicare,
        social_security=lines.social_security,
        disability=lines.disability,
    )


def _comparison_return_out(result: filing_comparison.ReturnResult) -> ComparisonReturnOut:
    return ComparisonReturnOut(
        person_id=result.person_id,
        name=result.name,
        total_tax=result.total_tax,
        lines=_comparison_lines_out(result.lines),
        agi=result.agi,
        deduction_method=result.deduction_method,
        deduction_amount=result.deduction_amount,
    )


def _comparison_scenario_out(scenario: filing_comparison.ScenarioResult) -> ComparisonScenarioOut:
    return ComparisonScenarioOut(
        filing_status=scenario.filing_status,
        label=FILING_STATUS_LABELS[scenario.filing_status],
        role=scenario.role,
        is_current=scenario.is_current,
        tables_missing=scenario.tables_missing,
        figures_missing=scenario.figures_missing,
        computable=scenario.computable,
        comparable=scenario.comparable,
        total_tax=scenario.total_tax,
        difference=scenario.difference,
        lines=None if scenario.lines is None else _comparison_lines_out(scenario.lines),
        deduction_rule=scenario.deduction_rule,
        returns=[_comparison_return_out(result) for result in scenario.returns],
        notes=scenario.notes,
        warnings=scenario.warnings,
    )


@router.get("/years/{year}/filing-comparison", response_model=FilingComparisonOut)
async def get_filing_comparison(
    year: YearPath, db: AsyncSession = Depends(get_db)
) -> FilingComparisonOut:
    """The year priced under every status the household could file (2026-12-07
    filing-status spec §11).

    A pure read: six reads at most — the year, the marriage date, the roster, the rows,
    every status' tables, every status' figures — and up to seven engine runs for a couple
    (MFJ 1, MFS 4, Single 2); 1 + 3·max(n, 1) for a roster of n, since a year with no roster
    still files one return per column (an unmarried year runs one). An unknown year is the
    Summary's 404; nothing STORED ever refuses, and a gap is reported in the column it
    affects.
    """
    # ONE read of the year row: the 404 and the status both come from it, where
    # `_require_year` then `_filing_status` would read it twice.
    filing_status = (await _require_year(db, year)).filing_status
    married, basis, marriage_date = await _married_for_year(db, year, filing_status)
    roster = await load_people(db)
    rows = list((await db.execute(select(TaxInput).where(TaxInput.year == year))).scalars())
    tables_by_status = await _engine_tables_by_status(db, year)
    figures_by_status = await _figures_by_status(db, year)
    scenarios = _comparison_scenarios(
        year, filing_status, married, roster, rows, tables_by_status, figures_by_status
    )
    comparison = filing_comparison.compare(year, scenarios, married=married)
    year_tables, _year_person_tables = tables_by_status.get(filing_status, ({}, {}))
    return FilingComparisonOut(
        year=year,
        filing_status=filing_status,
        married_at_year_end=married,
        married_basis=basis,
        marriage_date=marriage_date,
        recommended=comparison.recommended,
        payroll_tables_missing=filing_comparison.payroll_tables_missing(year_tables),
        scenarios=[_comparison_scenario_out(scenario) for scenario in comparison.scenarios],
    )


# --- the "Will I owe?" tracker (2026-08-21 spec §4): the engine's liability for the year
# against an all-in withholding ESTIMATE built from stored profiles, grants and prices.
#
# Nothing here is stored, and every input is a soft link that can break: the employer ticker,
# a bar behind a vest date, a grant row `_validated_grant` would refuse, a profile the paycheck
# writers would refuse. Each of those degrades to an exclusion plus a warning naming it — the
# GET-never-rejects law, which binds harder here than on the summary because this payload is
# assembled from four tables the taxes editors do not own.

NON_CURRENT_YEAR_MESSAGE = "withholding tracking is only meaningful for the current year"
# The ROOT CAUSE, kept separate from the two symptom warnings below: with no ticker every vest
# is unpriceable at once, and the per-date/no-quote lines would only restate this one. Same
# call comp.py's vest calendar makes, in the same words (Task 6 review).
NO_TICKER_WARNING = "no ESPP/employer ticker configured — vests are excluded from the estimate"
NO_QUOTE_WARNING = "no current employer price — future vests are excluded from the projection"
# The IRS prior-year safe harbor for high earners; "all-in" here, where the real rule is
# per-jurisdiction (the card's copy says so). The 110% tier applies ONLY above the
# statutory prior-year AGI gate — 150000, halved filing separately (audit §3.2: the
# multiplier shipped, the gate never did).
SAFE_HARBOR_MULTIPLIER = Decimal("1.10")
SAFE_HARBOR_BASE_MULTIPLIER = Decimal("1.00")
SAFE_HARBOR_AGI_GATE = Decimal("150000")
SAFE_HARBOR_AGI_GATE_MFS = Decimal("75000")
# The OTHER statutory leg (6654(d)(1)(B)(i)): 90% of the CURRENT year's liability. The
# harbor is the LESSER of the two legs; either stands alone when its sibling is missing.
SAFE_HARBOR_CURRENT_MULTIPLIER = Decimal("0.90")
SAFE_HARBOR_UNAVAILABLE = (
    "prior year {year} has no computed tax — the prior-year safe-harbor leg is unavailable"
)
SAFE_HARBOR_NOT_COMPUTABLE = (
    "prior year {year} cannot be computed under its filing status — the prior-year "
    "safe-harbor leg is unavailable"
)
# The three tables the marginal-FICA walks read. Named separately from the engine's own
# jurisdiction sweep because an empty one is silent HERE: the summary would show a 0 medicare
# line, but this card would show a 0 vest-FICA leg with nothing to explain it.
FICA_JURISDICTIONS = ("medicare", "social_security", "disability")
# The two W-2 keys that make up an earner's wage base (`earner_from_inputs`'s own pair), and
# the two tracker-only keys the partner's withholding is entered under (2026-08-26 spec §5.6
# — real inputs, deliberately never in the engine's key set).
WAGE_KEYS = ("latest_w2_income", "other_w2_income")
PARTNER_FED_WITHHOLDING_KEY = "w2_fed_withholding"
PARTNER_STATE_WITHHOLDING_KEY = "w2_state_withholding"
# The bonus leg (2026-09-09 audit item 4c): the year's bonus wages, and the tracker-only
# actual that replaces the modelled 22% / 6.6% / marginal FICA when it is entered. Both are
# read off `feed.inputs` — the SAME assembled dict the liability was computed on — so a
# per-person row belonging to somebody this year's return does not cover is already gone.
# Both are the PRIMARY's alone. The service stacks the bonus leg's marginal FICA on the
# primary's wage base and prices it at their supplemental tier, and in the partner's ENTERED
# mode their withholding is already counted from their own two tracker keys — so a partner's
# bonus summed in here would be taxed on the wrong wage base and then counted twice.
BONUS_KEY = "w2_bonuses"
BONUS_WITHHOLDING_KEY = "w2_bonus_withholding"
# ESPP ordinary income: W-2 income-tax wages, not Medicare wages (2026-09-23 spec §W6).
ESPP_ORDINARY_KEY = "w2_espp_sale_component"
# California's own gate (R&TC 19136 / FTB 5805): a taxpayer whose CURRENT-year California
# AGI reaches $1,000,000 cannot use the prior-year leg at all and must reach 90% of this
# year's tax. Federal has no such ceiling — which is exactly why the two harbors are
# computed separately rather than one figure being called "the safe harbor".
CA_HARBOR_AGI_CEILING = Decimal("1000000")


def _wage_base(values: dict[str, Decimal]) -> Decimal:
    return sum((values.get(key, ZERO) for key in WAGE_KEYS), ZERO)


def _primary_share(
    inputs: dict[str, Decimal], partner_values: dict[str, Decimal], key: str
) -> Decimal | None:
    """The PRIMARY's own value of a per-person key: the return's total minus the partner's.

    By SUBTRACTION, like `primary_wage_base` and for the same reason — a household-owned
    (NULL) row from before the person migration, or a stray third bucket, lands on the
    primary's side rather than disappearing, and the two halves always add back to the
    figure the engine taxed.

    None means "the primary has nothing stored for this key": either nobody does, or every
    stored dollar of it is the partner's. Both are silences, and a computed 0 would read as
    an entered zero — which for `w2_bonus_withholding` would replace the modelled leg with
    a confident "nothing was withheld".
    """
    total = inputs.get(key)
    if total is None:
        return None
    partner = partner_values.get(key)
    if partner is not None and total == partner:
        return None
    return total - (partner or ZERO)


def _harbor(
    prior: dict | None, current_threshold: Decimal | None, projected: Decimal
) -> SafeHarborOut | None:
    """The LESSER of the two statutory legs, judged against `projected` withholding.

    One helper for four harbors — the combined one and the two per-jurisdiction ones — so
    the lesser-of rule, the "either leg stands alone" rule and the `met` comparison cannot
    drift between the card's headline and its tiles. Neither leg -> no harbor at all.
    """
    legs = [leg for leg in ((prior or {}).get("threshold"), current_threshold) if leg is not None]
    if not legs:
        return None
    effective = min(legs)
    return SafeHarborOut(
        **(prior or {}),
        current_year_threshold=current_threshold,
        effective_threshold=effective,
        # Judged on the DISPLAYED figures (paycheck.py's negative-net posture), so the badge
        # can never contradict the numbers rendered next to it.
        met=projected >= effective,
    )


def _prior_leg(
    prior_leg: dict | None, tax: Decimal | None, multiplier: Decimal | None
) -> dict | None:
    """The combined prior-year leg re-based on ONE jurisdiction's prior tax.

    The reference year, its AGI, its status and the multiplier the statutory gate selected
    are the RETURN's, not the jurisdiction's — one return, one gate — so only the tax and
    the threshold move. A jurisdiction whose prior tax is zero or negative has no leg, the
    same vacuous-comparison rule the combined figure applies, and silently: the combined
    warning already named the year, and "your prior California tax was zero" is a fact
    about the reference return the card can show rather than complain about.
    """
    if prior_leg is None or tax is None or multiplier is None or tax <= ZERO:
        return None
    return {**prior_leg, "prior_total_tax": tax, "threshold": _money(tax * multiplier)}


# The reconciliation's own notes (2026-09-23 spec §W3): what a missing stored limit or a
# missing ticker leaves unanswered. The service adds the never-reconciled sentence itself.
LIMIT_401K_MISSING_NOTE = (
    "No {year} 401(k) elective limit is stored, so the 401(k) projection is not capped — "
    "enter it in Settings › Planning › Contribution limits"
)
LIMIT_HSA_MISSING_NOTE = (
    "No {year} HSA {tier} limit is stored, so the HSA projection is not capped — enter it in "
    "Settings › Planning › Contribution limits"
)
NO_TICKER_RECONCILE_NOTE = "RSU income is not reconciled: no employer ticker is configured"
NO_GRANTS_RECONCILE_NOTE = (
    "RSU income is not reconciled: no RSU grants are recorded — add them on Comp to project "
    "this year's vests"
)
NO_LOTS_RECONCILE_NOTE = (
    "ESPP income is not reconciled: no ESPP lots are recorded — add them on the ESPP page"
)
UNPRICED_LOT_NOTE = (
    "The ESPP lot bought on {bought} is marked sold on {sold} without a sale price, so it is "
    "left out of the ESPP row"
)


SEVERAL_PARTNERS_NOTE = (
    "Paycheck inputs are reconciled for the primary and one partner; this return covers more "
    "people than that"
)
HSA_TIER_WORDS = {"self": "self-only", "family": "family"}


def _in_force_today(profiles: list[PaycheckProfile], today: date) -> PaycheckProfile:
    """The profile in force today, else the earliest (a job that has not started yet) —
    whose HSA coverage and employer deposit the HSA cap is judged on."""
    current = [profile for profile in profiles if profile.effective_date <= today]
    return current[-1] if current else min(profiles, key=lambda profile: profile.effective_date)


async def _reconciliation(
    db: AsyncSession,
    feed: EngineFeed,
    today: date,
    *,
    estimated: withholding_calc.WithholdingEstimate,
    primary_profiles: list[PaycheckProfile],
    partner_ids: list[int],
    partner_profiles: list[PaycheckProfile],
    ticker: str | None,
    has_grants: bool,
    vests_complete: bool,
    future_vests: list[withholding_calc.VestTuple],
    bar_days: list[date],
    bar_closes: list[Decimal],
    latest_price: Decimal | None,
    liability_total: Decimal,
    withheld_projected: Decimal,
) -> ReconciliationOut:
    """Your typed inputs against Paycheck, Comp and ESPP (2026-09-23 spec §W3): the facts are
    gathered here — the year's stored limits, the sold ESPP lots, each leg's counted-check
    grid already in `estimated` — and the rows, prices and flags are the pure service's. Up to
    four small reads (the year's limits, whether any ESPP lot exists, the lots sold this year
    and — only when there are some — the plan's discount); every overlay is an in-memory engine
    run over the feed's own rows."""
    year = feed.year
    limits = await _limits_for(db, year)
    elective_limit = limits.get(LIMIT_401K_ELECTIVE)
    notes: list[str] = []

    def paycheck_facts(
        profiles: list[PaycheckProfile],
        *,
        checks: int,
        first_check: date | None,
        gross: Decimal,
        trad: Decimal,
        roth: Decimal,
        hsa: Decimal,
    ) -> PaycheckFacts:
        # 402(g) stops the deferrals and the traditional share of the limit is what payroll
        # takes; the HSA's room is the limit for the coverage in force less the employer's
        # deposit (the Paycheck pace's own rule). No stored limit → uncapped, and said so.
        trad_capped, trad_cap = cap_401k(trad, roth, elective_limit)
        note = LIMIT_401K_MISSING_NOTE.format(year=year)
        if elective_limit is None and trad + roth > ZERO and note not in notes:
            notes.append(note)
        profile = _in_force_today(profiles, today)
        limit_key = HSA_LIMIT_KEY_BY_COVERAGE.get(profile.hsa_coverage)
        hsa_limit = None if limit_key is None else limits.get(limit_key)
        note = LIMIT_HSA_MISSING_NOTE.format(
            year=year, tier=HSA_TIER_WORDS.get(profile.hsa_coverage, profile.hsa_coverage)
        )
        if limit_key is not None and hsa_limit is None and hsa > ZERO and note not in notes:
            notes.append(note)
        deposit = employer_hsa(profile, profile.hsa_coverage)
        hsa_capped, hsa_cap = cap_hsa(hsa, hsa_limit, deposit)
        return PaycheckFacts(
            checks=checks,
            first_check=first_check,
            gross=gross,
            trad_401k=trad_capped,
            hsa=hsa_capped,
            trad_capped_at=trad_cap,
            hsa_capped_at=hsa_cap,
        )

    primary_paycheck = (
        paycheck_facts(
            primary_profiles,
            checks=estimated.checks_total,
            first_check=estimated.salary_first_check,
            gross=estimated.salary_gross_projected,
            trad=estimated.salary_trad_401k_projected,
            roth=estimated.salary_roth_401k_projected,
            hsa=estimated.salary_hsa_projected,
        )
        if primary_profiles
        else None
    )
    # The partner leg is ONE simulation over every partner's profiles; it belongs to a person
    # only when the return covers exactly one partner.
    partner_paycheck = (
        paycheck_facts(
            partner_profiles,
            checks=estimated.partner_checks_total,
            first_check=estimated.partner_first_check,
            gross=estimated.partner_gross_projected,
            trad=estimated.partner_trad_401k_projected,
            roth=estimated.partner_roth_401k_projected,
            hsa=estimated.partner_hsa_projected,
        )
        if partner_profiles and len(partner_ids) == 1
        else None
    )
    if len(partner_ids) > 1:
        notes.append(SEVERAL_PARTNERS_NOTE)

    names = {person.id: person.name for person in feed.roster}
    # Whose profiles exist at all: with several partners on one return their shared leg gives
    # none of them a grid, and only a person with NO profile is told they have none.
    profiled = {profile.person_id for profile in partner_profiles}
    people: list[PersonFacts] = [
        PersonFacts(
            person_id=column,
            name=None if column is None else names.get(column),
            bucket=feed.person_inputs.get(column, {}),
            paycheck=primary_paycheck if column == feed.primary_column else partner_paycheck,
            has_profile=(
                bool(primary_profiles) if column == feed.primary_column else column in profiled
            ),
        )
        for column in (list(feed.person_inputs) or [None])
    ]

    # RSU income: the card's own vest figures. With no ticker every vest was left out, and with
    # no grants there is nothing to project from — either way the projection is "unknown", not
    # 0: no row, and a note says why (the no-grants one only when an RSU figure is typed —
    # otherwise there is nothing to reconcile at all).
    primary_bucket = feed.person_inputs.get(feed.primary_column, {})
    rsu: RsuFacts | None
    if not has_grants:
        rsu = None
        if primary_bucket.get(RSU_KEY, ZERO) != ZERO:
            notes.append(NO_GRANTS_RECONCILE_NOTE)
    elif ticker is None:
        rsu = None
        notes.append(NO_TICKER_RECONCILE_NOTE)
    else:
        future_income = _money(
            sum((Decimal(shares) * price for _day, shares, price in future_vests), ZERO)
        )
        # The flag's reference (§W3, stateless): the not-yet-vested vests — the SAME set the
        # card priced — at the newest close on or before the 1st of this month, the latest
        # quote when no such close is stored. A quote move inside the month cannot reach it.
        reference_day = today.replace(day=1)
        index = bisect_right(bar_days, reference_day) - 1
        reference_price, reference_date = (
            (bar_closes[index], bar_days[index]) if index >= 0 else (latest_price, None)
        )
        reference_future = (
            None
            if reference_price is None
            else sum((Decimal(shares) * reference_price for _d, shares, _p in future_vests), ZERO)
        )
        rsu = RsuFacts(
            projected=_money(estimated.vest_income_projected),
            future_income=future_income,
            reference_projected=(
                None if reference_future is None else estimated.vest_income_ytd + reference_future
            ),
            reference_future=reference_future,
            reference_price=reference_price,
            reference_date=reference_date,
            complete=vests_complete,
        )

    # ESPP sale income: the lots SOLD this year, decomposed exactly as the what-if decomposes
    # a sale (after §W5's cap), each dated on its own sale day. No lots recorded at all is
    # "unknown", like no grants: no row, and a note when ESPP income is typed.
    has_lots = (await db.execute(select(EsppLot.id).limit(1))).first() is not None
    sold = list(
        (
            await db.execute(
                select(EsppLot)
                .where(
                    EsppLot.sold_date >= date(year, 1, 1), EsppLot.sold_date <= date(year, 12, 31)
                )
                .order_by(EsppLot.sold_date, EsppLot.id)
            )
        ).scalars()
    )
    ordinary = long_term = short_term = ZERO
    if sold:
        discount = await read_espp_discount(db)
        offerings, closes = await _qualifying_inputs(db, await read_employer_ticker(db))
        for lot in sold:
            if lot.sold_price is None:
                # Only the API pairs a sale date with a price (the column is nullable): a
                # hand-edited lot costs its own contribution, never the whole GET (review
                # finding 6).
                notes.append(
                    UNPRICED_LOT_NOTE.format(
                        bought=long_day(lot.purchase_date), sold=long_day(lot.sold_date)
                    )
                )
                continue
            detail = decompose_espp(
                lot_id=lot.id,
                purchase_date=lot.purchase_date,
                qualifying_date=_policy_qualifying_date(lot, offerings, closes),
                shares=lot.shares,
                subscription_price=lot.subscription_price,
                purchase_fmv=lot.purchase_fmv,
                purchase_price=lot.purchase_price,
                sale_price=lot.sold_price,
                sale_date=lot.sold_date,
                discount=discount,
            )
            ordinary += detail.ordinary_income
            if detail.term == "long":
                long_term += detail.capital_gain
            else:
                short_term += detail.capital_gain
    espp: EsppFacts | None = EsppFacts(
        ordinary=ordinary, long_term=long_term, short_term=short_term, lots=len(sold)
    )
    if not has_lots:
        espp = None
        typed_espp = [
            primary_bucket.get(ESPP_ORDINARY_KEY),
            feed.inputs.get(ESPP_LONG_KEY),
            feed.inputs.get(ESPP_SHORT_KEY),
        ]
        if any(value is not None and value != ZERO for value in typed_espp):
            notes.append(NO_LOTS_RECONCILE_NOTE)

    return reconcile(
        people=people,
        primary_id=feed.primary_column,
        rsu=rsu,
        espp=espp,
        household=feed.inputs,
        liability=liability_total,
        withheld_projected=withheld_projected,
        price=_overlay_pricer(feed),
        notes=notes,
    )


def _overlay_pricer(
    feed: EngineFeed,
) -> Callable[[Sequence[tuple[str, int | None, Decimal]]], Decimal]:
    """The year's liability at cents with (key, person, value) replacements laid over the
    feed's stored rows — by the inputs PREVIEW's own adoption rule (`_stored_slot`), so a
    reconciliation row prices exactly what saving that projection would produce. Pure: the
    rows, roster and tables are the feed's; every call is one engine run."""
    null_row_column = feed.roster[0].id if feed.roster else None
    base = {(row.key, row.person_id): row.value for row in feed.rows}

    def price(overlays: Sequence[tuple[str, int | None, Decimal]]) -> Decimal:
        overlaid = dict(base)
        for key, owner, value in overlays:
            # Components only: the engine rebuilds every computed total from its components, so
            # an overlay on one would be recomputed away and price nothing — a programming
            # error, never a "no effect" (code-quality suggestion).
            assert not is_derived_key(key), key
            overlaid.pop(_stored_slot(overlaid, key, owner, null_row_column), None)
            overlaid[(key, owner)] = value
        rows = [
            _InputRow(key=key, person_id=person_id, value=value)
            for (key, person_id), value in overlaid.items()
        ]
        overlay_feed = _engine_feed_from_rows(
            feed.year,
            feed.filing_status,
            feed.roster,
            rows,
            feed.tables,
            feed.person_tables,
            figures=feed.figures,
        )
        return _money(_breakdown_for(overlay_feed).totals.total_tax)

    return price


async def withholding_estimate(
    db: AsyncSession, year: int, today: date, *, reconcile: bool = False
) -> WithholdingOut:
    """The withholding tracker's whole computation for ONE year as of `today`, callable from
    OTHER routers as well as this one — the calendar prices its estimated-tax deadlines
    with it rather than re-deriving the safe harbor (2026-09-03 calendar spec §6). Raises
    this router's own 404 when the year has no row; `today` is a PARAMETER, so a caller
    pricing two years reads the clock once.

    `reconcile` adds the typed-inputs-vs-records strip (2026-09-23 spec §W3) — about ten more
    engine runs and up to four small reads (`_reconciliation` names them), so only the GET asks
    for it; the calendar's internal reads keep the default and never pay for it.
    """
    await _require_year(db, year)

    feed = await _engine_feed(db, year)
    tables = feed.tables
    liability = _breakdown_for(feed) if feed.computable else None
    warnings: list[str] = []
    if not feed.computable:
        warnings.append(feed.warning())
    warnings += [
        JURISDICTION_WARN_MISSING.format(j=name, year=year)
        for name in FICA_JURISDICTIONS
        if not tables.get(name)
    ]

    # --- the partner leg (2026-08-26 spec §5.6). The partner has no paycheck profile in this
    # batch, so their side is ENTERED, not simulated: wages from their own W-2 rows,
    # withholding from the two tracker-only keys. The people are the ones `_engine_feed`
    # already put on THIS return (`_return_people`) — so on an MFS year, whose return covers
    # one spouse, there is no partner leg at all, exactly as the liability above has no
    # partner wages in it. Every other non-primary person on a joint return folds into one
    # "partner": the design ships a household of two, and a third person's wages still belong
    # on the withheld side rather than nowhere.
    # The roster the feed was assembled with — one read for the whole card, and the same
    # people the liability above was computed over.
    people = feed.roster
    partner_ids = [
        person.id
        for person in _withholding_people(people, feed.filing_status)
        if not person.is_primary
    ]
    # `feed.person_inputs`, not a second query and not a second bucketing: the partner's
    # wage base has to be the figure the engine taxed, and since 2026-09-11 that figure is
    # COMPUTED — `latest_w2_income + other_w2_income` as materialized from the partner's own
    # salary, checks and W-2 component rows, which no re-read of the raw rows could produce.
    buckets = feed.person_inputs
    partner_values: dict[str, Decimal] = {}
    for person_id in partner_ids:
        for key, value in buckets.get(person_id, {}).items():
            partner_values[key] = partner_values.get(key, ZERO) + value
    partner_wage_base = _wage_base(partner_values)
    # By SUBTRACTION, not by looking the primary up: household-owned (NULL) W-2 rows from
    # before the person migration, or a stray third bucket, then still land on the simulated
    # side instead of disappearing — and the two halves always add back to the figure the
    # engine taxed.
    primary_wage_base = _wage_base(feed.inputs) - partner_wage_base
    has_partner = bool(partner_ids)
    # The additional-Medicare gap compares MEDICARE wages (2026-09-23 spec §W6): ESPP ordinary
    # income is W-2 income but not Medicare wages, so each side's own ESPP component comes out
    # — the primary's by subtraction, like their wage base. (The spec names the primary; a
    # partner's is the same rule, and a no-op for a household whose equity is all the
    # primary's.) The W-2 figures published below keep it: they are W-2 wages.
    partner_espp = partner_values.get(ESPP_ORDINARY_KEY, ZERO)
    primary_espp = feed.inputs.get(ESPP_ORDINARY_KEY, ZERO) - partner_espp
    partner_fed = partner_values.get(PARTNER_FED_WITHHOLDING_KEY) if has_partner else None
    partner_state = partner_values.get(PARTNER_STATE_WITHHOLDING_KEY) if has_partner else None

    # Profiles: the stored-data fence, mirroring paycheck.py's breakdown guard — same rule,
    # same words (PAY_PERIODS_MESSAGE), read from the other end. BOTH bounds bind here, where
    # paycheck.py's own read fences only the floor: `check_dates` builds one date — and one
    # `breakdown` call — PER CHECK, so a hand-written 10^9 periods is not a slow answer, it is
    # no answer at all. An excluded profile is dropped, never defaulted to 24: inventing a
    # cadence would put a made-up salary figure next to a real liability.
    profiles: list[PaycheckProfile] = []
    for profile in (
        await db.execute(select(PaycheckProfile).order_by(PaycheckProfile.effective_date))
    ).scalars():
        if not MIN_PAY_PERIODS <= profile.pay_periods_per_year <= MAX_PAY_PERIODS:
            warnings.append(
                f"paycheck profile effective {profile.effective_date} excluded: "
                f"{PAY_PERIODS_MESSAGE}"
            )
            continue
        profiles.append(profile)

    names = {person.id: person.name for person in people}
    partner_name = names.get(partner_ids[0]) if len(partner_ids) == 1 else None

    # Whose paycheck is whose (2026-08-27 spec §4.2). Before the person migration every
    # profile was the primary's and this route fed them all to one leg; with per-person
    # profiles that would price the primary's checks off the partner's salary.
    #
    # THREE ways, not a subtraction (the wage bases above can subtract because
    # `_assemble_inputs` has already dropped off-return people; nothing has filtered these
    # rows): a partner on this return simulates, the primary — including the NULL
    # person_id that is the pre-household spelling of "the primary", and everything when
    # the roster has no primary at all — feeds the existing leg, and a person this year's
    # return does NOT cover (the MFS spouse) is dropped in the same silence their W-2 rows
    # are.
    primary = primary_person(people)
    primary_profiles: list[PaycheckProfile] = []
    partner_profiles: list[PaycheckProfile] = []
    for profile in profiles:
        owner = getattr(profile, "person_id", None)
        if owner is not None and owner in partner_ids:
            partner_profiles.append(profile)
        elif owner is None or primary is None or owner == primary.id:
            primary_profiles.append(profile)

    # Vests: past ones are worth the prior trading day's close — the employer's taxable FMV
    # (2026-12-06 spec §2.5) — future ones ride the latest quote. comp.py's vest calendar makes
    # the same calls with the same company vest-date exceptions, and shares the helpers so the
    # two pages cannot date or price a vest differently.
    ticker, latest_price, _quoted_at = await _espp_quote(db)
    bar_days, bar_closes = await _employer_bars(db, ticker)
    exceptions = await load_vest_exceptions(db)
    grants = list(
        (
            await db.execute(select(RsuGrant).order_by(RsuGrant.first_vest_date, RsuGrant.id))
        ).scalars()
    )
    past_vests: list[withholding_calc.VestTuple] = []
    future_vests: list[withholding_calc.VestTuple] = []
    unpriced: set[date] = set()
    missing_quote = False
    for grant in grants:
        try:
            vest_events = rsu_vesting.schedule(grant, exceptions)
        except (ValueError, OverflowError) as exc:
            # A hand-edited row only — the writer enforces rsu_vesting's precondition. Name it
            # and drop it (the vest calendar's posture), because the card still has to answer.
            warnings.append(f"{grant.label}: stored grant cannot be scheduled — {exc}")
            continue
        for vest_date, shares in vest_events:
            if vest_date.year != year:
                continue  # a prior year's withholding is history; a later one is not this card
            if vest_date <= today:
                priced = rsu_vesting.prior_close(bar_days, bar_closes, vest_date)
                close = priced[1] if priced else None
                if close is None:
                    # EXCLUDED, not valued at 0: the vest happened and its income is real —
                    # a confident zero would understate the bill without saying so.
                    unpriced.add(vest_date)
                else:
                    past_vests.append((vest_date, shares, close))
            elif latest_price is None:
                missing_quote = True
            else:
                future_vests.append((vest_date, shares, latest_price))
    if ticker is None:
        # One root cause instead of N symptoms: the soft link is broken at its FIRST hop, so
        # every line below would be the same sentence with a different date on it. The
        # exclusions themselves already happened above — this is what names them.
        warnings.append(NO_TICKER_WARNING)
    else:
        # One warning per unpriced DATE, not per row (two grants vesting the same day is one
        # hole), and they are the only signal here: a ticker IS configured, so a missing bar
        # is a real gap in the price history rather than a setting nobody filled in. The
        # missing quote is one warning for the whole projection, not one per future vest.
        warnings.extend(
            f"vest on {day} has no stored price — excluded from the estimate"
            for day in sorted(unpriced)
        )
        if missing_quote:
            warnings.append(NO_QUOTE_WARNING)

    estimated = withholding_calc.estimate(
        year=year,
        today=today,  # the SAME day the split above used — the service takes it on faith
        profiles=primary_profiles,
        past_vests=past_vests,
        future_vests=future_vests,
        # The PRIMARY's effective tables (2026-09-11 spec §2.3): these legs are their own
        # supplemental income, so they meet their own schedule. Medicare is the year's
        # table flat — its additional tier is a combined-wage rule, so no person has one of
        # their own. The partner leg below is unchanged — it is ENTERED withholding, never
        # a walk.
        medicare=feed.tables.get("medicare", []),
        social_security=feed.primary_payroll_table("social_security"),
        disability=feed.primary_payroll_table("disability"),
        primary_wages=primary_wage_base - primary_espp,
        partner_wages=(partner_wage_base - partner_espp) if has_partner else ZERO,
        partner_withheld_fed=partner_fed,
        partner_withheld_state=partner_state,
        # Non-empty flips the partner's leg from ENTERED to SIMULATED, and the service
        # words the ignoring of the tracker rows above.
        partner_profiles=partner_profiles,
        bonuses=_primary_share(feed.inputs, partner_values, BONUS_KEY) or ZERO,
        # None really is "no row stored on the primary's side" — an entered 0 is a real
        # answer (a bonus nobody withheld on) and must not be replaced by the model.
        bonus_withholding=_primary_share(feed.inputs, partner_values, BONUS_WITHHOLDING_KEY),
        # Whose checks the §W1 sentences are about ("Grace's checks on or before Sep 1 …"). A
        # partner is named only when the return covers exactly one: several fold into ONE
        # simulated leg, and a sentence naming one of them would be about the others too.
        primary_name=None if primary is None else primary.name,
        partner_name=partner_name,
    )
    warnings.extend(estimated.warnings)

    # Salary withholding + vest supplemental + vest marginal FICA + the BONUS leg (2026-09-09
    # audit item 4c: `w2_bonuses` at 22% federal + 6.6% CA + marginal FICA, or the entered
    # actual), plus the partner's ENTERED withholding. Salary-side FICA is NOT a term: the
    # user's all-in withholding_pct already carries it (withholding_calc's note). The
    # partner's figure counts once in EACH leg on purpose — their withholding inputs are a
    # running snapshot of the same kind as their W-2 wage inputs, which is what the liability
    # above is computed on, so both legs describe the same household. The three partner_*
    # fields below are what make that visible.
    #
    # The two partner terms are MUTUALLY EXCLUSIVE by construction — the service zeroes
    # whichever mode did not win — so both are added unconditionally rather than branched
    # on `partner_source`. A branch here and a branch there is how the two drift.
    total_ytd = _money(
        estimated.salary_ytd
        + estimated.vest_supplemental_ytd
        + estimated.vest_fica_ytd
        + estimated.bonus_withheld_ytd
        + estimated.partner_withheld_total
        + estimated.partner_salary_ytd
    )
    total_projected = _money(
        estimated.salary_projected
        + estimated.vest_supplemental_projected
        + estimated.vest_fica_projected
        + estimated.bonus_withheld_projected
        + estimated.partner_withheld_total
        + estimated.partner_salary_projected
    )
    liability_total = None if liability is None else _money(liability.totals.total_tax)

    # --- safe harbor (2026-08-31 spec C4): the LESSER of the two statutory legs. The
    # prior-year leg needs a computable prior return with a positive displayed total;
    # the current-year leg is 90% of THIS year's liability and stands alone when the
    # prior leg is unavailable (which is why the two warnings above name "the prior-year
    # leg", not the harbor). Neither leg -> no harbor at all.
    current_threshold = (
        None
        if liability_total is None
        else _money(liability_total * SAFE_HARBOR_CURRENT_MULTIPLIER)
    )
    prior_leg: dict | None = None
    prior_breakdown: TaxBreakdown | None = None
    prior_multiplier: Decimal | None = None
    if await db.get(TaxYear, year - 1) is not None:
        prior_feed = await _engine_feed(db, year - 1)
        if not prior_feed.computable:
            warnings.append(SAFE_HARBOR_NOT_COMPUTABLE.format(year=year - 1))
        else:
            prior = _breakdown_for(prior_feed)
            # Quantize FIRST, then multiply: the threshold has to be the multiplier times
            # the number rendered beside it, not times a full-precision figure nobody can
            # see. The AGI gate is judged on the displayed figure for the same reason —
            # and so is the current leg above (liability_total is already the card's).
            prior_total = _money(prior.totals.total_tax)
            prior_agi = _money(prior.federal.agi)
            if prior_total <= ZERO:
                # A bare tax_years row (or one whose credits swallowed the tax) makes the
                # prior comparison vacuous: any withholding clears a zero-or-negative
                # threshold, so this leg is dropped and named rather than met-by-default.
                warnings.append(SAFE_HARBOR_UNAVAILABLE.format(year=year - 1))
            else:
                gate = (
                    SAFE_HARBOR_AGI_GATE_MFS
                    if prior_feed.filing_status == MARRIED_SEPARATE
                    else SAFE_HARBOR_AGI_GATE
                )
                # The PRIOR year's status, not this year's: it is that return's AGI being
                # tested, and the wedding year is precisely when the two differ.
                multiplier = (
                    SAFE_HARBOR_MULTIPLIER if prior_agi > gate else SAFE_HARBOR_BASE_MULTIPLIER
                )
                prior_leg = {
                    "prior_year": year - 1,
                    "prior_total_tax": prior_total,
                    "prior_agi": prior_agi,
                    "multiplier": multiplier,
                    "threshold": _money(prior_total * multiplier),
                    "prior_filing_status": prior_feed.filing_status,
                }
                # Kept for the per-jurisdiction harbors below: the same reference return,
                # read one jurisdiction at a time.
                prior_breakdown = prior
                prior_multiplier = multiplier

    safe_harbor = _harbor(prior_leg, current_threshold, total_projected)

    # --- the per-jurisdiction split (2026-09-09 audit item 3). Present exactly when the
    # service could build the legs: every profile pricing a check carries both paystub
    # rates. Liabilities are the ENGINE's own lines — federal carries the preferential-rate
    # capital-gains tax and the NIIT, because both are federal income tax paid on the same
    # return — and the withheld legs are the service's, so the tiles are two halves of the
    # figures already on the card rather than a second opinion about either.
    jurisdictions = None
    legs = estimated.jurisdictions
    if legs is not None:
        remaining = estimated.checks_total - estimated.checks_elapsed

        def jurisdiction(
            liability_tax: Decimal | None,
            withheld_ytd: Decimal,
            withheld_projected: Decimal,
            harbor: SafeHarborOut | None,
            *,
            remedy: bool = True,
        ) -> WithholdingJurisdictionOut:
            balance = None if liability_tax is None else _money(liability_tax - withheld_projected)
            return WithholdingJurisdictionOut(
                liability=liability_tax,
                withheld_ytd=withheld_ytd,
                withheld_projected=withheld_projected,
                balance=balance,
                # A shortfall spread over the checks still to come — the shape a W-4 line
                # 4(c) or a DE 4 extra-withholding amount actually takes. Nothing to aim at
                # once the year's checks are spent, and nothing to aim on the payroll leg:
                # FICA is not a line anybody can add to.
                remedy_per_check=(
                    None
                    if not remedy or balance is None or remaining <= 0
                    else _money(max(balance, ZERO) / remaining)
                ),
                safe_harbor=harbor,
            )

        federal_tax = (
            None
            if liability is None
            else _money(liability.federal.tax + liability.capital_gains.tax + liability.niit.tax)
        )
        state_tax = None if liability is None else _money(liability.state.tax)
        # The REMAINDER, not medicare + social security + SDI rounded a fourth time: the
        # three cent-quantized liabilities have to add back to the cent-quantized total the
        # card shows, and three independent roundings do not (the withheld side's payroll
        # leg is a remainder for exactly the same reason). It IS that sum, to within the
        # rounding this removes.
        payroll_tax = (
            None
            if liability is None or liability_total is None
            else liability_total - federal_tax - state_tax
        )
        federal_current = (
            None if federal_tax is None else _money(federal_tax * SAFE_HARBOR_CURRENT_MULTIPLIER)
        )
        state_current = (
            None if state_tax is None else _money(state_tax * SAFE_HARBOR_CURRENT_MULTIPLIER)
        )
        prior_federal = (
            None
            if prior_breakdown is None
            else _money(
                prior_breakdown.federal.tax
                + prior_breakdown.capital_gains.tax
                + prior_breakdown.niit.tax
            )
        )
        prior_state = None if prior_breakdown is None else _money(prior_breakdown.state.tax)
        # California above $1M of CURRENT-year state AGI has no prior-year leg at all.
        ca_capped = (
            liability is not None
            and liability.state.agi is not None
            and (liability.state.agi >= CA_HARBOR_AGI_CEILING)
        )
        jurisdictions = WithholdingJurisdictionsOut(
            federal=jurisdiction(
                federal_tax,
                legs.federal_ytd,
                legs.federal_projected,
                _harbor(
                    _prior_leg(prior_leg, prior_federal, prior_multiplier),
                    federal_current,
                    legs.federal_projected,
                ),
            ),
            state=jurisdiction(
                state_tax,
                legs.state_ytd,
                legs.state_projected,
                _harbor(
                    None if ca_capped else _prior_leg(prior_leg, prior_state, prior_multiplier),
                    state_current,
                    legs.state_projected,
                ),
            ),
            payroll=jurisdiction(
                payroll_tax,
                legs.payroll_ytd,
                legs.payroll_projected,
                # FICA has no estimated-payment harbor: it is withheld by an employer at a
                # statutory rate, and there is no quarterly payment to safe-harbor against.
                None,
                remedy=False,
            ),
        )

    # Each simulated leg's counted-check facts (2026-09-23 spec §W2), in the order the card
    # reads them: the primary's (when they have a usable profile), then the partner's.
    grids: list[WithholdingGridOut] = []
    if primary_profiles:
        grids.append(
            WithholdingGridOut(
                role="primary",
                person_id=feed.primary_column,
                name=None if primary is None else primary.name,
                checks_elapsed=estimated.checks_elapsed,
                checks_total=estimated.checks_total,
                first_check=estimated.salary_first_check,
                starts_on=estimated.salary_starts_on,
                gross_projected=_money(estimated.salary_gross_projected),
                trad_401k_projected=_money(estimated.salary_trad_401k_projected),
                roth_401k_projected=_money(estimated.salary_roth_401k_projected),
                hsa_projected=_money(estimated.salary_hsa_projected),
                early_checks_note=estimated.salary_early_note,
            )
        )
    if estimated.partner_source == withholding_calc.PARTNER_SIMULATED:
        grids.append(
            WithholdingGridOut(
                role="partner",
                person_id=partner_ids[0] if len(partner_ids) == 1 else None,
                name=partner_name,
                checks_elapsed=estimated.partner_checks_elapsed,
                checks_total=estimated.partner_checks_total,
                first_check=estimated.partner_first_check,
                starts_on=estimated.partner_starts_on,
                gross_projected=_money(estimated.partner_gross_projected),
                trad_401k_projected=_money(estimated.partner_trad_401k_projected),
                roth_401k_projected=_money(estimated.partner_roth_401k_projected),
                hsa_projected=_money(estimated.partner_hsa_projected),
                early_checks_note=estimated.partner_early_note,
            )
        )

    # Null when the engine refused the year: there is no liability to price a difference in.
    reconciliation = (
        await _reconciliation(
            db,
            feed,
            today,
            estimated=estimated,
            primary_profiles=primary_profiles,
            partner_ids=partner_ids,
            partner_profiles=partner_profiles,
            ticker=ticker,
            has_grants=bool(grants),
            # A vest left out for want of a price makes the RSU figure a floor (review finding 4).
            vests_complete=not unpriced and not missing_quote,
            future_vests=future_vests,
            bar_days=bar_days,
            bar_closes=bar_closes,
            latest_price=latest_price,
            liability_total=liability_total,
            withheld_projected=total_projected,
        )
        if reconcile and liability_total is not None
        else None
    )

    return WithholdingOut(
        year=year,
        filing_status=feed.filing_status,
        brackets_missing_for_status=feed.brackets_missing_for_status,
        liability_total=liability_total,
        salary=WithholdingLegOut(
            ytd=_money(estimated.salary_ytd),
            projected=_money(estimated.salary_projected),
        ),
        vest=WithholdingVestOut(
            income_ytd=_money(estimated.vest_income_ytd),
            income_projected=_money(estimated.vest_income_projected),
            supplemental_ytd=_money(estimated.vest_supplemental_ytd),
            supplemental_projected=_money(estimated.vest_supplemental_projected),
            fica_ytd=_money(estimated.vest_fica_ytd),
            fica_projected=_money(estimated.vest_fica_projected),
        ),
        total=WithholdingLegOut(ytd=total_ytd, projected=total_projected),
        # Both sides are already at cents, so this subtracts exactly; `_money` is here for the
        # signed-zero collapse (withholding that lands ON the liability must read "0.00").
        balance_projected=(
            None if liability_total is None else _money(liability_total - total_projected)
        ),
        checks_elapsed=estimated.checks_elapsed,
        checks_total=estimated.checks_total,
        partner_wages=_money(partner_wage_base) if has_partner else None,
        partner_withheld_fed=None if partner_fed is None else _money(partner_fed),
        partner_withheld_state=None if partner_state is None else _money(partner_state),
        partner_source=estimated.partner_source,
        partner_salary=(
            None
            if estimated.partner_source != withholding_calc.PARTNER_SIMULATED
            else WithholdingPartnerLegOut(
                ytd=_money(estimated.partner_salary_ytd),
                projected=_money(estimated.partner_salary_projected),
                checks_elapsed=estimated.partner_checks_elapsed,
                checks_total=estimated.partner_checks_total,
            )
        ),
        additional_medicare_gap=_money(estimated.additional_medicare_gap),
        safe_harbor=safe_harbor,
        jurisdictions=jurisdictions,
        warnings=warnings,
        grids=grids,
        reconciliation=reconciliation,
    )


async def _withholding_json(db: AsyncSession, year: int) -> bytes:
    """The GET's payload as serialized JSON, served from the memo while nothing it reads has
    changed (2026-09-23 spec §W12) — the reconciliation makes a cold build about ten engine
    runs, and the Overview asks on every visit.

    The product clock is the one clock this route reads (comp.py's note: the prod container
    runs UTC, where a PT evening is already tomorrow), and it is read ONCE — the
    same day decides the year check, the memo's key, which checks have been received, and
    which vests are behind us. `withholding_calc` never re-reads a vest tuple's date, and
    neither does `withholding_estimate`, so that single value is what keeps the past/future
    split and the check grid consistent with each other.
    """
    today = clock.product_today()
    if year != today.year:
        # Before `_require_year`: a settled year may well be stored and summarizable, and the
        # reason this card cannot be drawn for it has nothing to do with whether it exists.
        raise HTTPException(status_code=422, detail=NON_CURRENT_YEAR_MESSAGE)

    async def build() -> bytes:
        estimate = await withholding_estimate(db, year, today, reconcile=True)
        return estimate.model_dump_json().encode()

    return await cached_withholding(db, year, build, today=today)


@router.get("/years/{year}/withholding", response_model=WithholdingOut)
async def get_withholding(year: YearPath, db: AsyncSession = Depends(get_db)) -> Response:
    """Estimated all-in withholding for the CURRENT year vs the engine's liability, with the
    typed-inputs reconciliation. The memo's bytes are returned as they are (§W12) —
    `response_model` still documents the shape, and FastAPI passes a Response through."""
    return Response(content=await _withholding_json(db, year), media_type="application/json")


async def read_withholding(db: AsyncSession, year: int) -> WithholdingOut:
    """The GET's payload for a DIRECT caller (the assistant, §W12): the same memoised bytes,
    decoded into a model of its own — so no caller can mutate a value another will read."""
    return WithholdingOut.model_validate_json(await _withholding_json(db, year))


def _scenario_breakdown(feed: EngineFeed, scenario_inputs: dict[str, Decimal]) -> TaxBreakdown:
    """The engine over a what-if scenario's inputs.

    The whole wage delta is the PRIMARY's (their lots, their ESPP — the app models no partner
    equity), so their bundle is re-materialized from their OWN component bucket with the
    scenario's per-person deltas folded in, and the partner's wage base is untouched beside it.
    Per-person keys only: a household delta is not anybody's wages. One helper for the
    scenario and for the sale summary's legs-only run (§W7), so the two cannot disagree about
    how a leg is taxed.
    """
    stored = feed.inputs
    primary_after = dict(feed.person_inputs.get(feed.primary_column, {}))
    for key in PER_PERSON_KEYS:
        if is_derived_key(key):
            continue  # rebuilt from the components below, never carried as a delta
        delta = scenario_inputs.get(key, ZERO) - stored.get(key, ZERO)
        if delta:
            primary_after[key] = primary_after.get(key, ZERO) + delta
    return compute_breakdown(
        feed.year,
        scenario_inputs,
        feed.tables,
        filing_status=feed.filing_status,
        earners=shift_earners(feed.earners, primary_after),
    )


# espp_lots.shares is Numeric(12,4): eight integer digits, four decimals.
ESPP_SHARES_MAX_ABS = Decimal(10) ** 8

# The scenario counts every leg in the what-if year's return, whatever its sale day: a day in
# another year, typed or defaulted, is said on the leg (2026-12-06 spec §9).
ESPP_OUT_OF_YEAR_WARNING = (
    "Lot {lot} sells on {day} — in {sale_year}; this what-if counts it in {year}'s return."
)


def _espp_leg_shares(value: Decimal, lot: EsppLot) -> Decimal:
    """Part of the lot (2026-12-06 spec §9): more than nothing, no more than it holds, at the
    lot column's 4 dp — `quantize_price` is money.py's 4 dp quantizer, bounded here."""
    shares = quantize_price(value, "shares", max_abs=ESPP_SHARES_MAX_ABS) + ZERO
    if shares <= 0:
        raise HTTPException(status_code=422, detail="shares must be positive")
    if shares > lot.shares:
        raise HTTPException(
            status_code=422,
            detail=f"selling {shares} shares of lot {lot.id} — only {lot.shares} held",
        )
    return shares


def _espp_leg_sale_date(value: date, lot: EsppLot) -> date:
    """A typed sale day: a real date, and not before the lot was bought. Not fenced to the
    what-if year, since the default for a past year is today, outside it too: a day outside
    it warns instead (`ESPP_OUT_OF_YEAR_WARNING`, spec §9)."""
    require_reasonable_date(value, "sale_date")
    if value < lot.purchase_date:
        raise HTTPException(
            status_code=422,
            detail=f"sale_date must be on or after the lot's purchase date ({lot.purchase_date})",
        )
    return value


def _policy_qualifying_date(
    lot: EsppLot, offerings: list[OfferingInfo], closes: EmployerCloses
) -> date:
    """The day a sale of `lot` first qualifies, as the tax math judges it: the later of the
    stored qualifying date and the plan rule's (2026-12-06 spec §2, rules A and H). The rule's
    day is more than 2 years after the covering offering's grant date (its first trading day)
    and more than 1 year after the purchase — the purchase leg alone without an offering. A
    stored day earlier than that (a row typed before the writers enforced the rule, or
    imported) would call a disqualifying sale qualified; a later one is the user's own record
    and stands. A purchase the rule's anniversaries cannot reach keeps its stored day."""
    bounds = qualifying_bounds(
        lot.purchase_date, covering_offering(offerings, lot.purchase_date), closes
    )
    if bounds is None:
        return lot.qualifying_date
    derived, earliest = bounds
    return max(lot.qualifying_date, earliest if derived is None else derived)


async def _qualifying_inputs(
    db: AsyncSession, ticker: str | None
) -> tuple[list[OfferingInfo], EmployerCloses]:
    """The offerings and the employer's stored closes `_policy_qualifying_date` reads — one
    read each per request, however many lots the request decomposes."""
    return await _offering_infos(db), await _employer_closes(db, ticker)


@router.post("/what-if", response_model=WhatIfOut)
async def what_if(body: WhatIfIn, db: AsyncSession = Depends(get_db)) -> WhatIfOut:
    """Baseline vs scenario through the engine — NOTHING is stored. today is read here
    (paycheck.py's clock posture) for the ESPP legs' default sale day."""
    year = body.year
    if not YEAR_MIN <= year <= YEAR_MAX:
        raise HTTPException(status_code=422, detail=YEAR_MESSAGE)
    await _require_year(db, year)
    today = clock.product_today()

    feed = await _engine_feed(db, year)
    if not feed.computable:
        # A POST, not a GET: refusing here is honest, where the summary's GET has to keep
        # answering. Computing a scenario against a single filer's thresholds would give
        # the user a delta they might act on.
        raise HTTPException(status_code=409, detail=feed.warning())
    stored = feed.inputs
    brackets = feed.tables

    # Overrides: the PUT-inputs vocabulary — unknown keys 422, computed totals 422, values
    # quantized 4dp. A scenario that could set `other_w2_income` directly would be handing
    # the engine a figure it is about to overwrite, and the user a delta that never happens.
    await _require_known_input_keys(db, body.overrides)
    for key in body.overrides:
        _refuse_derived_key(key, OVERRIDE_REMEDY)
    overrides: dict[str, Decimal | None] = {
        key: _validated_input_value(key, value) for key, value in body.overrides.items()
    }

    # Brokerage legs: average-cost fold, summed per security across accounts.
    sale_details: list[SaleDetail] = []
    if body.sales:
        securities, txns, latest, _bars, _dividends = await load_portfolio(
            db, with_last_two_bars=False, with_dividends=False
        )
        folded = fold_transactions(txns)
        per_sec: dict[int, dict] = {}
        for pos in folded.values():
            agg = per_sec.setdefault(
                pos.security_id,
                {"shares": ZERO, "cost_basis": ZERO, "has_dateless": False},
            )
            agg["shares"] += pos.shares
            agg["cost_basis"] += pos.cost_basis
            agg["has_dateless"] = agg["has_dateless"] or pos.has_dateless_txn
        # The oversell fence sums ACROSS legs: two legs naming the same security must not
        # each pass against the full position (branch review I1 — an impossible sale is a
        # typo, and splitting it across rows doesn't make it possible).
        requested: dict[int, Decimal] = {}
        for leg in body.sales:
            security = securities.get(leg.security_id)
            if security is None:
                raise HTTPException(status_code=404, detail=f"unknown security {leg.security_id}")
            shares = quantize_shares(leg.shares, "shares")
            if shares <= 0:
                raise HTTPException(status_code=422, detail="shares must be positive")
            agg = per_sec.get(leg.security_id)
            held = agg["shares"].quantize(SHARE_Q, rounding=ROUND_HALF_UP) if agg else ZERO
            requested[leg.security_id] = requested.get(leg.security_id, ZERO) + shares
            if requested[leg.security_id] > held:
                raise HTTPException(
                    status_code=422,
                    detail=(
                        f"selling {requested[leg.security_id]} {security.ticker} "
                        f"across the scenario — only {held} held"
                    ),
                )
            if leg.price is not None:
                price = quantize_price(leg.price, "price")
                if price <= 0:
                    raise HTTPException(status_code=422, detail="price must be positive")
            else:
                quote = latest.get(leg.security_id)
                if quote is None:
                    raise HTTPException(
                        status_code=422,
                        detail=f"no price for {security.ticker} — provide one",
                    )
                price = quote.price
            sale_details.append(
                classify_sale(
                    security_id=security.id,
                    ticker=security.ticker,
                    shares=shares,
                    price=price,
                    held_shares=agg["shares"],
                    held_cost_basis=agg["cost_basis"],
                    has_dateless=agg["has_dateless"],
                    term=leg.term,
                )
            )

    # ESPP legs.
    espp_details: list[EsppSaleDetail] = []
    if body.espp_sales:
        # A lot may sell in parts, one leg each, but the oversell fence sums its legs, as the
        # brokerage fence does across a security: two whole-lot legs would double-count its
        # ordinary income and capital gain into the scenario (branch review I1's ESPP half).
        requested_lot_shares: dict[int, Decimal] = {}
        ticker, quote_price, _quoted_at = await _espp_quote(db)
        offerings, closes = await _qualifying_inputs(db, ticker)
        # One read for the whole request: the plan discount is a single plan-wide rate, and
        # every leg's qualified ordinary cap must be priced against the same one.
        espp_discount = await read_espp_discount(db)
        # A leg's default sale day (2026-12-06 spec §9): today in the current year, Jan 1 of a
        # future one, and never a day already behind us, which is today again for a past year.
        default_sale_date = max(today, date(year, 1, 1))
        for leg in body.espp_sales:
            lot = await db.get(EsppLot, leg.lot_id)
            if lot is None:
                raise HTTPException(status_code=404, detail=f"unknown lot {leg.lot_id}")
            if lot.sold_date is not None:
                raise HTTPException(status_code=409, detail=f"lot {leg.lot_id} already sold")
            leg_shares = lot.shares if leg.shares is None else _espp_leg_shares(leg.shares, lot)
            requested_lot_shares[lot.id] = requested_lot_shares.get(lot.id, ZERO) + leg_shares
            if requested_lot_shares[lot.id] > lot.shares:
                raise HTTPException(
                    status_code=422,
                    detail=(
                        f"selling {requested_lot_shares[lot.id]} shares of lot {lot.id} "
                        f"across the scenario — only {lot.shares} held"
                    ),
                )
            leg_sale_date = (
                # A lot bought after the default day (a future-dated row) sells the day it was
                # bought: a defaulted leg never sells before its purchase.
                max(default_sale_date, lot.purchase_date)
                if leg.sale_date is None
                else _espp_leg_sale_date(leg.sale_date, lot)
            )
            if leg.sale_price is not None:
                sale_price = quantize_price(leg.sale_price, "sale_price")
                if sale_price <= 0:
                    raise HTTPException(status_code=422, detail="sale_price must be positive")
            elif quote_price is not None:
                sale_price = quote_price
            else:
                raise HTTPException(
                    status_code=422,
                    detail="no ESPP quote available — provide a sale_price",
                )
            detail = decompose_espp(
                lot_id=lot.id,
                purchase_date=lot.purchase_date,
                qualifying_date=_policy_qualifying_date(lot, offerings, closes),
                shares=leg_shares,
                subscription_price=lot.subscription_price,
                purchase_fmv=lot.purchase_fmv,
                purchase_price=lot.purchase_price,
                sale_price=sale_price,
                sale_date=leg_sale_date,
                discount=espp_discount,
            )
            if leg_sale_date.year != year:
                detail.warnings.append(
                    ESPP_OUT_OF_YEAR_WARNING.format(
                        lot=lot.id,
                        day=long_day(leg_sale_date),
                        sale_year=leg_sale_date.year,
                        year=year,
                    )
                )
            espp_details.append(detail)

    scenario_inputs, scenario_warnings = apply_scenario(
        stored, sale_details, espp_details, overrides
    )
    baseline = _summary_out(
        compute_breakdown(
            year, stored, brackets, filing_status=feed.filing_status, earners=feed.earners
        ),
        feed,
    )
    scenario = _summary_out(_scenario_breakdown(feed, scenario_inputs), feed)

    # The sale in CASH terms (2026-09-23 spec §W7): "Δ take-home" is an income concept that
    # never counts proceeds, so a $59.5K qualified lot read as −$11,651. Present whenever the
    # scenario sells something; the tax due counts the SALES only — with no overrides that is
    # the delta itself, with overrides it takes one more engine run over the legs alone.
    sale_summary = None
    if sale_details or espp_details:
        if overrides:
            legs_inputs, _legs_warnings = apply_scenario(stored, sale_details, espp_details, {})
            legs_tax = _money(_scenario_breakdown(feed, legs_inputs).totals.total_tax)
            tax_due = legs_tax - baseline.totals.total_tax
        else:
            tax_due = scenario.totals.total_tax - baseline.totals.total_tax
        proceeds = _money(
            sum((d.proceeds for d in sale_details), ZERO)
            + sum((e.proceeds for e in espp_details), ZERO)
        )
        gain = _money(
            sum((d.gain for d in sale_details), ZERO)
            + sum((e.ordinary_income + e.capital_gain for e in espp_details), ZERO)
        )
        sale_summary = SaleSummaryOut(
            proceeds=proceeds,
            gain=gain,
            tax_due=tax_due,
            net_cash=_money(proceeds - tax_due),
            after_tax_gain=_money(gain - tax_due),
        )

    changed: list[ChangedInput] = []
    labels = {key: label for key, label, _s, _o, _d in TAX_INPUT_DEFINITIONS}
    for key in sorted(set(stored) | set(scenario_inputs)):
        # Computed totals never appear: nothing typed them, nothing stores them, and the
        # row the user would change is the component beside them (spec §1.4).
        if is_derived_key(key):
            continue
        before = stored.get(key, ZERO)
        after = scenario_inputs.get(key, ZERO)
        if before != after:
            unit = unit_for(key)
            changed.append(
                ChangedInput(
                    key=key,
                    label=labels.get(key, key),
                    before=_in_unit(before, unit),
                    after=_in_unit(after, unit),
                    unit=unit,
                )
            )

    def rate_delta(a: Decimal | None, b: Decimal | None) -> Decimal | None:
        return None if a is None or b is None else quantize_pct(a - b)

    delta = WhatIfDelta(
        total_tax=scenario.totals.total_tax - baseline.totals.total_tax,
        take_home=scenario.totals.take_home - baseline.totals.take_home,
        federal_tax=scenario.federal.tax - baseline.federal.tax,
        state_tax=scenario.state.tax - baseline.state.tax,
        medicare_tax=scenario.medicare.tax - baseline.medicare.tax,
        social_security_tax=scenario.social_security.tax - baseline.social_security.tax,
        disability_tax=scenario.disability.tax - baseline.disability.tax,
        capital_gains_tax=scenario.capital_gains.tax - baseline.capital_gains.tax,
        niit_tax=(
            None
            if scenario.niit is None or baseline.niit is None
            else scenario.niit.tax - baseline.niit.tax
        ),
        effective_rate=rate_delta(scenario.totals.effective_rate, baseline.totals.effective_rate),
    )
    return WhatIfOut(
        year=year,
        baseline=baseline,
        scenario=scenario,
        delta=delta,
        changed_inputs=changed,
        sale_details=[SaleDetailOut(**vars(d)) for d in sale_details],
        espp_sale_details=[EsppSaleDetailOut(**vars(d)) for d in espp_details],
        warnings=scenario_warnings,
        sale_summary=sale_summary,
    )
