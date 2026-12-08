# Filing-Status Comparison, Lane A: Backend Figures and Marriage Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store the standard deduction, the CA standard deduction and the CA exemption credits per (year, filing status) in a new `tax_status_figures` table, keep the engine's numbers byte-identical, and enforce the Dec 31 marriage rule on the tax-year endpoints, so lane B can price a year under every filing status and lane C can edit the figures on each status tab.

**Architecture:** A pure `services/filing_status.py` answers "married on Dec 31?" for every caller, and `read_marriage_date` moves beside `load_people`. The figures get their own table (model, migration, export entry) and reach the engine through `_input_views`, which merges the year's own-status figures into the household dict exactly where the three input rows used to sit. The tax tables payload carries a three-entry figures card and the year's married flag; `PUT /taxes/years/{year}/figures` writes the card change-logged; the clone copies Single figures into an empty target; the importer writes the workbook's figures as Single figures; and the three keys finally leave the input definitions.

**Tech Stack:** Python 3.12, FastAPI, async SQLAlchemy 2.0 over asyncpg, Alembic, Postgres 16, Pydantic v2, pytest with pytest-asyncio and pytest-xdist, ruff 0.16.

---

## Before you start

- **Spec:** `docs/superpowers/specs/2026-12-07-filing-status-comparison-design.md` is authoritative for behaviour. Sections this lane implements: §4, §5, §6, §8, §9 (backend half), §10 (backend half), §13 (importer) and §15.1 (API and migration tests). Lane B owns §7 and §11; lanes C and D own the frontend.
- **Cross-lane contract, section A:** every name it pins is restated in this plan; "Contract notes" below lists what this plan adds and every ruling the coordinator made.
- **Where:** the worktree `C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend`, branch `feat/filing-backend`. Lane B continues on the same branch in the same worktree after Task 13, so leave the tree clean.
- **Who:** implementation subagents run on model "opus".
- **Tests:** from `<worktree>/backend`, always with `FINANCE_TEST_DB=finance_test_filing_be` (this lane's own database) and the main checkout's interpreter: `FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest <files> -q`. Use `-n 2` at most: the frontend lanes run beside this one.
- **Lint:** `C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests` and `... -m ruff format --check app tests` (line length 100).
- **Order:** the tasks must run in order. Each one's anchors are the text the earlier tasks leave behind.

## Conventions

- **Exact-string edits.** Every "replace" block is copied from main (or from the text an earlier task wrote) byte for byte, with enough context to occur exactly once. If an anchor is not found, stop: an earlier step was skipped or done differently. Never improvise a nearby match.
- **TDD.** Each task writes its tests first, watches them fail with the stated count, implements, then watches them pass. Where a new test passes before the implementation (it pins behaviour that must not change), its step says so.
- **Expected counts** were measured by applying this plan, task by task, to a copy of main's backend at `d9ddf410` (unchanged since `dd12f0e2`). A different count means something differs from the plan; find out what before going on.
- **Privacy.** Invented figures only, in code, tests and commit messages: salaries like 95,000 or 180,000, deductions like 14,000, credits like 100, the wedding day June 14, 2025. Never the household's real salaries, balances, tax amounts, names or employer. Statutory figures are fine.
- **House rules.** A GET never rejects stored data (a year stored on a status the marriage date rules out still renders). The browser owns no tax formula. A change-logged write returns its batch id in `X-Change-Batch`.
- **Voice.** Comments say why, and cite this spec as "2026-12-07 filing-status spec §N", like the code around them.
- **Commits.** One per task, with the message given, ending with the `Co-Authored-By` line shown.

## Contract notes

### The coordinator's rulings

1. **SALT is lane B's.** This plan does not touch `salt_cap`, `_salt_figures`, `compute_breakdown`, `TaxBreakdown`, `ENGINE_INPUT_KEYS` or anything else in `backend/app/services/tax_service.py` (spec §16 listed "SALT steps" under lane A; the coordinator moved them). Task 13 checks that the file has no diff.
2. **`_engine_tables` is not restructured.** Lane B moves its partition loop into a helper, and its anchors are the function as it is on main.
3. **The twelve names lane B builds on**, each defined exactly as ruled (Task 13 greps for all twelve, and lane B's own contract probe passes against this plan's final state):

   | Name | Task |
   |---|---|
   | `tax_keys.STATUS_FIGURE_KEYS` (and `STATUS_FIGURE_LABELS`) | 3 |
   | model `TaxStatusFigure`, table `tax_status_figures` | 3 (model), 12 (migration) |
   | `EngineFeed.figures: dict[str, Decimal]`, default empty | 4 |
   | `_input_views(year, rows, columns, filing_status, figures=None)` | 4 |
   | `_engine_feed_from_rows(year, filing_status, people, rows, tables, person_tables, figures=None)` | 4 |
   | `async _status_figures(db, year, filing_status) -> dict[str, Decimal]` | 4 |
   | `async _figures_by_status(db, year) -> dict[str, dict[str, Decimal]]`, one query | 4 |
   | `async _married_for_year(db, year, filing_status) -> tuple[bool, str, date \| None]` | 5 |
   | `PUT /api/v1/taxes/years/{year}/figures` | 5 |
   | `_input_people(people, married) -> list[Person]` | 8 |
   | `app.services.people.read_marriage_date` | 2 |
   | `app.services.filing_status.married_at_year_end` | 1 |

4. **What lane C relies on, each pinned by a test:**

   | # | Guarantee | Pinned by |
   |---|---|---|
   | 1 | Every `BracketsOut` response (GET /brackets, the PUT /brackets reply, the clone's `ClonedBracketsOut`, the PUT /figures reply) carries `figures` (three entries, `STATUS_FIGURE_KEYS` order, `null` where nothing is stored) and `married_at_year_end`. | Task 5: `test_every_brackets_reply_carries_the_card_and_the_flag`, `test_the_card_always_carries_three_figures_in_order` |
   | 2 | `married_at_year_end` is a fact about the YEAR: `_married_for_year(db, year, <the year's own stored status>)`, whichever tab is asked for. | Task 5: `test_married_at_year_end_describes_the_year_not_the_tab`, `test_with_a_marriage_date_the_date_decides` |
   | 3 | `StatusFigureOut.last_year` is the SAME status' figure for year − 1, or `null`. | Task 5: `test_last_year_comes_from_the_same_status` |
   | 4 | PUT /figures sends `X-Change-Batch` whenever it changed anything (inserts, updates, deletes), and Undo reverts it; an unchanged save sends no header. | Task 5: `test_a_save_is_change_logged_and_undoable`, `test_a_first_save_is_change_logged_too`, `test_an_unchanged_save_offers_no_undo` |
   | 5 | `TaxInputsOut.filing_status` stays the year row's own status. | Task 8: every column test asserts it, e.g. `("married_separate", True)` |
   | 6 | POST /inputs/preview uses `_input_people`, so a spouse's computed lines move live on an MFS year. | Task 8: `test_the_preview_moves_the_spouses_lines_live` |
   | 7 | NEW: `TaxInputsOut.married_at_year_end: bool`, computed as in item 2 (a year stored MFJ whose marriage date falls after it shows one column and `false`, so the "add the second person" hint stays quiet). The Inputs payload no longer lists the three keys (spec §15.1). | Task 8: `test_a_joint_year_the_date_rules_out_shows_the_primary_alone` and the other column tests; Task 11: `test_the_inputs_payload_no_longer_lists_them` |

### Names this plan adds (all inside lane A's files)

- `services/filing_status.py`: `MARRIED_STATUSES`, and the private `_married_by_year_end` and `_spelled_out` beside the contract's three functions and constants.
- `services/people.py`: `MARRIAGE_DATE_KEY` moves here with `read_marriage_date` (contract A.3). `api/household.py` imports both; its private `_read_marriage_date` is removed, not aliased.
- `api/taxes.py`: `_form_columns` (the Inputs and preview columns); a keyword-only `return_columns` on `_input_views`, after the contract's `figures` (engine callers pass nothing); `_validated_figure`, `UNKNOWN_FIGURE_MESSAGE` and `NEGATIVE_FIGURE_MESSAGE` for the figures PUT; `_clone_figures`; the route function is named `put_figures`.
- `schemas/taxes.py`: `TaxStatusOptionsOut.married_basis` is typed with `MarriedBasis` imported from `services.filing_status` (the contract's `Literal["marriage_date", "filing_status"]`, spelled once); `TaxInputsOut.married_at_year_end: bool` is required (no default), and `_inputs_payload` is its only constructor.
- The migration's module-level helpers: `_SECTION`, `_DEFINITIONS`, `_FIGURE_KEYS`, `_keys`, `_refuse_person_scoped_rows`, `_copy_figures_up`, `_move_figures_down`.
- Test helpers: `tests/status_figures.py` (`YEARS`, `WHAT_IF`, `MARRIAGE_DATE`, `WEDDING`, `flat`, `FLAT_TABLES`, `SINGLE_FIGURES`, `JOINT_FIGURES`, `decimals`, `as_stored`, `figure_values`, `seed_figures`, `put_figures`, `put_inputs`, `put_brackets`, `get_brackets`, `set_status`, `set_marriage_date`); `figures_payload` in `test_taxes_api.py`; `FIGURES` in `test_overview_api.py`.

### Wire changes a client can see

- Brackets payloads: `figures` and `married_at_year_end` (contract); `statuses_with_rows` also lists a status that has only figures.
- Status options: `available` and `unavailable_reason` per option; `married_at_year_end` and `married_basis` on the payload.
- `PATCH /years/{year}`: 422 with the spec §5 sentence for a status the marriage date rules out.
- A year created by any editor's auto-create starts married filing jointly when a marriage date puts its Dec 31 inside the marriage; with no date, Single as before.
- Inputs and preview: `people` (the columns) follows the Dec 31 rule (spec §9); `married_at_year_end` is new; `suggestion_source` is always `null` (the chips moved to the figures card); the three keys are not listed.
- `PUT /inputs` and the What-if refuse the three keys with the existing `unknown input key(s): [...]` 422.
- The import report gains a `tax_status_figures` entity, and the `tax_inputs` counts drop by the figures that moved.
- The export archive gains `tax_status_figures`, right after `tax_years`. Restore already requires an identical table set, so a backup taken before this batch restores only into a pre-batch app (spec §6.3).

### Lane B touchpoints

- Lane A edits `backend/tests/test_tax_service.py`: Task 11 rewrites `test_engine_keys_are_defined_tax_keys` in place (the three keys are engine keys but no longer definitions). The file still has 82 tests.
- The comment above `ENGINE_INPUT_KEYS` ("in tax_keys definition order (== the order the inputs form renders)") goes slightly stale for the three figure keys, which are no longer definitions. The file is lane B's, so the wording is left to lane B.
- `_status_figures` returns only keys that have a row, and `_figures_by_status` only statuses that have one: a missing figure stays absent all the way to the engine.
- The figures `_engine_feed` merges are the year's OWN status'. A caller that re-assembles over overlaid rows passes `feed.figures` back in (the withholding card's overlay pricer does, Task 4); the What-if works on `feed.inputs`, which already holds them; the comparison passes each scenario's own.

## Decisions this plan makes

1. `statuses_with_rows` is the union of the bracket and figure statuses, so a tab with only figures stays open (Task 5).
2. `married_at_year_end` on `BracketsOut` and on `TaxInputsOut` comes from the year's own stored status, never from the tab or the request (coordinator ruling).
3. `last_year` is served even when the field has a value; the card decides when to show the chip.
4. An empty PUT /figures body still auto-creates the year, like every editor, and records nothing, so it sends no batch header.
5. The figures PUT rounds before its negative check, so a value that rounds to zero is a zero.
6. The clone stays EXEMPT from change logging (its undo is still "clear and clone again"); the pin's reason is extended to cover the figures (Task 6).
7. The PATCH refuses a ruled-out status after the 404 and before any write, even when the body repeats the stored status; the GETs keep rendering such a year (Task 7).
8. Inputs columns are STRICT `_input_people(roster, married)`, while the computed household lines still sum the return's columns through `return_columns`, so the form computes what the Summary taxes (Task 8, changed from a union rule after the coordinator's item 7).
9. The Inputs payload and the preview do not merge the figures: nothing on the form reads them.
10. `suggestion_source` stays on the wire, always `null`, so lane C's types need no change.
11. While both exist (between Tasks 4 and 12), a stored figure overrides a household input row of the same key in the merge.
12. Input counts and Overview's `available_years` keep counting input rows only; the guide's readiness counts and the assistant's context are unchanged (the assistant already reads the brackets payload, which now carries the figures).
13. The importer creates new years with an explicit `filing_status=SINGLE` (spec §5), and sweeps only the Single figures of imported years, only for keys the sheet carries (Task 9).
14. The migration refuses before it creates the table; the downgrade re-creates the definitions with `ON CONFLICT DO NOTHING` and copies figures back with a plain `INSERT`, so a conflict stops it loudly (Task 12).
15. `delete_year`'s docstring now names the figures among what the year's cascade removes.
16. Invented dates: the wedding June 14, 2025 (`WEDDING`); a wedding after the year, March 7, 2026; and June 14, 2020 in the importer's test.

## File structure

| File | Responsibility | Tasks |
|---|---|---|
| `backend/app/services/filing_status.py` (new) | The Dec 31 rule as pure functions: married at year end and on what basis, why a status is unavailable, a new year's default status | 1 |
| `backend/app/services/people.py` | Gains `MARRIAGE_DATE_KEY` and `read_marriage_date` beside `load_people` | 2 |
| `backend/app/api/household.py` | Imports the reader instead of owning it | 2 |
| `backend/app/tax_keys.py` | `STATUS_FIGURE_KEYS` and `STATUS_FIGURE_LABELS`; the three definitions leave `TAX_INPUT_DEFINITIONS` | 3, 11 |
| `backend/app/models/taxes.py`, `backend/app/models/__init__.py` | The `TaxStatusFigure` model and its export from `app.models` | 3 |
| `backend/app/services/snapshot.py` | `tax_status_figures` in `EXPORTED_TABLES`, after `tax_years` | 3 |
| `backend/app/services/read_cache.py` | The withholding card's fingerprint covers the new table | 4 |
| `backend/app/api/taxes.py` | The feed merge, the figures reads, the figures PUT, the payload fields, the clone, the Dec 31 rule on the year endpoints, the Inputs columns, the chips' removal | 4, 5, 6, 7, 8 |
| `backend/app/schemas/taxes.py` | `StatusFigureOut`, `StatusFiguresIn` and the new fields on `BracketsOut`, `BracketReviewFlags`, the status options and `TaxInputsOut` | 5, 6, 7, 8 |
| `backend/app/importer/apply.py` | The workbook's three figures become Single figures | 9 |
| `backend/alembic/versions/20261207_0100_f12026120701_tax_status_figures.py` (new) | Creates the table, moves the rows, and back | 12 |
| `backend/tests/status_figures.py` (new) | Helpers shared by the new test files (not collected) | 4 |
| `backend/tests/test_filing_status.py` (new) | The pure rule | 1 |
| `backend/tests/test_tax_figures_feed.py` (new) | The feed merge, the one-query read, re-assembly and the What-if | 4 |
| `backend/tests/test_tax_figures_api.py` (new) | The card, the PUT, Undo, validation, the married flag, the cascade | 5 |
| `backend/tests/test_tax_figures_clone.py` (new) | The clone's figures and flag | 6 |
| `backend/tests/test_tax_status_rules.py` (new) | Status options, the PATCH refusal, the new-year default | 7 |
| `backend/tests/test_tax_inputs_columns.py` (new) | The Inputs and preview columns, the married flag, no chips | 8 |
| `backend/tests/test_tax_figures_not_inputs.py` (new) | The three keys are refused as inputs and as What-if overrides | 11 |
| `backend/tests/test_tax_status_figures_migration.py` (new) | The migration's data steps, its refusal, and a round trip | 12 |
| `backend/tests/test_household_api.py` | The moved reader | 2 |
| `backend/tests/test_models_taxes.py`, `test_tax_keys.py`, `test_export_api.py` | The model, the keys, the export order | 3, 11 |
| `backend/tests/test_withholding_cache.py` | The fingerprint's new table | 4 |
| `backend/tests/test_changelog_pin.py` | `put_figures` is logged; the clone's exempt reason | 5, 6 |
| `backend/tests/test_taxes_api.py` | Payload pins, the chip tests' removal, figures seeded as figures, definition counts | 6, 7, 8, 10, 11 |
| `backend/tests/test_importer_apply.py`, `test_importer_service.py` | Counts and the figures' routing | 9 |
| `backend/tests/test_overview_api.py`, `test_sandbox_purity.py` | Figures seeded as figures | 10 |
| `backend/tests/test_seed.py`, `test_importer_parsers.py`, `test_tax_service.py` | Definition counts, the parser's sequence, the engine-keys pin | 11 |

Not touched: `backend/app/services/tax_service.py` (lane B's).

### Task 1: The marriage rules, as one pure module

The Dec 31 rule (spec §4–§5) is asked by six callers: the status options, the year PATCH, `_ensure_year`, the Inputs and preview columns, the brackets payload, and lane B's comparison. One pure module answers it, so the answers cannot drift apart. The database read stays with the caller (Task 2 adds `read_marriage_date`).

**Files:**
- Create: `backend/app/services/filing_status.py`
- Test: `backend/tests/test_filing_status.py` (new)

- [ ] **Step 1: Write the failing test**

Create `backend/tests/test_filing_status.py`:

```python
"""The marriage rules (2026-12-07 filing-status spec §4-§5): marital status on Dec 31 decides
the whole year, the marriage date is the evidence, and with no date on file the year's stored
status is believed. Pure functions, so there is no database here."""

from datetime import date

import pytest

from app.services.filing_status import (
    MARRIED_BASIS_DATE,
    MARRIED_BASIS_STATUS,
    default_status_for_new_year,
    married_at_year_end,
    unavailable_reason,
)
from app.tax_keys import FILING_STATUSES, MARRIED_JOINT, MARRIED_SEPARATE, SINGLE

# An invented wedding day, mid-year, so that both sides of it are easy to name.
WEDDING = date(2025, 6, 14)


def test_the_marriage_date_decides_whatever_the_status_says():
    assert married_at_year_end(2025, WEDDING, SINGLE) == (True, MARRIED_BASIS_DATE)
    assert married_at_year_end(2030, WEDDING, SINGLE) == (True, MARRIED_BASIS_DATE)
    assert married_at_year_end(2024, WEDDING, MARRIED_JOINT) == (False, MARRIED_BASIS_DATE)


def test_new_years_eve_counts_and_new_years_day_does_not():
    assert married_at_year_end(2025, date(2025, 12, 31), SINGLE) == (True, MARRIED_BASIS_DATE)
    assert married_at_year_end(2025, date(2026, 1, 1), MARRIED_JOINT) == (False, MARRIED_BASIS_DATE)


@pytest.mark.parametrize(
    ("status", "married"),
    [(SINGLE, False), (MARRIED_JOINT, True), (MARRIED_SEPARATE, True)],
)
def test_without_a_date_the_stored_status_is_believed(status, married):
    assert married_at_year_end(2025, None, status) == (married, MARRIED_BASIS_STATUS)


def test_a_married_year_refuses_single_and_says_why():
    assert unavailable_reason(2025, WEDDING, SINGLE) == (
        "Single isn't available for 2025: you were married on Dec 31 (marriage date June 14, 2025)."
    )
    assert unavailable_reason(2025, WEDDING, MARRIED_JOINT) is None
    assert unavailable_reason(2025, WEDDING, MARRIED_SEPARATE) is None


def test_a_year_before_the_wedding_refuses_both_married_statuses():
    assert unavailable_reason(2024, WEDDING, SINGLE) is None
    assert unavailable_reason(2024, WEDDING, MARRIED_JOINT) == (
        "Married filing jointly isn't available for 2024: your marriage date, "
        "June 14, 2025, is after this year ended."
    )
    assert unavailable_reason(2024, WEDDING, MARRIED_SEPARATE) == (
        "Married filing separately isn't available for 2024: your marriage date, "
        "June 14, 2025, is after this year ended."
    )


def test_the_reasons_spell_the_boundary_days_out_in_full():
    assert unavailable_reason(2025, date(2026, 1, 1), MARRIED_JOINT) == (
        "Married filing jointly isn't available for 2025: your marriage date, "
        "January 1, 2026, is after this year ended."
    )
    assert unavailable_reason(2025, date(2025, 12, 31), SINGLE) == (
        "Single isn't available for 2025: you were married on Dec 31 "
        "(marriage date December 31, 2025)."
    )


@pytest.mark.parametrize("status", FILING_STATUSES)
def test_without_a_date_nothing_is_refused(status):
    assert unavailable_reason(2025, None, status) is None


@pytest.mark.parametrize(
    ("year", "marriage_date", "expected"),
    [
        (2025, WEDDING, MARRIED_JOINT),
        (2030, WEDDING, MARRIED_JOINT),
        (2024, WEDDING, SINGLE),
        (2025, None, SINGLE),
    ],
)
def test_a_new_year_starts_married_joint_only_when_the_date_says_so(year, marriage_date, expected):
    assert default_status_for_new_year(year, marriage_date) == expected
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_status.py -q`

Expected: the run stops at collection with `ModuleNotFoundError: No module named 'app.services.filing_status'` (`1 error`).

- [ ] **Step 3: Write the module**

Create `backend/app/services/filing_status.py`:

```python
"""Who the household was on Dec 31: the marriage rules every filing-status decision reads
(2026-12-07 filing-status spec §4-§5).

Marital status on the LAST day of the year decides the filing status for the whole year (IRS
Pub 501): married on Dec 31, the year is filed MFJ or MFS; not married then, Single. The
marriage date (Settings -> Household) is the evidence. With no date on file the app cannot
know, so it believes the year's stored status and refuses nothing, which is exactly the
behaviour every household had before the rule existed.

Pure on purpose. The status options, the year PATCH, `_ensure_year`, the Inputs and preview
columns, the brackets payload and the filing comparison all ask these questions, and a module
with no database in it is the one way they can never answer two ways. The caller reads the
date (`services.people.read_marriage_date`) and hands it in.
"""

from datetime import date
from typing import Literal

from app.services.day_labels import LONG_MONTH_NAMES
from app.tax_keys import FILING_STATUS_LABELS, MARRIED_JOINT, MARRIED_SEPARATE, SINGLE

# What `married_at_year_end` based its answer on, as the wire spells it (`married_basis`).
MARRIED_BASIS_DATE = "marriage_date"
MARRIED_BASIS_STATUS = "filing_status"
MarriedBasis = Literal["marriage_date", "filing_status"]

# The statuses a married household files under; Single is the unmarried one.
MARRIED_STATUSES: tuple[str, ...] = (MARRIED_JOINT, MARRIED_SEPARATE)


def _married_by_year_end(year: int, marriage_date: date) -> bool:
    """Married on Dec 31 of `year`: the one comparison every rule below makes."""
    return marriage_date <= date(year, 12, 31)


def _spelled_out(day: date) -> str:
    """'June 14, 2025': the reasons' date, with the month written out in full."""
    return f"{LONG_MONTH_NAMES[day.month - 1]} {day.day}, {day.year}"


def married_at_year_end(
    year: int, marriage_date: date | None, filing_status: str
) -> tuple[bool, MarriedBasis]:
    """Was the household married on Dec 31 of `year`, and on what evidence?

    The marriage date decides whenever there is one, whatever the year's stored status says.
    Without one the stored status is believed: a year filed MFJ or MFS is a married year.
    """
    if marriage_date is not None:
        return _married_by_year_end(year, marriage_date), MARRIED_BASIS_DATE
    return filing_status in MARRIED_STATUSES, MARRIED_BASIS_STATUS


def unavailable_reason(year: int, marriage_date: date | None, status: str) -> str | None:
    """Why `status` cannot be chosen for `year`, or None when it can.

    Only a marriage date refuses anything: without one the app cannot know, and refusing on
    a guess would lock a household out of the status it really files. Married on Dec 31
    rules out Single; not married then rules out both married statuses.
    """
    if marriage_date is None:
        return None
    if _married_by_year_end(year, marriage_date):
        if status == SINGLE:
            return (
                f"Single isn't available for {year}: you were married on Dec 31 "
                f"(marriage date {_spelled_out(marriage_date)})."
            )
        return None
    if status in MARRIED_STATUSES:
        return (
            f"{FILING_STATUS_LABELS[status]} isn't available for {year}: your marriage date, "
            f"{_spelled_out(marriage_date)}, is after this year ended."
        )
    return None


def default_status_for_new_year(year: int, marriage_date: date | None) -> str:
    """The status a year is CREATED with (`_ensure_year`): married filing jointly when the
    marriage date says the household was married on its Dec 31, otherwise Single, the
    column default every year has had. Joint rather than separate because it is the usual
    choice; the Filing status view says when separate would be cheaper."""
    if marriage_date is not None and _married_by_year_end(year, marriage_date):
        return MARRIED_JOINT
    return SINGLE
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_filing_status.py -q`

Expected: `15 passed`.

- [ ] **Step 5: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app/services/filing_status.py tests/test_filing_status.py && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app/services/filing_status.py tests/test_filing_status.py`

Expected: `All checks passed!` and `2 files already formatted`.

- [ ] **Step 6: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/services/filing_status.py backend/tests/test_filing_status.py && git commit -m "feat(filing): the Dec 31 marriage rules as one pure module" -m "married_at_year_end, unavailable_reason and default_status_for_new_year answer who the household was on Dec 31 for every caller: the marriage date decides when there is one, otherwise the year's stored status is believed and nothing is refused. 2026-12-07 filing-status spec 4-5." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 2: `read_marriage_date` moves beside `load_people`

The taxes router needs the marriage date for the Dec 31 rules, and today only `api/household.py` can read it (its private `_read_marriage_date`). Contract A.3 moves the reader and its key into `services/people.py` with the same degrade-to-None posture; the household router imports them. Its own tests keep passing unchanged, which shows the move kept the behaviour.

**Files:**
- Modify: `backend/app/services/people.py` (docstring, imports, new `MARRIAGE_DATE_KEY` and `read_marriage_date`)
- Modify: `backend/app/api/household.py:13` (`from datetime import date` goes), `:30-52` (the key and the reader go, the import comes), `:65`, `:121`
- Test: `backend/tests/test_household_api.py` (one new test)

- [ ] **Step 1: Write the failing test**

In `backend/tests/test_household_api.py`, replace:

```python
migrations."""

from app.models import AppSetting, Person

HOUSEHOLD = "/api/v1/household"
```

with:

```python
migrations."""

from datetime import date

from app.models import AppSetting, Person
from app.services.people import MARRIAGE_DATE_KEY, read_marriage_date

HOUSEHOLD = "/api/v1/household"
```

In `backend/tests/test_household_api.py`, replace:

```python
    # A GET never rejects stored data (house rule): malformed == absent, never a 500.
    assert (await auth_client.get(HOUSEHOLD)).json()["marriage_date"] is None
```

with:

```python
    # A GET never rejects stored data (house rule): malformed == absent, never a 500.
    assert (await auth_client.get(HOUSEHOLD)).json()["marriage_date"] is None


async def test_read_marriage_date_degrades_anything_unreadable_to_none(db):
    """The shared reader (services.people) that the taxes router's Dec 31 rules read as well:
    no row, the stored "" of an unset date, an impossible day, a non-string and a non-dict
    envelope all read as no date; surrounding whitespace is forgiven."""
    assert await read_marriage_date(db) is None
    setting = AppSetting(key=MARRIAGE_DATE_KEY, value={"value": ""})
    db.add(setting)
    await db.commit()
    assert await read_marriage_date(db) is None
    for unreadable in ({"value": "2025-02-30"}, {"value": 20250614}, ["2025-06-14"]):
        setting.value = unreadable
        await db.commit()
        assert await read_marriage_date(db) is None, unreadable
    setting.value = {"value": " 2025-06-14 "}
    await db.commit()
    assert await read_marriage_date(db) == date(2025, 6, 14)
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_household_api.py -q`

Expected: the run stops at collection with `ImportError: cannot import name 'MARRIAGE_DATE_KEY' from 'app.services.people'` (`1 error`).

- [ ] **Step 3: Add the reader to `services/people.py`**

In `backend/app/services/people.py`, replace:

```python
"""Person-roster reads shared by the taxes engine feed and the tax importer.

The household router owns people CRUD; this is the two-line READ every other module
needs, in one place, so "who is the primary person" can never be answered two ways.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Person
```

with:

```python
"""Household reads shared by the taxes router, the household router and the tax importer.

The household router owns people CRUD and the marriage-date write; these are the READS every
other module needs, in one place, so "who is the primary person" and "when did the household
marry" can never be answered two ways.
"""

from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AppSetting, Person

# The app_settings row the marriage date lives under, written only by the household router's
# PUT /household/marriage-date, as {"value": "YYYY-MM-DD"} ("" is the stored form of unset).
MARRIAGE_DATE_KEY = "marriage_date"
```

In `backend/app/services/people.py`, replace:

```python
    treat None as "person_id stays NULL", which is exactly the pre-migration spelling."""
    return people[0] if people and people[0].is_primary else None
```

with:

```python
    treat None as "person_id stays NULL", which is exactly the pre-migration spelling."""
    return people[0] if people and people[0].is_primary else None


async def read_marriage_date(db: AsyncSession) -> date | None:
    """The household's marriage date, or None. Degrade-to-None on anything unreadable, the
    app_settings readers' posture (employer_ticker.read_employer_ticker): a malformed stored
    blob means 'unset', never a 500 on a GET. Read by the household router, which serves it
    back, and by the taxes router, whose Dec 31 rules it decides (services.filing_status)."""
    setting = await db.get(AppSetting, MARRIAGE_DATE_KEY)
    if setting is None or not isinstance(setting.value, dict):
        return None
    raw = setting.value.get("value")
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        return date.fromisoformat(raw.strip())
    except ValueError:
        return None
```

- [ ] **Step 4: Point the household router at it**

In `backend/app/api/household.py`, replace:

```python
later waves, tax inputs), and retiring a household member is not a thing this app models."""

from datetime import date

from fastapi import APIRouter, Depends, HTTPException
```

with:

```python
later waves, tax inputs), and retiring a household member is not a thing this app models."""

from fastapi import APIRouter, Depends, HTTPException
```

In `backend/app/api/household.py`, replace:

```python
from app.services.money import require_reasonable_date

router = APIRouter(
    prefix="/household", tags=["household"], dependencies=[Depends(get_current_user)]
)

MARRIAGE_DATE_KEY = "marriage_date"


async def _read_marriage_date(db: AsyncSession) -> date | None:
    """Degrade-to-None on anything unreadable — the app_settings readers' posture
    (employer_ticker.read_employer_ticker): a malformed stored blob means 'unset', never a 500
    on a GET."""
    setting = await db.get(AppSetting, MARRIAGE_DATE_KEY)
    if setting is None or not isinstance(setting.value, dict):
        return None
    raw = setting.value.get("value")
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        return date.fromisoformat(raw.strip())
    except ValueError:
        return None


async def _list_people(db: AsyncSession) -> list[Person]:
```

with:

```python
from app.services.money import require_reasonable_date
from app.services.people import MARRIAGE_DATE_KEY, read_marriage_date

router = APIRouter(
    prefix="/household", tags=["household"], dependencies=[Depends(get_current_user)]
)


async def _list_people(db: AsyncSession) -> list[Person]:
```

In `backend/app/api/household.py`, replace:

```python
        marriage_date=await _read_marriage_date(db),
```

with:

```python
        marriage_date=await read_marriage_date(db),
```

In `backend/app/api/household.py`, replace:

```python
    # which _read_marriage_date reports back as null.
```

with:

```python
    # which read_marriage_date reports back as null.
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_household_api.py -q`

Expected: `15 passed`.

- [ ] **Step 6: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app/services/people.py app/api/household.py tests/test_household_api.py && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app/services/people.py app/api/household.py tests/test_household_api.py`

Expected: `All checks passed!` and `3 files already formatted`.

- [ ] **Step 7: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/services/people.py backend/app/api/household.py backend/tests/test_household_api.py && git commit -m "refactor(household): the marriage-date reader moves beside load_people" -m "read_marriage_date and MARRIAGE_DATE_KEY now live in services/people.py with the same degrade-to-None posture, so the taxes router can read the date its Dec 31 rules need. The household router imports them; its tests pass unchanged. 2026-12-07 filing-status spec 4." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 3: The `tax_status_figures` table, its keys and its place in the export

This task adds the vocabulary (contract A.1), the model (A.2) and the export registry entry (spec §6.3). Nothing reads the table yet, and the three keys stay in `TAX_INPUT_DEFINITIONS` until Task 11, so every existing test keeps passing. The migration that creates the table on deployed databases is Task 12. The test database is built by `create_all`, so the model alone is enough for every test until then.

**Files:**
- Modify: `backend/app/tax_keys.py:180` (after `FILING_STATUS_LABELS`)
- Modify: `backend/app/models/taxes.py:66` (new class after `TaxBracket`)
- Modify: `backend/app/models/__init__.py:50`, `:104`
- Modify: `backend/app/services/snapshot.py:68-71`, `:100`
- Test: `backend/tests/test_models_taxes.py`, `backend/tests/test_tax_keys.py`, `backend/tests/test_export_api.py`

- [ ] **Step 1: Write the failing tests**

In `backend/tests/test_models_taxes.py`, replace:

```python
from app.models import TaxBracket, TaxInput, TaxInputDefinition, TaxYear
```

with:

```python
from app.models import TaxBracket, TaxInput, TaxInputDefinition, TaxStatusFigure, TaxYear
```

In `backend/tests/test_models_taxes.py`, replace:

```python
    assert PER_WORKER_JURISDICTIONS == ("social_security", "disability")
    assert VERBATIM_OK_JURISDICTIONS is PER_WORKER_JURISDICTIONS
    assert set(PER_WORKER_JURISDICTIONS) <= set(JURISDICTIONS)
```

with:

```python
    assert PER_WORKER_JURISDICTIONS == ("social_security", "disability")
    assert VERBATIM_OK_JURISDICTIONS is PER_WORKER_JURISDICTIONS
    assert set(PER_WORKER_JURISDICTIONS) <= set(JURISDICTIONS)


# --- per-status figures (2026-12-07 filing-status spec §6.1) ---


def _figure(status: str, key: str, value: str) -> TaxStatusFigure:
    return TaxStatusFigure(year=2026, filing_status=status, key=key, value=Decimal(value))


async def test_status_figures_are_unique_per_year_status_and_key(db):
    """One figure per (year, status, key): each status holds its own standard deduction for
    the same year, and a second row for the same slot is refused by name."""
    db.add(TaxYear(year=2026))
    await db.flush()
    db.add_all(
        [
            _figure("single", "standard_deduction", "15000"),
            _figure("married_joint", "standard_deduction", "30000"),
            _figure("married_separate", "standard_deduction", "15000"),
        ]
    )
    await db.commit()
    count = (await db.execute(select(func.count()).select_from(TaxStatusFigure))).scalar_one()
    assert count == 3

    db.add(_figure("single", "standard_deduction", "16000"))
    with pytest.raises(IntegrityError, match="uq_tax_status_figures_year_status_key"):
        await db.commit()
    await db.rollback()


async def test_status_figure_value_keeps_four_decimal_places(db):
    db.add(TaxYear(year=2026))
    await db.flush()
    db.add(_figure("single", "state_exemption_credits", "99.1234"))
    await db.commit()
    stored = (await db.execute(select(TaxStatusFigure.value))).scalar_one()
    assert stored == Decimal("99.1234")
```

In `backend/tests/test_tax_keys.py`, replace:

```python
    PER_PERSON_KEYS,
    TAX_INPUT_DEFINITIONS,
    component_labels,
```

with:

```python
    PER_PERSON_KEYS,
    STATUS_FIGURE_KEYS,
    STATUS_FIGURE_LABELS,
    TAX_INPUT_DEFINITIONS,
    component_labels,
```

In `backend/tests/test_tax_keys.py`, replace:

```python
    assert component_labels("other_pretax_deductions") == "Pre-tax: Dental, Pre-tax: Vision"


def test_the_data_migration_deletes_exactly_the_nine_this_file_names():
```

with:

```python
    assert component_labels("other_pretax_deductions") == "Pre-tax: Dental, Pre-tax: Vision"


def test_the_status_figures_are_three_named_household_keys():
    """Contract A.1: the three per-status figures in the card's order, each with its label.
    They are household figures (never a person's) and entered (never computed)."""
    assert STATUS_FIGURE_KEYS == (
        "standard_deduction",
        "state_standard_deduction",
        "state_exemption_credits",
    )
    assert list(STATUS_FIGURE_LABELS) == list(STATUS_FIGURE_KEYS)
    assert STATUS_FIGURE_LABELS == {
        "standard_deduction": "Standard deduction",
        "state_standard_deduction": "State standard deduction",
        "state_exemption_credits": "State exemption credits",
    }
    assert not set(STATUS_FIGURE_KEYS) & set(PER_PERSON_KEYS)
    assert not set(STATUS_FIGURE_KEYS) & set(DERIVED_KEYS)


def test_the_data_migration_deletes_exactly_the_nine_this_file_names():
```

In `backend/tests/test_export_api.py`, replace:

```python
            f"{table_name!r} has no `key` column — the row filter reads row.key"
        )


async def test_export_requires_auth(client):
```

with:

```python
            f"{table_name!r} has no `key` column — the row filter reads row.key"
        )


def test_the_status_figures_export_right_after_their_year():
    # 2026-12-07 filing-status spec §6.3: beside the year they reference, like its brackets.
    names = [table for _, table in EXPORTED_TABLES]
    assert names[names.index("tax_years") + 1] == "tax_status_figures"


async def test_export_requires_auth(client):
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_models_taxes.py tests/test_tax_keys.py tests/test_export_api.py -q`

Expected: the run stops at collection with `2 errors`: `ImportError: cannot import name 'TaxStatusFigure' from 'app.models'` and `ImportError: cannot import name 'STATUS_FIGURE_KEYS' from 'app.tax_keys'`.

- [ ] **Step 3: Add the keys**

In `backend/app/tax_keys.py`, replace:

```python
    MARRIED_SEPARATE: "Married filing separately",
}

# The input keys that belong to a PERSON rather than the household (audit §3.2's list of
```

with:

```python
    MARRIED_SEPARATE: "Married filing separately",
}

