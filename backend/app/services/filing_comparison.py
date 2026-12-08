"""The filing-status comparison (2026-12-07 filing-status spec §11): one tax year priced as
married filing jointly, as married filing separately and — for reference — as two single
filers, from data the router has already read and assembled.

Pure on purpose (spec §11.1): no database, no FastAPI. The router reads the year's rows,
every status' tables and figures, the roster and the marriage date ONCE, assembles every
return through the same `_input_views` / `_assemble_earners` chain the Summary uses, and
hands the finished feeds here. What lives in this module is what is a RULE rather than
plumbing, so it can be tested without a database:

- which stored rows ride on which separate return (`separate_rows`);
- which tables a scenario walks — its own status' four status-sensitive tables, the year's
  own status' payroll tables (`scenario_tables`);
- the rules separate returns follow: the statute's deduction coupling and halved
  capital-loss limit;
- the nonrefundable state credit, which stops every return's state line at zero in every
  column — where the engine, and so the Summary, let it go negative;
- readiness, the recommendation and the differences.

Money is rounded to cents per RETURN with the Summary's plain quantize (`cents`): a
return's total and each of its seven lines are rounded on their own, and a scenario's total
and lines are the sums of its returns' cents. So a column's lines can miss its total by a
cent or two (25.01 of lines against a 25.02 total, say). That arithmetic stays: the Summary
rounds its total and each line on its own too, and a one-return column (MFJ) must equal the
Summary on every one of them to the cent — unless the Summary's state line is negative,
which the comparison floors.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, fields, replace
from decimal import ROUND_HALF_UP, Decimal
from typing import Protocol

from app.services.tax_service import (
    CAPITAL_LOSS_LIMIT,
    DEDUCTION_BEST,
    DEDUCTION_ITEMIZED,
    DEDUCTION_STANDARD,
    MFS_HALF,
    NEGATIVE_STATE_TAX_WARNING,
    ZERO,
    Bracket,
    EarnerWages,
    TaxBreakdown,
    compute_breakdown,
)
from app.tax_keys import (
    JURISDICTIONS,
    MARRIED_JOINT,
    MARRIED_SEPARATE,
    PER_PERSON_KEYS,
    PER_WORKER_JURISDICTIONS,
    SINGLE,
    STATUS_FIGURE_KEYS,
    TAX_INPUT_DEFINITIONS,
)

ROLE_OPTION = "option"
ROLE_REFERENCE = "reference"

RULE_EACH_BEST = "each_best"
RULE_BOTH_STANDARD = "both_standard"
RULE_BOTH_ITEMIZED = "both_itemized"

# The columns, in the order the view shows them (spec §11.2): a married year's two legal
# options, then Single as a reference — what the two would owe had they not married, never
# recommended; an unmarried year has its one legal status alone.
SCENARIOS_MARRIED: tuple[tuple[str, str], ...] = (
    (MARRIED_JOINT, ROLE_OPTION),
    (MARRIED_SEPARATE, ROLE_OPTION),
    (SINGLE, ROLE_REFERENCE),
)
SCENARIOS_UNMARRIED: tuple[tuple[str, str], ...] = ((SINGLE, ROLE_OPTION),)

# The four tables a filing status changes — the router's REVIEW_JURISDICTIONS, derived here
# rather than imported because the router imports this module. Whatever is not a per-WORKER
# table is a per-RETURN one; a test pins the two spellings to the same set.
STATUS_JURISDICTIONS: tuple[str, ...] = tuple(
    name for name in JURISDICTIONS if name not in PER_WORKER_JURISDICTIONS
)

# The deductible capital loss on a separate return: the engine's own constant, halved the
# way the engine halves it, so this clamp and the engine's cap warning cannot disagree.
CAPITAL_LOSS_KEY = "capital_loss_deductions"
MFS_CAPITAL_LOSS_LIMIT = CAPITAL_LOSS_LIMIT / MFS_HALF
CAPITAL_LOSS_CLAMP_NOTE = "Capital loss limited to ${limit} on {whose} separate return."

# Every return's state line stops at zero, in every column (spec §11.2): the exemption
# credits are nonrefundable (Form 540: "If less than zero, enter -0-"). The engine keeps its
# negative line on purpose — the money flow refuses on it — and so does the Summary, so the
# floor is the comparison's own: an MFJ or Single year's own column equals its Summary EXCEPT
# when the Summary's state line is negative. The note names the return the credit was lost
# on: an MFS return is a separate return, the reference's and an unmarried year's are Single
# returns.
STATE_CREDIT_FLOOR_SEPARATE_NOTE = (
    "State exemption credits limited to the state tax on {whose} separate return."
)
STATE_CREDIT_FLOOR_SINGLE_NOTE = (
    "State exemption credits limited to the state tax on {whose} return."
)
STATE_CREDIT_FLOOR_JOINT_NOTE = (
    "State exemption credits limited to the state tax on the joint return."
)
STATE_CREDIT_FLOOR_NOTES: dict[str, str] = {
    MARRIED_JOINT: STATE_CREDIT_FLOOR_JOINT_NOTE,
    MARRIED_SEPARATE: STATE_CREDIT_FLOOR_SEPARATE_NOTE,
    SINGLE: STATE_CREDIT_FLOOR_SINGLE_NOTE,
}

# The household's STORED keys: every input definition that is neither derived nor a
# person's. They ride on the primary's separate return alone (spec §11.2), so their absence
# from anyone else's return is by design rather than a gap. `_run` lays them in as zeros
# UNDER such a return's own inputs, so the engine's missing-inputs warning names only that
# person's gaps; no figure moves, since the engine reads an absent key as 0 anyway.
HOUSEHOLD_KEYS: tuple[str, ...] = tuple(
    key
    for key, _label, _section, _order, derived in TAX_INPUT_DEFINITIONS
    if not derived and key not in PER_PERSON_KEYS
)

CENT = Decimal("0.01")


def cents(value: Decimal | None) -> Decimal:
    """2dp, ROUND_HALF_UP, a signed zero collapsed to +0 — the router's `_money`, mirrored
    rather than imported: the router imports this module, and `app.services.money` (where
    the quantum lives) imports FastAPI. A PLAIN quantize for `_money`'s reason: engine
    outputs are unbounded. A test pins the two to the same answers."""
    quantized = (ZERO if value is None else value).quantize(CENT, rounding=ROUND_HALF_UP)
    return quantized + ZERO


class StoredRow(Protocol):
    """What routing reads off a row. A stored `TaxInput` and the router's in-memory
    `_InputRow` both fit, so this module never imports either. Read-only members, since
    routing only reads: a FROZEN dataclass like `_InputRow` conforms to these, and would
    not to plain attributes, which a type checker reads as settable."""

    @property
    def key(self) -> str: ...

    @property
    def person_id(self) -> int | None: ...


@dataclass(frozen=True)
class ReturnFeed:
    """One return, assembled: the engine's flat input dict and wage bundles, and whose it
    is. `person_id` and `name` are None on the joint return — it is nobody's alone — and
    on a database with no roster."""

    person_id: int | None
    name: str | None
    inputs: dict[str, Decimal]
    earners: list[EarnerWages] | None = None


@dataclass(frozen=True)
class ScenarioFeed:
    """One column before any engine run: its status and role, the returns it files, the
    DEFAULT tables those returns walk (`scenario_tables` — per-person payroll tables ride
    on the wage bundles), and the status' stored figures. The router has already merged the
    figures into every return's inputs; they are here for readiness alone."""

    filing_status: str
    role: str
    is_current: bool
    returns: list[ReturnFeed]
    tables: dict[str, list[Bracket]]
    figures: Mapping[str, Decimal] = field(default_factory=dict)


