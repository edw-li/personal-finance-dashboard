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
- the two rules the statute imposes on separate returns: deduction coupling and the halved
  capital-loss limit;
- readiness, the recommendation and the differences.

Money is rounded to cents per RETURN with the Summary's plain quantize (`cents`), and a
scenario's total and lines are the sums of its returns' cents, so a column adds up on
screen.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, fields
from decimal import ROUND_HALF_UP, Decimal
from typing import Protocol

from app.services.tax_service import (
    CAPITAL_LOSS_LIMIT,
    MFS_HALF,
    ZERO,
    Bracket,
    EarnerWages,
)
from app.tax_keys import (
    JURISDICTIONS,
    MARRIED_JOINT,
    MARRIED_SEPARATE,
    PER_PERSON_KEYS,
    PER_WORKER_JURISDICTIONS,
    SINGLE,
    STATUS_FIGURE_KEYS,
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
    `_InputRow` both fit, so this module never imports either."""

    key: str
    person_id: int | None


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
    same payroll tables, so a missing one is the same zero line in every column — reported
    once, at the top, rather than making any column not computable."""
    return [name for name in PER_WORKER_JURISDICTIONS if not year_tables.get(name)]