# The per-(year, filing status) figures (2026-12-07 filing-status spec §6.1): published per
# status, so they live in `tax_status_figures`, never in `tax_inputs`. The engine still reads
# them from its flat input dict under these exact keys — the feed merges them in.
STATUS_FIGURE_KEYS: tuple[str, ...] = (
    "standard_deduction",
    "state_standard_deduction",
    "state_exemption_credits",
)
STATUS_FIGURE_LABELS: dict[str, str] = {
    "standard_deduction": "Standard deduction",
    "state_standard_deduction": "State standard deduction",
    "state_exemption_credits": "State exemption credits",
}

# The input keys that belong to a PERSON rather than the household (audit §3.2's list of
```

- [ ] **Step 4: Add the model**

In `backend/app/models/taxes.py`, replace:

```python
    rate: Mapped[Decimal] = mapped_column(Numeric(7, 4))
    threshold: Mapped[Decimal] = mapped_column(Numeric(12, 2))


class TaxInputDefinition(Base):
```

with:

```python
    rate: Mapped[Decimal] = mapped_column(Numeric(7, 4))
    threshold: Mapped[Decimal] = mapped_column(Numeric(12, 2))


class TaxStatusFigure(Base):
    """One per-status figure of a tax year (2026-12-07 filing-status spec §6.1).

    The standard deduction, the CA standard deduction and the CA exemption credits are
    published PER FILING STATUS (the joint figures are normally twice Single's), so a year
    priced under three statuses needs three of each. Until 2026-12-07 they were household
    `tax_inputs` rows, which can only ever hold one status' figure.

    `key` is one of tax_keys.STATUS_FIGURE_KEYS and `filing_status` one of FILING_STATUSES,
    both validated in Python by the PUT (the `tax_brackets.filing_status` precedent). The
    engine still reads them from its flat input dict under the same keys: the feed merges the
    year's own-status figures into the household dict (`api/taxes._input_views`).
    """

    __tablename__ = "tax_status_figures"
    __table_args__ = (
        UniqueConstraint(
            "year", "filing_status", "key", name="uq_tax_status_figures_year_status_key"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    year: Mapped[int] = mapped_column(ForeignKey("tax_years.year", ondelete="CASCADE"))
    filing_status: Mapped[str] = mapped_column(String(20))
    key: Mapped[str] = mapped_column(String(64))
    # (14,4): the tax_inputs scale these figures were stored at before they moved here.
    value: Mapped[Decimal] = mapped_column(Numeric(14, 4))


class TaxInputDefinition(Base):
```

In `backend/app/models/__init__.py`, replace:

```python
from app.models.taxes import TaxBracket, TaxInput, TaxInputDefinition, TaxYear
```

with:

```python
from app.models.taxes import TaxBracket, TaxInput, TaxInputDefinition, TaxStatusFigure, TaxYear
```

In `backend/app/models/__init__.py`, replace:

```python
    "TaxInputDefinition",
    "TaxYear",
```

with:

```python
    "TaxInputDefinition",
    "TaxStatusFigure",
    "TaxYear",
```

- [ ] **Step 5: Export the table, right after its year**

In `backend/app/services/snapshot.py`, replace:

```python
    TaxInputDefinition,
    TaxYear,
    UserPreference,
    VestDateException,
)
from app.services.assistant_models import KEY_SETTING
```

with:

```python
    TaxInputDefinition,
    TaxStatusFigure,
    TaxYear,
    UserPreference,
    VestDateException,
)
from app.services.assistant_models import KEY_SETTING
```

In `backend/app/services/snapshot.py`, replace:

```python
    (TaxYear, "tax_years"),
    (TaxBracket, "tax_brackets"),
```

with:

```python
    (TaxYear, "tax_years"),
    (TaxStatusFigure, "tax_status_figures"),
    (TaxBracket, "tax_brackets"),
```

Restore needs no change: it inserts every exported table in `Base.metadata`'s FK order (`restore._exported_in_fk_order`), and it already refuses an archive whose table set differs from this list. A backup taken before this batch therefore restores only into a pre-batch app, as with every earlier migration (spec §6.3).

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_models_taxes.py tests/test_tax_keys.py tests/test_export_api.py -q`

Expected: `37 passed`.

- [ ] **Step 7: Run the snapshot and restore suites**

The new table now rides through every export and restore path.

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_export_api.py tests/test_restore.py tests/test_restore_api.py tests/test_restore_points.py tests/test_snapshot_service.py tests/test_snapshot_store.py tests/test_lifecycle_cli.py -q -n 2`

Expected: no failures and no errors (`87 passed, 4 skipped` on the dry run; the skips are pre-existing).

- [ ] **Step 8: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!` and `… files already formatted` with no file listed as `Would reformat`.

- [ ] **Step 9: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/tax_keys.py backend/app/models/taxes.py backend/app/models/__init__.py backend/app/services/snapshot.py backend/tests/test_models_taxes.py backend/tests/test_tax_keys.py backend/tests/test_export_api.py && git commit -m "feat(taxes): the tax_status_figures table and its three keys" -m "STATUS_FIGURE_KEYS and STATUS_FIGURE_LABELS name the per-status figures; TaxStatusFigure stores one per (year, filing status, key) at the tax_inputs scale, deleted with its year. The table exports right after tax_years. Nothing reads it yet. 2026-12-07 filing-status spec 6.1 and 6.3." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 4: The engine feed merges the year's own-status figures

Spec §8 and contract A.4. `_engine_feed` reads the figures for the year's own status and hands them to `_engine_feed_from_rows`, which passes them to `_input_views`. That function merges them into the household dict before `_assemble_inputs`, at the point where the three household rows used to sit. `feed.inputs` is therefore the pre-migration dict for every stored year. `EngineFeed.figures` keeps them, so the withholding card's overlay pricer re-assembles with them. The withholding cache gains the table, because the card now reads it.

`_engine_tables` is not touched: lane B moves its partition loop into a helper, and its anchors are the body of that function as it is on main.