@dataclass(frozen=True)
class Lines:
    """The seven tax lines of a return or a scenario, in cents."""

    federal: Decimal
    capital_gains: Decimal
    niit: Decimal
    state: Decimal
    medicare: Decimal
    social_security: Decimal
    disability: Decimal


LINE_NAMES: tuple[str, ...] = tuple(line.name for line in fields(Lines))


@dataclass(frozen=True)
class ReturnResult:
    person_id: int | None
    name: str | None
    total_tax: Decimal
    lines: Lines
    # The federal line's AGI — true AGI, gains included (2026-09-09 spec 4f).
    agi: Decimal
    deduction_method: str
    # The deduction taken, BEFORE §199A.
    deduction_amount: Decimal


@dataclass(frozen=True)
class ScenarioResult:
    filing_status: str
    role: str
    is_current: bool
    tables_missing: list[str]
    figures_missing: list[str]
    computable: bool
    comparable: bool
    total_tax: Decimal | None
    difference: Decimal | None
    lines: Lines | None
    deduction_rule: str
    returns: list[ReturnResult]
    notes: list[str]
    warnings: list[str]


@dataclass(frozen=True)
class Comparison:
    recommended: str | None
    scenarios: list[ScenarioResult]


def separate_rows[R: StoredRow](rows: Iterable[R], columns: Sequence[int | None]) -> list[list[R]]:
    """Each separate return's rows, one list per entry of `columns`, primary first (spec
    §11.2; the cross-lane contract's routing rule).

    The primary's return carries every HOUSEHOLD row and every per-person row stored with
    no person — the pre-household spelling of "the primary's". Anyone else's carries only
    the rows stored against them, and NEVER a NULL row: `_owner_column` folds a NULL
    per-person row onto whichever single column it is handed, so routing one to the spouse
    would file the primary's W-2 on the spouse's return. A row stored against somebody not
    in `columns` rides on no return, exactly as OFF_RETURN keeps it off the Summary.
    """
    routed: list[list[R]] = [[] for _column in columns]
    if not routed:
        return routed
    position = {column: index for index, column in enumerate(columns)}
    for row in rows:
        if row.key not in PER_PERSON_KEYS or row.person_id is None:
            routed[0].append(row)
        elif row.person_id in position:
            routed[position[row.person_id]].append(row)
    return routed


