"""Wire shapes for the taxes module (spec §5).

Money and rates cross the wire as pydantic Decimals — JSON strings, so the frontend never
sees a float. The router owns every quantum: inputs 4dp, bracket rates 4dp, thresholds
2dp, summary money 2dp, effective rates 6dp.
"""

from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field

from app.services.filing_status import MarriedBasis
from app.services.withholding_calc import PARTNER_ENTERED
from app.tax_keys import SINGLE

# The wire spelling of tax_keys.FILING_STATUSES. A Literal, not a str + validator, so
# FastAPI 422s an unknown status at the boundary with its own message; the constant tuple
# stays the source of truth and `test_filing_status_literal_matches_the_constant` pins the
# two together.
FilingStatus = Literal["single", "married_joint", "married_separate"]

# The wire spelling of tax_keys.INPUT_UNITS (2026-09-09 spec §2) — which BOX the form
# renders this key through. `money` is the default and the overwhelming majority; `count`
# is a whole number of paychecks; `percent` shows 97.53% over a stored 0.9753.
InputUnit = Literal["money", "count", "percent"]


class TaxYearOut(BaseModel):
    year: int
    notes: str | None
    filing_status: str
    input_count: int
    bracket_count: int


class TaxYearUpdate(BaseModel):
    # One field this batch: notes are still importer-owned, and the bracket tables are
    # NOT moved by a status change (see the router docstring).
    filing_status: FilingStatus


class TaxPersonOut(BaseModel):
    """The person COLUMNS this year's return has, in render order (primary first)."""

    id: int
    name: str


class TaxStatusOptionOut(BaseModel):
    """What filing the year under one status would mean (2026-09-23 spec §W8) — the server's
    own rules, so the Change… dialog never re-derives them: whose rows count on the return
    (`_return_people`) and which bracket tables the engine would refuse the year without
    (`_missing_for_status`)."""

    status: FilingStatus
    label: str
    people: list[TaxPersonOut]
    tables_missing: list[str]
    computable: bool
    # Whose withholding the Will I owe? card would count under this status — the card's own
    # rule (`_withholding_people`), so the dialog names who joins or leaves it without one of
    # its own. Empty for any year but the one the card answers for (the product year).
    withholding_people: list[TaxPersonOut] = Field(default_factory=list)
    # Whether the Dec 31 rule lets the year use this status (2026-12-07 filing-status spec
    # §5) and, when it does not, the sentence the PATCH refuses it with. Every status is
    # available while no marriage date is on file.
    available: bool
    unavailable_reason: str | None = None


class TaxStatusOptionsOut(BaseModel):
    year: int
    current: FilingStatus
    options: list[TaxStatusOptionOut]
    # Was the household married on the year's Dec 31, and on what evidence: the marriage date
    # when one is on file, otherwise the year's stored status (services.filing_status).
    married_at_year_end: bool
    married_basis: MarriedBasis


class TaxInputItemOut(BaseModel):
    key: str
    label: str
    sort_order: int
    is_derived: bool
    # The entry unit for this key (tax_keys.unit_for) — money unless the key says
    # otherwise. Defaulted so a hand-built payload in a test stays valid; the router always
    # stamps it.
    unit: InputUnit = "money"
    # True for tax_keys.PER_PERSON_KEYS: this line renders one item per person column.
    is_per_person: bool = False
    # The column this item belongs to. Null for household keys — and also for per-person
    # keys on a database with no people roster, which is the pre-household spelling.
    person_id: int | None = None
    # What this line reads on the form: the stored figure on an ENTERED line, the computed
    # one on a derived line — or null when the line has nothing behind it in this column
    # (no stored row, or, for a computed line, no stored component). Absent is not zero.
    value: Decimal | None
    # An OFFER the user may apply, never applied server-side: the capital-loss carryforward
    # and the salary from a paycheck profile. Always null on a computed line — there is
    # nothing to offer when the figure IS the answer (2026-09-11 spec §1.6).
    suggested: Decimal | None
    # Where `suggested` came from, when it is not this key's own formula. Always null since
    # 2026-12-07: its one user, the "last year's" chip on the three deduction rows, moved with
    # them to the Tax tables card (filing-status spec §9-§10.2). Kept on the wire so a client
    # that reads it keeps parsing; null is the chip's default wording.
    suggestion_source: str | None = None
    # The human formula behind a COMPUTED line (tax_keys.FORMULA_CAPTIONS), null on every
    # entered one (2026-09-11 spec §1.6). It takes the chip's place in the form's third
    # track: a derived row has no offer to apply, it has an explanation of where its figure
    # came from. Defaulted so a hand-built payload in a test stays valid.
    formula: str | None = None