**Files:**
- Create: `backend/tests/status_figures.py` (helpers shared by this plan's new test files; not collected, the `ordering_helpers.py` precedent)
- Modify: `backend/app/api/taxes.py` (models import; `EngineFeed`; `_input_views`; new `_status_figures` and `_figures_by_status` after `_filing_status`; `_engine_feed`; `_engine_feed_from_rows`; `_overlay_pricer`)
- Modify: `backend/app/services/read_cache.py:40-61`, `:104-122`
- Test: `backend/tests/test_tax_figures_feed.py` (new), `backend/tests/test_withholding_cache.py`

- [ ] **Step 1: Write the shared test helpers**

Create `backend/tests/status_figures.py`:

```python
"""Shared by the filing-status batch's tests (2026-12-07 filing-status spec): the per-status
figures, the calls that write them, and six flat tables that make every expected tax one
product. Invented figures only. Not a test module (pytest collects test_*.py), like
ordering_helpers and portfolio_factories."""

from datetime import date
from decimal import Decimal

from app.models import TaxStatusFigure, TaxYear

YEARS = "/api/v1/taxes/years"
WHAT_IF = "/api/v1/taxes/what-if"
MARRIAGE_DATE = "/api/v1/household/marriage-date"

# An invented wedding day: it puts 2025 on a married year and leaves 2024 unmarried.
WEDDING = date(2025, 6, 14)


def flat(rate: str) -> list[dict[str, str]]:
    """A one-bracket table: every dollar at `rate`."""
    return [{"rate": rate, "threshold": "0"}]


# All six jurisdictions, flat, so any status computes and no graduated bracket hides a figure.
FLAT_TABLES = {
    "federal": flat("0.10"),
    "state": flat("0.05"),
    "medicare": flat("0.0145"),
    "social_security": flat("0.062"),
    "disability": flat("0.01"),
    "capital_gains": flat("0"),
}

# Invented figures; the joint set is twice the single one, as the published ones usually are.
SINGLE_FIGURES = {
    "standard_deduction": "14000",
    "state_standard_deduction": "5000",
    "state_exemption_credits": "100",
}
JOINT_FIGURES = {
    "standard_deduction": "28000",
    "state_standard_deduction": "10000",
    "state_exemption_credits": "200",
}


def decimals(figures: dict[str, str]) -> dict[str, Decimal]:
    return {key: Decimal(value) for key, value in figures.items()}


def as_stored(figures: dict[str, str]) -> dict[str, str]:
    """The wire spelling of stored figures: Numeric(14,4), four places."""
    return {key: f"{Decimal(value):.4f}" for key, value in figures.items()}


def figure_values(body: dict) -> dict[str, str | None]:
    """A brackets payload's figures card as {key: value}."""
    return {figure["key"]: figure["value"] for figure in body["figures"]}


async def seed_figures(db, year: int, figures: dict[str, str], status: str = "single") -> None:
    """Figures straight into the table. The year is created first when it does not exist,
    with the model's default status, as an editor's auto-create would."""
    if await db.get(TaxYear, year) is None:
        db.add(TaxYear(year=year))
        await db.flush()
    db.add_all(
        TaxStatusFigure(year=year, filing_status=status, key=key, value=Decimal(value))
        for key, value in figures.items()
    )
    await db.commit()


async def put_figures(
    auth_client, year: int, figures: dict[str, str | None], status: str = "single"
) -> dict:
    resp = await auth_client.put(
        f"{YEARS}/{year}/figures", json={"filing_status": status, "figures": figures}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def put_inputs(auth_client, year: int, values: dict, rows: list | None = None) -> dict:
    resp = await auth_client.put(
        f"{YEARS}/{year}/inputs", json={"values": values, "rows": rows or []}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def put_brackets(auth_client, year: int, tables: dict, status: str = "single") -> dict:
    resp = await auth_client.put(
        f"{YEARS}/{year}/brackets", json={"filing_status": status, "jurisdictions": tables}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def get_brackets(auth_client, year: int, status: str = "single") -> dict:
    resp = await auth_client.get(f"{YEARS}/{year}/brackets", params={"filing_status": status})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def set_status(auth_client, year: int, status: str) -> dict:
    resp = await auth_client.patch(f"{YEARS}/{year}", json={"filing_status": status})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def set_marriage_date(auth_client, day: date | None) -> None:
    resp = await auth_client.put(
        MARRIAGE_DATE, json={"marriage_date": None if day is None else day.isoformat()}
    )
    assert resp.status_code == 200, resp.text
```

- [ ] **Step 2: Write the failing tests**

Create `backend/tests/test_tax_figures_feed.py`:

```python
"""The engine feed reads the per-status figures (2026-12-07 filing-status spec §8). The
year's OWN status' figures are merged into the household dict where the three input rows
used to sit, so the Summary, the trend feed, the what-if and the withholding card price a
year as they did before the figures moved. Invented figures over flat tables: every expected
number is one product."""

import pytest

from app.api import taxes as taxes_api
from app.seed import seed_tax_definitions
from tests.ordering_helpers import recorded_sql
from tests.status_figures import (
    FLAT_TABLES,
    JOINT_FIGURES,
    SINGLE_FIGURES,
    WHAT_IF,
    YEARS,
    decimals,
    put_brackets,
    put_inputs,
    seed_figures,
)

YEAR = 2025


@pytest.fixture
async def definitions(db):
    """tax_input_definitions rows: inputs FK to them, so they precede every PUT."""
    await seed_tax_definitions(db)
    await db.commit()


async def _single_year(auth_client) -> None:
    """A settled single year: 95,000 of 1099 income and six flat tables."""
    await put_inputs(auth_client, YEAR, {"other_income_1099": "95000"})
    await put_brackets(auth_client, YEAR, FLAT_TABLES)


async def test_the_summary_prices_the_years_own_status_figures(auth_client, db, definitions):
    await _single_year(auth_client)
    await seed_figures(db, YEAR, SINGLE_FIGURES)

    body = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()
    # 95,000 less the 14,000 standard deduction, at 10%.
    assert (body["federal"]["taxable_income"], body["federal"]["tax"]) == ("81000.00", "8100.00")
    # 95,000 less the 5,000 state standard deduction, at 5%, less the 100 exemption credit.
    assert (body["state"]["taxable_income"], body["state"]["tax"]) == ("90000.00", "4400.00")


async def test_another_status_figures_never_reach_the_year(auth_client, db, definitions):
    """Only the year's own status is merged: MFJ figures beside a single year leave it with
    no deduction at all, and the engine's sentence says so as it always has."""
    await _single_year(auth_client)
    await seed_figures(db, YEAR, JOINT_FIGURES, status="married_joint")

    body = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()
    assert body["warnings"][0] == (
        f"No standard or itemized deduction entered for {YEAR} — federal tax is overstated"
    )
    assert body["federal"]["taxable_income"] == "95000.00"


async def test_every_status_figures_load_in_one_query(auth_client, db, definitions):
    await _single_year(auth_client)
    await seed_figures(db, YEAR, SINGLE_FIGURES)
    await seed_figures(db, YEAR, JOINT_FIGURES, status="married_joint")

    with recorded_sql(db) as statements:
        by_status = await taxes_api._figures_by_status(db, YEAR)
    assert by_status == {
        "married_joint": decimals(JOINT_FIGURES),
        "single": decimals(SINGLE_FIGURES),
    }
    assert sum("tax_status_figures" in sql for sql, _parameters in statements) == 1
    # One status' read keeps only the keys that have rows; a status with none is empty.
    assert await taxes_api._status_figures(db, YEAR, "single") == decimals(SINGLE_FIGURES)
    assert await taxes_api._status_figures(db, YEAR, "married_separate") == {}


async def test_the_feed_carries_its_figures_into_a_re_assembly(auth_client, db, definitions):
    """The withholding card re-prices the year over overlaid rows (`_overlay_pricer`); it
    must price with the same figures, or every reconciliation row would move by the whole
    standard deduction."""
    await _single_year(auth_client)
    await seed_figures(db, YEAR, SINGLE_FIGURES)

    feed = await taxes_api._engine_feed(db, YEAR)
    assert feed.figures == decimals(SINGLE_FIGURES)
    summary = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()
    assert str(taxes_api._overlay_pricer(feed)([])) == summary["totals"]["total_tax"]


async def test_the_what_if_keeps_the_figures_on_both_sides(auth_client, db, definitions):
    await _single_year(auth_client)
    await seed_figures(db, YEAR, SINGLE_FIGURES)

    resp = await auth_client.post(
        WHAT_IF, json={"year": YEAR, "overrides": {"other_income_1099": "96000"}}
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["baseline"]["federal"]["taxable_income"] == "81000.00"
    assert body["scenario"]["federal"]["taxable_income"] == "82000.00"
    # The figures are not a change: only the overridden input is listed.
    assert [changed["key"] for changed in body["changed_inputs"]] == ["other_income_1099"]
```

In `backend/tests/test_withholding_cache.py`, replace:

```python
    TaxBracket,
    TaxInput,
    TaxYear,
    VestDateException,
)
from app.seed import seed_tax_definitions
```

with:

```python
    TaxBracket,
    TaxInput,
    TaxStatusFigure,
    TaxYear,
    VestDateException,
)
from app.seed import seed_tax_definitions
```

In `backend/tests/test_withholding_cache.py`, replace:

```python
    "tax_brackets": lambda db: _run(
        db,
        update(TaxBracket).where(TaxBracket.jurisdiction == "state").values(rate=Decimal("0.06")),
    ),
    "people": lambda db: _run(db, update(Person).values(name="Renamed")),
```

with:

```python
    "tax_brackets": lambda db: _run(
        db,
        update(TaxBracket).where(TaxBracket.jurisdiction == "state").values(rate=Decimal("0.06")),
    ),
    "tax_status_figures": lambda db: _add(
        db,
        TaxStatusFigure(
            year=YEAR, filing_status="single", key="standard_deduction", value=Decimal("15000")
        ),
    ),
    "people": lambda db: _run(db, update(Person).values(name="Renamed")),
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_figures_feed.py tests/test_withholding_cache.py -q`

Expected: `6 failed, 32 passed`. In `test_tax_figures_feed.py`, four fail: the summary test (federal taxable income `95000.00`), the one-query test (`AttributeError: module 'app.api.taxes' has no attribute '_figures_by_status'`), the re-assembly test (`AttributeError: 'EngineFeed' object has no attribute 'figures'`) and the what-if test (baseline `95000.00`). `test_another_status_figures_never_reach_the_year` already passes, because nothing reads the table yet; it stays as the guard against merging the wrong status. In `test_withholding_cache.py`, two fail: `test_the_mutations_cover_every_withholding_table`, and `test_every_write_to_every_table_it_reads_misses[tax_status_figures]` (the write is a cache hit, so the build count stays 1).

- [ ] **Step 4: Read the figures in the router**

In `backend/app/api/taxes.py`, replace:

```python
    TaxInput,
    TaxInputDefinition,
    TaxYear,
)
from app.schemas.taxes import (
```

with:

```python
    TaxInput,
    TaxInputDefinition,
    TaxStatusFigure,
    TaxYear,
)
from app.schemas.taxes import (
```

In `backend/app/api/taxes.py`, replace:

```python
    rows: list = dataclass_field(default_factory=list)
    roster: list[Person] = dataclass_field(default_factory=list)

    @property
    def primary_column(self) -> int | None:
```

with:

```python
    rows: list = dataclass_field(default_factory=list)
    roster: list[Person] = dataclass_field(default_factory=list)
    # The per-status figures merged into `inputs` (2026-12-07 filing-status spec §8): the
    # year's OWN status', kept beside the rows for the same reason as they are. A caller that
    # re-assembles over overlaid rows hands them back to `_engine_feed_from_rows`, or the
    # re-run would price the year with no standard deduction at all.
    figures: dict[str, Decimal] = dataclass_field(default_factory=dict)

    @property
    def primary_column(self) -> int | None:
```

In `backend/app/api/taxes.py`, replace:

```python
    columns: list[int | None],
    filing_status: str,
) -> _InputViews:
    """Bucket, materialize and assemble one year's rows — the whole chain, once."""
    stored = _person_rows(rows, columns)
    buckets = _materialized_buckets(stored, columns)
    household = {row.key: row.value for row in rows if row.key not in PER_PERSON_KEYS}
    return _InputViews(
```

with:

```python
    columns: list[int | None],
    filing_status: str,
    figures: Mapping[str, Decimal] | None = None,
) -> _InputViews:
    """Bucket, materialize and assemble one year's rows — the whole chain, once.

    `figures` are one status' stored per-status figures (2026-12-07 filing-status spec §8),
    merged into the HOUSEHOLD dict exactly where the three household rows sat before they
    moved to `tax_status_figures`, so `computed` is the pre-migration dict for every stored
    year. Only stored figures arrive: a missing one stays absent, and the engine's
    missing-deduction warning reads as it always has."""
    stored = _person_rows(rows, columns)
    buckets = _materialized_buckets(stored, columns)
    household = {row.key: row.value for row in rows if row.key not in PER_PERSON_KEYS}
    household.update(figures or {})
    return _InputViews(
```

In `backend/app/api/taxes.py`, replace:

```python
    row = await db.get(TaxYear, year)
    return SINGLE if row is None else row.filing_status


async def _engine_tables(
```

with:

```python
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
```

In `backend/app/api/taxes.py`, replace:

```python
    tables, person_tables = await _engine_tables(db, year, filing_status)
    return _engine_feed_from_rows(year, filing_status, people, rows, tables, person_tables)
```

with:

```python
    tables, person_tables = await _engine_tables(db, year, filing_status)
    # The figures of the status the tables above were selected for (2026-12-07 filing-status
    # spec §8), so the deduction and the brackets always belong to the same return.
    figures = await _status_figures(db, year, filing_status)
    return _engine_feed_from_rows(
        year, filing_status, people, rows, tables, person_tables, figures=figures
    )
```

In `backend/app/api/taxes.py`, replace:

```python
    person_tables: dict[int, dict[str, list[Bracket]]],
) -> EngineFeed:
    """The feed's pure assembly over rows already in hand — stored rows, or the preview's
    `_InputRow`s laid over them. Everything `_engine_feed` decides beyond the reads is here,
    so an overlaid feed and the stored one can only differ by the rows."""
    on_return = _return_people(people, filing_status)
    columns = [person.id for person in on_return] or [None]
    views = _input_views(year, rows, columns, filing_status)
```

with:

```python
    person_tables: dict[int, dict[str, list[Bracket]]],
    figures: Mapping[str, Decimal] | None = None,
) -> EngineFeed:
    """The feed's pure assembly over rows already in hand — stored rows, or the preview's
    `_InputRow`s laid over them. Everything `_engine_feed` decides beyond the reads is here,
    so an overlaid feed and the stored one can only differ by the rows.

    `figures` are the per-status figures to price the year with (2026-12-07 filing-status
    spec §8), merged into the household dict by `_input_views`: `_engine_feed` passes the
    year's own status', a re-assembly passes `feed.figures` back, and the filing comparison
    passes each status' own."""
    on_return = _return_people(people, filing_status)
    columns = [person.id for person in on_return] or [None]
    views = _input_views(year, rows, columns, filing_status, figures)
```

In `backend/app/api/taxes.py`, replace:

```python
        rows=list(rows),
        roster=list(people),
    )
```

with:

```python
        rows=list(rows),
        roster=list(people),
        figures=dict(figures or {}),
    )
```

In `backend/app/api/taxes.py`, replace:

```python
        overlay_feed = _engine_feed_from_rows(
            feed.year, feed.filing_status, feed.roster, rows, feed.tables, feed.person_tables
        )
```

with:

```python
        overlay_feed = _engine_feed_from_rows(
            feed.year,
            feed.filing_status,
            feed.roster,
            rows,
            feed.tables,
            feed.person_tables,
            figures=feed.figures,
        )
```

- [ ] **Step 5: Fingerprint the table in the withholding cache**

In `backend/app/services/read_cache.py`, replace:

```python
    TaxBracket,
    TaxInput,
    TaxYear,
    VestDateException,
)
from app.models.month_review import MonthReview, MonthReviewAdoption
```

with:

```python
    TaxBracket,
    TaxInput,
    TaxStatusFigure,
    TaxYear,
    VestDateException,
)
from app.models.month_review import MonthReview, MonthReviewAdoption
```

In `backend/app/services/read_cache.py`, replace:

```python
        TaxYear,
        TaxInput,
        TaxBracket,
        Person,
```

with:

```python
        TaxYear,
        TaxInput,
        TaxBracket,
        TaxStatusFigure,
        Person,
```

The withholding GET reads `tax_status_figures` through `_engine_feed` (the current year, and the prior year for the safe harbor). It never reads the marriage date: the card prices the year's stored status, so the date's `app_settings` row stays outside `WITHHOLDING_SETTING_KEYS`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_figures_feed.py tests/test_withholding_cache.py -q`

Expected: `38 passed`.

- [ ] **Step 7: Run the tax suites**

Every engine reader now goes through the merged dict. Nothing stores a figure yet, so every golden holds.

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_api.py tests/test_withholding_api.py tests/test_overview_api.py tests/test_tax_reconciliation.py tests/test_tax_whatif.py tests/test_calendar_api.py tests/test_sandbox_purity.py tests/test_assistant_context.py -q -n 2`

Expected: `381 passed`.

- [ ] **Step 8: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 9: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/api/taxes.py backend/app/services/read_cache.py backend/tests/status_figures.py backend/tests/test_tax_figures_feed.py backend/tests/test_withholding_cache.py && git commit -m "feat(taxes-api): the engine feed merges the year's own-status figures" -m "_engine_feed reads the figures of the year's own status and _input_views merges them into the household dict where the three input rows used to sit, so feed.inputs is the pre-migration dict. EngineFeed.figures carries them into the withholding card's re-assembly; _figures_by_status reads every status in one query for the comparison. The withholding cache fingerprints the new table. 2026-12-07 filing-status spec 8." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 5: `PUT /taxes/years/{year}/figures` and the figures card on the brackets payload

Spec §10.1–§10.2, contract A.4–A.5, and the coordinator's rulings:

- `BracketsOut.married_at_year_end` describes the YEAR. It is computed from the year's own stored status, never from the tab being asked for. Without a marriage date, the MFJ and MFS tabs would otherwise appear or vanish depending on which tab was opened.
- `figures` always carries all three entries, in `STATUS_FIGURE_KEYS` order, with `null` where nothing is stored, and `last_year` is the same status' figure for the year before, or `null`.
- Every response shaped as `BracketsOut` carries both: the GET, the PUT /brackets reply, the PUT /figures reply and the clone (`ClonedBracketsOut`). The editor replaces its whole payload with a save's echo, so a reply missing either would make the card or the married tabs vanish mid-session. `_brackets_payload` builds both, and every one of those responses goes through it. `test_every_brackets_reply_carries_the_card_and_the_flag` pins all four.
- The PUT sets `X-Change-Batch` whenever it changed anything (inserts, updates or deletes), so the card can offer Undo. An unchanged save sends no header.

The PUT is change-logged like the input rows these figures used to be. `_married_for_year` (contract A.4) lands here because the payload is its first caller.

**Files:**
- Modify: `backend/app/schemas/taxes.py` (new `StatusFigureOut` and `StatusFiguresIn` before `BracketsOut`; `BracketsOut` gains `figures` and `married_at_year_end`)
- Modify: `backend/app/api/taxes.py` (imports; `_married_for_year` after `_return_people`; `_statuses_with_rows`; `_brackets_payload`; new `_validated_figure` and route `put_figures` after `put_brackets`; `delete_year` docstring; `clone_brackets` passes the two new fields through)
- Test: `backend/tests/test_tax_figures_api.py` (new), `backend/tests/test_changelog_pin.py`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_tax_figures_api.py`:

```python
"""PUT /taxes/years/{year}/figures and the brackets payload's figures card (2026-12-07
filing-status spec §10.1-§10.2): one status' deductions & credits beside last year's for the
same status, change-logged like the input rows they used to be, and `married_at_year_end`
answering for the YEAR whichever tab asks. Invented figures only."""

from decimal import Decimal
from uuid import UUID

import pytest
from sqlalchemy import func, select

from app.models import ChangeLog, TaxStatusFigure, TaxYear
from app.tax_keys import STATUS_FIGURE_KEYS
from tests.status_figures import (
    FLAT_TABLES,
    JOINT_FIGURES,
    SINGLE_FIGURES,
    WEDDING,
    YEARS,
    as_stored,
    figure_values,
    get_brackets,
    put_brackets,
    put_figures,
    set_marriage_date,
    set_status,
)

ACTIVITY = "/api/v1/activity/batches"


async def _figure_count(db) -> int:
    statement = select(func.count()).select_from(TaxStatusFigure)
    return (await db.execute(statement)).scalar_one()


async def test_the_card_always_carries_three_figures_in_order(auth_client):
    # An empty save is legal: it auto-creates the year, like every editor's PUT.
    body = await put_figures(auth_client, 2025, {})
    assert body["figures"] == [
        {"key": key, "label": label, "value": None, "last_year": None}
        for key, label in (
            ("standard_deduction", "Standard deduction"),
            ("state_standard_deduction", "State standard deduction"),
            ("state_exemption_credits", "State exemption credits"),
        )
    ]
    assert body["married_at_year_end"] is False


async def test_a_save_creates_updates_and_deletes(auth_client, db):
    created = await put_figures(
        auth_client, 2025, {"standard_deduction": "14000.12345", "state_exemption_credits": "100"}
    )
    # Four places, half up, as an input row was; the year came into being with the save.
    assert figure_values(created) == {
        "standard_deduction": "14000.1235",
        "state_standard_deduction": None,
        "state_exemption_credits": "100.0000",
    }
    assert await db.get(TaxYear, 2025) is not None

    updated = await put_figures(
        auth_client, 2025, {"standard_deduction": "15000", "state_exemption_credits": None}
    )
    # A null deletes; a key the body leaves out is untouched; the order never moves.
    assert figure_values(updated) == {
        "standard_deduction": "15000.0000",
        "state_standard_deduction": None,
        "state_exemption_credits": None,
    }
    assert [figure["key"] for figure in updated["figures"]] == list(STATUS_FIGURE_KEYS)
    assert await _figure_count(db) == 1


async def test_last_year_comes_from_the_same_status(auth_client):
    await put_figures(auth_client, 2024, SINGLE_FIGURES)
    await put_figures(auth_client, 2024, JOINT_FIGURES, status="married_joint")
    await put_figures(auth_client, 2025, {"standard_deduction": "15000"})

    single = await get_brackets(auth_client, 2025)
    # Served beside a stored value too: the card decides where the chip shows.
    assert [
        (figure["key"], figure["value"], figure["last_year"]) for figure in single["figures"]
    ] == [
        ("standard_deduction", "15000.0000", "14000.0000"),
        ("state_standard_deduction", None, "5000.0000"),
        ("state_exemption_credits", None, "100.0000"),
    ]
    joint = await get_brackets(auth_client, 2025, "married_joint")
    assert {figure["key"]: figure["last_year"] for figure in joint["figures"]} == as_stored(
        JOINT_FIGURES
    )
    separate = await get_brackets(auth_client, 2025, "married_separate")
    assert [figure["last_year"] for figure in separate["figures"]] == [None, None, None]


async def test_figures_alone_open_a_status_tab(auth_client):
    await put_brackets(auth_client, 2025, FLAT_TABLES)
    await put_figures(auth_client, 2025, {"standard_deduction": "7000"}, status="married_separate")
    body = await get_brackets(auth_client, 2025)
    assert body["statuses_with_rows"] == ["married_separate", "single"]


@pytest.mark.parametrize(
    ("figures", "detail"),
    [
        ({"itemized_salt": "1"}, "unknown figure key(s): ['itemized_salt']"),
        ({"standard_deduction": "-1"}, "figures.standard_deduction must not be negative"),
        ({"standard_deduction": "1e10"}, "figures.standard_deduction: |value| must be below 10^10"),
    ],
)
async def test_a_refused_save_writes_nothing(auth_client, figures, detail):
    resp = await auth_client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "single", "figures": figures}
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == detail
    # Refused before the first write: not even the year was created.
    assert (await auth_client.get(YEARS)).json() == []


async def test_an_unknown_status_is_refused_at_the_boundary(auth_client):
    resp = await auth_client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "widowed", "figures": {}}
    )
    assert resp.status_code == 422


async def test_a_value_that_rounds_to_zero_is_a_zero(auth_client):
    # Rounded first, checked second: -0.00004 is 0.0000, never "-0.0000" and never a refusal.
    body = await put_figures(auth_client, 2025, {"state_exemption_credits": "-0.00004"})
    assert figure_values(body)["state_exemption_credits"] == "0.0000"


async def test_a_save_is_change_logged_and_undoable(auth_client, db):
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    resp = await auth_client.put(
        f"{YEARS}/2025/figures",
        json={
            "filing_status": "single",
            "figures": {"standard_deduction": "15000", "state_exemption_credits": None},
        },
    )
    assert resp.status_code == 200, resp.text
    batch = resp.headers["X-Change-Batch"]
    statement = select(ChangeLog).where(ChangeLog.batch_id == UUID(batch)).order_by(ChangeLog.id)
    logged = (await db.execute(statement)).scalars().all()
    assert [(row.op, row.table_name) for row in logged] == [
        ("update", "tax_status_figures"),
        ("delete", "tax_status_figures"),
    ]
    assert {row.label for row in logged} == {"Changed 2025 Single deductions & credits"}

    undone = await auth_client.post(f"{ACTIVITY}/{batch}/undo")
    assert undone.status_code == 200, undone.text
    assert figure_values(await get_brackets(auth_client, 2025)) == as_stored(SINGLE_FIGURES)


async def test_an_unchanged_save_offers_no_undo(auth_client):
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    resp = await auth_client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "single", "figures": SINGLE_FIGURES}
    )
    assert resp.status_code == 200, resp.text
    assert "X-Change-Batch" not in resp.headers


async def test_a_first_save_is_change_logged_too(auth_client, db):
    """Every save that changes anything offers Undo, a first one (all inserts) included."""
    resp = await auth_client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "single", "figures": SINGLE_FIGURES}
    )
    assert resp.status_code == 200, resp.text
    batch = resp.headers["X-Change-Batch"]
    statement = select(ChangeLog).where(ChangeLog.batch_id == UUID(batch))
    logged = (await db.execute(statement)).scalars().all()
    assert [(row.op, row.table_name) for row in logged] == [("insert", "tax_status_figures")] * 3
    undone = await auth_client.post(f"{ACTIVITY}/{batch}/undo")
    assert undone.status_code == 200, undone.text
    assert await _figure_count(db) == 0


async def test_the_figures_put_requires_auth(client):
    resp = await client.put(
        f"{YEARS}/2025/figures", json={"filing_status": "single", "figures": {}}
    )
    assert resp.status_code == 401


async def test_married_at_year_end_describes_the_year_not_the_tab(auth_client):
    """No marriage date: the YEAR's stored status is the evidence whichever tab asks, so the
    married tabs never come and go with the tab the editor opened."""
    await put_figures(auth_client, 2025, {})
    await set_status(auth_client, 2025, "married_joint")
    await put_figures(auth_client, 2024, {})  # stays single
    for status in ("single", "married_joint", "married_separate"):
        assert (await get_brackets(auth_client, 2025, status))["married_at_year_end"] is True
        assert (await get_brackets(auth_client, 2024, status))["married_at_year_end"] is False
    # The PUT answers with the same payload, so it says the same.
    joint = await put_figures(auth_client, 2024, {}, status="married_joint")
    assert joint["married_at_year_end"] is False


async def test_with_a_marriage_date_the_date_decides(auth_client):
    # Created before the date was entered, so all three start single.
    for year in (2023, 2024, 2025):
        await put_figures(auth_client, year, {})
    await set_status(auth_client, 2023, "married_separate")
    await set_marriage_date(auth_client, WEDDING)
    assert {
        year: (await get_brackets(auth_client, year))["married_at_year_end"]
        for year in (2023, 2024, 2025)
    } == {2023: False, 2024: False, 2025: True}


async def test_every_brackets_reply_carries_the_card_and_the_flag(auth_client):
    """The editor replaces its whole payload with a save's echo, so every reply shaped as
    BracketsOut carries the three figures and the year's married flag: the GET, the PUT
    /brackets and PUT /figures replies, and the clone's. A reply without them would make the
    card or the married tabs vanish mid-session."""
    await put_brackets(auth_client, 2025, FLAT_TABLES)
    await set_status(auth_client, 2025, "married_joint")
    clone = await auth_client.post(
        f"{YEARS}/2025/clone-brackets-from/2025", params={"target_status": "married_separate"}
    )
    assert clone.status_code == 200, clone.text
    replies = [
        clone.json(),
        await put_brackets(auth_client, 2025, FLAT_TABLES),
        await put_figures(auth_client, 2025, SINGLE_FIGURES),
        await get_brackets(auth_client, 2025, "married_separate"),
    ]
    for body in replies:
        assert [figure["key"] for figure in body["figures"]] == list(STATUS_FIGURE_KEYS)
        assert body["married_at_year_end"] is True


async def test_deleting_the_year_takes_its_figures(auth_client, db):
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    await put_figures(auth_client, 2025, JOINT_FIGURES, status="married_joint")
    assert (await auth_client.delete(f"{YEARS}/2025")).status_code == 204
    assert await _figure_count(db) == 0


async def test_a_stored_negative_still_renders(auth_client, db):
    """GET never rejects stored data: a figure the PUT would refuse, written some other way,
    is served as it is stored."""
    await put_figures(auth_client, 2025, {})
    db.add(
        TaxStatusFigure(
            year=2025, filing_status="single", key="standard_deduction", value=Decimal("-5")
        )
    )
    await db.commit()
    assert figure_values(await get_brackets(auth_client, 2025))["standard_deduction"] == "-5.0000"
```

In `backend/tests/test_changelog_pin.py`, replace:

```python
    # joined on 2026-09-23 (spec §W8): it moves every figure the year computes, so it is a
    # deliberate setting with an Undo, not a toggle.
    "taxes.py": {"put_inputs", "update_year"},
```

with:

```python
    # joined on 2026-09-23 (spec §W8): it moves every figure the year computes, so it is a
    # deliberate setting with an Undo, not a toggle. The per-status figures joined on
    # 2026-12-07 (filing-status spec §10.2): they were logged input rows until then.
    "taxes.py": {"put_inputs", "update_year", "put_figures"},
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_figures_api.py tests/test_changelog_pin.py -q`

Expected: `19 failed, 1 passed`. Every test in the new file fails, most on `assert 404 == 200` because the route does not exist. The pin fails with `taxes.py: listed paths missing or no longer writing: {'put_figures'}`.

- [ ] **Step 3: Add the wire shapes**

In `backend/app/schemas/taxes.py`, replace:

```python
    person_id: int
    name: str
    jurisdictions: dict[str, list[BracketOut]]


class BracketsOut(BaseModel):
```

with:

```python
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
```

In `backend/app/schemas/taxes.py`, replace:

```python
    # One entry per person above, always — a person with no table of their own is an entry
    # of empty lists rather than an absence, so the editor can offer to add one.
    per_person: list[PersonBracketsOut]


class BracketsIn(BaseModel):
```

with:

```python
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
```

- [ ] **Step 4: Import what the router now needs**

In `backend/app/api/taxes.py`, replace:

```python
from sqlalchemy import delete, func, select
```

with:

```python
from sqlalchemy import delete, func, select, union
```

In `backend/app/api/taxes.py`, replace:

```python
    SaleSummaryOut,
    TaxInputItemOut,
```

with:

```python
    SaleSummaryOut,
    StatusFigureOut,
    StatusFiguresIn,
    TaxInputItemOut,