def scenario_tables(
    status_tables: Mapping[str, list[Bracket]], year_tables: Mapping[str, list[Bracket]]
) -> dict[str, list[Bracket]]:
    """The DEFAULT tables one scenario walks (spec §11.2): its OWN status' four
    status-sensitive tables, and the YEAR'S own status' payroll tables.

    Payroll does not depend on filing status, so every column walks the same Social
    Security and disability schedules and every difference between columns is a
    filing-status effect. The per-person payroll tables follow the same rule — the router
    hands every return the year's own status' person tables — which also keeps a spouse
    from inheriting the other earner's Voluntary Plan out of the Single tables.
    """
    tables = {
        name: list(status_tables[name]) for name in STATUS_JURISDICTIONS if status_tables.get(name)
    }
    for name in PER_WORKER_JURISDICTIONS:
        if year_tables.get(name):
            tables[name] = list(year_tables[name])
    return tables


def tables_missing(tables: Mapping[str, list[Bracket]]) -> list[str]:
    """The status-sensitive tables a scenario has no rows for, in tax_keys order. Any one
    missing makes the scenario not computable (spec §11.3)."""
    return [name for name in STATUS_JURISDICTIONS if not tables.get(name)]


def figures_missing(figures: Mapping[str, Decimal]) -> list[str]:
    """The status figures with no stored row (spec §11.3). A stored zero is an answer and
    counts as present; only absence leaves a column not comparable."""
    return [key for key in STATUS_FIGURE_KEYS if figures.get(key) is None]


def payroll_tables_missing(year_tables: Mapping[str, list[Bracket]]) -> list[str]:
    """The payroll DEFAULTS the year's own status lacks (spec §11.3). Every column walks the
    same payroll tables, so a missing one leaves the line identical in every column: zero
    for anyone without their own table under the year's status, while a person with one
    still walks it. Reported once, at the top, rather than making any column not
    computable."""
    return [name for name in PER_WORKER_JURISDICTIONS if not year_tables.get(name)]


@dataclass(frozen=True)
class _Run:
    """One engine run of one return: the result in cents, the warnings it raised, and the
    notes the comparison's own rules added to it."""

    result: ReturnResult
    warnings: list[str]
    notes: list[str] = field(default_factory=list)


def _lines_of(breakdown: TaxBreakdown) -> Lines:
    return Lines(
        federal=cents(breakdown.federal.tax),
        capital_gains=cents(breakdown.capital_gains.tax),
        niit=cents(breakdown.niit.tax),
        state=cents(breakdown.state.tax),
        medicare=cents(breakdown.medicare.tax),
        social_security=cents(breakdown.social_security.tax),
        disability=cents(breakdown.disability.tax),
    )


def _sum_lines(lines: Sequence[Lines]) -> Lines:
    return Lines(
        **{name: cents(sum((getattr(each, name) for each in lines), ZERO)) for name in LINE_NAMES}
    )


def _total(runs: Sequence[_Run]) -> Decimal:
    return cents(sum((run.result.total_tax for run in runs), ZERO))


def _whose(feed: ReturnFeed) -> str:
    """Whose return a note names: the person's, or "your" on a roster-less one. The
    possessive takes the TYPOGRAPHIC apostrophe (’, U+2019): the Filing status view shows
    every note word for word, and its own copy uses ’ throughout."""
    return f"{feed.name}’s" if feed.name else "your"