class TaxInputSectionOut(BaseModel):
    section: str
    items: list[TaxInputItemOut]


class TaxInputsOut(BaseModel):
    year: int
    filing_status: str = SINGLE
    people: list[TaxPersonOut] = Field(default_factory=list)
    sections: list[TaxInputSectionOut]
    # Was the household married on the year's Dec 31 (2026-12-07 filing-status spec §9): the
    # brackets payload's flag, read from the year's own stored status. It decides whether
    # `people` is everyone or the primary alone, so the form can tell "one column because the
    # roster has one person" from "one column because this was not a married year".
    married_at_year_end: bool


class DerivedPreviewItemOut(BaseModel):
    """One computed total, for one column, as the current form body would make it."""

    key: str
    # The person this figure belongs to — null for the five household totals, and for the
    # per-person four on a database with no roster (the pre-household spelling).
    person_id: int | None = None
    # Null when this column has stored none of the key's components: absent is not zero,
    # even for a total (2026-09-11 spec §1.6).
    value: Decimal | None


class DerivedPreviewOut(BaseModel):
    """POST /taxes/years/{year}/inputs/preview — the nine totals, nothing written.

    The computed lines ONLY: the entered cells are already on the client's screen, and
    echoing them back would invite the form to overwrite what the user is typing.
    """

    year: int
    filing_status: str = SINGLE
    derived: list[DerivedPreviewItemOut]


class TaxInputRowIn(BaseModel):
    key: str
    # Null on a per-person key means "the primary person" — which is what every client
    # that predates this batch says by saying nothing at all.
    person_id: int | None = None
    value: Decimal | None


class TaxInputsIn(BaseModel):
    # Free-form keys, validated against the definition table by the router (which is the
    # only place that knows which keys are seeded); null deletes the stored row.
    # `values` is the household/primary shorthand every shipped client sends; `rows` is
    # its person-qualified form. Both are merged, and the same (key, person) twice is a
    # 422 rather than a last-write-wins surprise.
    values: dict[str, Decimal | None] = Field(default_factory=dict)
    rows: list[TaxInputRowIn] = Field(default_factory=list)


class BracketOut(BaseModel):
    bracket_index: int
    rate: Decimal
    threshold: Decimal


class BracketIn(BaseModel):
    rate: Decimal
    threshold: Decimal


class PersonBracketsOut(BaseModel):
    """One earner's own per-worker tables (2026-09-11 spec §2.4).

    Only `tax_keys.PER_WORKER_JURISDICTIONS` may appear, and both names are always present:
    a jurisdiction this person has no table for is an EMPTY list, which is also the body
    that deletes one. "No table" and "a table with no rows" are the same statement, and the
    strip renders the difference between having one and not.
    """

    person_id: int
    name: str
    jurisdictions: dict[str, list[BracketOut]]


class StatusFigureOut(BaseModel):
    """One of a status' deductions & credits on the Tax tables card (2026-12-07
    filing-status spec §10.2)."""

    key: str
    label: str
    # The stored figure for (year, this payload's status), 4dp; null when none is stored.
    value: Decimal | None
    # The stored figure for (year - 1, the same status), 4dp: the "last year's" chip. Served
    # whether or not `value` is set; the card offers it only beside an empty field.
    last_year: Decimal | None