```

In `backend/app/api/taxes.py`, replace:

```python
    qualifying_bounds,
)
from app.services.limit_check import employer_hsa
```

with:

```python
    qualifying_bounds,
)
from app.services.filing_status import married_at_year_end
from app.services.limit_check import employer_hsa
```

In `backend/app/api/taxes.py`, replace:

```python
from app.services.people import load_people, primary_person
```

with:

```python
from app.services.people import load_people, primary_person, read_marriage_date
```

In `backend/app/api/taxes.py`, replace:

```python
    SECTIONS,
    SINGLE,
    TAX_INPUT_DEFINITIONS,
```

with:

```python
    SECTIONS,
    SINGLE,
    STATUS_FIGURE_KEYS,
    STATUS_FIGURE_LABELS,
    TAX_INPUT_DEFINITIONS,
```

- [ ] **Step 5: Add `_married_for_year`**

In `backend/app/api/taxes.py`, replace:

```python
    if not people:
        return []
    return list(people) if filing_status == MARRIED_JOINT else people[:1]


# One spelling of "that id is on nobody's roster", shared by the two editors on the
```

with:

```python
    if not people:
        return []
    return list(people) if filing_status == MARRIED_JOINT else people[:1]


async def _married_for_year(
    db: AsyncSession, year: int, filing_status: str
) -> tuple[bool, str, date | None]:
    """(married on Dec 31, on what basis, the marriage date) for `year` filed as
    `filing_status`: `services.filing_status.married_at_year_end` over the household's stored
    date (2026-12-07 filing-status spec §4). Pass the YEAR's own stored status whenever the
    answer describes the year rather than one tab of it: with no marriage date on file, that
    status is the only evidence there is."""
    marriage_date = await read_marriage_date(db)
    married, basis = married_at_year_end(year, marriage_date, filing_status)
    return married, basis, marriage_date


# One spelling of "that id is on nobody's roster", shared by the two editors on the
```

- [ ] **Step 6: Serve the card and the flag on the brackets payload**

In `backend/app/api/taxes.py`, replace:

```python
async def _statuses_with_rows(db: AsyncSession, year: int) -> list[str]:
    """Every filing status this YEAR has at least one stored bracket row for, sorted.

    The editor's status tabs read it: "which tables have I already entered" is a question
    about the year, not about the tab currently open, so it rides on every brackets
    payload rather than being re-derived per tab.
    """
    return sorted(
        (
            await db.execute(
                select(TaxBracket.filing_status).where(TaxBracket.year == year).distinct()
            )
        )
        .scalars()
        .all()
    )
```

with:

```python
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
```

In `backend/app/api/taxes.py`, replace:

```python
    people = _return_people(await load_people(db), filing_status)
    return BracketsOut(
```

with:

```python
    people = _return_people(await load_people(db), filing_status)
    # This status' deductions & credits beside last year's for the same status (2026-12-07
    # filing-status spec §10.2), and whether the YEAR is a married one. That flag reads the
    # year's own stored status, never this tab's: without a marriage date the status is the
    # only evidence, and the married tabs must not come and go with the tab being opened.
    current = await _status_figures(db, year, filing_status)
    prior = await _status_figures(db, year - 1, filing_status)
    married, _basis, _date = await _married_for_year(db, year, await _filing_status(db, year))
    return BracketsOut(
```

In `backend/app/api/taxes.py`, replace:

```python
            for person in people
        ],
    )


async def _year_out(db: AsyncSession, row: TaxYear) -> TaxYearOut:
```

with:

```python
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
```

- [ ] **Step 7: Add the PUT**

In `backend/app/api/taxes.py`, replace:

```python
    await db.commit()
    return await _brackets_payload(db, year, body.filing_status)


@router.post("/years/{year}/clone-brackets-from/{source_year}", response_model=ClonedBracketsOut)
```

with:

```python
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


@router.post("/years/{year}/clone-brackets-from/{source_year}", response_model=ClonedBracketsOut)
```

- [ ] **Step 8: Pass the new fields through the clone, and fix the delete docstring**

`ClonedBracketsOut` extends `BracketsOut`, so the clone's response needs the two new fields too.

In `backend/app/api/taxes.py`, replace:

```python
        people=payload.people,
        per_person=payload.per_person,
```

with:

```python
        people=payload.people,
        per_person=payload.per_person,
        figures=payload.figures,
        married_at_year_end=payload.married_at_year_end,
```

In `backend/app/api/taxes.py`, replace:

```python
    linger forever. Core DELETE, not an ORM cascade: both child FKs carry ondelete=CASCADE
    in Postgres and `TaxYear` declares no relationships, so one statement removes the whole
    year vertical (put_brackets' core-statement precedent). `tax_input_definitions` is
```

with:

```python
    linger forever. Core DELETE, not an ORM cascade: all three child FKs (inputs, brackets,
    status figures) carry ondelete=CASCADE in Postgres and `TaxYear` declares no
    relationships, so one statement removes the whole year vertical (put_brackets'
    core-statement precedent). `tax_input_definitions` is
```

- [ ] **Step 9: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_figures_api.py tests/test_changelog_pin.py -q`

Expected: `20 passed`.

- [ ] **Step 10: Run the suites that read brackets payloads**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_api.py tests/test_assistant_context.py tests/test_assistant_tools.py tests/test_tax_figures_feed.py tests/test_household_api.py -q -n 2`

Expected: `217 passed`.

- [ ] **Step 11: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 12: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/schemas/taxes.py backend/app/api/taxes.py backend/tests/test_tax_figures_api.py backend/tests/test_changelog_pin.py && git commit -m "feat(taxes-api): PUT the per-status figures; the brackets payload carries them" -m "PUT /taxes/years/{year}/figures upserts one status' deductions and credits (null deletes, unknown key, negative or out-of-bound value 422, 4dp, year auto-created), change-logged with X-Change-Batch. BracketsOut always carries the three figures in key order with last year's for the same status, and married_at_year_end read from the year's own stored status, never the tab's. Figures alone open a status tab. 2026-12-07 filing-status spec 10.1-10.2." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 6: The clone copies the Single figures into an empty target

Spec §10.3 and the contract's clone flag rule. `clone_brackets` also copies the source year's Single figures into the target status, but only when the target has no figures at all for that year. It never merges and never overwrites. `review_flags.figures` reports:

- `verbatim_ok` when a year's own Single figures were cloned into MFS;
- `review` for every other copy;
- `None` when nothing was copied.

The clone stays EXEMPT from change logging (its undo is still "clear and clone again"), with the pin's reason extended to cover the figures.

**Files:**
- Modify: `backend/app/schemas/taxes.py` (`BracketReviewFlags.figures`)
- Modify: `backend/app/api/taxes.py` (`typing` import; new `_clone_figures` before the clone route; `clone_brackets`)
- Test: `backend/tests/test_tax_figures_clone.py` (new), `backend/tests/test_taxes_api.py` (the review-flags pin), `backend/tests/test_changelog_pin.py` (the exempt reason)

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_tax_figures_clone.py`:

```python
"""The clone copies a status' deductions & credits (2026-12-07 filing-status spec §10.3): the
source year's SINGLE figures, into a target status with none at all, never over a stored
one, with `review_flags.figures` saying how far to trust the copy. Invented figures."""

from app.tax_keys import STATUS_FIGURE_KEYS
from tests.status_figures import (
    FLAT_TABLES,
    SINGLE_FIGURES,
    YEARS,
    as_stored,
    figure_values,
    get_brackets,
    put_brackets,
    put_figures,
)

EMPTY = dict.fromkeys(STATUS_FIGURE_KEYS)


async def _clone(auth_client, year: int, source_year: int, status: str) -> dict:
    resp = await auth_client.post(
        f"{YEARS}/{year}/clone-brackets-from/{source_year}", params={"target_status": status}
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _single_2026(auth_client) -> None:
    await put_brackets(auth_client, 2026, FLAT_TABLES)
    await put_figures(auth_client, 2026, SINGLE_FIGURES)


async def test_a_years_own_single_figures_clone_verbatim_into_mfs(auth_client):
    await _single_2026(auth_client)
    body = await _clone(auth_client, 2026, 2026, "married_separate")
    assert body["review_flags"] == {
        "verbatim_ok": ["social_security", "disability"],
        "review": ["federal", "state", "capital_gains", "medicare"],
        "figures": "verbatim_ok",
    }
    assert figure_values(body) == as_stored(SINGLE_FIGURES)


async def test_figures_cloned_into_mfj_need_review(auth_client):
    await _single_2026(auth_client)
    body = await _clone(auth_client, 2026, 2026, "married_joint")
    assert body["review_flags"]["figures"] == "review"
    assert figure_values(body) == as_stored(SINGLE_FIGURES)


async def test_another_years_figures_need_review_even_into_mfs(auth_client):
    await put_brackets(auth_client, 2025, FLAT_TABLES)
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    body = await _clone(auth_client, 2026, 2025, "married_separate")
    assert body["review_flags"]["figures"] == "review"
    stored = await get_brackets(auth_client, 2026, "married_separate")
    assert figure_values(stored) == as_stored(SINGLE_FIGURES)


async def test_a_partial_target_is_left_alone(auth_client):
    await _single_2026(auth_client)
    await put_figures(auth_client, 2026, {"standard_deduction": "30000"}, status="married_joint")
    body = await _clone(auth_client, 2026, 2026, "married_joint")
    assert body["review_flags"]["figures"] is None
    assert figure_values(body) == EMPTY | {"standard_deduction": "30000.0000"}


async def test_a_source_without_figures_copies_none(auth_client):
    await put_brackets(auth_client, 2026, FLAT_TABLES)
    body = await _clone(auth_client, 2026, 2026, "married_separate")
    assert body["review_flags"]["figures"] is None
    assert figure_values(body) == EMPTY
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    assert body["review_flags"] == {
        "verbatim_ok": ["social_security", "disability"],
        "review": ["federal", "state", "capital_gains", "medicare"],
    }
```

with:

```python
    assert body["review_flags"] == {
        "verbatim_ok": ["social_security", "disability"],
        "review": ["federal", "state", "capital_gains", "medicare"],
        # 2026 single has no figures stored, so the clone copied none (2026-12-07 spec §10.3).
        "figures": None,
    }
```

In `backend/tests/test_changelog_pin.py`, replace:

```python
        "clone_brackets": "copies those same tables into another filing status, and refuses "
        "when the target already has rows — the undo is a second clone",
```

with:

```python
        "clone_brackets": "copies those same tables into another filing status, and refuses "
        "when the target already has rows — the undo is a second clone; the status' "
        "deductions & credits come across only into an empty set, never over a stored one",
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_figures_clone.py tests/test_taxes_api.py::test_clone_as_married_joint_copies_the_single_tables_with_review_flags tests/test_changelog_pin.py -q`

Expected: `6 failed, 2 passed`. The five clone tests fail on `KeyError: 'figures'` or on the review-flags dict (no `figures` key), and the existing clone test fails on its dict. The two pin tests pass, because only a reason changed.

- [ ] **Step 3: Add the flag to the wire**

In `backend/app/schemas/taxes.py`, replace:

```python
    verbatim_ok: list[str]
    review: list[str]


class ClonedBracketsOut(BracketsOut):
```

with:

```python
    verbatim_ok: list[str]
    review: list[str]
    # The per-status figures this clone copied (2026-12-07 filing-status spec §10.3):
    # "verbatim_ok" for a year's own Single figures cloned into MFS (MFS figures equal
    # Single's), "review" otherwise (joint figures are normally twice Single's, and another
    # year's belong to that year), None when it copied none (the target already had some,
    # or the source had none).
    figures: Literal["verbatim_ok", "review"] | None = None


class ClonedBracketsOut(BracketsOut):
```

- [ ] **Step 4: Copy the figures in the clone**

In `backend/app/api/taxes.py`, replace:

```python
from typing import Annotated
```

with:

```python
from typing import Annotated, Literal
```

In `backend/app/api/taxes.py`, replace:

```python
    response.headers.update(batch_header(await batch.commit()))
    return await _brackets_payload(db, year, body.filing_status)


@router.post("/years/{year}/clone-brackets-from/{source_year}", response_model=ClonedBracketsOut)
```

with:

```python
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
```

In `backend/app/api/taxes.py`, replace:

```python
    it from being a no-op or a duplicate.
    """
```

with:

```python
    it from being a no-op or a duplicate.

    The source year's Single deductions & credits come across too, but only into a target
    status with none at all (2026-12-07 filing-status spec §10.3); `review_flags.figures`
    says whether any did and how far to trust them.
    """
```

In `backend/app/api/taxes.py`, replace:

```python
    await db.commit()
    payload = await _brackets_payload(db, year, target_status)
    return ClonedBracketsOut(
```

with:

```python
    # In the same transaction as the tables: a clone either lands whole or not at all.
    figures_flag = await _clone_figures(db, source_year, year, target_status)
    await db.commit()
    payload = await _brackets_payload(db, year, target_status)
    return ClonedBracketsOut(
```

In `backend/app/api/taxes.py`, replace:

```python
        review_flags=BracketReviewFlags(
            verbatim_ok=list(VERBATIM_OK_JURISDICTIONS), review=list(REVIEW_JURISDICTIONS)
        ),
```

with:

```python
        review_flags=BracketReviewFlags(
            verbatim_ok=list(VERBATIM_OK_JURISDICTIONS),
            review=list(REVIEW_JURISDICTIONS),
            # The one flag that IS about this clone: which figures came across, if any.
            figures=figures_flag,
        ),
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_figures_clone.py tests/test_taxes_api.py tests/test_changelog_pin.py -q -n 2`

Expected: `158 passed`.

- [ ] **Step 6: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 7: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/schemas/taxes.py backend/app/api/taxes.py backend/tests/test_tax_figures_clone.py backend/tests/test_taxes_api.py backend/tests/test_changelog_pin.py && git commit -m "feat(taxes-api): the bracket clone copies the Single figures into an empty status" -m "clone_brackets copies the source year's Single deductions and credits into the target status when it has none, never over a stored or partial set. review_flags.figures says verbatim_ok for a year's own Single into MFS, review otherwise, null when nothing was copied. 2026-12-07 filing-status spec 10.3." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 7: The Dec 31 rule on the year endpoints

Spec §5, using the Task 1 module:

- `GET /years/{year}/status-options` says, per status, whether the rule allows it (`available`, `unavailable_reason`). The payload also says whether the year was a married one and on what evidence (`married_at_year_end`, `married_basis`).
- `PATCH /years/{year}` refuses a status the marriage date rules out, with 422 and the same sentence. It does so after the 404 and before anything is written, and also when the body repeats the stored status.
- `_ensure_year` creates a new year as married filing jointly when the marriage date says the household was married on its Dec 31.

With no marriage date nothing changes: every status stays open, every PATCH goes through, and every new year starts Single. No existing test sets a marriage date apart from `test_household_api`, which never creates a tax year.

**Files:**
- Modify: `backend/app/schemas/taxes.py` (the `MarriedBasis` import, `TaxStatusOptionOut`, `TaxStatusOptionsOut`)
- Modify: `backend/app/api/taxes.py` (the `filing_status` import, `_ensure_year`, `update_year`, `get_status_options`)
- Test: `backend/tests/test_tax_status_rules.py` (new), `backend/tests/test_taxes_api.py` (the status-options pin)

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_tax_status_rules.py`:

```python
"""The Dec 31 marriage rule on the year endpoints (2026-12-07 filing-status spec §5): which
statuses a year can use, the PATCH that refuses the rest, and the status a new year starts
on. Without a marriage date nothing changes. The wedding day is invented."""

from tests.status_figures import WEDDING, YEARS, put_figures, set_marriage_date, set_status

SINGLE_REFUSED = (
    "Single isn't available for 2025: you were married on Dec 31 (marriage date June 14, 2025)."
)
JOINT_REFUSED = (
    "Married filing jointly isn't available for 2024: your marriage date, June 14, 2025, "
    "is after this year ended."
)
SEPARATE_REFUSED = (
    "Married filing separately isn't available for 2024: your marriage date, June 14, 2025, "
    "is after this year ended."
)


async def _options(auth_client, year: int) -> dict:
    resp = await auth_client.get(f"{YEARS}/{year}/status-options")
    assert resp.status_code == 200, resp.text
    return resp.json()


def _availability(body: dict) -> dict[str, tuple[bool, str | None]]:
    return {
        option["status"]: (option["available"], option["unavailable_reason"])
        for option in body["options"]
    }


async def test_without_a_marriage_date_every_status_is_open(auth_client):
    await put_figures(auth_client, 2025, {})
    single = await _options(auth_client, 2025)
    assert (single["married_at_year_end"], single["married_basis"]) == (False, "filing_status")
    assert _availability(single) == {
        "single": (True, None),
        "married_joint": (True, None),
        "married_separate": (True, None),
    }
    await set_status(auth_client, 2025, "married_joint")
    joint = await _options(auth_client, 2025)
    # No date: the stored status is the only evidence, so a married status means married.
    assert (joint["married_at_year_end"], joint["married_basis"]) == (True, "filing_status")
    assert all(option["available"] for option in joint["options"])


async def test_married_on_dec_31_rules_out_single(auth_client):
    await set_marriage_date(auth_client, WEDDING)
    await put_figures(auth_client, 2025, {})
    body = await _options(auth_client, 2025)
    # Created after the date was entered, so the year started married filing jointly.
    assert body["current"] == "married_joint"
    assert (body["married_at_year_end"], body["married_basis"]) == (True, "marriage_date")
    assert _availability(body) == {
        "single": (False, SINGLE_REFUSED),
        "married_joint": (True, None),
        "married_separate": (True, None),
    }


async def test_a_year_before_the_wedding_rules_out_both_married_statuses(auth_client):
    await set_marriage_date(auth_client, WEDDING)
    await put_figures(auth_client, 2024, {})
    body = await _options(auth_client, 2024)
    assert body["current"] == "single"
    assert (body["married_at_year_end"], body["married_basis"]) == (False, "marriage_date")
    assert _availability(body) == {
        "single": (True, None),
        "married_joint": (False, JOINT_REFUSED),
        "married_separate": (False, SEPARATE_REFUSED),
    }


async def test_the_patch_refuses_a_status_the_date_rules_out(auth_client):
    await set_marriage_date(auth_client, WEDDING)
    await put_figures(auth_client, 2025, {})
    resp = await auth_client.patch(f"{YEARS}/2025", json={"filing_status": "single"})
    assert resp.status_code == 422
    assert resp.json()["detail"] == SINGLE_REFUSED
    assert "X-Change-Batch" not in resp.headers
    assert (await _options(auth_client, 2025))["current"] == "married_joint"
    # A status the rule allows still goes through, with its Undo.
    moved = await auth_client.patch(f"{YEARS}/2025", json={"filing_status": "married_separate"})
    assert moved.status_code == 200, moved.text
    assert moved.json()["filing_status"] == "married_separate"
    assert "X-Change-Batch" in moved.headers


async def test_without_a_marriage_date_the_patch_refuses_nothing(auth_client):
    await put_figures(auth_client, 2024, {})
    for status in ("married_joint", "married_separate", "single"):
        assert (await set_status(auth_client, 2024, status))["filing_status"] == status


async def test_a_stored_status_the_date_rules_out_still_renders(auth_client):
    """The rule binds writes only (spec §5, §19): a year stored married filing jointly before
    the date was entered keeps rendering and says why its status is unavailable; a PATCH that
    repeats that status is a write of it, so it is refused like any other."""
    await put_figures(auth_client, 2024, {})
    await set_status(auth_client, 2024, "married_joint")
    await set_marriage_date(auth_client, WEDDING)
    assert (await auth_client.get(f"{YEARS}/2024/summary")).status_code == 200
    body = await _options(auth_client, 2024)
    assert body["current"] == "married_joint"
    assert _availability(body)["married_joint"] == (False, JOINT_REFUSED)
    resp = await auth_client.patch(f"{YEARS}/2024", json={"filing_status": "married_joint"})
    assert resp.status_code == 422
    assert resp.json()["detail"] == JOINT_REFUSED


async def test_a_new_year_starts_on_the_status_the_date_gives_it(auth_client):
    # Created before the date was entered: an existing year is never moved by it.
    await put_figures(auth_client, 2027, {})
    await set_marriage_date(auth_client, WEDDING)
    for year in (2024, 2025, 2026):
        await put_figures(auth_client, year, {})
    listed = (await auth_client.get(YEARS)).json()
    assert {row["year"]: row["filing_status"] for row in listed} == {
        2024: "single",
        2025: "married_joint",
        2026: "married_joint",
        2027: "single",
    }
```

In `backend/tests/test_taxes_api.py`, replace:

```python
        # Whose withholding the Will I owe? card would count (code-quality M3): the card's
        # own people, so the dialog names who joins or leaves it without a rule of its own.
        "withholding_people": [{"id": me.id, "name": "Me"}],
    }
```

with:

```python
        # Whose withholding the Will I owe? card would count (code-quality M3): the card's
        # own people, so the dialog names who joins or leaves it without a rule of its own.
        "withholding_people": [{"id": me.id, "name": "Me"}],
        # No marriage date on file, so the Dec 31 rule refuses nothing (2026-12-07 spec §5).
        "available": True,
        "unavailable_reason": None,
    }
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_status_rules.py tests/test_taxes_api.py::test_status_options_are_the_servers_rules -q`

Expected: `7 failed, 1 passed`. The options tests fail on `KeyError: 'married_at_year_end'` or `'available'`, or on 2025 being created Single. The PATCH test fails on a 200 where a 422 is expected, and the new-year test because 2025 and 2026 start Single. The status-options pin fails on its dict. `test_without_a_marriage_date_the_patch_refuses_nothing` already passes: it pins the behaviour this task must keep.

- [ ] **Step 3: Add the fields to the wire**

In `backend/app/schemas/taxes.py`, replace:

```python
from app.services.withholding_calc import PARTNER_ENTERED
from app.tax_keys import SINGLE
```

with:

```python
from app.services.filing_status import MarriedBasis
from app.services.withholding_calc import PARTNER_ENTERED
from app.tax_keys import SINGLE
```

In `backend/app/schemas/taxes.py`, replace:

```python
    # its own. Empty for any year but the one the card answers for (the product year).
    withholding_people: list[TaxPersonOut] = Field(default_factory=list)


class TaxStatusOptionsOut(BaseModel):
    year: int
    current: FilingStatus
    options: list[TaxStatusOptionOut]
```

with:

```python
    # its own. Empty for any year but the one the card answers for (the product year).
    withholding_people: list[TaxPersonOut] = Field(default_factory=list)
    # Whether the Dec 31 rule lets the year use this status (2026-12-07 filing-status spec
    # §5) and, when it does not, the sentence the PATCH refuses it with. Every status is
    # available while no marriage date is on file. Defaulted so a hand-built payload in a
    # test stays valid; the router always stamps both.
    available: bool = True
    unavailable_reason: str | None = None


class TaxStatusOptionsOut(BaseModel):
    year: int
    current: FilingStatus
    options: list[TaxStatusOptionOut]
    # Was the household married on the year's Dec 31, and on what evidence: the marriage date
    # when one is on file, otherwise the year's stored status (services.filing_status).
    married_at_year_end: bool
    married_basis: MarriedBasis
```

- [ ] **Step 4: Apply the rule in the router**

In `backend/app/api/taxes.py`, replace:

```python
from app.services.filing_status import married_at_year_end
```

with:

```python
from app.services.filing_status import (
    default_status_for_new_year,
    married_at_year_end,
    unavailable_reason,
)
```

In `backend/app/api/taxes.py`, replace:

```python
async def _ensure_year(db: AsyncSession, year: int) -> None:
    """Auto-create the parent row so the editors never need a separate "add year" call."""
    if await db.get(TaxYear, year) is None:
        db.add(TaxYear(year=year))
        await db.flush()  # the inputs/brackets FK to it inside this same transaction
```

with:

```python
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
```

In `backend/app/api/taxes.py`, replace:

```python
    names the change, and the batch id rides `X-Change-Batch`. An unchanged status records
    nothing and so offers no Undo.
    """
    row = await db.get(TaxYear, year)
    if row is None:
        raise HTTPException(status_code=404, detail=f"tax year {year} not found")
    before = row_image(row)
```

with:

```python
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
```

In `backend/app/api/taxes.py`, replace:

```python
    so the Change… dialog states the server's rules rather than a client copy of them. One
    bracket query for every status."""
    row = await db.get(TaxYear, year)
    if row is None:
        raise HTTPException(status_code=404, detail=f"tax year {year} not found")
    roster = await load_people(db)
```

with:

```python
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
```

In `backend/app/api/taxes.py`, replace:

```python
    for status in FILING_STATUSES:
        missing = _missing_for_status(by_status.get(status, {}), status, year)
        options.append(
```

with:

```python
    for status in FILING_STATUSES:
        missing = _missing_for_status(by_status.get(status, {}), status, year)
        reason = unavailable_reason(year, marriage_date, status)
        options.append(
```

In `backend/app/api/taxes.py`, replace:

```python
                    for person in (_withholding_people(roster, status) if card_year else [])
                ],
            )
        )
    return TaxStatusOptionsOut(year=year, current=row.filing_status, options=options)
