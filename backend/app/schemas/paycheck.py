"""Wire shapes for the paycheck module (spec §5).

Money crosses the wire as pydantic Decimals — JSON strings — at the column scale the
router quantized to: salary Numeric(12,2), dental/HSA Numeric(8,2), the five pcts
Numeric(10,9). The waterfall lines are computed 2dp Decimals (strings too).

The pct fields wear `Pct9`, IMPORTED from the espp schemas rather than re-declared: it is
one shared serializer for one shared column type (Numeric(10,9)), and a second copy could
drift. See its definition for why a plain-format serializer is mandatory — a zero comes
back from the driver as Decimal("0E-9"), which no JS decimal parser reads as a number.
"""

from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer

from app.schemas.espp import Pct9

# `Pct9`'s NULLABLE twin, for the two withholding-split columns: same plain-notation fix
# (a stored zero comes back from the driver as Decimal("0E-9"), which no JS decimal parser
# reads as a number), but a null has to stay a null — `format(None, "f")` raises, so the
# serializer cannot be Pct9's.
Pct9Opt = Annotated[
    Decimal | None,
    PlainSerializer(
        lambda v: None if v is None else format(v, "f"),
        return_type=str | None,
        when_used="json",
    ),
]

# The people PK is an int4: an out-of-range id would reach asyncpg as a bare DataError
# (a 500 on a plain create), so it is fenced at the boundary — api/paycheck.py's IdPath
# precedent, applied to the one person field that arrives in a BODY rather than a query.
INT32_MAX = 2**31 - 1


class ProfileIn(BaseModel):
    # Absent = the primary person: the wire's back-compat rule, since every pre-P3 caller
    # passes nothing and means the one earner the app modeled.
    person_id: int | None = Field(default=None, ge=1, le=INT32_MAX)
    effective_date: date
    annual_salary: Decimal
    # The sheet's hardcoded 24 (semi-monthly), as a default rather than a constant.
    pay_periods_per_year: int = 24
    trad_401k_pct: Decimal = Decimal("0")
    roth_401k_pct: Decimal = Decimal("0")
    after_tax_401k_pct: Decimal = Decimal("0")
    espp_pct: Decimal = Decimal("0")
    withholding_pct: Decimal = Decimal("0")
    dental_vision_per_check: Decimal = Decimal("0")
    hsa_per_check: Decimal = Decimal("0")
    # 'none' | 'self' | 'family'; the default matches the column's server_default, so an
    # old client that never sends it stores exactly what the migration backfilled.
    hsa_coverage: str = "self"
    # The employer 401(k) match policy (spec §2.1). The defaults match the columns'
    # server_default, so an old client that never sends them stores exactly what the
    # migration backfilled — no match at all.
    match_rate_1: Decimal = Decimal("0")
    match_band_1: Decimal = Decimal("0")
    match_rate_2: Decimal = Decimal("0")
    match_band_2: Decimal = Decimal("0")
    # The employer HSA policy (2026-09-07 spec): an annual deposit for the employee's own
    # coverage plus a per-head add-on for each ADDITIONAL covered individual. Same rule as
    # the match defaults — an old client that never sends them stores no employer deposit.
    hsa_employer_annual: Decimal = Decimal("0")
    hsa_employer_per_dependent: Decimal = Decimal("0")
    hsa_dependents: int = 0
    # The all-in rate above, split by jurisdiction (2026-09-09 audit item 3). OPTIONAL and
    # None by default: absent is not zero — the withholding tracker splits its balance only
    # when BOTH are entered, and prices neither jurisdiction at 0% when they are not.
    fed_withholding_pct: Decimal | None = None
    state_withholding_pct: Decimal | None = None
    notes: str | None = None


class ProfileUpdate(BaseModel):
    # Every stored column here is NOT NULL except `notes`, so an explicit null is a
    # no-op on all of them (the house PATCH convention) — only `notes` really clears.
    # `person_id` is deliberately ABSENT: a profile does not change owner, and pydantic
    # drops the unknown key rather than 422ing on a client that sends one back.
    effective_date: date | None = None
    annual_salary: Decimal | None = None
    pay_periods_per_year: int | None = None
    trad_401k_pct: Decimal | None = None
    roth_401k_pct: Decimal | None = None
    after_tax_401k_pct: Decimal | None = None
    espp_pct: Decimal | None = None
    withholding_pct: Decimal | None = None
    dental_vision_per_check: Decimal | None = None
    hsa_per_check: Decimal | None = None
    hsa_coverage: str | None = None
    match_rate_1: Decimal | None = None
    match_band_1: Decimal | None = None
    match_rate_2: Decimal | None = None
    match_band_2: Decimal | None = None
    hsa_employer_annual: Decimal | None = None
    hsa_employer_per_dependent: Decimal | None = None
    hsa_dependents: int | None = None
    # The one pair besides `notes` whose explicit null really CLEARS (they are nullable
    # columns): a paystub figure the user no longer stands behind has to be removable, and
    # the profile form sends the whole row on both verbs.
    fed_withholding_pct: Decimal | None = None
    state_withholding_pct: Decimal | None = None
    notes: str | None = None


class ProfileOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    # The owner. Every profile has one (NOT NULL); the list stays a single ordered list
    # and the UI groups it by this.
    person_id: int
    effective_date: date
    annual_salary: Decimal
    pay_periods_per_year: int
    trad_401k_pct: Pct9
    roth_401k_pct: Pct9
    after_tax_401k_pct: Pct9
    espp_pct: Pct9
    withholding_pct: Pct9
    dental_vision_per_check: Decimal
    hsa_per_check: Decimal
    hsa_coverage: str
    match_rate_1: Pct9
    match_band_1: Decimal
    match_rate_2: Pct9
    match_band_2: Decimal
    hsa_employer_annual: Decimal
    hsa_employer_per_dependent: Decimal
    hsa_dependents: int
    # NULL means "no figure from a paystub", never 0% (2026-09-09 audit item 3).
    fed_withholding_pct: Pct9Opt
    state_withholding_pct: Pct9Opt
    # Is THIS the row `_default_profile` would pick for its owner today (spec §2.3)? The
    # Settings summary and the Paycheck page must never disagree about whose policy is live,
    # so the server answers once instead of both clients re-deriving it.
    in_force: bool
    notes: str | None


class PaceHalfOut(BaseModel):
    """One purchase-year window on the ESPP row (2026-09-06 spec §1.6)."""

    model_config = ConfigDict(from_attributes=True)

    label: str
    start: date
    end: date
    amount: Decimal
    source: str  # 'entered' | 'estimated'
    basis: str | None  # 'paydays' | 'months'; null on an entered half


class PaceItemOut(BaseModel):
    """One contribution line annualized from the profile in force, against the cap the
    user entered for the current year (2026-08-27 spec §4.5).

    `limit` and `ratio` are null together and mean "nothing entered for this key this
    year" — the page renders a call-to-action, never a fabricated cap. `ratio` is a 4 dp
    fraction and `tone` was judged on exactly that value, so the badge and the percentage
    can never disagree.
    """

    model_config = ConfigDict(from_attributes=True)

    key: str
    label: str
    annualized: Decimal
    limit: Decimal | None
    ratio: Decimal | None
    tone: str
    # 'annualized' | 'window' — what `annualized` holds: a year at this rate, or the ESPP
    # row's purchase-year window total (spec §1.6).
    measure: str
    # The practical cap, the contribution dollars that can ever buy stock under the entered
    # limit, and the ratio the TONE was judged on — ESPP only, so the verdict can never
    # disagree with the tick beside it.
    soft_limit: Decimal | None
    # Which price the cap assumed (2026-12-06 spec §8): 'quote' is limit x ceil2((1 - d) x
    # min(subscription, quote)) / subscription ("at today's price"); 'subscription' is
    # limit x (1 - d) ("while the price stays above your subscription price"). Null exactly
    # when soft_limit is null.
    soft_limit_basis: Literal["quote", "subscription"] | None = None
    soft_ratio: Decimal | None
    window_label: str | None
    halves: list[PaceHalfOut] | None
    # Always null since 2026-09-23 spec §W1 (nothing borrows a profile any more); kept so an
    # older reader of the wire still parses.
    backfilled_from: date | None
    # The person's first profile's date when paydays on or before it were left out of the
    # window (§W1) — the strip's "Nothing counts before Sep 1" note. Additive, defaulted.
    starts_on: date | None = None
    projected_full_year: Decimal | None
    projected_excess: Decimal | None
    # The ESPP percentage the projection used, so the note line can print "At your current
    # 12%" without re-deriving it from the profile.
    current_rate: Decimal | None
    # 415(c) only, and only when it is > 0.
    employer_match: Decimal | None
    # The HSA row's twin: the year's employer deposit, null unless it is > 0.
    employer_hsa: Decimal | None
    # `annualized`'s own twin (spec §2.6): what is already behind today, against the
    # projected year end beside it. Null on a row nobody walked.
    so_far: Decimal | None
    # The window's tail and the election that lands on the cap across it (2026-09-09 audit
    # item 5). The first two ride every walked row — one walk, one answer to "how much year
    # is left". `to_cap_rate` is the 402(g) row's TOTAL elective rate (traditional + Roth, a
    # 9 dp fraction) and `to_cap_per_check` is the HSA row's employee amount; each is floored
    # so the projection built from it lands at or under the cap and the ratio reads 1.0000.
    # 0 means "no room left", null means the question has no answer — nothing walked, no cap
    # entered, or no paydays left this year. A client may SUBTRACT its own Roth rate from
    # `to_cap_rate`; nothing else here is safe to re-derive from a salary.
    remaining_checks: int | None
    remaining_gross: Decimal | None
    # Pct9Opt, not a bare Decimal: a rate quantized to 9 dp is Decimal("0E-9") when there is
    # no room left, and "0E-9" is a string no JS decimal parser reads — the client's exact
    # arithmetic THROWS on it, mid-render (the module docstring's warning, earned again).
    to_cap_rate: Pct9Opt
    to_cap_per_check: Decimal | None