class StatusFiguresIn(BaseModel):
    # PUT /taxes/years/{year}/figures: one status' figures by key. Null deletes a stored one,
    # and a key the body leaves out is untouched.
    filing_status: FilingStatus
    figures: dict[str, Decimal | None]


class BracketsOut(BaseModel):
    # All six jurisdictions always present, possibly with empty tables.
    year: int
    filing_status: str = SINGLE
    # The statuses this YEAR has at least one stored bracket row for, sorted. The status
    # tabs read it: an empty tab is a setup state the page has to be able to show.
    statuses_with_rows: list[str]
    # The DEFAULT tables — what everyone on the return walks unless they have their own.
    jurisdictions: dict[str, list[BracketOut]]
    # The roster a return under THIS payload's status covers, in column order: everybody
    # under married-joint, the primary alone under single and MFS. Empty on a database with
    # no people, which is every database older than the household migration.
    people: list[TaxPersonOut]
    # One entry per person above, always — a person with no table of their own is an entry
    # of empty lists rather than an absence, so the editor can offer to add one.
    per_person: list[PersonBracketsOut]
    # THIS status' deductions & credits (2026-12-07 filing-status spec §10.2): always all
    # three, in tax_keys.STATUS_FIGURE_KEYS order, with a null value where nothing is stored.
    figures: list[StatusFigureOut]
    # Was the household married on the YEAR's Dec 31 (services.filing_status)? A fact about
    # the year, not about this tab: the editor shows both married tabs when it is true.
    married_at_year_end: bool


class BracketsIn(BaseModel):
    # Per-jurisdiction FULL REPLACE within ONE status; jurisdictions absent from the body
    # are untouched, and so is every other status's copy of them.
    filing_status: FilingStatus = "single"
    jurisdictions: dict[str, list[BracketIn]]
    # WHOSE tables this body replaces: null (or omitted) is the year+status default, for
    # everyone; a person id is that earner's own copy, and then the body may name only the
    # two per-worker jurisdictions and only a person the status' return covers.
    person_id: int | None = None


class BracketReviewFlags(BaseModel):
    """Which cloned tables are typically right as-is, and which need threshold edits.

    Social Security and SDI are PER-PERSON parameters — the wage base and the rate do not
    change with filing status, so a verbatim copy is correct. The other four carry
    per-RETURN thresholds that are emphatically not "2x single" (audit §5): the MFJ 37%
    band starts below 2x, the 20% capital-gains tier likewise, and the medicare table's
    additional tier moves from 200k to 250k (MFJ) or 125k (MFS).
    """

    verbatim_ok: list[str]
    review: list[str]
    # The per-status figures this clone copied (2026-12-07 filing-status spec §10.3):
    # "verbatim_ok" for a year's own Single figures cloned into MFS (MFS figures equal
    # Single's), "review" otherwise (joint figures are normally twice Single's, and another
    # year's belong to that year), None when it copied none (the target already had some,
    # or the source had none).
    figures: Literal["verbatim_ok", "review"] | None = None


class ClonedBracketsOut(BracketsOut):
    review_flags: BracketReviewFlags


class IncomeTaxOut(BaseModel):
    agi: Decimal
    taxable_income: Decimal
    tax: Decimal
    effective_rate: Decimal | None


class PersonWageTaxOut(BaseModel):
    """One earner's line of a per-worker payroll tax (2026-09-11 spec §2.5).

    `taxable_wages` is that jurisdiction's own convention applied to this person: Social
    Security's CAPPED base (so `taxable_wages < w2_income` is where their cap bit), SDI's
    uncapped one. `table` says which schedule produced the figures — their own stored one,
    or the year's default. Both names are null on a database with no people roster, where
    the engine still reports the single bundle it synthesized for the whole return.
    """

    person_id: int | None
    name: str | None
    w2_income: Decimal
    taxable_wages: Decimal
    tax: Decimal
    effective_rate: Decimal | None
    table: Literal["own", "default"]