def _run(
    year: int,
    scenario: ScenarioFeed,
    feed: ReturnFeed,
    deduction: str,
    *,
    primary: bool,
) -> _Run:
    """One return through the engine, under its scenario's status and tables.

    On EVERY return, in every column, the state line stops at zero, noted in the words its
    column's status picks (`STATE_CREDIT_FLOOR_NOTES`): the unusable part of the credit goes
    back onto the return's total, worked on the engine's raw figures before the cents, and
    the engine's negative-state warning goes with it, since it no longer applies. The floor
    sits HERE, inside the run, so the MFS coupling compares floored sums. A state line that
    is not negative leaves the run exactly the engine's.

    Every return but a scenario's first (`primary`) is a separate return the household's
    rows do not ride on, so it runs with `HOUSEHOLD_KEYS` at zero beneath its own inputs:
    the status figures merged into those still win.
    """
    inputs = feed.inputs if primary else {**dict.fromkeys(HOUSEHOLD_KEYS, ZERO), **feed.inputs}
    breakdown = compute_breakdown(
        year,
        inputs,
        scenario.tables,
        filing_status=scenario.filing_status,
        earners=feed.earners,
        deduction=deduction,
    )
    total = breakdown.totals.total_tax
    lines = _lines_of(breakdown)
    warnings = list(breakdown.warnings)
    notes: list[str] = []
    if breakdown.state.tax < 0:
        total -= breakdown.state.tax
        lines = replace(lines, state=cents(ZERO))
        warnings = [warning for warning in warnings if warning != NEGATIVE_STATE_TAX_WARNING]
        notes.append(STATE_CREDIT_FLOOR_NOTES[scenario.filing_status].format(whose=_whose(feed)))
    return _Run(
        result=ReturnResult(
            person_id=feed.person_id,
            name=feed.name,
            total_tax=cents(total),
            lines=lines,
            agi=cents(breakdown.federal.agi),
            deduction_method=breakdown.deduction_method,
            deduction_amount=cents(breakdown.deduction_amount),
        ),
        warnings=warnings,
        notes=notes,
    )


def _notes_of(runs: Sequence[_Run]) -> list[str]:
    return [note for run in runs for note in run.notes]


def _each_best(year: int, scenario: ScenarioFeed) -> tuple[list[_Run], str, list[str]]:
    """Every return takes its own better deduction: a joint return chooses for itself, and
    so does an unmarried year's Single return and each single filer of the Single reference
    (spec §11.2)."""
    runs = [
        _run(year, scenario, feed, DEDUCTION_BEST, primary=index == 0)
        for index, feed in enumerate(scenario.returns)
    ]
    return runs, RULE_EACH_BEST, _notes_of(runs)


def _clamp_capital_loss(returns: Sequence[ReturnFeed]) -> tuple[list[ReturnFeed], list[str]]:
    """The separate return's capital-loss limit, applied on the primary's return (spec
    §11.2).

    The stored loss is the household's, sized against a joint or single return's 3,000
    limit; filed separately, the primary's return may deduct at most 1,500 of it. Only a
    loss BEYOND that moves, and the column's note says so. A positive stored value is the
    sign mistake the engine already warns about, and is left exactly as it is.
    """
    if not returns:
        return list(returns), []
    primary, *others = returns
    stored = primary.inputs.get(CAPITAL_LOSS_KEY)
    if stored is None or stored >= -MFS_CAPITAL_LOSS_LIMIT:
        return list(returns), []
    clamped = replace(primary, inputs={**primary.inputs, CAPITAL_LOSS_KEY: -MFS_CAPITAL_LOSS_LIMIT})
    limit = f"{MFS_CAPITAL_LOSS_LIMIT:,.0f}"
    note = CAPITAL_LOSS_CLAMP_NOTE.format(limit=limit, whose=_whose(primary))
    return [clamped, *others], [note]