class BreakdownOut(BaseModel):
    """One check, in the sheet's waterfall order, plus the monthly roll-up.

    Every line is a display value (2dp HALF_UP) of a full-precision chain, so the lines
    may not reconcile to `net_pay` by a cent — `net_pay` is the authoritative one.
    """

    profile: ProfileOut
    gross: Decimal
    trad_401k: Decimal
    dental_vision: Decimal
    hsa: Decimal
    taxable: Decimal
    withholding: Decimal
    post_tax: Decimal
    roth_401k: Decimal
    after_tax_401k: Decimal
    espp: Decimal
    net_pay: Decimal
    monthly_net: Decimal
    # The employer's 401(k) match for ONE check — never a waterfall line, because it is not
    # part of this pay; the page prints it as a muted note under the waterfall (spec §2.3).
    employer_match: Decimal
    warnings: list[str]
    # The contribution-pace rows for THIS profile against the current year's entered
    # limits. Empty only if the profile somehow yields no rows at all — the two 401(k)
    # rows are unconditional.
    pace: list[PaceItemOut]
    # 2026-09-23 spec §B1: does THIS person's pace strip grade the household's stored ESPP
    # purchases? The ESPP tables have no owner column (income INC-21), so the stored periods
    # belong to the people enrolled in any profile, or to the primary when nobody is.
    espp_participant: bool
    # Those participants' names, primary first: whose plan the ESPP presets model.
    espp_participants: list[str]


class ProfileOverrides(BaseModel):
    """The knobs of a `POST /preview` scenario (2026-09-03 planning-sandboxes spec §13).

    Every field optional; unknown keys are REFUSED (`extra='forbid'`), so a mistyped knob
    422s instead of silently modelling the base profile. Values are validated in the router
    by the WRITERS' own helpers, word for word — a scenario obeys exactly the rules a stored
    row does, and its 422s read exactly like theirs.
    """

    model_config = ConfigDict(extra="forbid")

    annual_salary: Decimal | None = None
    pay_periods_per_year: int | None = None
    trad_401k_pct: Decimal | None = None
    roth_401k_pct: Decimal | None = None
    after_tax_401k_pct: Decimal | None = None
    espp_pct: Decimal | None = None
    withholding_pct: Decimal | None = None
    dental_vision_per_check: Decimal | None = None
    hsa_per_check: Decimal | None = None
    hsa_coverage: str | None = None
    match_rate_1: Decimal | None = None
    match_band_1: Decimal | None = None
    match_rate_2: Decimal | None = None
    match_band_2: Decimal | None = None
    hsa_employer_annual: Decimal | None = None
    hsa_employer_per_dependent: Decimal | None = None
    hsa_dependents: int | None = None


class PreviewIn(BaseModel):
    # The base: the same two selectors GET /breakdown takes — an explicit row wins, absent
    # means the primary's profile in force (the wire's back-compat rule).
    profile_id: int | None = Field(default=None, ge=1, le=INT32_MAX)
    person_id: int | None = Field(default=None, ge=1, le=INT32_MAX)
    overrides: ProfileOverrides = Field(default_factory=ProfileOverrides)


class PreviewLines(BaseModel):
    """The eleven waterfall lines plus `savings` (trad + Roth + after-tax + ESPP + HSA — the
    figure the projection consumes), each a 2dp display value of the full-precision chain.
    In a delta block every field is the difference of two such figures, so the Δ column can
    never contradict its neighbours."""

    gross: Decimal
    trad_401k: Decimal
    dental_vision: Decimal
    hsa: Decimal
    taxable: Decimal
    withholding: Decimal
    post_tax: Decimal
    roth_401k: Decimal
    after_tax_401k: Decimal
    espp: Decimal
    net_pay: Decimal
    savings: Decimal


class PreviewBlock(BaseModel):
    baseline: PreviewLines
    scenario: PreviewLines
    delta: PreviewLines


class PreviewPace(BaseModel):
    baseline: list[PaceItemOut]
    scenario: list[PaceItemOut]


class ChangedField(BaseModel):
    """One profile field the scenario moved — `before`/`after` as plain text because the
    fields are mixed (money, a 9dp fraction, an integer, a coverage tier)."""

    key: str
    label: str
    before: str
    after: str


class PreviewOut(BaseModel):
    profile: ProfileOut
    per_check: PreviewBlock
    # Scaled server-side on the full-precision chain by the profile's OWN cadence (each side
    # its own — a scenario may change pay_periods_per_year), then quantized.
    monthly: PreviewBlock
    annual: PreviewBlock
    pace: PreviewPace
    changed: list[ChangedField]
    # Scenario-side advisories only (CONTRIBUTIONS_WARNING / NEGATIVE_NET_WARNING).
    warnings: list[str]
    # BreakdownOut's pair, for the same person (2026-09-23 spec §B1): whether the stored ESPP
    # purchases are theirs to grade, and whose plan the ESPP presets model.
    espp_participant: bool
    espp_participants: list[str]