class WageTaxOut(BaseModel):
    w2_income: Decimal
    taxable_wages: Decimal
    tax: Decimal
    effective_rate: Decimal | None
    # The earners behind the total, in the engine's column order — social_security and
    # disability only (Medicare is a combined-wage walk by statute and carries none).
    # DEFAULTED: the stored golden summaries other tests parse predate the field, and an
    # older client reads the payload unchanged.
    per_person: list[PersonWageTaxOut] = Field(default_factory=list)


class CapitalGainsTaxOut(BaseModel):
    taxable_income: Decimal  # the ordinary income the gains stack on top of
    gains_amount: Decimal
    tax: Decimal
    effective_rate: Decimal | None  # None when there are no gains (the sheet's #DIV/0!)


class TaxTotalsOut(BaseModel):
    gross_income: Decimal
    total_income: Decimal
    total_tax: Decimal
    take_home: Decimal
    effective_rate: Decimal | None


class TaxSummaryOut(BaseModel):
    year: int
    filing_status: str = SINGLE
    # Jurisdictions with NO bracket table under this year's filing status. Always empty
    # for 'single': a partial single-filer year has always computed, with per-jurisdiction
    # warnings, and stored history depends on that. Non-empty only for a married year
    # whose tables have not been entered yet — where every section below is null rather
    # than a confidently wrong zero computed against a single filer's brackets.
    brackets_missing_for_status: list[str] = Field(default_factory=list)
    federal: IncomeTaxOut | None = None
    state: IncomeTaxOut | None = None
    medicare: WageTaxOut | None = None
    social_security: WageTaxOut | None = None
    disability: WageTaxOut | None = None
    capital_gains: CapitalGainsTaxOut | None = None
    # NIIT (2026-08-31 spec C2), on capital_gains' wire shape so payloads and frontend
    # types extend compatibly: gains_amount carries net investment income,
    # taxable_income the surcharged base min(NII, MAGI excess), effective_rate the tax
    # over NII. Additive + defaulted: stored fixtures and older clients parse unchanged.
    niit: CapitalGainsTaxOut | None = None
    totals: TaxTotalsOut | None = None
    warnings: list[str]


class IncompleteYearOut(BaseModel):
    """A year the trend feed had to skip — named so the page can offer the fix."""

    year: int
    filing_status: str
    brackets_missing_for_status: list[str]


class TaxSummariesOut(BaseModel):
    years: list[TaxSummaryOut]
    # Kept OUT of `years` on purpose: the trend chart consumes that list positionally and
    # a null-sectioned entry would be a landmine in every consumer.
    incomplete: list[IncompleteYearOut] = Field(default_factory=list)


# --- the filing-status comparison (2026-12-07 filing-status spec §11.5). Money is 2dp, the
# Summary's plain quantize; every return's and every column's lines are the same seven.


class ComparisonLinesOut(BaseModel):
    federal: Decimal
    capital_gains: Decimal
    niit: Decimal
    state: Decimal
    medicare: Decimal
    social_security: Decimal
    disability: Decimal


class ComparisonReturnOut(BaseModel):
    # Null on the joint return — it is nobody's alone — and on a roster-less database.
    person_id: int | None
    name: str | None
    total_tax: Decimal
    lines: ComparisonLinesOut
    # The federal line's AGI: true AGI, gains included (2026-09-09 spec 4f).
    agi: Decimal
    deduction_method: Literal["standard", "itemized"]
    # The deduction taken, BEFORE §199A.
    deduction_amount: Decimal