```

with:

```python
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
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_status_rules.py tests/test_taxes_api.py tests/test_tax_figures_api.py tests/test_tax_figures_clone.py tests/test_household_api.py tests/test_changelog_pin.py -q -n 2`

Expected: `198 passed`.

- [ ] **Step 6: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 7: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/schemas/taxes.py backend/app/api/taxes.py backend/tests/test_tax_status_rules.py backend/tests/test_taxes_api.py && git commit -m "feat(taxes-api): the Dec 31 marriage rule on status options, the year PATCH and new years" -m "status-options marks each status available or not, with the reason, and says whether the year was married and on what basis. The year PATCH refuses a status the marriage date rules out with 422 and the same sentence. _ensure_year creates a married year as married filing jointly. Without a marriage date nothing changes. 2026-12-07 filing-status spec 5." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 8: The Inputs form shows the spouse on a married year; the last-year chips leave

Spec §9, contract A.4 (`_input_people`) and the coordinator's lane C items 5–7:

- **Columns.** The Inputs payload and the preview show `_input_people(roster, married)`: everyone on the roster when the household was married on the year's Dec 31, otherwise the primary alone. `married` comes from `_married_for_year(db, year, <the year's own stored status>)`, the brackets payload's own rule. So a married-separate year gains the spouse's column, which the comparison reads, and the preview moves the spouse's computed lines live as the user types. A year stored MFJ whose marriage date falls after it shows the primary alone, although the roster has two people. The engine feed behind the Summary keeps `_return_people`.
- **Household totals.** The computed household lines (the SALT-capped itemized deduction reads MAGI) still sum the RETURN's columns (`_return_people`), so the form computes what the Summary taxes. `_input_views` gains a keyword-only `return_columns` and buckets every column of either list. As a result, the year stored MFJ above still sums the spouse it no longer shows. Engine callers pass nothing and are unchanged.
- **`TaxInputsOut.married_at_year_end`** (coordinator's contract addition): the same flag. Lane C's "One column: add the second person in Settings → Household" hint reads it, so it can tell a one-person roster from a year that was not a married one. `TaxInputsOut.filing_status` stays the year row's own status.
- **Chips.** `CARRY_FORWARD_KEYS`, `CARRY_FORWARD_SOURCE` and `_carried_forward` go (contract A.4). Their chip moved to the Tax tables card (`last_year`, Task 5). `suggestion_source` stays on the wire, always null. The two tests that pinned the chip are deleted.
- **Figures.** The payload does not merge the per-status figures: nothing on the form reads them. `materialize_household` and `derive_suggestions` read none of the three keys.

**Files:**
- Modify: `backend/app/schemas/taxes.py` (`TaxInputItemOut` comments, `TaxInputsOut.married_at_year_end`)
- Modify: `backend/app/api/taxes.py` (the carry-forward constants; new `_input_people` and `_form_columns` after `_married_for_year`; `_input_views`; `_carried_forward` goes; `_inputs_payload`; `preview_inputs`)
- Test: `backend/tests/test_tax_inputs_columns.py` (new), `backend/tests/test_taxes_api.py` (two chip tests deleted)

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_tax_inputs_columns.py`:

```python
"""The Inputs form's columns (2026-12-07 filing-status spec §9): everyone on the roster when
the household was married on the year's Dec 31, the primary alone otherwise, with the
household's computed totals still summed over the RETURN the Summary computes. Invented
salaries and dates only."""

from datetime import date

import pytest

from app.seed import seed_tax_definitions
from tests.status_figures import (
    FLAT_TABLES,
    SINGLE_FIGURES,
    WEDDING,
    YEARS,
    put_brackets,
    put_figures,
    put_inputs,
    set_marriage_date,
    set_status,
)

YEAR = 2025
# An invented wedding after YEAR ended: YEAR was not a married year under it.
LATE_WEDDING = date(2026, 3, 7)


@pytest.fixture
async def definitions(db):
    """tax_input_definitions rows: inputs FK to them, so they precede every PUT."""
    await seed_tax_definitions(db)
    await db.commit()


@pytest.fixture
async def household(db):
    """Me + Partner, the primary first."""
    from app.models import Person

    me = Person(name="Me", is_primary=True)
    partner = Person(name="Partner", is_primary=False)
    db.add_all([me, partner])
    await db.commit()
    return me, partner


def column_values(body: dict, key: str) -> dict[int | None, str | None]:
    """One line's value in every column it renders in, by person id (None: household)."""
    return {
        item["person_id"]: item["value"]
        for section in body["sections"]
        for item in section["items"]
        if item["key"] == key
    }


def household_value(body: dict, key: str) -> str | None:
    (value,) = column_values(body, key).values()
    return value


def salaries(me, partner, mine: str, theirs: str) -> list[dict]:
    """Each spouse's salary over a full year of 24 pay periods."""
    return [
        {"key": "annual_salary", "person_id": me.id, "value": mine},
        {"key": "pay_periods", "person_id": me.id, "value": "24"},
        {"key": "annual_salary", "person_id": partner.id, "value": theirs},
        {"key": "pay_periods", "person_id": partner.id, "value": "24"},
    ]


async def _separate_year(auth_client, me, partner) -> None:
    """YEAR filed separately: each spouse's salary, the household's 30,000 of SALT, and six
    flat tables under married filing separately."""
    await put_inputs(
        auth_client, YEAR, {"itemized_salt": "30000"}, salaries(me, partner, "95000", "180000")
    )
    await set_status(auth_client, YEAR, "married_separate")
    await put_brackets(auth_client, YEAR, FLAT_TABLES, status="married_separate")


async def test_a_separate_year_shows_the_spouse_and_sums_only_the_return(
    auth_client, household, definitions
):
    me, partner = household
    await _separate_year(auth_client, me, partner)
    body = (await auth_client.get(f"{YEARS}/{YEAR}/inputs")).json()
    # The year row's own status, and both columns: with no date, MFS is a married year.
    assert (body["filing_status"], body["married_at_year_end"]) == ("married_separate", True)
    assert body["people"] == [{"id": me.id, "name": "Me"}, {"id": partner.id, "name": "Partner"}]
    assert column_values(body, "latest_w2_income") == {
        me.id: "95000.0000",
        partner.id: "180000.0000",
    }
    # The SALT cap reads the RETURN's MAGI, the primary's 95,000 alone: the 20,000 MFS cap in
    # full. The spouse's 180,000 summed in too would phase it down to 12,500.
    assert household_value(body, "itemized_deduction") == "20000.0000"
    # The Summary is still the primary's separate return.
    summary = (await auth_client.get(f"{YEARS}/{YEAR}/summary")).json()
    assert (summary["federal"]["agi"], summary["federal"]["taxable_income"]) == (
        "95000.00",
        "75000.00",
    )


async def test_the_preview_moves_the_spouses_lines_live(auth_client, household, definitions):
    me, partner = household
    await _separate_year(auth_client, me, partner)
    resp = await auth_client.post(
        f"{YEARS}/{YEAR}/inputs/preview",
        json={
            "values": {},
            "rows": [{"key": "annual_salary", "person_id": partner.id, "value": "190000"}],
        },
    )
    assert resp.status_code == 200, resp.text
    derived = {(item["key"], item["person_id"]): item["value"] for item in resp.json()["derived"]}
    assert derived[("latest_w2_income", partner.id)] == "190000.0000"
    # The household's totals are still the return's: the primary's MAGI alone.
    assert derived[("itemized_deduction", None)] == "20000.0000"


async def test_a_single_year_the_date_makes_married_shows_both(auth_client, household, definitions):
    """Stored single before the date was entered, and the date says married on Dec 31: the
    spouse's column shows, so the comparison's columns can be filled from the page."""
    me, partner = household
    await put_inputs(auth_client, YEAR, {})
    await set_marriage_date(auth_client, WEDDING)
    body = (await auth_client.get(f"{YEARS}/{YEAR}/inputs")).json()
    assert (body["filing_status"], body["married_at_year_end"]) == ("single", True)
    assert [person["id"] for person in body["people"]] == [me.id, partner.id]


async def test_a_year_before_the_wedding_shows_the_primary_alone(
    auth_client, household, definitions
):
    me, _partner = household
    await set_marriage_date(auth_client, WEDDING)
    await put_inputs(auth_client, 2024, {})
    body = (await auth_client.get(f"{YEARS}/2024/inputs")).json()
    assert (body["filing_status"], body["married_at_year_end"]) == ("single", False)
    assert [person["id"] for person in body["people"]] == [me.id]


async def test_a_joint_year_the_date_rules_out_shows_the_primary_alone(
    auth_client, household, definitions
):
    """A year stored MFJ before a marriage date that falls after it. The household was not
    married on Dec 31, so the form shows the primary alone although the roster has two
    people, and says why (`married_at_year_end` false): lane C's one-column hint must not
    fire. The household totals still sum the joint return the Summary computes."""
    me, partner = household
    await put_inputs(
        auth_client, YEAR, {"itemized_salt": "30000"}, salaries(me, partner, "300000", "300000")
    )
    await set_status(auth_client, YEAR, "married_joint")
    await set_marriage_date(auth_client, LATE_WEDDING)
    body = (await auth_client.get(f"{YEARS}/{YEAR}/inputs")).json()
    assert (body["filing_status"], body["married_at_year_end"]) == ("married_joint", False)
    assert body["people"] == [{"id": me.id, "name": "Me"}]
    # 600,000 of joint MAGI phases the 40,000 cap down to its 10,000 floor. The primary's
    # 300,000 alone would have left all 30,000 of SALT deductible.
    assert household_value(body, "itemized_deduction") == "10000.0000"


async def test_the_form_offers_no_last_years_figures(auth_client, definitions):
    """The last-year chip moved to the Tax tables card with the figures (`last_year`), so no
    line on the form carries a `suggestion_source`. This passes before the change too: once
    the figures are stored as figures, the old carry-forward had no input rows to offer."""
    await put_figures(auth_client, YEAR - 1, SINGLE_FIGURES)
    await put_inputs(auth_client, YEAR, {})
    body = (await auth_client.get(f"{YEARS}/{YEAR}/inputs")).json()
    sourced = [
        item["key"]
        for section in body["sections"]
        for item in section["items"]
        if item["suggestion_source"] is not None
    ]
    assert sourced == []
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    assert items_by_key(zeroed)["pay_periods"]["value"] == "0.0000"


async def test_get_inputs_carries_the_deduction_rows_forward(auth_client, definitions):
    """4e (2026-09-09 spec): the three published figures are offered from last year.

    standard_deduction, state_standard_deduction and state_exemption_credits are figures OF
    THE YEAR rather than of the filer's behaviour, and a year that never had them entered
    silently taxed AGI in full. Absent, last year's stored value is the honest starting
    point — offered as a chip that says where it came from, never applied.
    """
    await put_inputs(
        auth_client,
        2024,
        {
            "standard_deduction": "14600",
            "state_standard_deduction": "5540",
            "state_exemption_credits": "149",
        },
    )
    await put_inputs(auth_client, 2025, {"annual_salary": "1"})

    items = items_by_key((await auth_client.get(f"{YEARS}/2025/inputs")).json())
    for key, value in (
        ("standard_deduction", "14600.0000"),
        ("state_standard_deduction", "5540.0000"),
        ("state_exemption_credits", "149.0000"),
    ):
        assert items[key]["value"] is None, key
        assert items[key]["suggested"] == value, key
        assert items[key]["suggestion_source"] == "last year's", key
    # A sheet formula is not relabelled by any of this.
    assert items["itemized_deduction"]["suggestion_source"] is None


async def test_the_carry_forward_defers_to_an_answered_row(auth_client, definitions):
    """Absent, strictly: a key the user has already answered — even with a zero — is never
    second-guessed, and a year whose predecessor stored nothing gets no chip at all."""
    await put_inputs(auth_client, 2024, {"standard_deduction": "14600"})
    await put_inputs(auth_client, 2025, {"standard_deduction": "0"})

    items = items_by_key((await auth_client.get(f"{YEARS}/2025/inputs")).json())
    assert items["standard_deduction"]["value"] == "0.0000"
    assert items["standard_deduction"]["suggested"] is None
    assert items["standard_deduction"]["suggestion_source"] is None
    # 2024's own predecessor has no rows, so 2024 is offered nothing.
    prior = items_by_key((await auth_client.get(f"{YEARS}/2024/inputs")).json())
    assert prior["state_standard_deduction"]["suggested"] is None


async def test_summary_names_a_missing_deduction_on_its_own_line(auth_client, definitions):
```

with:

```python
    assert items_by_key(zeroed)["pay_periods"]["value"] == "0.0000"


async def test_summary_names_a_missing_deduction_on_its_own_line(auth_client, definitions):
```

The two deleted tests pinned the last-year chip on the three input rows. That chip is now the Tax tables card's `last_year`, pinned per status by `test_last_year_comes_from_the_same_status` (Task 5).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_inputs_columns.py -q`

Expected: `5 failed, 1 passed`. Four tests fail on `KeyError: 'married_at_year_end'`, and the preview test on `KeyError: ('latest_w2_income', <partner id>)` because the preview's columns are still `_return_people`. `test_the_form_offers_no_last_years_figures` already passes, as its docstring says: it pins that the chip stays gone.

- [ ] **Step 3: Add the flag to the wire and retire the chip's wording**

In `backend/app/schemas/taxes.py`, replace:

```python
    # An OFFER the user may apply, never applied server-side: the capital-loss carryforward,
    # the salary from a paycheck profile, and the three carried-forward deduction rows.
    # Always null on a computed line — there is nothing to offer when the figure IS the
    # answer (2026-09-11 spec §1.6).
    suggested: Decimal | None
    # Where `suggested` came from, when it is not this key's own formula: "last year's" for
    # the three deduction rows carried forward from the prior year (2026-09-09 spec §4e).
    # Null is the chip's default wording.
    suggestion_source: str | None = None
```

with:

```python
    # An OFFER the user may apply, never applied server-side: the capital-loss carryforward
    # and the salary from a paycheck profile. Always null on a computed line — there is
    # nothing to offer when the figure IS the answer (2026-09-11 spec §1.6).
    suggested: Decimal | None
    # Where `suggested` came from, when it is not this key's own formula. Always null since
    # 2026-12-07: its one user, the "last year's" chip on the three deduction rows, moved with
    # them to the Tax tables card (filing-status spec §9-§10.2). Kept on the wire so a client
    # that reads it keeps parsing; null is the chip's default wording.
    suggestion_source: str | None = None
```

In `backend/app/schemas/taxes.py`, replace:

```python
class TaxInputsOut(BaseModel):
    year: int
    filing_status: str = SINGLE
    people: list[TaxPersonOut] = Field(default_factory=list)
    sections: list[TaxInputSectionOut]
```

with:

```python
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
```

- [ ] **Step 4: Retire the carry-forward constants**

In `backend/app/api/taxes.py`, replace:

```python
# Spelled once: the ONE per-person key whose suggestion comes from outside tax_inputs.
ANNUAL_SALARY_KEY = "annual_salary"
# The household rows that are a FIGURE OF THE YEAR rather than of the filer's own
# behaviour: the IRS and the FTB publish them, they move a little every year, and a year
# that never had them entered silently taxed AGI in full (2026-09-09 spec 4e). Absent one,
# last year's stored value is the honest starting point — offered as a chip labelled for
# what it is, never applied. `derive_suggestions` has no formula for any of the three, so
# this is an addition to the map rather than an override of one.
CARRY_FORWARD_KEYS = ("standard_deduction", "state_standard_deduction", "state_exemption_credits")
CARRY_FORWARD_SOURCE = "last year's"
```

with:

```python
# Spelled once: the ONE per-person key whose suggestion comes from outside tax_inputs.
ANNUAL_SALARY_KEY = "annual_salary"
# The standard deduction and the two state figures were offered here as last year's chips
# until 2026-12-07 (2026-09-09 spec 4e). They are per-status figures now, and the Tax tables
# card offers last year's value for the same status (`last_year` on the brackets payload,
# filing-status spec §9-§10.2).
```

- [ ] **Step 5: Add `_input_people` and `_form_columns`**

In `backend/app/api/taxes.py`, replace:

```python
    marriage_date = await read_marriage_date(db)
    married, basis = married_at_year_end(year, marriage_date, filing_status)
    return married, basis, marriage_date


# One spelling of "that id is on nobody's roster", shared by the two editors on the
```

with:

```python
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
```

- [ ] **Step 6: Sum the household totals over the return**

In `backend/app/api/taxes.py`, replace:

```python
    figures: Mapping[str, Decimal] | None = None,
) -> _InputViews:
    """Bucket, materialize and assemble one year's rows — the whole chain, once.

    `figures` are one status' stored per-status figures (2026-12-07 filing-status spec §8),
    merged into the HOUSEHOLD dict exactly where the three household rows sat before they
    moved to `tax_status_figures`, so `computed` is the pre-migration dict for every stored
    year. Only stored figures arrive: a missing one stays absent, and the engine's
    missing-deduction warning reads as it always has."""
    stored = _person_rows(rows, columns)
    buckets = _materialized_buckets(stored, columns)
    household = {row.key: row.value for row in rows if row.key not in PER_PERSON_KEYS}
    household.update(figures or {})
    return _InputViews(
        stored=stored,
        buckets=buckets,
        household=household,
        computed=_assemble_inputs(year, household, buckets, filing_status),
    )
```

with:

```python
    figures: Mapping[str, Decimal] | None = None,
    *,
    return_columns: list[int | None] | None = None,
) -> _InputViews:
    """Bucket, materialize and assemble one year's rows — the whole chain, once.

    `figures` are one status' stored per-status figures (2026-12-07 filing-status spec §8),
    merged into the HOUSEHOLD dict exactly where the three household rows sat before they
    moved to `tax_status_figures`, so `computed` is the pre-migration dict for every stored
    year. Only stored figures arrive: a missing one stays absent, and the engine's
    missing-deduction warning reads as it always has.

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
    household.update(figures or {})
    summed = buckets
    if return_columns is not None:
        summed = {column: buckets[column] for column in return_columns}
    return _InputViews(
        stored=stored,
        buckets=buckets,
        household=household,
        computed=_assemble_inputs(year, household, summed, filing_status),
    )
```

- [ ] **Step 7: Serve the columns and the flag, without the chip**

In `backend/app/api/taxes.py`, replace:

```python
async def _carried_forward(
    db: AsyncSession, year: int, household: dict[str, Decimal]
) -> dict[str, Decimal]:
    """Last year's value for each CARRY_FORWARD_KEYS row THIS year has not stored.

    Absent, strictly: a key the user has already answered — even with a zero — is never
    second-guessed by a chip. All three are household keys, so the prior year holds exactly
    one row each and no person column is involved.
    """
    absent = [key for key in CARRY_FORWARD_KEYS if key not in household]
    if not absent:
        return {}
    rows = (
        await db.execute(
            select(TaxInput).where(TaxInput.year == year - 1, TaxInput.key.in_(absent))
        )
    ).scalars()
    return {row.key: row.value for row in rows}


async def _inputs_payload(db: AsyncSession, year: int) -> TaxInputsOut:
    """Every definition, one item per PERSON COLUMN, with that column's own figures.

    Columns are the people this year's return covers (`_return_people`): one — the
    primary — for single and MFS, everybody for married-joint, and a single NULL column on
    a database with no roster, which reproduces today's payload byte for byte. Household
    keys always render exactly once, with person_id null.

    An ENTERED line carries what is stored; a COMPUTED line carries what the engine makes
    of that column's components, a `formula` caption and no chip (2026-09-11 spec §1.6).
    """
    definitions = list((await db.execute(select(TaxInputDefinition))).scalars())
    filing_status = await _filing_status(db, year)
    people = _return_people(await load_people(db), filing_status)
    columns: list[int | None] = [person.id for person in people] or [None]

    rows = list((await db.execute(select(TaxInput).where(TaxInput.year == year))).scalars())
    # What is STORED in each column and what each column COMPUTES from it (spec §1.4), in
    # the views the preview reads too — so a cell previewed while the user types is the cell
    # this payload serves after Save.
    views = _input_views(year, rows, columns, filing_status)
```

with:

```python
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
    # this payload serves after Save.
    views = _input_views(year, rows, columns, filing_status, return_columns=return_columns)
```

In `backend/app/api/taxes.py`, replace:

```python
    for column, salary in salaries.items():
        suggestions[column][ANNUAL_SALARY_KEY] = salary
    # Household keys, so the same value in every column (a household row renders from the
    # first one) — and the only suggestions on this payload that are not a sheet formula,
    # which is what `suggestion_source` tells the chip.
    carried = await _carried_forward(db, year, views.household)
    for values in suggestions.values():
        values.update(carried)
    by_section: dict[str, list[TaxInputItemOut]] = {}
```

with:

```python
    for column, salary in salaries.items():
        suggestions[column][ANNUAL_SALARY_KEY] = salary
    by_section: dict[str, list[TaxInputItemOut]] = {}
```

In `backend/app/api/taxes.py`, replace:

```python
                    suggestion_source=(CARRY_FORWARD_SOURCE if key in carried else None),
                    # The human formula, beside the figure, in place of the chip.
```

with:

```python
                    # The human formula, beside the figure, in place of the chip.
```

In `backend/app/api/taxes.py`, replace:

```python
        people=[TaxPersonOut(id=person.id, name=person.name) for person in people],
        sections=[TaxInputSectionOut(section=name, items=by_section[name]) for name in ordered],
    )
```

with:

```python
        people=[TaxPersonOut(id=person.id, name=person.name) for person in people],
        sections=[TaxInputSectionOut(section=name, items=by_section[name]) for name in ordered],
        married_at_year_end=married,
    )
```

- [ ] **Step 8: Give the preview the same columns**

In `backend/app/api/taxes.py`, replace:

```python
    resolved, people = await _resolve_input_rows(db, body)
    filing_status = await _filing_status(db, year)
    columns: list[int | None] = [person.id for person in _return_people(people, filing_status)] or [
        None
    ]
```

with:

```python
    resolved, people = await _resolve_input_rows(db, body)
    filing_status = await _filing_status(db, year)
    # The GET's own columns (`_form_columns`, `_input_people` inside), so a spouse's computed
    # lines on a married-separate year move as the user types, and the household's totals
    # stay the return's.
    married, _basis, _date = await _married_for_year(db, year, filing_status)
    _shown, columns, return_columns = _form_columns(people, filing_status, married)
```

In `backend/app/api/taxes.py`, replace:

```python
    views = _input_views(year, rows, columns, filing_status)
    items: list[DerivedPreviewItemOut] = []
```

with:

```python
    views = _input_views(year, rows, columns, filing_status, return_columns=return_columns)
    items: list[DerivedPreviewItemOut] = []
```

- [ ] **Step 9: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_inputs_columns.py -q`

Expected: `6 passed`.

- [ ] **Step 10: Run the suites that read the inputs payload**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_api.py tests/test_tax_inputs_columns.py tests/test_tax_figures_feed.py tests/test_withholding_api.py tests/test_withholding_cache.py tests/test_overview_api.py tests/test_assistant_context.py tests/test_assistant_tools.py -q -n 2`

Expected: `340 passed`.

- [ ] **Step 11: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 12: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/schemas/taxes.py backend/app/api/taxes.py backend/tests/test_tax_inputs_columns.py backend/tests/test_taxes_api.py && git commit -m "feat(taxes-api): the Inputs form shows the spouse on a married year; the last-year chips leave" -m "The Inputs payload and the preview show everyone on the roster when the household was married on the year's Dec 31, the primary alone otherwise, and TaxInputsOut carries married_at_year_end. The household's computed totals still sum the return's columns, so the form computes what the Summary taxes. The carry-forward chips are gone: the Tax tables card offers last year's figures per status. 2026-12-07 filing-status spec 9." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 9: The importer writes the workbook's figures as Single figures

Spec §13 (importer) and §5 (the importer keeps creating years as Single). The parser is unchanged and still emits `standard_deduction` (from the input block), `state_standard_deduction` and `state_exemption_credits` (from `STATE_SPECIAL_INPUTS`). `apply_taxes` splits those three off BEFORE its known-keys check, which would reject them as undefined once Task 11 removes their definitions. It writes them as the imported years' **Single** figures, with the inputs' sheet-wins posture:

- upsert within the imported years;
- a figure whose cell left the sheet is deleted for that year;
- only keys the sheet carries are swept;
- figures of other statuses, and of years the sheet does not cover, are never read or touched.

New years are created with an explicit `filing_status=SINGLE`, never `_ensure_year`'s marriage-date default. The report gains a `tax_status_figures` entity.

Counts in the existing tests move: the workbook's 34 entered input keys become 31 (3 keys × 2 years = 6 rows move to the new entity).

**Files:**
- Modify: `backend/app/importer/apply.py` (imports; `apply_taxes`)
- Test: `backend/tests/test_importer_apply.py` (import; five count pins; two new tests), `backend/tests/test_importer_service.py` (import; three count pins)

- [ ] **Step 1: Write the failing tests**

In `backend/tests/test_importer_apply.py`, replace:

```python
from app.tax_keys import DERIVED_KEYS
```

with:

```python
from app.tax_keys import DERIVED_KEYS, STATUS_FIGURE_KEYS
```

In `backend/tests/test_importer_apply.py`, replace:

```python
    assert report.entities["tax_years"].creates == 2
    # 34 ENTERED keys x 2 years: the parser still reads the sheet's nine grey cells, and
    # the importer writes none of them (2026-09-11 taxes spec §1.5).
    assert report.entities["tax_inputs"].creates == 68
    assert report.entities["tax_brackets"].creates == 14  # 7 x 2 years
```

with:

```python
    assert report.entities["tax_years"].creates == 2
    # 31 ENTERED keys x 2 years: the parser still reads the sheet's nine grey cells, and
    # the importer writes none of them (2026-09-11 taxes spec §1.5); the standard deduction
    # and the two state figures are the years' Single figures since 2026-12-07.
    assert report.entities["tax_inputs"].creates == 62
    assert report.entities["tax_status_figures"].creates == 6  # 3 x 2 years
    assert report.entities["tax_brackets"].creates == 14  # 7 x 2 years
```

In `backend/tests/test_importer_apply.py`, replace:

```python
    assert report2.entities["tax_inputs"].creates == 0
    assert report2.entities["tax_inputs"].skips == 68
    assert report2.entities["tax_brackets"].skips == 14
```

with:

```python
    assert report2.entities["tax_inputs"].creates == 0
    assert report2.entities["tax_inputs"].skips == 62
    assert report2.entities["tax_status_figures"].skips == 6
    assert report2.entities["tax_brackets"].skips == 14
```

In `backend/tests/test_importer_apply.py`, replace:

```python
    assert report.entities["tax_inputs"].creates == 68  # 34 entered keys x 2 years
```

with:

```python
    assert report.entities["tax_inputs"].creates == 62  # 31 entered keys x 2 years
```

In `backend/tests/test_importer_apply.py`, replace:

```python
    assert report2.entities["tax_inputs"].skips == 65  # 33 entered sheet keys x 2 years, minus 1
```

with:

```python
    assert report2.entities["tax_inputs"].skips == 59  # 30 entered sheet keys x 2 years, minus 1
```

In `backend/tests/test_importer_apply.py`, replace:

```python
    # ...and the sheet-covered single data still synced exactly as before.
    assert report2.entities["tax_inputs"].skips == 68
```

with:

```python
    # ...and the sheet-covered single data still synced exactly as before.
    assert report2.entities["tax_inputs"].skips == 62
```

In `backend/tests/test_importer_apply.py`, replace:

```python
    assert remaining == {2024: (await db.execute(select(Person.id))).scalar_one()}


async def test_apply_espp_lots_and_periods(db):
```

with:

```python
    assert remaining == {2024: (await db.execute(select(Person.id))).scalar_one()}


async def test_apply_taxes_routes_the_figures_to_single(db):
    """The parser still emits the standard deduction and the two state figures under their
    input keys (2026-12-07 filing-status spec §13). They land as the imported years' SINGLE
    figures, never as inputs, and are routed before the known-keys check that would reject
    them once they are no longer input definitions. A marriage date that makes both years
    married changes nothing: the workbook is a single filer's sheet, so its years are
    created Single."""
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import AppSetting, TaxInput, TaxStatusFigure, TaxYear
    from app.services.people import MARRIAGE_DATE_KEY

    db.add(AppSetting(key=MARRIAGE_DATE_KEY, value={"value": "2020-06-14"}))  # invented
    await db.commit()
    parsed = parse_taxes(sheets()["Taxes"])
    report = SheetReport()
    await apply_taxes(db, parsed, report)
    await db.commit()

    statuses = dict((await db.execute(select(TaxYear.year, TaxYear.filing_status))).all())
    assert statuses == {2023: "single", 2024: "single"}
    figures = {
        (row.year, row.filing_status, row.key): row.value
        for row in (await db.execute(select(TaxStatusFigure))).scalars()
    }
    assert figures == {
        (item.year, "single", item.key): item.value
        for item in parsed.inputs
        if item.key in STATUS_FIGURE_KEYS
    }
    assert len(figures) == 6
    # The workbook builder's statutory California credit for 2024.
    assert figures[(2024, "single", "state_exemption_credits")] == Decimal("149")
    assert report.entities["tax_status_figures"].creates == 6
    stored_keys = set((await db.execute(select(TaxInput.key))).scalars())
    assert stored_keys
    assert not stored_keys & set(STATUS_FIGURE_KEYS)


async def test_apply_taxes_syncs_the_single_figures_sheet_wins(db):
    """The inputs' sheet-wins posture, for the Single figures of the imported years: a
    changed figure is rewritten, a cell that left the sheet deletes that year's figure, and
    other statuses' figures and other years' are left alone (spec §13)."""
    from app.importer.apply import apply_taxes
    from app.importer.parsers import parse_taxes
    from app.models import TaxStatusFigure, TaxYear
    from tests.workbook_builder import default_taxes_rows

    await apply_taxes(db, parse_taxes(sheets()["Taxes"]), SheetReport())
    await db.commit()
    edited = (
        await db.execute(
            select(TaxStatusFigure).where(
                TaxStatusFigure.year == 2023, TaxStatusFigure.key == "standard_deduction"
            )
        )
    ).scalar_one()
    edited.value = Decimal("1")
    db.add(
        TaxStatusFigure(
            year=2023, filing_status="married_joint", key="standard_deduction", value=Decimal("2")
        )
    )
    db.add(TaxYear(year=2030))
    await db.flush()
    db.add(
        TaxStatusFigure(
            year=2030, filing_status="single", key="standard_deduction", value=Decimal("3")
        )
    )
    await db.commit()

    rows = default_taxes_rows()
    for row in rows:
        if row[1] == "Exemption Credits":
            row[2] = None  # 2023's cell leaves the sheet; 2024 still carries the key
    parsed = parse_taxes(sheets(taxes=rows)["Taxes"])
    report = SheetReport()
    await apply_taxes(db, parsed, report)
    await db.commit()

    counts = report.entities["tax_status_figures"]
    assert (counts.creates, counts.updates, counts.skips, counts.deletes) == (0, 1, 4, 1)
    assert (
        "tax_status_figures[2023/state_exemption_credits]: deleted (cell left sheet)"
        in report.samples
    )
    remaining = {
        (row.year, row.filing_status, row.key): row.value
        for row in (await db.execute(select(TaxStatusFigure))).scalars()
    }
    sheet_value = next(
        item.value
        for item in parsed.inputs
        if (item.year, item.key) == (2023, "standard_deduction")
    )
    assert remaining[(2023, "single", "standard_deduction")] == sheet_value
    assert (2023, "single", "state_exemption_credits") not in remaining
    assert remaining[(2023, "married_joint", "standard_deduction")] == Decimal("2")
    assert remaining[(2030, "single", "standard_deduction")] == Decimal("3")


async def test_apply_espp_lots_and_periods(db):
```

In `backend/tests/test_importer_service.py`, replace:

```python
    TaxInput,
)
from tests.workbook_builder import build_workbook, default_focal_rows, default_taxes_rows
```

with:

```python
    TaxInput,
    TaxStatusFigure,
)
from tests.workbook_builder import build_workbook, default_focal_rows, default_taxes_rows
```

In `backend/tests/test_importer_service.py`, replace:

```python
    # 34 ENTERED keys x 2 years: the nine computed totals are parsed and skipped
    # (2026-09-11 taxes spec §1.5).
    assert report.sheets["taxes"].entities["tax_inputs"].creates == 68
    assert report.sheets["portfolio"].entities["portfolio_value_history"].creates == 3
    assert await _count(db, Account) == 0
    assert await _count(db, Security) == 0
    assert await _count(db, TaxInput) == 0
```

with:

```python
    # 31 ENTERED keys x 2 years: the nine computed totals are parsed and skipped
    # (2026-09-11 taxes spec §1.5), and the three per-status figures are the years' Single
    # figures (2026-12-07 filing-status spec §13).
    assert report.sheets["taxes"].entities["tax_inputs"].creates == 62
    assert report.sheets["taxes"].entities["tax_status_figures"].creates == 6
    assert report.sheets["portfolio"].entities["portfolio_value_history"].creates == 3
    assert await _count(db, Account) == 0
    assert await _count(db, Security) == 0
    assert await _count(db, TaxInput) == 0
    assert await _count(db, TaxStatusFigure) == 0
```

In `backend/tests/test_importer_service.py`, replace:

```python
    assert taxes["tax_inputs"] == EntityCounts(creates=0, updates=0, skips=68, deletes=0)
```

with:

```python
    assert taxes["tax_inputs"] == EntityCounts(creates=0, updates=0, skips=62, deletes=0)
    assert taxes["tax_status_figures"] == EntityCounts(creates=0, updates=0, skips=6, deletes=0)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_importer_apply.py tests/test_importer_service.py -q -n 2`

Expected: `7 failed, 85 passed`. Five fail on the moved counts (`assert 68 == 62`, and the drift test's `EntityCounts(...68...)`). The routing test fails on `assert {} == {...}`: no figure was written. The sheet-wins test fails on `NoResultFound`: there is no 2023 figure to edit.

- [ ] **Step 3: Route the figures in `apply_taxes`**

In `backend/app/importer/apply.py`, replace:

```python
    TaxBracket,
    TaxInput,
    TaxInputDefinition,
    TaxYear,
)
from app.seed import seed_tax_definitions
```

with:

```python
    TaxBracket,
    TaxInput,
    TaxInputDefinition,
    TaxStatusFigure,
    TaxYear,
)
from app.seed import seed_tax_definitions
```

In `backend/app/importer/apply.py`, replace:

```python
from app.tax_keys import DERIVED_KEYS, PER_PERSON_KEYS, SINGLE
```

with:

```python
from app.tax_keys import DERIVED_KEYS, PER_PERSON_KEYS, SINGLE, STATUS_FIGURE_KEYS
```

In `backend/app/importer/apply.py`, replace:

```python
    year_counts = report.counts("tax_years")
    input_counts = report.counts("tax_inputs")
    bracket_counts = report.counts("tax_brackets")

    # The importer FKs tax_inputs.key -> tax_input_definitions; make sure the (insert-only)
    # seed has run so the Task 2 keys exist on older databases.
    await seed_tax_definitions(db)
    await db.flush()
    known_keys = set((await db.execute(select(TaxInputDefinition.key))).scalars().all())
    for item in parsed.inputs:
        if item.key not in known_keys:
```

with:

```python
    year_counts = report.counts("tax_years")
    input_counts = report.counts("tax_inputs")
    figure_counts = report.counts("tax_status_figures")
    bracket_counts = report.counts("tax_brackets")

    # The parser still emits the standard deduction and the two state figures under their
    # input keys (2026-12-07 filing-status spec §13). The workbook is a single filer's sheet,
    # so they are the years' SINGLE figures, split off here BEFORE the known-keys check,
    # which would reject them: they are not input definitions any more.
    figure_items = [item for item in parsed.inputs if item.key in STATUS_FIGURE_KEYS]
    input_items = [item for item in parsed.inputs if item.key not in STATUS_FIGURE_KEYS]

    # The importer FKs tax_inputs.key -> tax_input_definitions; make sure the (insert-only)
    # seed has run so the Task 2 keys exist on older databases.
    await seed_tax_definitions(db)
    await db.flush()
    known_keys = set((await db.execute(select(TaxInputDefinition.key))).scalars().all())
    for item in input_items:
        if item.key not in known_keys:
```

In `backend/app/importer/apply.py`, replace:

```python
        else:
            db.add(TaxYear(year=year))
            year_counts.creates += 1
            report.add_sample(f"tax_years[{year}]: created")
```

with:

```python
        else:
            # Single, explicitly: never the marriage-date default the editors' `_ensure_year`
            # applies. The workbook is a single filer's sheet and only ever writes Single
            # data (2026-12-07 filing-status spec §5).
            db.add(TaxYear(year=year, filing_status=SINGLE))
            year_counts.creates += 1
            report.add_sample(f"tax_years[{year}]: created")
```

In `backend/app/importer/apply.py`, replace:

```python
    sheet_input_keys = {item.key for item in parsed.inputs if item.key not in DERIVED_KEYS}
    incoming_input_keys: set[tuple[int, str, int | None]] = set()
    for item in parsed.inputs:
        if item.key in DERIVED_KEYS:
            continue
```

with:

```python
    sheet_input_keys = {item.key for item in input_items if item.key not in DERIVED_KEYS}
    incoming_input_keys: set[tuple[int, str, int | None]] = set()
    for item in input_items:
        if item.key in DERIVED_KEYS:
            continue
```

In `backend/app/importer/apply.py`, replace:

```python
        await db.delete(row)
        input_counts.deletes += 1
        report.add_sample(f"tax_inputs[{key[0]}/{key[1]}]: deleted (cell left sheet)")

    # SINGLE-status rows only, at every step: the married tables are dashboard-only data
```

with:

```python
        await db.delete(row)
        input_counts.deletes += 1
        report.add_sample(f"tax_inputs[{key[0]}/{key[1]}]: deleted (cell left sheet)")

    # The Single figures, with the inputs' sheet-wins posture (spec §13): upserted within
    # the imported years, and a figure whose cell left the sheet is deleted for that year.
    # Only the Single figures of the imported years are read, and only keys the sheet
    # carries in some year are swept: other statuses' figures and other years' are
    # dashboard-only data the workbook has no opinion about, as married bracket tables are.
    existing_figures = {
        (f.year, f.key): f
        for f in (
            await db.execute(
                select(TaxStatusFigure).where(
                    TaxStatusFigure.year.in_(imported_years),
                    TaxStatusFigure.filing_status == SINGLE,
                )
            )
        ).scalars()
    }
    sheet_figure_keys = {item.key for item in figure_items}
    incoming_figure_keys: set[tuple[int, str]] = set()
    for item in figure_items:
        key = (item.year, item.key)
        incoming_figure_keys.add(key)
        row = existing_figures.get(key)
        if row is None:
            db.add(
                TaxStatusFigure(
                    year=item.year, filing_status=SINGLE, key=item.key, value=item.value
                )
            )
            figure_counts.creates += 1
        else:
            _diff_update(
                row,
                {"value": item.value},
                figure_counts,
                report,
                f"tax_status_figures[{item.year}/{item.key}]",
            )
    for key, row in existing_figures.items():
        if key in incoming_figure_keys or key[1] not in sheet_figure_keys:
            continue
        await db.delete(row)
        figure_counts.deletes += 1
        report.add_sample(f"tax_status_figures[{key[0]}/{key[1]}]: deleted (cell left sheet)")

    # SINGLE-status rows only, at every step: the married tables are dashboard-only data
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_importer_apply.py tests/test_importer_service.py tests/test_importer_parsers.py tests/test_import_api.py -q -n 2`

Expected: `135 passed`.

- [ ] **Step 5: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 6: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/importer/apply.py backend/tests/test_importer_apply.py backend/tests/test_importer_service.py && git commit -m "feat(importer): the workbook's deduction figures land as Single figures" -m "apply_taxes routes standard_deduction, state_standard_deduction and state_exemption_credits to the imported years' Single tax_status_figures before its known-keys check, with the inputs' sheet-wins upsert and sweep, scoped to Single, the imported years and the keys the sheet carries. Imported years are created Single explicitly. 2026-12-07 filing-status spec 13." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 10: The API tests store the three figures as figures

Spec §15.1: "Existing API tests that PUT the three keys as inputs (`test_taxes_api`, `test_overview_api`) seed them as figures instead." `test_sandbox_purity` seeds the same fixture, so it moves too.

This task is test-only, and it runs before Task 11 takes the keys out of the input definitions, so that the swap can be watched on its own: every golden must stay byte-identical when the same values arrive through PUT /figures and the feed merge (Task 4) instead of as input rows. Engine-level tests that pass the keys in an input dict (`test_tax_service`, `test_tax_service_married`, `test_money_flow`) are unchanged (spec §15.1).

In `test_taxes_api.py`, `inputs_payload` drops the three keys. A new `figures_payload` carries the same values to the year's Single tab, and every test whose assertions read the deductions PUTs them right after its inputs. One of those tests flips its year to married filing jointly and then clones the Single tables into it. Its Single figures come across with the clone (Task 6), so its golden holds too. The tests that use `inputs_payload` without pricing the year (the inputs GET, the preview and the per-person and refusal tests) need nothing more.

**Files:**
- Test: `backend/tests/test_taxes_api.py`, `backend/tests/test_overview_api.py`, `backend/tests/test_sandbox_purity.py`

- [ ] **Step 1: Seed the figures through PUT /figures in `test_taxes_api.py`**

In `backend/tests/test_taxes_api.py`, replace:

```python
    SECTIONS,
    TAX_INPUT_DEFINITIONS,
    is_derived_key,
)
from tests.portfolio_factories import acct
from tests.test_tax_service import YEAR_BRACKETS, YEAR_INPUTS
```

with:

```python
    SECTIONS,
    STATUS_FIGURE_KEYS,
    TAX_INPUT_DEFINITIONS,
    is_derived_key,
)
from tests.portfolio_factories import acct
from tests.status_figures import put_figures
from tests.test_tax_service import YEAR_BRACKETS, YEAR_INPUTS
```

In `backend/tests/test_taxes_api.py`, replace:

```python
def inputs_payload(year: int) -> dict[str, str]:
    """The year's ENTERED cells — the nine computed totals are not in a PUT body since
    2026-09-11 (spec §1.5): nothing stores them and the route refuses them."""
    return {key: str(value) for key, value in YEAR_INPUTS[year].items() if not is_derived_key(key)}
```

with:

```python
def inputs_payload(year: int) -> dict[str, str]:
    """The year's ENTERED cells — the nine computed totals are not in a PUT body since
    2026-09-11 (spec §1.5): nothing stores them and the route refuses them. Nor are the
    three per-status figures since 2026-12-07: `figures_payload` carries them to PUT
    /figures, and the engine feed merges them back where these rows used to sit."""
    return {
        key: str(value)
        for key, value in YEAR_INPUTS[year].items()
        if not is_derived_key(key) and key not in STATUS_FIGURE_KEYS
    }


def figures_payload(year: int) -> dict[str, str]:
    """The year's three per-status figures, for its Single tab (2026-12-07 filing-status
    spec §6): the values the input rows held, so every golden is unchanged."""
    return {key: str(YEAR_INPUTS[year][key]) for key in STATUS_FIGURE_KEYS}
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    components on the way to the engine.
    """
    await put_inputs(auth_client, 2024, inputs_payload(2024))
```

with:

```python
    components on the way to the engine.
    """
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_figures(auth_client, 2024, figures_payload(2024))
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    client actually renders."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
```

with:

```python
    client actually renders."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_figures(auth_client, 2024, figures_payload(2024))
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    null rather than 0.000000. Its two headline canonical figures ride along."""
    await put_inputs(auth_client, 2026, inputs_payload(2026))
```

with:

```python
    null rather than 0.000000. Its two headline canonical figures ride along."""
    await put_inputs(auth_client, 2026, inputs_payload(2026))
    await put_figures(auth_client, 2026, figures_payload(2026))
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    wire, normalized despite Numeric(7,4) scale — and the summary still computes."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
```

with:

```python
    wire, normalized despite Numeric(7,4) scale — and the summary still computes."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_figures(auth_client, 2024, figures_payload(2024))
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    await put_inputs(auth_client, 2023, {"state_exemption_credits": "0.001"})
```

with:

```python
    # A per-status figure since 2026-12-07 (filing-status spec §6): the year's Single one.
    await put_figures(auth_client, 2023, {"state_exemption_credits": "0.001"})
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    await put_brackets(auth_client, 2023, brackets_payload(2023)["jurisdictions"])  # no inputs
    await put_inputs(auth_client, 2024, inputs_payload(2024))
```

with:

```python
    await put_brackets(auth_client, 2023, brackets_payload(2023)["jurisdictions"])  # no inputs
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_figures(auth_client, 2024, figures_payload(2024))
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    """The pinned 2024 column through the real editors — the what-if's baseline."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
```

with:

```python
    """The pinned 2024 column through the real editors — the what-if's baseline."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_figures(auth_client, 2024, figures_payload(2024))
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    """The additive keys, and nothing else: a single year still carries every section."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
```

with:

```python
    """The additive keys, and nothing else: a single year still carries every section."""
    await put_inputs(auth_client, 2024, inputs_payload(2024))
    await put_figures(auth_client, 2024, figures_payload(2024))
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    """End to end: flip to MFJ, get the call-to-action, clone, get numbers."""
    await put_inputs(auth_client, 2026, inputs_payload(2026))
```

with:

```python
    """End to end: flip to MFJ, get the call-to-action, clone, get numbers."""
    await put_inputs(auth_client, 2026, inputs_payload(2026))
    # Single figures: the clone below copies them into the empty MFJ tab (2026-12-07
    # filing-status spec §10.3), so the joint year prices exactly as the single one did.
    await put_figures(auth_client, 2026, figures_payload(2026))
```

- [ ] **Step 2: Seed the overview's standard deduction as a figure**

In `backend/tests/test_overview_api.py`, replace:

```python
    "hsa_contributions_employer": "300",
    "standard_deduction": "15000",
}
```

with:

```python
    "hsa_contributions_employer": "300",
}
# The standard deduction is a per-status figure since 2026-12-07 (filing-status spec §6), so
# it goes through PUT /figures for the year's Single tab rather than through the inputs.
FIGURES = {"standard_deduction": "15000"}
```

In `backend/tests/test_overview_api.py`, replace:

```python
    resp = await auth_client.put(f"{YEARS}/{year}/inputs", json={"values": INPUT_VALUES})
    assert resp.status_code == 200, resp.text
    resp = await auth_client.put(f"{YEARS}/{year}/brackets", json={"jurisdictions": BRACKET_TABLES})
```

with:

```python
    resp = await auth_client.put(f"{YEARS}/{year}/inputs", json={"values": INPUT_VALUES})
    assert resp.status_code == 200, resp.text
    resp = await auth_client.put(
        f"{YEARS}/{year}/figures", json={"filing_status": "single", "figures": FIGURES}
    )
    assert resp.status_code == 200, resp.text
    resp = await auth_client.put(f"{YEARS}/{year}/brackets", json={"jurisdictions": BRACKET_TABLES})
```

- [ ] **Step 3: Seed the sandbox year's figures as figures**

In `backend/tests/test_sandbox_purity.py`, replace:

```python
from app.tax_keys import is_derived_key
```

with:

```python
from app.tax_keys import STATUS_FIGURE_KEYS, is_derived_key
```

In `backend/tests/test_sandbox_purity.py`, replace:

```python
    # ENTERED cells only: the nine computed totals are refused by the PUT (taxes spec §1.5).
    inputs = {
        key: str(value) for key, value in YEAR_INPUTS[2024].items() if not is_derived_key(key)
    }
    resp = await auth_client.put("/api/v1/taxes/years/2024/inputs", json={"values": inputs})
    assert resp.status_code == 200, resp.text
```

with:

```python
    # ENTERED cells only: the nine computed totals are refused by the PUT (taxes spec §1.5),
    # and the three per-status figures go to the year's Single tab (filing-status spec §6).
    inputs = {
        key: str(value)
        for key, value in YEAR_INPUTS[2024].items()
        if not is_derived_key(key) and key not in STATUS_FIGURE_KEYS
    }
    resp = await auth_client.put("/api/v1/taxes/years/2024/inputs", json={"values": inputs})
    assert resp.status_code == 200, resp.text
    figures = {key: str(YEAR_INPUTS[2024][key]) for key in STATUS_FIGURE_KEYS}
    resp = await auth_client.put(
        "/api/v1/taxes/years/2024/figures", json={"filing_status": "single", "figures": figures}
    )
    assert resp.status_code == 200, resp.text
```

- [ ] **Step 4: Run the suites: every golden must hold**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_api.py tests/test_overview_api.py tests/test_sandbox_purity.py -q -n 2`

Expected: `174 passed`. A failure here means a golden moved when its figures arrived as figures instead of input rows. Stop and investigate the feed merge (Task 4); do not edit a golden.

- [ ] **Step 5: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 6: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/tests/test_taxes_api.py backend/tests/test_overview_api.py backend/tests/test_sandbox_purity.py && git commit -m "test(taxes): the API tests store the deduction figures through PUT /figures" -m "inputs_payload drops the three per-status keys and figures_payload carries the same values to the year's Single tab; the overview and sandbox seeds do the same. Every golden holds unchanged, which shows the engine feed's figure merge reproduces the old input rows. 2026-12-07 filing-status spec 15.1." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 11: The three keys leave the input definitions

Contract A.1: "The three tuples LEAVE `TAX_INPUT_DEFINITIONS`." With the feed (Task 4), the editor (Task 5), the clone (Task 6), the importer (Task 9) and the tests (Task 10) all reading and writing figures, nothing needs the definitions any more.

- The seed stops offering the three definitions. It is insert-only, so they do not come back on boot.
- The inputs PUT refuses the three keys as unknown, through the definition table it already asks.
- The Inputs payload stops listing them (spec §15.1, coordinator item 7).
- A What-if override of one gets the existing unknown-key 422 (spec §8.4, §19).
- `tax_service.ENGINE_INPUT_KEYS` keeps them, because the engine still reads them from its flat dict. Lane B owns that file, so this task leaves it alone. `test_engine_keys_are_defined_tax_keys` in `test_tax_service.py` is rewritten in place to say so (see Contract notes); the file's test count stays 82.
- The parser is unchanged. Its sequence test now says the standard deduction row is a figure.
- On a database that already exists, the definition rows are deleted by the migration (Task 12), never by the seed.

46 definitions become 43. Five count pins move.

**Files:**
- Modify: `backend/app/tax_keys.py` (three tuples removed from `TAX_INPUT_DEFINITIONS`)
- Test: `backend/tests/test_tax_figures_not_inputs.py` (new), `backend/tests/test_tax_keys.py`, `backend/tests/test_models_taxes.py`, `backend/tests/test_seed.py`, `backend/tests/test_taxes_api.py`, `backend/tests/test_importer_parsers.py`, `backend/tests/test_tax_service.py`

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_tax_figures_not_inputs.py`:

```python
"""The three per-status figures are not inputs any more (2026-12-07 filing-status spec §6,
§8.4, §9): the inputs PUT refuses them as unknown keys, the Inputs payload no longer lists
them, and a What-if can no longer override one. Invented figures."""

import pytest

from app.seed import seed_tax_definitions
from app.tax_keys import STATUS_FIGURE_KEYS
from tests.status_figures import (
    FLAT_TABLES,
    SINGLE_FIGURES,
    WHAT_IF,
    YEARS,
    put_brackets,
    put_figures,
    put_inputs,
)


@pytest.fixture
async def definitions(db):
    """tax_input_definitions rows: inputs FK to them, so they precede every PUT."""
    await seed_tax_definitions(db)
    await db.commit()


@pytest.mark.parametrize("key", STATUS_FIGURE_KEYS)
async def test_the_inputs_put_refuses_a_figure_key(auth_client, definitions, key):
    resp = await auth_client.put(f"{YEARS}/2025/inputs", json={"values": {key: "14000"}})
    assert resp.status_code == 422
    assert resp.json()["detail"] == f"unknown input key(s): [{key!r}]"
    # Refused before the first write: not even the year was created.
    assert (await auth_client.get(YEARS)).json() == []


async def test_the_inputs_payload_no_longer_lists_them(auth_client, definitions):
    await put_inputs(auth_client, 2025, {})
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    body = (await auth_client.get(f"{YEARS}/2025/inputs")).json()
    keys = {item["key"] for section in body["sections"] for item in section["items"]}
    assert keys
    assert not keys & set(STATUS_FIGURE_KEYS)


async def test_a_what_if_cannot_override_one(auth_client, definitions):
    """An old What-if URL that overrides one of the three gets the existing unknown-key
    sentence (spec §19); the panel shows it as a raw row the user can remove."""
    await put_inputs(auth_client, 2025, {"other_income_1099": "95000"})
    await put_figures(auth_client, 2025, SINGLE_FIGURES)
    await put_brackets(auth_client, 2025, FLAT_TABLES)
    resp = await auth_client.post(
        WHAT_IF, json={"year": 2025, "overrides": {"state_exemption_credits": "0"}}
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == "unknown input key(s): ['state_exemption_credits']"
```

In `backend/tests/test_tax_keys.py`, replace:

```python
    assert not set(STATUS_FIGURE_KEYS) & set(PER_PERSON_KEYS)
    assert not set(STATUS_FIGURE_KEYS) & set(DERIVED_KEYS)


def test_the_data_migration_deletes_exactly_the_nine_this_file_names():
```

with:

```python
    assert not set(STATUS_FIGURE_KEYS) & set(PER_PERSON_KEYS)
    assert not set(STATUS_FIGURE_KEYS) & set(DERIVED_KEYS)


def test_the_status_figures_left_the_input_definitions():
    """Stored per (year, filing status) since 2026-12-07 (spec §6), so they are not input
    definitions: the seed no longer offers them and the inputs PUT refuses them. 46
    definitions became 43."""
    assert not set(STATUS_FIGURE_KEYS) & _DEFINED
    assert len(TAX_INPUT_DEFINITIONS) == 43


def test_the_data_migration_deletes_exactly_the_nine_this_file_names():
```

In `backend/tests/test_models_taxes.py`, replace:

```python
async def test_definitions_constant_is_complete():
    assert len(TAX_INPUT_DEFINITIONS) == 46
```

with:

```python
async def test_definitions_constant_is_complete():
    # 46 until the three per-status figures left on 2026-12-07 (filing-status spec §6).
    assert len(TAX_INPUT_DEFINITIONS) == 43
```

In `backend/tests/test_models_taxes.py`, replace:

```python
    count = (await db.execute(select(func.count(TaxInputDefinition.key)))).scalar_one()
    assert count == 46
    # payload fidelity, not just count — a transposed tuple in tax_keys.py fits the columns
```

with:

```python
    count = (await db.execute(select(func.count(TaxInputDefinition.key)))).scalar_one()
    assert count == 43
    # payload fidelity, not just count — a transposed tuple in tax_keys.py fits the columns
```

In `backend/tests/test_models_taxes.py`, replace:

```python
    count = (await db.execute(select(func.count(TaxInputDefinition.key)))).scalar_one()
    assert count == 46


async def test_tax_input_value_keeps_four_decimal_places(db):
```

with:

```python
    count = (await db.execute(select(func.count(TaxInputDefinition.key)))).scalar_one()
    assert count == 43


async def test_tax_input_value_keeps_four_decimal_places(db):
```

In `backend/tests/test_seed.py`, replace:

```python
    assert len(rows) == len(TAX_INPUT_DEFINITIONS) == 46
```

with:

```python
    assert len(rows) == len(TAX_INPUT_DEFINITIONS) == 43
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    assert [section["section"] for section in body["sections"]] == list(SECTIONS)
    items = items_by_key(body)
    assert len(items) == len(TAX_INPUT_DEFINITIONS) == 46
```

with:

```python
    assert [section["section"] for section in body["sections"]] == list(SECTIONS)
    items = items_by_key(body)
    assert len(items) == len(TAX_INPUT_DEFINITIONS) == 43
```

In `backend/tests/test_taxes_api.py`, replace:

```python
    assert body["people"] == []
    items = items_by_key(body)
    assert len(items) == len(TAX_INPUT_DEFINITIONS) == 46
```

with:

```python
    assert body["people"] == []
    items = items_by_key(body)
    assert len(items) == len(TAX_INPUT_DEFINITIONS) == 43
```

In `backend/tests/test_importer_parsers.py`, replace:

```python
from app.tax_keys import TAX_INPUT_DEFINITIONS
```

with:

```python
from app.tax_keys import STATUS_FIGURE_KEYS, TAX_INPUT_DEFINITIONS
```

In `backend/tests/test_importer_parsers.py`, replace:

```python
    # The sheet block covers exactly the 41 original definitions: the 2 state keys from
    # Task 2 are parsed out of the STATE bracket section instead, and the 3 withholding
    # tracker keys (2026-08-26 spec §5.6, 2026-09-09 audit item 4c) are dashboard-only —
    # the workbook carries no column for them, so the parser must never expect them.
    non_sheet_keys = {"w2_fed_withholding", "w2_state_withholding", "w2_bonus_withholding"}
    assert sequence_keys == [
        key for key in definition_keys if not key.startswith("state_") and key not in non_sheet_keys
    ]
    assert len(sequence_keys) == 41
```

with:

```python
    # The sheet block covers 41 rows: every input definition except the 3 withholding
    # tracker keys (2026-08-26 spec §5.6, 2026-09-09 audit item 4c), which are dashboard-only
    # — the workbook carries no column for them, so the parser must never expect them — plus
    # the standard deduction. That row is a per-status figure since 2026-12-07, not an input
    # definition (filing-status spec §6): the importer routes it, and the two state figures
    # parsed out of the STATE bracket section, to the year's Single figures.
    non_sheet_keys = {"w2_fed_withholding", "w2_state_withholding", "w2_bonus_withholding"}
    assert [key for key in sequence_keys if key not in STATUS_FIGURE_KEYS] == [
        key for key in definition_keys if key not in non_sheet_keys
    ]
    assert [key for key in sequence_keys if key in STATUS_FIGURE_KEYS] == ["standard_deduction"]
    # ...in the row its definition sat in, right after the pre-tax vision row.
    assert sequence_keys[sequence_keys.index("pretax_vision") + 1] == "standard_deduction"
    assert len(sequence_keys) == 41
```

In `backend/tests/test_tax_service.py`, replace:

```python
from app.tax_keys import (
    DERIVED_KEYS,
    INPUT_UNITS,
    PER_PERSON_DERIVED_KEYS,
    TAX_INPUT_DEFINITIONS,
    TAX_INPUT_UNITS,
    unit_for,
)
```

with:

```python
from app.tax_keys import (
    DERIVED_KEYS,
    INPUT_UNITS,
    PER_PERSON_DERIVED_KEYS,
    STATUS_FIGURE_KEYS,
    TAX_INPUT_DEFINITIONS,
    TAX_INPUT_UNITS,
    unit_for,
)
```

In `backend/tests/test_tax_service.py`, replace:

```python
def test_engine_keys_are_defined_tax_keys():
    defined = [key for key, *_ in TAX_INPUT_DEFINITIONS]
    assert set(ENGINE_INPUT_KEYS) <= set(defined)
    assert list(ENGINE_INPUT_KEYS) == [key for key in defined if key in set(ENGINE_INPUT_KEYS)]
```

with:

```python
def test_engine_keys_are_defined_tax_keys():
    """Every key the engine reads is an input definition, in definition order, except the
    three per-status figures (2026-12-07 filing-status spec §6): the engine still reads them
    from its flat dict under the same keys, but they are stored per status and the feed
    merges them in, so they are not input definitions."""
    defined = [key for key, *_ in TAX_INPUT_DEFINITIONS]
    figures = set(STATUS_FIGURE_KEYS)
    assert figures <= set(ENGINE_INPUT_KEYS)
    assert not figures & set(defined)
    read = [key for key in ENGINE_INPUT_KEYS if key not in figures]
    assert set(read) <= set(defined)
    assert read == [key for key in defined if key in set(read)]
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_figures_not_inputs.py tests/test_tax_keys.py tests/test_models_taxes.py tests/test_seed.py tests/test_taxes_api.py tests/test_importer_parsers.py tests/test_tax_service.py -q -n 2`

Expected: `13 failed, 299 passed`. The thirteen are every test this task wrote or changed, failing because the three keys are still defined:
- the five in `test_tax_figures_not_inputs.py` (the three parametrized PUT refusals answer 200, the payload still lists the keys, the what-if still accepts the override);
- `test_tax_keys.py::test_the_status_figures_left_the_input_definitions`;
- `test_models_taxes.py::test_definitions_constant_is_complete` and `::test_seed_inserts_definitions` (46, not 43);
- `test_seed.py::test_seed_tax_definitions_inserts_all_and_is_insert_only` (46, not 43);
- `test_taxes_api.py::test_get_inputs_lists_every_definition_with_null_values` and `::test_inputs_payload_shape_is_unchanged_without_a_roster` (46 items, not 43);
- `test_importer_parsers.py::test_sheet_tax_sequence_matches_tax_keys` (the standard deduction is still a definition);
- `test_tax_service.py::test_engine_keys_are_defined_tax_keys` (the figures are still defined).

- [ ] **Step 3: Remove the three definitions**

In `backend/app/tax_keys.py`, replace:

```python
    ("pretax_vision", "Pre-tax: Vision", DEDUCTIONS, 70, False),
    ("standard_deduction", "Standard Deduction", DEDUCTIONS, 80, False),
    ("itemized_deduction", "Itemized Deduction", DEDUCTIONS, 90, True),
```

with:

```python
    ("pretax_vision", "Pre-tax: Vision", DEDUCTIONS, 70, False),
    # 80 was the standard deduction until 2026-12-07: a per-status figure now
    # (STATUS_FIGURE_KEYS below, the `tax_status_figures` table, filing-status spec §6).
    ("itemized_deduction", "Itemized Deduction", DEDUCTIONS, 90, True),
```

In `backend/app/tax_keys.py`, replace:

```python
    ("itemized_other", "Itemized: Other Items", DEDUCTIONS, 140, False),
    # CA state-engine data rows from the sheet's STATE INCOME TAX INFO block — per-year
    # values the Plan 5 engine needs; they are inputs, not brackets.
    ("state_standard_deduction", "State Standard Deduction", DEDUCTIONS, 150, False),
    ("state_exemption_credits", "State Exemption Credits", DEDUCTIONS, 160, False),
    ("ltcg_total", "Long Term Capital Gain/Loss", CAPITAL_GAINS, 10, True),
```

with:

```python
    ("itemized_other", "Itemized: Other Items", DEDUCTIONS, 140, False),
    # 150 and 160 were the CA state standard deduction and exemption credits, read from the
    # sheet's STATE INCOME TAX INFO block, until 2026-12-07: per-status figures now, like the
    # standard deduction. The three sort orders stay free, so the migration's downgrade can
    # put the definitions back where they were.
    ("ltcg_total", "Long Term Capital Gain/Loss", CAPITAL_GAINS, 10, True),
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_figures_not_inputs.py tests/test_tax_keys.py tests/test_models_taxes.py tests/test_seed.py tests/test_taxes_api.py tests/test_importer_parsers.py tests/test_tax_service.py -q -n 2`

Expected: `312 passed`.

- [ ] **Step 5: Run every suite that seeds the definitions**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_figures_feed.py tests/test_tax_figures_api.py tests/test_tax_figures_clone.py tests/test_tax_status_rules.py tests/test_tax_inputs_columns.py tests/test_importer_apply.py tests/test_importer_service.py tests/test_overview_api.py tests/test_sandbox_purity.py tests/test_withholding_api.py tests/test_withholding_cache.py tests/test_tax_reconciliation.py tests/test_tax_whatif.py tests/test_calendar_api.py tests/test_assistant_context.py tests/test_assistant_tools.py tests/test_money_flow.py tests/test_tax_service_married.py -q -n 2`

Expected: `481 passed`. These suites seed the definitions through `seed_tax_definitions` and PUT inputs; none of them may still send one of the three keys as an input (Tasks 4, 5, 8, 9 and 10 moved every such seed to PUT /figures or to the figures table).

- [ ] **Step 6: Lint**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 7: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/app/tax_keys.py backend/tests/test_tax_figures_not_inputs.py backend/tests/test_tax_keys.py backend/tests/test_models_taxes.py backend/tests/test_seed.py backend/tests/test_taxes_api.py backend/tests/test_importer_parsers.py backend/tests/test_tax_service.py && git commit -m "feat(taxes): the three per-status figures leave the input definitions" -m "standard_deduction, state_standard_deduction and state_exemption_credits are no longer TAX_INPUT_DEFINITIONS: the inputs PUT and the what-if refuse them as unknown keys and the Inputs payload no longer lists them. The engine still reads them under the same keys through the feed. 46 definitions become 43. 2026-12-07 filing-status spec 6." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 12: The migration moves the stored figures

Contract A.2 and spec §6.2. The test database is built by `create_all`, so every test so far has run on the new table without a migration. A deployed database needs one: it must create `tax_status_figures`, copy each year's three household input rows into it under that year's OWN stored status, then delete the rows and their three definitions.

- **Upgrade.** It refuses first, before it creates or changes anything, while a person-scoped row of the three keys exists. Neither the API nor the importer ever writes one, so such a row is a hand edit; the error names every row as `year/key/person N` so nothing is silently dropped. Then it creates the table, copies the rows (an `INSERT … SELECT` joined to `tax_years` on the year), deletes the input rows, then the definitions. `tax_inputs.key` references the definitions with `ON DELETE CASCADE`, so the inputs go first and the refusal must come before the definitions are deleted, or the cascade would drop a person's row without a word.
- **Downgrade.** It re-creates the three definitions with their original labels, section `deductions`, sort orders 80/150/160, `is_derived` false and `is_per_person` false (`ON CONFLICT (key) DO NOTHING`, the e26b9d70a4c1 precedent). It copies each year's figures for the year's own status back to household input rows, then drops the table. Figures stored under any other status are lost, and the count is logged. The copy-back is a plain `INSERT`, so a household row that somehow already holds one of the keys stops the downgrade with a unique violation instead of being overwritten.
- **The record.** Like b8e1c5f7a204, the migration spells its keys and definitions out instead of importing `app.tax_keys`: a migration is a record of what ran against a database on a day, and the definitions no longer exist in the code after Task 11. The test file pins the copy against `STATUS_FIGURE_KEYS`.
- **The test.** The migration's data steps are module-level functions that take a connection, so the tests drive them on the test session's own connection (`db.run_sync`). The final task runs the whole file through alembic, up, down and up again, on a scratch database.

`start.sh` runs `alembic upgrade head` before `python -m app.seed`, and the seed no longer offers the three definitions (Task 11), so nothing brings them back after the upgrade.

**Files:**
- Create: `backend/alembic/versions/20261207_0100_f12026120701_tax_status_figures.py`
- Test: `backend/tests/test_tax_status_figures_migration.py` (new)

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_tax_status_figures_migration.py`:

```python
"""The f12026120701 migration (2026-12-07 filing-status spec §6.2): the three per-status
figures move from household `tax_inputs` rows to `tax_status_figures` under each year's OWN
status, and back. The test database is create_all-built (the new table exists and the three
definitions do not), so these tests drive the migration's data steps on the session's own
connection; the batch's final task runs the file itself through alembic on a scratch
database. Invented figures only."""

import importlib.util
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import delete, select

from app.models import Person, TaxInput, TaxInputDefinition, TaxStatusFigure, TaxYear
from app.seed import seed_tax_definitions
from app.tax_keys import DEDUCTIONS, STATUS_FIGURE_KEYS, TAX_INPUT_DEFINITIONS
from tests.status_figures import FLAT_TABLES, JOINT_FIGURES, SINGLE_FIGURES, put_brackets

SUMMARY = "/api/v1/taxes/summary"
MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "20261207_0100_f12026120701_tax_status_figures.py"
)


def _migration():
    """The migration module, loaded from its file as test_tax_keys loads b8e1c5f7a204."""
    spec = importlib.util.spec_from_file_location("_tax_status_figures_migration", MIGRATION)
    assert spec is not None and spec.loader is not None, MIGRATION
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


async def _run(db, step):
    """One of the migration's data steps, on the session's own connection."""
    return await db.run_sync(lambda session: step(session.connection()))


async def _upgrade_data(db, migration) -> int:
    """upgrade()'s data steps in upgrade()'s order: the refusal, then the copy."""
    await _run(db, migration._refuse_person_scoped_rows)
    moved = await _run(db, migration._copy_figures_up)
    await db.commit()
    return moved


async def _legacy_definitions(db) -> None:
    """The definitions as a database from before this batch holds them: today's seed plus
    the three the migration removes, from the migration's own record of them."""
    await seed_tax_definitions(db)
    migration = _migration()
    db.add_all(
        TaxInputDefinition(
            key=key,
            label=label,
            section=migration._SECTION,
            sort_order=sort_order,
            is_derived=False,
            is_per_person=False,
        )
        for key, label, sort_order in migration._DEFINITIONS
    )
    await db.commit()


async def _legacy_year(db, year: int, status: str, figures: dict[str, str]) -> None:
    """A year as it stood before this batch: 95,000 of 1099 income and its figures, all
    household input rows."""
    db.add(TaxYear(year=year, filing_status=status))
    await db.flush()
    values = {"other_income_1099": "95000", **figures}
    db.add_all(TaxInput(year=year, key=key, value=Decimal(value)) for key, value in values.items())
    await db.commit()


def _figure(year: int, status: str, key: str, value: str) -> TaxStatusFigure:
    return TaxStatusFigure(year=year, filing_status=status, key=key, value=Decimal(value))


async def _figures(db) -> dict[tuple[int, str, str], Decimal]:
    columns = (TaxStatusFigure.year, TaxStatusFigure.filing_status, TaxStatusFigure.key)
    rows = await db.execute(select(*columns, TaxStatusFigure.value))
    return {(year, status, key): value for year, status, key, value in rows}


async def _inputs(db) -> dict[tuple[int, str, int | None], Decimal]:
    columns = (TaxInput.year, TaxInput.key, TaxInput.person_id)
    rows = await db.execute(select(*columns, TaxInput.value))
    return {(year, key, person_id): value for year, key, person_id, value in rows}


def test_the_migration_records_the_three_definitions_it_removes():
    """Spelled out, not imported (a migration is a record of what ran, the b8e1c5f7a204
    precedent), so pinned here: the keys are the figures the app now stores per status, the
    rows are the definitions as they were seeded, and their old sort orders are still free
    for the downgrade to put them back."""
    migration = _migration()
    assert (migration.revision, migration.down_revision) == ("f12026120701", "f12026120601")
    assert migration._FIGURE_KEYS == STATUS_FIGURE_KEYS
    assert migration._SECTION == DEDUCTIONS
    assert migration._DEFINITIONS == (
        ("standard_deduction", "Standard Deduction", 80),
        ("state_standard_deduction", "State Standard Deduction", 150),
        ("state_exemption_credits", "State Exemption Credits", 160),
    )
    taken = {
        order for _key, _label, section, order, _ in TAX_INPUT_DEFINITIONS if section == DEDUCTIONS
    }
    assert not taken & {order for _key, _label, order in migration._DEFINITIONS}


async def test_the_upgrade_moves_each_years_rows_to_its_own_status(db):
    migration = _migration()
    await _legacy_definitions(db)
    figures_2024 = {"standard_deduction": "14000", "state_exemption_credits": "100"}
    await _legacy_year(db, 2024, "single", figures_2024)
    await _legacy_year(db, 2025, "married_joint", {"standard_deduction": "28000"})

    assert await _upgrade_data(db, migration) == 3

    assert await _figures(db) == {
        (2024, "single", "standard_deduction"): Decimal("14000"),
        (2024, "single", "state_exemption_credits"): Decimal("100"),
        (2025, "married_joint", "standard_deduction"): Decimal("28000"),
    }
    # The three keys left the inputs and every other row stayed.
    assert await _inputs(db) == {
        (2024, "other_income_1099", None): Decimal("95000"),
        (2025, "other_income_1099", None): Decimal("95000"),
    }
    # Their definitions went after them; the others stayed.
    defined = set((await db.execute(select(TaxInputDefinition.key))).scalars())
    assert not defined & set(STATUS_FIGURE_KEYS)
    assert "other_income_1099" in defined


async def test_the_upgrade_refuses_a_person_scoped_row_and_names_it(db):
    """Neither the API nor the importer stores these keys for a person, so such a row is a
    hand edit: the upgrade stops and names it rather than drop it (spec §6.2)."""
    migration = _migration()
    await _legacy_definitions(db)
    await _legacy_year(db, 2024, "single", {"standard_deduction": "14000"})
    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.flush()
    db.add(TaxInput(year=2024, key="standard_deduction", person_id=me.id, value=Decimal("1")))
    await db.commit()

    with pytest.raises(RuntimeError, match=f"2024/standard_deduction/person {me.id}"):
        await _upgrade_data(db, migration)

    # It stopped before the copy: nothing moved and every row is where it was.
    assert await _figures(db) == {}
    assert len(await _inputs(db)) == 3


async def test_the_downgrade_restores_the_own_status_figures_and_counts_the_rest(db):
    """Each year's figures for its OWN status become household inputs again, under their
    old definitions. One stored under another status has nowhere to go, and the count of
    those is what the downgrade logs (spec §6.2)."""
    migration = _migration()
    await seed_tax_definitions(db)
    db.add_all(
        [
            TaxYear(year=2024, filing_status="single"),
            TaxYear(year=2025, filing_status="married_joint"),
        ]
    )
    await db.flush()
    db.add_all(
        [
            _figure(2024, "single", "standard_deduction", "14000"),
            _figure(2024, "married_joint", "standard_deduction", "28000"),
            _figure(2025, "married_joint", "state_exemption_credits", "200"),
        ]
    )
    await db.commit()

    assert await _run(db, migration._move_figures_down) == (2, 1)
    await db.commit()

    assert await _inputs(db) == {
        (2024, "standard_deduction", None): Decimal("14000"),
        (2025, "state_exemption_credits", None): Decimal("200"),
    }
    restored = await db.execute(
        select(
            TaxInputDefinition.key,
            TaxInputDefinition.label,
            TaxInputDefinition.section,
            TaxInputDefinition.sort_order,
            TaxInputDefinition.is_derived,
            TaxInputDefinition.is_per_person,
        )
        .where(TaxInputDefinition.key.in_(STATUS_FIGURE_KEYS))
        .order_by(TaxInputDefinition.sort_order)
    )
    assert [tuple(row) for row in restored] == [
        ("standard_deduction", "Standard Deduction", "deductions", 80, False, False),
        ("state_standard_deduction", "State Standard Deduction", "deductions", 150, False, False),
        ("state_exemption_credits", "State Exemption Credits", "deductions", 160, False, False),
    ]


async def test_a_round_trip_prices_every_year_as_before(auth_client, db):
    """Upgrade, downgrade, upgrade: every figure comes back to the same year, status and
    value, so the trend feed prices every year exactly as the first upgrade left it."""
    migration = _migration()
    await _legacy_definitions(db)
    await _legacy_year(db, 2024, "single", SINGLE_FIGURES)
    await _legacy_year(db, 2025, "married_joint", JOINT_FIGURES)
    await put_brackets(auth_client, 2024, FLAT_TABLES)
    await put_brackets(auth_client, 2025, FLAT_TABLES, status="married_joint")

    assert await _upgrade_data(db, migration) == 6
    figures = await _figures(db)
    before = (await auth_client.get(SUMMARY)).json()
    # Each year priced its own status' standard deduction: 95,000 less 14,000, less 28,000.
    taxable = [year["federal"]["taxable_income"] for year in before["years"]]
    assert taxable == ["81000.00", "67000.00"]

    assert await _run(db, migration._move_figures_down) == (6, 0)
    await db.execute(delete(TaxStatusFigure))  # what dropping the table does to its rows
    await db.commit()
    assert await _upgrade_data(db, migration) == 6

    assert await _figures(db) == figures
    assert (await auth_client.get(SUMMARY)).json() == before
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_status_figures_migration.py -q`

Expected: `5 failed`, every one on `FileNotFoundError: [Errno 2] No such file or directory: '…20261207_0100_f12026120701_tax_status_figures.py'`.

- [ ] **Step 3: Write the migration**

Create `backend/alembic/versions/20261207_0100_f12026120701_tax_status_figures.py`:

```python
"""per-status tax figures

The standard deduction, the CA standard deduction and the CA exemption credits are published
PER FILING STATUS (the joint figures are normally twice Single's), so a year priced under
three statuses needs three of each (2026-12-07 filing-status spec §6). Until now each was a
household `tax_inputs` row, which can only ever hold one status' figure. They move to the new
`tax_status_figures` table, one row per (year, filing status, key); the engine still reads
them under the same keys, merged in by the feed.

upgrade() copies each year's three household rows to that year's OWN stored status, then
deletes the rows, then their three definitions (`tax_inputs.key` references the definitions,
so the inputs go first). It REFUSES, before it changes anything, while a person-scoped row of
the three keys exists: neither the API nor the importer ever writes one, so such a row is a
hand edit, and it is named rather than silently dropped.

downgrade() re-creates the three definitions where they were and copies each year's figures
for its own status back to household inputs, then drops the table. Figures stored under any
other status are LOST and their count is logged: the documented-lossy posture earlier
migrations took.

Revision ID: f12026120701
Revises: f12026120601
Create Date: 2026-12-07 01:00:00.000000

"""

import logging
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# Alembic's own logger, as in b8e1c5f7a204: the counts land where the operator is watching.
logger = logging.getLogger("alembic.runtime.migration")

# revision identifiers, used by Alembic.
revision: str = "f12026120701"
down_revision: str | Sequence[str] | None = "f12026120601"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Spelled out rather than imported from app.tax_keys: a migration is a record of what ran
# against a database on a day (the b8e1c5f7a204 precedent), and the definitions below no
# longer exist in the code. They are the three exactly as app/tax_keys.py seeded them before
# 2026-12-07, so the downgrade restores them as they were.
_SECTION = "deductions"
_DEFINITIONS = (
    ("standard_deduction", "Standard Deduction", 80),
    ("state_standard_deduction", "State Standard Deduction", 150),
    ("state_exemption_credits", "State Exemption Credits", 160),
)
_FIGURE_KEYS = tuple(key for key, _label, _sort_order in _DEFINITIONS)


def _keys() -> sa.BindParameter:
    return sa.bindparam("keys", value=_FIGURE_KEYS, expanding=True)


def _refuse_person_scoped_rows(bind: sa.Connection) -> None:
    """Stop before anything changes while one of the three keys is stored for a person."""
    rows = bind.execute(
        sa.text(
            "SELECT year, key, person_id FROM tax_inputs "
            "WHERE key IN :keys AND person_id IS NOT NULL "
            "ORDER BY year, key, person_id"
        ).bindparams(_keys())
    ).all()
    if rows:
        named = ", ".join(f"{year}/{key}/person {person_id}" for year, key, person_id in rows)
        raise RuntimeError(
            "the per-status figures are household figures, but these tax_inputs rows belong "
            f"to a person: {named}. Delete them or make them household rows, then upgrade."
        )


def _copy_figures_up(bind: sa.Connection) -> int:
    """Each year's household rows of the three keys become figures of the year's own
    status; then the rows go, then their definitions. Returns the number of figures."""
    moved = bind.execute(
        sa.text(
            "INSERT INTO tax_status_figures (year, filing_status, key, value) "
            "SELECT i.year, y.filing_status, i.key, i.value "
            "FROM tax_inputs i JOIN tax_years y ON y.year = i.year "
            "WHERE i.key IN :keys AND i.person_id IS NULL"
        ).bindparams(_keys())
    ).rowcount
    bind.execute(sa.text("DELETE FROM tax_inputs WHERE key IN :keys").bindparams(_keys()))
    bind.execute(
        sa.text("DELETE FROM tax_input_definitions WHERE key IN :keys").bindparams(_keys())
    )
    return moved


def _move_figures_down(bind: sa.Connection) -> tuple[int, int]:
    """The three definitions come back where they were, and each year's figures for its OWN
    status become household rows again. Returns (restored, lost): a figure stored under any
    other status has nowhere to go."""
    for key, label, sort_order in _DEFINITIONS:
        bind.execute(
            sa.text(
                "INSERT INTO tax_input_definitions "
                "(key, label, section, sort_order, is_derived, is_per_person) "
                "VALUES (:key, :label, :section, :sort_order, FALSE, FALSE) "
                "ON CONFLICT (key) DO NOTHING"
            ),
            {"key": key, "label": label, "section": _SECTION, "sort_order": sort_order},
        )
    # A plain INSERT: a household row that already holds one of the keys stops the downgrade
    # with a unique violation rather than being overwritten.
    restored = bind.execute(
        sa.text(
            "INSERT INTO tax_inputs (year, key, value, person_id) "
            "SELECT f.year, f.key, f.value, NULL FROM tax_status_figures f "
            "JOIN tax_years y ON y.year = f.year AND y.filing_status = f.filing_status"
        )
    ).rowcount
    stored = bind.execute(sa.text("SELECT count(*) FROM tax_status_figures")).scalar_one()
    return restored, stored - restored


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()
    _refuse_person_scoped_rows(bind)
    op.create_table(
        "tax_status_figures",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("filing_status", sa.String(length=20), nullable=False),
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("value", sa.Numeric(precision=14, scale=4), nullable=False),
        sa.ForeignKeyConstraint(
            ["year"],
            ["tax_years.year"],
            name=op.f("fk_tax_status_figures_year_tax_years"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_tax_status_figures")),
        sa.UniqueConstraint(
            "year", "filing_status", "key", name=op.f("uq_tax_status_figures_year_status_key")
        ),
    )
    moved = _copy_figures_up(bind)
    logger.info("tax status figures: moved %s input rows to their year's own status", moved)


def downgrade() -> None:
    """Downgrade schema.

    Lossy by design (spec §6.2): only each year's own-status figures have a household input
    row to go back to. The count of the others is logged before the table goes.
    """
    restored, lost = _move_figures_down(op.get_bind())
    logger.info(
        "tax status figures: restored %s as household inputs; %s under another filing "
        "status were lost",
        restored,
        lost,
    )
    op.drop_table("tax_status_figures")
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest tests/test_tax_status_figures_migration.py tests/test_tax_keys.py -q`

Expected: `15 passed` (the five migration tests and `test_tax_keys.py`, whose b8e1c5f7a204 pin loads a migration the same way).

- [ ] **Step 5: Lint, the migration included**

The repo's lint commands name `app tests`; the migration is checked by name as well.

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests alembic/versions/20261207_0100_f12026120701_tax_status_figures.py && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests alembic/versions/20261207_0100_f12026120701_tax_status_figures.py`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 6: Commit**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git add backend/alembic/versions/20261207_0100_f12026120701_tax_status_figures.py backend/tests/test_tax_status_figures_migration.py && git commit -m "feat(taxes): migrate the per-status figures into tax_status_figures" -m "upgrade refuses while a person-scoped row of the three keys exists, creates the table, copies each year's household rows to the year's own stored status, then deletes the rows and their definitions. downgrade restores the definitions and the own-status figures as household inputs, logs how many other-status figures are lost, and drops the table. 2026-12-07 filing-status spec 6.2." -m "Co-Authored-By: Claude <noreply@anthropic.com>"`

### Task 13: Verify the lane

Nothing new is written here. The whole suite runs once, lint runs over everything lane A touched, the migration runs up, down and up again through alembic on a scratch database, and an audit confirms the contract's names exist, lane B's file is untouched and the removed names are gone. If any step disagrees with its expected output, stop and fix the task that owns it; do not edit an expectation to match.

**Files:** none changed.

- [ ] **Step 1: Run the whole backend suite**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && FINANCE_TEST_DB=finance_test_filing_be C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m pytest -q -n 2`

Expected: `3310 passed, 4 skipped`, in about three minutes. The four skips are pre-existing. Some runs of identical code also report `2 warnings` and others none; that comes and goes between runs and is not a failure.

- [ ] **Step 2: Lint everything, the migration included**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff check app tests alembic/versions/20261207_0100_f12026120701_tax_status_figures.py && C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m ruff format --check app tests alembic/versions/20261207_0100_f12026120701_tax_status_figures.py`

Expected: `All checks passed!` and no file listed as `Would reformat`.

- [ ] **Step 3: Build a scratch database at the previous head**

The local Postgres container is `finance-dashboard-db-1` on `127.0.0.1:5433`. `finance_alembic_filing` is a throwaway database, never the dev or test one. `app.config` reads `DATABASE_URL`, and `alembic/env.py` takes its URL from there.

Run: `docker exec finance-dashboard-db-1 psql -U finance -d finance -c "DROP DATABASE IF EXISTS finance_alembic_filing" -c "CREATE DATABASE finance_alembic_filing"`

Expected: `DROP DATABASE` and `CREATE DATABASE` (a `NOTICE` that the database does not exist is fine).

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && DATABASE_URL=postgresql+asyncpg://finance:finance@127.0.0.1:5433/finance_alembic_filing C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m alembic upgrade f12026120601`

Expected: the output ends with the message `Running upgrade f12026092901 -> f12026120601, Comp reviews hold their statement; …`, which runs onto a second line (that revision's docstring opens with a two-line paragraph).

- [ ] **Step 4: Seed the shape a database has before this batch**

Two years with invented figures: 2024 single, with a standard deduction and a state standard deduction; 2025 married filing jointly, with a standard deduction and exemption credits; and one ordinary input that must stay where it is. The definitions are inserted by hand because the app's seed never ran on this database.

Run (from Git Bash):

```bash
docker exec -i finance-dashboard-db-1 psql -U finance -d finance_alembic_filing -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO tax_input_definitions (key, label, section, sort_order, is_derived, is_per_person) VALUES
  ('other_income_1099', 'Other Income (e.g. 1099 MISC)', 'ordinary_income', 220, FALSE, FALSE),
  ('standard_deduction', 'Standard Deduction', 'deductions', 80, FALSE, FALSE),
  ('state_standard_deduction', 'State Standard Deduction', 'deductions', 150, FALSE, FALSE),
  ('state_exemption_credits', 'State Exemption Credits', 'deductions', 160, FALSE, FALSE);
INSERT INTO tax_years (year, filing_status) VALUES (2024, 'single'), (2025, 'married_joint');
INSERT INTO tax_inputs (year, key, value) VALUES
  (2024, 'other_income_1099', 95000),
  (2024, 'standard_deduction', 14000),
  (2024, 'state_standard_deduction', 5000),
  (2025, 'standard_deduction', 28000),
  (2025, 'state_exemption_credits', 200);
SQL
```

Expected: `INSERT 0 4`, `INSERT 0 2`, `INSERT 0 5`.

- [ ] **Step 5: Upgrade to head**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && DATABASE_URL=postgresql+asyncpg://finance:finance@127.0.0.1:5433/finance_alembic_filing C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m alembic upgrade head`

Expected, as the last two lines:

```
INFO  [alembic.runtime.migration] Running upgrade f12026120601 -> f12026120701, per-status tax figures
INFO  [alembic.runtime.migration] tax status figures: moved 4 input rows to their year's own status
```

- [ ] **Step 6: The model and the migrated schema agree**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && DATABASE_URL=postgresql+asyncpg://finance:finance@127.0.0.1:5433/finance_alembic_filing C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m alembic check`

Expected: the last line reads `No new upgrade operations detected.` The `INFO [alembic.ddl.postgresql] Detected sequence named … assuming SERIAL and omitting` lines before it are normal, one per table with a serial id, `tax_status_figures` among them.

- [ ] **Step 7: Each figure landed under its year's own status**

Run: `docker exec finance-dashboard-db-1 psql -U finance -d finance_alembic_filing -c "SELECT year, filing_status, key, value FROM tax_status_figures ORDER BY year, key" -c "SELECT year, key, person_id, value FROM tax_inputs ORDER BY year, key" -c "SELECT key FROM tax_input_definitions WHERE key IN ('standard_deduction', 'state_standard_deduction', 'state_exemption_credits')"`

Expected:

```
 year | filing_status |           key            |   value
------+---------------+--------------------------+------------
 2024 | single        | standard_deduction       | 14000.0000
 2024 | single        | state_standard_deduction |  5000.0000
 2025 | married_joint | standard_deduction       | 28000.0000
 2025 | married_joint | state_exemption_credits  |   200.0000
(4 rows)

 year |        key        | person_id |   value
------+-------------------+-----------+------------
 2024 | other_income_1099 |           | 95000.0000
(1 row)

 key
-----
(0 rows)
```

- [ ] **Step 8: Downgrade, with one figure that has nowhere to go**

A Single figure for 2025, a married-joint year, is the kind the downgrade must count as lost.

Run: `docker exec finance-dashboard-db-1 psql -U finance -d finance_alembic_filing -c "INSERT INTO tax_status_figures (year, filing_status, key, value) VALUES (2025, 'single', 'standard_deduction', 14000)"`

Expected: `INSERT 0 1`.

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && DATABASE_URL=postgresql+asyncpg://finance:finance@127.0.0.1:5433/finance_alembic_filing C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m alembic downgrade f12026120601`

Expected, as the last two lines:

```
INFO  [alembic.runtime.migration] Running downgrade f12026120701 -> f12026120601, per-status tax figures
INFO  [alembic.runtime.migration] tax status figures: restored 4 as household inputs; 1 under another filing status were lost
```

Run: `docker exec finance-dashboard-db-1 psql -U finance -d finance_alembic_filing -c "SELECT year, key, person_id, value FROM tax_inputs ORDER BY year, key" -c "SELECT key, label, section, sort_order, is_derived, is_per_person FROM tax_input_definitions WHERE key IN ('standard_deduction', 'state_standard_deduction', 'state_exemption_credits') ORDER BY sort_order" -c "SELECT to_regclass('tax_status_figures') IS NULL AS table_gone"`

Expected:

```
 year |           key            | person_id |   value
------+--------------------------+-----------+------------
 2024 | other_income_1099        |           | 95000.0000
 2024 | standard_deduction       |           | 14000.0000
 2024 | state_standard_deduction |           |  5000.0000
 2025 | standard_deduction       |           | 28000.0000
 2025 | state_exemption_credits  |           |   200.0000
(5 rows)

           key            |          label           |  section   | sort_order | is_derived | is_per_person
--------------------------+--------------------------+------------+------------+------------+---------------
 standard_deduction       | Standard Deduction       | deductions |         80 | f          | f
 state_standard_deduction | State Standard Deduction | deductions |        150 | f          | f
 state_exemption_credits  | State Exemption Credits  | deductions |        160 | f          | f
(3 rows)

 table_gone
------------
 t
(1 row)
```

- [ ] **Step 9: Upgrade again**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && DATABASE_URL=postgresql+asyncpg://finance:finance@127.0.0.1:5433/finance_alembic_filing C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m alembic upgrade head`

Expected, as the last line: `INFO  [alembic.runtime.migration] tax status figures: moved 4 input rows to their year's own status`.

- [ ] **Step 10: The upgrade refuses a person-scoped row and changes nothing**

Go back down, give the primary person (migration f3a91c7e2b45 seeded them as person 1) a row of one of the keys, and upgrade.

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && DATABASE_URL=postgresql+asyncpg://finance:finance@127.0.0.1:5433/finance_alembic_filing C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m alembic downgrade f12026120601`

Expected, as the last line: `INFO  [alembic.runtime.migration] tax status figures: restored 4 as household inputs; 0 under another filing status were lost`.

Run: `docker exec finance-dashboard-db-1 psql -U finance -d finance_alembic_filing -c "INSERT INTO tax_inputs (year, key, person_id, value) SELECT 2024, 'standard_deduction', id, 1 FROM people WHERE is_primary"`

Expected: `INSERT 0 1`.

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend/backend && DATABASE_URL=postgresql+asyncpg://finance:finance@127.0.0.1:5433/finance_alembic_filing C:/Users/edyli/personal-finance-dashboard/backend/.venv/Scripts/python.exe -m alembic upgrade head`

Expected: a non-zero exit whose traceback ends with:

```
RuntimeError: the per-status figures are household figures, but these tax_inputs rows belong to a person: 2024/standard_deduction/person 1. Delete them or make them household rows, then upgrade.
```

Run: `docker exec finance-dashboard-db-1 psql -U finance -d finance_alembic_filing -c "SELECT version_num FROM alembic_version" -c "SELECT to_regclass('tax_status_figures') IS NULL AS table_gone" -c "SELECT count(*) FROM tax_inputs WHERE key = 'standard_deduction'"`

Expected: `f12026120601`, `t`, and `3` (the two household rows and the person's): the refused upgrade left the database exactly as it found it.

- [ ] **Step 11: Drop the scratch database**

Run: `docker exec finance-dashboard-db-1 psql -U finance -d finance -c "DROP DATABASE finance_alembic_filing"`

Expected: `DROP DATABASE`.

- [ ] **Step 12: Audit the contract**

The twelve names lane B builds on (coordinator ruling, contract A) exist, each defined once.

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git grep -n -E "^STATUS_FIGURE_KEYS|^async def _figures_by_status|^async def _married_for_year|^def _engine_feed_from_rows|^def _input_views|^async def _status_figures|^def _input_people|^async def read_marriage_date|^def married_at_year_end|^class TaxStatusFigure|\"/years/\{year\}/figures\"|^    figures: dict\[str, Decimal\] = " -- backend/app`

Expected: exactly twelve lines, in this order (line numbers may differ by a few):

```
backend/app/api/taxes.py:…:    figures: dict[str, Decimal] = dataclass_field(default_factory=dict)
backend/app/api/taxes.py:…:async def _married_for_year(
backend/app/api/taxes.py:…:def _input_people(people: list[Person], married: bool) -> list[Person]:
backend/app/api/taxes.py:…:def _input_views(
backend/app/api/taxes.py:…:async def _status_figures(db: AsyncSession, year: int, filing_status: str) -> dict[str, Decimal]:
backend/app/api/taxes.py:…:async def _figures_by_status(db: AsyncSession, year: int) -> dict[str, dict[str, Decimal]]:
backend/app/api/taxes.py:…:def _engine_feed_from_rows(
backend/app/api/taxes.py:…:@router.put("/years/{year}/figures", response_model=BracketsOut)
backend/app/models/taxes.py:…:class TaxStatusFigure(Base):
backend/app/services/filing_status.py:…:def married_at_year_end(
backend/app/services/people.py:…:async def read_marriage_date(db: AsyncSession) -> date | None:
backend/app/tax_keys.py:…:STATUS_FIGURE_KEYS: tuple[str, ...] = (
```

Lane B owns the engine (`salt_cap`, `compute_breakdown`, `TaxBreakdown`, `ENGINE_INPUT_KEYS`), so lane A leaves its file alone.

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git diff --stat main...HEAD -- backend/app/services/tax_service.py`

Expected: no output.

The names this lane retired are gone everywhere (`-w`, so `test_read_marriage_date_…` does not match).

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git grep -n -w -E "CARRY_FORWARD_KEYS|CARRY_FORWARD_SOURCE|_read_marriage_date|_carried_forward" -- backend`

Expected: no output.

- [ ] **Step 13: The tree is clean**

Run: `cd C:/Users/edyli/personal-finance-dashboard/.worktrees/filing-backend && git status --short`

Expected: no output. Every task committed its own work, so there is nothing to commit here. Lane B continues on this branch in this worktree.
## Self-review

### Spec coverage (lane A's share)

| Spec | Requirement | Where |
|---|---|---|
| §4 | One helper for "married on Dec 31", both bases | Task 1 (`married_at_year_end`), Task 2 (`read_marriage_date`), Task 5 (`_married_for_year`) |
| §4 | Its callers: status options, PATCH, `_ensure_year`, Inputs and preview columns, Tax tables tabs | Tasks 7, 8, 5 (the comparison is lane B's) |
| §5 | `available` / `unavailable_reason` per option; `married_at_year_end` / `married_basis` on the payload; the exact sentences | Tasks 1 and 7 |
| §5 | PATCH refuses with 422 and the same sentence; no GET rejects stored data | Task 7 (`test_the_patch_refuses_a_status_the_date_rules_out`, `test_a_stored_status_the_date_rules_out_still_renders`) |
| §5 | `_ensure_year` defaults; the importer keeps creating Single years | Task 7; Task 9 (explicit `SINGLE`) |
| §6.1 | Table, unique key, model beside `TaxBracket`, keys and labels | Task 3 |
| §6.2 | Upgrade (refusal, copy to the year's own status, rows then definitions), downgrade (definitions at 80/150/160, own-status copy-back, lost count logged), seed | Task 12; Task 11 (seed) |
| §6.3 | `EXPORTED_TABLES` after `tax_years` | Task 3 |
| §8.1–§8.3 | Own-status figures merged where the rows sat; `EngineFeed.figures`; only stored figures | Task 4 |
| §8.4 | What-if refuses the three keys with the unknown-key 422 | Task 11 |
| §9 | Columns by the Dec 31 rule; the three rows leave the payload; the chips leave | Tasks 8 and 11 (the pointer line is lane C's) |
| §10.1 | `BracketsOut.married_at_year_end` | Task 5 (the tabs are lane C's) |
| §10.2 | The card (`figures`, `last_year` per status) and `PUT /figures` (null deletes, 422s, 4 dp, auto-create, `X-Change-Batch`) | Task 5 |
| §10.3 | Clone into an empty target only; `review_flags.figures` | Task 6 |
| §13 | Importer routes the three keys to Single figures before the known-keys check; sheet-wins sweep | Task 9 |
| §15.1 | API: `married_at_year_end` both bases, status options, PATCH, `_ensure_year`, figures GET/PUT/Undo/validation/auto-create/`last_year`, clone, MFS columns, brackets flag, What-if, importer, `EXPORTED_TABLES`, delete cascade | Tasks 3, 5, 6, 7, 8, 9, 11 (`test_deleting_the_year_takes_its_figures` for the cascade) |
| §15.1 | Migration: moves, refuses, restores, round trip leaves every year's Summary identical | Task 12 |
| §15.1 | Existing API tests seed the three as figures; engine-level tests unchanged | Task 10 |

Not in this plan, on purpose:

- §7 and §11 (the engine and the comparison) are lane B's. So are the SALT steps that §16 lists under lane A: the coordinator moved them (Contract notes).
- §12, §13's page changes and §14 are the frontend lanes'.
- §15.3 (verification on a restored copy of production) needs lane B's comparison and the frontend for its checks and its browser smoke, so it runs after the lanes merge. Task 13's alembic run is its backend rehearsal. Production stays read-only either way.

### Placeholder scan

A search for the writing-plans skill's placeholder phrases finds none. Every code step shows its code. Every run step names its command and its expected output, and every count is measured, not estimated.

### Name and type consistency

- The twelve contract names are spelled the same in every task that defines or calls them. Task 13 greps for them, and lane B's contract probe (its Task 1) passes against this plan's final state.
- `STATUS_FIGURE_KEYS` is the single source of the three keys in the app. The migration spells them out on purpose (it is a record), and Task 12 pins its copy against the constant.
- The wire fields match contract A.5 exactly: `StatusFigureOut{key, label, value, last_year}`, `StatusFiguresIn{filing_status, figures}`, `BracketsOut.figures` and `.married_at_year_end`, `BracketReviewFlags.figures`, `TaxStatusOptionOut.available` and `.unavailable_reason`, `TaxStatusOptionsOut.married_at_year_end` and `.married_basis`. The one addition, `TaxInputsOut.married_at_year_end`, is the coordinator's.
- `put_figures` names two things in different modules: the route function in `app.api.taxes` (what `test_changelog_pin` lists) and the test helper in `tests.status_figures` (what the tests import). No test imports both.

### Privacy

- The figures are invented: salaries of 95,000, 180,000, 190,000 and 300,000; deductions of 14,000, 15,000 and 28,000; state figures of 5,000 and 10,000; credits of 100 and 200; SALT of 30,000.
- The dates are invented: June 14, 2025, March 7, 2026 and June 14, 2020.
- The people are "Me" and "Partner".
- The only published figures are statutory ones main's tests already hold: the CA state figures in `tests/workbook_builder.py` (Task 9 asserts one of them), and the 2024 Single figures in the two chip tests that Task 8 quotes in order to delete them.
- No golden total, ticker, employer or real amount is quoted. The goldens are referred to only through `YEAR_INPUTS` and `YEAR_BRACKETS`.

### Dry run

The whole plan was applied, task by task, to a copy of main's backend, and every anchor occurred exactly once. Every "fails" count was measured with exactly that step's edits applied, and every "passes" count after the task. Ruff was clean after every task. The final state passes the full suite (`3310 passed, 4 skipped`). The Task 13 alembic sequence ran against a scratch database, and its outputs are the ones shown there. The migration tests were also checked against four deliberate breakages, and each one failed them: the copy ignoring the year's status, the refusal skipped, the downgrade copying every status, and a definition's sort order changed.