def _separately(year: int, scenario: ScenarioFeed) -> tuple[list[_Run], str, list[str]]:
    """Married filing separately, under the two rules the statute couples the returns by
    (spec §11.2).

    Deductions: if one spouse itemizes the other must too (IRC §63(c)(6)(A)), so every
    return runs once taking the standard deduction and once itemizing, each set is summed,
    and the cheaper set wins — a tie keeps standard. Capital loss: the household's loss
    rides on the primary's return, clamped to the separate return's limit. Both sets are
    priced with every state line floored at zero (`_run`).
    """
    returns, notes = _clamp_capital_loss(scenario.returns)
    standard = [
        _run(year, scenario, feed, DEDUCTION_STANDARD, primary=index == 0)
        for index, feed in enumerate(returns)
    ]
    itemized = [
        _run(year, scenario, feed, DEDUCTION_ITEMIZED, primary=index == 0)
        for index, feed in enumerate(returns)
    ]
    if _total(itemized) < _total(standard):
        return itemized, RULE_BOTH_ITEMIZED, notes + _notes_of(itemized)
    return standard, RULE_BOTH_STANDARD, notes + _notes_of(standard)


def _not_computable(
    scenario: ScenarioFeed, missing_tables: list[str], missing_figures: list[str]
) -> ScenarioResult:
    """A column with a status table missing carries no totals at all (spec §11.3): walking
    the income over whichever tables DO exist would be a confident, wrong number. Its rule
    is the one it starts from — MFS's coupling starts at both-standard."""
    separate = scenario.filing_status == MARRIED_SEPARATE
    return ScenarioResult(
        filing_status=scenario.filing_status,
        role=scenario.role,
        is_current=scenario.is_current,
        tables_missing=missing_tables,
        figures_missing=missing_figures,
        computable=False,
        comparable=False,
        total_tax=None,
        difference=None,
        lines=None,
        deduction_rule=RULE_BOTH_STANDARD if separate else RULE_EACH_BEST,
        returns=[],
        notes=[],
        warnings=[],
    )


def _scenario(year: int, scenario: ScenarioFeed) -> ScenarioResult:
    """One column, computed: its returns, and totals and lines that are their sums."""
    missing_tables = tables_missing(scenario.tables)
    missing_figures = figures_missing(scenario.figures)
    if missing_tables:
        return _not_computable(scenario, missing_tables, missing_figures)
    if scenario.filing_status == MARRIED_SEPARATE:
        runs, rule, notes = _separately(year, scenario)
    else:
        runs, rule, notes = _each_best(year, scenario)
    return ScenarioResult(
        filing_status=scenario.filing_status,
        role=scenario.role,
        is_current=scenario.is_current,
        tables_missing=missing_tables,
        figures_missing=missing_figures,
        computable=True,
        # Shown, but never deciding: a missing standard deduction inflates the column and
        # would skew the recommendation (spec §11.3).
        comparable=not missing_figures,
        total_tax=_total(runs),
        difference=None,
        lines=_sum_lines([run.result.lines for run in runs]),
        deduction_rule=rule,
        returns=[run.result for run in runs],
        notes=notes,
        # The engine's own sentences, each once however many returns raised it (§11.5).
        warnings=list(dict.fromkeys(warning for run in runs for warning in run.warnings)),
    )


def _recommend(results: Sequence[ScenarioResult], *, married: bool) -> str | None:
    """The status to file (spec §11.4). Unmarried: Single, the only legal status. Married:
    the cheaper of MFJ and MFS, and only when BOTH are comparable; an exact tie, to the
    cent, goes to MFJ. The Single reference is never a candidate — a married couple cannot
    file it."""
    if not married:
        return SINGLE
    options = {result.filing_status: result for result in results if result.role == ROLE_OPTION}
    joint = options.get(MARRIED_JOINT)
    separate = options.get(MARRIED_SEPARATE)
    if joint is None or separate is None or not (joint.comparable and separate.comparable):
        return None
    return MARRIED_SEPARATE if separate.total_tax < joint.total_tax else MARRIED_JOINT


def compare(year: int, scenarios: Sequence[ScenarioFeed], *, married: bool) -> Comparison:
    """The comparison: every column computed, the recommendation, and each column's
    difference from the recommended total (spec §11.4) — null with no recommendation or
    no total of its own. The reference column's can be negative: a marriage penalty."""
    results = [_scenario(year, scenario) for scenario in scenarios]
    recommended = _recommend(results, married=married)
    chosen = next(
        (
            result
            for result in results
            if result.role == ROLE_OPTION and result.filing_status == recommended
        ),
        None,
    )
    baseline = None if chosen is None else chosen.total_tax
    return Comparison(
        recommended=recommended,
        scenarios=[
            replace(
                result,
                difference=(
                    None
                    if baseline is None or result.total_tax is None
                    else cents(result.total_tax - baseline)
                ),
            )
            for result in results
        ],
    )