class ComparisonScenarioOut(BaseModel):
    filing_status: FilingStatus
    # FILING_STATUS_LABELS[filing_status]; the client words the reference column itself.
    label: str
    role: Literal["option", "reference"]
    # The year's own status.
    is_current: bool
    # Which of this status' federal / state / medicare / capital_gains tables are absent.
    # Any one makes the column not computable: no totals at all.
    tables_missing: list[str]
    # Which of this status' three figures have no stored row. Totals still show, but the
    # column is not comparable and cannot decide the recommendation.
    figures_missing: list[str]
    computable: bool
    comparable: bool
    total_tax: Decimal | None
    # This total minus the recommended one; null with no recommendation or no total.
    difference: Decimal | None
    lines: ComparisonLinesOut | None
    deduction_rule: Literal["each_best", "both_standard", "both_itemized"]
    # One for MFJ and for an unmarried Single; one per person otherwise, primary first.
    returns: list[ComparisonReturnOut]
    # The comparison's own rules, one note per return they touched: the MFS capital-loss
    # clamp, and the state-credit floor on a return of any column.
    notes: list[str]
    # The engine's warnings, each once across the column's returns.
    warnings: list[str]


class FilingComparisonOut(BaseModel):
    year: int
    # The year's own STORED status: a plain str, as on TaxSummaryOut, so an odd one never 500s.
    filing_status: str
    married_at_year_end: bool
    married_basis: MarriedBasis
    marriage_date: date | None
    recommended: FilingStatus | None
    # Social Security / disability DEFAULTS absent under the year's own status. Every column
    # walks the year's own payroll, so the line is identical in every column — and zero only
    # for anyone without their own table under that status (a person with one still walks it).
    payroll_tables_missing: list[str]
    # Married: married_joint, married_separate, single (the reference). Otherwise: single.
    scenarios: list[ComparisonScenarioOut]


class SaleLegIn(BaseModel):
    security_id: int
    shares: Decimal
    price: Decimal | None = None  # None -> the security's latest price
    term: Literal["long", "short"] | None = None  # None -> 'long' (+ warning if dateless)


class EsppSaleIn(BaseModel):
    lot_id: int
    sale_price: Decimal | None = None  # None -> the ESPP ticker's latest quote
    # None -> the whole lot; else > 0 and <= the lot's shares (2026-12-06 spec §9). Modelled
    # only: recording a partial sale needs a sales table (a follow-up).
    shares: Decimal | None = None
    # None -> today, Jan 1 of a future what-if year, never a day already behind us.
    sale_date: date | None = None


class WhatIfIn(BaseModel):
    year: int
    sales: list[SaleLegIn] = Field(default_factory=list, max_length=20)
    espp_sales: list[EsppSaleIn] = Field(default_factory=list, max_length=20)
    overrides: dict[str, Decimal | None] = Field(default_factory=dict)


class WhatIfDelta(BaseModel):
    total_tax: Decimal
    take_home: Decimal
    federal_tax: Decimal
    state_tax: Decimal
    medicare_tax: Decimal
    social_security_tax: Decimal
    disability_tax: Decimal
    capital_gains_tax: Decimal
    # NIIT (2026-09-03 planning-sandboxes spec §13): scenario.niit.tax − baseline.niit.tax
    # when both summaries carry a NIIT block, else None. Additive and defaulted, so the
    # assistant's compact result and older payloads keep validating.
    niit_tax: Decimal | None = None
    effective_rate: Decimal | None  # fraction delta; None when either side is None


class ChangedInput(BaseModel):
    key: str
    label: str
    # In the key's own unit and precision (2026-09-23 spec §W10): money at cents, a count
    # whole, a percent as the 4 dp FRACTION the engine multiplies by (0.9753) — the client
    # renders each through its unit's box rule ("97.53% → 95%", "18 → 20").
    before: Decimal  # 0 when the key was absent
    after: Decimal
    # Defaulted, so the assistant's compact result and older payloads keep validating.
    unit: InputUnit = "money"


class SaleDetailOut(BaseModel):
    security_id: int
    ticker: str
    shares: Decimal
    price: Decimal
    proceeds: Decimal
    cost_basis: Decimal
    gain: Decimal
    term: str
    warnings: list[str]


