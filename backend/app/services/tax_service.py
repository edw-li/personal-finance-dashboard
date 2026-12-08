"""The sheet's tax engine: progressive bracket walk + capital-gains stacking (spec §9).

Pure module — no DB, no HTTP, no FastAPI. Everything is full-precision Decimal; rounding
is the schema layer's job (money 2dp, effective rates 6dp via `money.quantize_pct`), so
the engine never quantizes an intermediate the sheet did not quantize.

The canonical model is the clean shape the workbook's own "Total Income" row uses in every
year (2024's whole column follows it), plus one deliberate correction the sheet made in NO
year: state AGI carries `cg_amount`, because California taxes capital gains and all
dividends as ordinary income and the sheet's state chain silently dropped them (2026-08-25
spec §1 — for a CG year the app's state tax is >= the sheet's, on purpose, in every year
unconditionally). The 2026-08-31 completeness batch (spec C1–C3) adds three more
deliberate corrections the sheet never made: NIIT computed as an explicit line over base
CG rates (the sheet folded 3.8% into brackets 2/3), capital_loss_deductions wired into
AGI (the sheet modelled the line and read it nowhere), and the SALT phase-down tested on
true MAGI. The other three year-columns also carry hand-edit drift (a stray literal,
capital gains folded into AGI, a stale hardcoded deduction);
`backend/tests/test_tax_service.py` pins the canonical outputs AND reproduces each
drifted/divergent sheet value to the cent, so no difference is accidental. Precedent:
Plan 3's savings-rate line and Plan 4's Unrealized column shipped the principled formula
over the sheet's the same way.

Stored input values are authoritative for the breakdown with ONE class of exception
(2026-09-11 spec §1.3): the nine derived totals are never read from storage at all. The
engine rebuilds them from their components through `materialize_person` /
`materialize_household`, so a stale or fabricated total handed in by any caller is
overwritten rather than taxed. `derive_suggestions` is what remains advisory — one
chip, the capital-loss carryforward, and nothing is ever auto-applied server-side.

Outputs are full-precision and UNBOUNDED: a product of two API-bounded inputs (treasuries ×
exempt-pct, each up to 10^10) reaches ~10^20, and an effective rate over a near-zero base
~10^24. So the schema layer must quantize money with a plain `Decimal.quantize` — never
money.py's bounded `quantize_money` — and range-guard rates before `quantize_pct`; with
either guard skipped, a GET raises on data the API itself accepted.
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal

from app.tax_keys import (
    DERIVED_COMPONENTS,
    HOUSEHOLD_DERIVED_KEYS,
    JURISDICTIONS,
    MARRIED_JOINT,
    MARRIED_SEPARATE,
    SINGLE,
    is_derived_key,
)

ZERO = Decimal("0")

# (rate, threshold), where the threshold is the bracket's inclusive FLOOR.
Bracket = tuple[Decimal, Decimal]

JURISDICTION_WARN_MISSING = "no {j} brackets for {year}: {j} tax computed as 0"
MISSING_INPUTS_WARNING = "missing inputs defaulted to 0: {keys}"
# Its own sentence, not a name inside the muted list above (2026-09-09 spec 4e): with
# neither deduction stored the engine taxes AGI in full, which is the single largest way a
# freshly created year can be wrong, and "standard_deduction" buried among twenty other key
# names reads like housekeeping. The two keys are REMOVED from the muted list when this
# fires, so nothing is said twice. `src/components/taxes/SummaryPanel.tsx` matches its
# opening words to render it in the advisory register.
DEDUCTION_KEYS = ("standard_deduction", "itemized_deduction")
DEDUCTION_MISSING_WARNING = (
    "No standard or itemized deduction entered for {year} — federal tax is overstated"
)
NEGATIVE_STATE_TAX_WARNING = "state tax negative after exemption credits"
# Both are ADVISORY: a GET never rejects stored data, so the value is used verbatim
# either way. `{value}`/`{cap}` arrive pre-formatted via `f"{d.normalize():f}"` — plain
# .normalize() alone would render -13000 as "-1.3E+4".
CAPITAL_LOSS_POSITIVE_WARNING = (
    "capital_loss_deductions is stored positive ({value}) — the deductible capital loss "
    "is entered negative; used verbatim"
)
CAPITAL_LOSS_LIMIT_WARNING = (
    "capital_loss_deductions ({value}) exceeds the statutory cap ({cap}); used verbatim"
)
NIIT_WARNING = (
    "stored capital-gains rate(s) {rates} appear to fold the NIIT surcharge in — "
    "NIIT is computed as its own line; store the base rates 0.15/0.2"
)

# Which deduction a return takes (2026-12-07 filing-status spec §7.1). `best` is the rule
# the engine has always applied — the larger of the two, the choice any filer makes for
# themselves. The forced modes exist for married filing separately, where the statute takes
# the choice away: if one spouse itemizes, the other must too (IRC §63(c)(6)(A)), so the
# comparison prices every separate return under BOTH rules and keeps the cheaper pair.
DEDUCTION_BEST = "best"
DEDUCTION_STANDARD = "standard"
DEDUCTION_ITEMIZED = "itemized"
DEDUCTION_MODES = (DEDUCTION_BEST, DEDUCTION_STANDARD, DEDUCTION_ITEMIZED)
# A programming error, not a data state: callers pass one of the constants above, never a
# stored value, so an unknown mode raises instead of degrading to a guess.
UNKNOWN_DEDUCTION_MESSAGE = "deduction must be one of {modes}; got {mode!r}"

# NIIT (2026-08-31 spec C2): 3.8% of the smaller of net investment income and the MAGI
# excess over the status threshold — an explicit line since this batch. The sheet instead
# folded the surcharge into CG bracket rates 2/3 (15 -> 18.8, 20 -> 23.8, cached from an
# IF(agi > 200000, ...)); migration f7d3b2a91c40 rewrote the exact folded pair back to
# base rates, the importer translates them on every apply, and `niit_advisory` flags any
# leftover — three guards over the ONE pair below, so a folded table can never silently
# double-charge.
NIIT_RATE = Decimal("0.038")
NIIT_AGI_THRESHOLD = Decimal("200000")
# Statutory and non-indexed (audit §5), so constants rather than data: MFJ is 250000 and
# MFS 125000, neither of which is "2x single". An unknown status reads single's figure —
# this is a pure read over stored data and must never raise on it.
NIIT_AGI_THRESHOLDS: dict[str, Decimal] = {
    SINGLE: NIIT_AGI_THRESHOLD,
    MARRIED_JOINT: Decimal("250000"),
    MARRIED_SEPARATE: Decimal("125000"),
}
FOLDED_CG_RATES = (Decimal("0.188"), Decimal("0.238"))
BASE_CG_RATES = (Decimal("0.15"), Decimal("0.20"))
# Decimal hashes by VALUE, so a Numeric(7,4)-scaled 0.1880 hits the 0.188 key.
FOLDED_TO_BASE_CG = dict(zip(FOLDED_CG_RATES, BASE_CG_RATES, strict=True))

# Suggestions land in tax_inputs, Numeric(14,4).
SUGGESTION_QUANTUM = Decimal("0.0001")
# The sheet divides annual salary by a hardcoded 24 — `pay_periods` is the number of
# semi-monthly periods in the WHOLE year, 24 for a full year, including those still to come
# (2026-09-23 spec §W2): the withholding side always projects the full year, so a
# year-to-date count here would put the two halves of "Will I owe?" on different bases.
PAYCHECKS_PER_YEAR = Decimal("24")
# The SALT cap's steps under the 2025 reconciliation act's amendment of IRC §164(b)(7)
# (2026-12-07 filing-status spec §7.3). Statutory constants in code, bracket values as
# data — the same split the SALT cap has always used:
#   - through 2024: 10000, with nothing to phase down (the cap already IS the floor);
#   - 2025: 40000, phased down above 500000 of MAGI;
#   - 2026: 40400 and 505000;
#   - 2027-2029: each 101% of the year before, UNROUNDED, until the IRS publishes the
#     year's pair — the published figures then replace the computed ones here;
#   - 2030 on: 10000 again, with no phase-down.
SALT_CAP_FIRST_RAISED_YEAR = 2025
SALT_CAP_LAST_RAISED_YEAR = 2029
SALT_CAP_BEFORE = Decimal("10000")
SALT_CAP_FROM = Decimal("40000")
SALT_PHASEDOWN_MAGI = Decimal("500000")
SALT_INDEXED_BASE_YEAR = 2026
SALT_CAP_2026 = Decimal("40400")
SALT_PHASEDOWN_MAGI_2026 = Decimal("505000")
SALT_INDEX_FACTOR = Decimal("1.01")
# Above the threshold a raised cap sheds 30 cents per dollar of MAGI, never falling below
# the 10000 base. Filing separately the threshold is halved, but the rate and the floor act
# on the FULL cap, and the separate return then takes half of the result (`salt_cap`).
SALT_PHASEDOWN_RATE = Decimal("0.30")
SALT_PHASEDOWN_FLOOR = Decimal("10000")
# The deductible capital LOSS per return (halved filing separately). TWO consumers, one
# constant: derive_suggestions clamps its SUGGESTION to it, and compute_breakdown warns
# (never clamps) when a stored value exceeds it — the engine walks stored data verbatim.
CAPITAL_LOSS_LIMIT = Decimal("3000")
# Married-filing-separately halves the per-return statutory figures.
MFS_HALF = Decimal("2")

# Every input key `compute_breakdown` reads, in tax_keys definition order (== the order
# the inputs form renders), so the missing-key warning reads like the form. The three
# per-status figures (tax_keys.STATUS_FIGURE_KEYS: standard_deduction,
# state_standard_deduction, state_exemption_credits) are no longer definitions since
# 2026-12-07 — they live in `tax_status_figures` — but the feed merges them into the
# engine's dict under these same keys, so they keep their place here, and the warning
# still names one that is missing where the form used to show it.
ENGINE_INPUT_KEYS: tuple[str, ...] = (
    "latest_w2_income",
    "other_w2_income",
    "stcg_total",
    "stcg_standard",
    "unqualified_dividends",
    "unq_div_us_treasuries_etf",
    "unq_div_state_exempt_pct",
    "interest_total",
    # Read by the STATE chain alone (spec 4b): California exempts interest on US Treasury
    # obligations, and the federal chain already has it inside interest_total.
    "interest_us_treasuries",
    "other_income_1099",
    "trad_401k_contributions",
    "hsa_contributions",
    "hsa_contributions_employer",
    "capital_loss_deductions",
    "other_pretax_deductions",
    "standard_deduction",
    "itemized_deduction",
    # BELOW the line since 2026-09-09 (spec 4h): the QBI deduction is taken whether or not
    # the filer itemizes, so the engine reads it directly rather than through the itemized
    # total. It kept its `itemized_` key name — renaming a stored key is a data migration
    # for a label the definition row already carries.
    "itemized_sec199a_div",
    "state_standard_deduction",
    "state_exemption_credits",
    "ltcg_total",
    "ltcg_brokerage",
    "qualified_dividends",
    "other_capital_gains",
)

# What is left ADVISORY once the nine totals are computed (2026-09-11 spec §1.2): a
# prior-year capital-loss carryforward is a real number no formula knows, so it keeps its
# chip and stays typeable. The other nine moved to `materialize_person` /
# `materialize_household`, which own them outright.
SUGGESTION_KEYS: tuple[str, ...] = ("capital_loss_deductions",)

# The synthetic key the engine carries its earner-summed W-2 wages under (spec §1.3). It is
# deliberately NOT a tax_keys definition and never in ENGINE_INPUT_KEYS: nothing stores it,
# nothing serializes it, and no form row offers it. It exists so `_federal_agi` and MAGI can
# read ONE wage figure that came from the per-person bundles rather than re-summing two
# per-person totals the flat dict may not even carry.
W2_INCOME_KEY = "w2_income"


def walk(brackets: list[Bracket], income: Decimal) -> Decimal:
    """Progressive bracket walk (the sheet's `calculateTaxes`).

    `brackets` is [(rate, threshold), ...]; thresholds are inclusive floors and are sorted
    defensively here (the API validates ascending order with thresholds[0] == 0). A
    threshold belongs to the bracket BELOW it, so 2024 federal tax on exactly 11600 is
    1160. Non-positive income is 0 — the sheet never taxes a loss. Full precision.
    """
    if income <= 0:
        return ZERO
    ordered = sorted(brackets, key=lambda bracket: bracket[1])
    total = ZERO
    for index, (rate, floor) in enumerate(ordered):
        if income <= floor:
            break
        ceiling = ordered[index + 1][1] if index + 1 < len(ordered) else income
        total += (min(income, ceiling) - floor) * rate
    return total


def stack(brackets: list[Bracket], base: Decimal, amount: Decimal) -> Decimal:
    """Capital-gains stacking (the sheet's `calculateCGTaxes`).

    The gains occupy the interval [max(base, 0), max(base, 0) + amount] of the CG bracket
    space, so ordinary taxable income decides which CG rates they meet. Non-positive
    amount is 0; a negative base clamps to 0 rather than sliding the gains below the
    first bracket. Full precision.

    `compute_breakdown` has passed a base clamped at 0 since 2026-09-09 (spec 4a) — an
    unused deduction now reduces the AMOUNT instead — so the clamp here is a belt for
    direct callers, not the engine's working path.
    """
    if amount <= 0:
        return ZERO
    ordered = sorted(brackets, key=lambda bracket: bracket[1])
    low = max(base, ZERO)
    high = low + amount
    total = ZERO
    for index, (rate, floor) in enumerate(ordered):
        ceiling = ordered[index + 1][1] if index + 1 < len(ordered) else high
        segment_low = max(low, floor)
        segment_high = min(high, ceiling)
        if segment_high > segment_low:
            total += (segment_high - segment_low) * rate
    return total


def _federal_agi(value: Callable[[str], Decimal]) -> Decimal:
    """Federal AGI, the sheet's clean model (rows 96-99) plus one correction.

    ONE definition with two direct consumers — `compute_breakdown`'s income chain and
    `_magi` — and through them the state chain, the NIIT threshold test and the SALT
    phase-down. Term order is the canonical formula's, so the goldens pin it to the cent.
    The wage term is the SYNTHETIC `w2_income` key since 2026-09-11 (spec §1.3): it is the
    sum of the earner bundles' `w2_wages`, each of which was rebuilt from that person's own
    components, because latest+other summed across a household is not a figure any person
    has. `compute_breakdown` sets it before this is ever called; `materialize_household`
    fills it in for a standalone caller working from one dict.

    capital_loss_deductions joined AGI on 2026-08-31 (spec C3): the sheet modelled the
    line but no output formula ever read it — a modelled deduction the workbook silently
    dropped. Stored <= 0 by the suggestion's convention and used verbatim either way
    (compute_breakdown warns on a positive or over-cap value, never rejects it); the state
    chain inherits it here, matching CA's conformity on the $3k rule, and MAGI inherits it
    through `_magi`.
    """
    return (
        (
            value(W2_INCOME_KEY)
            + value("stcg_total")
            + value("unqualified_dividends")
            + value("interest_total")
            + value("other_income_1099")
        )
        - (
            value("trad_401k_contributions")
            + value("hsa_contributions")
            + value("hsa_contributions_employer")
            + value("other_pretax_deductions")
        )
        + value("capital_loss_deductions")
    )


def _cg_amount(value: Callable[[str], Decimal]) -> Decimal:
    """The netted capital-gains amount (sheet rows 118-120) — ONE definition for its four
    consumers: the federal CG stack, state AGI, the NIIT base and `_magi`'s MAGI.

    A long-term LOSS nets against qualified dividends + other gains only while the net
    stays positive; otherwise the sheet drops it here (the deductible remainder is the
    capital_loss_deductions line, which reaches AGI via `_federal_agi`).
    """
    ltcg = value("ltcg_total")
    netted = ltcg + value("qualified_dividends") + value("other_capital_gains")
    if ltcg > 0:
        return netted
    if ltcg < 0 and netted > 0:
        return netted
    return value("qualified_dividends") + value("other_capital_gains")


def _true_agi(value: Callable[[str], Decimal]) -> Decimal:
    """AGI as a 1040 reports it: the ordinary chain plus the netted gains.

    `_federal_agi` is deliberately ORDINARY AGI — the income the federal brackets are
    walked over — because the sheet's chain keeps preferential income out of it and stacks
    it separately. That is a bracket-walking device, not a definition of AGI: long-term
    gains and qualified dividends are inside AGI on every real return. This is the figure
    the summary reports as the federal Base and divides the federal effective rate by
    (2026-09-09 spec 4f), and the same quantity the NIIT threshold and the SALT phase-down
    are judged on. It inherits capital_loss_deductions through `_federal_agi` (spec C3).
    """
    return _federal_agi(value) + _cg_amount(value)


def _magi(value: Callable[[str], Decimal]) -> Decimal:
    """Modified AGI — the base the NIIT threshold test and the SALT phase-down are
    statutorily judged on (2026-08-31 spec C1).

    It IS `_true_agi` today: the app models no addback (no foreign earned income
    exclusion, no excluded savings-bond interest) that would sit between the two. The name
    is kept separate because the day one is modelled, only this function moves.
    """
    return _true_agi(value)


@dataclass(frozen=True)
class EarnerWages:
    """One person's W-2 wage bundle for the per-earner payroll walks (spec §5.3).

    THREE fields, not one, because the sheet's FICA bases differ per family: Social
    Security and Medicare run on wages net of HSA *and* the other pre-tax deductions,
    while CA SDI subtracts dental/vision alone (the CA quirk in the FICA note below). A
    single `w2_wages` scalar could not reproduce both, so each earner carries the two
    pre-tax legs and the engine derives the bases here — one definition, two consumers,
    exactly as the aggregate path did.
    """

    w2_wages: Decimal
    pretax_hsa: Decimal = ZERO
    other_pretax: Decimal = ZERO
    # The ESPP ordinary income inside `w2_wages` (2026-09-23 spec §W6): a §423 disposition's
    # ordinary income is W-2 box-1 income — income-tax wages, so it stays in `w2_wages` — but
    # NOT Medicare / Social Security wages (IRC §3121(a)(22)), and California's SDI base follows
    # the FICA one here. Both payroll bases below subtract it. ZERO on every year whose ESPP
    # component is 0, which is every golden and every stored year on the 09-23 data.
    espp_ordinary: Decimal = ZERO
    # The per-worker tables THIS earner walks instead of the year's defaults (2026-09-11
    # spec §2.2), keyed by jurisdiction — only ever `tax_keys.PER_WORKER_JURISDICTIONS`,
    # because Social Security's wage base and California's SDI (or the employer Voluntary
    # Plan standing in for it) are levied per worker while every other table is per return.
    #
    # A plain dict on a frozen dataclass: the field cannot be rebound, and nothing in this
    # module mutates the mapping it is handed. Empty — the default — means "walk the year's
    # tables", which is what every bundle the engine synthesizes carries, so the golden path
    # never reads a `payroll_tables` that is not `{}`.
    #
    # Out of `__eq__` and `__hash__` both: a frozen dataclass is hashable, and a dict field
    # inside the hash would make every bundle raise TypeError in a set or a dict key. Two
    # bundles are the same WAGES; which schedule they walk is the year's business, not the
    # person's identity.
    payroll_tables: Mapping[str, list[Bracket]] = field(
        default_factory=dict, hash=False, compare=False
    )

    @property
    def fica_wages(self) -> Decimal:
        """The Medicare / Social Security base for this person: pre-tax deductions and the
        ESPP ordinary income out (§W6)."""
        return self.w2_wages - (self.pretax_hsa + self.other_pretax + self.espp_ordinary)

    @property
    def sdi_wages(self) -> Decimal:
        """The CA SDI base: dental/vision out, HSA deliberately left IN, ESPP ordinary income
        out (§W6)."""
        return self.w2_wages - self.other_pretax - self.espp_ordinary


def earner_from_inputs(
    values: Mapping[str, Decimal],
    payroll_tables: Mapping[str, list[Bracket]] | None = None,
) -> EarnerWages:
    """One person's bundle from THEIR OWN input rows — the exact composition
    `compute_breakdown` synthesizes when `earners` is None, so the API can build a
    two-earner list without a second definition of "what a W-2 is".

    It materializes the bucket FIRST (2026-09-11 spec §1.3), so `w2_wages` and
    `other_pretax` can only ever be this person's own components rolled up. That is what
    closes the last door: on the single-earner path the engine synthesizes its one bundle
    through here, so no caller — not even a direct one — can hand the payroll walks a
    typed W-2 total.

    `payroll_tables` is this person's own per-worker tables (spec §2.2), which are not
    built from their rows at all — they are bracket data the assembly looks up beside
    them. None and `{}` are the same instruction: walk the year's defaults.
    """
    materialized = materialize_person(values)

    def value(key: str) -> Decimal:
        found = materialized.get(key)
        return ZERO if found is None else found

    return EarnerWages(
        w2_wages=value("latest_w2_income") + value("other_w2_income"),
        pretax_hsa=value("hsa_contributions") + value("hsa_contributions_employer"),
        other_pretax=value("other_pretax_deductions"),
        espp_ordinary=value("w2_espp_sale_component"),
        payroll_tables=payroll_tables or {},
    )


def shift_earners(
    earners: list[EarnerWages] | None,
    primary_after: Mapping[str, Decimal],
) -> list[EarnerWages] | None:
    """Re-base a wage-bundle list onto a what-if scenario's inputs.

    Every what-if leg is the PRIMARY person's — their brokerage lots, their ESPP lots, the
    app models no partner equity — so the whole wage delta lands on the FIRST bundle and
    the partner's own wage base is untouched beside it. `None` (and an empty list) passes
    straight through, so a single-earner year keeps taking the engine's own synthesis
    path and stays byte-identical.

    `primary_after` is the primary's own COMPONENT bucket with the scenario's deltas
    already in it (the caller builds it), and the head bundle is simply re-materialized
    from it. Before 2026-09-11 this added deltas of the derived totals onto the old
    bundle; there are no stored totals to take a delta of any more, and re-running the one
    definition of "what a W-2 is" cannot drift from it.

    The head is built through `earner_from_inputs` with the primary's OWN per-worker
    tables handed back to it: a what-if moves WAGES, and everything about the primary that
    is not a wage — their own tables (spec §2.2) — survives the rebuild. One door, so the
    scenario's bundle cannot be composed any differently from the baseline's.
    """
    if not earners:
        return earners
    rebased = earner_from_inputs(primary_after, earners[0].payroll_tables)
    return [rebased, *earners[1:]]


@dataclass(frozen=True)
class EarnerPayroll:
    """One earner's line of ONE per-worker payroll tax (2026-09-11 spec §2.2).

    The same four figures the aggregate reports, for one person, plus which table produced
    them. `taxable_wages` follows that jurisdiction's aggregate convention applied per
    earner — Social Security's capped base, SDI's uncapped one — so the aggregate really is
    the sum of these rather than a second, differently-shaped walk.
    """

    w2_income: Decimal
    taxable_wages: Decimal
    tax: Decimal
    effective_rate: Decimal | None
    own_table: bool


@dataclass
class JurisdictionResult:
    """One tax family's line; the fields that family does not have stay None.

    Income taxes carry agi/taxable_income, wage taxes carry w2_income/taxable_wages, and
    capital gains carry taxable_income (the ordinary income the gains stack on top of)
    plus gains_amount. The NIIT line borrows the capital-gains shape: gains_amount is net
    investment income and taxable_income the surcharged base min(NII, MAGI excess).
    """

    tax: Decimal
    effective_rate: Decimal | None = None
    agi: Decimal | None = None
    taxable_income: Decimal | None = None
    w2_income: Decimal | None = None
    taxable_wages: Decimal | None = None
    gains_amount: Decimal | None = None
    # The earners behind a PER-WORKER total, in bundle (column) order — social_security and
    # disability only. Medicare is a combined-wage walk by statute and keeps the empty list,
    # which is also what every non-wage family carries.
    per_person: list[EarnerPayroll] = field(default_factory=list)


@dataclass
class TaxTotals:
    gross_income: Decimal
    total_income: Decimal
    total_tax: Decimal
    take_home: Decimal
    effective_rate: Decimal | None = None


@dataclass
class TaxBreakdown:
    year: int
    federal: JurisdictionResult
    state: JurisdictionResult
    medicare: JurisdictionResult
    social_security: JurisdictionResult
    disability: JurisdictionResult
    capital_gains: JurisdictionResult
    niit: JurisdictionResult
    totals: TaxTotals
    warnings: list[str] = field(default_factory=list)
    # The deduction the federal line took, and its size BEFORE §199A (2026-12-07
    # filing-status spec §7.2). Under `best`, itemized is reported only when it EXCEEDS
    # standard, so a tie reads standard — the way max() has always resolved it. Defaulted,
    # so nothing that builds a breakdown elsewhere has to change.
    deduction_method: str = DEDUCTION_STANDARD
    deduction_amount: Decimal = ZERO


def _rate(tax: Decimal, base: Decimal) -> Decimal | None:
    """Effective rate at full precision; None when the base is 0 (the sheet's #DIV/0!).

    A negative base still divides — the sign semantics are the sheet's — but `0 / -base` is
    Decimal("-0"), which would serialize as "-0.000000"; adding ZERO collapses it to +0.
    """
    if base == 0:
        return None
    return (tax / base) + ZERO


def niit_advisory(cg_brackets: list[Bracket]) -> str | None:
    """Flag stored CG rates that still fold the NIIT surcharge in (18.8 / 23.8).

    The engine computes NIIT as its own line, so a folded table charges the surcharge
    twice. Exact value-matches only — the same two rates migration f7d3b2a91c40 and the
    importer translation rewrite — and never edits the brackets: the engine walks what is
    stored, verbatim. Stored rates arrive at Numeric(7,4) scale, so the rendering
    normalizes (0.1880 and a hand-typed 0.188 must produce the same sentence).
    """
    folded = sorted(
        {rate.normalize() for rate, _threshold in cg_brackets if rate in FOLDED_CG_RATES}
    )
    if not folded:
        return None
    return NIIT_WARNING.format(rates="/".join(str(rate) for rate in folded))


def _wage_cap(table: list[Bracket]) -> Decimal | None:
    """The wage base a per-worker table stops at, or None when it does not stop.

    The sheet models a cap as a terminal 0-rate bracket, so this reads it back out: it is
    tax-neutral either way (income inside a 0-rate bracket contributes nothing), and it is
    only a cap when that top rate really is 0 — a table without the terminal row, or with a
    genuinely progressive top tier, has no cap and reports its wages uncapped.
    """
    if len(table) <= 1:
        return None
    top_rate, top_threshold = max(table, key=lambda bracket: bracket[1])
    return top_threshold if top_rate == 0 else None


def _payroll_line(
    earner: EarnerWages,
    name: str,
    default_table: list[Bracket],
    base: Decimal,
    *,
    capped: bool,
) -> EarnerPayroll:
    """One earner's line of one per-worker payroll tax (2026-09-11 spec §2.2).

    The earner's OWN table wins over the year's default; an absent one — and an empty one,
    which is the same statement — falls through, so a household with no person tables walks
    exactly what it walked before.

    `capped` is the reporting convention, not a fact about the table: Social Security
    reports the capped base it taxed, while SDI reports the earner's whole wage and lets the
    table's own terminal 0-rate row do the capping inside the walk (the 2024 golden's
    235424.46). An OWN table whose every rate is 0 is neither — it is a job outside the tax
    (an SS-exempt employer), so there is no wage base to report at all.

    That exemption is a statement somebody made about ONE person, which is why it reads
    `own` rather than the table in force: an all-zero DEFAULT table is a jurisdiction the
    whole household is simply not charged by, and it has always reported the full wage base
    beside a 0 tax. Reading it as an exemption would erase the reported wages of every
    earner on the return, which is the promise the FIRST paragraph makes.
    """
    own = earner.payroll_tables.get(name)
    table = own if own else default_table
    if own and all(rate == 0 for rate, _threshold in own):
        base = ZERO
    elif capped:
        cap = _wage_cap(table)
        if cap is not None:
            base = min(base, cap)
    tax = walk(table, base)
    return EarnerPayroll(
        w2_income=earner.w2_wages,
        taxable_wages=base,
        tax=tax,
        # Over their W-2, the denominator the aggregate line divides by — one convention, so
        # a person's rate and the household's are the same kind of number.
        effective_rate=_rate(tax, earner.w2_wages),
        own_table=bool(own),
    )


def compute_breakdown(
    year: int,
    inputs: dict[str, Decimal],
    brackets: dict[str, list[Bracket]],
    *,
    filing_status: str = SINGLE,
    earners: list[EarnerWages] | None = None,
    deduction: str = DEDUCTION_BEST,
) -> TaxBreakdown:
    """The canonical model, per the Plan 5 Workbook reference.

    Missing input keys default to 0 (an empty sheet cell IS a zero) and are reported once,
    in form order. A jurisdiction that is missing — or explicitly stored as an empty
    bracket list — yields 0 tax plus a warning. Effective rates are full-precision ratios,
    None when the denominator is 0; the schema layer quantizes.

    The nine DERIVED totals in `inputs` are not read (2026-09-11 spec §1.3). Whatever a
    caller put under them is discarded and rebuilt here from the components: the four
    per-person ones inside each wage bundle, the five household ones over the summed dict.
    That is why the order below is fixed — bundles, then wages, then the household pass,
    then the first number anything reads.

    `filing_status` selects nothing here but the NIIT line's MAGI threshold: every OTHER
    status-dependent number lives in the bracket TABLES the caller selected, which is why
    a wrong-status table is refused upstream rather than compensated for down here.

    `earners` is the per-person wage split the payroll walks need (2026-08-26 spec §5.3).
    With None the engine synthesizes the single bundle from `inputs` exactly as it always
    did, so the whole default path — and the golden suite — is byte-identical. An EMPTY
    list is not "one earner with nothing": it means no wage data at all, and reads like a
    year with no W-2.

    `deduction` picks the federal deduction (2026-12-07 filing-status spec §7.1). `best`,
    the default, is the larger of standard and itemized — the path every golden pins;
    `standard` and `itemized` force that figure, for the separate-return comparison. §199A
    is added on top in every mode. An unknown mode raises ValueError.
    """
    if deduction not in DEDUCTION_MODES:
        raise ValueError(
            UNKNOWN_DEDUCTION_MESSAGE.format(modes=", ".join(DEDUCTION_MODES), mode=deduction)
        )
    # A copy of the WHOLE dict, not just the engine's keys: materialization below reads
    # the components (annual_salary, pretax_dental, itemized_salt, ...), which are inputs
    # the engine itself never walks.
    values: dict[str, Decimal] = dict(inputs)
    missing_inputs: list[str] = []
    for key in ENGINE_INPUT_KEYS:
        if is_derived_key(key):
            # A computed total is missing only when EVERY component of it is absent
            # (2026-09-11 spec §1.3) — what is or is not stored under the total itself is
            # irrelevant, because materialization is about to overwrite it. A total with
            # one entered component is not missing, it is computed; a total with none is
            # named by its own key, exactly as before, so the sentence keeps reading at
            # the form's granularity.
            if any(inputs.get(component) is not None for component in DERIVED_COMPONENTS[key]):
                continue
        elif inputs.get(key) is not None:
            continue
        missing_inputs.append(key)
        values[key] = ZERO

    warnings: list[str] = []
    # Absent is not zero here, it is a headline: see DEDUCTION_MISSING_WARNING. Both, not
    # either — a year that stores one of the pair has told the engine what it needs, and
    # max(standard, itemized) reads the other as the zero it is. The pair rule now reads
    # over COMPONENTS for free: `itemized_deduction` is in this list precisely when no
    # itemized component was entered.
    if all(key in missing_inputs for key in DEDUCTION_KEYS):
        warnings.append(DEDUCTION_MISSING_WARNING.format(year=year))
        missing_inputs = [key for key in missing_inputs if key not in DEDUCTION_KEYS]
    if missing_inputs:
        warnings.append(MISSING_INPUTS_WARNING.format(keys=", ".join(missing_inputs)))

    # The wage bundles come FIRST (spec §1.3), before anything reads a number: each one is
    # rebuilt from its person's own components inside `earner_from_inputs`, and the engine
    # then takes its W-2 and other-pre-tax terms from the bundles rather than from the flat
    # dict — which cannot hold a per-person product. The five HOUSEHOLD totals are rebuilt
    # straight after, over a dict that already carries the right wages, so the SALT
    # phase-down's MAGI sees them.
    bundles = [earner_from_inputs(values)] if earners is None else list(earners)
    values[W2_INCOME_KEY] = sum((earner.w2_wages for earner in bundles), ZERO)
    values["other_pretax_deductions"] = sum((earner.other_pretax for earner in bundles), ZERO)
    values = materialize_household(year, values, filing_status)

    tables: dict[str, list[Bracket]] = {}
    for name in JURISDICTIONS:
        table = brackets.get(name) or []
        if not table:
            warnings.append(JURISDICTION_WARN_MISSING.format(j=name, year=year))
        tables[name] = list(table)

    # Federal (sheet rows 96-99 + the C3 capital-loss correction — see _federal_agi).
    # The two capital-loss warnings are advisory hygiene over a value that is about to be
    # used verbatim: sign convention first, then the per-return statutory cap (halved
    # filing separately) that derive_suggestions' clamp also reads.
    capital_loss = values["capital_loss_deductions"]
    if capital_loss > 0:
        warnings.append(CAPITAL_LOSS_POSITIVE_WARNING.format(value=f"{capital_loss.normalize():f}"))
    else:
        loss_limit = CAPITAL_LOSS_LIMIT
        if filing_status == MARRIED_SEPARATE:
            loss_limit /= MFS_HALF
        if capital_loss < -loss_limit:
            warnings.append(
                CAPITAL_LOSS_LIMIT_WARNING.format(
                    value=f"{capital_loss.normalize():f}",
                    cap=f"{(-loss_limit).normalize():f}",
                )
            )
    fed_agi = _federal_agi(values.__getitem__)
    # §199A is BELOW the line (spec 4h): the QBI deduction on qualified REIT/PTP dividends
    # is taken in addition to the standard OR the itemized deduction, and the sheet buried
    # it inside the itemized total — where it vanished for every year the standard deduction
    # won. It is added to the below-the-line total rather than to the itemized figure so a
    # standard-deduction year gets it too.
    #
    # WHICH deduction (2026-12-07 filing-status spec §7.1): `best` is the max() this line
    # has always taken, spelled as a choice so the breakdown can say which one won —
    # itemized only when it EXCEEDS standard, so a tie reads standard exactly as max()
    # resolved it and the default path stays byte-identical. A forced mode takes its figure
    # whatever the other one is: a separate return whose spouse itemizes must itemize too.
    standard = values["standard_deduction"]
    itemized = values["itemized_deduction"]
    if deduction == DEDUCTION_ITEMIZED or (deduction == DEDUCTION_BEST and itemized > standard):
        deduction_method, deduction_amount = DEDUCTION_ITEMIZED, itemized
    else:
        deduction_method, deduction_amount = DEDUCTION_STANDARD, standard
    fed_deduction = deduction_amount + values["itemized_sec199a_div"]
    # 4a (2026-09-09 spec): the deduction is spent on ordinary income FIRST, and whatever it
    # cannot use comes off the preferential income below rather than evaporating. `walk`
    # clamps a negative income to 0 and `stack` clamps a negative base to 0, so before this
    # a filer whose deduction exceeded AGI paid capital-gains tax on gains the deduction had
    # already covered — and the reported taxable income was a negative figure nothing
    # consumed. Two names, one arithmetic: exactly one of them is ever non-zero.
    ordinary_ti = max(fed_agi - fed_deduction, ZERO)
    unused_deduction = max(fed_deduction - fed_agi, ZERO)
    fed_tax = walk(tables["federal"], ordinary_ti)

    # Capital gains (rows 118-120): netted in `_cg_amount`, computed here — above the
    # state section — because state AGI consumes cg_amount too; the federal CG stack
    # itself is applied after FICA, where the sheet computes it.
    cg_amount = _cg_amount(values.__getitem__)
    # True AGI: what the federal line REPORTS as its Base and divides its effective rate by
    # (spec 4f), and the base the NIIT threshold below is judged on. `fed_agi` stays the
    # ordinary income the brackets walk; reporting it as "AGI" understated the base by every
    # dollar of long-term gain and qualified dividend the return actually carried, which
    # flattered the effective rate on exactly the years with the most preferential income.
    true_agi = _true_agi(values.__getitem__)

    # State (rows 100-103): CA exempts the treasury slice of unqualified dividends and
    # does NOT recognise the HSA deduction, so both are added back — and, deliberately
    # unlike the sheet (whose state chain dropped them in EVERY year), state AGI carries
    # cg_amount: California taxes capital gains and all dividends as ordinary income
    # (2026-08-25 spec §1). One definition of taxable gains, two consumers — this term and
    # the federal stack below.
    #
    # interest_us_treasuries is subtracted for the SAME statutory reason as the fund slice
    # (2026-09-09 spec 4b): California does not tax interest on US Treasury obligations,
    # whether it arrives through a fund or from the bond itself. The sheet backed out only
    # the fund slice, so a year holding Treasuries directly paid CA tax on exempt interest.
    # No exempt-percentage factor here — direct treasury interest is exempt in full.
    state_agi = (
        fed_agi
        - values["unq_div_us_treasuries_etf"] * values["unq_div_state_exempt_pct"]
        - values["interest_us_treasuries"]
        + values["hsa_contributions"]
        + values["hsa_contributions_employer"]
        + cg_amount
    )
    state_ti = state_agi - values["state_standard_deduction"]
    state_tax = walk(tables["state"], state_ti) - values["state_exemption_credits"]
    if state_tax < 0:
        warnings.append(NEGATIVE_STATE_TAX_WARNING)

    # FICA (rows 104-115): the wage bases deliberately keep trad-401k in — it is pre-tax
    # for income tax only. SDI subtracts dental/vision alone, not HSA (the CA quirk).
    # One earner or many, the REPORTED aggregates are identical sums; what changes is
    # where the per-person caps bite (2026-08-26 spec §5.3).
    w2_income = values[W2_INCOME_KEY]
    # Medicare is a COMBINED-wage walk on purpose, and its shape is unchanged: the 1.45%
    # base is linear, and the 0.9% additional tier is legally assessed on COMBINED wages
    # above the status threshold (Form 8959). Correctness therefore comes from the
    # status-selected medicare table (MFJ's tier at 250k, MFS's at 125k), never from
    # splitting the wages — a per-person split would UNDER-charge a two-earner couple.
    medicare_wages = sum((earner.fica_wages for earner in bundles), ZERO)
    medicare_tax = walk(tables["medicare"], medicare_wages)

    # The SS wage base is modelled as a terminal 0-rate bracket, read back by `_wage_cap`, so
    # taxable_wages is the capped figure the sheet displays (r109's min()). The cap is PER
    # PERSON: two earners get two wage bases, which is the single worst wrong-money
    # consequence of the old shared figure (audit §3.2).
    #
    # ...and so is the TABLE, since 2026-09-11 (spec §2.2): an earner on an employer
    # Voluntary Plan and an earner on statutory SDI are two different rate schedules in one
    # household, and the wage base a job is exempt from is a property of the job. Both walks
    # below therefore run per bundle through `_payroll_line`, and the aggregates are the sums
    # of the per-person lines rather than a second walk of their own.
    ss_table = tables["social_security"]
    ss_lines = [
        _payroll_line(earner, "social_security", ss_table, earner.fica_wages, capped=True)
        for earner in bundles
    ]
    ss_wages = sum((line.taxable_wages for line in ss_lines), ZERO)
    ss_tax = sum((line.tax for line in ss_lines), ZERO)

    # SDI likewise walks per earner (the sheet-derived data carries a pseudo-cap row, and a
    # cap is a per-person parameter), while the REPORTED taxable_wages stays the uncapped
    # aggregate the sheet displays — pinned by the 2024 golden's 235424.46. That is why the
    # `capped` flag exists: the two jurisdictions report different bases for the same walk.
    sdi_table = tables["disability"]
    sdi_lines = [
        _payroll_line(earner, "disability", sdi_table, earner.sdi_wages, capped=False)
        for earner in bundles
    ]
    sdi_wages = sum((line.taxable_wages for line in sdi_lines), ZERO)
    sdi_tax = sum((line.tax for line in sdi_lines), ZERO)

    # The federal CG stack (row 120): cg_amount was netted above the state section, which
    # shares it; the gains stack on top of ordinary taxable income, minus whatever the
    # deduction could not spend there (4a). The netted gains LINE is untouched — state AGI,
    # MAGI and the NIIT base all read it, and this is a federal stacking rule rather than a
    # re-netting of the gains.
    stacked_gains = max(cg_amount - unused_deduction, ZERO)
    cg_tax = stack(tables["capital_gains"], ordinary_ti, stacked_gains)

    # NIIT (2026-08-31 spec C2) — its own line, never a folded bracket rate: 3.8% of the
    # smaller of net investment income and the MAGI excess over the status threshold.
    # MAGI is `_magi`'s definition, which is `true_agi` above (fed AGI + cg_amount,
    # capital_loss_deductions inside via _federal_agi). The clamps guard stored-negative
    # edges: a short-term or netted CG loss reduces AGI, never investment income, and a
    # net-negative NII must never surface as a negative surcharge.
    nii = (
        values["interest_total"]
        + values["unqualified_dividends"]
        + max(values["stcg_total"], ZERO)
        + max(cg_amount, ZERO)
    )
    niit_threshold = NIIT_AGI_THRESHOLDS.get(filing_status, NIIT_AGI_THRESHOLD)
    niit_base = max(ZERO, min(nii, true_agi - niit_threshold))
    niit_tax = NIIT_RATE * niit_base

    # Totals (rows 121-125). Gross income sums the *_standard / *_brokerage COMPONENTS,
    # not the netted totals, so a netted-away loss still shows up in the top line; total
    # income repeats the clean AGI formula. The two ESPP gain components are components of
    # the same kind (2026-09-23 spec §W6): leaving them out understated take-home and
    # overstated the effective rate of every year with an ESPP sale. `.get`, because neither
    # is an engine key (they reach the engine through the netted totals) — absent is 0 here.
    gross_income = (
        values[W2_INCOME_KEY]
        + values["stcg_standard"]
        + values.get("stcg_espp_component", ZERO)
        + values["unqualified_dividends"]
        + values["interest_total"]
        + values["other_income_1099"]
        + values["ltcg_brokerage"]
        + values.get("ltcg_espp_component", ZERO)
        + values["qualified_dividends"]
        + values["other_capital_gains"]
    )
    total_tax = fed_tax + state_tax + medicare_tax + ss_tax + sdi_tax + cg_tax + niit_tax

    advisory = niit_advisory(tables["capital_gains"])
    if advisory is not None:
        warnings.append(advisory)

    return TaxBreakdown(
        year=year,
        federal=JurisdictionResult(
            tax=fed_tax,
            effective_rate=_rate(fed_tax, true_agi),
            agi=true_agi,
            taxable_income=ordinary_ti,
        ),
        state=JurisdictionResult(
            tax=state_tax,
            effective_rate=_rate(state_tax, state_agi),
            agi=state_agi,
            taxable_income=state_ti,
        ),
        medicare=JurisdictionResult(
            tax=medicare_tax,
            effective_rate=_rate(medicare_tax, w2_income),
            w2_income=w2_income,
            taxable_wages=medicare_wages,
        ),
        social_security=JurisdictionResult(
            tax=ss_tax,
            effective_rate=_rate(ss_tax, w2_income),
            w2_income=w2_income,
            taxable_wages=ss_wages,
            per_person=ss_lines,
        ),
        disability=JurisdictionResult(
            tax=sdi_tax,
            effective_rate=_rate(sdi_tax, w2_income),
            w2_income=w2_income,
            taxable_wages=sdi_wages,
            per_person=sdi_lines,
        ),
        capital_gains=JurisdictionResult(
            tax=cg_tax,
            effective_rate=_rate(cg_tax, cg_amount),
            taxable_income=ordinary_ti,
            gains_amount=cg_amount,
        ),
        niit=JurisdictionResult(
            tax=niit_tax,
            effective_rate=_rate(niit_tax, nii),
            taxable_income=niit_base,
            gains_amount=nii,
        ),
        totals=TaxTotals(
            gross_income=gross_income,
            # The sheet's own "Total Income" row: ORDINARY AGI, the figure the federal
            # brackets walk. It is deliberately not the federal line's Base, which carries
            # the gains too (spec 4f) — the two differ by exactly cg_amount.
            total_income=fed_agi,
            total_tax=total_tax,
            take_home=gross_income - total_tax,
            effective_rate=_rate(total_tax, gross_income),
        ),
        warnings=warnings,
        deduction_method=deduction_method,
        deduction_amount=deduction_amount,
    )


def _salt_figures(year: int) -> tuple[Decimal, Decimal | None]:
    """The year's SALT cap and phase-down threshold for a single or joint return; the
    threshold is None in a year with no phase-down (2026-12-07 filing-status spec §7.3).

    2027-2029 compound 101% a year from 2026's pair and stay unrounded: the statute indexes
    them and the IRS rounds when it publishes, so a published figure replaces the computed
    one here rather than this guessing its rounding.
    """
    if year < SALT_CAP_FIRST_RAISED_YEAR or year > SALT_CAP_LAST_RAISED_YEAR:
        return SALT_CAP_BEFORE, None
    if year < SALT_INDEXED_BASE_YEAR:
        return SALT_CAP_FROM, SALT_PHASEDOWN_MAGI
    cap, threshold = SALT_CAP_2026, SALT_PHASEDOWN_MAGI_2026
    for _indexed_year in range(SALT_INDEXED_BASE_YEAR, year):
        cap *= SALT_INDEX_FACTOR
        threshold *= SALT_INDEX_FACTOR
    return cap, threshold


def salt_cap(year: int, filing_status: str, magi: Decimal) -> Decimal:
    """The SALT deduction cap the itemized total applies (spec §5.3; the yearly steps are
    the 2026-12-07 filing-status spec §7.3).

    The sheet hardcoded the cap per column (10000 through 2024, 40000 after); this follows
    the statute's steps instead (`_salt_figures`), and adds the two dimensions the sheet
    never had — the phase-down of a raised cap above its threshold, and married filing
    separately. A year with no phase-down has nothing to phase: its cap already sits at the
    floor.

    Filing separately, the ORDER is the statute's, as the IRS Schedule A SALT worksheet
    applies it: the FULL cap is phased down over HALF the threshold and floored at 10000
    (IRC §164(b)(7)(B)), and only the result is halved (§164(b)(6)(B)). Halving the cap
    and the floor first would shed the cap twice as fast as the law does.
    """
    cap, threshold = _salt_figures(year)
    separate = filing_status == MARRIED_SEPARATE
    if threshold is not None:
        if separate:
            threshold /= MFS_HALF
        if magi > threshold:
            phased = cap - SALT_PHASEDOWN_RATE * (magi - threshold)
            cap = phased if phased > SALT_PHASEDOWN_FLOOR else SALT_PHASEDOWN_FLOOR
    return cap / MFS_HALF if separate else cap


def q4(value: Decimal) -> Decimal:
    """The tax_inputs column scale, Numeric(14,4), HALF_UP.

    Every derived formula's LAST step (2026-09-11 spec §1.2) and nothing else's: a chained
    value multiplies the UNQUANTIZED intermediate, which is how `latest_w2_income`
    reproduces 2023's stored 54375.0000 where multiplying the rounded paycheck gives
    54375.0003.
    """
    return value.quantize(SUGGESTION_QUANTUM, rounding=ROUND_HALF_UP)


def materialize_person(values: Mapping[str, Decimal]) -> dict[str, Decimal]:
    """One person's bucket with the four per-person totals rebuilt from THEIR components.

    A copy: whatever came in under a derived key is discarded, never trusted (spec §1.1's
    decision 1 — the nine totals are computed, never stored). Missing components read as 0,
    exactly as the sheet's grey cells did, so a bucket with nothing in it materializes to
    four zeros rather than raising.

    Person before household is not a style choice: `latest_w2_income` is a per-person
    PRODUCT, and Σ pᵢ·sᵢ/24 is not (Σpᵢ)(Σsᵢ)/24, so a two-earner return whose columns were
    summed first would report wages neither earner has.
    """

    def value(key: str) -> Decimal:
        found = values.get(key)
        return ZERO if found is None else found

    materialized = dict(values)
    # The sheet divides by a hardcoded 24 and multiplies the FULL-PRECISION quotient; only
    # the cells themselves round.
    gross = value("annual_salary") / PAYCHECKS_PER_YEAR
    materialized["gross_paycheck"] = q4(gross)
    materialized["latest_w2_income"] = q4(value("pay_periods") * gross)
    materialized["other_w2_income"] = q4(
        value("w2_stock_rsus_sold")
        + value("w2_bonuses")
        + value("w2_salary_checkpoint")
        + value("w2_espp_sale_component")
        + value("w2_employer_hsa")
        + value("w2_other")
    )
    materialized["other_pretax_deductions"] = q4(value("pretax_dental") + value("pretax_vision"))
    return materialized


def materialize_household(
    year: int, values: Mapping[str, Decimal], filing_status: str = SINGLE
) -> dict[str, Decimal]:
    """The summed household dict with the five household totals rebuilt, in DEPENDENCY
    order (spec §1.2).

    `ltcg_total`, `unqualified_dividends` and `interest_total` are plain sums; `stcg_total`
    nets against the long-term line THIS function just rebuilt, never a stored one; and
    `itemized_deduction` sizes its SALT cap on a MAGI that reads everything above it. The
    four per-person totals are left alone — they arrive already materialized per column and
    summed, which is the only order that is arithmetically right.

    `HOUSEHOLD_DERIVED_KEYS` DRIVES the loop rather than describing it: that tuple is the
    one place the dependency order is stated, so the sixth household total is a formula
    here and a name there, and neither can quietly disagree with the other about when it
    runs. A key the table below has no builder for raises rather than passing through.

    Idempotent, so a caller that already materialized pays nothing but the arithmetic.
    """
    materialized = dict(values)

    def value(key: str) -> Decimal:
        found = materialized.get(key)
        return ZERO if found is None else found

    def ltcg_total() -> Decimal:
        return value("ltcg_brokerage") + value("ltcg_espp_component")

    def unqualified_dividends() -> Decimal:
        return value("unq_div_us_treasuries_etf") + value("unq_div_other")

    def interest_total() -> Decimal:
        return value("interest_standard") + value("interest_us_treasuries")

    def stcg_total() -> Decimal:
        # `s` is the short-term line the sheet nets the long-term loss against — reading the
        # REBUILT ltcg_total, which the loop below has already assigned. That is the whole
        # point of running these in HOUSEHOLD_DERIVED_KEYS order.
        short_term = value("stcg_standard") + value("stcg_espp_component")
        ltcg = value("ltcg_total")
        netted = short_term + ltcg
        if short_term >= 0 and ltcg < 0 and netted >= 0:
            return netted
        if short_term >= 0 and netted >= 0:
            return short_term
        return ZERO

    def itemized_deduction() -> Decimal:
        # The SALT cap follows the statute's steps (`salt_cap`, 2026-12-07 filing-status
        # spec §7.3), halved filing separately and phased down above its threshold. MAGI is
        # `_magi` — fed AGI plus the engine's own netted cg_amount (2026-08-31 spec C1; the
        # sheet's formula never had the phase-down at all, so there is no sheet reading to
        # preserve). itemized_sec199a_div is NOT a term since 2026-09-09 (spec 4h): the QBI
        # deduction is below the line and the engine reads it on its own.
        cap = salt_cap(year, filing_status, _magi(value))
        salt = value("itemized_salt")
        return (
            (salt if salt < cap else cap)
            + value("itemized_donations")
            + value("itemized_vehicle_reg")
            + value("itemized_other")
        )

    # MAGI reads the return's W-2 wages, and on a two-earner year those are the SUM of the
    # per-person bundles rather than anything this dict can rebuild — so `compute_breakdown`
    # sets the synthetic key from its bundles before calling and this only fills it in for a
    # standalone caller (the API's preview, the suggestion map) working from one dict.
    # Before the loop, because `itemized_deduction` reads it and nothing in the loop moves it.
    if W2_INCOME_KEY not in materialized:
        materialized[W2_INCOME_KEY] = value("latest_w2_income") + value("other_w2_income")

    builders: dict[str, Callable[[], Decimal]] = {
        "ltcg_total": ltcg_total,
        "unqualified_dividends": unqualified_dividends,
        "interest_total": interest_total,
        "stcg_total": stcg_total,
        "itemized_deduction": itemized_deduction,
    }
    for key in HOUSEHOLD_DERIVED_KEYS:
        # q4 at the assignment, where it has always been: a total lands at column scale and
        # the formula below it reads that figure, exactly as the next cell down the sheet
        # reads the rounded one above it.
        materialized[key] = q4(builders[key]())
    return materialized


def derive_suggestions(
    year: int, inputs: dict[str, Decimal], filing_status: str = SINGLE
) -> dict[str, Decimal]:
    """The one advisory value left: the deductible slice of a netted capital loss, 4dp.

    The other nine grey cells became computed totals on 2026-09-11 (spec §1.2) and live in
    `materialize_household` / `materialize_person`. This one is NOT derived — a prior-year
    carryforward is a real number no formula knows — so the sheet's netting rule only ever
    suggests it, the user types it, and the engine reads what they typed.

    Status-aware: the statute caps the deductible loss per RETURN at 3000, 1500 filing
    separately, however large the netted loss is. A SUGGESTION — the engine's own arithmetic
    is status-neutral and unchanged, so a status flip never silently rewrites a stored
    number; it warns over the same constant instead (CAPITAL_LOSS_LIMIT's two consumers).

    It materializes the dict ITSELF rather than trusting the caller to have done it: the
    netting reads the long-term line, and a stale `ltcg_total` handed in is exactly the
    drift Part 1 exists to remove.
    """
    values = materialize_household(year, inputs, filing_status)

    def value(key: str) -> Decimal:
        found = values.get(key)
        return ZERO if found is None else found

    # `s` is the short-term line; the long-term line it nets against is the rebuilt one.
    short_term = value("stcg_standard") + value("stcg_espp_component")
    netted = short_term + values["ltcg_total"]

    # r27 carries the un-nettable remainder of the loss, so it is negative or zero — and
    # only the deductible slice of it is worth suggesting.
    loss_limit = CAPITAL_LOSS_LIMIT
    if filing_status == MARRIED_SEPARATE:
        loss_limit /= MFS_HALF
    if netted < 0:
        capital_loss = netted if netted > -loss_limit else -loss_limit
    else:
        capital_loss = ZERO
    return {"capital_loss_deductions": q4(capital_loss)}
