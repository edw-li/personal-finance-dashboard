# Filing-status comparison, lane B (engine options + comparison endpoint) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the tax engine a deduction mode and the SALT cap's statutory steps, and serve `GET /taxes/years/{year}/filing-comparison`: one tax year priced as married filing jointly, as married filing separately and, for reference, as two single filers, with the cheaper legal status recommended.

**Architecture:** `compute_breakdown` gains `deduction=best|standard|itemized` and reports which deduction it took; `salt_cap` follows the 2025 reconciliation act's yearly steps. A new pure module, `backend/app/services/filing_comparison.py`, owns the comparison's rules: row routing for separate returns, per-scenario tables, the MFS deduction coupling and capital-loss clamp, readiness, the recommendation. The router reads everything once (six reads), assembles every return through the Summary's own `_engine_feed_from_rows`, hands the feeds to the module and serializes its result.

**Tech Stack:** Python 3.12, FastAPI 0.141, Pydantic 2.13, SQLAlchemy 2.0 async on Postgres (asyncpg), pytest 9 with pytest-asyncio and pytest-xdist, ruff 0.16.

---

## Read first

1. The spec, `docs/superpowers/specs/2026-12-07-filing-status-comparison-design.md` (main @ b0324715): §7 (engine), §11 (the comparison), §15.1 (backend tests). §4 and §8 describe the lane A half this plan builds on.
2. The cross-lane contract (`contract.md` in the orchestrator's scratchpad, if your session has it): section B is this plan; section A is lane A's, already implemented on this branch. This plan restates everything it needs from both, so it is self-contained.
3. The "Lane A names this plan depends on" section below. Task 1 proves every one of them exists before any code is written.

## Ground rules (every task)

- **Where.** Worktree `C:\Users\edyli\personal-finance-dashboard\.worktrees\filing-backend`, branch `feat/filing-backend`. Lane A's commits are already on that branch. Never work on `main`, never push, never merge.
- **Privacy (the repository is public).** Invented figures only, in code, tests and commit messages: never a real salary, balance, tax amount, name or employer of the household. Statutory figures (brackets, SALT steps, the 1,500 limit) are fine. Every number in this plan is invented or statutory: use them exactly as written and do not "improve" a fixture with realistic-looking data. `tests/test_tax_service.py`'s `YEAR_INPUTS` / `YEAR_BRACKETS` may only be imported and compared with themselves (as `test_tax_service_married.py` does); never copy them, print them into another file, or derive a new expected value from them.
- **Commands.** Git Bash syntax. Shell state does not persist between tool calls, so every command below is written in full: it starts with `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend`, runs the backend interpreter `C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe`, and sets `FINANCE_TEST_DB=finance_test_filing_be` for anything that touches the test database (the conftest creates that database itself). Use `-n 2` at most: the frontend lane runs its own suite in parallel.
- **Anchors.** Every "find … replace it with" step quotes text that exists byte-for-byte in the file at that point. Lane A changes nothing in `tax_service.py`, so those anchors are current main's. In `api/taxes.py` and `schemas/taxes.py` the anchors are blocks lane A has no reason to touch; lane A does shift line numbers, so the numbers quoted under **Files:** are main's (b0324715) and only a guide: find the text. If an anchor does not match exactly once, STOP and report; never improvise another location. The one exception is an import list: if lane A added a name beside an anchor, a new name still goes in its alphabetical place, which ruff's isort check (I001) verifies. Tasks 8 and 9 say so where it can happen.
- **Appending.** "Append this block" means: at the end of the file, after exactly two blank lines. The blocks are shown without their leading blank lines; `ruff format --check` catches a wrong count.
- **Files.** LF line endings, UTF-8 without BOM. The `§` and `—` characters in comments are deliberate (the codebase uses both).
- **Lint.** Each task ends with `ruff check` and `ruff format --check` passing on `app` and `tests`.
- **Commits.** Tasks 2–9 each end with exactly one commit, made in the task's last step with the message given there; Tasks 1 and 10 change nothing and commit nothing. Every message ends with the line `Co-Authored-By: Claude <noreply@anthropic.com>` (the third `-m` in each command).
- **Scope.** Touch lane A's code only at the anchors this plan names. Never edit an existing test's expected value: the goldens must pass unchanged.
- **House rules.** A GET never rejects stored data (gaps are reported in the payload, never a 409 or 422). The browser owns no tax formula. Implementation subagents run on model `opus`.

## File map

| File | Change | Responsibility |
|---|---|---|
| `backend/app/services/tax_service.py` | Modify | `DEDUCTION_*` modes, `compute_breakdown(deduction=)`, `TaxBreakdown.deduction_method` / `deduction_amount`, the SALT steps (`_salt_figures`, `salt_cap`) |
| `backend/app/services/filing_comparison.py` | Create | The comparison's rules, pure: vocabulary, `cents`, feeds and results, `separate_rows`, `scenario_tables`, readiness helpers, `compare` |
| `backend/app/api/taxes.py` | Modify | `StatusTables`, `_partition_tables`, `_engine_tables_by_status`, `_comparison_return`, `_comparison_scenarios`, three serializers, `GET /taxes/years/{year}/filing-comparison` |
| `backend/app/schemas/taxes.py` | Modify | `ComparisonLinesOut`, `ComparisonReturnOut`, `ComparisonScenarioOut`, `FilingComparisonOut` |
| `backend/tests/test_tax_service_filing.py` | Create | Engine: deduction modes, the two fields, SALT steps |
| `backend/tests/test_filing_comparison.py` | Create | The pure module, and the router's pure assembly, with no database |
| `backend/tests/test_taxes_filing_comparison_api.py` | Create | The every-status loader and the endpoint, through the database |

## Lane A names this plan depends on

Task 1 verifies each of these and stops the plan if any is missing. This plan's code and tests use the first six directly. The last five are verified because the contract names them and the first six run through them; this plan does not call them.

1. `app.tax_keys.STATUS_FIGURE_KEYS == ("standard_deduction", "state_standard_deduction", "state_exemption_credits")`
2. `app.api.taxes._figures_by_status(db, year) -> dict[str, dict[str, Decimal]]` (async; every status' stored figures in one query; statuses with none absent)
3. `app.api.taxes._married_for_year(db, year, filing_status) -> tuple[bool, str, date | None]` (async; `(married, basis, marriage_date)`)
4. `app.api.taxes._engine_feed_from_rows(year, filing_status, people, rows, tables, person_tables, figures=None)` (the `figures` keyword merges a status' figures into the household dict)
5. `PUT /api/v1/taxes/years/{year}/figures`, body `{"filing_status": ..., "figures": {key: value or null}}`, 200 on success, null deletes (the API tests seed figures through it)
6. `app.models.TaxStatusFigure`, table `tax_status_figures` (the query-count test names the table)
7. `app.api.taxes._input_views(year, rows, columns, filing_status, figures=None)`
8. `app.api.taxes.EngineFeed.figures`
9. `app.api.taxes._status_figures(db, year, filing_status)` (async)
10. `app.api.taxes._input_people(people, married)`
11. `app.services.people.read_marriage_date(db)` (async) and `app.services.filing_status.married_at_year_end(year, marriage_date, filing_status)`

## Contract notes

- **SALT steps are lane B's.** Spec §16 lists them under lane A; contract B.1 gives them to lane B, and this plan follows the contract (Task 3). Task 1 checks that lane A did not implement them after all.
- **Contract B.1 and B.2 are implemented exactly:** the four constant names, the `deduction` keyword and its default, both `TaxBreakdown` fields with their defaults, the route, the four schema classes with every field name and type, the scenario order, the clamp note's text and the separate-return routing rule.
- **`FilingComparisonOut.filing_status` is the `FilingStatus` Literal, as the contract says.** The older outbound shapes (`TaxYearOut`, `TaxSummaryOut`) type the stored status as plain `str`. Every write path validates the status, so a stored value outside the three cannot happen today; if one ever did, this response would fail validation where the Summary would not. Kept as the contract wrote it; flagged here.
- **Additions inside lane B's own files** (contract: "adds it inside its own files only"): in `filing_comparison.py`, `ROLE_*`, `RULE_*`, `SCENARIOS_MARRIED` / `SCENARIOS_UNMARRIED`, `STATUS_JURISDICTIONS`, `CAPITAL_LOSS_KEY`, `MFS_CAPITAL_LOSS_LIMIT`, `CAPITAL_LOSS_CLAMP_NOTE`, `CENT`, `cents`, `StoredRow`, `ReturnFeed`, `ScenarioFeed`, `Lines`, `LINE_NAMES`, `ReturnResult`, `ScenarioResult`, `Comparison`, `separate_rows`, `scenario_tables`, `tables_missing`, `figures_missing`, `payroll_tables_missing`, `compare`. In `tax_service.py`, `UNKNOWN_DEDUCTION_MESSAGE`, `SALT_CAP_LAST_RAISED_YEAR`, `SALT_INDEXED_BASE_YEAR`, `SALT_CAP_2026`, `SALT_PHASEDOWN_MAGI_2026`, `SALT_INDEX_FACTOR`, `_salt_figures`. In `api/taxes.py`, `StatusTables`, `_partition_tables`, `_engine_tables_by_status`, `_comparison_return`, `_comparison_scenarios`, `_comparison_lines_out`, `_comparison_return_out`, `_comparison_scenario_out`.
- **One behaviour-neutral refactor of shared router code:** `_engine_tables` keeps its signature, query and result; its partition loop moves into `_partition_tables` so the new every-status loader cannot partition differently (Task 7).
- **`_status_figures` and `EngineFeed.figures` are verified but not called:** the comparison needs every status' figures, so it uses `_figures_by_status` once and passes each status' figures to `_engine_feed_from_rows` explicitly.
- **`difference` follows spec §11.4 literally:** it is null only without a recommendation or without a total. A computable column whose figures are missing therefore still gets one when MFJ and MFS are both comparable (only the Single reference can be in that state). The frontend decides how to show it.

## Task 1: Preflight — lane A is in place, and nothing of lane B's exists yet

Read-only. No file changes and no commit. Every STOP below means: report what you saw, verbatim, and do not start Task 2.

**Files:** none.

- [ ] **Step 1: Confirm the worktree, the branch and a clean tree**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git status --short --branch`

Expected: one line starting `## feat/filing-backend` and nothing after it. Another branch, or any modified or untracked file: STOP.

Then record lane A's tip, which Task 10 diffs against: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git rev-parse --short HEAD`. Write the hash down as LANE_A_TIP.

- [ ] **Step 2: Confirm none of this plan's new files exist**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && ls app/services/filing_comparison.py tests/test_tax_service_filing.py tests/test_filing_comparison.py tests/test_taxes_filing_comparison_api.py`

Expected: four `No such file or directory` lines. If any of the four exists: STOP.

- [ ] **Step 3: Prove every lane A name this plan depends on, and the main names it builds on**

Run:

```bash
cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe - <<'EOF_PREFLIGHT'
import importlib
import inspect
from pathlib import Path

problems = []


def load(name):
    try:
        return importlib.import_module(name)
    except Exception as exc:  # a preflight reports; it never raises
        problems.append(f"import {name}: {exc!r}")
        return None


def need(label, ok):
    if not ok:
        problems.append(label)


def params(fn):
    return list(inspect.signature(fn).parameters) if callable(fn) else []


app = load("app")
tax_keys = load("app.tax_keys")
taxes = load("app.api.taxes")
people = load("app.services.people")
filing_status = load("app.services.filing_status")
models = load("app.models")
schemas = load("app.schemas.taxes")
if app:
    print("app resolves to:", Path(app.__file__).resolve())

# Lane A (the cross-lane contract, section A).
if tax_keys:
    need(
        "tax_keys.STATUS_FIGURE_KEYS",
        getattr(tax_keys, "STATUS_FIGURE_KEYS", None)
        == ("standard_deduction", "state_standard_deduction", "state_exemption_credits"),
    )
if taxes:
    need("api.taxes._figures_by_status(db, year) async",
         inspect.iscoroutinefunction(getattr(taxes, "_figures_by_status", None))
         and params(taxes._figures_by_status) == ["db", "year"])
    need("api.taxes._married_for_year(db, year, filing_status) async",
         inspect.iscoroutinefunction(getattr(taxes, "_married_for_year", None))
         and params(taxes._married_for_year) == ["db", "year", "filing_status"])
    need("api.taxes._status_figures async",
         inspect.iscoroutinefunction(getattr(taxes, "_status_figures", None)))
    need("api.taxes._input_people", callable(getattr(taxes, "_input_people", None)))
    need("api.taxes._input_views(..., figures=)",
         "figures" in params(getattr(taxes, "_input_views", None)))
    feed_params = params(getattr(taxes, "_engine_feed_from_rows", None))
    need("api.taxes._engine_feed_from_rows(year, filing_status, people, rows, tables, person_tables, figures=)",
         feed_params[:6] == ["year", "filing_status", "people", "rows", "tables", "person_tables"]
         and "figures" in feed_params)
    need("api.taxes.EngineFeed.figures", "figures" in params(getattr(taxes, "EngineFeed", None)))
    routes = {(route.path, method) for route in taxes.router.routes
              for method in getattr(route, "methods", None) or ()}
    need("PUT /taxes/years/{year}/figures", ("/taxes/years/{year}/figures", "PUT") in routes)
    need("no filing-comparison route yet",
         not any(path.endswith("/filing-comparison") for path, _method in routes))
    # Main names this plan calls or quotes; lane A must not have renamed them.
    for name in ("_require_year", "_filing_status", "_engine_tables", "_money", "_InputRow",
                 "REVIEW_JURISDICTIONS", "FILING_STATUS_LABELS", "load_people", "Person",
                 "TaxInput", "TaxBracket", "Bracket", "MARRIED_JOINT", "Mapping", "Sequence",
                 "Iterable", "Decimal", "AsyncSession", "select", "YearPath", "get_db"):
        need(f"api.taxes.{name}", hasattr(taxes, name))
if people:
    need("services.people.read_marriage_date async",
         inspect.iscoroutinefunction(getattr(people, "read_marriage_date", None)))
if filing_status:
    need("services.filing_status.married_at_year_end",
         callable(getattr(filing_status, "married_at_year_end", None)))
if models:
    figure = getattr(models, "TaxStatusFigure", None)
    need("models.TaxStatusFigure on tax_status_figures",
         figure is not None and figure.__tablename__ == "tax_status_figures")
if schemas:
    for name in ("FilingStatus", "TaxSummariesOut"):
        need(f"schemas.taxes.{name}", hasattr(schemas, name))
    for name in ("ComparisonLinesOut", "FilingComparisonOut"):
        need(f"schemas.taxes.{name} not defined yet", not hasattr(schemas, name))

print("MISSING:" if problems else "lane A preflight: OK")
for problem in problems:
    print("  -", problem)
EOF_PREFLIGHT
```

Expected: two lines, `app resolves to: C:\Users\edyli\personal-finance-dashboard\.worktrees\filing-backend\backend\app\__init__.py` and `lane A preflight: OK`. If `app` resolves anywhere else, you are not in the worktree: STOP. If it prints `MISSING:`, STOP and report the list. Never write a shim for a missing lane A name.

- [ ] **Step 4: Check whether lane A already implemented the SALT steps**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && git diff --stat $(git merge-base main HEAD) HEAD -- app/services/tax_service.py && git grep -n "40400" -- app/services/tax_service.py`

Expected: no output from either command (the `git grep` exits 1 when it finds nothing; that is the expected result). Contract B.1 gives the SALT steps to this plan (Task 3), but spec §16 lists them under lane A. If the grep prints a line, lane A implemented them: Task 3 then runs its tests against lane A's code instead of writing its own (Task 3 says how). If only the diff prints, lane A changed `tax_service.py` some other way: carry on, and Tasks 2 and 3 STOP at any anchor that no longer matches.

- [ ] **Step 5: Baseline: the suites this plan must keep green**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_service.py tests/test_tax_service_married.py tests/test_money_flow.py tests/test_tax_keys.py tests/test_tax_reconciliation.py tests/test_tax_whatif.py tests/test_taxes_api.py tests/test_withholding_api.py tests/test_withholding_calc.py tests/test_overview_api.py tests/test_models_taxes.py tests/test_sandbox_links.py tests/test_sandbox_purity.py -q -n 2 -p no:cacheprovider`

Expected: every test passes; no failures, no errors. Write down the pass count: Tasks 2, 3 and 9 rerun this exact set (plus the new files) and must end with this count plus the new tests. On main @ b0324715, `test_tax_service.py`, `test_tax_service_married.py` and `test_money_flow.py` hold 82, 36 and 37 tests; lane A does not edit those three. A failure here belongs to lane A: STOP.

## Task 2: Engine: the deduction mode and the deduction taken (spec §7.1, §7.2)

`compute_breakdown` gains `deduction=best|standard|itemized`. `best` is today's `max(standard, itemized)`, so the default path must stay byte-identical: no existing expected value moves. `TaxBreakdown` gains `deduction_method` and `deduction_amount`, both defaulted.

**Files:**
- Modify: `backend/app/services/tax_service.py` (line numbers are main @ b0324715's; lane A does not edit this file): the `NIIT_WARNING` block (79–82), the last two fields of `TaxBreakdown` (477–478), `compute_breakdown`'s signature (574–576) and the end of its docstring (597–600), the federal deduction (673–677), the end of the `return TaxBreakdown(...)` call (869–872)
- Create: `backend/tests/test_tax_service_filing.py`

- [ ] **Step 1: Confirm nothing else builds or compares a whole `TaxBreakdown`**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && git grep -n "TaxBreakdown(" -- app tests`

Expected: exactly one line, `app/services/tax_service.py:<n>:    return TaxBreakdown(`, the one constructor call this task extends. Any other line is a construction this plan did not see: STOP and report. (Spec §7.2 says tests comparing whole `TaxBreakdown` objects must include the new fields; on main there are none. The new test in Step 2 compares two `compute_breakdown` results, so both sides carry the fields.)

- [ ] **Step 2: Write the failing tests**

Create `backend/tests/test_tax_service_filing.py` with exactly this content:

```python
"""The engine options the filing-status comparison needs (2026-12-07 filing-status spec §7):
the deduction mode with the two fields that report it, and the SALT cap's yearly steps.

Invented, deliberately round figures throughout. The golden years are only ever compared
with THEMSELVES (a forced `best` against the default call), so no expected value here is
derived from them.
"""

from dataclasses import fields
from decimal import Decimal

import pytest

from app.services.tax_service import (
    DEDUCTION_BEST,
    DEDUCTION_ITEMIZED,
    DEDUCTION_MISSING_WARNING,
    DEDUCTION_MODES,
    DEDUCTION_STANDARD,
    TaxBreakdown,
    compute_breakdown,
)
from app.tax_keys import MARRIED_SEPARATE
from tests.test_tax_service import YEAR_BRACKETS, YEAR_INPUTS, YEARS

D = Decimal
YEAR = 2026

# Flat tables, so the federal line reads off ONE product: 10% of (wages - deduction - §199A).
FLAT = {
    "federal": [(D("0.10"), D("0"))],
    "state": [(D("0.05"), D("0"))],
    "medicare": [(D("0.0145"), D("0"))],
    "social_security": [(D("0.062"), D("0"))],
    "disability": [(D("0.01"), D("0"))],
    "capital_gains": [(D("0"), D("0"))],
}
# 90000 of W-2 wages (a 90000 salary, all 24 checks) and a 15000 standard deduction.
WAGES = {
    "annual_salary": D("90000"),
    "pay_periods": D("24"),
    "standard_deduction": D("15000"),
    "state_standard_deduction": D("5000"),
    "state_exemption_credits": D("0"),
}
# 20000 itemized: 9000 of SALT (under every year's cap) and 11000 of gifts.
ITEMIZING = WAGES | {"itemized_salt": D("9000"), "itemized_donations": D("11000")}


def test_standard_forces_the_standard_deduction_even_when_itemizing_is_larger():
    breakdown = compute_breakdown(YEAR, ITEMIZING, FLAT, deduction=DEDUCTION_STANDARD)
    assert breakdown.federal.tax == D("7500")  # 10% x (90000 - 15000)
    assert breakdown.deduction_method == DEDUCTION_STANDARD
    assert breakdown.deduction_amount == D("15000")


def test_itemized_forces_the_itemized_deduction_even_when_it_is_smaller():
    small = WAGES | {"itemized_salt": D("4000")}
    breakdown = compute_breakdown(YEAR, small, FLAT, deduction=DEDUCTION_ITEMIZED)
    assert breakdown.federal.tax == D("8600")  # 10% x (90000 - 4000)
    assert breakdown.deduction_method == DEDUCTION_ITEMIZED
    assert breakdown.deduction_amount == D("4000")


def test_best_takes_the_larger_and_says_which():
    itemizes = compute_breakdown(YEAR, ITEMIZING, FLAT)
    assert itemizes.federal.tax == D("7000")  # 10% x (90000 - 20000)
    assert itemizes.deduction_method == DEDUCTION_ITEMIZED
    assert itemizes.deduction_amount == D("20000")
    standard_wins = compute_breakdown(YEAR, WAGES | {"itemized_salt": D("4000")}, FLAT)
    assert standard_wins.deduction_method == DEDUCTION_STANDARD
    assert standard_wins.deduction_amount == D("15000")


def test_a_tie_reads_standard_as_max_always_resolved_it():
    tie = compute_breakdown(YEAR, WAGES | {"itemized_donations": D("15000")}, FLAT)
    assert tie.deduction_method == DEDUCTION_STANDARD
    assert tie.deduction_amount == D("15000")
    assert tie.federal.tax == D("7500")


@pytest.mark.parametrize(
    ("deduction", "expected_tax", "expected_amount"),
    [
        (DEDUCTION_STANDARD, "7400", "15000"),  # 10% x (90000 - 15000 - 1000)
        (DEDUCTION_ITEMIZED, "6900", "20000"),  # 10% x (90000 - 20000 - 1000)
        (DEDUCTION_BEST, "6900", "20000"),
    ],
)
def test_sec199a_rides_on_top_of_every_mode_and_stays_out_of_the_amount(
    deduction, expected_tax, expected_amount
):
    inputs = ITEMIZING | {"itemized_sec199a_div": D("1000")}
    breakdown = compute_breakdown(YEAR, inputs, FLAT, deduction=deduction)
    assert breakdown.federal.tax == D(expected_tax)
    assert breakdown.deduction_amount == D(expected_amount)


def test_an_unknown_mode_raises():
    with pytest.raises(ValueError, match="must be one of best, standard, itemized; got 'cheapest'"):
        compute_breakdown(YEAR, WAGES, FLAT, deduction="cheapest")


def test_a_forced_mode_moves_nothing_but_the_deduction():
    """The comparison runs every separate return under both forced modes, so the
    missing-deduction headline must not depend on which one ran."""
    nothing = {key: value for key, value in WAGES.items() if key != "standard_deduction"}
    for deduction in DEDUCTION_MODES:
        breakdown = compute_breakdown(
            YEAR, nothing, FLAT, filing_status=MARRIED_SEPARATE, deduction=deduction
        )
        assert breakdown.deduction_amount == 0
        assert breakdown.federal.tax == D("9000")  # 10% of 90000, nothing deducted
        assert DEDUCTION_MISSING_WARNING.format(year=YEAR) in breakdown.warnings


@pytest.mark.parametrize("year", YEARS)
def test_best_is_the_default_call_byte_for_byte(year):
    """Spec §7.1: the default path is byte-identical. Whole-object equality — the two new
    fields included — against the same golden year computed without the keyword."""
    default = compute_breakdown(year, YEAR_INPUTS[year], YEAR_BRACKETS[year])
    forced = compute_breakdown(
        year, YEAR_INPUTS[year], YEAR_BRACKETS[year], deduction=DEDUCTION_BEST
    )
    assert forced == default


def test_the_new_fields_are_defaulted():
    """A breakdown built anywhere but `compute_breakdown` needs no change (spec §7.2)."""
    defaults = {field.name: field.default for field in fields(TaxBreakdown)}
    assert defaults["deduction_method"] == DEDUCTION_STANDARD
    assert defaults["deduction_amount"] == 0
```

- [ ] **Step 3: Run them to see them fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_service_filing.py -q -p no:cacheprovider`

Expected: a collection error, `ImportError: cannot import name 'DEDUCTION_BEST' from 'app.services.tax_service'`.

- [ ] **Step 4: Add the deduction modes**

In `backend/app/services/tax_service.py`, find:

```python
NIIT_WARNING = (
    "stored capital-gains rate(s) {rates} appear to fold the NIIT surcharge in — "
    "NIIT is computed as its own line; store the base rates 0.15/0.2"
)
```

Replace it with:

```python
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
```

- [ ] **Step 5: Add the two `TaxBreakdown` fields**

Find (the last two fields of `TaxBreakdown`):

```python
    totals: TaxTotals
    warnings: list[str] = field(default_factory=list)
```

Replace it with:

```python
    totals: TaxTotals
    warnings: list[str] = field(default_factory=list)
    # The deduction the federal line took, and its size BEFORE §199A (2026-12-07
    # filing-status spec §7.2). Under `best`, itemized is reported only when it EXCEEDS
    # standard, so a tie reads standard — the way max() has always resolved it. Defaulted,
    # so nothing that builds a breakdown elsewhere has to change.
    deduction_method: str = DEDUCTION_STANDARD
    deduction_amount: Decimal = ZERO
```

- [ ] **Step 6: Add the keyword to `compute_breakdown`'s signature**

Find:

```python
    filing_status: str = SINGLE,
    earners: list[EarnerWages] | None = None,
) -> TaxBreakdown:
```

Replace it with:

```python
    filing_status: str = SINGLE,
    earners: list[EarnerWages] | None = None,
    deduction: str = DEDUCTION_BEST,
) -> TaxBreakdown:
```

- [ ] **Step 7: Document the keyword and refuse an unknown mode**

Find (the end of `compute_breakdown`'s docstring and the first comment after it):

```python
    list is not "one earner with nothing": it means no wage data at all, and reads like a
    year with no W-2.
    """
    # A copy of the WHOLE dict, not just the engine's keys: materialization below reads
```

Replace it with:

```python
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
```

- [ ] **Step 8: Choose the deduction**

Find (the last line of the comment above the federal deduction, and the deduction itself):

```python
    # standard-deduction year gets it too.
    fed_deduction = (
        max(values["standard_deduction"], values["itemized_deduction"])
        + values["itemized_sec199a_div"]
    )
```

Replace it with:

```python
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
```

- [ ] **Step 9: Report the deduction on the breakdown**

Find (the end of the `return TaxBreakdown(...)` call at the bottom of `compute_breakdown`):

```python
            effective_rate=_rate(total_tax, gross_income),
        ),
        warnings=warnings,
    )
```

Replace it with:

```python
            effective_rate=_rate(total_tax, gross_income),
        ),
        warnings=warnings,
        deduction_method=deduction_method,
        deduction_amount=deduction_amount,
    )
```

- [ ] **Step 10: Run the new tests**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_service_filing.py -q -p no:cacheprovider`

Expected: `14 passed`.

- [ ] **Step 11: Run the goldens and every tax suite, unchanged**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_service.py tests/test_tax_service_married.py tests/test_money_flow.py tests/test_tax_keys.py tests/test_tax_reconciliation.py tests/test_tax_whatif.py tests/test_taxes_api.py tests/test_withholding_api.py tests/test_withholding_calc.py tests/test_overview_api.py tests/test_models_taxes.py tests/test_sandbox_links.py tests/test_sandbox_purity.py tests/test_tax_service_filing.py -q -n 2 -p no:cacheprovider`

Expected: no failures and no errors; the pass count is Task 1 Step 5's plus 14. Not one existing test file may be edited to get here: the default path is byte-identical, so a failing golden means Step 8 is wrong. Fix the code, never the test.

- [ ] **Step 12: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!`, then `<n> files already formatted` with nothing listed as `Would reformat`.

- [ ] **Step 13: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/services/tax_service.py backend/tests/test_tax_service_filing.py && git commit -m "feat(tax-engine): deduction modes and the deduction taken" -m "compute_breakdown gains deduction=best|standard|itemized. best is the max() the engine has always taken, so the default path is byte-identical and no golden moves; the forced modes are for the separate-return comparison (IRC 63(c)(6)(A)). TaxBreakdown reports deduction_method and deduction_amount (before 199A), both defaulted. 2026-12-07 filing-status spec 7.1-7.2." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

Expected: `[feat/filing-backend <sha>] feat(tax-engine): deduction modes and the deduction taken`, `2 files changed`.

## Task 3: Engine: the SALT cap's yearly steps (spec §7.3)

The 2025 reconciliation act's SALT amendment: 10,000 through 2024; 40,000 with a phase-down above 500,000 of MAGI in 2025; 40,400 and 505,000 in 2026; 101% of the year before, unrounded, in 2027–2029; 10,000 with no phase-down from 2030. The 30% rate and the 10,000 floor stay, and MFS still halves the cap, the threshold and the floor. Today's code applies 40,000 / 500,000 to every year from 2025 on.

**If Task 1 Step 4 printed a line** (lane A already implemented these steps): do Steps 1–2 only, expecting `31 passed` in Step 2 instead of failures; skip Steps 3–6; continue at Step 7, and commit only the test file in Step 9 with the subject `test(tax-engine): pin the SALT cap's yearly steps`. If Step 2 shows any failure in that case, STOP and report it: lane A's figures and spec §7.3 disagree.

**Files:**
- Modify: `backend/app/services/tax_service.py` (main @ b0324715's line numbers; Task 2 has shifted them): the SALT constants (113–121), `salt_cap` (875–893), a comment in `materialize_household` (990–991)
- Modify: `backend/tests/test_tax_service_filing.py`

- [ ] **Step 1: Write the failing tests**

In `backend/tests/test_tax_service_filing.py`, find the import block:

```python
from app.services.tax_service import (
    DEDUCTION_BEST,
    DEDUCTION_ITEMIZED,
    DEDUCTION_MISSING_WARNING,
    DEDUCTION_MODES,
    DEDUCTION_STANDARD,
    TaxBreakdown,
    compute_breakdown,
)
from app.tax_keys import MARRIED_SEPARATE
```

Replace it with:

```python
from app.services.tax_service import (
    DEDUCTION_BEST,
    DEDUCTION_ITEMIZED,
    DEDUCTION_MISSING_WARNING,
    DEDUCTION_MODES,
    DEDUCTION_STANDARD,
    TaxBreakdown,
    compute_breakdown,
    materialize_household,
    salt_cap,
)
from app.tax_keys import MARRIED_JOINT, MARRIED_SEPARATE, SINGLE
```

Then append this block to the end of the file, separated from the last test by two blank lines:

```python
# --------------------------------------------------------------------------------------
# The SALT cap's yearly steps (spec §7.3)
# --------------------------------------------------------------------------------------

# Past every threshold's phase-down: nothing is left but the floor.
FAR_ABOVE = D("10000000")


@pytest.mark.parametrize(
    ("year", "cap", "threshold"),
    [
        (2023, "10000", None),
        (2024, "10000", None),
        (2025, "40000", "500000"),
        (2026, "40400", "505000"),
        # 101% of the year before, compounded from 2026's pair and NOT rounded.
        (2027, "40804.00", "510050.00"),
        (2028, "41212.0400", "515150.5000"),
        (2029, "41624.160400", "520302.005000"),
        (2030, "10000", None),
        (2031, "10000", None),
    ],
)
def test_salt_cap_steps_by_year(year, cap, threshold):
    assert salt_cap(year, SINGLE, D("0")) == D(cap)
    # A joint return shares the single figures — it is not 2x single.
    assert salt_cap(year, MARRIED_JOINT, D("0")) == D(cap)
    if threshold is None:
        # No phase-down at any MAGI: the cap already sits at the floor.
        assert salt_cap(year, SINGLE, FAR_ABOVE) == D(cap)
        return
    # Strictly ">": MAGI AT the threshold keeps the whole cap; 1000 past it sheds 300.
    assert salt_cap(year, SINGLE, D(threshold)) == D(cap)
    assert salt_cap(year, SINGLE, D(threshold) + 1000) == D(cap) - 300
    assert salt_cap(year, SINGLE, FAR_ABOVE) == D("10000")


@pytest.mark.parametrize(
    ("year", "cap", "threshold"),
    [
        (2024, "5000", None),
        (2025, "20000", "250000"),
        (2026, "20200", "252500"),
        (2027, "20402", "255025"),
        (2028, "20606.02", "257575.25"),
        (2029, "20812.0802", "260151.0025"),
        (2030, "5000", None),
    ],
)
def test_mfs_halves_the_cap_the_threshold_and_the_floor(year, cap, threshold):
    assert salt_cap(year, MARRIED_SEPARATE, D("0")) == D(cap)
    if threshold is None:
        assert salt_cap(year, MARRIED_SEPARATE, FAR_ABOVE) == D(cap)
        return
    assert salt_cap(year, MARRIED_SEPARATE, D(threshold)) == D(cap)
    assert salt_cap(year, MARRIED_SEPARATE, D(threshold) + 1000) == D(cap) - 300
    assert salt_cap(year, MARRIED_SEPARATE, FAR_ABOVE) == D("5000")


def test_the_steps_reach_the_itemized_total_and_the_engine():
    """Through `materialize_household` (at column scale, 4dp) and into the federal line."""
    salt = {"itemized_salt": D("50000")}
    assert materialize_household(2026, salt)["itemized_deduction"] == D("40400")
    assert materialize_household(2029, salt)["itemized_deduction"] == D("41624.1604")
    assert materialize_household(2030, salt)["itemized_deduction"] == D("10000")
    assert materialize_household(2026, salt, MARRIED_SEPARATE)["itemized_deduction"] == D("20200")
    capped = compute_breakdown(
        YEAR, WAGES | {"itemized_salt": D("45000")}, FLAT, deduction=DEDUCTION_ITEMIZED
    )
    assert capped.deduction_amount == D("40400")
```

The 2027–2029 figures are 40,400 and 505,000 compounded at 1.01 and never rounded: 40,400 × 1.01 = 40,804; × 1.01 = 41,212.04; × 1.01 = 41,624.1604 (thresholds 510,050; 515,150.50; 520,302.005). `Decimal` equality ignores trailing zeros, so `D("40804.00") == D("40804")`.

- [ ] **Step 2: Run them to see them fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_service_filing.py -q -p no:cacheprovider`

Expected: `12 failed, 19 passed`. The failures are the 2026–2031 rows of `test_salt_cap_steps_by_year` (6), the 2026–2030 rows of `test_mfs_halves_the_cap_the_threshold_and_the_floor` (5) and `test_the_steps_reach_the_itemized_total_and_the_engine` (1): today's code answers 40000 (20000 separately) for every year from 2025. The 2023–2025 rows already pass.

- [ ] **Step 3: Replace the SALT constants**

In `backend/app/services/tax_service.py`, find:

```python
SALT_CAP_FIRST_RAISED_YEAR = 2025
SALT_CAP_BEFORE = Decimal("10000")
SALT_CAP_FROM = Decimal("40000")
# OBBBA's phase-down of the RAISED cap: above 500000 of MAGI the cap sheds 30 cents per
# dollar, never falling below the 10000 base. Statutory constants in code, bracket values
# as data — the same split the SALT cap itself has always used.
SALT_PHASEDOWN_MAGI = Decimal("500000")
SALT_PHASEDOWN_RATE = Decimal("0.30")
SALT_PHASEDOWN_FLOOR = Decimal("10000")
```

Replace it with:

```python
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
# the 10000 base.
SALT_PHASEDOWN_RATE = Decimal("0.30")
SALT_PHASEDOWN_FLOOR = Decimal("10000")
```

- [ ] **Step 4: Update the comment in `materialize_household` that describes the cap**

Find (inside `itemized_deduction()`):

```python
        # The SALT cap is hardcoded per column in the sheet (10000 through 2024, 40000
        # after); `salt_cap` adds the MFS halving and the >500k-MAGI phase-down. MAGI is
```

Replace it with:

```python
        # The SALT cap follows the statute's steps (`salt_cap`, 2026-12-07 filing-status
        # spec §7.3), halved filing separately and phased down above its threshold. MAGI is
```

- [ ] **Step 5: Replace `salt_cap` with the stepped version**

Find the whole function:

```python
def salt_cap(year: int, filing_status: str, magi: Decimal) -> Decimal:
    """The SALT deduction cap the itemized suggestion applies (spec §5.3).

    The sheet hardcodes the cap per column (10000 through 2024, 40000 after) and this
    keeps doing that; what it adds is the two statutory dimensions the sheet never had —
    MFS halving, and the >500k-MAGI phase-down of the raised cap. Pre-2025 there is no
    phase-down to apply: the cap already sits at the floor.
    """
    cap = SALT_CAP_FROM if year >= SALT_CAP_FIRST_RAISED_YEAR else SALT_CAP_BEFORE
    threshold = SALT_PHASEDOWN_MAGI
    floor = SALT_PHASEDOWN_FLOOR
    if filing_status == MARRIED_SEPARATE:
        cap /= MFS_HALF
        threshold /= MFS_HALF
        floor /= MFS_HALF
    if year >= SALT_CAP_FIRST_RAISED_YEAR and magi > threshold:
        phased = cap - SALT_PHASEDOWN_RATE * (magi - threshold)
        cap = phased if phased > floor else floor
    return cap
```

Replace it with:

```python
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
    never had — MFS halving of the cap, the threshold AND the floor, and the phase-down of
    a raised cap above its threshold. A year with no phase-down has nothing to phase: its
    cap already sits at the floor.
    """
    cap, threshold = _salt_figures(year)
    floor = SALT_PHASEDOWN_FLOOR
    if filing_status == MARRIED_SEPARATE:
        cap /= MFS_HALF
        floor /= MFS_HALF
        if threshold is not None:
            threshold /= MFS_HALF
    if threshold is not None and magi > threshold:
        phased = cap - SALT_PHASEDOWN_RATE * (magi - threshold)
        cap = phased if phased > floor else floor
    return cap
```

- [ ] **Step 6: Confirm no other code reads the old constants differently**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && git grep -nE "SALT_CAP_|SALT_PHASEDOWN_|SALT_INDEX" -- app tests`

Expected: every hit is in `app/services/tax_service.py`: the constants from Step 3 and their uses in `_salt_figures` / `salt_cap`. A hit anywhere else: STOP and report.

- [ ] **Step 7: Run the new tests, the goldens and every tax suite**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_service.py tests/test_tax_service_married.py tests/test_money_flow.py tests/test_tax_keys.py tests/test_tax_reconciliation.py tests/test_tax_whatif.py tests/test_taxes_api.py tests/test_withholding_api.py tests/test_withholding_calc.py tests/test_overview_api.py tests/test_models_taxes.py tests/test_sandbox_links.py tests/test_sandbox_purity.py tests/test_tax_service_filing.py -q -n 2 -p no:cacheprovider`

Expected: no failures and no errors; the pass count is Task 1 Step 5's plus 31. No existing test pins a SALT figure the new steps change. On main, the only pins outside this plan's file are a 2025 `salt_cap` check in `test_tax_service_married.py` (2025 is unchanged) and `materialize_household(2027, materialize_person({}))` in `test_tax_service.py` (no SALT, so nothing to cap). The golden years' stored SALT sits under every year's cap. If a golden fails anyway, STOP and report it; never edit its expected value.

- [ ] **Step 8: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!`, then `<n> files already formatted` with nothing listed as `Would reformat`.

- [ ] **Step 9: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/services/tax_service.py backend/tests/test_tax_service_filing.py && git commit -m "feat(tax-engine): SALT cap follows the statute's yearly steps" -m "40,400 and 505,000 in 2026; 101% a year, unrounded, through 2029 until the IRS publishes; 10,000 with no phase-down from 2030. The 30% phase-down, the 10,000 floor and MFS halving are unchanged. 2026-12-07 filing-status spec 7.3." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

Expected: `[feat/filing-backend <sha>] feat(tax-engine): SALT cap follows the statute's yearly steps`, `2 files changed`.

## Task 4: `filing_comparison`: vocabulary, feeds, routing and readiness (spec §11.1–§11.3)

The new pure module's first half: its constants, `cents`, the feed and result dataclasses, and the helpers that are rules rather than plumbing — which rows ride on which separate return, which tables a column walks, and what a column is missing. `compare` comes in Task 5.

**Files:**
- Create: `backend/app/services/filing_comparison.py`
- Create: `backend/tests/test_filing_comparison.py`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_filing_comparison.py` with exactly this content:

```python
"""The filing-status comparison's rules (2026-12-07 filing-status spec §11, §15.1), tested
without a database: `services/filing_comparison` over hand-built feeds, and the router's
pure assembly (`_comparison_scenarios`) over in-memory rows.

Invented, deliberately round figures throughout — nothing here is anyone's real return.
The household is "Me" (15 checks of a 248000 salary: 155000 of W-2 wages) and "Partner"
(20 checks of 72000: 60000); every expected figure is worked in a comment beside it.
"""

import ast
from decimal import Decimal
from pathlib import Path

import pytest

from app.api import taxes as taxes_api
from app.services import filing_comparison as fc
from app.services import tax_service
from app.tax_keys import MARRIED_JOINT, MARRIED_SEPARATE, SINGLE

D = Decimal
YEAR = 2026


def stored(key: str, value: str, person_id: int | None = None) -> taxes_api._InputRow:
    """A row as the router holds one — the frozen triple the preview overlays with."""
    return taxes_api._InputRow(key=key, person_id=person_id, value=D(value))


def table(*pairs: tuple[str, str]) -> list[tax_service.Bracket]:
    return [(D(rate), D(threshold)) for rate, threshold in pairs]


# --------------------------------------------------------------------------------------
# The module's own vocabulary and helpers
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize("value", ["1.005", "-1.005", "-0.004", "2.675", "123456789.99999", None])
def test_cents_is_the_routers_money(value):
    """`cents` is the router's `_money` (spec §11.5), spelled twice only because of the
    import direction: same quantum, same rounding, same collapsed signed zero."""
    amount = None if value is None else D(value)
    assert str(fc.cents(amount)) == str(taxes_api._money(amount))


def test_status_jurisdictions_are_the_routers_review_set():
    assert set(fc.STATUS_JURISDICTIONS) == set(taxes_api.REVIEW_JURISDICTIONS)


def test_the_scenario_plans():
    assert fc.SCENARIOS_MARRIED == (
        (MARRIED_JOINT, fc.ROLE_OPTION),
        (MARRIED_SEPARATE, fc.ROLE_OPTION),
        (SINGLE, fc.ROLE_REFERENCE),
    )
    assert fc.SCENARIOS_UNMARRIED == ((SINGLE, fc.ROLE_OPTION),)


def test_the_separate_capital_loss_limit_is_the_engines_halved():
    assert fc.MFS_CAPITAL_LOSS_LIMIT == tax_service.CAPITAL_LOSS_LIMIT / tax_service.MFS_HALF
    assert fc.MFS_CAPITAL_LOSS_LIMIT == 1500


def test_separate_rows_put_household_and_null_rows_on_the_primary():
    household = stored("interest_standard", "2000")
    legacy = stored("w2_other", "500")  # a per-person key stored with no person: the primary's
    mine = stored("annual_salary", "248000", 1)
    theirs = stored("annual_salary", "72000", 2)
    stranger = stored("annual_salary", "1000", 9)  # on nobody's roster: on no return
    routed = fc.separate_rows([household, legacy, mine, theirs, stranger], [1, 2])
    assert routed == [[household, legacy, mine], [theirs]]


def test_separate_rows_without_a_roster():
    rows = [stored("interest_standard", "2000"), stored("annual_salary", "248000")]
    assert fc.separate_rows(rows, [None]) == [rows]
    assert fc.separate_rows(rows, []) == []


def test_scenario_tables_take_payroll_from_the_year_and_nothing_else():
    status = {
        name: table(("0.1", "0"))
        for name in ("federal", "state", "medicare", "capital_gains", "social_security")
    } | {"disability": table(("0.03", "0"))}
    year = {"social_security": table(("0.062", "0")), "disability": table(("0.02", "0"))}
    tables = fc.scenario_tables(status, year)
    assert tables["federal"] == table(("0.1", "0"))
    assert tables["social_security"] == table(("0.062", "0"))
    assert tables["disability"] == table(("0.02", "0"))
    # A payroll table the YEAR lacks stays absent — never borrowed from the column's status.
    no_disability = {"social_security": year["social_security"]}
    assert "disability" not in fc.scenario_tables(status, no_disability)


def test_the_readiness_helpers():
    assert fc.tables_missing({"federal": table(("0.1", "0")), "state": []}) == [
        "state",
        "medicare",
        "capital_gains",
    ]
    # A stored zero is an answer; only absence is missing.
    assert fc.figures_missing({"standard_deduction": D("0")}) == [
        "state_standard_deduction",
        "state_exemption_credits",
    ]
    assert fc.payroll_tables_missing({"disability": table(("0.01", "0"))}) == ["social_security"]


def test_the_module_stays_pure():
    """Spec §11.1: no database and no FastAPI — the engine, the key vocabulary and the
    standard library, nothing else."""
    tree = ast.parse(Path(fc.__file__).read_text(encoding="utf-8"))
    imported = {node.module for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)}
    imported |= {
        alias.name
        for node in ast.walk(tree)
        if isinstance(node, ast.Import)
        for alias in node.names
    }
    assert imported <= {
        "collections.abc",
        "dataclasses",
        "decimal",
        "typing",
        "app.services.tax_service",
        "app.tax_keys",
    }
```

The docstring names the household the later tasks use; Me's 155000 is `materialize_person`'s 15 × 248000 / 24.

- [ ] **Step 2: Run them to see them fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_comparison.py -q -p no:cacheprovider`

Expected: a collection error, `ImportError: cannot import name 'filing_comparison' from 'app.services'`.

- [ ] **Step 3: Write the module's first half**

Create `backend/app/services/filing_comparison.py` with exactly this content:

```python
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
```

Notes for the reviewer:
- `separate_rows` uses a PEP 695 type parameter bounded by a Protocol, the house style of `services/ordering.py`'s `apply_order[R: ListRow]`. It hands back the caller's own row objects (stored `TaxInput`s or the router's `_InputRow`s), so the router's assembly reads them exactly as the Summary does.
- `STATUS_JURISDICTIONS` is derived rather than imported because the router imports this module; `test_status_jurisdictions_are_the_routers_review_set` pins it to `REVIEW_JURISDICTIONS`. Its order is `JURISDICTIONS`' (federal, state, medicare, capital_gains), so `tables_missing` lists in tax_keys order, as `_missing_for_status` does.
- `cents` mirrors the router's `_money` for the same reason, and `test_cents_is_the_routers_money` pins the two together.

- [ ] **Step 4: Run the tests**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_comparison.py -q -p no:cacheprovider`

Expected: `14 passed`.

- [ ] **Step 5: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!`, then `<n> files already formatted` with nothing listed as `Would reformat`.

- [ ] **Step 6: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/services/filing_comparison.py backend/tests/test_filing_comparison.py && git commit -m "feat(filing-comparison): vocabulary, routing and readiness helpers" -m "The pure comparison module's first half: scenario plans, the feed and result shapes, cents (the router's _money, pinned by a test), separate-return row routing, per-scenario tables (payroll from the year's own status) and the readiness helpers. No database, no FastAPI. 2026-12-07 filing-status spec 11.1-11.3." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

Expected: `[feat/filing-backend <sha>] feat(filing-comparison): vocabulary, routing and readiness helpers`, `2 files changed`.

## Task 5: `filing_comparison.compare`: columns, readiness, the recommendation (spec §11.2–§11.4)

Every column computed, every return through `compute_breakdown`, money in cents per return, and the recommendation with its differences. Every separate return still takes its own best deduction here; Task 6 adds the two MFS rules.

**Files:**
- Modify: `backend/app/services/filing_comparison.py`
- Modify: `backend/tests/test_filing_comparison.py`

- [ ] **Step 1: Write the failing tests**

Append this block to the end of `backend/tests/test_filing_comparison.py`, separated from the last test by two blank lines:

```python
# --------------------------------------------------------------------------------------
# compare(): the columns, readiness, the recommendation
# --------------------------------------------------------------------------------------

# Payroll is the same under every status (the comparison takes it from the year's own).
PAYROLL = {
    "social_security": table(("0.062", "0"), ("0", "150000")),
    "disability": table(("0.01", "0")),
}
TABLES = {
    SINGLE: PAYROLL
    | {
        "federal": table(("0.10", "0"), ("0.20", "50000")),
        "state": table(("0.05", "0")),
        "medicare": table(("0.0145", "0"), ("0.0235", "200000")),
        "capital_gains": table(("0", "0"), ("0.15", "40000")),
    },
    MARRIED_JOINT: PAYROLL
    | {
        "federal": table(("0.10", "0"), ("0.20", "100000")),
        "state": table(("0.05", "0")),
        "medicare": table(("0.0145", "0"), ("0.0235", "250000")),
        "capital_gains": table(("0", "0"), ("0.15", "80000")),
    },
    MARRIED_SEPARATE: PAYROLL
    | {
        "federal": table(("0.10", "0"), ("0.20", "50000")),
        "state": table(("0.05", "0")),
        "medicare": table(("0.0145", "0"), ("0.0235", "125000")),
        "capital_gains": table(("0", "0"), ("0.15", "40000")),
    },
}
FIGURES = {
    SINGLE: {
        "standard_deduction": D("15000"),
        "state_standard_deduction": D("5000"),
        "state_exemption_credits": D("100"),
    },
    MARRIED_JOINT: {
        "standard_deduction": D("30000"),
        "state_standard_deduction": D("10000"),
        "state_exemption_credits": D("200"),
    },
    MARRIED_SEPARATE: {
        "standard_deduction": D("15000"),
        "state_standard_deduction": D("5000"),
        "state_exemption_credits": D("100"),
    },
}
ME = {"annual_salary": D("248000"), "pay_periods": D("15")}  # 155000 of W-2 wages
PARTNER = {"annual_salary": D("72000"), "pay_periods": D("20")}  # 60000
COUPLE = ((1, "Me", ME), (2, "Partner", PARTNER))


def merged(*parts: dict[str, Decimal]) -> dict[str, Decimal]:
    """Dicts summed key by key, the way the router sums a return's columns."""
    total: dict[str, Decimal] = {}
    for part in parts:
        for key, value in part.items():
            total[key] = total.get(key, D("0")) + value
    return total


def joint_feed(figures, household=None, people=COUPLE) -> fc.ReturnFeed:
    """One joint return: the household's rows, the status' figures and everybody's rows,
    one wage bundle per person — the shape `_assemble_earners` gives a two-earner year."""
    rows = [person for _id, _name, person in people]
    return fc.ReturnFeed(
        None,
        None,
        inputs=merged(figures, household or {}, *rows),
        earners=[tax_service.earner_from_inputs(person) for person in rows],
    )


def separate_feeds(figures, household=None, people=COUPLE) -> list[fc.ReturnFeed]:
    """One return per person: the household's rows on the primary's alone, the status'
    figures on every one (spec §11.2)."""
    feeds = []
    for index, (person_id, name, rows) in enumerate(people):
        own = (household or {}) if index == 0 else {}
        feeds.append(fc.ReturnFeed(person_id, name, inputs=merged(figures, own, rows)))
    return feeds


def married_scenarios(tables=TABLES, figures=FIGURES, household=None, year_status=MARRIED_JOINT):
    """A married year's three columns, built the way the router builds them."""
    built = []
    for status, role in fc.SCENARIOS_MARRIED:
        status_figures = figures.get(status, {})
        if status == MARRIED_JOINT:
            returns = [joint_feed(status_figures, household)]
        else:
            returns = separate_feeds(status_figures, household)
        built.append(
            fc.ScenarioFeed(
                status,
                role,
                status == year_status,
                returns,
                fc.scenario_tables(tables.get(status, {}), tables[year_status]),
                status_figures,
            )
        )
    return built


def by_status(comparison: fc.Comparison) -> dict[str, fc.ScenarioResult]:
    return {scenario.filing_status: scenario for scenario in comparison.scenarios}


def test_the_joint_column_is_compute_breakdown_on_the_joint_feed():
    joint = by_status(fc.compare(YEAR, married_scenarios(), married=True))[MARRIED_JOINT]
    feed = joint_feed(FIGURES[MARRIED_JOINT])
    engine = tax_service.compute_breakdown(
        YEAR,
        feed.inputs,
        TABLES[MARRIED_JOINT],
        filing_status=MARRIED_JOINT,
        earners=feed.earners,
    )
    assert joint.total_tax == fc.cents(engine.totals.total_tax) == D("55337.50")
    [only] = joint.returns
    assert (only.person_id, only.name, only.total_tax) == (None, None, D("55337.50"))
    assert only.agi == D("215000.00")
    assert (only.deduction_method, only.deduction_amount) == ("standard", D("30000.00"))
    # 10% x 100000 + 20% x (215000 - 30000 - 100000) = 27000 federal; 5% x (215000 -
    # 10000) - 200 = 10050 state; 1.45% x 215000 = 3117.50 Medicare, under MFJ's 250000
    # tier; 6.2% x (150000 capped + 60000) = 13020; 1% x 215000 = 2150 disability.
    assert joint.lines == fc.Lines(
        federal=D("27000.00"),
        capital_gains=D("0.00"),
        niit=D("0.00"),
        state=D("10050.00"),
        medicare=D("3117.50"),
        social_security=D("13020.00"),
        disability=D("2150.00"),
    )
    assert only.lines == joint.lines


def test_mfs_is_the_sum_of_two_returns():
    separate = by_status(fc.compare(YEAR, married_scenarios(), married=True))[MARRIED_SEPARATE]
    me, partner = separate.returns
    # Me: 5000 + 20% x (155000 - 15000 - 50000) = 23000 federal; 5% x 150000 - 100 = 7400
    # state; 1.45% x 125000 + 2.35% x 30000 = 2517.50 Medicare (MFS's tier is 125000);
    # 6.2% x 150000 = 9300; 1% x 155000 = 1550.
    assert (me.person_id, me.name, me.total_tax) == (1, "Me", D("43767.50"))
    # Partner: 10% x 45000 = 4500; 5% x 55000 - 100 = 2650; 870; 3720; 600.
    assert (partner.person_id, partner.name, partner.total_tax) == (2, "Partner", D("12340.00"))
    assert separate.total_tax == me.total_tax + partner.total_tax == D("56107.50")
    assert separate.lines.federal == D("27500.00")


def test_the_single_reference_is_two_single_returns():
    single = by_status(fc.compare(YEAR, married_scenarios(), married=True))[SINGLE]
    # Me as above but under Single's 200000 Medicare tier: 1.45% x 155000 = 2247.50.
    assert [result.total_tax for result in single.returns] == [D("43497.50"), D("12340.00")]
    assert single.total_tax == D("55837.50")
    assert (single.role, single.deduction_rule) == (fc.ROLE_REFERENCE, fc.RULE_EACH_BEST)


def test_the_additional_medicare_tier_is_each_columns_own():
    """Spec §11.2: each column walks its own status' Medicare table over each return's
    combined wages. 215000 jointly is under MFJ's 250000; Me's 155000 alone is over MFS's
    125000 (2.35% on 30000) but under Single's 200000."""
    columns = by_status(fc.compare(YEAR, married_scenarios(), married=True))
    assert columns[MARRIED_JOINT].lines.medicare == D("3117.50")
    assert columns[MARRIED_SEPARATE].lines.medicare == D("3387.50")
    assert columns[SINGLE].lines.medicare == D("3117.50")


def test_payroll_lines_are_identical_in_every_column():
    columns = fc.compare(YEAR, married_scenarios(), married=True).scenarios
    assert {(column.lines.social_security, column.lines.disability) for column in columns} == {
        (D("13020.00"), D("2150.00"))
    }


def test_the_cheaper_option_is_recommended_and_differences_run_from_it():
    comparison = fc.compare(YEAR, married_scenarios(), married=True)
    assert comparison.recommended == MARRIED_JOINT
    assert [(column.filing_status, column.difference) for column in comparison.scenarios] == [
        (MARRIED_JOINT, D("0.00")),
        (MARRIED_SEPARATE, D("770.00")),
        (SINGLE, D("500.00")),
    ]


def test_separate_is_recommended_when_it_is_cheaper():
    cheap = TABLES | {
        MARRIED_SEPARATE: TABLES[MARRIED_SEPARATE] | {"federal": table(("0.05", "0"))}
    }
    comparison = fc.compare(YEAR, married_scenarios(tables=cheap), married=True)
    columns = by_status(comparison)
    # A 5% MFS federal: Me 7000 + 7400 + 2517.50 + 9300 + 1550; Partner 2250 + 2650 + 870 +
    # 3720 + 600.
    assert columns[MARRIED_SEPARATE].total_tax == D("37857.50")
    assert comparison.recommended == MARRIED_SEPARATE
    assert columns[MARRIED_SEPARATE].difference == D("0.00")
    assert columns[MARRIED_JOINT].difference == D("17480.00")
    assert columns[SINGLE].difference == D("17980.00")


def test_the_reference_is_never_recommended_even_when_cheapest():
    cheap = TABLES | {SINGLE: TABLES[SINGLE] | {"federal": table(("0.01", "0"))}}
    comparison = fc.compare(YEAR, married_scenarios(tables=cheap), married=True)
    single = by_status(comparison)[SINGLE]
    # A 1% Single federal: Me 1400 + 7400 + 2247.50 + 9300 + 1550; Partner 450 + 2650 + 870
    # + 3720 + 600.
    assert single.total_tax == D("30187.50")
    assert comparison.recommended == MARRIED_JOINT
    # What marrying costs this couple, read backwards: the reference is negative.
    assert single.difference == D("-25150.00")


def test_an_exact_tie_goes_to_mfj():
    flat = {
        "federal": table(("0.20", "0")),
        "state": table(("0.05", "0")),
        "medicare": table(("0.0145", "0")),
        "capital_gains": table(("0.15", "0")),
        "social_security": table(("0.062", "0")),
        "disability": table(("0.01", "0")),
    }
    tables = dict.fromkeys((SINGLE, MARRIED_JOINT, MARRIED_SEPARATE), flat)
    comparison = fc.compare(YEAR, married_scenarios(tables=tables), married=True)
    columns = by_status(comparison)
    # Flat rates, and MFJ's figures exactly twice MFS's: the two totals cannot differ.
    assert columns[MARRIED_JOINT].total_tax == columns[MARRIED_SEPARATE].total_tax
    assert columns[MARRIED_JOINT].total_tax == D("65647.50")
    assert comparison.recommended == MARRIED_JOINT
    assert columns[MARRIED_SEPARATE].difference == D("0.00")


def test_a_missing_status_table_leaves_the_column_without_totals():
    gap = TABLES | {
        MARRIED_SEPARATE: {k: v for k, v in TABLES[MARRIED_SEPARATE].items() if k != "federal"}
    }
    comparison = fc.compare(YEAR, married_scenarios(tables=gap), married=True)
    separate = by_status(comparison)[MARRIED_SEPARATE]
    assert separate.tables_missing == ["federal"]
    assert (separate.computable, separate.comparable) == (False, False)
    assert separate.total_tax is None and separate.lines is None and separate.returns == []
    assert separate.difference is None
    assert separate.deduction_rule == fc.RULE_BOTH_STANDARD
    # MFJ has nothing to be compared with: it still computes, but nothing is recommended.
    assert by_status(comparison)[MARRIED_JOINT].total_tax == D("55337.50")
    assert comparison.recommended is None
    assert [column.difference for column in comparison.scenarios] == [None, None, None]


def test_missing_figures_compute_but_never_decide():
    figures = FIGURES | {MARRIED_SEPARATE: {}}
    comparison = fc.compare(YEAR, married_scenarios(figures=figures), married=True)
    separate = by_status(comparison)[MARRIED_SEPARATE]
    assert separate.figures_missing == [
        "standard_deduction",
        "state_standard_deduction",
        "state_exemption_credits",
    ]
    assert (separate.computable, separate.comparable) == (True, False)
    # Nothing deducted anywhere: Me 26000 + 7750 + 2517.50 + 9300 + 1550; Partner 7000 +
    # 3000 + 870 + 3720 + 600.
    assert separate.total_tax == D("62307.50")
    assert tax_service.DEDUCTION_MISSING_WARNING.format(year=YEAR) in separate.warnings
    assert comparison.recommended is None
    assert [column.difference for column in comparison.scenarios] == [None, None, None]


def test_a_stored_zero_figure_is_present():
    zero = FIGURES[MARRIED_SEPARATE] | {"state_exemption_credits": D("0")}
    comparison = fc.compare(
        YEAR, married_scenarios(figures=FIGURES | {MARRIED_SEPARATE: zero}), married=True
    )
    separate = by_status(comparison)[MARRIED_SEPARATE]
    assert separate.figures_missing == []
    assert separate.comparable is True


def test_a_payroll_table_missing_under_the_years_status_is_zero_in_every_column():
    """The year is MFJ and MFJ has no Social Security table. MFS and Single DO have one,
    but payroll comes from the year's own status, so every column carries the same zero."""
    no_ss = TABLES | {
        MARRIED_JOINT: {k: v for k, v in TABLES[MARRIED_JOINT].items() if k != "social_security"}
    }
    comparison = fc.compare(YEAR, married_scenarios(tables=no_ss), married=True)
    assert fc.payroll_tables_missing(no_ss[MARRIED_JOINT]) == ["social_security"]
    assert {column.lines.social_security for column in comparison.scenarios} == {D("0.00")}
    # Every total above less its 13020 of Social Security.
    assert [column.total_tax for column in comparison.scenarios] == [
        D("42317.50"),
        D("43087.50"),
        D("42817.50"),
    ]
    assert all(column.computable and column.comparable for column in comparison.scenarios)
    warning = tax_service.JURISDICTION_WARN_MISSING.format(j="social_security", year=YEAR)
    # Raised by both separate returns, said once (spec §11.5).
    assert by_status(comparison)[MARRIED_SEPARATE].warnings.count(warning) == 1


def test_an_unmarried_year_is_single_alone():
    def single(tables):
        return fc.ScenarioFeed(
            SINGLE,
            fc.ROLE_OPTION,
            True,
            separate_feeds(FIGURES[SINGLE], people=COUPLE[:1]),
            tables,
            FIGURES[SINGLE],
        )

    comparison = fc.compare(YEAR, [single(TABLES[SINGLE])], married=False)
    assert comparison.recommended == SINGLE
    [only] = comparison.scenarios
    assert (only.total_tax, only.difference) == (D("43497.50"), D("0.00"))
    # Still Single when the column cannot run: it is the only status the year can file.
    stuck = fc.compare(YEAR, [single({})], married=False)
    assert stuck.recommended == SINGLE
    assert stuck.scenarios[0].difference is None
```

How the fixtures work: `TABLES` gives each status invented two-tier federal, Medicare and capital-gains tables over shared payroll tables (Social Security stops at an invented 150000 wage base), and `FIGURES` invented standard deductions and credits, MFJ's exactly twice MFS's. `married_scenarios` builds the three columns the way the router will in Task 8: the joint return sums everybody's rows and carries one wage bundle per person (`earner_from_inputs`); each separate return carries the status' figures and its own rows, with the household's on the primary's alone. Every expected value is worked in the comment beside it.

- [ ] **Step 2: Run them to see them fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_comparison.py -q -p no:cacheprovider`

Expected: `14 failed, 14 passed`; each failure is `AttributeError: module 'app.services.filing_comparison' has no attribute 'compare'`.

- [ ] **Step 3: Import what `compare` needs**

In `backend/app/services/filing_comparison.py`, find:

```python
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
```

Replace it with:

```python
from dataclasses import dataclass, field, fields, replace
from decimal import ROUND_HALF_UP, Decimal
from typing import Protocol

from app.services.tax_service import (
    CAPITAL_LOSS_LIMIT,
    DEDUCTION_BEST,
    MFS_HALF,
    ZERO,
    Bracket,
    EarnerWages,
    TaxBreakdown,
    compute_breakdown,
)
```

- [ ] **Step 4: Add `compare` and its helpers**

Append this block to the end of `backend/app/services/filing_comparison.py`, separated from `payroll_tables_missing` by two blank lines:

```python
@dataclass(frozen=True)
class _Run:
    """One engine run of one return: the result in cents, and the warnings it raised."""

    result: ReturnResult
    warnings: list[str]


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


def _run(year: int, scenario: ScenarioFeed, feed: ReturnFeed, deduction: str) -> _Run:
    """One return through the engine, under its scenario's status and tables."""
    breakdown = compute_breakdown(
        year,
        feed.inputs,
        scenario.tables,
        filing_status=scenario.filing_status,
        earners=feed.earners,
        deduction=deduction,
    )
    return _Run(
        result=ReturnResult(
            person_id=feed.person_id,
            name=feed.name,
            total_tax=cents(breakdown.totals.total_tax),
            lines=_lines_of(breakdown),
            agi=cents(breakdown.federal.agi),
            deduction_method=breakdown.deduction_method,
            deduction_amount=cents(breakdown.deduction_amount),
        ),
        warnings=list(breakdown.warnings),
    )


def _each_best(year: int, scenario: ScenarioFeed) -> tuple[list[_Run], str, list[str]]:
    """Every return takes its own better deduction: a joint return chooses for itself, and
    so does each single filer of the Single reference (spec §11.2)."""
    runs = [_run(year, scenario, feed, DEDUCTION_BEST) for feed in scenario.returns]
    return runs, RULE_EACH_BEST, []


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
```

Notes for the reviewer:
- A return's `total_tax` is `cents(engine total)`, and a column's total and lines are sums of its returns' cents (spec §11.5's "summed over the returns"), so a column always adds up on screen.
- A column with a status table missing has no totals, no lines and no returns (spec §11.3). Its rule is the one it would start from: `both_standard` for MFS, `each_best` otherwise.
- Warnings are the engine's own sentences, each kept once per column in first-seen order (spec §11.5's "de-duplicated across returns"). A separate return's missing-inputs warning lists household keys too: the warning names inputs the return did not carry, and that is accurate for a return filed without the household's rows. They are not filtered.

- [ ] **Step 5: Run the tests**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_comparison.py -q -p no:cacheprovider`

Expected: `28 passed`.

- [ ] **Step 6: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!`, then `<n> files already formatted` with nothing listed as `Would reformat`.

- [ ] **Step 7: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/services/filing_comparison.py backend/tests/test_filing_comparison.py && git commit -m "feat(filing-comparison): compare() - columns, readiness, recommendation" -m "Every return through compute_breakdown under its column's status and tables; totals and lines are sums of per-return cents. A missing status table leaves a column without totals; missing figures leave it computable but never deciding. Married years recommend the cheaper of MFJ and MFS (a tie goes to MFJ), never the Single reference; unmarried years recommend single. 2026-12-07 filing-status spec 11.2-11.4." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

Expected: `[feat/filing-backend <sha>] feat(filing-comparison): compare() - columns, readiness, recommendation`, `2 files changed`.

## Task 6: `filing_comparison`: the MFS rules (spec §11.2)

Two rules couple separate returns. Deductions: if one spouse itemizes, the other must too (IRC §63(c)(6)(A)), so every return runs once with `deduction=standard` and once with `deduction=itemized`, and the cheaper set wins, a tie keeping standard. Capital loss: a stored loss beyond the separate return's 1,500 limit is clamped on the primary's return, with a note. The Single reference keeps each return's own best and the 3,000 limit, so it gets neither rule.

**Files:**
- Modify: `backend/app/services/filing_comparison.py`
- Modify: `backend/tests/test_filing_comparison.py`

- [ ] **Step 1: Write the failing tests**

Append this block to the end of `backend/tests/test_filing_comparison.py`, separated from the last test by two blank lines:

```python
# --------------------------------------------------------------------------------------
# Married filing separately: deduction coupling and the capital-loss clamp
# --------------------------------------------------------------------------------------

# Flat rates and no wage base, so a deduction moves federal tax by exactly 20% of itself.
FLAT = {
    "federal": table(("0.20", "0")),
    "state": table(("0.05", "0")),
    "medicare": table(("0.0145", "0")),
    "capital_gains": table(("0.15", "0")),
    "social_security": table(("0.062", "0")),
    "disability": table(("0.01", "0")),
}
EARNER = {"annual_salary": D("132000"), "pay_periods": D("20")}  # 110000 of W-2 wages


def separate_only(household: dict[str, Decimal]) -> fc.ScenarioResult:
    """MFS alone over FLAT: EARNER with every household row, and PARTNER.

    Both standard: EARNER 20% x 95000 = 19000 + 5% x 105000 - 100 = 5150 + 1595 + 6820 +
    1100 = 33665; PARTNER 9000 + 2650 + 870 + 3720 + 600 = 16840; 50505 together.
    """
    returns = separate_feeds(
        FIGURES[MARRIED_SEPARATE], household, people=((1, "Me", EARNER), (2, "Partner", PARTNER))
    )
    scenario = fc.ScenarioFeed(
        MARRIED_SEPARATE, fc.ROLE_OPTION, True, returns, FLAT, FIGURES[MARRIED_SEPARATE]
    )
    [result] = fc.compare(YEAR, [scenario], married=True).scenarios
    return result


def test_coupling_itemizes_both_returns_when_that_is_cheaper():
    # 15000 + 25200 = 40200 itemized on Me's return saves 20% x 25200 = 5040 there; Partner,
    # forced to itemize their 0, pays 20% x 15000 = 3000 more. The pair saves 2040.
    result = separate_only({"itemized_salt": D("15000"), "itemized_donations": D("25200")})
    assert result.deduction_rule == fc.RULE_BOTH_ITEMIZED
    assert result.total_tax == D("48465.00")
    assert [(r.deduction_method, r.deduction_amount) for r in result.returns] == [
        ("itemized", D("40200.00")),
        ("itemized", D("0.00")),
    ]


def test_coupling_keeps_both_standard_when_itemizing_costs_more():
    # 10000 itemized: Me pays 20% x 5000 = 1000 more, Partner 3000 more.
    result = separate_only({"itemized_salt": D("10000")})
    assert result.deduction_rule == fc.RULE_BOTH_STANDARD
    assert result.total_tax == D("50505.00")
    assert [r.deduction_method for r in result.returns] == ["standard", "standard"]


def test_a_coupling_tie_keeps_standard():
    # 30000 itemized: Me saves 20% x 15000 = 3000, Partner pays exactly 3000 more.
    result = separate_only({"itemized_donations": D("30000")})
    assert result.deduction_rule == fc.RULE_BOTH_STANDARD
    assert result.total_tax == D("50505.00")


def test_the_single_reference_lets_each_return_take_its_own_best():
    # 21000 itemized on Me's return beats Single's 15000 standard; Partner has nothing to
    # itemize. Filed separately the pair is coupled instead: itemizing saves Me 20% x 6000
    # = 1200 but costs Partner 2500, so both take the standard deduction.
    household = {"itemized_salt": D("12000"), "itemized_donations": D("9000")}
    columns = by_status(fc.compare(YEAR, married_scenarios(household=household), married=True))
    single = columns[SINGLE]
    assert single.deduction_rule == fc.RULE_EACH_BEST
    assert [(r.deduction_method, r.deduction_amount) for r in single.returns] == [
        ("itemized", D("21000.00")),
        ("standard", D("15000.00")),
    ]
    assert single.total_tax == D("54637.50")
    separate = columns[MARRIED_SEPARATE]
    assert separate.deduction_rule == fc.RULE_BOTH_STANDARD
    assert [r.deduction_method for r in separate.returns] == ["standard", "standard"]


def test_the_capital_loss_clamp_is_mfs_only_and_says_so():
    loss = {"capital_loss_deductions": D("-2000")}
    columns = by_status(fc.compare(YEAR, married_scenarios(household=loss), married=True))
    separate = columns[MARRIED_SEPARATE]
    # Only 1500 of the 2000 is deductible on Me's separate return.
    assert separate.returns[0].agi == D("153500.00")
    assert separate.notes == ["Capital loss limited to $1,500 on Me's separate return."]
    # Clamped, so the engine's over-the-cap warning has nothing left to say.
    assert not any("exceeds the statutory cap" in warning for warning in separate.warnings)
    # A joint return and a single one deduct all 2000 (their limit is 3000), with no note.
    assert columns[MARRIED_JOINT].returns[0].agi == D("213000.00")
    assert columns[SINGLE].returns[0].agi == D("153000.00")
    assert columns[MARRIED_JOINT].notes == columns[SINGLE].notes == []


@pytest.mark.parametrize("stored_loss", ["-1500", "-200", "800"])
def test_a_loss_within_the_limit_or_a_positive_value_is_left_alone(stored_loss):
    household = {"capital_loss_deductions": D(stored_loss)}
    columns = by_status(fc.compare(YEAR, married_scenarios(household=household), married=True))
    separate = columns[MARRIED_SEPARATE]
    assert separate.notes == []
    assert separate.returns[0].agi == D("155000") + D(stored_loss)


def test_the_clamp_note_without_a_name_says_your():
    inputs = merged(FIGURES[MARRIED_SEPARATE], ME, {"capital_loss_deductions": D("-2000")})
    scenario = fc.ScenarioFeed(
        MARRIED_SEPARATE,
        fc.ROLE_OPTION,
        True,
        [fc.ReturnFeed(None, None, inputs=inputs)],
        TABLES[MARRIED_SEPARATE],
        FIGURES[MARRIED_SEPARATE],
    )
    [result] = fc.compare(YEAR, [scenario], married=True).scenarios
    assert result.notes == ["Capital loss limited to $1,500 on your separate return."]
```

`separate_only` prices MFS alone over flat tables, so a deduction moves federal tax by exactly 20% of itself and every coupling case is one line of arithmetic (worked in each test's comment).

- [ ] **Step 2: Run them to see them fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_comparison.py -q -p no:cacheprovider`

Expected: `6 failed, 31 passed`. The three cases of `test_a_loss_within_the_limit_or_a_positive_value_is_left_alone` already pass: they pin what must NOT change. The six failures: the three coupling tests (`deduction_rule` is still `each_best`), the Single-reference test (its MFS half asserts `both_standard`) and the two clamp tests (no note yet).

- [ ] **Step 3: Import the forced modes**

In `backend/app/services/filing_comparison.py`, find (inside the `from app.services.tax_service import (...)` block):

```python
    CAPITAL_LOSS_LIMIT,
    DEDUCTION_BEST,
    MFS_HALF,
```

Replace it with:

```python
    CAPITAL_LOSS_LIMIT,
    DEDUCTION_BEST,
    DEDUCTION_ITEMIZED,
    DEDUCTION_STANDARD,
    MFS_HALF,
```

- [ ] **Step 4: Add the clamp and the separate-return run**

Find (the end of `_each_best`):

```python
    runs = [_run(year, scenario, feed, DEDUCTION_BEST) for feed in scenario.returns]
    return runs, RULE_EACH_BEST, []
```

Replace it with:

```python
    runs = [_run(year, scenario, feed, DEDUCTION_BEST) for feed in scenario.returns]
    return runs, RULE_EACH_BEST, []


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
    whose = f"{primary.name}'s" if primary.name else "your"
    note = CAPITAL_LOSS_CLAMP_NOTE.format(limit=f"{MFS_CAPITAL_LOSS_LIMIT:,.0f}", whose=whose)
    return [clamped, *others], [note]


def _separately(year: int, scenario: ScenarioFeed) -> tuple[list[_Run], str, list[str]]:
    """Married filing separately, under the two rules the statute couples the returns by
    (spec §11.2).

    Deductions: if one spouse itemizes the other must too (IRC §63(c)(6)(A)), so every
    return runs once taking the standard deduction and once itemizing, each set is summed,
    and the cheaper set wins — a tie keeps standard. Capital loss: the household's loss
    rides on the primary's return, clamped to the separate return's limit.
    """
    returns, notes = _clamp_capital_loss(scenario.returns)
    standard = [_run(year, scenario, feed, DEDUCTION_STANDARD) for feed in returns]
    itemized = [_run(year, scenario, feed, DEDUCTION_ITEMIZED) for feed in returns]
    if _total(itemized) < _total(standard):
        return itemized, RULE_BOTH_ITEMIZED, notes
    return standard, RULE_BOTH_STANDARD, notes
```

The note's wording is the contract's, `Capital loss limited to $1,500 on {name}'s separate return.`; a primary with no name (a database with no roster) reads `on your separate return`. The limit comes from the engine (`CAPITAL_LOSS_LIMIT / MFS_HALF`), so the clamp and the engine's own over-the-cap warning cannot disagree.

- [ ] **Step 5: Dispatch MFS to it**

Find (in `_scenario`):

```python
    runs, rule, notes = _each_best(year, scenario)
```

Replace it with:

```python
    if scenario.filing_status == MARRIED_SEPARATE:
        runs, rule, notes = _separately(year, scenario)
    else:
        runs, rule, notes = _each_best(year, scenario)
```

- [ ] **Step 6: Run the tests**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_comparison.py -q -p no:cacheprovider`

Expected: `37 passed`.

- [ ] **Step 7: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!`, then `<n> files already formatted` with nothing listed as `Would reformat`.

- [ ] **Step 8: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/services/filing_comparison.py backend/tests/test_filing_comparison.py && git commit -m "feat(filing-comparison): MFS deduction coupling and capital-loss clamp" -m "Separate returns run under both forced deduction modes and keep the cheaper set (a tie keeps standard), per IRC 63(c)(6)(A). A household loss beyond the separate return's 1,500 limit is clamped on the primary's return, with a note. The Single reference keeps each return's own best. 2026-12-07 filing-status spec 11.2." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

Expected: `[feat/filing-backend <sha>] feat(filing-comparison): MFS deduction coupling and capital-loss clamp`, `2 files changed`.

## Task 7: Router: every status' tables in one query (spec §11.1)

The comparison needs every status' tables. Three `_engine_tables` calls would be three queries; this task adds `_engine_tables_by_status`, one query over the year, and moves `_engine_tables`' partition loop into `_partition_tables` so the two loaders cannot partition differently. `_engine_tables` keeps its signature, its query and its result.

**Files:**
- Modify: `backend/app/api/taxes.py`: the body of `_engine_tables` (main @ b0324715 lines 591–606; lane A shifts the numbers, so find the text)
- Create: `backend/tests/test_taxes_filing_comparison_api.py`

- [ ] **Step 1: Write the API test module's fixtures and the failing loader tests**

Create `backend/tests/test_taxes_filing_comparison_api.py` with exactly this content:

```python
"""GET /taxes/years/{year}/filing-comparison and the one-query table loader behind it
(2026-12-07 filing-status spec §11, §15.1).

Invented, deliberately round figures throughout — nothing here is anyone's real return.
"Me" earns 155000 (15 checks of a 248000 salary) and "Partner" 60000 (20 checks of 72000);
test_filing_comparison.py works the same household figure by figure. People, years, inputs
and bracket rows are seeded through the ORM, as test_taxes_api's married tests seed them;
the status figures and the marriage date go through the endpoints that own them.
"""

import re
from decimal import Decimal

import pytest

from app.api import taxes as taxes_api
from app.models import Person, TaxBracket, TaxInput, TaxYear
from app.seed import seed_tax_definitions
from app.tax_keys import MARRIED_JOINT, MARRIED_SEPARATE, SINGLE
from tests.ordering_helpers import recorded_sql

YEARS = "/api/v1/taxes/years"
MARRIAGE_DATE = "/api/v1/household/marriage-date"
YEAR = 2026
URL = f"{YEARS}/{YEAR}/filing-comparison"

STATUS_TABLES = {
    SINGLE: {
        "federal": [("0.10", "0"), ("0.20", "50000")],
        "state": [("0.05", "0")],
        "medicare": [("0.0145", "0"), ("0.0235", "200000")],
        "capital_gains": [("0", "0"), ("0.15", "40000")],
    },
    MARRIED_JOINT: {
        "federal": [("0.10", "0"), ("0.20", "100000")],
        "state": [("0.05", "0")],
        "medicare": [("0.0145", "0"), ("0.0235", "250000")],
        "capital_gains": [("0", "0"), ("0.15", "80000")],
    },
    MARRIED_SEPARATE: {
        "federal": [("0.10", "0"), ("0.20", "50000")],
        "state": [("0.05", "0")],
        "medicare": [("0.0145", "0"), ("0.0235", "125000")],
        "capital_gains": [("0", "0"), ("0.15", "40000")],
    },
}
PAYROLL_TABLES = {
    "social_security": [("0.062", "0"), ("0", "150000")],
    "disability": [("0.01", "0")],
}
FIGURES = {
    SINGLE: {
        "standard_deduction": "15000",
        "state_standard_deduction": "5000",
        "state_exemption_credits": "100",
    },
    MARRIED_JOINT: {
        "standard_deduction": "30000",
        "state_standard_deduction": "10000",
        "state_exemption_credits": "200",
    },
    MARRIED_SEPARATE: {
        "standard_deduction": "15000",
        "state_standard_deduction": "5000",
        "state_exemption_credits": "100",
    },
}


@pytest.fixture
async def definitions(db):
    """Inputs FK to the definition rows, so they precede every seed."""
    await seed_tax_definitions(db)
    await db.commit()


def bracket_rows(
    status: str, jurisdiction: str, pairs: list[tuple[str, str]], person_id: int | None = None
) -> list[TaxBracket]:
    return [
        TaxBracket(
            year=YEAR,
            filing_status=status,
            jurisdiction=jurisdiction,
            person_id=person_id,
            bracket_index=index,
            rate=Decimal(rate),
            threshold=Decimal(threshold),
        )
        for index, (rate, threshold) in enumerate(pairs, start=1)
    ]


async def seed_year(db, auth_client, status: str, *, leave_out=()) -> tuple[int, int]:
    """Me + Partner, their salaries, every status' default tables and figures, and the year
    filed as `status`. `leave_out` names (status, jurisdiction) tables NOT to seed."""
    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.flush()
    db.add(TaxYear(year=YEAR, filing_status=status))
    await db.flush()
    db.add_all(
        [
            TaxInput(year=YEAR, key="annual_salary", person_id=me.id, value=Decimal("248000")),
            TaxInput(year=YEAR, key="pay_periods", person_id=me.id, value=Decimal("15")),
            TaxInput(year=YEAR, key="annual_salary", person_id=partner.id, value=Decimal("72000")),
            TaxInput(year=YEAR, key="pay_periods", person_id=partner.id, value=Decimal("20")),
        ]
    )
    for each in (SINGLE, MARRIED_JOINT, MARRIED_SEPARATE):
        for jurisdiction, pairs in (STATUS_TABLES[each] | PAYROLL_TABLES).items():
            if (each, jurisdiction) not in leave_out:
                db.add_all(bracket_rows(each, jurisdiction, pairs))
    await db.commit()
    for each in (SINGLE, MARRIED_JOINT, MARRIED_SEPARATE):
        await put_figures(auth_client, each, FIGURES[each])
    return me.id, partner.id


async def put_figures(auth_client, status: str, figures: dict[str, str | None]) -> None:
    resp = await auth_client.put(
        f"{YEARS}/{YEAR}/figures", json={"filing_status": status, "figures": figures}
    )
    assert resp.status_code == 200, resp.text


async def set_marriage_date(auth_client, value: str | None) -> None:
    resp = await auth_client.put(MARRIAGE_DATE, json={"marriage_date": value})
    assert resp.status_code == 200, resp.text


async def get_json(auth_client, url: str) -> dict:
    resp = await auth_client.get(url)
    assert resp.status_code == 200, resp.text
    return resp.json()


def columns(body: dict) -> dict[str, dict]:
    return {scenario["filing_status"]: scenario for scenario in body["scenarios"]}


def lines(federal, state, medicare, social_security="13020.00", disability="2150.00") -> dict:
    return {
        "federal": federal,
        "capital_gains": "0.00",
        "niit": "0.00",
        "state": state,
        "medicare": medicare,
        "social_security": social_security,
        "disability": disability,
    }


async def test_every_status_loads_in_one_query(auth_client, db, definitions):
    """`_engine_tables_by_status` is `_engine_tables` for every status at once: the same
    partition, the same order, from ONE query."""
    me_id, partner_id = await seed_year(db, auth_client, MARRIED_JOINT)
    db.add_all(
        [
            *bracket_rows(MARRIED_JOINT, "disability", [("0.013", "0")], partner_id),
            *bracket_rows(SINGLE, "disability", [("0.02", "0")], me_id),
        ]
    )
    await db.commit()
    with recorded_sql(db) as statements:
        by_status = await taxes_api._engine_tables_by_status(db, YEAR)
    assert sum(1 for sql, _ in statements if re.search(r"\bFROM tax_brackets\b", sql)) == 1
    assert set(by_status) == {SINGLE, MARRIED_JOINT, MARRIED_SEPARATE}
    for status, tables in by_status.items():
        assert tables == await taxes_api._engine_tables(db, YEAR, status), status
    defaults, person_tables = by_status[MARRIED_JOINT]
    assert person_tables == {partner_id: {"disability": [(Decimal("0.013"), Decimal("0"))]}}
    assert defaults["disability"] == [(Decimal("0.01"), Decimal("0"))]
    assert by_status[SINGLE][1] == {me_id: {"disability": [(Decimal("0.02"), Decimal("0"))]}}


async def test_a_status_without_rows_is_absent(db, definitions):
    db.add(TaxYear(year=YEAR, filing_status=SINGLE))
    await db.flush()
    db.add_all(bracket_rows(SINGLE, "federal", [("0.10", "0")]))
    await db.commit()
    assert set(await taxes_api._engine_tables_by_status(db, YEAR)) == {SINGLE}
```

How the fixtures work: people, the year, the salary rows and every status' default tables go in through the ORM, as `test_taxes_api.py`'s married tests seed them (inputs need their definition rows, hence the `definitions` fixture). The status figures go through lane A's `PUT /taxes/years/{year}/figures`, the endpoint that owns them, and the marriage date through `PUT /household/marriage-date`. `seed_year` writes the figures BEFORE any test sets a marriage date, so no availability rule can interfere (and only the year PATCH refuses statuses, per the contract).

- [ ] **Step 2: Run them to see them fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_filing_comparison_api.py -q -p no:cacheprovider`

Expected: `2 failed`; both `AttributeError: module 'app.api.taxes' has no attribute '_engine_tables_by_status'`. Any other failure, in particular a non-200 from `PUT .../figures` inside `seed_year`, means lane A's endpoint differs from the contract: STOP and report.

- [ ] **Step 3: Split the partition out of `_engine_tables` and add the every-status loader**

In `backend/app/api/taxes.py`, find (the query and partition at the end of `_engine_tables`):

```python
    rows = (
        await db.execute(
            select(TaxBracket)
            .where(TaxBracket.year == year, TaxBracket.filing_status == filing_status)
            .order_by(TaxBracket.person_id, TaxBracket.jurisdiction, TaxBracket.bracket_index)
        )
    ).scalars()
    tables: dict[str, list[Bracket]] = {}
    person_tables: dict[int, dict[str, list[Bracket]]] = {}
    for row in rows:
        if row.person_id is None:
            tables.setdefault(row.jurisdiction, []).append((row.rate, row.threshold))
        else:
            owned = person_tables.setdefault(row.person_id, {})
            owned.setdefault(row.jurisdiction, []).append((row.rate, row.threshold))
    return tables, person_tables
```

Replace it with:

```python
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
```

`_engine_tables`' docstring stays as it is: it still explains the partition, which `_partition_tables` now spells once.

- [ ] **Step 4: Run the loader tests and every existing caller of `_engine_tables`**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_filing_comparison_api.py tests/test_taxes_api.py tests/test_tax_whatif.py tests/test_withholding_api.py -q -n 2 -p no:cacheprovider`

Expected: no failures and no errors; `test_taxes_filing_comparison_api.py` contributes `2 passed`.

- [ ] **Step 5: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!`, then `<n> files already formatted` with nothing listed as `Would reformat`.

- [ ] **Step 6: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/api/taxes.py backend/tests/test_taxes_filing_comparison_api.py && git commit -m "feat(taxes-api): load every filing status' tables in one query" -m "_engine_tables_by_status reads a year's tables for every status at once, each entry exactly what _engine_tables returns for that status. The partition moves into _partition_tables so the two loaders share it; _engine_tables is otherwise unchanged. 2026-12-07 filing-status spec 11.1." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

Expected: `[feat/filing-backend <sha>] feat(taxes-api): load every filing status' tables in one query`, `2 files changed`.

## Task 8: Router: assembling every column's returns (spec §11.2)

The router's share of the comparison: for each column, assemble its returns through `_engine_feed_from_rows`, the Summary's own pure assembly, so a column and the Summary can differ only by the rows, tables and figures they are handed. MFJ, and an unmarried year's Single, is one return over the whole roster: exactly the Summary's call. A separate return is one per roster person over `separate_rows`' share. Every column walks its own status' four tables, and payroll (defaults and person tables) from the year's own status.

**Files:**
- Modify: `backend/app/api/taxes.py`: the `from app.services import ...` line (main @ b0324715 line 107) and the end of `get_all_summaries` (main line 1781)
- Modify: `backend/tests/test_filing_comparison.py`

- [ ] **Step 1: Write the failing tests**

In `backend/tests/test_filing_comparison.py`, find:

```python
from app.api import taxes as taxes_api
from app.services import filing_comparison as fc
```

Replace it with:

```python
from app.api import taxes as taxes_api
from app.models import Person
from app.services import filing_comparison as fc
```

Then append this block to the end of the file, separated from the last test by two blank lines:

```python
# --------------------------------------------------------------------------------------
# The router's assembly: `_comparison_scenarios` over in-memory rows, no database
# --------------------------------------------------------------------------------------

ROSTER = [Person(id=1, name="Me", is_primary=True), Person(id=2, name="Partner", is_primary=False)]


def salary_rows(person_id: int | None, salary: str, checks: str = "20") -> list:
    return [stored("annual_salary", salary, person_id), stored("pay_periods", checks, person_id)]


ROWS = [*salary_rows(1, "248000", checks="15"), *salary_rows(2, "72000")]


def every_status(person_tables=None, overrides=None) -> dict[str, taxes_api.StatusTables]:
    """Every status' (defaults, per-person tables) — `_engine_tables_by_status`' shape."""
    person_tables = person_tables or {}
    overrides = overrides or {}
    return {
        status: (TABLES[status] | overrides.get(status, {}), person_tables.get(status, {}))
        for status in TABLES
    }


def assembled(
    rows=ROWS,
    roster=ROSTER,
    year_status=MARRIED_JOINT,
    married=True,
    tables=None,
    figures=FIGURES,
) -> list[fc.ScenarioFeed]:
    return taxes_api._comparison_scenarios(
        YEAR, year_status, married, roster, rows, tables or every_status(), figures
    )


def test_each_column_walks_its_own_status_tables_and_figures():
    scenarios = assembled()
    assert [(s.filing_status, s.role, s.is_current) for s in scenarios] == [
        (MARRIED_JOINT, fc.ROLE_OPTION, True),
        (MARRIED_SEPARATE, fc.ROLE_OPTION, False),
        (SINGLE, fc.ROLE_REFERENCE, False),
    ]
    for scenario in scenarios:
        assert scenario.tables["federal"] == TABLES[scenario.filing_status]["federal"]
        assert scenario.figures == FIGURES[scenario.filing_status]
        standard = FIGURES[scenario.filing_status]["standard_deduction"]
        # Every return carries its column's figures: each has its own standard deduction.
        assert all(feed.inputs["standard_deduction"] == standard for feed in scenario.returns)


def test_household_and_null_rows_ride_on_the_primarys_separate_return():
    rows = [*ROWS, stored("interest_standard", "2000"), stored("w2_other", "500")]
    columns = {scenario.filing_status: scenario for scenario in assembled(rows=rows)}
    for status in (MARRIED_SEPARATE, SINGLE):
        me, partner = columns[status].returns
        assert (me.person_id, me.name, partner.person_id, partner.name) == (1, "Me", 2, "Partner")
        assert me.inputs["interest_total"] == D("2000")
        assert me.inputs["other_w2_income"] == D("500")
        assert "interest_standard" not in partner.inputs
        assert partner.inputs["other_w2_income"] == 0
    [joint] = columns[MARRIED_JOINT].returns
    assert joint.inputs["interest_total"] == D("2000")
    assert joint.inputs["other_w2_income"] == D("500")


def test_payroll_comes_from_the_years_own_status_person_tables_included():
    """The year is MFJ, so every column walks MFJ's payroll tables. Me has an own MFJ
    disability table (1.3%); Partner's own SINGLE table (2%) and MFS's default (3%) are
    never read — Partner walks the MFJ default 1%, never Me's schedule."""
    tables = every_status(
        person_tables={
            MARRIED_JOINT: {1: {"disability": table(("0.013", "0"))}},
            SINGLE: {2: {"disability": table(("0.02", "0"))}},
        },
        overrides={MARRIED_SEPARATE: {"disability": table(("0.03", "0"))}},
    )
    columns = by_status(fc.compare(YEAR, assembled(tables=tables), married=True))
    # 1.3% x 155000 = 2015 for Me and 1% x 60000 = 600 for Partner, in every column.
    assert {column.lines.disability for column in columns.values()} == {D("2615.00")}
    for status in (MARRIED_SEPARATE, SINGLE):
        assert [r.lines.disability for r in columns[status].returns] == [
            D("2015.00"),
            D("600.00"),
        ]


def test_a_roster_of_three_files_three_separate_returns():
    third = Person(id=3, name="Third", is_primary=False)
    rows = [*ROWS, *salary_rows(3, "24000", checks="24")]
    columns = {s.filing_status: s for s in assembled(rows=rows, roster=[*ROSTER, third])}
    for status in (MARRIED_SEPARATE, SINGLE):
        returns = columns[status].returns
        assert [(r.person_id, r.name) for r in returns] == [(1, "Me"), (2, "Partner"), (3, "Third")]
        assert [r.inputs["latest_w2_income"] for r in returns] == [
            D("155000"),
            D("60000"),
            D("24000"),
        ]
    # The joint return is the whole roster, as the Summary's MFJ year is.
    [joint] = columns[MARRIED_JOINT].returns
    assert joint.inputs["latest_w2_income"] == D("239000")
    assert len(joint.earners) == 3


def test_a_roster_of_one_files_one_return_in_every_column():
    scenarios = assembled(rows=salary_rows(1, "248000", checks="15"), roster=ROSTER[:1])
    assert [len(scenario.returns) for scenario in scenarios] == [1, 1, 1]
    assert [scenario.returns[0].person_id for scenario in scenarios] == [None, 1, 1]


def test_a_database_without_a_roster_is_one_unnamed_return():
    rows = [*salary_rows(None, "248000", checks="15"), stored("interest_standard", "2000")]
    for scenario in assembled(rows=rows, roster=[]):
        [only] = scenario.returns
        assert (only.person_id, only.name) == (None, None)
        assert only.inputs["latest_w2_income"] == D("155000")
        assert only.inputs["interest_total"] == D("2000")


def test_the_joint_return_is_the_summarys_feed_on_an_mfj_year():
    tables = every_status(person_tables={MARRIED_JOINT: {2: {"disability": table(("0.013", "0"))}}})
    joint = assembled(tables=tables)[0]
    defaults, person_tables = tables[MARRIED_JOINT]
    summary = taxes_api._engine_feed_from_rows(
        YEAR,
        MARRIED_JOINT,
        ROSTER,
        ROWS,
        defaults,
        person_tables,
        figures=FIGURES[MARRIED_JOINT],
    )
    [only] = joint.returns
    assert only.inputs == summary.inputs
    assert only.earners == summary.earners
    # `EarnerWages` equality skips the tables, so they are compared on their own.
    assert [e.payroll_tables for e in only.earners] == [e.payroll_tables for e in summary.earners]


def test_an_unmarried_year_is_the_summarys_single_return():
    tables = every_status()
    [single] = assembled(year_status=SINGLE, married=False, tables=tables)
    defaults, person_tables = tables[SINGLE]
    summary = taxes_api._engine_feed_from_rows(
        YEAR, SINGLE, ROSTER, ROWS, defaults, person_tables, figures=FIGURES[SINGLE]
    )
    assert (single.filing_status, single.role, single.is_current) == (SINGLE, fc.ROLE_OPTION, True)
    [only] = single.returns
    assert (only.person_id, only.name) == (1, "Me")
    assert (only.inputs, only.earners) == (summary.inputs, summary.earners)
    # Partner's rows are not on an unmarried year's return.
    assert only.inputs["latest_w2_income"] == D("155000")
```

These are pure: `Person` objects are built in memory and never added to a session, and the rows are the router's own `_InputRow` triples. Lane A's `_engine_feed_from_rows(..., figures=)` does the per-return assembly, as it does for the Summary.

- [ ] **Step 2: Run them to see them fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_comparison.py -q -p no:cacheprovider`

Expected: `8 failed, 37 passed`; each failure is `AttributeError: module 'app.api.taxes' has no attribute '_comparison_scenarios'`.

- [ ] **Step 3: Import the module into the router**

In `backend/app/api/taxes.py`, find:

```python
from app.services import clock, rsu_vesting, withholding_calc
```

Replace it with:

```python
from app.services import clock, filing_comparison, rsu_vesting, withholding_calc
```

If lane A changed that line (it may import its own `app.services` modules there), the anchor will not match: add `filing_comparison` to whatever the `from app.services import ...` line now lists, in alphabetical order. Import lists are the one exception to the anchor rule, because sorting decides the place and ruff's isort check (I001) verifies it. If the line then passes 100 characters, Step 6's `ruff format --check` flags it: run `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format app/api/taxes.py` once, and confirm with `git diff --stat` that only `app/api/taxes.py` changed.

- [ ] **Step 4: Add the assembly**

Find (the last line of `get_all_summaries`; it occurs once):

```python
    return TaxSummariesOut(years=summaries, incomplete=incomplete)
```

Replace it with:

```python
    return TaxSummariesOut(years=summaries, incomplete=incomplete)


# --- the filing-status comparison (2026-12-07 filing-status spec §11): one year priced under
# every status the household could file, from ONE set of reads. The rules live in
# `services/filing_comparison`; this router's share is the reads and the assembly. Every
# return goes through `_engine_feed_from_rows` — the Summary's own pure assembly — so a
# column and the Summary can only differ by the rows, tables and figures they were handed.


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

    MFJ — and an unmarried year's Single — is ONE return over the whole roster: the
    Summary's own call, so when the year is filed that way the column equals the Summary to
    the cent. The separate returns (MFS, and Single as a married year's reference) are one
    per roster person, primary first, each over `separate_rows`' share of the rows.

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
```

Notes for the reviewer:
- The MFJ return passes the whole roster with no owner. An unmarried year's Single return also passes the whole roster and is owned by its first person, the primary; `_engine_feed_from_rows` keeps only the primary's rows for a Single year (`_return_people`), so it is the Summary's return, not a two-person one.
- A separate return passes `[person]` and that person's rows only. `separate_rows` never hands a non-primary return a row stored with no person, because `_owner_column` folds such a row onto whichever single column it is handed.
- Every return gets the year's own status' person tables: a spouse without an own table walks the year-status default, and nobody walks another person's schedule.
- A database with no roster files one unnamed return per column (`[None]`), as the Summary does.

- [ ] **Step 5: Run the tests**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_comparison.py -q -p no:cacheprovider`

Expected: `45 passed`.

- [ ] **Step 6: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!`, then `<n> files already formatted` with nothing listed as `Would reformat`.

- [ ] **Step 7: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/api/taxes.py backend/tests/test_filing_comparison.py && git commit -m "feat(taxes-api): assemble the comparison's returns from the Summary's feed" -m "Each column's returns go through _engine_feed_from_rows, the Summary's own assembly: MFJ (and an unmarried Single) is one return over the roster, the separate returns one per person over separate_rows. Each column walks its own status' four tables; payroll, defaults and person tables, comes from the year's own status. 2026-12-07 filing-status spec 11.2." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

Expected: `[feat/filing-backend <sha>] feat(taxes-api): assemble the comparison's returns from the Summary's feed`, `2 files changed`.

## Task 9: Schemas and `GET /taxes/years/{year}/filing-comparison` (spec §11.1, §11.5)

The wire shapes, named and typed exactly as contract B.2 gives them, and the endpoint: six reads, then `_comparison_scenarios`, `compare` and serialization. An unknown year is the Summary's 404; nothing stored ever produces a 409 or a 422.

**Files:**
- Modify: `backend/app/schemas/taxes.py`: after `TaxSummariesOut` (main @ b0324715 lines 318–322)
- Modify: `backend/app/api/taxes.py`: the `from app.schemas.taxes import (...)` list (main lines 69–73) and the end of `_comparison_scenarios` (added in Task 8)
- Modify: `backend/tests/test_taxes_filing_comparison_api.py`

- [ ] **Step 1: Write the failing endpoint tests**

Append this block to the end of `backend/tests/test_taxes_filing_comparison_api.py`, separated from the last test by two blank lines:

```python
async def test_an_unknown_year_is_a_404(auth_client, definitions):
    resp = await auth_client.get(f"{YEARS}/2031/filing-comparison")
    assert resp.status_code == 404
    assert resp.json()["detail"] == "tax year 2031 not found"
    # The path's century guard, as on every taxes route.
    assert (await auth_client.get(f"{YEARS}/1899/filing-comparison")).status_code == 422


async def test_a_married_year_compares_three_columns(auth_client, db, definitions, forbid_writes):
    me_id, partner_id = await seed_year(db, auth_client, MARRIED_JOINT)
    await set_marriage_date(auth_client, "2025-06-14")
    with forbid_writes():
        body = await get_json(auth_client, URL)
    assert {key: value for key, value in body.items() if key != "scenarios"} == {
        "year": YEAR,
        "filing_status": "married_joint",
        "married_at_year_end": True,
        "married_basis": "marriage_date",
        "marriage_date": "2025-06-14",
        "recommended": "married_joint",
        "payroll_tables_missing": [],
    }
    joint, separate, single = body["scenarios"]
    for scenario in body["scenarios"]:
        assert isinstance(scenario.pop("warnings"), list)
    assert joint == {
        "filing_status": "married_joint",
        "label": "Married filing jointly",
        "role": "option",
        "is_current": True,
        "tables_missing": [],
        "figures_missing": [],
        "computable": True,
        "comparable": True,
        "total_tax": "55337.50",
        "difference": "0.00",
        "lines": lines("27000.00", "10050.00", "3117.50"),
        "deduction_rule": "each_best",
        "returns": [
            {
                "person_id": None,
                "name": None,
                "total_tax": "55337.50",
                "lines": lines("27000.00", "10050.00", "3117.50"),
                "agi": "215000.00",
                "deduction_method": "standard",
                "deduction_amount": "30000.00",
            }
        ],
        "notes": [],
    }
    assert {key: separate[key] for key in ("label", "role", "is_current", "deduction_rule")} == {
        "label": "Married filing separately",
        "role": "option",
        "is_current": False,
        "deduction_rule": "both_standard",
    }
    assert (separate["total_tax"], separate["difference"]) == ("56107.50", "770.00")
    assert separate["lines"] == lines("27500.00", "10050.00", "3387.50")
    assert [(r["person_id"], r["name"], r["total_tax"]) for r in separate["returns"]] == [
        (me_id, "Me", "43767.50"),
        (partner_id, "Partner", "12340.00"),
    ]
    assert (single["label"], single["role"], single["is_current"]) == ("Single", "reference", False)
    assert (single["total_tax"], single["difference"]) == ("55837.50", "500.00")
    assert [r["total_tax"] for r in single["returns"]] == ["43497.50", "12340.00"]


@pytest.mark.parametrize(
    ("marriage_date", "status", "married", "basis"),
    [
        # A marriage date decides, whatever the year is stored as.
        ("2025-06-14", SINGLE, True, "marriage_date"),
        ("2027-03-01", MARRIED_JOINT, False, "marriage_date"),
        # Without one the year's own status decides.
        (None, MARRIED_JOINT, True, "filing_status"),
        (None, SINGLE, False, "filing_status"),
    ],
)
async def test_married_at_year_end_on_both_bases(
    auth_client, db, definitions, marriage_date, status, married, basis
):
    await seed_year(db, auth_client, status)
    if marriage_date is not None:
        await set_marriage_date(auth_client, marriage_date)
    body = await get_json(auth_client, URL)
    assert (body["married_at_year_end"], body["married_basis"]) == (married, basis)
    assert body["marriage_date"] == marriage_date
    expected = (
        [("married_joint", "option"), ("married_separate", "option"), ("single", "reference")]
        if married
        else [("single", "option")]
    )
    assert [(s["filing_status"], s["role"]) for s in body["scenarios"]] == expected
    assert [s["filing_status"] for s in body["scenarios"] if s["is_current"]] == (
        [status] if married or status == SINGLE else []
    )


async def test_an_unmarried_year_is_single_alone_and_equals_the_summary(
    auth_client, db, definitions
):
    me_id, _partner_id = await seed_year(db, auth_client, SINGLE)
    body = await get_json(auth_client, URL)
    summary = await get_json(auth_client, f"{YEARS}/{YEAR}/summary")
    [single] = body["scenarios"]
    assert body["recommended"] == "single"
    assert single["total_tax"] == summary["totals"]["total_tax"] == "43497.50"
    assert single["difference"] == "0.00"
    [only] = single["returns"]
    assert (only["person_id"], only["name"]) == (me_id, "Me")


async def test_the_joint_column_equals_the_summary_to_the_cent(auth_client, db, definitions):
    """Spec §11.2: when the year IS MFJ, the MFJ column is the Summary. The year carries
    everything the assembly can be wrong about — household rows, a per-person row stored
    with no person, gains, itemized deductions above the joint standard one, and person
    tables under two statuses."""
    me_id, partner_id = await seed_year(db, auth_client, MARRIED_JOINT)
    await set_marriage_date(auth_client, "2025-06-14")
    db.add_all(
        [
            TaxInput(year=YEAR, key="interest_standard", value=Decimal("2000")),
            TaxInput(year=YEAR, key="ltcg_brokerage", value=Decimal("12000")),
            TaxInput(year=YEAR, key="qualified_dividends", value=Decimal("1500")),
            TaxInput(year=YEAR, key="itemized_salt", value=Decimal("18000")),
            TaxInput(year=YEAR, key="itemized_donations", value=Decimal("16000")),
            # A per-person key with no person: the pre-household spelling of the primary's.
            TaxInput(year=YEAR, key="w2_other", value=Decimal("500")),
            # Partner's own MFJ disability schedule — the year's own status, so it applies.
            *bracket_rows(MARRIED_JOINT, "disability", [("0.013", "0")], partner_id),
            # Me's own SINGLE schedule — not the year's status, so no column reads it.
            *bracket_rows(SINGLE, "disability", [("0.02", "0")], me_id),
        ]
    )
    await db.commit()
    body = await get_json(auth_client, URL)
    summary = await get_json(auth_client, f"{YEARS}/{YEAR}/summary")
    joint = columns(body)[MARRIED_JOINT]
    assert joint["total_tax"] == summary["totals"]["total_tax"]
    for line in ("federal", "capital_gains", "niit", "state", "medicare", "social_security"):
        assert joint["lines"][line] == summary[line]["tax"], line
    assert joint["lines"]["disability"] == summary["disability"]["tax"]
    assert joint["warnings"] == summary["warnings"]
    # 1% x (155000 + 500) for Me on the MFJ default, 1.3% x 60000 for Partner on theirs —
    # the same in every column.
    assert {s["lines"]["disability"] for s in body["scenarios"]} == {"2335.00"}
    # 34000 itemized beats the 30000 joint standard deduction.
    assert joint["returns"][0]["deduction_method"] == "itemized"
    # Apart, itemizing still wins for the pair, so Partner must itemize their nothing.
    separate = columns(body)[MARRIED_SEPARATE]
    assert separate["deduction_rule"] == "both_itemized"
    assert [(r["deduction_method"], r["deduction_amount"]) for r in separate["returns"]] == [
        ("itemized", "34000.00"),
        ("itemized", "0.00"),
    ]
    # As two single filers, each takes their own best.
    single = columns(body)[SINGLE]
    assert [r["deduction_method"] for r in single["returns"]] == ["itemized", "standard"]


async def test_an_mfs_year_compares_both_returns_while_the_summary_files_one(
    auth_client, db, definitions
):
    me_id, partner_id = await seed_year(db, auth_client, MARRIED_SEPARATE)
    body = await get_json(auth_client, URL)
    summary = await get_json(auth_client, f"{YEARS}/{YEAR}/summary")
    assert (body["married_at_year_end"], body["married_basis"]) == (True, "filing_status")
    separate = columns(body)[MARRIED_SEPARATE]
    assert separate["is_current"] is True
    assert [(r["person_id"], r["total_tax"]) for r in separate["returns"]] == [
        (me_id, "43767.50"),
        (partner_id, "12340.00"),
    ]
    # The Summary of an MFS year is the primary's return alone (spec §18): it is the
    # comparison's first separate return, and only Me's wages are on it.
    assert summary["totals"]["total_tax"] == separate["returns"][0]["total_tax"]
    assert summary["medicare"]["w2_income"] == "155000.00"


async def test_a_payroll_table_missing_under_the_years_status_is_reported_once(
    auth_client, db, definitions
):
    await seed_year(db, auth_client, MARRIED_JOINT, leave_out={(MARRIED_JOINT, "social_security")})
    await set_marriage_date(auth_client, "2025-06-14")
    body = await get_json(auth_client, URL)
    assert body["payroll_tables_missing"] == ["social_security"]
    # MFS and Single still have their own Social Security tables, but payroll is the year's.
    assert {s["lines"]["social_security"] for s in body["scenarios"]} == {"0.00"}
    assert [s["total_tax"] for s in body["scenarios"]] == ["42317.50", "43087.50", "42817.50"]
    assert all(s["computable"] and s["comparable"] for s in body["scenarios"])
    # The Summary refuses this year outright; the comparison is never a 409 or 422.
    summary = await get_json(auth_client, f"{YEARS}/{YEAR}/summary")
    assert summary["brackets_missing_for_status"] == ["social_security"]


async def test_a_status_missing_a_table_is_not_computable(auth_client, db, definitions):
    await seed_year(db, auth_client, MARRIED_JOINT, leave_out={(MARRIED_SEPARATE, "federal")})
    await set_marriage_date(auth_client, "2025-06-14")
    body = await get_json(auth_client, URL)
    separate = columns(body)[MARRIED_SEPARATE]
    assert separate["tables_missing"] == ["federal"]
    assert (separate["computable"], separate["comparable"]) == (False, False)
    assert (separate["total_tax"], separate["lines"], separate["returns"]) == (None, None, [])
    assert body["recommended"] is None
    assert [s["difference"] for s in body["scenarios"]] == [None, None, None]
    assert columns(body)[MARRIED_JOINT]["total_tax"] == "55337.50"


async def test_missing_figures_leave_totals_but_no_recommendation(auth_client, db, definitions):
    await seed_year(db, auth_client, MARRIED_JOINT)
    await set_marriage_date(auth_client, "2025-06-14")
    await put_figures(auth_client, MARRIED_SEPARATE, dict.fromkeys(FIGURES[MARRIED_SEPARATE]))
    body = await get_json(auth_client, URL)
    separate = columns(body)[MARRIED_SEPARATE]
    assert separate["figures_missing"] == [
        "standard_deduction",
        "state_standard_deduction",
        "state_exemption_credits",
    ]
    assert (separate["computable"], separate["comparable"]) == (True, False)
    assert separate["total_tax"] == "62307.50"
    headline = "No standard or itemized deduction entered for 2026 — federal tax is overstated"
    assert headline in separate["warnings"]
    assert body["recommended"] is None
    assert [s["difference"] for s in body["scenarios"]] == [None, None, None]


async def test_the_comparison_reads_each_table_family_once(auth_client, db, definitions):
    """Spec §11.5: a handful of queries — one for every status' tables, one for every
    status' figures, one for the rows — however many columns and returns there are."""
    await seed_year(db, auth_client, MARRIED_JOINT)
    await set_marriage_date(auth_client, "2025-06-14")
    with recorded_sql(db) as statements:
        await get_json(auth_client, URL)
    for table in ("tax_brackets", "tax_status_figures", "tax_inputs"):
        pattern = re.compile(rf"\bFROM {table}\b")
        assert sum(1 for sql, _ in statements if pattern.search(sql)) == 1, table
```

What these pin, beyond the pure tests: the payload's exact shape and money strings; the 404 and the path's century guard; `married_at_year_end` on both bases (a marriage date overriding the stored status in each direction, and the stored status deciding without one); the MFJ column equal to `GET /summary` to the cent on a year carrying every case the assembly could get wrong; an MFS year, where the Summary files the primary's return alone and the comparison files both; the three readiness states through the database; a GET that writes nothing (`forbid_writes`); and one query each for brackets, figures and inputs.

- [ ] **Step 2: Run them to see them fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_filing_comparison_api.py -q -p no:cacheprovider`

Expected: `13 failed, 2 passed`. The route does not exist yet, so every GET of the comparison is a 404 `Not Found`: the 404 test fails on its `detail` (FastAPI's `Not Found`, not `tax year 2031 not found`), and every other test fails in `get_json` with `assert 404 == 200`.

- [ ] **Step 3: Add the four response models**

In `backend/app/schemas/taxes.py`, find:

```python
class TaxSummariesOut(BaseModel):
    years: list[TaxSummaryOut]
    # Kept OUT of `years` on purpose: the trend chart consumes that list positionally and
    # a null-sectioned entry would be a landmine in every consumer.
    incomplete: list[IncompleteYearOut] = Field(default_factory=list)
```

Replace it with:

```python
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
    # e.g. the separate return's capital-loss clamp.
    notes: list[str]
    # The engine's warnings, each once across the column's returns.
    warnings: list[str]


class FilingComparisonOut(BaseModel):
    year: int
    # The year's own status.
    filing_status: FilingStatus
    married_at_year_end: bool
    married_basis: Literal["marriage_date", "filing_status"]
    marriage_date: date | None
    recommended: FilingStatus | None
    # Social Security / disability defaults absent under the year's own status — the same
    # zero line in every column.
    payroll_tables_missing: list[str]
    # Married: married_joint, married_separate, single (the reference). Otherwise: single.
    scenarios: list[ComparisonScenarioOut]
```

`date`, `Decimal`, `Literal`, `BaseModel`, `Field` and `FilingStatus` are already imported or defined in this module (main @ b0324715); `ruff check` (F821) proves it.

- [ ] **Step 4: Import them into the router**

In `backend/app/api/taxes.py`'s `from app.schemas.taxes import (...)` list, find:

```python
    ClonedBracketsOut,
    DerivedPreviewItemOut,
```

Replace it with:

```python
    ClonedBracketsOut,
    ComparisonLinesOut,
    ComparisonReturnOut,
    ComparisonScenarioOut,
    DerivedPreviewItemOut,
```

Then find:

```python
    EsppSaleDetailOut,
    FilingStatus,
```

Replace it with:

```python
    EsppSaleDetailOut,
    FilingComparisonOut,
    FilingStatus,
```

If lane A inserted a name between either pair, the anchor will not match: add the four names to the list in their alphabetical places (the anchor rule's import-list exception; ruff's I001 verifies the order).

- [ ] **Step 5: Add the serializers and the route**

Find (the end of `_comparison_scenarios`, from Task 8):

```python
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
```

Replace it with:

```python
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
    every status' tables, every status' figures — and up to seven engine runs (MFJ 1, MFS
    4, Single 2). An unknown year is the Summary's 404; nothing STORED ever refuses, and a
    gap is reported in the column it affects.
    """
    await _require_year(db, year)
    filing_status = await _filing_status(db, year)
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
```

Notes for the reviewer:
- The six reads: the year row (`_require_year`; `_filing_status` then hits the session's identity map, not the database), the marriage date (`_married_for_year`), the roster, the year's input rows, every status' tables (one query, Task 7) and every status' figures (`_figures_by_status`, one query). After them, everything is pure: at most seven engine runs (MFJ 1, MFS 4, Single 2).
- `payroll_tables_missing` is judged on the year's own status' DEFAULT tables: a person's own table covers only that person, so a missing default means a zero line for anyone without one.
- `label` is `FILING_STATUS_LABELS[status]` for every column, the reference included: the client words the reference column itself (spec §11.5).

- [ ] **Step 6: Run the endpoint tests**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_filing_comparison_api.py -q -p no:cacheprovider`

Expected: `15 passed`.

- [ ] **Step 7: Run every new test file with the tax suites**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_service.py tests/test_tax_service_married.py tests/test_money_flow.py tests/test_tax_keys.py tests/test_tax_reconciliation.py tests/test_tax_whatif.py tests/test_taxes_api.py tests/test_withholding_api.py tests/test_withholding_calc.py tests/test_overview_api.py tests/test_models_taxes.py tests/test_sandbox_links.py tests/test_sandbox_purity.py tests/test_tax_service_filing.py tests/test_filing_comparison.py tests/test_taxes_filing_comparison_api.py -q -n 2 -p no:cacheprovider`

Expected: no failures and no errors; the pass count is Task 1 Step 5's plus 91 (31 + 45 + 15).

- [ ] **Step 8: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!`, then `<n> files already formatted` with nothing listed as `Would reformat`.

- [ ] **Step 9: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/schemas/taxes.py backend/app/api/taxes.py backend/tests/test_taxes_filing_comparison_api.py && git commit -m "feat(taxes-api): GET /taxes/years/{year}/filing-comparison" -m "The year priced as MFJ, MFS and, for reference, as two single filers, with the cheaper legal status recommended. Six reads, then the pure filing_comparison module. An unknown year is a 404; stored data never produces a 409 or 422, and every gap is reported in the column it affects. When the year is MFJ, the MFJ column equals the Summary to the cent. 2026-12-07 filing-status spec 11." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

Expected: `[feat/filing-backend <sha>] feat(taxes-api): GET /taxes/years/{year}/filing-comparison`, `3 files changed`.

## Task 10: Final verification

No code changes and no commit: the whole backend suite, lint, a timing check with a throwaway test that is deleted in the same task, and a scope check.

**Files:** a throwaway `backend/tests/test_zz_filing_comparison_timing.py`, created in Step 3 and deleted in Step 5.

- [ ] **Step 1: The whole backend suite**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest -q -n 2 -p no:cacheprovider`

Expected: every test passes; no failures, no errors. Allow several minutes (give the shell call a 10-minute timeout). `-n 2` is the ceiling while the frontend lane runs its own suite. A failure outside this plan's files: rerun that one test alone; if it still fails, STOP and report it with its output.

- [ ] **Step 2: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!`, then `<n> files already formatted` with nothing listed as `Would reformat`.

- [ ] **Step 3: Write the throwaway timing test**

Create `backend/tests/test_zz_filing_comparison_timing.py` with exactly this content. It is never committed.

```python
"""THROWAWAY: Task 10's timing check (2026-12-07 filing-status spec §11.5). Never
committed; deleted in the step after it runs."""

import time
from statistics import median

from app.tax_keys import MARRIED_JOINT
from tests.test_taxes_filing_comparison_api import (  # noqa: F401 - `definitions` is a fixture
    URL,
    definitions,
    seed_year,
    set_marriage_date,
)


async def test_the_comparison_answers_in_milliseconds(auth_client, db, definitions):  # noqa: F811
    await seed_year(db, auth_client, MARRIED_JOINT)
    await set_marriage_date(auth_client, "2025-06-14")
    timings = []
    for _request in range(21):
        start = time.perf_counter()
        resp = await auth_client.get(URL)
        timings.append(time.perf_counter() - start)
        assert resp.status_code == 200, resp.text
    warm = median(timings[1:]) * 1000
    first = timings[0] * 1000
    print(f"\nfiling-comparison: median {warm:.1f} ms over 20 warm requests (first {first:.1f} ms)")
    assert warm < 100
```

- [ ] **Step 4: Time the endpoint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_zz_filing_comparison_timing.py -q -s -p no:cacheprovider`

Expected: `1 passed`, and the printed line `filing-comparison: median <m> ms over 20 warm requests (first <f> ms)` with `<m>` well under 100. Spec §11.5 expects milliseconds: six queries and at most seven runs of a pure engine. If the median is 100 ms or more, report both numbers; do not optimize anything in this plan.

- [ ] **Step 5: Delete the throwaway**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && rm tests/test_zz_filing_comparison_timing.py && git status --short`

Expected: no output; the working tree is clean.

- [ ] **Step 6: Scope check**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git log --oneline LANE_A_TIP..HEAD && git diff --stat LANE_A_TIP..HEAD`

(Use the hash recorded in Task 1 Step 1 in place of `LANE_A_TIP`.)

Expected: eight commits, one per task from 2 to 9, in order, all `feat(...)` except Task 3's `test(tax-engine)` subject on its lane-A path; and exactly these seven files: `backend/app/api/taxes.py`, `backend/app/schemas/taxes.py`, `backend/app/services/filing_comparison.py`, `backend/app/services/tax_service.py`, `backend/tests/test_filing_comparison.py`, `backend/tests/test_tax_service_filing.py`, `backend/tests/test_taxes_filing_comparison_api.py`. Any other file in the list: STOP and report it.

## Judgment calls this plan makes

Each is deliberate. A reviewer who disagrees changes the plan, not the implementation mid-task.

1. **SALT steps here, not in lane A** (contract B.1 over spec §16), with a fallback in Task 3 if lane A did them anyway.
2. **2027–2029 SALT figures compound from 2026's pair, unrounded** (40,804 → 41,212.04 → 41,624.1604; thresholds likewise), per spec §7.3's "unrounded, until the IRS publishes". `_salt_figures` returns `(cap, None)` for a year with no phase-down, so the phase-down test is a None check rather than a year comparison.
3. **`best` reports itemized only when it strictly exceeds standard**, so a tie reads standard exactly as `max()` resolved it, and the default path stays byte-identical.
4. **An unknown deduction mode raises `ValueError`**: callers pass the constants, never stored data, so this is a programming error and the GET-never-rejects rule does not apply.
5. **`cents` mirrors the router's `_money`** instead of importing it (the router imports the module; `services/money.py` imports FastAPI); a parametrized test pins the two to the same answers.
6. **Rounding per return:** a return's total is `cents(engine total)`, and a column's total and lines are sums of its returns' cents, so the column adds up on screen. For a one-return column (MFJ) this is exactly the Summary's `_money(total)`.
7. **`tables_missing` is in tax_keys order** (federal, state, medicare, capital_gains), as `_missing_for_status` lists, not `REVIEW_JURISDICTIONS`' order; a test pins the two to the same set.
8. **`difference` follows spec §11.4 literally**: null only without a recommendation or without a total. A computable column with missing figures can therefore carry one when MFJ and MFS are both comparable; only the Single reference can be in that state.
9. **An unmarried year always recommends `single`**, even when that column cannot compute (its difference is then null): spec §11.4 says single is "the only legal status".
10. **A column that cannot compute** has `total_tax`, `lines` and `difference` null and `returns`, `notes` and `warnings` empty; its `deduction_rule` is the starting rule (`both_standard` for MFS, `each_best` otherwise), because the field is not nullable in the contract.
11. **The clamp note without a name** says `your separate return` (a database with no roster); with a name it is the contract's text.
12. **The clamp touches only the comparison's MFS column.** On an MFS year whose stored loss exceeds 1,500, the comparison's primary return (clamped) therefore differs from the Summary (unclamped, with the engine's over-the-cap warning). Spec §11.2 clamps "for this scenario", and the Summary is out of lane B's scope.
13. **Engine warnings are passed through verbatim**, de-duplicated in first-seen order. A separate return's "missing inputs defaulted to 0" warning names household keys that are absent from that return; it is not filtered, because it is accurate for the return as filed.
14. **`payroll_tables_missing` is judged on the year status' default tables**, not on person tables.
15. **MFJ, and an unmarried year's Single, reuse the Summary's exact call** (`_engine_feed_from_rows` over the whole roster), so equality with the Summary holds by construction; the tests prove it on both a pure feed and the HTTP payloads.
16. **Separate-return row routing lives in the pure module** (`separate_rows`), generic over a Protocol, so the routing rule is tested without a database and the router hands its own row objects through unchanged.
17. **`is_current` means "the year's stored status"**, even when that status is not legal for the year: a year stored as MFJ with a marriage date after it shows one Single column with no current column.
18. **`label` is `FILING_STATUS_LABELS[status]` for every column**, the reference included; spec §11.5 leaves the reference's wording to the client.
19. **`_engine_tables` is refactored** (its partition loop moves into `_partition_tables`) so the every-status loader cannot partition differently. Signature, query and result are unchanged, and its callers' suites run in Task 7.
20. **`FilingComparisonOut.filing_status` uses the `FilingStatus` Literal** as the contract says, though `TaxYearOut` and `TaxSummaryOut` type the stored status as `str` (see Contract notes).
21. **`_status_figures`, `EngineFeed.figures` and `_input_people` are verified in Task 1 but not called:** the comparison reads every status' figures once and passes them explicitly.
22. **Test strategy:** the module's purity is an AST import whitelist; the query budget is `recorded_sql` counting one statement each `FROM tax_brackets`, `FROM tax_status_figures` and `FROM tax_inputs`; API fixtures seed people, years, inputs and brackets through the ORM and the figures and marriage date through their own endpoints, figures first.
23. **Invented fixtures only.** Me earns 155000 (15 checks of 248000), Partner 60000 (20 checks of 72000); every table and figure is invented and round, and every expected value is worked in a comment. The golden years are only compared with themselves.
24. **Performance is checked, not pinned:** a throwaway test times 21 requests and is deleted in the same task, so no timing assertion can flake the suite.

## Self-review against the spec

**Spec coverage** (lane B's parts of §7, §11 and §15.1):

| Requirement | Where |
|---|---|
| §7.1 `deduction` keyword; `best` = old max; standard/itemized force; §199A on top in every mode; default byte-identical | Task 2 Steps 4–9; tests `test_standard_forces…`, `test_itemized_forces…`, `test_best_takes_the_larger…`, `test_sec199a_rides_on_top…`, `test_best_is_the_default_call_byte_for_byte`; goldens unchanged in Task 2 Step 11 |
| §7.2 `deduction_method` / `deduction_amount`, defaulted; tie reads standard; whole-object comparisons | Task 2 Steps 1, 5, 9; `test_a_tie_reads_standard…`, `test_the_new_fields_are_defaulted` |
| §7.3 SALT steps per year; 2027–2029 computed; 2030 on; MFS halving; phase-down and floor | Task 3; `test_salt_cap_steps_by_year` (2023–2031), `test_mfs_halves_the_cap_the_threshold_and_the_floor`, `test_the_steps_reach_the_itemized_total_and_the_engine` |
| §11.1 endpoint, 404, never 409/422, pure module | Task 9 route; `test_an_unknown_year_is_a_404`, the payroll-missing and missing-table tests (200s); `test_the_module_stays_pure` |
| §11.2 scenario order | `test_the_scenario_plans`, `test_married_at_year_end_on_both_bases` |
| §11.2 own-status four tables and figures per column | `test_each_column_walks_its_own_status_tables_and_figures` |
| §11.2 payroll from the year's status, person tables included; spouse never walks another's schedule | `test_payroll_comes_from_the_years_own_status_person_tables_included`, `test_payroll_lines_are_identical_in_every_column`, the API's `test_the_joint_column_equals_the_summary_to_the_cent` |
| §11.2 Additional Medicare per scenario | `test_the_additional_medicare_tier_is_each_columns_own` |
| §11.2 MFJ = Summary to the cent | `test_the_joint_column_is_compute_breakdown_on_the_joint_feed`, `test_the_joint_return_is_the_summarys_feed_on_an_mfj_year`, `test_the_joint_column_equals_the_summary_to_the_cent` |
| §11.2 separate returns: one per person, primary first; household and NULL rows on the primary | `test_separate_rows_put_household_and_null_rows_on_the_primary`, `test_household_and_null_rows_ride_on_the_primarys_separate_return`, `test_mfs_is_the_sum_of_two_returns` |
| §11.2 roster of one / of three / none | `test_a_roster_of_one_files_one_return_in_every_column`, `test_a_roster_of_three_files_three_separate_returns`, `test_a_database_without_a_roster_is_one_unnamed_return`, `test_separate_rows_without_a_roster` |
| §11.2 MFS coupling both ways, tie keeps standard | `test_coupling_itemizes_both_returns_when_that_is_cheaper`, `test_coupling_keeps_both_standard_when_itemizing_costs_more`, `test_a_coupling_tie_keeps_standard` |
| §11.2 capital-loss clamp, MFS only, with note; positive left alone | `test_the_capital_loss_clamp_is_mfs_only_and_says_so`, `test_a_loss_within_the_limit_or_a_positive_value_is_left_alone`, `test_the_clamp_note_without_a_name_says_your` |
| §11.2 Single reference takes each return's best | `test_the_single_reference_lets_each_return_take_its_own_best`, `test_the_single_reference_is_two_single_returns` |
| §11.2 unmarried year = the Summary's Single return | `test_an_unmarried_year_is_the_summarys_single_return`, `test_an_unmarried_year_is_single_alone_and_equals_the_summary` |
| §11.3 tables missing → not computable | `test_a_missing_status_table_leaves_the_column_without_totals`, `test_a_status_missing_a_table_is_not_computable` |
| §11.3 figures missing → not comparable, no recommendation; a stored zero counts | `test_missing_figures_compute_but_never_decide`, `test_missing_figures_leave_totals_but_no_recommendation`, `test_a_stored_zero_figure_is_present` |
| §11.3 payroll tables missing → zero line in every column, reported once | `test_a_payroll_table_missing_under_the_years_status_is_zero_in_every_column`, `test_a_payroll_table_missing_under_the_years_status_is_reported_once` |
| §11.4 cheaper option wins; tie → MFJ; reference never recommended, can be negative; unmarried → single | `test_the_cheaper_option_is_recommended…`, `test_separate_is_recommended_when_it_is_cheaper`, `test_an_exact_tie_goes_to_mfj`, `test_the_reference_is_never_recommended_even_when_cheapest`, `test_an_unmarried_year_is_single_alone` |
| §11.5 response shape, 2dp money, label, warnings de-duplicated | Task 9 schemas; `test_a_married_year_compares_three_columns` (exact payload), `test_the_readiness_helpers`; the payroll-missing pure test counts its warning once |
| §11.5 a handful of queries; milliseconds | `test_the_comparison_reads_each_table_family_once`, `test_every_status_loads_in_one_query`; Task 10 Steps 3–5 |
| §4 `married_at_year_end`, both bases (API) | `test_married_at_year_end_on_both_bases` |
| MFS-year comparison against its Summary | `test_an_mfs_year_compares_both_returns_while_the_summary_files_one` |

Spec items NOT in this plan, by design: §4–§6, §8–§10 and the rest of §15.1's API and migration bullets are lane A's; §12–§14 and §15.2 are lanes C and D; §15.3 is a post-merge check on a copy of production.

**Placeholder scan:** no step says "add tests", "handle errors" or "similar to Task N"; every code step shows its complete code; the only angle-bracket values are outputs the plan cannot know (`<sha>`, `<n>`, `<m>`, `<f>`) and the recorded `LANE_A_TIP` hash.

**Type and name consistency:** `ReturnFeed`, `ScenarioFeed`, `ScenarioResult`, `ReturnResult`, `Lines`, `Comparison`, `StatusTables`, `separate_rows`, `scenario_tables`, `tables_missing`, `figures_missing`, `payroll_tables_missing`, `compare`, `_comparison_scenarios`, `_comparison_return`, `_engine_tables_by_status` and `_partition_tables` are each defined once (Tasks 4, 5, 7, 8) and used with the same signatures in later tasks and tests. The schema field names match contract B.2 one for one, and `_comparison_scenario_out` fills every field.

**Verified before writing:** every code block in Tasks 2–9 was applied to a scratch copy of main @ b0324715 with stand-ins for lane A's two router helpers and the `figures` keyword: ruff check and ruff format clean; the 76 pure tests (Task 2–8 files) pass; the 155 existing tests in `test_tax_service.py`, `test_tax_service_married.py` and `test_money_flow.py` pass unchanged; and an in-memory simulation of the endpoint's assembly and serialization reproduced every figure the API tests assert, including MFJ equal to the Summary (totals, lines and warnings) on the rich year. The API tests themselves need lane A's endpoints and run first in Tasks 7 and 9.