class EsppSaleDetailOut(BaseModel):
    lot_id: int
    purchase_date: date
    shares: Decimal
    sale_date: date  # the day the leg sells: QD/DD and the term are judged on it (spec §9)
    sale_price: Decimal
    proceeds: Decimal
    # The tax basis: purchase price x shares + the ordinary income (rule I). The 1099-B
    # reports the purchase cost alone; Form 8949 adjusts it.
    adjusted_basis: Decimal
    ordinary_income: Decimal
    capital_gain: Decimal
    term: str
    disposition: str
    warnings: list[str]


class SaleSummaryOut(BaseModel):
    """A scenario's sales in cash terms (2026-09-23 spec §W7).

    `proceeds` is every leg's sale value; `gain` the brokerage gains plus ESPP ordinary and
    capital income; `tax_due` the total tax the SALES add to the stored year — the overrides
    left out, so it equals `delta.total_tax` exactly when the scenario has none; `net_cash`
    is proceeds − tax due and `after_tax_gain` gain − tax due.
    """

    proceeds: Decimal
    gain: Decimal
    tax_due: Decimal
    net_cash: Decimal
    after_tax_gain: Decimal


class WhatIfOut(BaseModel):
    year: int
    baseline: TaxSummaryOut
    scenario: TaxSummaryOut
    delta: WhatIfDelta
    changed_inputs: list[ChangedInput]
    sale_details: list[SaleDetailOut]
    espp_sale_details: list[EsppSaleDetailOut]
    warnings: list[str]
    # Present when the scenario sells something (a brokerage or an ESPP leg); null for an
    # overrides-only scenario. Additive and defaulted (§W7).
    sale_summary: SaleSummaryOut | None = None


# --- the "Will I owe?" tracker (2026-08-21 spec §4). Every figure is computed at read time
# from stored profiles/grants/brackets; nothing below is ever persisted.


class WithholdingLegOut(BaseModel):
    ytd: Decimal
    projected: Decimal


class WithholdingVestOut(BaseModel):
    # Income is the vest BASE (fmv x shares), reported alongside the tax it carries so the
    # card can show what the supplemental/FICA figures were computed on.
    income_ytd: Decimal
    income_projected: Decimal
    supplemental_ytd: Decimal
    supplemental_projected: Decimal
    fica_ytd: Decimal
    fica_projected: Decimal


class WithholdingPartnerLegOut(BaseModel):
    """The partner's SIMULATED salary leg — the primary's `salary` shape plus its OWN check
    grid, because the cadence is their profile's and need not match the primary's."""

    ytd: Decimal
    projected: Decimal
    checks_elapsed: int
    checks_total: int


class WithholdingGridOut(BaseModel):
    """One simulated leg's check grid, summed over its COUNTED checks (2026-09-23 spec §W1–§W2).

    A grid check on or before the person's first paycheck profile pays nothing and is not
    counted, so `checks_total` is the checks after that date and every sum below is over those
    alone. The 401(k) and HSA sums are what payroll would take at these rates BEFORE any 402(g)
    or HSA stop — the reconciliation applies the year's stored limits. `starts_on` is the first
    profile's date when it left grid checks at $0, and `early_checks_note` is the exact
    sentence the payload's `warnings` carries for it, so the card can show it beside the figure
    and keep it out of the folded notes by equality.
    """

    role: Literal["primary", "partner"]
    # The person the leg belongs to: the primary's column (null on a roster-less database) or
    # the one partner the return covers (null when several partners share the folded leg).
    person_id: int | None
    name: str | None
    checks_elapsed: int
    checks_total: int
    first_check: date | None
    starts_on: date | None
    gross_projected: Decimal
    trad_401k_projected: Decimal
    roth_401k_projected: Decimal
    hsa_projected: Decimal
    early_checks_note: str | None = None


class ReconciliationApplyOut(BaseModel):
    """The one write the strip offers (2026-09-23 spec §W3): the RSU row's existing chip, shown
    only when the figures differ — an explicit user action, never applied server-side."""

    key: str
    person_id: int | None
    value: Decimal


class ReconciliationFactsOut(BaseModel):
    """What a row's two figures were built from, for the strip's detail text. Every field is
    null on the rows it does not describe."""

    typed_pay_periods: Decimal | None = None
    typed_checkpoint: Decimal | None = None
    projected_checks: int | None = None
    projected_from: date | None = None  # the first counted check (§W1)
    capped_at: Decimal | None = None  # trad_401k / hsa: the cap that stopped the projection
    future_vest_income: Decimal | None = None  # rsu: the not-yet-vested part, today's quote
    quote_tolerance: Decimal | None = None  # rsu: the income band that never flags
    reference_price: Decimal | None = None  # rsu: the flag's price (close on or before the 1st)
    reference_date: date | None = None  # rsu: that close's date (null: the latest quote)


class ReconciliationRowOut(BaseModel):
    """One typed input against what the app's own records project for it (§W3). `typed` null
    means none of its inputs is entered ("not entered"); `difference` is projected − (typed or
    0); `tax_effect` is the liability with this row's projection laid over the stored rows
    minus the typed liability (positive = more tax); `flagged` is |effect| > 250.00 — for the
    RSU row, the effect priced at the month's reference close inside a ±10 % band (§W3's
    stateless hysteresis), while the figures shown stay on today's quote."""

    key: Literal["salary", "trad_401k", "hsa", "rsu", "espp"]
    person_id: int | None
    person_name: str | None
    label: str
    source: Literal["paycheck", "comp", "espp"]
    typed: Decimal | None
    typed_keys: list[str]
    projected: Decimal
    difference: Decimal
    tax_effect: Decimal
    flagged: bool
    facts: ReconciliationFactsOut
    apply: ReconciliationApplyOut | None = None


class ReconciliationOut(BaseModel):
    """Your typed inputs against your records, per person on the return (§W3). Compute-only:
    nothing is written, and the headline balance stays the one on the typed inputs —
    `balance_if_matched` (liability with every row matched, minus projected withholding) is
    what it would be if they agreed."""

    rows: list[ReconciliationRowOut]
    flagged_count: int
    liability_if_matched: Decimal | None
    balance_if_matched: Decimal | None
    flag_above: Decimal = Decimal("250.00")
    notes: list[str] = Field(default_factory=list)


class SafeHarborOut(BaseModel):
    """The statutory harbor is the LESSER of two legs (2026-08-31 spec C4); either can
    be missing — a first year has no prior return, a refused engine year has no current
    liability — and the surviving leg stands alone. `met` is judged on
    `effective_threshold`, always."""

    # The PRIOR-YEAR leg: 100/110% of last year's total tax. All six fields are None
    # together — a prior year that is missing, not computable under its status, or
    # computed to <= 0 has no leg (each of the last two states warns).
    prior_year: int | None = None
    prior_total_tax: Decimal | None = None
    # The AGI the statutory gate is tested against, and the multiplier it selected. Both
    # are rendered: a threshold that is not 1.10x the number beside it would otherwise
    # read as a bug.
    prior_agi: Decimal | None = None
    multiplier: Decimal | None = None  # 1.10 above the gate, 1.00 at or below it
    threshold: Decimal | None = None  # prior_total_tax x multiplier
    # The status the REFERENCE return was filed under — different from this year's on a
    # wedding year, a labelling matter the card names rather than leaving to wonder.
    prior_filing_status: str | None = None
    # The CURRENT-YEAR leg: 90% of this year's projected liability. None exactly when
    # the engine refused the year (liability_total is null on the card).
    current_year_threshold: Decimal | None = None
    effective_threshold: Decimal  # min of the legs that exist
    met: bool  # projected total withholding >= effective_threshold


class WithholdingJurisdictionOut(BaseModel):
    """One jurisdiction's whole story (2026-09-09 audit item 3): what it will owe, what
    will be withheld for it, and what to do about the difference.

    `liability` and `balance` are null together, exactly when the engine refused the year —
    the withheld figures are still real (they come from profiles, grants and rates), but
    there is nothing honest to compare them against. `remedy_per_check` is null on the
    PAYROLL leg always (FICA is not a W-4 line) and whenever the year's checks are spent;
    it is 0.00 on a refund, because the formula is max(balance, 0) over the checks left.
    `safe_harbor` is null on payroll for the same reason it exists for the other two: the
    statutory harbors are income-tax rules.
    """

    liability: Decimal | None
    withheld_ytd: Decimal
    withheld_projected: Decimal
    balance: Decimal | None  # liability - withheld_projected; positive = will owe
    remedy_per_check: Decimal | None
    safe_harbor: SafeHarborOut | None


class WithholdingJurisdictionsOut(BaseModel):
    """The combined card, split three ways. The three withheld legs add back to
    `WithholdingOut.total` to the cent (payroll is computed as the remainder), and the
    three liabilities to `liability_total` — so no tile can contradict the line under it."""

    federal: WithholdingJurisdictionOut  # income tax incl. capital gains and NIIT
    state: WithholdingJurisdictionOut  # California
    payroll: WithholdingJurisdictionOut  # medicare + social security + SDI, informational


class WithholdingOut(BaseModel):
    year: int
    filing_status: str = SINGLE
    # See TaxSummaryOut: non-empty only for a married year whose tables are not entered.
    brackets_missing_for_status: list[str] = Field(default_factory=list)
    # Null exactly when the engine refused: the withholding legs below are still real
    # (they come from profiles, grants and prices), but there is nothing honest to compare
    # them against.
    liability_total: Decimal | None
    salary: WithholdingLegOut
    vest: WithholdingVestOut
    total: WithholdingLegOut
    balance_projected: Decimal | None  # liability - projected withholding; positive = will owe
    checks_elapsed: int
    checks_total: int
    # --- the partner leg. NULL is a different silence from 0 in all three: `partner_wages`
    # is null when this year's return covers one person (single, MFS, or a household with no
    # partner row) and 0.00 when a partner is ON the return with no W-2 entered; the two
    # withheld fields are null when no tracker row is stored at all — the state that raises
    # the "not entered" warning — and 0.00 only when the user really entered a zero.
    partner_wages: Decimal | None = None
    partner_withheld_fed: Decimal | None = None
    partner_withheld_state: Decimal | None = None
    # "simulated" exactly when the partner has a paycheck profile, "entered" otherwise (the
    # 2026-08-26 fallback, byte-identical). ONE source at a time: in "simulated" the two
    # withheld fields above are still reported — they are stored facts — but they are money
    # in no total, and a warning names the ignoring.
    partner_source: str = PARTNER_ENTERED
    # NULL in "entered" mode. A leg that was never simulated has no figures at all, and
    # 0.00 would read as "simulated, and it came to nothing".
    partner_salary: WithholdingPartnerLegOut | None = None
    # SIGNED: positive is the under-withholding trap (each employer withholds the 0.9%
    # surtax only above 200k of its own wages; a joint return owes it above the status
    # threshold on combined wages), negative is over-withholding, 0.00 is one earner or a
    # table with no surtax tier.
    additional_medicare_gap: Decimal = Decimal("0.00")
    safe_harbor: SafeHarborOut | None
    # NULL when the split is unavailable: the profile in force on some check of the grid
    # carries no federal or no state rate (2026-09-09 audit item 3). Every field above keeps
    # its combined meaning either way — the calendar and the assistant read those.
    jurisdictions: WithholdingJurisdictionsOut | None = None
    warnings: list[str]
    # Each simulated leg's counted-check facts (2026-09-23 spec §W2): the primary's when they
    # have a usable profile, then the partner's when their leg is simulated. Additive and
    # defaulted, so a replayed older payload still validates.
    grids: list[WithholdingGridOut] = Field(default_factory=list)
    # Your typed inputs against Paycheck, Comp and ESPP (2026-09-23 spec §W3, contract
    # §0.4(f)). NULL when the engine refused the year (`liability_total` null) and on the
    # calendar's internal reads, which never ask for it. The Overview reads `flagged_count`
    # and `rows[].tax_effect` only.
    reconciliation: ReconciliationOut | None = None
