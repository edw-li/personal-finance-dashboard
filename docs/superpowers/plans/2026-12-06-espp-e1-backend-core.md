# ESPP E1 — backend core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the ESPP backend follow the plan's own rules: the first qualifying day (rule H), the offering's
first trading day and purchase-date coverage (A, B), the rounded-up purchase price (C), the per-purchase
120,000-share cap and refund (D, E), the 1–25% rate (F), and the price-reset watch (K). The modeler stops
pricing purchases that already happened at today's quote: a recorded lot is a fact, a past purchase takes its
stored close, and the carry into a year comes from the year before.

**Architecture:** This is lane **E1** of spec `docs/superpowers/specs/2026-12-06-espp-policy-conformance-design.md`
(§13): §2 (the helper, lot derivation and checks, the importer), §3, §4, §5 (the watch and the modeler toggle),
§6, and the period half of §7 (range, `profile_pct`, `rate_warning`).
- **Pure rules** live in `app/services/espp_calc.py`: `anniversary`, `first_qualifying_day`, `covering_offering`,
  the `EmployerCloses` lookup, `lot_checks`, `offering_checks`, `reset_watch`, `assume_resets`,
  `price_row_fmvs`, `carry_into_year`, `period_rate_check`, plus the planner and chain changes
  (`RecordedLot`, per-row FMV, the share cap, nullable cash fields).
- **The router** (`app/api/espp.py`) reads the stored closes once per request (`_employer_closes`) and the
  offerings once (`_offering_infos`), and hangs the findings on the responses. Writes refuse only what the
  rules make impossible: a qualifying date before the first qualifying day, a rate outside the plan's range.
  A typed FMV or price that disagrees with the closes is stored and warned about.
- **The importer** (`app/importer/apply.py`) reads the offerings and replaces a sheet qualifying date that is
  earlier than the first qualifying day, with a report warning.
- **No migration:** every new field is computed on read.

**Tech Stack:** FastAPI, SQLAlchemy 2 async, Pydantic v2, pytest + pytest-asyncio + pytest-xdist, ruff.

## Ground rules (read before Task 1)

- **The repo is PUBLIC.** Every figure in this plan is invented; keep it that way in code, tests, comments,
  docstrings and commit messages. Some existing tests carry the user's real figures: the `priced_ticker`
  fixture's quote, `seed_real_periods`' salaries and rates, the golden chain's params, and the old
  `lot_payload` / `LOT` values. Never copy one into a new test or comment, and never compute a new expected
  value from one. Where this plan edits such a test, it shows only the new lines.
- **Where to work:** the worktree `C:\Users\edyli\personal-finance-dashboard\.worktrees\espp-core`, branch
  `espp-core`. If it does not exist yet, create it from the main checkout:
  `git worktree add .worktrees/espp-core -b espp-core main`. Never edit the main checkout.
- **Every command below runs from the worktree's `backend/` directory.** The paths in the edit
  instructions are repo-relative (`backend/app/...`); the paths in commands are relative to `backend/`.
- **Tests:** `FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest <paths> -q -p no:cacheprovider`.
  The full suite adds `-n 4`. The dev Postgres must be up (127.0.0.1:5433).
- **Lint:** `../../../backend/.venv/Scripts/python.exe -m ruff check app tests` and
  `../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests`.
- **LF line endings.** If you edit with a script, open files with `newline=""` for both the read and the
  write, so a CRLF never creeps in.
- **No migration is expected.** If a step seems to need a column, stop and report instead.
- **Anchors.** Every edit quotes the text it replaces or follows, and that text must match exactly once.
  The whole plan was replayed task by task against `main` @ 398c3ba5. If an anchor no longer matches,
  `main` has moved: stop and report rather than guess.
- **Lane E2 runs in parallel** and owns these files. Do not touch them: `app/services/tax_whatif.py`,
  `app/api/taxes.py`, `app/schemas/taxes.py`, `app/services/espp_pace.py`, `app/api/paycheck.py`,
  `app/services/calendar/generators/espp.py` and the calendar registration, the `assistant_evidence.py` copy,
  the `withholding_calc.py` comment. E1 *reads* `_espp_participants` from `app/api/paycheck.py` with a
  function-level import (Task 15 says why).
- **Lane E3 (frontend) builds against spec §14 in parallel.** The schema field names and types in Tasks 5–7,
  9, 12, 13 and 15 are that contract: do not rename or retype them.
- **House conventions:**
  - GETs never reject stored data: a finding is a warning beside the stored value, never a 4xx/5xx.
  - Every quantize collapses signed zeros with `+ ZERO`.
  - Every write goes through one `ChangeBatch` and returns `batch_header(await batch.commit())`.
  - `clock.product_today()` is the one clock. Tests pin it with
    `monkeypatch.setattr(clock, "product_today", lambda: date(...))` (the `pin_today` helper below).
  - Comments explain *why*, in the file's existing voice.
- **Commits:** one per task, with the exact message given, ending with the
  `Co-Authored-By: Claude <noreply@anthropic.com>` trailer. Do not push, merge or rebase.

## File map

| File | Responsibility | Tasks |
|---|---|---|
| `backend/app/services/espp_calc.py` | the pure rules: dates, coverage, closes, checks, watch, planner, chain, carry, rate check | 1–5, 7, 9–15 |
| `backend/app/schemas/espp.py` | the §14 wire fields (and two comments in Task 4) | 4–7, 9, 12, 13, 15 |
| `backend/app/api/espp.py` | closes/offerings readers, lot/offering/period findings, qualifying derivation, the modeler | 2, 4–7, 9, 12–15 |
| `backend/app/importer/apply.py` | `apply_espp` replaces an early sheet qualifying date | 8 |
| `backend/app/models/comp.py` | comments only (the importer reads offerings; coverage is by purchase date) | 8 |
| `backend/tests/espp_factories.py` | NEW: `seed_acme` (an invented employer with a quote and closes), `pin_today` | 4 |
| `backend/tests/test_espp_policy_calc.py` | NEW: pure tests for every rule | 1–3, 5, 7, 9–15 |
| `backend/tests/test_espp_policy_api.py` | NEW: API tests for every finding | 5–7, 9, 12–15 |
| `backend/tests/test_espp_api.py` | existing pins that change (Tasks 2, 4, 9, 12, 15) | 2, 4, 9, 12, 15 |
| `backend/tests/test_changelog_espp.py` | the `LOT` fixture and its price pin (Task 4) | 4 |
| `backend/tests/test_espp_calc.py` | four comments that describe the old coverage rule (Task 2) | 2 |
| `backend/tests/test_importer_apply.py` | two importer tests (Task 8) | 8 |

Not touched, and still green at the end: the calendar generator and the pace (`plan_year_rows(Y, stored, [], None, None)`
keeps returning the two rows it always returned), the assistant (`modeler(...)` gains a defaulted
`assume_reset=False`), and every E2 file.

---

### Task 1: The first qualifying day helper (rule H)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (module docstring; new `anniversary` and `first_qualifying_day` after `price5`)
- Create: `backend/tests/test_espp_policy_calc.py`

- [ ] **Step 1: Write the failing tests.**

Create `backend/tests/test_espp_policy_calc.py`:

```python
"""The ESPP plan's rules as the dashboard checks them (2026-12-06 policy-conformance spec).

Pure functions only: no database, no clock. Every figure is invented (the repo is public).
The usual cast is an offering whose first trading day was Tue Sep 3, 2030 at a 40.00
subscription price, purchases on the last trading day of February and August, and the 15 %
plan discount. Weekdays the tests rely on: 2030-08-30 Fri, 2030-09-03 Tue, 2031-02-28 Fri,
2031-03-03 Mon, 2031-08-29 Fri, 2031-08-31 Sun, 2031-09-01 Mon (Labor Day), 2031-09-02 Tue,
2031-12-08 Mon, 2032-02-27 Fri, 2032-03-01 Mon, 2032-08-31 Tue.
"""

from datetime import date
from decimal import Decimal

import pytest

from app.services import espp_calc as calc

D = Decimal


# --- rule H: the first qualifying day (spec §2) ---


def test_anniversary_moves_feb_29_to_feb_28_in_a_non_leap_year():
    assert calc.anniversary(date(2030, 9, 3), 2) == date(2032, 9, 3)
    assert calc.anniversary(date(2032, 2, 29), 1) == date(2033, 2, 28)
    assert calc.anniversary(date(2032, 2, 29), 4) == date(2036, 2, 29)  # a leap year keeps it


@pytest.mark.parametrize(
    ("purchase", "grant", "first_day"),
    [
        # max(2032-09-03, 2032-08-29) + 1 day: the grant's 2nd anniversary binds.
        (date(2031, 8, 29), date(2030, 9, 3), date(2032, 9, 4)),
        # max(2032-09-03, 2033-02-27) + 1 day: the purchase's 1st anniversary binds.
        (date(2032, 2, 27), date(2030, 9, 3), date(2033, 2, 28)),
        # A Feb 29 purchase: max(2033-09-02, 2033-02-28) + 1 day.
        (date(2032, 2, 29), date(2031, 9, 2), date(2033, 9, 3)),
        # A Feb 29 purchase from an older grant: max(2032-03-01, 2033-02-28) + 1 day.
        (date(2032, 2, 29), date(2030, 3, 1), date(2033, 3, 1)),
    ],
)
def test_first_qualifying_day_is_the_later_anniversary_plus_one_day(purchase, grant, first_day):
    assert calc.first_qualifying_day(purchase, grant) == first_day
```

- [ ] **Step 2: Run it and see it fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py -q -p no:cacheprovider
```

Expected: FAIL — 5 failed, each `AttributeError: module 'app.services.espp_calc' has no attribute 'anniversary'`
(or `'first_qualifying_day'`).

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, replace:

```python
"""The ESPP sheet's math: the per-period chained 25k modeler and the lots table's
computed columns.

Pure module — no DB, no HTTP, no FastAPI. `today` is a PARAMETER of `lot_metrics`, never
read from a clock here, so the endpoint owns the clock (services/clock.py) and the tests
stay deterministic.
```

with:

```python
"""The ESPP sheet's math: the per-period chained 25k modeler, the lots table's computed
columns, and the plan-policy checks (2026-12-06 policy-conformance spec).

Pure module — no DB, no HTTP, no FastAPI. `today` is a PARAMETER wherever a rule needs
it, never read from a clock here, so the endpoint owns the clock (services/clock.py) and
the tests stay deterministic.
```

In `backend/app/services/espp_calc.py`, replace:

```python
def price5(value: Decimal) -> Decimal:
    """HALF_UP at the lot price scale, signed zero collapsed (the module's wire rule)."""
    return value.quantize(PRICE5_QUANTUM, rounding=ROUND_HALF_UP) + ZERO
```

with:

```python
def price5(value: Decimal) -> Decimal:
    """HALF_UP at the lot price scale, signed zero collapsed (the module's wire rule)."""
    return value.quantize(PRICE5_QUANTUM, rounding=ROUND_HALF_UP) + ZERO


# --- plan dates (2026-12-06 spec §2, rules A, B, H) ---


def anniversary(day: date, years: int) -> date:
    """The same month and day `years` later — except Feb 29, which lands on Feb 28 in a
    year without one (spec §2), the one spelling every ESPP date rule shares."""
    try:
        return day.replace(year=day.year + years)
    except ValueError:  # Feb 29 → a non-leap year
        return day.replace(year=day.year + years, day=28)


def first_qualifying_day(purchase_date: date, grant_date: date) -> date:
    """Rule H: a qualifying disposition is a sale MORE than 2 years after the grant date AND
    more than 1 year after the purchase, so the first qualifying day is the later of the two
    anniversaries plus one day. `grant_date` is the covering offering's offering_start."""
    return max(anniversary(grant_date, 2), anniversary(purchase_date, 1)) + timedelta(days=1)
```

- [ ] **Step 4: Run it and see it pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_calc.py -q -p no:cacheprovider
```

Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py tests/test_espp_policy_calc.py
git commit -m "feat(espp): the first qualifying day helper (rule H)" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 2: Coverage keys on the purchase date (rule A, spec §3)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (`OfferingInfo` docstring, new `covering_offering`,
  `_resolve_subscription`, the two `resolve` calls in `plan_year_rows`)
- Modify: `backend/app/api/espp.py` (the year chips' first purchase year)
- Test: `backend/tests/test_espp_policy_calc.py`; `backend/tests/test_espp_api.py` (one pin moves, one test
  added); `backend/tests/test_espp_calc.py` (three comments that describe the old rule)

The offering's `offering_start` is its grant date: its first trading day, which can fall days after the 1st
that a purchase period starts on. Coverage therefore keys on the purchase (`period_end`), never on the
period's calendar start.

**Existing pin that changes:** `test_modeler_available_years_skips_an_uncovered_off_cycle_start_year`
stores an offering that starts in June. Under purchase-date coverage a June start buys that year's August
purchase, so the start year now gets a chip. The test keeps its point (an uncovered start year gets no chip)
with a start after the August purchase: Tue Sep 3, 2024, after Fri Aug 30, 2024.

- [ ] **Step 1: Write the failing tests.**

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- rule A, spec §3: coverage keys on the PURCHASE date ---

FIRST = calc.OfferingInfo(offering_start=date(2030, 9, 3), subscription_price=D("40.00"))
RESET = calc.OfferingInfo(offering_start=date(2031, 3, 3), subscription_price=D("30.00"))


def test_covering_offering_is_the_latest_start_on_or_before_the_purchase():
    offerings = [RESET, FIRST]  # input order does not matter
    assert calc.covering_offering(offerings, date(2030, 8, 30)) is None  # before both
    assert calc.covering_offering(offerings, date(2031, 2, 28)) == FIRST
    assert calc.covering_offering(offerings, date(2031, 3, 3)) == RESET  # on its start: <=
    assert calc.covering_offering(offerings, date(2031, 8, 29)) == RESET


def test_plan_year_rows_prices_each_purchase_from_the_offering_covering_its_purchase_date():
    # The derived rows START on the 1st (Sep 1, 2030 and Mar 1, 2031): days before each
    # offering's first trading day. Keyed on the start, the first row had no offering and
    # the second wore the old price. Keyed on the purchase, Feb 28 is covered by the Sep 3
    # offering and Aug 29 by the Mar 3 reset.
    rows, _ = calc.plan_year_rows(2031, [], [FIRST, RESET], None, None)
    assert [(r.period_end, r.subscription_price, r.offering_start) for r in rows] == [
        (date(2031, 2, 28), D("40.00"), date(2030, 9, 3)),
        (date(2031, 8, 29), D("30.00"), date(2031, 3, 3)),
    ]
```

In `backend/tests/test_espp_api.py`, replace the whole `test_modeler_available_years_skips_an_uncovered_off_cycle_start_year` function with:

```python
async def test_modeler_available_years_skips_an_uncovered_off_cycle_start_year(
    auth_client, priced_ticker
):
    # Coverage keys on the PURCHASE date (2026-12-06 spec §3): an offering starting after
    # the year's August purchase buys nothing until the NEXT year's February — its start
    # year gets no chip. Sep 3, 2024 (a Tuesday) is after Aug 30, 2024, the last weekday.
    current = clock.product_today().year
    await auth_client.post(
        OFFERINGS, json={"offering_start": "2024-09-03", "subscription_price": "100"}
    )
    years = (await auth_client.get(MODELER)).json()["available_years"]
    assert 2024 not in years
    assert years == sorted(set(range(2025, current + 1)) | {current, current + 1})
```

In `backend/tests/test_espp_api.py`, after the whole `test_modeler_available_years_skips_an_uncovered_off_cycle_start_year` function, insert:

```python
async def test_modeler_available_years_count_an_offering_starting_on_its_first_trading_day(
    auth_client,
):
    # An offering dated at its first trading day, Mar 3, 2025 (a Monday; Mar 1 was a
    # Saturday), covers the Aug 29, 2025 purchase, so 2025 IS a purchase year. The old
    # "start on or before Mar 1" rule dropped it.
    current = clock.product_today().year
    await auth_client.post(
        OFFERINGS, json={"offering_start": "2025-03-03", "subscription_price": "100"}
    )
    resp = await auth_client.get(MODELER, params={"purchase_fmv": "50"})
    assert resp.status_code == 200, resp.text
    years = resp.json()["available_years"]
    assert years == sorted(set(range(2025, current + 1)) | {current, current + 1})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_api.py -q -p no:cacheprovider -k "covering or available_years"
```

Expected: FAIL — 3 failed:
- `test_covering_offering_is_the_latest_start_on_or_before_the_purchase`: `AttributeError: ... no attribute 'covering_offering'`;
- `test_plan_year_rows_prices_each_purchase_from_the_offering_covering_its_purchase_date`: the first row's
  `subscription_price` is `None`;
- `test_modeler_available_years_count_an_offering_starting_on_its_first_trading_day`: 2025 is missing.

The moved off-cycle pin passes on both sides (Sep 3 is uncovered under either rule).

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, replace:

```python
import calendar
from dataclasses import dataclass
```

with:

```python
import calendar
from collections.abc import Sequence
from dataclasses import dataclass
```

In `backend/app/services/espp_calc.py`, replace:

```python
    resolution takes the GREATEST offering_start at or before a period's start, and
```

with:

```python
    coverage takes the GREATEST offering_start on or before a PURCHASE date, and
```

In `backend/app/services/espp_calc.py`, replace:

```python
    offering_start: date
    subscription_price: Decimal


@dataclass(frozen=True)
class RowPlan:
```

with:

```python
    offering_start: date
    subscription_price: Decimal


def covering_offering(
    offerings: Sequence[OfferingInfo], purchase_date: date
) -> OfferingInfo | None:
    """The offering a purchase belongs to: the latest offering_start on or before the
    purchase date (spec §3). Its offering_start is the grant date — the offering's first
    trading day, which can fall days after the 1st a period starts on, so coverage keys on
    the purchase, never on the period's calendar start. A reset offering that starts right
    after a February purchase covers the August purchase and not the February one."""
    return max(
        (o for o in offerings if o.offering_start <= purchase_date),
        key=lambda o: o.offering_start,
        default=None,
    )


@dataclass(frozen=True)
class RowPlan:
```

In `backend/app/services/espp_calc.py`, replace the whole `_resolve_subscription` function with:

```python
def _resolve_subscription(
    offerings: list[OfferingInfo],
    purchase_date: date,
    latest_quote: Decimal | None,
    override: Decimal | None,
) -> tuple[Decimal | None, date | None]:
    """The covering offering's price (coverage keys on the purchase date, spec §3).
    Override beats everything and carries no offering provenance; a gap falls back to the
    quote; no quote leaves it unpriced."""
    if override is not None:
        return override, None
    covering = covering_offering(offerings, purchase_date)
    if covering is not None:
        return covering.subscription_price, covering.offering_start
    return latest_quote, None
```

In `backend/app/services/espp_calc.py`, replace:

```python
    def resolve(label: str, period_start: date) -> tuple[Decimal | None, date | None]:
        sub, off_start = _resolve_subscription(
            offerings, period_start, latest_quote, subscription_override
        )
```

with:

```python
    def resolve(label: str, purchase_date: date) -> tuple[Decimal | None, date | None]:
        sub, off_start = _resolve_subscription(
            offerings, purchase_date, latest_quote, subscription_override
        )
```

In `backend/app/services/espp_calc.py`, replace:

```python
        sub, off_start = resolve(row.label, row.period_start)
```

with:

```python
        sub, off_start = resolve(row.label, row.period_end)
```

In `backend/app/services/espp_calc.py`, replace:

```python
        sub, off_start = resolve(label, start)
```

with:

```python
        sub, off_start = resolve(label, end)
```

In `backend/app/api/espp.py`, replace:

```python
    OfferingInfo,
    StoredPeriod,
    lot_metrics,
```

with:

```python
    OfferingInfo,
    StoredPeriod,
    last_weekday_of,
    lot_metrics,
```

In `backend/app/api/espp.py`, replace:

```python
        # An offering's first purchase: a start on/before Mar 1 is covered by that
        # year's Mar–Aug period (the Aug purchase); any later start waits for a slot
        # whose purchase lands NEXT year (Sep 1 → next Feb; an off-cycle Apr–Aug
        # hire-month start → also next Feb). Keying on Mar 1, not month >= 9, keeps
        # an uncovered start year out of the chips.
        first_purchase_year = first.year if first <= date(first.year, 3, 1) else first.year + 1
```

with:

```python
        # An offering's first purchase is the first Feb/Aug purchase on or after its start
        # (coverage keys on the purchase date, 2026-12-06 spec §3): a start up to the last
        # weekday of August still buys that year; any later one waits for next February.
        first_purchase_year = (
            first.year if first <= last_weekday_of(first.year, 8) else first.year + 1
        )
```

Three comments in `backend/tests/test_espp_calc.py` describe coverage by the period's start. Reword them:

In `backend/tests/test_espp_calc.py`, inside `_stored`, replace the line containing `planner slots rows by period_end and resolves offerings by period_start` with:

```python
    planner slots rows by period_end — the purchase date that coverage keys on too."""
```

In `backend/tests/test_espp_calc.py`, inside `test_plan_year_rows_stored_rows_win_verbatim`, replace the line containing `# Boundary: period_start == offering_start resolves to that offering` with:

```python
    # Coverage keys on the PURCHASE date: the latest offering starting on or before it wins.
```

In `backend/tests/test_espp_calc.py`, inside `test_plan_year_rows_derives_empty_slots_with_carried_values`, replace the line containing `# Both slots start on/after` with:

```python
    # Both PURCHASES fall after the reset offering's start, so both wear its price.
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_calc.py tests/test_espp_api.py -q -p no:cacheprovider
```

Expected: PASS. Every existing offering test still passes: their purchases fall on the same side of each
offering start as their period starts did.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py app/api/espp.py tests/test_espp_policy_calc.py tests/test_espp_api.py tests/test_espp_calc.py
git commit -m "fix(espp): an offering covers the purchases on or after its first trading day" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 3: Stored-close lookups and the words a warning prints

**Files:**
- Modify: `backend/app/services/espp_calc.py` (imports, `CLOSE_SEARCH_DAYS`, `first_of_next_month`,
  `first_trading_day_estimate`, `price_text`, `pct_text`, `EmployerCloses`)
- Test: `backend/tests/test_espp_policy_calc.py`

Every check in Tasks 5–14 reads the employer's stored daily closes (`price_history` for the `espp_ticker`
security) and prints prices and rates in sentences. This task adds the pure pieces; the router's one-query
reader arrives in Task 5 with its first user.

- [ ] **Step 1: Write the failing tests.**

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- the stored closes, and the words a warning prints ---


def test_employer_closes_look_up_a_day_and_the_first_close_on_or_after_it():
    closes = calc.EmployerCloses(
        [
            (date(2031, 3, 3), D("31.2000")),  # Mon; Sat Mar 1 and Sun Mar 2 have none
            (date(2031, 3, 4), D("31.5000")),
            (date(2031, 3, 5), D("0.0000")),  # only a hand edit stores this: it prices nothing
        ]
    )
    assert (closes.oldest_day, closes.newest_day) == (date(2031, 3, 3), date(2031, 3, 4))
    assert closes.close_on(date(2031, 3, 4)) == D("31.5000")
    assert closes.close_on(date(2031, 3, 1)) is None
    assert closes.close_on(date(2031, 3, 5)) is None
    assert closes.first_close_on_or_after(date(2031, 3, 1)) == (date(2031, 3, 3), D("31.2000"))
    assert closes.first_close_on_or_after(date(2031, 3, 4)) == (date(2031, 3, 4), D("31.5000"))


def test_employer_closes_search_at_most_ten_days_ahead():
    closes = calc.EmployerCloses([(date(2031, 3, 12), D("33.0000"))])
    # Mar 2 + 10 days = Mar 12: found. Mar 1 + 10 days = Mar 11: not.
    assert closes.first_close_on_or_after(date(2031, 3, 2)) == (date(2031, 3, 12), D("33.0000"))
    assert closes.first_close_on_or_after(date(2031, 3, 1)) is None
    empty = calc.EmployerCloses()
    assert (empty.oldest_day, empty.newest_day) == (None, None)
    assert empty.first_close_on_or_after(date(2031, 3, 12)) is None


def test_price_text_prints_cents_unless_the_value_needs_more_places():
    assert calc.price_text(D("52.3000")) == "$52.30"
    assert calc.price_text(D("1234.5")) == "$1,234.50"
    assert calc.price_text(D("7.65375")) == "$7.65375"  # a split-adjusted price keeps its places


def test_pct_text_prints_a_rate_without_trailing_zeros():
    assert calc.pct_text(D("0.080000000")) == "8%"
    assert calc.pct_text(D("0.125")) == "12.5%"
    assert calc.pct_text(D("0.10")) == "10%"


def test_first_trading_day_estimate_skips_weekends_new_years_day_and_labor_day():
    assert calc.first_trading_day_estimate(2031, 9) == date(2031, 9, 2)  # Mon Sep 1: Labor Day
    assert calc.first_trading_day_estimate(2030, 9) == date(2030, 9, 3)  # Sun 1, Labor Day Mon 2
    assert calc.first_trading_day_estimate(2031, 3) == date(2031, 3, 3)  # Sat 1, Sun 2
    assert calc.first_trading_day_estimate(2033, 3) == date(2033, 3, 1)  # a Tuesday
    assert calc.first_trading_day_estimate(2031, 1) == date(2031, 1, 2)  # Wed Jan 1: New Year's
    assert calc.first_of_next_month(date(2031, 8, 29)) == date(2031, 9, 1)
    assert calc.first_of_next_month(date(2031, 12, 15)) == date(2032, 1, 1)
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py -q -p no:cacheprovider
```

Expected: FAIL — 5 failed, each an `AttributeError` naming `EmployerCloses`, `price_text`, `pct_text` or
`first_trading_day_estimate`.

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, replace:

```python
from collections.abc import Sequence
```

with:

```python
from collections.abc import Iterable, Sequence
```

In `backend/app/services/espp_calc.py`, replace:

```python
ANNUAL_LIMIT = Decimal("25000.00")


def half_up2(value: Decimal) -> Decimal:
```

with:

```python
ANNUAL_LIMIT = Decimal("25000.00")
# How far past a day the close lookup searches for the first trading day (spec §3).
CLOSE_SEARCH_DAYS = 10


def half_up2(value: Decimal) -> Decimal:
```

In `backend/app/services/espp_calc.py`, after the whole `first_qualifying_day` function, insert:

```python
def first_of_next_month(day: date) -> date:
    return date(day.year + 1, 1, 1) if day.month == 12 else date(day.year, day.month + 1, 1)


def first_trading_day_estimate(year: int, month: int) -> date:
    """The first Mon–Fri of the month, skipping New Year's Day and Labor Day (September's
    first Monday) — the estimate for a month with no stored closes yet. It only labels a
    hypothetical offering (spec §5); no figure is priced from it."""
    day = date(year, month, 1)
    while (
        day.weekday() >= 5
        or (month == 1 and day.day == 1)
        or (month == 9 and day.weekday() == 0 and day.day <= 7)
    ):
        day += timedelta(days=1)
    return day


# --- the words a warning prints ---


def price_text(value: Decimal) -> str:
    """'$52.30' — cents when the value is cent-exact, else every significant place, so a
    split-adjusted 7.65375 never prints as a rounded $7.65."""
    cents = value.quantize(MONEY_QUANTUM)
    if cents == value:
        return f"${cents:,.2f}"
    return f"${value.normalize():,f}"


def pct_text(value: Decimal) -> str:
    """'8%' for 0.080000000, '12.5%' for 0.125."""
    return f"{(value * 100).normalize():f}%"


class EmployerCloses:
    """The espp_ticker security's stored daily closes (price_history), by day. Built empty
    when the soft link dangles: every lookup then answers None and every check that needs a
    close stays quiet. A non-positive close (only a hand edit can store one) is dropped — it
    can price nothing."""

    def __init__(self, rows: Iterable[tuple[date, Decimal]] = ()) -> None:
        self._by_day = {day: close for day, close in rows if close > 0}
        self.oldest_day: date | None = min(self._by_day, default=None)
        self.newest_day: date | None = max(self._by_day, default=None)

    def close_on(self, day: date) -> Decimal | None:
        return self._by_day.get(day)

    def first_close_on_or_after(self, day: date) -> tuple[date, Decimal] | None:
        """(date, close) of the first stored close from `day` to `day` + 10 days — the
        first trading day on or after it (rule A) — or None."""
        for offset in range(CLOSE_SEARCH_DAYS + 1):
            candidate = day + timedelta(days=offset)
            close = self._by_day.get(candidate)
            if close is not None:
                return candidate, close
        return None
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py -q -p no:cacheprovider
```

Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py tests/test_espp_policy_calc.py
git commit -m "feat(espp): stored-close lookups and the words a warning prints" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 4: The stored lot's default price rounds up to the cent (rule C, spec §4)

**Files:**
- Modify: `backend/app/api/espp.py` (`_validated_lot`'s default price; the module docstring's 5 dp example;
  the `_quantize5` docstring; one `update_lot` comment)
- Modify: `backend/app/services/espp_calc.py` (module docstring: the rounding paragraph)
- Modify: `backend/app/schemas/espp.py` (two comments)
- Create: `backend/tests/espp_factories.py`
- Test: `backend/tests/test_espp_api.py`, `backend/tests/test_changelog_espp.py`

A blank `purchase_price` derives to `ceil2((1 − discount) × min(subscription, fmv))`, stored at the column's
5 dp. Today it keeps the unrounded 5 dp product. A typed price is still kept as typed.

**Existing pins that change.** The old `lot_payload` (in `test_espp_api.py`) and `LOT` (in
`test_changelog_espp.py`) carry real figures, and every pin computed from them would move. Both switch to
invented figures, so every pin below is recomputed by hand. The invented lot is 120 shares at a 40.05
subscription price and a 52.30 FMV, so its default price is `ceil2(0.85 × 40.05) = ceil2(34.0425) = 34.05`;
half-up would give 34.04. The lot tests that read a quote move from the `priced_ticker` fixture to an invented
`ACME` quote of 61.20 (`seed_acme`, below), so no new pin is a product of a real quote.

| Test (`test_espp_api.py` unless noted) | New values |
|---|---|
| `lot_payload` | `shares` 120, `subscription_price` 40.05, `purchase_fmv` 52.30 (dates unchanged) |
| `test_lots_envelope_carries_the_ticker_quote_and_computed_metrics` | ACME / "61.2000"; price "34.05000"; cost "4086.00"; market value "7344.00"; gain "3258.00"; gain_pct "0.797357" |
| `test_lots_envelope_degrades_at_every_break_in_the_soft_link` | cost "4086.00" |
| `test_lots_envelope_carries_the_anatomy_and_the_position_totals` | see the function below |
| `test_lots_totals_null_the_quote_fields_when_unpriced_and_sum_sold_lots_apart` | the sold lot is 90 shares; held cost "4086.00", bargain "2190.00", avg "34.05000"; sold cost "3064.50", proceeds "10800.00", gain "7735.50" |
| `test_write_verbs_answer_with_the_running_average` | "76.52727", then "61.53529" |
| `test_espp_ticker_setting_is_normalized_before_the_lookup` | ACME / "61.2000"; market value "7344.00" |
| `test_create_lot_defaults_the_purchase_price_to_the_85pct_of_the_lower_price` | renamed `..._to_the_plan_price_rounded_up`; "34.05000"; plus a typed 5 dp price kept as typed |
| `test_create_lot_stores_the_optional_fields` | shares `D("120.0000")` |
| `test_patch_lot_updates_fields_and_recomputes_metrics` | 130 shares: cost "4426.50", market value "7956.00" |
| `test_patch_lot_nulling_purchase_price_re_derives_the_default` | "34.05000" |
| `test_explicit_null_is_a_no_op_on_a_not_null_column` | "120.0000" |
| `test_espp_prices_follow_the_discount_setting` | lot price "36.05000" (`ceil2(0.90 × 40.05) = ceil2(36.045)`) |
| `test_changelog_espp.py`: `LOT`, `test_lot_create_edit_delete_each_log_one_labelled_batch` | 120 / 40.05 / 52.30; price "34.05000"; the edit sets 110 shares: ("120.0000", "110.0000") |

- [ ] **Step 1: Write the failing tests.**

Create `backend/tests/espp_factories.py`:

```python
"""Invented ESPP fixtures for the 2026-12-06 policy tests. The repo is public: the ticker,
quote and closes here are made up, never the user's."""

from datetime import UTC, date, datetime
from decimal import Decimal

from app.models import AppSetting, LatestPrice, PriceHistory, Security
from app.services import clock

TICKER = "ACME"


async def seed_acme(db, quote: str | None = "61.2000", closes: dict[str, str] | None = None):
    """app_settings['espp_ticker'] -> securities -> latest_prices, plus the stored daily
    closes (price_history) the policy checks read. `quote=None` stores no quote."""
    db.add(AppSetting(key="espp_ticker", value={"value": TICKER}))
    security = Security(ticker=TICKER, name="Acme Corp", holding_type="stock")
    db.add(security)
    await db.flush()
    if quote is not None:
        db.add(
            LatestPrice(
                security_id=security.id,
                price=Decimal(quote),
                quoted_at=datetime(2031, 12, 5, 21, 0, tzinfo=UTC),
                source="yfinance",
            )
        )
    for day, close in (closes or {}).items():
        db.add(
            PriceHistory(
                security_id=security.id, price_date=date.fromisoformat(day), close=Decimal(close)
            )
        )
    await db.commit()
    return security


def pin_today(monkeypatch, day: date) -> None:
    """The product clock, pinned: services/clock.py is the one reader of the day."""
    monkeypatch.setattr(clock, "product_today", lambda: day)
```

In `backend/tests/test_espp_api.py`, replace:

```python
from app.models import AppSetting, EsppLot, EsppPeriod, LatestPrice, Security
from app.services import clock
```

with:

```python
from app.models import AppSetting, EsppLot, EsppPeriod, LatestPrice, Security
from app.services import clock
from tests.espp_factories import seed_acme
```

In `backend/tests/test_espp_api.py`, inside `lot_payload`, replace the lines from `"shares":` through `"purchase_fmv":` with:

```python
        # Invented figures (the repo is public). The default price is
        # ceil2(0.85 x 40.05) = ceil2(34.0425) = 34.05 — half-up would say 34.04.
        "shares": "120",
        "subscription_price": "40.05",
        "purchase_fmv": "52.30",
```

In `backend/tests/test_espp_api.py`, replace the whole `test_lots_envelope_carries_the_ticker_quote_and_computed_metrics` function with:

```python
async def test_lots_envelope_carries_the_ticker_quote_and_computed_metrics(auth_client, db):
    await seed_acme(db)  # quote 61.20
    await create_lot(auth_client, purchase_date="2025-02-28", qualifying_date="2026-02-28")
    await create_lot(auth_client)  # 2024-02-29 — inserted second, must list FIRST

    body = (await auth_client.get(LOTS)).json()
    assert body["espp_ticker"] == "ACME"
    assert body["current_price"] == "61.2000"  # the stored quote, at ITS column scale
    assert datetime.fromisoformat(body["quoted_at"]) == datetime(2031, 12, 5, 21, 0, tzinfo=UTC)
    assert [row["purchase_date"] for row in body["lots"]] == ["2024-02-29", "2025-02-28"]

    first = body["lots"][0]
    assert first["shares"] == "120.0000"
    assert first["subscription_price"] == "40.05000"
    assert first["purchase_fmv"] == "52.30000"
    assert first["purchase_price"] == "34.05000"
    assert first["sold_date"] is None
    assert first["sold_price"] is None
    assert first["cost_basis"] == "4086.00"  # 120 x 34.05
    assert first["market_value"] == "7344.00"  # 120 x 61.20
    assert first["gain_amount"] == "3258.00"  # 7344.00 - 4086.00
    assert first["gain_pct"] == "0.797357"  # (61.20 - 34.05) / 34.05 = 0.7973568...
    assert first["is_sold"] is False
    assert first["qualified"] is True  # qualifying 2025-09-01 is long past
    assert first["days_until_qualified"] == 0
```

In `backend/tests/test_espp_api.py`, inside `test_lots_envelope_degrades_at_every_break_in_the_soft_link`, replace the line containing `assert body["lots"][0]["cost_basis"] ==` with:

```python
    assert body["lots"][0]["cost_basis"] == "4086.00"  # stored math still lands
```

In `backend/tests/test_espp_api.py`, replace the whole `test_lots_envelope_carries_the_anatomy_and_the_position_totals` function with:

```python
async def test_lots_envelope_carries_the_anatomy_and_the_position_totals(auth_client, db):
    await seed_acme(db)  # quote 61.20
    await create_lot(auth_client)  # 2024-02-29, 120 sh at 34.05
    await create_lot(
        auth_client,
        purchase_date="2025-08-29",
        qualifying_date="2026-08-29",
        shares="100",
        subscription_price="150",
        purchase_fmv="200",
    )
    body = (await auth_client.get(LOTS)).json()
    first, second = body["lots"]
    # 120 x 52.30 = 6276.00 on purchase day; 6276.00 - 4086.00 = 2190.00 below it.
    assert (first["fmv_value"], first["bargain_element"]) == ("6276.00", "2190.00")
    # Lookback 120 x (52.30 - 40.05) = 1470.00; the discount is the other 720.00.
    assert (first["lookback_component"], first["discount_component"]) == ("1470.00", "720.00")
    assert first["appreciation"] == "1068.00"  # 7344.00 - 6276.00
    assert first["avg_paid_to_date"] == "34.05000"
    assert second["purchase_price"] == "127.50000"  # ceil2(0.85 x 150), the lower price
    assert second["appreciation"] == "-13880.00"  # 100 x 61.20 = 6120.00 - 20000.00
    assert second["avg_paid_to_date"] == "76.52727"  # (4086.00 + 12750.00) / 220
    assert body["totals"]["held"] == {
        "lots": 2,
        "shares": "220.0000",
        "cost_basis": "16836.00",  # 4086.00 + 12750.00
        "fmv_value": "26276.00",  # 6276.00 + 20000.00
        "market_value": "13464.00",  # 7344.00 + 6120.00
        "gain_amount": "-3372.00",  # 13464.00 - 16836.00
        "gain_pct": "-0.200285",  # -3372.00 / 16836.00 — the money ratio
        "bargain_element": "9440.00",  # 2190.00 + 7250.00
        "lookback_component": "6470.00",  # 1470.00 + 100 x (200 - 150)
        "discount_component": "2970.00",  # 720.00 + 2250.00
        "appreciation": "-12812.00",  # 1068.00 - 13880.00
        "avg_paid": "76.52727",
    }
    assert body["totals"]["sold"] == {
        "lots": 0,
        "shares": "0.0000",
        "cost_basis": "0.00",
        "proceeds": "0.00",
        "gain_amount": "0.00",
    }
```

In `backend/tests/test_espp_api.py`, replace the whole `test_lots_totals_null_the_quote_fields_when_unpriced_and_sum_sold_lots_apart` function with:

```python
async def test_lots_totals_null_the_quote_fields_when_unpriced_and_sum_sold_lots_apart(
    auth_client,
):
    await create_lot(auth_client)
    await create_lot(
        auth_client,
        purchase_date="2024-08-30",
        qualifying_date="2025-09-01",
        shares="90",
        sold_date="2026-03-01",
        sold_price="120",
    )
    body = (await auth_client.get(LOTS)).json()  # no espp_ticker at all
    held = body["totals"]["held"]
    assert (held["lots"], held["shares"], held["cost_basis"]) == (1, "120.0000", "4086.00")
    assert held["bargain_element"] == "2190.00"  # purchase-day facts survive a missing quote
    assert (held["market_value"], held["gain_amount"], held["gain_pct"], held["appreciation"]) == (
        None,
        None,
        None,
        None,
    )
    assert held["avg_paid"] == "34.05000"
    assert body["totals"]["sold"] == {
        "lots": 1,
        "shares": "90.0000",
        "cost_basis": "3064.50",  # 90 x 34.05
        "proceeds": "10800.00",  # 90 x 120
        "gain_amount": "7735.50",
    }
```

In `backend/tests/test_espp_api.py`, replace the whole `test_write_verbs_answer_with_the_running_average` function with:

```python
async def test_write_verbs_answer_with_the_running_average(auth_client):
    first = await create_lot(auth_client)
    created = await create_lot(
        auth_client,
        purchase_date="2025-08-29",
        qualifying_date="2026-08-29",
        shares="100",
        subscription_price="150",
        purchase_fmv="200",
    )
    assert created["avg_paid_to_date"] == "76.52727"  # (4086.00 + 12750.00) / 220
    assert created["fmv_value"] == "20000.00"
    patched = await auth_client.patch(f"{LOTS}/{created['id']}", json={"shares": "50"})
    assert patched.status_code == 200, patched.text
    # (4086.00 + 6375.00) / 170 at 5 dp — the PATCH re-reads the chain it just changed.
    assert patched.json()["avg_paid_to_date"] == "61.53529"

    # A moved purchase_date RE-SLOTS the lot before the answer is composed
    # (_running_average_for's docstring claim): this one now HEADS the chain, so its average
    # is its own 6375.00 / 50 alone, and the 2024 lot it jumped inherits the blend.
    moved = await auth_client.patch(f"{LOTS}/{created['id']}", json={"purchase_date": "2023-08-31"})
    assert moved.status_code == 200, moved.text
    assert moved.json()["avg_paid_to_date"] == "127.50000"
    lots = (await auth_client.get(LOTS)).json()["lots"]
    assert [row["avg_paid_to_date"] for row in lots] == ["127.50000", "61.53529"]
    # ... and the displaced lot answers with the very figure the list shows it, even for a
    # PATCH that changes nothing but its notes: both read the one ordered chain.
    untouched = await auth_client.patch(f"{LOTS}/{first['id']}", json={"notes": "no-op"})
    assert untouched.status_code == 200, untouched.text
    assert untouched.json()["avg_paid_to_date"] == "61.53529"
```

In `backend/tests/test_espp_api.py`, replace the whole `test_espp_ticker_setting_is_normalized_before_the_lookup` function with:

```python
async def test_espp_ticker_setting_is_normalized_before_the_lookup(auth_client, db):
    # A hand-typed setting: padded and lowercase. portfolio.py's _normalize_ticker posture
    # (strip + upper) is the only reason it finds the securities row at all.
    db.add(AppSetting(key="espp_ticker", value={"value": "  acme  "}))
    security = Security(ticker="ACME", name="Acme Corp", holding_type="stock")
    db.add(security)
    await db.flush()
    db.add(
        LatestPrice(
            security_id=security.id,
            price=D("61.2000"),
            quoted_at=datetime(2031, 12, 5, 21, 0, tzinfo=UTC),
            source="yfinance",
        )
    )
    await db.commit()
    await create_lot(auth_client)

    body = (await auth_client.get(LOTS)).json()
    assert body["espp_ticker"] == "ACME"  # echoed NORMALIZED, not as it was typed
    assert body["current_price"] == "61.2000"
    assert body["lots"][0]["market_value"] == "7344.00"  # 120 x 61.20

    # A whitespace-only value normalizes to nothing at all, which is "no ticker".
    setting = await db.get(AppSetting, "espp_ticker")
    setting.value = {"value": "   "}
    await db.commit()
    assert (await auth_client.get(LOTS)).json()["espp_ticker"] is None
```

In `backend/tests/test_espp_api.py`, replace the whole `test_create_lot_defaults_the_purchase_price_to_the_85pct_of_the_lower_price` function with:

```python
async def test_create_lot_defaults_the_purchase_price_to_the_plan_price_rounded_up(auth_client):
    created = await create_lot(auth_client)
    # Rule C: ceil2(0.85 x min(40.05, 52.30)) = ceil2(34.0425) = 34.05, stored at the
    # column's 5 dp. Half-up would have stored 34.04; the old default kept 34.04250.
    assert created["purchase_price"] == "34.05000"

    explicit = await create_lot(auth_client, purchase_date="2024-08-30", purchase_price="41.5")
    assert explicit["purchase_price"] == "41.50000"

    lower_sub = await create_lot(
        auth_client, purchase_date="2025-02-28", subscription_price="100", purchase_fmv="80"
    )
    assert lower_sub["purchase_price"] == "68.00000"  # 0.85 x 80, the lower of the two

    # A typed price is kept as typed: a pre-split lot's split-adjusted price needs 5 dp.
    split = await create_lot(auth_client, purchase_date="2023-08-31", purchase_price="7.65375")
    assert split["purchase_price"] == "7.65375"
```

In `backend/tests/test_espp_api.py`, inside `test_create_lot_stores_the_optional_fields`, replace the line containing `(await db.get(EsppLot, created["id"])).shares ==` with:

```python
    assert (await db.get(EsppLot, created["id"])).shares == D("120.0000")
```

In `backend/tests/test_espp_api.py`, replace the whole `test_patch_lot_updates_fields_and_recomputes_metrics` function with:

```python
async def test_patch_lot_updates_fields_and_recomputes_metrics(auth_client, db):
    await seed_acme(db)  # quote 61.20
    created = await create_lot(auth_client)
    resp = await auth_client.patch(f"{LOTS}/{created['id']}", json={"shares": "130"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["shares"] == "130.0000"
    assert body["cost_basis"] == "4426.50"  # 130 x 34.05
    assert body["market_value"] == "7956.00"  # 130 x 61.20

    untouched = await auth_client.patch(f"{LOTS}/{created['id']}", json={})
    assert untouched.status_code == 200
    assert untouched.json()["shares"] == "130.0000"
```

In `backend/tests/test_espp_api.py`, replace the whole `test_patch_lot_nulling_purchase_price_re_derives_the_default` function with:

```python
async def test_patch_lot_nulling_purchase_price_re_derives_the_default(auth_client):
    created = await create_lot(auth_client, purchase_price="41.5")
    assert created["purchase_price"] == "41.50000"
    # An explicit null on a NOT NULL column cannot be stored — here it means
    # "recompute the plan's price from the merged subscription/fmv pair".
    resp = await auth_client.patch(f"{LOTS}/{created['id']}", json={"purchase_price": None})
    assert resp.status_code == 200, resp.text
    assert resp.json()["purchase_price"] == "34.05000"  # ceil2(0.85 x 40.05)
```

In `backend/tests/test_espp_api.py`, inside `test_explicit_null_is_a_no_op_on_a_not_null_column`, replace the line containing `assert resp.json()["shares"] ==` with:

```python
    assert resp.json()["shares"] == "120.0000"
```

In `backend/tests/test_espp_api.py`, inside `test_espp_prices_follow_the_discount_setting`, replace the lines from `created = await create_lot(auth_client)` through `assert created["purchase_price"] ==` with:

```python
    created = await create_lot(auth_client)  # lot_payload's defaults: sub 40.05, fmv 52.30
    assert created["purchase_price"] == "36.05000"  # ceil2(0.90 x 40.05) = ceil2(36.045)
```

In `backend/tests/test_changelog_espp.py`, inside `LOT`, replace the lines from `"shares":` through `"purchase_fmv":` with:

```python
    # Invented figures (the repo is public).
    "shares": "120",
    "subscription_price": "40.05",
    "purchase_fmv": "52.30",
```

In `backend/tests/test_changelog_espp.py`, inside `test_lot_create_edit_delete_each_log_one_labelled_batch`, replace the line containing `assert rows[0].after["purchase_price"] ==` with:

```python
    # ceil2(0.85 x 40.05) = ceil2(34.0425), stored at the lot family's 5 dp.
    assert rows[0].after["purchase_price"] == "34.05000"
```

In `backend/tests/test_changelog_espp.py`, inside `test_lot_create_edit_delete_each_log_one_labelled_batch`, replace the line containing `edited = await auth_client.patch(` with:

```python
    edited = await auth_client.patch(f"{LOTS}/{lot_id}", json={"shares": "110"})
```

In `backend/tests/test_changelog_espp.py`, inside `test_lot_create_edit_delete_each_log_one_labelled_batch`, replace the line containing `assert (rows[0].before["shares"], rows[0].after["shares"]) ==` with:

```python
    assert (rows[0].before["shares"], rows[0].after["shares"]) == ("120.0000", "110.0000")
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_api.py tests/test_changelog_espp.py -q -p no:cacheprovider
```

Expected: FAIL — 10 failed. Every pin that reads the default price sees the old unrounded value, e.g.
`AssertionError: assert '34.04250' == '34.05000'` or a cost of "4085.10" (120 × 34.0425) where "4086.00" is
expected. The failing tests: the ticker-quote envelope, the soft-link degrade, the anatomy, the unpriced
totals, the running average, the default-price test, the PATCH recompute, the null-price re-derive, the
discount setting, and the changelog's price pin. (The ticker-normalized, optional-fields and explicit-null
tests read no price and pass on both sides.)

- [ ] **Step 3: Implement.**

In `backend/app/api/espp.py`, replace the lines from `Numeric(14,5) — the one place in the app that is NOT 4dp, because the sheet's purchase` through `price genuinely carries 5 dp` with:

```python
Numeric(14,5) — the one place in the app that is NOT 4dp, because a lot bought before a
stock split carries its split-adjusted price (a 61.23 purchase after a 2-for-1 and a
4-for-1 split is 61.23 / 8 = 7.65375) — shares are Numeric(12,4),
```

In `backend/app/api/espp.py`, replace:

```python
    and the only other caller derives 0.85 x two already-positive prices."""
```

with:

```python
    and the only other caller stores the plan's price of two already-positive prices."""
```

In `backend/app/api/espp.py`, replace:

```python
    OfferingInfo,
    StoredPeriod,
    last_weekday_of,
```

with:

```python
    OfferingInfo,
    StoredPeriod,
    ceil2,
    last_weekday_of,
```

In `backend/app/api/espp.py`, replace:

```python
    if purchase_price is None:
        # The lots-table shape: (1 - discount) x the lower price at 5dp, with NO ceil —
        # the modeler's ROUNDUP applies to the what-if purchase, not to a stored lot.
        # Both operands are already positive at 5dp, so this can never round to 0.
        price = _quantize5((Decimal("1") - discount) * min(subscription, fmv), "purchase_price")
```

with:

```python
    if purchase_price is None:
        # The plan's price (rule C): (1 - discount) x the lower price, ROUNDED UP to the
        # cent, stored at the column's 5 dp. Both operands are already positive, so this
        # is at least 0.01. A typed price is kept as typed (a pre-split lot's is 5 dp).
        price = _quantize5(
            ceil2((Decimal("1") - discount) * min(subscription, fmv)), "purchase_price"
        )
```

In `backend/app/api/espp.py`, replace:

```python
        # NOT `_merged`: an explicit null here means "re-derive the 85% default from the
```

with:

```python
        # NOT `_merged`: an explicit null here means "re-derive the plan's price from the
```

In `backend/app/services/espp_calc.py`, replace:

```python
`ceil2` is ROUNDUP(x, 2) (the modeler's purchase price always rounds AWAY from the
employee) and `floor_int` is INT(). Note the asymmetry the workbook actually has: the
modeler's purchase price is ROUNDUP'd to a cent, while the LOTS table stores the plain
0.85 x min(sub, fmv) at 5dp — `ceil2` must never be applied to a stored lot.
```

with:

```python
`ceil2` is ROUNDUP(x, 2) and `floor_int` is INT(). The plan rounds every purchase price UP
to the cent (rule C), so `ceil2` prices the modeler's purchases AND a stored lot's default
price (spec §4). A price the user types is stored as typed: a lot bought before a stock
split carries its split-adjusted price, which can need all five places of the column.
```

In `backend/app/schemas/espp.py`, replace:

```python
    # Omitted means "use the 85% default" — the router derives
    # quantize5(0.85 x min(subscription_price, purchase_fmv)).
```

with:

```python
    # Omitted means "the plan's price" — the router derives
    # ceil2((1 - discount) x min(subscription_price, purchase_fmv)), stored at 5 dp.
```

In `backend/app/schemas/espp.py`, replace:

```python
    # Explicit null re-derives the 85% default from the merged row (the column is NOT
```

with:

```python
    # Explicit null re-derives the plan's price from the merged row (the column is NOT
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_api.py tests/test_changelog_espp.py tests/test_espp_calc.py tests/test_espp_policy_calc.py -q -p no:cacheprovider
```

Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add app/api/espp.py app/services/espp_calc.py app/schemas/espp.py tests/espp_factories.py tests/test_espp_api.py tests/test_changelog_espp.py
git commit -m "fix(espp): a stored lot's default price rounds up to the cent (rule C)" -m "Test lots switch to invented figures." -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 5: Lot findings — first qualifying day, purchase-date close, plan price (spec §2, §4)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (`HALF_CENT`; new `LotCheck` and `lot_checks` at the end)
- Modify: `backend/app/schemas/espp.py` (`LotOut` += `derived_qualifying_date`, `suggested_fmv`, `warnings`)
- Modify: `backend/app/api/espp.py` (`_employer_closes`, `_offering_infos`, `_lot_out`, `_lot_response`;
  `list_lots`, `create_lot` and `update_lot` answer with the findings)
- Test: `backend/tests/test_espp_policy_calc.py`; create `backend/tests/test_espp_policy_api.py`

The stored lot is the user's record (Form 3922 is the authority), so each finding is a warning beside it,
never a refusal and never a rewrite on read:
- the first qualifying day from the covering offering (a stored date earlier than it is flagged);
- the purchase-date close, offered as `suggested_fmv` when the stored FMV is more than half a cent off;
- the plan price `ceil2((1 − d) × min(sub, fmv))`, flagged at a cent or more (so a split-adjusted price, which
  stays within a cent, is quiet).

- [ ] **Step 1: Write the failing tests.**

In `backend/tests/test_espp_policy_calc.py`, replace:

```python
import pytest

from app.services import espp_calc as calc
```

with:

```python
import pytest

from app.models import EsppLot
from app.services import espp_calc as calc
```

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- rules B, C, H on a stored lot (spec §2, §4): findings, never refusals ---

DISCOUNT = D("0.15")
CLOSE_AUG_29 = calc.EmployerCloses([(date(2031, 8, 29), D("52.3000"))])


def stored_lot(
    purchase_date: date = date(2031, 8, 29),
    qualifying_date: date = date(2032, 9, 4),
    subscription_price: str = "40.00",
    purchase_fmv: str = "52.30",
    purchase_price: str = "34.00",
) -> EsppLot:
    """A transient (never-flushed) espp_lots row; lot_checks only reads its attributes."""
    return EsppLot(
        purchase_date=purchase_date,
        qualifying_date=qualifying_date,
        shares=D("100.0000"),
        subscription_price=D(subscription_price),
        purchase_fmv=D(purchase_fmv),
        purchase_price=D(purchase_price),
    )


def test_lot_checks_are_quiet_on_a_lot_that_follows_the_rules():
    # Grant Sep 3, 2030 and purchase Aug 29, 2031: the first qualifying day is Sep 4, 2032.
    # The FMV is the close, and ceil2(0.85 x min(40.00, 52.30)) = 34.00 is the stored price.
    check = calc.lot_checks(stored_lot(), [FIRST], CLOSE_AUG_29, DISCOUNT)
    assert check == calc.LotCheck(date(2032, 9, 4), None, [])


def test_lot_checks_flag_an_early_qualifying_date_and_an_fmv_off_the_close():
    lot = stored_lot(qualifying_date=date(2032, 9, 3), purchase_fmv="51.90")
    check = calc.lot_checks(lot, [FIRST], CLOSE_AUG_29, DISCOUNT)
    assert check.derived_qualifying_date == date(2032, 9, 4)
    assert check.suggested_fmv == D("52.30000")  # the close, at the lot price family's 5 dp
    assert check.warnings == [
        "Qualifies on Sep 4, 2032, not Sep 3, 2032 — the rule is more than 1 and 2 years",
        "Purchase FMV is the close on the purchase date: $52.30",
    ]


@pytest.mark.parametrize(
    ("purchase_fmv", "flagged"),
    [("52.305", False), ("52.30501", True), ("52.295", False), ("52.29499", True)],
)
def test_lot_checks_allow_the_fmv_half_a_cent_either_side_of_the_close(purchase_fmv, flagged):
    check = calc.lot_checks(stored_lot(purchase_fmv=purchase_fmv), [FIRST], CLOSE_AUG_29, DISCOUNT)
    assert (check.suggested_fmv is not None) == flagged


@pytest.mark.parametrize(
    ("purchase_price", "flagged"),
    [
        # The plan price is ceil2(0.85 x min(40.05, 52.30)) = ceil2(34.0425) = 34.05.
        ("34.05", False),
        ("34.0425", False),  # the old unrounded default, 0.0075 away
        ("34.041", False),  # 0.009 away
        ("34.04", True),  # a whole cent away
        ("34.00", True),
    ],
)
def test_lot_checks_flag_a_price_a_cent_or_more_off_the_plan_price(purchase_price, flagged):
    lot = stored_lot(subscription_price="40.05", purchase_price=purchase_price)
    check = calc.lot_checks(lot, [FIRST], CLOSE_AUG_29, DISCOUNT)
    assert check.warnings == (["Purchase price at the plan discount is $34.05"] if flagged else [])


def test_lot_checks_keep_a_split_adjusted_price_quiet():
    # Bought before a 2-for-1 and a 4-for-1 split at 80.10 / 104.60 / 68.09, so stored as
    # 10.0125 / 13.075 / 8.51125. ceil2(0.85 x 10.0125) = ceil2(8.510625) = 8.52, and 8.51125
    # is 0.00875 from it: under a cent, so no warning.
    lot = stored_lot(subscription_price="10.0125", purchase_fmv="13.075", purchase_price="8.51125")
    check = calc.lot_checks(lot, [FIRST], calc.EmployerCloses(), DISCOUNT)
    assert check.warnings == []


def test_lot_checks_stay_quiet_without_an_offering_or_a_close():
    lot = stored_lot(qualifying_date=date(2032, 8, 30), purchase_fmv="51.90")
    check = calc.lot_checks(lot, [], calc.EmployerCloses(), DISCOUNT)
    assert check == calc.LotCheck(None, None, [])
```

Create `backend/tests/test_espp_policy_api.py`:

```python
"""The ESPP router's plan-policy findings (2026-12-06 policy-conformance spec), end to end.

Every figure is invented (the repo is public): the ACME employer of tests/espp_factories.py,
an offering whose first trading day was Tue Sep 3, 2030 at 40.00, purchases on Fri Feb 28,
2031 and Fri Aug 29, 2031, and a product day pinned to Mon Dec 8, 2031.
"""

from datetime import date
from decimal import Decimal

from app.models import EsppLot
from tests.espp_factories import pin_today, seed_acme

LOTS = "/api/v1/espp/lots"
OFFERINGS = "/api/v1/espp/offerings"

D = Decimal
TODAY = date(2031, 12, 8)


async def add_offering(auth_client, start: str = "2030-09-03", price: str = "40.00") -> dict:
    resp = await auth_client.post(
        OFFERINGS, json={"offering_start": start, "subscription_price": price}
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


# --- lots: findings beside the stored row (spec §2, §4) ---


async def test_lots_list_carries_the_findings_beside_a_stored_lot(auth_client, db, monkeypatch):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, closes={"2031-08-29": "52.3000"})
    await add_offering(auth_client)
    # Stored before the rules existed: the anniversary as the qualifying date and an FMV
    # off the close. A write would now refuse that date, so the row goes in directly.
    db.add(
        EsppLot(
            purchase_date=date(2031, 8, 29),
            qualifying_date=date(2032, 9, 3),
            shares=D("100.0000"),
            subscription_price=D("40.00000"),
            purchase_fmv=D("51.90000"),
            purchase_price=D("34.00000"),
        )
    )
    await db.commit()
    lot = (await auth_client.get(LOTS)).json()["lots"][0]
    assert lot["qualifying_date"] == "2032-09-03"  # a read never rewrites the stored row
    assert lot["derived_qualifying_date"] == "2032-09-04"
    assert lot["suggested_fmv"] == "52.30000"
    assert lot["warnings"] == [
        "Qualifies on Sep 4, 2032, not Sep 3, 2032 — the rule is more than 1 and 2 years",
        "Purchase FMV is the close on the purchase date: $52.30",
    ]


async def test_lot_writes_keep_a_typed_fmv_and_price_and_answer_with_warnings(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, closes={"2031-02-28": "52.3000"})
    await add_offering(auth_client)
    created = await auth_client.post(
        LOTS,
        json={
            "purchase_date": "2031-02-28",
            "qualifying_date": "2032-09-04",  # max(2032-09-03, 2032-02-28) + 1 day
            "shares": "100",
            "subscription_price": "40.00",
            "purchase_fmv": "52.00",
            "purchase_price": "33.00",
        },
    )
    assert created.status_code == 201, created.text  # Form 3922 is the authority: no 422
    body = created.json()
    assert (body["purchase_fmv"], body["purchase_price"]) == ("52.00000", "33.00000")
    assert body["suggested_fmv"] == "52.30000"
    assert body["warnings"] == [
        "Purchase FMV is the close on the purchase date: $52.30",
        # ceil2(0.85 x min(40.00, 52.00)) = 34.00; the typed 33.00 is a dollar under it.
        "Purchase price at the plan discount is $34.00",
    ]

    fixed = await auth_client.patch(
        f"{LOTS}/{body['id']}", json={"purchase_fmv": "52.30", "purchase_price": None}
    )
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["purchase_price"] == "34.00000"  # re-derived: ceil2(0.85 x 40.00)
    assert (fixed.json()["suggested_fmv"], fixed.json()["warnings"]) == (None, [])


async def test_lot_findings_stay_quiet_without_a_ticker_or_an_offering(auth_client, monkeypatch):
    pin_today(monkeypatch, TODAY)
    created = await auth_client.post(
        LOTS,
        json={
            "purchase_date": "2031-02-28",
            "qualifying_date": "2032-03-01",
            "shares": "100",
            "subscription_price": "40.00",
            "purchase_fmv": "52.30",
        },
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["purchase_price"] == "34.00000"
    assert body["derived_qualifying_date"] is None  # no offering covers the purchase
    assert (body["suggested_fmv"], body["warnings"]) == (None, [])
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py -q -p no:cacheprovider
```

Expected: FAIL — 16 failed: the 13 pure cases with `AttributeError: ... no attribute 'lot_checks'` (or
`'LotCheck'`), and the 3 API tests with `KeyError: 'derived_qualifying_date'` / `'suggested_fmv'` / `'warnings'`.

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, replace:

```python
CLOSE_SEARCH_DAYS = 10


def half_up2(value: Decimal) -> Decimal:
```

with:

```python
CLOSE_SEARCH_DAYS = 10
# "Differs by more than half a cent" (spec §3, §4). Closes are stored at 4 dp and lot
# prices at 5 dp, so a stored price within this of the close IS that close.
HALF_CENT = Decimal("0.005")


def half_up2(value: Decimal) -> Decimal:
```

Append to `backend/app/services/espp_calc.py`:

```python
# --- plan-policy checks (2026-12-06 spec §2–§5, §7): warnings, never refusals on read ---


@dataclass(frozen=True)
class LotCheck:
    derived_qualifying_date: date | None
    suggested_fmv: Decimal | None
    warnings: list[str]


def lot_checks(
    lot, offerings: Sequence[OfferingInfo], closes: EmployerCloses, discount: Decimal
) -> LotCheck:
    """A stored lot against the rules (spec §2, §4). The stored row is the user's record (Form
    3922 is the authority), so each finding is a warning beside it, never a refusal:
      - the first qualifying day from the covering offering (rule H) — a stored date earlier
        than it would report a disqualifying sale as qualifying;
      - the purchase-date close (rule B) — when the stored FMV is off by more than half a
        cent, the close is offered as `suggested_fmv`;
      - the plan price ceil2((1 - discount) x min(sub, fmv)) (rule C) — quiet within a cent,
        so a pre-split lot's split-adjusted price never trips it."""
    covering = covering_offering(offerings, lot.purchase_date)
    derived = (
        None
        if covering is None
        else first_qualifying_day(lot.purchase_date, covering.offering_start)
    )
    warnings: list[str] = []
    if derived is not None and lot.qualifying_date < derived:
        warnings.append(
            f"Qualifies on {long_day(derived)}, not {long_day(lot.qualifying_date)} — "
            "the rule is more than 1 and 2 years"
        )
    suggested_fmv = None
    close = closes.close_on(lot.purchase_date)
    if close is not None and abs(lot.purchase_fmv - close) > HALF_CENT:
        suggested_fmv = price5(close)
        warnings.append(f"Purchase FMV is the close on the purchase date: {price_text(close)}")
    plan_price = ceil2((ONE - discount) * min(lot.subscription_price, lot.purchase_fmv))
    if abs(lot.purchase_price - plan_price) >= MONEY_QUANTUM:
        warnings.append(f"Purchase price at the plan discount is {price_text(plan_price)}")
    return LotCheck(derived, suggested_fmv, warnings)
```

In `backend/app/services/espp_calc.py`, replace:

```python
from datetime import date, timedelta
from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, Decimal
```

with:

```python
from datetime import date, timedelta
from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, Decimal

from app.services.day_labels import long_day
```

In `backend/app/schemas/espp.py`, replace:

```python
    # zero-share chain, which the API forbids.
    avg_paid_to_date: Decimal | None
```

with:

```python
    # zero-share chain, which the API forbids.
    avg_paid_to_date: Decimal | None
    # --- the plan-policy checks (2026-12-06 spec §2, §4; espp_calc.lot_checks). Findings,
    # never refusals: the stored row is the user's record.
    # The first qualifying day from the covering offering; null without one.
    derived_qualifying_date: date | None
    # The purchase-date close (5 dp), set only when the stored FMV is off by > half a cent.
    suggested_fmv: Decimal | None
    warnings: list[str]
```

In `backend/app/api/espp.py`, replace:

```python
from app.models import EsppLot, EsppOffering, EsppPeriod, LatestPrice, Security
```

with:

```python
from app.models import EsppLot, EsppOffering, EsppPeriod, LatestPrice, PriceHistory, Security
```

In `backend/app/api/espp.py`, replace:

```python
from app.services.espp_calc import (
    OfferingInfo,
    StoredPeriod,
    ceil2,
    last_weekday_of,
    lot_metrics,
    plan_year_rows,
    position_totals,
    run_modeler,
    running_avg_paid,
)
```

with:

```python
from app.services.espp_calc import (
    EmployerCloses,
    LotCheck,
    OfferingInfo,
    StoredPeriod,
    ceil2,
    last_weekday_of,
    lot_checks,
    lot_metrics,
    plan_year_rows,
    position_totals,
    run_modeler,
    running_avg_paid,
)
```

In `backend/app/api/espp.py`, after the whole `_espp_quote` function, insert:

```python
async def _employer_closes(db: AsyncSession, ticker: str | None) -> EmployerCloses:
    """The espp_ticker security's whole stored close history, ONE query per request — the
    policy checks look days up in Python. Both hops of the soft link degrade to an empty
    history (api/comp.py's _employer_bars posture), which keeps every check quiet."""
    if ticker is None:
        return EmployerCloses()
    security = (
        (await db.execute(select(Security).where(Security.ticker == ticker))).scalars().first()
    )
    if security is None:
        return EmployerCloses()
    rows = (
        await db.execute(
            select(PriceHistory.price_date, PriceHistory.close).where(
                PriceHistory.security_id == security.id
            )
        )
    ).all()
    return EmployerCloses((row[0], row[1]) for row in rows)


async def _offering_infos(db: AsyncSession) -> list[OfferingInfo]:
    """Every stored offering, oldest first, as the pure rules read them."""
    rows = (await db.execute(select(EsppOffering).order_by(EsppOffering.offering_start))).scalars()
    return [
        OfferingInfo(offering_start=row.offering_start, subscription_price=row.subscription_price)
        for row in rows
    ]
```

In `backend/app/api/espp.py`, replace the whole `_lot_out` function with:

```python
def _lot_out(
    lot: EsppLot, metrics: dict, avg_paid_to_date: Decimal | None, check: LotCheck
) -> LotOut:
    return LotOut(
        id=lot.id,
        purchase_date=lot.purchase_date,
        qualifying_date=lot.qualifying_date,
        shares=lot.shares,
        subscription_price=lot.subscription_price,
        purchase_fmv=lot.purchase_fmv,
        purchase_price=lot.purchase_price,
        sold_date=lot.sold_date,
        sold_price=lot.sold_price,
        notes=lot.notes,
        avg_paid_to_date=avg_paid_to_date,
        derived_qualifying_date=check.derived_qualifying_date,
        suggested_fmv=check.suggested_fmv,
        warnings=check.warnings,
        **metrics,
    )
```

In `backend/app/api/espp.py`, after the whole `_running_average_for` function, insert:

```python
async def _lot_response(db: AsyncSession, lot: EsppLot) -> LotOut:
    """A write's answer: every field the list carries, from the same readers — the
    warnings included, because a typed FMV or price that differs from the closes is kept
    and warned about, never refused (spec §4)."""
    ticker, current_price, _quoted_at = await _espp_quote(db)
    check = lot_checks(
        lot,
        await _offering_infos(db),
        await _employer_closes(db, ticker),
        await read_espp_discount(db),
    )
    return _lot_out(
        lot,
        lot_metrics(lot, current_price, clock.product_today()),
        await _running_average_for(db, lot.id),
        check,
    )
```

In `backend/app/api/espp.py`, replace:

```python
    totals = position_totals(list(zip(rows, metrics, strict=True)))
    return LotsOut(
        espp_ticker=ticker,
        current_price=current_price,
        quoted_at=quoted_at,
        lots=[
            _lot_out(lot, m, average)
            for lot, m, average in zip(rows, metrics, running_avg_paid(rows), strict=True)
        ],
```

with:

```python
    totals = position_totals(list(zip(rows, metrics, strict=True)))
    offerings = await _offering_infos(db)
    closes = await _employer_closes(db, ticker)
    discount = await read_espp_discount(db)
    return LotsOut(
        espp_ticker=ticker,
        current_price=current_price,
        quoted_at=quoted_at,
        lots=[
            _lot_out(lot, m, average, lot_checks(lot, offerings, closes, discount))
            for lot, m, average in zip(rows, metrics, running_avg_paid(rows), strict=True)
        ],
```

In `backend/app/api/espp.py`, replace:

```python
    batch.label = f"Added the lot purchased {long_day(lot.purchase_date)}"
    response.headers.update(batch_header(await batch.commit()))
    _ticker, current_price, _quoted_at = await _espp_quote(db)
    return _lot_out(
        lot,
        lot_metrics(lot, current_price, clock.product_today()),
        await _running_average_for(db, lot.id),
    )
```

with:

```python
    batch.label = f"Added the lot purchased {long_day(lot.purchase_date)}"
    response.headers.update(batch_header(await batch.commit()))
    return await _lot_response(db, lot)
```

In `backend/app/api/espp.py`, replace:

```python
    batch.label = f"Edited the lot purchased {long_day(lot.purchase_date)}"
    response.headers.update(batch_header(await batch.commit()))
    _ticker, current_price, _quoted_at = await _espp_quote(db)
    return _lot_out(
        lot,
        lot_metrics(lot, current_price, clock.product_today()),
        await _running_average_for(db, lot.id),
    )
```

with:

```python
    batch.label = f"Edited the lot purchased {long_day(lot.purchase_date)}"
    response.headers.update(batch_header(await batch.commit()))
    return await _lot_response(db, lot)
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py tests/test_changelog_espp.py -q -p no:cacheprovider
```

Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py app/schemas/espp.py app/api/espp.py tests/test_espp_policy_calc.py tests/test_espp_policy_api.py
git commit -m "feat(espp): lots carry the qualifying, FMV and price findings" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 6: The qualifying date on write — derive a blank one, refuse an early one (spec §2)

**Files:**
- Modify: `backend/app/schemas/espp.py` (`LotIn.qualifying_date: date | None = None`)
- Modify: `backend/app/api/espp.py` (`_validated_lot`, `create_lot`, `update_lot`)
- Test: `backend/tests/test_espp_policy_api.py`

Rules (spec §2):
- `POST /espp/lots` with a blank `qualifying_date` derives the first qualifying day from the covering offering.
  With no covering offering that is a 422: "Add the offering this purchase belongs to, or type the qualifying
  date".
- A typed date **earlier** than the first qualifying day is a 422 naming the day. A later typed date is kept:
  the user's broker record wins when it is stricter.
- `PATCH /espp/lots/{id}` runs that check only when the body carries `qualifying_date` or `purchase_date`
  (an explicit null carries nothing: it is the house no-op). A stored early date never blocks an unrelated edit;
  the list warns about it instead (Task 5).

- [ ] **Step 1: Write the failing tests.**

In `backend/tests/test_espp_policy_api.py`, replace:

```python
from datetime import date
from decimal import Decimal

from app.models import EsppLot
```

with:

```python
from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.models import EsppLot
```

Append to `backend/tests/test_espp_policy_api.py`:

```python
# --- the qualifying date on write (spec §2) ---


def lot_body(**overrides) -> dict:
    body = {
        "purchase_date": "2031-08-29",
        "shares": "100",
        "subscription_price": "40.00",
        "purchase_fmv": "52.30",
    }
    body.update(overrides)
    return body


async def test_create_lot_derives_a_blank_qualifying_date_from_the_covering_offering(auth_client):
    await add_offering(auth_client)
    created = await auth_client.post(LOTS, json=lot_body())
    assert created.status_code == 201, created.text
    # max(anniv(2030-09-03, 2), anniv(2031-08-29, 1)) + 1 day = max(2032-09-03, 2032-08-29) + 1
    assert created.json()["qualifying_date"] == "2032-09-04"

    later = await auth_client.post(
        LOTS, json=lot_body(purchase_date="2031-02-28", qualifying_date="2033-01-14")
    )
    assert later.status_code == 201, later.text
    assert later.json()["qualifying_date"] == "2033-01-14"  # a stricter broker date is kept


async def test_create_lot_refuses_a_qualifying_date_before_the_first_qualifying_day(
    auth_client, db
):
    await add_offering(auth_client)
    early = await auth_client.post(LOTS, json=lot_body(qualifying_date="2032-09-03"))
    assert early.status_code == 422
    assert early.json()["detail"] == (
        "The first qualifying day is Sep 4, 2032: more than 2 years after the offering's "
        "first trading day and more than 1 year after the purchase"
    )
    assert (await db.execute(select(EsppLot))).scalars().all() == []


async def test_create_lot_without_an_offering_needs_a_typed_qualifying_date(auth_client):
    blank = await auth_client.post(LOTS, json=lot_body())
    assert blank.status_code == 422
    assert blank.json()["detail"] == (
        "Add the offering this purchase belongs to, or type the qualifying date"
    )
    typed = await auth_client.post(LOTS, json=lot_body(qualifying_date="2032-08-30"))
    assert typed.status_code == 201, typed.text  # nothing to derive from, so it stands


async def test_patch_lot_checks_the_qualifying_date_only_when_the_body_carries_a_date(
    auth_client, db
):
    await add_offering(auth_client)
    db.add(
        EsppLot(
            purchase_date=date(2031, 8, 29),
            qualifying_date=date(2032, 9, 3),  # stored before the rule: a day early
            shares=D("100.0000"),
            subscription_price=D("40.00000"),
            purchase_fmv=D("52.30000"),
            purchase_price=D("34.00000"),
        )
    )
    await db.commit()
    lot_id = (await auth_client.get(LOTS)).json()["lots"][0]["id"]

    # An unrelated edit is never blocked by the stored early date ...
    notes = await auth_client.patch(f"{LOTS}/{lot_id}", json={"notes": "from the broker"})
    assert notes.status_code == 200, notes.text
    # ... and neither is an explicit null, the house no-op ...
    null = await auth_client.patch(f"{LOTS}/{lot_id}", json={"qualifying_date": None})
    assert null.status_code == 200, null.text
    assert null.json()["qualifying_date"] == "2032-09-03"
    # ... but a body that carries either date is checked.
    again = await auth_client.patch(f"{LOTS}/{lot_id}", json={"qualifying_date": "2032-09-03"})
    assert again.status_code == 422
    assert again.json()["detail"].startswith("The first qualifying day is Sep 4, 2032:")
    # Aug 28: max(2032-09-03, 2032-08-28) + 1 day is still Sep 4.
    moved = await auth_client.patch(f"{LOTS}/{lot_id}", json={"purchase_date": "2031-08-28"})
    assert moved.status_code == 422

    fixed = await auth_client.patch(f"{LOTS}/{lot_id}", json={"qualifying_date": "2032-09-04"})
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["warnings"] == []
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_api.py -q -p no:cacheprovider
```

Expected: FAIL — 4 failed: a blank `qualifying_date` is still a pydantic "Field required" 422 (two tests),
and the early date is still accepted (`assert 201 == 422`, `assert 200 == 422`).

- [ ] **Step 3: Implement.**

In `backend/app/schemas/espp.py`, replace:

```python
class LotIn(BaseModel):
    purchase_date: date
    qualifying_date: date
```

with:

```python
class LotIn(BaseModel):
    purchase_date: date
    # Omitted means "the first qualifying day" — the router derives it from the covering
    # offering (2026-12-06 spec §2); a typed date earlier than that is a 422.
    qualifying_date: date | None = None
```

In `backend/app/api/espp.py`, replace:

```python
    ceil2,
    last_weekday_of,
    lot_checks,
```

with:

```python
    ceil2,
    covering_offering,
    first_qualifying_day,
    last_weekday_of,
    lot_checks,
```

In `backend/app/api/espp.py`, replace the whole `_validated_lot` function with:

```python
def _validated_lot(
    purchase_date: date,
    qualifying_date: date | None,
    shares: Decimal,
    subscription_price: Decimal,
    purchase_fmv: Decimal,
    purchase_price: Decimal | None,
    sold_date: date | None,
    sold_price: Decimal | None,
    discount: Decimal,
    offerings: list[OfferingInfo],
    check_qualifying: bool = True,
) -> dict:
    """One lot's stored columns, validated as a WHOLE row (Plan 4 house law) so a PATCH
    can hand over the merged values and get the same cross-field rules as a POST.

    The qualifying date (rule H, 2026-12-06 spec §2): blank derives the first qualifying
    day from the covering offering; a typed date EARLIER than it is refused, because a
    sale between the two would be labelled qualifying when it is not; a later one is kept
    (a broker record that is stricter wins). With no covering offering a typed date only
    has to be on or after the purchase. `check_qualifying` is False for a PATCH that
    carries neither date, so a stored early date never blocks an unrelated edit — the
    lots list warns about it instead.

    Raises before it returns anything, so a rejected request leaves no partial state.
    """
    require_reasonable_date(purchase_date, "purchase_date")
    covering = covering_offering(offerings, purchase_date)
    first_day = (
        None if covering is None else first_qualifying_day(purchase_date, covering.offering_start)
    )
    if qualifying_date is None:
        if first_day is None:
            raise HTTPException(
                status_code=422,
                detail="Add the offering this purchase belongs to, or type the qualifying date",
            )
        qualifying_date = first_day
    require_reasonable_date(qualifying_date, "qualifying_date")
    if qualifying_date < purchase_date:
        raise HTTPException(
            status_code=422, detail="qualifying_date must be on or after purchase_date"
        )
    if check_qualifying and first_day is not None and qualifying_date < first_day:
        raise HTTPException(
            status_code=422,
            detail=(
                f"The first qualifying day is {long_day(first_day)}: more than 2 years after "
                "the offering's first trading day and more than 1 year after the purchase"
            ),
        )
    quantity = _positive_shares(shares, "shares")
    subscription = _positive_price(subscription_price, "subscription_price")
    fmv = _positive_price(purchase_fmv, "purchase_fmv")
    if purchase_price is None:
        # The plan's price (rule C): (1 - discount) x the lower price, ROUNDED UP to the
        # cent, stored at the column's 5 dp. Both operands are already positive, so this
        # is at least 0.01. A typed price is kept as typed (a pre-split lot's is 5 dp).
        price = _quantize5(
            ceil2((Decimal("1") - discount) * min(subscription, fmv)), "purchase_price"
        )
    else:
        price = _positive_price(purchase_price, "purchase_price")
    # A half-filled disposition is the one shape the computed columns cannot read.
    if (sold_date is None) != (sold_price is None):
        raise HTTPException(status_code=422, detail="sold_date and sold_price must be set together")
    if sold_date is not None:
        require_reasonable_date(sold_date, "sold_date")
        if sold_date < purchase_date:
            raise HTTPException(
                status_code=422, detail="sold_date must be on or after purchase_date"
            )
        sold_price = _positive_price(sold_price, "sold_price")
    return {
        "purchase_date": purchase_date,
        "qualifying_date": qualifying_date,
        "shares": quantity,
        "subscription_price": subscription,
        "purchase_fmv": fmv,
        "purchase_price": price,
        "sold_date": sold_date,
        "sold_price": sold_price,
    }
```

In `backend/app/api/espp.py`, replace:

```python
        sold_price=body.sold_price,
        discount=await read_espp_discount(db),
    )
```

with:

```python
        sold_price=body.sold_price,
        discount=await read_espp_discount(db),
        offerings=await _offering_infos(db),
    )
```

In `backend/app/api/espp.py`, replace:

```python
    provided = body.model_dump(exclude_unset=True)
    fields = _validated_lot(
```

with:

```python
    provided = body.model_dump(exclude_unset=True)
    # Spec §2: the qualifying rule runs only when the body CARRIES a date — an explicit
    # null is the house no-op, so it carries nothing.
    dates_sent = any(provided.get(key) is not None for key in ("purchase_date", "qualifying_date"))
    fields = _validated_lot(
```

In `backend/app/api/espp.py`, replace:

```python
        sold_price=provided.get("sold_price", lot.sold_price),
        discount=await read_espp_discount(db),
    )
```

with:

```python
        sold_price=provided.get("sold_price", lot.sold_price),
        discount=await read_espp_discount(db),
        offerings=await _offering_infos(db),
        check_qualifying=dates_sent,
    )
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_api.py tests/test_espp_api.py tests/test_changelog_espp.py -q -p no:cacheprovider
```

Expected: PASS. The existing lot tests store no offering, so their typed dates only meet the old
"on or after the purchase" rule.

- [ ] **Step 5: Commit.**

```bash
git add app/schemas/espp.py app/api/espp.py tests/test_espp_policy_api.py
git commit -m "feat(espp): derive the first qualifying day and refuse an earlier one (rule H)" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 7: Offering findings — the grant date and its close (spec §3)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (`OfferingCheck`, `offering_checks`)
- Modify: `backend/app/schemas/espp.py` (`OfferingOut` += `warnings`, `suggested_start`, `suggested_price`)
- Modify: `backend/app/api/espp.py` (`_offering_out`, `_offering_response`; the list/create/update
  offering routes answer through them)
- Test: `backend/tests/test_espp_policy_calc.py`, `backend/tests/test_espp_policy_api.py`

Rule A: an offering's grant date is its first trading day and its subscription price is that day's close.
Writes stay permissive (the user may know better than the stored history); a start or price the closes
disagree with is stored as typed and warned about, with the stored values offered as suggestions. Quiet when
the history does not reach back to the start, or holds no close in the 10 days after it.

- [ ] **Step 1: Write the failing tests.**

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- offerings against the stored closes (spec §3) ---

# Fri Aug 30, 2030 closes at 39.50; Sat 31, Sun Sep 1 and Labor Day (Mon Sep 2) have no
# close; Tue Sep 3 closes at 40.00.
GRANT_CLOSES = calc.EmployerCloses(
    [(date(2030, 8, 30), D("39.5000")), (date(2030, 9, 3), D("40.0000"))]
)


def test_offering_checks_move_a_non_trading_start_to_the_first_trading_day_and_its_close():
    check = calc.offering_checks(date(2030, 9, 1), D("39.50000"), GRANT_CLOSES)
    assert (check.suggested_start, check.suggested_price) == (date(2030, 9, 3), D("40.00000"))
    assert check.warnings == [
        "Sep 1, 2030 was not a trading day — the offering's grant date is its first trading "
        "day, Sep 3, 2030",
        "Subscription price is the close on the grant date: $40.00 on Sep 3, 2030",
    ]


def test_offering_checks_allow_half_a_cent_off_the_close():
    # |40.005 - 40.00| = 0.005: not MORE than half a cent.
    quiet = calc.offering_checks(date(2030, 9, 3), D("40.00500"), GRANT_CLOSES)
    assert quiet == calc.OfferingCheck(None, None, [])
    off = calc.offering_checks(date(2030, 9, 3), D("40.00600"), GRANT_CLOSES)
    assert (off.suggested_start, off.suggested_price) == (None, D("40.00000"))
    assert off.warnings == [
        "Subscription price is the close on the grant date: $40.00 on Sep 3, 2030"
    ]


def test_offering_checks_stay_quiet_when_the_closes_cannot_tell():
    # Thu Aug 29, 2030 is before the oldest stored close: nothing to compare against.
    assert calc.offering_checks(date(2030, 8, 29), D("1.00"), GRANT_CLOSES).warnings == []
    # No close from Sep 4 through Sep 14 (Sep 4 + 10 days).
    assert calc.offering_checks(date(2030, 9, 4), D("1.00"), GRANT_CLOSES).warnings == []
    assert calc.offering_checks(date(2030, 9, 3), D("1.00"), calc.EmployerCloses()).warnings == []
```

Append to `backend/tests/test_espp_policy_api.py`:

```python
# --- offerings: rule A against the stored closes (spec §3) ---


async def test_offering_writes_store_what_was_typed_and_answer_with_the_grant_day_close(
    auth_client, db
):
    # Fri Aug 30, 2030 closes at 39.50; the weekend and Labor Day (Mon Sep 2) have no
    # close; Tue Sep 3 closes at 40.00.
    await seed_acme(db, closes={"2030-08-30": "39.5000", "2030-09-03": "40.0000"})
    created = await auth_client.post(
        OFFERINGS, json={"offering_start": "2030-09-01", "subscription_price": "39.50"}
    )
    assert created.status_code == 201, created.text  # permissive: stored as typed
    body = created.json()
    assert (body["offering_start"], body["subscription_price"]) == ("2030-09-01", "39.50000")
    assert (body["suggested_start"], body["suggested_price"]) == ("2030-09-03", "40.00000")
    assert body["warnings"] == [
        "Sep 1, 2030 was not a trading day — the offering's grant date is its first trading "
        "day, Sep 3, 2030",
        "Subscription price is the close on the grant date: $40.00 on Sep 3, 2030",
    ]
    assert (await auth_client.get(OFFERINGS)).json()[0]["warnings"] == body["warnings"]

    fixed = await auth_client.patch(
        f"{OFFERINGS}/{body['id']}",
        json={"offering_start": "2030-09-03", "subscription_price": "40.00"},
    )
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["warnings"] == []
    assert (fixed.json()["suggested_start"], fixed.json()["suggested_price"]) == (None, None)


async def test_offering_findings_stay_quiet_without_an_employer_ticker(auth_client):
    created = await auth_client.post(
        OFFERINGS, json={"offering_start": "2030-09-01", "subscription_price": "39.50"}
    )
    assert created.status_code == 201, created.text
    assert created.json()["warnings"] == []
    assert (created.json()["suggested_start"], created.json()["suggested_price"]) == (None, None)
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py -q -p no:cacheprovider
```

Expected: FAIL — 5 failed: the three pure tests with `AttributeError: module 'app.services.espp_calc' has no
attribute 'offering_checks'` (or `'OfferingCheck'`), the two API tests with `KeyError` on the new fields.

- [ ] **Step 3: Implement.**

Append to `backend/app/services/espp_calc.py`:

```python
@dataclass(frozen=True)
class OfferingCheck:
    suggested_start: date | None
    suggested_price: Decimal | None
    warnings: list[str]


def offering_checks(
    offering_start: date, subscription_price: Decimal, closes: EmployerCloses
) -> OfferingCheck:
    """Rule A against the stored closes (spec §3): the grant date is the offering's first
    trading day and the subscription price is that day's close. Quiet when the history does
    not reach back to the start, or holds no close in the 10 days after it."""
    if closes.oldest_day is None or closes.oldest_day > offering_start:
        return OfferingCheck(None, None, [])
    first = closes.first_close_on_or_after(offering_start)
    if first is None:
        return OfferingCheck(None, None, [])
    grant_day, close = first
    warnings: list[str] = []
    suggested_start = None
    if grant_day != offering_start:
        suggested_start = grant_day
        warnings.append(
            f"{long_day(offering_start)} was not a trading day — the offering's grant date "
            f"is its first trading day, {long_day(grant_day)}"
        )
    suggested_price = None
    if abs(subscription_price - close) > HALF_CENT:
        suggested_price = price5(close)
        warnings.append(
            "Subscription price is the close on the grant date: "
            f"{price_text(close)} on {long_day(grant_day)}"
        )
    return OfferingCheck(suggested_start, suggested_price, warnings)
```

In `backend/app/schemas/espp.py`, replace:

```python
    offering_start: date
    subscription_price: Decimal
    notes: str | None


class PeriodIn(BaseModel):
```

with:

```python
    offering_start: date
    subscription_price: Decimal
    notes: str | None
    # Rule A against the stored closes (2026-12-06 spec §3; espp_calc.offering_checks): the
    # grant date is the first trading day, the subscription price that day's close.
    warnings: list[str]
    suggested_start: date | None
    suggested_price: Decimal | None


class PeriodIn(BaseModel):
```

In `backend/app/api/espp.py`, replace:

```python
    lot_metrics,
    plan_year_rows,
```

with:

```python
    lot_metrics,
    offering_checks,
    plan_year_rows,
```

In `backend/app/api/espp.py`, after the whole `_get_offering` function, insert:

```python
def _offering_out(offering: EsppOffering, closes: EmployerCloses) -> OfferingOut:
    check = offering_checks(offering.offering_start, offering.subscription_price, closes)
    return OfferingOut(
        id=offering.id,
        offering_start=offering.offering_start,
        subscription_price=offering.subscription_price,
        notes=offering.notes,
        warnings=check.warnings,
        suggested_start=check.suggested_start,
        suggested_price=check.suggested_price,
    )


async def _offering_response(db: AsyncSession, offering: EsppOffering) -> OfferingOut:
    """Create and update stay permissive (spec §3): a start or price the closes disagree
    with is stored and warned about in the answer."""
    return _offering_out(offering, await _employer_closes(db, await read_employer_ticker(db)))
```

In `backend/app/api/espp.py`, replace the whole `list_offerings` function with:

```python
@router.get("/offerings", response_model=list[OfferingOut])
async def list_offerings(db: AsyncSession = Depends(get_db)) -> list[OfferingOut]:
    # Ascending offering_start: display order, and the modeler's first-purchase-year
    # math reads offerings[0] as the earliest (resolution itself is order-free).
    closes = await _employer_closes(db, await read_employer_ticker(db))
    offerings = (
        await db.execute(select(EsppOffering).order_by(EsppOffering.offering_start))
    ).scalars()
    return [_offering_out(offering, closes) for offering in offerings]
```

In `backend/app/api/espp.py`, inside `create_offering`, replace the line containing `) -> EsppOffering:` with:

```python
) -> OfferingOut:
```

In `backend/app/api/espp.py`, inside `create_offering`, replace the line containing `    return offering` with:

```python
    return await _offering_response(db, offering)
```

In `backend/app/api/espp.py`, inside `update_offering`, replace the line containing `) -> EsppOffering:` with:

```python
) -> OfferingOut:
```

In `backend/app/api/espp.py`, inside `update_offering`, replace the line containing `    return offering` with:

```python
    return await _offering_response(db, offering)
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py tests/test_changelog_espp.py -q -p no:cacheprovider
```

Expected: PASS. No existing test compares a whole offering payload; the CRUD round trip and the changelog
batches read single fields.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py app/schemas/espp.py app/api/espp.py tests/test_espp_policy_calc.py tests/test_espp_policy_api.py
git commit -m "feat(espp): offering findings against the grant-day close (rule A)" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 8: The importer stores the first qualifying day when the sheet's is earlier (spec §2)

**Files:**
- Modify: `backend/app/importer/apply.py` (`_first_qualifying_or_sheet`; `apply_espp` reads the offerings)
- Modify: `backend/app/models/comp.py` (two comments only: the lot price columns and the `EsppOffering`
  docstring, which said the importer never READS offerings)
- Test: `backend/tests/test_importer_apply.py`

`parse_espp` stays as it is (it parses; it has no database). `apply_espp` reads the stored offerings — it still
never writes them, which `test_importer_never_writes_espp_offerings` keeps pinning — and replaces a sheet
qualifying date that is earlier than the derived first qualifying day, with a report warning naming both. A
later or equal sheet date is kept, and a lot no stored offering covers keeps the sheet's date.

The workbook fixture (`tests/workbook_builder.py`) holds two lots: purchased Thu Feb 29, 2024 with the sheet
qualifying date 2025-09-01, and Fri Aug 30, 2024 with 2026-02-28. The tests below add only an invented offering.

- [ ] **Step 1: Write the failing tests.**

In `backend/tests/test_importer_apply.py`, after the whole `test_apply_espp_warns_on_stale_period_rows` function, insert:

```python
async def test_apply_espp_replaces_a_qualifying_date_before_the_first_qualifying_day(db):
    """Rule H (2026-12-06 spec §2): a qualifying disposition is a sale MORE than 2 years
    after the grant date and more than 1 year after the purchase. A sheet date earlier than
    that first qualifying day is replaced by it, and the report names both; a later sheet
    date is kept. The offering is read, never written."""
    from app.importer.apply import apply_espp
    from app.importer.parsers import parse_espp
    from app.models import EsppLot

    # Invented: an offering whose first trading day was Friday, Sep 1, 2023.
    db.add(EsppOffering(offering_start=date(2023, 9, 1), subscription_price=Decimal("40.00")))
    await db.commit()

    report = SheetReport()
    await apply_espp(db, parse_espp(sheets()["ESPP"]), report)
    await db.commit()
    stored = {
        lot.purchase_date: lot.qualifying_date
        for lot in (await db.execute(select(EsppLot))).scalars()
    }
    # Feb 29, 2024: max(anniv(2023-09-01, 2) = 2025-09-01, anniv(2024-02-29, 1) = 2025-02-28)
    # + 1 day = 2025-09-02. The sheet's 2025-09-01 is a day early.
    assert stored[date(2024, 2, 29)] == date(2025, 9, 2)
    # Aug 30, 2024: max(2025-09-01, 2025-08-30) + 1 = 2025-09-02; the sheet's 2026-02-28 is
    # later, so it stays.
    assert stored[date(2024, 8, 30)] == date(2026, 2, 28)
    assert [w for w in report.warnings if "qualifying date" in w] == [
        "ESPP: lot 2024-02-29 qualifying date 2025-09-01 is earlier than its first qualifying "
        "day 2025-09-02 (more than 2 years after the offering's first trading day and more "
        "than 1 year after the purchase) — stored 2025-09-02"
    ]
    assert report.entities["espp_lots"].creates == 2

    # Re-import: the stored date already IS the derived one, so both lots skip.
    report2 = SheetReport()
    await apply_espp(db, parse_espp(sheets()["ESPP"]), report2)
    await db.commit()
    assert report2.entities["espp_lots"].skips == 2
    assert (await db.execute(select(EsppOffering))).scalars().all()[0].subscription_price == (
        Decimal("40.00000")
    )


async def test_apply_espp_keeps_the_sheet_qualifying_date_without_a_covering_offering(db):
    """No stored offering starts on or before the purchase, so there is no grant date to
    derive from: the sheet's date is stored as it is, with no warning."""
    from app.importer.apply import apply_espp
    from app.importer.parsers import parse_espp
    from app.models import EsppLot

    # Invented: an offering that starts AFTER both workbook purchases covers neither.
    db.add(EsppOffering(offering_start=date(2024, 9, 3), subscription_price=Decimal("40.00")))
    await db.commit()

    report = SheetReport()
    await apply_espp(db, parse_espp(sheets()["ESPP"]), report)
    await db.commit()
    lot = (
        await db.execute(select(EsppLot).where(EsppLot.purchase_date == date(2024, 2, 29)))
    ).scalar_one()
    assert lot.qualifying_date == date(2025, 9, 1)  # the sheet's, untouched
    assert not [w for w in report.warnings if "qualifying date" in w]
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest "tests/test_importer_apply.py::test_apply_espp_replaces_a_qualifying_date_before_the_first_qualifying_day" "tests/test_importer_apply.py::test_apply_espp_keeps_the_sheet_qualifying_date_without_a_covering_offering" -q -p no:cacheprovider
```

Expected: FAIL — 1 failed, 1 passed: the sheet's 2025-09-01 is stored as it is
(`assert datetime.date(2025, 9, 1) == datetime.date(2025, 9, 2)`). The second test is a guard that
passes before and after.

- [ ] **Step 3: Implement.**

In `backend/app/importer/apply.py`, replace:

```python
from app.importer.parsers import (
    ParsedEspp,
    ParsedFocalHistory,
```

with:

```python
from app.importer.parsers import (
    ParsedEspp,
    ParsedEsppLot,
    ParsedFocalHistory,
```

In `backend/app/importer/apply.py`, replace:

```python
    EsppLot,
    EsppPeriod,
```

with:

```python
    EsppLot,
    EsppOffering,
    EsppPeriod,
```

In `backend/app/importer/apply.py`, replace:

```python
from app.services import clock
from app.services.month_review import day_label
```

with:

```python
from app.services import clock
from app.services.espp_calc import OfferingInfo, covering_offering, first_qualifying_day
from app.services.month_review import day_label
```

In `backend/app/importer/apply.py`, replace:

```python
async def apply_espp(db: AsyncSession, parsed: ParsedEspp, report: SheetReport) -> None:
    lot_counts = report.counts("espp_lots")
    period_counts = report.counts("espp_periods")

    existing_lots = {
        lot.purchase_date: lot for lot in (await db.execute(select(EsppLot))).scalars()
    }
    for lot in parsed.lots:
        fields = {
            "qualifying_date": lot.qualifying_date,
```

with:

```python
def _first_qualifying_or_sheet(
    lot: ParsedEsppLot, offerings: list[OfferingInfo], report: SheetReport
) -> date:
    """Rule H (2026-12-06 spec §2): the sheet's qualifying date, unless it is EARLIER than
    the first qualifying day the covering offering derives — a sale between the two would
    be labelled qualifying when it is not, so the derived day is stored and the report
    names both. A later or equal sheet date is kept; with no covering offering there is
    nothing to derive from, so the sheet's date stands."""
    covering = covering_offering(offerings, lot.purchase_date)
    if covering is None:
        return lot.qualifying_date
    derived = first_qualifying_day(lot.purchase_date, covering.offering_start)
    if lot.qualifying_date >= derived:
        return lot.qualifying_date
    report.warnings.append(
        f"ESPP: lot {lot.purchase_date.isoformat()} qualifying date "
        f"{lot.qualifying_date.isoformat()} is earlier than its first qualifying day "
        f"{derived.isoformat()} (more than 2 years after the offering's first trading day "
        f"and more than 1 year after the purchase) — stored {derived.isoformat()}"
    )
    return derived


async def apply_espp(db: AsyncSession, parsed: ParsedEspp, report: SheetReport) -> None:
    lot_counts = report.counts("espp_lots")
    period_counts = report.counts("espp_periods")

    existing_lots = {
        lot.purchase_date: lot for lot in (await db.execute(select(EsppLot))).scalars()
    }
    # READ-only: offerings stay dashboard-only (the importer never writes them), but the
    # covering offering's start is the grant date every qualifying date derives from.
    offerings = [
        OfferingInfo(offering_start=row.offering_start, subscription_price=row.subscription_price)
        for row in (await db.execute(select(EsppOffering))).scalars()
    ]
    for lot in parsed.lots:
        fields = {
            "qualifying_date": _first_qualifying_or_sheet(lot, offerings, report),
```

Two comments in `backend/app/models/comp.py` describe the old world. The lot columns' comment justified 5 dp
with an example that is no longer how a price is derived (rule C rounds up to the cent); the real reason is a
pre-split lot's split-adjusted price. The `EsppOffering` docstring said the importer never READS the table and
that periods resolve by `period_start`.

In `backend/app/models/comp.py`, replace the lines from `# Numeric(14,5), not (14,4): the sheet's purchase price` through `— 4 dp would break cent-exact cost-basis reconciliation.` with:

```python
    # Numeric(14,5), not (14,4): a lot bought before a stock split carries its
    # split-adjusted price (61.23 / 8 = 7.65375 after a 2-for-1 and a 4-for-1), and 4 dp
    # would break cent-exact cost-basis reconciliation for it.
```

In `backend/app/models/comp.py`, replace:

```python
    Dashboard-only — the workbook has no offerings concept, so the importer never reads
    or writes this table (rsu_grants' posture, pinned by test). Purchase periods link to
    offerings BY DATE, never FK: a period's offering is the row with the greatest
    offering_start <= period_start (espp_calc.plan_year_rows), so adding an offering
    retroactively re-prices later periods with zero re-linking and a mid-cycle reset is
    just another row.
```

with:

```python
    Dashboard-only — the workbook has no offerings concept, so the importer never writes
    this table (rsu_grants' posture, pinned by test); it only READS it, because a lot's
    first qualifying day derives from its covering offering (2026-12-06 spec §2). Purchases
    link to offerings BY DATE, never FK: a purchase's offering is the row with the greatest
    offering_start <= its purchase date (espp_calc.covering_offering), and offering_start
    is the grant date — the offering's first trading day. Adding an offering therefore
    re-prices later purchases with zero re-linking, and a mid-cycle reset is just another
    row.
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_importer_apply.py tests/test_models_comp.py -q -p no:cacheprovider
```

Expected: PASS — including `test_importer_never_writes_espp_offerings`: its import now reads the offering and
still leaves every column as it was.

- [ ] **Step 5: Commit.**

```bash
git add app/importer/apply.py app/models/comp.py tests/test_importer_apply.py
git commit -m "feat(espp): import stores the first qualifying day over an earlier sheet date" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 9: The price-reset watch on the lots list and the modeler (spec §5)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (`RESET_WINDOW_DAYS`, `BelowSubscription`, `ResetSuggestion`,
  `ResetWatch`, `purchase_dates`, `reset_watch`, `reset_watch_warning`)
- Modify: `backend/app/schemas/espp.py` (`BelowSubscriptionOut`, `ResetSuggestionOut`, `ResetWatchOut`;
  `LotsOut.reset_watch`, `ModelerOut.reset_watch`)
- Modify: `backend/app/api/espp.py` (`_reset_watch_out`; `list_lots` and `modeler` carry the watch; the
  modeler reads its offerings through `_offering_infos`)
- Test: `backend/tests/test_espp_policy_calc.py`, `backend/tests/test_espp_policy_api.py`,
  `backend/tests/test_espp_api.py` (one existing pin)

Rule K: the plan documents only link to the price-reset rule, so the watch suggests and never assumes.
- `below_subscription`: the next purchase on or after today, when the latest quote is below its covering
  subscription price. `gap_pct = (subscription - quote) / subscription` at 6 dp, a fraction like every other
  `_pct6` value.
- `suggested_offerings`: each past purchase whose stored close was below its covering subscription price,
  unless an offering already starts within the 45 days after it. The suggestion starts on the first trading day
  on or after the 1st of the next month (from the closes; else that 1st), priced at that day's close (else null).
- The purchases it looks at: the recorded lots, the stored periods' purchase dates, and the calendar's Feb/Aug
  purchases (last weekday of the month) for this year and next.
- The modeler adds the banner's sentence (without its pointer to the plan's page) as a warning when the modeled
  year is the next purchase's year or later; earlier years are not affected by that purchase.

Dates used below: Mon Dec 8, 2031 is the pinned today. The last weekdays are Fri Feb 28, 2031, Fri Aug 29, 2031,
Fri Feb 27, 2032 (Feb 28 and 29 are a weekend) and Tue Aug 31, 2032. Mon Sep 1, 2031 is Labor Day, so Tue Sep 2
is September's first trading day. Aug 29 + 45 days = Oct 13, 2031.

- [ ] **Step 1: Write the failing tests.**

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- the price-reset watch (spec §5) ---

WATCH_TODAY = date(2031, 12, 8)  # a Monday
# Feb 28, 2031 closed at 52.30; Aug 29, 2031 at 38.00, below FIRST's 40.00; Mon Sep 1 was
# Labor Day, so September's first close is Tue Sep 2 at 37.50.
WATCH_CLOSES = calc.EmployerCloses(
    [
        (date(2031, 2, 28), D("52.3000")),
        (date(2031, 8, 29), D("38.0000")),
        (date(2031, 9, 2), D("37.5000")),
    ]
)


def test_purchase_dates_add_this_and_next_years_calendar_purchases():
    dates = calc.purchase_dates([date(2030, 8, 30)], [date(2031, 2, 28)], WATCH_TODAY)
    assert dates == {
        date(2030, 8, 30),  # the lot
        date(2031, 2, 28),  # the period end, and Feb 2031's last weekday
        date(2031, 8, 29),
        date(2032, 2, 27),
        date(2032, 8, 31),
    }


def test_reset_watch_flags_the_next_purchase_below_its_subscription_price():
    purchases = calc.purchase_dates([], [], WATCH_TODAY)
    watch = calc.reset_watch([FIRST], purchases, WATCH_CLOSES, D("36.00"), WATCH_TODAY)
    below = watch.below_subscription
    # The next purchase on or after Dec 8, 2031 is Feb 27, 2032, covered by FIRST at 40.00.
    assert (below.purchase_date, below.subscription_price, below.quote) == (
        date(2032, 2, 27),
        D("40.00"),
        D("36.00"),
    )
    assert str(below.gap_pct) == "0.100000"  # (40.00 - 36.00) / 40.00
    # Aug 29, 2031 closed at 38.00 < 40.00 and no offering starts by Oct 13: suggest Tue
    # Sep 2 at its close. Feb 28, 2031 closed above 40.00, so it suggests nothing.
    assert watch.suggested_offerings == [
        calc.ResetSuggestion(date(2031, 8, 29), date(2031, 9, 2), D("37.50000"))
    ]
    assert str(watch.suggested_offerings[0].subscription_price) == "37.50000"


def test_reset_watch_suggests_nothing_once_the_reset_offering_is_stored():
    reset = calc.OfferingInfo(offering_start=date(2031, 9, 2), subscription_price=D("37.50"))
    purchases = calc.purchase_dates([], [], WATCH_TODAY)
    watch = calc.reset_watch([FIRST, reset], purchases, WATCH_CLOSES, D("36.00"), WATCH_TODAY)
    assert watch.suggested_offerings == []  # Sep 2 is within 45 days after Aug 29
    # Feb 27, 2032 is now covered by the reset at 37.50: (37.50 - 36.00) / 37.50 = 0.04.
    assert watch.below_subscription.subscription_price == D("37.50")
    assert str(watch.below_subscription.gap_pct) == "0.040000"


def test_reset_watch_falls_back_to_the_1st_when_no_close_is_stored_for_the_next_month():
    closes = calc.EmployerCloses([(date(2031, 8, 29), D("38.0000"))])
    watch = calc.reset_watch([FIRST], {date(2031, 8, 29)}, closes, None, WATCH_TODAY)
    assert watch.below_subscription is None  # no quote, nothing to compare
    assert watch.suggested_offerings == [
        calc.ResetSuggestion(date(2031, 8, 29), date(2031, 9, 1), None)
    ]


def test_reset_watch_stays_quiet_at_the_subscription_price_or_without_an_offering():
    purchases = calc.purchase_dates([], [], WATCH_TODAY)
    empty = calc.ResetWatch(None, [])
    at_price = calc.reset_watch([FIRST], purchases, calc.EmployerCloses(), D("40.00"), WATCH_TODAY)
    assert at_price == empty  # 40.00 is not below 40.00
    assert calc.reset_watch([], purchases, WATCH_CLOSES, D("36.00"), WATCH_TODAY) == empty


def test_reset_watch_warning_names_the_ticker_the_prices_and_the_purchase():
    below = calc.BelowSubscription(date(2032, 2, 27), D("40.00000"), D("36.0000"), D("0.100000"))
    assert calc.reset_watch_warning(below, "ACME") == (
        "ACME $36.00 is below your $40.00 subscription price. If the Feb 27, 2032 purchase "
        "closes below it, the plan's reset rule may move you to the next offering"
    )
    assert calc.reset_watch_warning(below, None).startswith("The stock $36.00 is below your")
```

In `backend/tests/test_espp_policy_api.py`, after the line containing `OFFERINGS = "/api/v1/espp/offerings"`, insert:

```python
MODELER = "/api/v1/espp/modeler"
```

Append to `backend/tests/test_espp_policy_api.py`:

```python
# --- the price-reset watch (spec §5) ---

# Feb 28, 2031 closed at 52.30; Aug 29, 2031 at 38.00, below the 40.00 subscription price;
# Mon Sep 1 was Labor Day, so September's first close is Tue Sep 2 at 37.50.
WATCH_CLOSES = {"2031-02-28": "52.3000", "2031-08-29": "38.0000", "2031-09-02": "37.5000"}
RESET_LINE = (
    "ACME $36.00 is below your $40.00 subscription price. If the Feb 27, 2032 purchase "
    "closes below it, the plan's reset rule may move you to the next offering"
)


async def test_lots_and_modeler_carry_the_reset_watch(auth_client, db, monkeypatch):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=WATCH_CLOSES)
    await add_offering(auth_client)
    watch = {
        "below_subscription": {
            "purchase_date": "2032-02-27",  # the next purchase on or after Mon Dec 8, 2031
            "subscription_price": "40.00000",
            "quote": "36.0000",
            "gap_pct": "0.100000",  # (40.00 - 36.00) / 40.00
        },
        "suggested_offerings": [
            {
                "after_purchase": "2031-08-29",
                "offering_start": "2031-09-02",
                "subscription_price": "37.50000",
            }
        ],
    }
    assert (await auth_client.get(LOTS)).json()["reset_watch"] == watch

    this_year = (await auth_client.get(MODELER)).json()
    assert this_year["reset_watch"] == watch
    assert RESET_LINE not in this_year["warnings"]  # 2031 is before the Feb 2032 purchase
    next_year = (await auth_client.get(MODELER, params={"year": 2032})).json()
    assert RESET_LINE in next_year["warnings"]

    # Storing the reset offering answers the suggestion and re-prices the next purchase.
    await add_offering(auth_client, start="2031-09-02", price="37.50")
    after = (await auth_client.get(LOTS)).json()["reset_watch"]
    assert after["suggested_offerings"] == []
    below = after["below_subscription"]
    # (37.50 - 36.00) / 37.50 = 0.04
    assert (below["subscription_price"], below["gap_pct"]) == ("37.50000", "0.040000")
```

One existing pin changes: the empty book's lots envelope now carries an empty watch.

In `backend/tests/test_espp_api.py`, inside `test_lots_list_is_empty_before_anything_is_stored`, after the line containing `"lots": [],`, insert:

```python
        "reset_watch": {"below_subscription": None, "suggested_offerings": []},
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py -q -p no:cacheprovider
```

Expected: FAIL — 8 failed: six pure tests with `AttributeError` (`purchase_dates`, `reset_watch`,
`ResetWatch`, `BelowSubscription`), `test_lots_and_modeler_carry_the_reset_watch` with `KeyError: 'reset_watch'`,
and `test_lots_list_is_empty_before_anything_is_stored` (the envelope has no `reset_watch`).

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, replace:

```python
HALF_CENT = Decimal("0.005")
```

with:

```python
HALF_CENT = Decimal("0.005")
# An offering stored within this many days after a purchase is that purchase's reset
# offering already, so the watch suggests nothing for it (spec §5).
RESET_WINDOW_DAYS = 45
```

Append to `backend/app/services/espp_calc.py`:

```python
@dataclass(frozen=True)
class BelowSubscription:
    purchase_date: date
    subscription_price: Decimal
    quote: Decimal
    gap_pct: Decimal  # (subscription - quote) / subscription, 6 dp


@dataclass(frozen=True)
class ResetSuggestion:
    after_purchase: date
    offering_start: date
    subscription_price: Decimal | None


@dataclass(frozen=True)
class ResetWatch:
    below_subscription: BelowSubscription | None
    suggested_offerings: list[ResetSuggestion]


def purchase_dates(
    lot_dates: Iterable[date], period_ends: Iterable[date], today: date
) -> set[date]:
    """Every purchase the reset watch looks at: the recorded lots, the stored periods'
    purchase dates and the plan calendar's Feb/Aug purchases for this year and next."""
    calendar_days = {
        last_weekday_of(year, month) for year in (today.year, today.year + 1) for month in (2, 8)
    }
    return set(lot_dates) | set(period_ends) | calendar_days


def reset_watch(
    offerings: Sequence[OfferingInfo],
    purchases: Iterable[date],
    closes: EmployerCloses,
    quote: Decimal | None,
    today: date,
) -> ResetWatch:
    """Rule K (spec §5): the plan documents only LINK to the price-reset rule, so this
    watches and suggests — it never assumes a reset.
      - below_subscription: the next purchase (on or after `today`) and its covering
        subscription price, when the latest quote is below that price.
      - suggested_offerings: each past purchase whose stored close was below its covering
        subscription price, unless an offering already starts within 45 days after it. The
        suggestion is the first trading day on or after the 1st of the next month (from the
        closes; else that 1st) at that day's close (else None)."""
    days = sorted(set(purchases))
    below = None
    upcoming = [day for day in days if day >= today]
    if upcoming and quote is not None and quote > 0:
        covering = covering_offering(offerings, upcoming[0])
        if covering is not None and quote < covering.subscription_price:
            below = BelowSubscription(
                purchase_date=upcoming[0],
                subscription_price=covering.subscription_price,
                quote=quote,
                gap_pct=_pct6((covering.subscription_price - quote) / covering.subscription_price),
            )
    suggestions: list[ResetSuggestion] = []
    for day in days:
        if day >= today:
            continue
        covering = covering_offering(offerings, day)
        close = closes.close_on(day)
        if covering is None or close is None or close >= covering.subscription_price:
            continue
        window_end = day + timedelta(days=RESET_WINDOW_DAYS)
        if any(day < o.offering_start <= window_end for o in offerings):
            continue
        first_day = first_of_next_month(day)
        found = closes.first_close_on_or_after(first_day)
        suggestions.append(
            ResetSuggestion(
                after_purchase=day,
                offering_start=first_day if found is None else found[0],
                subscription_price=None if found is None else price5(found[1]),
            )
        )
    return ResetWatch(below, suggestions)


def reset_watch_warning(below: BelowSubscription, ticker: str | None) -> str:
    """The modeler's line for below_subscription — the page banner's text without its
    pointer to the plan's price-reset page (spec §5)."""
    return (
        f"{ticker or 'The stock'} {price_text(below.quote)} is below your "
        f"{price_text(below.subscription_price)} subscription price. If the "
        f"{long_day(below.purchase_date)} purchase closes below it, the plan's reset rule may "
        "move you to the next offering"
    )
```

In `backend/app/schemas/espp.py`, replace:

```python
class LotsOut(BaseModel):
```

with:

```python
class BelowSubscriptionOut(BaseModel):
    """The next purchase while the latest quote sits below its subscription price."""

    purchase_date: date
    subscription_price: Decimal
    quote: Decimal
    gap_pct: Decimal  # (subscription - quote) / subscription, 6 dp


class ResetSuggestionOut(BaseModel):
    """A reset offering the stored closes say may be missing — the "Add reset offering"
    prefill. subscription_price is null when no close is stored for that day yet."""

    after_purchase: date
    offering_start: date
    subscription_price: Decimal | None


class ResetWatchOut(BaseModel):
    """The price-reset watch (2026-12-06 spec §5): it suggests, it never assumes."""

    below_subscription: BelowSubscriptionOut | None
    suggested_offerings: list[ResetSuggestionOut]


class LotsOut(BaseModel):
```

In `backend/app/schemas/espp.py`, replace:

```python
    totals: LotTotalsOut


class OfferingIn(BaseModel):
```

with:

```python
    totals: LotTotalsOut
    reset_watch: ResetWatchOut


class OfferingIn(BaseModel):
```

In `backend/app/schemas/espp.py`, replace:

```python
    periods: list[ModelerPeriodOut]
    totals: ModelerTotalsOut
```

with:

```python
    periods: list[ModelerPeriodOut]
    totals: ModelerTotalsOut
    reset_watch: ResetWatchOut
```

In `backend/app/api/espp.py`, replace:

```python
from app.schemas.espp import (
    HeldTotalsOut,
```

with:

```python
from app.schemas.espp import (
    BelowSubscriptionOut,
    HeldTotalsOut,
```

In `backend/app/api/espp.py`, replace:

```python
    PeriodUpdate,
    SoldTotalsOut,
)
```

with:

```python
    PeriodUpdate,
    ResetSuggestionOut,
    ResetWatchOut,
    SoldTotalsOut,
)
```

In `backend/app/api/espp.py`, replace:

```python
    OfferingInfo,
    StoredPeriod,
```

with:

```python
    OfferingInfo,
    ResetWatch,
    StoredPeriod,
```

In `backend/app/api/espp.py`, replace:

```python
    position_totals,
    run_modeler,
```

with:

```python
    position_totals,
    purchase_dates,
    reset_watch,
    reset_watch_warning,
    run_modeler,
```

In `backend/app/api/espp.py`, after the whole `_offering_infos` function, insert:

```python
def _reset_watch_out(watch: ResetWatch) -> ResetWatchOut:
    below = watch.below_subscription
    return ResetWatchOut(
        below_subscription=(
            None
            if below is None
            else BelowSubscriptionOut(
                purchase_date=below.purchase_date,
                subscription_price=below.subscription_price,
                quote=below.quote,
                gap_pct=below.gap_pct,
            )
        ),
        suggested_offerings=[
            ResetSuggestionOut(
                after_purchase=item.after_purchase,
                offering_start=item.offering_start,
                subscription_price=item.subscription_price,
            )
            for item in watch.suggested_offerings
        ],
    )
```

In `backend/app/api/espp.py`, replace:

```python
    discount = await read_espp_discount(db)
    return LotsOut(
```

with:

```python
    discount = await read_espp_discount(db)
    period_ends = (await db.execute(select(EsppPeriod.period_end))).scalars().all()
    watch = reset_watch(
        offerings,
        purchase_dates([lot.purchase_date for lot in rows], period_ends, today),
        closes,
        current_price,
        today,
    )
    return LotsOut(
```

In `backend/app/api/espp.py`, replace:

```python
            held=HeldTotalsOut(**totals["held"]), sold=SoldTotalsOut(**totals["sold"])
        ),
    )
```

with:

```python
            held=HeldTotalsOut(**totals["held"]), sold=SoldTotalsOut(**totals["sold"])
        ),
        reset_watch=_reset_watch_out(watch),
    )
```

The modeler reads the same offerings, lots and closes.

In `backend/app/api/espp.py`, replace:

```python
    offerings = list(
        (await db.execute(select(EsppOffering).order_by(EsppOffering.offering_start))).scalars()
    )
    today = clock.product_today()
```

with:

```python
    offerings = await _offering_infos(db)
    lot_dates = [lot.purchase_date for lot in await _ordered_lots(db)]
    today = clock.product_today()
```

In `backend/app/api/espp.py`, replace:

```python
        [
            OfferingInfo(
                offering_start=row.offering_start, subscription_price=row.subscription_price
            )
            for row in offerings
        ],
        latest_price,
        sub_override,
    )
```

with:

```python
        offerings,
        latest_price,
        sub_override,
    )
```

In `backend/app/api/espp.py`, replace:

```python
    result = run_modeler(rows, purchase_fmv=fmv, carry_forward=carry, discount=discount)
```

with:

```python
    result = run_modeler(rows, purchase_fmv=fmv, carry_forward=carry, discount=discount)
    watch = reset_watch(
        offerings,
        purchase_dates(lot_dates, [p.period_end for p in stored], today),
        await _employer_closes(db, ticker),
        latest_price,
        today,
    )
    below = watch.below_subscription
    if below is not None and target_year >= below.purchase_date.year:
        warnings.append(reset_watch_warning(below, ticker))
```

In `backend/app/api/espp.py`, replace:

```python
            total_refund=result.totals.total_refund,
        ),
    )
```

with:

```python
            total_refund=result.totals.total_refund,
        ),
        reset_watch=_reset_watch_out(watch),
    )
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py tests/test_changelog_espp.py -q -p no:cacheprovider
```

Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py app/schemas/espp.py app/api/espp.py tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py
git commit -m "feat(espp): price-reset watch on the lots list and the modeler (rule K)" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 10: The planner models recorded purchases (spec §6, pure)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (`PCT9_ZERO`, `RecordedLot`, the `RowPlan` fields, `plan_year_rows`)
- Test: `backend/tests/test_espp_policy_calc.py`

`plan_year_rows` gains two keyword arguments, `lots` and `today`. The callers that pass neither (the calendar
generator, the pace walk, `api/paycheck.py` — all E2's) get exactly the two rows they always got; the new
`RowPlan` fields have defaults, so every other constructor builds the row it always built.

The rows of a year:
- A stored period whose purchase date (its `period_end`) has a lot is a **recorded** row. It takes the lot's shares,
  prices and subscription price, and keeps the period's contribution inputs (`contribution_known` is true).
- A half with no stored period takes one recorded row per lot bought in it. It has no contribution inputs: they
  are zeros at the columns' scale and `contribution_known` is false. Two lots in one half are told apart by
  their purchase day in the label.
- A half with neither is derived from the latest stored period, as before, and says `illustrative: true`. In a
  year that has lots, a half whose purchase is already behind today is omitted instead: nothing was bought.
- A recorded row keeps its own subscription price under a typed `subscription_price` (the override is a what-if;
  the past has none). Its `subscription_source` is `"offering"` and `offering_start` names the covering offering
  as provenance.
- A lot no row took (its half's stored period ends on another day) is left out of the chain with a warning
  naming the fix.

- [ ] **Step 1: Write the failing tests.**

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- the planner with recorded purchases (spec §6) ---

# Two recorded purchases under FIRST (40.00): Fri Feb 28, 2031 at an FMV of 52.30, so the
# price is ceil2(0.85 x 40.00) = 34.00; Fri Aug 29, 2031 at 38.00, so ceil2(0.85 x 38.00)
# = 32.30.
LOT_FEB = calc.RecordedLot(
    purchase_date=date(2031, 2, 28),
    shares=D("441.0000"),
    subscription_price=D("40.00000"),
    purchase_fmv=D("52.30000"),
    purchase_price=D("34.00000"),
)
LOT_AUG = calc.RecordedLot(
    purchase_date=date(2031, 8, 29),
    shares=D("184.0000"),
    subscription_price=D("40.00000"),
    purchase_fmv=D("38.00000"),
    purchase_price=D("32.30000"),
)
H1_2031 = "Sep 2030–Feb 2031"
H2_2031 = "Mar–Aug 2031"


def stored_period(
    period_id: int,
    label: str,
    start: date,
    end: date,
    base: str = "60000.00",
    pct: str = "0.250000000",
) -> calc.StoredPeriod:
    return calc.StoredPeriod(
        id=period_id,
        label=label,
        period_start=start,
        period_end=end,
        semi_annual_base=D(base),
        additional_payments=D("0.00"),
        contribution_pct=D(pct),
    )


def test_a_year_with_lots_and_no_stored_periods_models_the_recorded_purchases():
    rows, warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_AUG, LOT_FEB], today=WATCH_TODAY
    )
    assert warnings == []
    assert [(r.label, r.recorded) for r in rows] == [(H1_2031, LOT_FEB), (H2_2031, LOT_AUG)]
    feb = rows[0]
    assert feb.period_id is None and not feb.stored
    assert not feb.illustrative and not feb.contribution_known
    assert (feb.period_start, feb.period_end) == (date(2030, 9, 1), date(2031, 2, 28))
    # The lot's own prices; the covering offering is provenance only.
    assert feb.subscription_price == D("40.00000")
    assert (feb.subscription_source, feb.offering_start) == ("offering", date(2030, 9, 3))
    assert (feb.purchase_fmv, feb.fmv_source) == (D("52.30000"), "lot")
    # No contribution inputs: zeros at the columns' scale.
    assert (f"{feb.semi_annual_base:f}", f"{feb.contribution_pct:f}") == ("0.00", "0.000000000")


def test_a_recorded_purchase_keeps_its_own_prices_under_a_typed_subscription_price():
    rows, _ = calc.plan_year_rows(
        2031, [], [FIRST], None, D("55.00"), lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    assert [(r.subscription_price, r.subscription_source) for r in rows] == [
        (D("40.00000"), "offering"),
        (D("40.00000"), "offering"),
    ]


def test_a_lot_year_omits_a_past_half_with_nothing_bought_and_derives_a_future_one():
    past, warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB], today=WATCH_TODAY
    )
    # Aug 29, 2031 is before Dec 8 and nothing was bought then: no row to model.
    assert [r.label for r in past] == [H1_2031]
    assert warnings == []
    # On Mon Jun 2, 2031 the August purchase is still ahead: an illustrative row, seeded
    # at 0 because nothing is stored.
    ahead, ahead_warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB], today=date(2031, 6, 2)
    )
    assert [(r.label, r.illustrative, r.recorded) for r in ahead] == [
        (H1_2031, False, LOT_FEB),
        (H2_2031, True, None),
    ]
    assert ahead_warnings == [
        "no stored purchase periods yet — derived rows are seeded at 0; edit and save them below"
    ]


def test_a_stored_period_ending_on_a_lot_is_recorded_and_keeps_its_contributions():
    stored = [stored_period(7, H1_2031, date(2030, 9, 1), date(2031, 2, 28))]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB], today=WATCH_TODAY
    )
    assert warnings == []
    assert len(rows) == 1  # Aug 29 is past and nothing was bought then
    row = rows[0]
    assert (row.period_id, row.stored, row.recorded) == (7, True, LOT_FEB)
    assert row.contribution_known
    assert (row.semi_annual_base, row.contribution_pct) == (D("60000.00"), D("0.250000000"))
    assert (row.purchase_fmv, row.fmv_source) == (D("52.30000"), "lot")


def test_a_lot_on_no_periods_purchase_date_is_left_out_with_a_warning():
    # The stored period ends Thu Feb 27, 2031; the lot was bought Fri Feb 28.
    stored = [stored_period(7, H1_2031, date(2030, 9, 1), date(2031, 2, 27))]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB], today=WATCH_TODAY
    )
    assert [(r.period_id, r.recorded) for r in rows] == [(7, None)]
    assert warnings == [
        "the lot purchased Feb 28, 2031 is on no period's purchase date, so the chain leaves "
        "it out — set its period's end to the purchase date"
    ]


def test_two_lots_in_one_half_each_get_a_row_named_by_purchase_day():
    january = calc.RecordedLot(
        purchase_date=date(2031, 1, 31),  # a Friday
        shares=D("10.0000"),
        subscription_price=D("40.00000"),
        purchase_fmv=D("45.00000"),
        purchase_price=D("34.00000"),
    )
    rows, warnings = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB, january], today=WATCH_TODAY
    )
    assert warnings == []
    assert [r.label for r in rows] == [
        "Sep 2030–Feb 2031 · Jan 31, 2031",
        "Sep 2030–Feb 2031 · Feb 28, 2031",
    ]


def test_planned_rows_say_where_their_subscription_price_came_from():
    offering_rows, _ = calc.plan_year_rows(2031, [], [FIRST], None, None)
    assert [(r.subscription_source, r.illustrative) for r in offering_rows] == [
        ("offering", True),
        ("offering", True),
    ]
    assert all(r.contribution_known for r in offering_rows)  # nothing recorded
    override_rows, _ = calc.plan_year_rows(2031, [], [FIRST], None, D("55.00"))
    assert {r.subscription_source for r in override_rows} == {"override"}
    quote_rows, _ = calc.plan_year_rows(2031, [], [], D("36.00"), None)
    assert {r.subscription_source for r in quote_rows} == {"latest_price"}
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py -q -p no:cacheprovider
```

Expected: FAIL — the module does not collect: `AttributeError: module 'app.services.espp_calc' has no attribute
'RecordedLot'` (1 error).

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, replace:

```python
RESET_WINDOW_DAYS = 45
```

with:

```python
RESET_WINDOW_DAYS = 45
# A recorded purchase with no stored period has no contribution inputs; they cross the wire
# at their columns' scale (Numeric(12,2), Numeric(10,9)), as a stored zero would.
PCT9_ZERO = Decimal("0.000000000")
```

In `backend/app/services/espp_calc.py`, after the whole `covering_offering` function, insert:

```python
@dataclass(frozen=True)
class RecordedLot:
    """One espp_lots row as the planner reads it: a purchase that happened (spec §6)."""

    purchase_date: date
    shares: Decimal
    subscription_price: Decimal
    purchase_fmv: Decimal
    purchase_price: Decimal
```

In `backend/app/services/espp_calc.py`, replace the whole `RowPlan` class with:

```python
@dataclass(frozen=True)
class RowPlan:
    """One modeler row for the target year — a stored period verbatim, a recorded purchase,
    or a derived row filling an empty half-year slot (stored=False, period_id=None; it
    materializes only when the user saves it). subscription_price is None ONLY when nothing
    could price the row (no covering offering, no quote, no override) — the router turns
    that into the 422; run_modeler refuses it as a programming error."""

    # Constructor invariant, relied on by every consumer: stored == (period_id is not None).
    period_id: int | None
    stored: bool
    label: str
    period_start: date
    period_end: date
    semi_annual_base: Decimal
    additional_payments: Decimal
    contribution_pct: Decimal
    subscription_price: Decimal | None
    offering_start: date | None  # None = quote fallback or an override priced it
    # --- 2026-12-06 spec §5, §6. The defaults keep every older constructor (the calendar's,
    # the pace walk's, the tests') building exactly the row it always built.
    # "override" | "offering" | "latest_price" | "assumed_reset"; None = not planned here.
    subscription_source: str | None = None
    # This row's own FMV and where it came from: "lot" | "close" | "override" | "quote".
    # None until price_row_fmvs runs; run_modeler then falls back to its argument.
    purchase_fmv: Decimal | None = None
    fmv_source: str | None = None
    # A derived row: seeded from the latest stored period, not a fact.
    illustrative: bool = False
    # The purchase this row IS, when one was recorded on its purchase date.
    recorded: RecordedLot | None = None

    @property
    def contribution_known(self) -> bool:
        """Contributions live on stored periods. A recorded purchase with no stored period
        behind it knows its shares and prices, but not the cash that bought them."""
        return self.recorded is None or self.stored
```

`@dataclass(frozen=True)` sits on the line above `class RowPlan` and is part of the replaced range, so the
replacement repeats it.

In `backend/app/services/espp_calc.py`, replace the whole `plan_year_rows` function with:

```python
def plan_year_rows(
    year: int,
    stored_rows: list[StoredPeriod],
    offerings: list[OfferingInfo],
    latest_quote: Decimal | None,
    subscription_override: Decimal | None,
    *,
    lots: Sequence[RecordedLot] = (),
    today: date | None = None,
) -> tuple[list[RowPlan], list[str]]:
    """The modeled year's rows: stored wins, recorded purchases are facts, derive to fill
    (spec 2026-08-23 §3.3, 2026-12-06 §6).

    `stored_rows` is EVERY stored period in chain order (period_end, id) — the whole list,
    not just the year's, because derived rows seed base/additional/pct from the latest
    stored period overall. Slots: H1 = period_end month 1–6 (the Feb purchase), H2 = 7–12
    (Aug). A half with more than one stored row is anomalous data and passes through
    verbatim with no derived filling — a GET never rejects what is stored.

    `lots` are the recorded purchases (any year; only `year`'s are read). A stored period
    whose purchase date has a lot becomes a RECORDED row: the lot's shares, prices and
    subscription, the period's contributions. A half with no stored period takes one
    recorded row per lot bought in it. A half with neither is derived (illustrative) —
    unless the year has lots and the half's purchase is already behind `today`: nothing was
    bought then, so there is nothing to model. Callers that pass no lots (the calendar, the
    pace walk) get exactly the two rows they always got.
    """
    warnings: list[str] = []
    year_lots = sorted(
        (lot for lot in lots if lot.purchase_date.year == year),
        key=lambda lot: lot.purchase_date,
    )
    lot_on = {lot.purchase_date: lot for lot in year_lots}

    def resolve(label: str, purchase_date: date) -> tuple[Decimal | None, date | None, str]:
        sub, off_start = _resolve_subscription(
            offerings, purchase_date, latest_quote, subscription_override
        )
        if subscription_override is not None:
            return sub, off_start, "override"
        if off_start is not None:
            return sub, off_start, "offering"
        if sub is not None:
            warnings.append(
                f"no offering covers {label}; subscription defaulted to the latest quote"
            )
        return sub, off_start, "latest_price"

    def recorded_row(
        lot: RecordedLot,
        *,
        period_id: int | None,
        label: str,
        period_start: date,
        base: Decimal,
        additional: Decimal,
        pct: Decimal,
    ) -> RowPlan:
        # A purchase that happened keeps its own subscription price: the override is a
        # what-if, and the past has none. The covering offering is provenance only.
        covering = covering_offering(offerings, lot.purchase_date)
        return RowPlan(
            period_id=period_id,
            stored=period_id is not None,
            label=label,
            period_start=period_start,
            period_end=lot.purchase_date,
            semi_annual_base=base,
            additional_payments=additional,
            contribution_pct=pct,
            subscription_price=lot.subscription_price,
            offering_start=None if covering is None else covering.offering_start,
            subscription_source="offering",
            purchase_fmv=lot.purchase_fmv,
            fmv_source="lot",
            recorded=lot,
        )

    def planned(row: StoredPeriod) -> RowPlan:
        lot = lot_on.get(row.period_end)
        if lot is not None:
            return recorded_row(
                lot,
                period_id=row.id,
                label=row.label,
                period_start=row.period_start,
                base=row.semi_annual_base,
                additional=row.additional_payments,
                pct=row.contribution_pct,
            )
        sub, off_start, source = resolve(row.label, row.period_end)
        return RowPlan(
            period_id=row.id,
            stored=True,
            label=row.label,
            period_start=row.period_start,
            period_end=row.period_end,
            semi_annual_base=row.semi_annual_base,
            additional_payments=row.additional_payments,
            contribution_pct=row.contribution_pct,
            subscription_price=sub,
            offering_start=off_start,
            subscription_source=source,
        )

    def unchained(rows: list[RowPlan]) -> list[RowPlan]:
        # A lot no row took sits in a half whose stored period ends on another day: the
        # chain cannot use it, and silently modeling past it would be a wrong number.
        taken = {row.recorded.purchase_date for row in rows if row.recorded is not None}
        for lot in year_lots:
            if lot.purchase_date not in taken:
                warnings.append(
                    f"the lot purchased {long_day(lot.purchase_date)} is on no period's "
                    "purchase date, so the chain leaves it out — set its period's end to "
                    "the purchase date"
                )
        return rows

    year_rows = [row for row in stored_rows if row.period_end.year == year]
    h1 = [row for row in year_rows if row.period_end.month <= 6]
    h2 = [row for row in year_rows if row.period_end.month > 6]
    if len(h1) > 1 or len(h2) > 1:
        return unchained([planned(row) for row in year_rows]), warnings

    seed = stored_rows[-1] if stored_rows else None

    def derived(label: str, start: date, end: date) -> RowPlan:
        sub, off_start, source = resolve(label, end)
        return RowPlan(
            period_id=None,
            stored=False,
            label=label,
            period_start=start,
            period_end=end,
            semi_annual_base=seed.semi_annual_base if seed else ZERO,
            additional_payments=seed.additional_payments if seed else ZERO,
            contribution_pct=seed.contribution_pct if seed else ZERO,
            subscription_price=sub,
            offering_start=off_start,
            subscription_source=source,
            illustrative=True,
        )

    def half(stored_half: list[StoredPeriod], label: str, start: date, end: date) -> list[RowPlan]:
        if stored_half:
            return [planned(stored_half[0])]
        h1_half = end.month <= 6
        bought = [lot for lot in year_lots if (lot.purchase_date.month <= 6) == h1_half]
        if bought:
            # More than one lot in a half is unusual data; each keeps its own row, told
            # apart by its purchase day.
            return [
                recorded_row(
                    lot,
                    period_id=None,
                    label=label if len(bought) == 1 else f"{label} · {long_day(lot.purchase_date)}",
                    period_start=start,
                    base=MONEY_ZERO,
                    additional=MONEY_ZERO,
                    pct=PCT9_ZERO,
                )
                for lot in bought
            ]
        if year_lots and today is not None and end < today:
            return []
        return [derived(label, start, end)]

    # The labels are the derived rows' identity in espp_periods (String(60)); the en dash
    # is the app's range separator.
    rows = [
        *half(h1, f"Sep {year - 1}–Feb {year}", date(year - 1, 9, 1), last_weekday_of(year, 2)),
        *half(h2, f"Mar–Aug {year}", date(year, 3, 1), last_weekday_of(year, 8)),
    ]
    if seed is None and any(row.illustrative for row in rows):
        # First, ahead of the rows' own warnings — the order the page has always shown.
        warnings.insert(
            0,
            "no stored purchase periods yet — derived rows are seeded at 0; "
            "edit and save them below",
        )
    return unchained(rows), warnings
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_calc.py tests/test_espp_pace.py tests/test_espp_api.py -q -p no:cacheprovider
```

Expected: PASS. The pre-existing planner, pace and modeler tests pass no lots, so their rows are unchanged.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py tests/test_espp_policy_calc.py
git commit -m "feat(espp): planner models recorded purchases as rows" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 11: The chain — per-row FMV, recorded rows, the 120,000-share cap (spec §6, pure)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (imports, `MAX_SHARES_PER_PURCHASE`, `PeriodResult`,
  `ModelerTotals`, `ModelerResult`, `_whole`, `run_modeler`, `price_row_fmvs`)
- Test: `backend/tests/test_espp_policy_calc.py`

What changes in `run_modeler`:
- **Each row has its own FMV.** `price_row_fmvs` sets it: a recorded lot's FMV (`"lot"`, already on the row);
  else the stored close on a purchase date the close history has reached (`"close"`); else the fallback — the
  typed FMV (`"override"`) or the latest quote (`"quote"`). A reached date with no close (a gap, or a stored
  period ending on a non-trading day) falls back too, with a warning. `run_modeler`'s `purchase_fmv` argument
  is only the fallback for a row that carries none, and a row with neither is a `ValueError` (the router never
  sends one). `fmv_of_shares` sums each row's shares at its own FMV.
- **Recorded rows are facts.** They take the lot's shares and price; `value_25k` = lot shares × lot subscription
  price, so the rows after continue from what was bought. With a stored period, the contribution and available
  cash are the period's, the cost is the lots table's own `half_up2(shares × price)` (so the two never drift),
  and the leftover carries or refunds like any row. A leftover below zero (the period's pay or rate is wrong) is
  clamped to 0 with a warning. Without a stored period the cash fields are `None` and nothing carries.
- **Totals:** `total_shares` and the 25k usage include every row; `total_contribution`, `out_of_pocket_cost` and
  `total_refund` sum the known ones; `contributions_complete` says whether every row's were known.
- **Rule D:** `shares = min(shares, max_shares_25k, 120000)`. Reaching the combined cap is "over the limit", so
  the leftover refunds. `max_shares_25k` keeps reporting the 25k figure.

The expected values below are computed by hand in the comments; `figures` prints a chained row in one line so
the scale of every value is checked too.

- [ ] **Step 1: Write the failing tests.**

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- the chain: per-row FMV, recorded rows, the share cap (spec §6) ---


def figures(row: calc.PeriodResult) -> str:
    """A chained row in one line: FMV, price, available, shares, 25k max, over the limit,
    cost, 25k value, carry out, refund."""
    return " ".join(
        str(value)
        for value in (
            row.purchase_fmv,
            row.purchase_price,
            row.available,
            row.shares,
            row.max_shares_25k,
            row.over_limit,
            row.cost,
            row.value_25k,
            row.carry_forward_out,
            row.refund,
        )
    )


def totals(result: calc.ModelerResult) -> str:
    """25k value, out of pocket, FMV of shares, 25k remaining, shares, contributions,
    refunds, contributions complete."""
    t = result.totals
    return " ".join(
        str(value)
        for value in (
            t.total_25k_value,
            t.out_of_pocket_cost,
            t.fmv_of_shares,
            t.remaining_25k,
            t.total_shares,
            t.total_contribution,
            t.total_refund,
            t.contributions_complete,
        )
    )


def test_price_row_fmvs_takes_the_close_on_a_reached_purchase_date_else_the_fallback():
    this_year, _ = calc.plan_year_rows(2031, [], [FIRST], None, None)  # Feb 28, Aug 29
    next_year, _ = calc.plan_year_rows(2032, [], [FIRST], None, None)  # Feb 27, Aug 31
    priced, warnings = calc.price_row_fmvs(this_year + next_year, WATCH_CLOSES, D("36.00"), "quote")
    assert warnings == []
    assert [(r.purchase_fmv, r.fmv_source) for r in priced] == [
        (D("52.3000"), "close"),
        (D("38.0000"), "close"),
        (D("36.00"), "quote"),  # 2032 is past the newest stored close (Sep 2, 2031)
        (D("36.00"), "quote"),
    ]
    typed, _ = calc.price_row_fmvs(next_year, WATCH_CLOSES, D("45.00"), "override")
    assert {(r.purchase_fmv, r.fmv_source) for r in typed} == {(D("45.00"), "override")}
    recorded, _ = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    unchanged, _ = calc.price_row_fmvs(recorded, WATCH_CLOSES, D("36.00"), "quote")
    assert unchanged == recorded  # a lot's FMV is the fact


def test_price_row_fmvs_says_when_a_reached_purchase_date_has_no_close():
    # A stored period ending on Sun Aug 31, 2031: inside the stored history (it reaches Sep
    # 2), but no close is stored for a Sunday.
    stored = [stored_period(8, H2_2031, date(2031, 3, 1), date(2031, 8, 31))]
    rows, _ = calc.plan_year_rows(2031, stored, [FIRST], None, None)
    priced, warnings = calc.price_row_fmvs(rows, WATCH_CLOSES, D("36.00"), "quote")
    assert (priced[1].purchase_fmv, priced[1].fmv_source) == (D("36.00"), "quote")
    assert warnings == [
        "no stored close on Aug 31, 2031 for Mar–Aug 2031; its FMV is the latest quote"
    ]


def test_run_modeler_prices_each_row_at_its_own_fmv():
    # Seeded from a 2030 period: 50000.00 a half at 10%, so each 2031 row contributes
    # 5000.00. Feb 28 closed at 52.30; Aug 29 is past this history, so it takes the quote.
    seed = stored_period(
        1, "Mar–Aug 2030", date(2030, 3, 1), date(2030, 8, 30), base="50000.00", pct="0.10"
    )
    rows, _ = calc.plan_year_rows(2031, [seed], [FIRST], None, None)
    closes = calc.EmployerCloses([(date(2031, 2, 28), D("52.3000"))])
    rows, _ = calc.price_row_fmvs(rows, closes, D("36.00"), "quote")
    result = calc.run_modeler(
        rows, purchase_fmv=D("36.00"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    h1, h2 = result.periods
    # H1: ceil2(0.85 x min(40.00, 52.30)) = 34.00; floor(5000.00 / 34.00) = 147 shares under
    # a floor(25000 / 40.00) = 625 limit; cost 147 x 34.00 = 4998.00; 25k value
    # 147 x 40.00 = 5880.00; carry 5000.00 - 4998.00 = 2.00.
    assert figures(h1) == "52.3000 34.00 5000.00 147 625 False 4998.00 5880.00 2.00 0.00"
    # H2: ceil2(0.85 x min(40.00, 36.00)) = 30.60; available 5000.00 + 2.00 = 5002.00;
    # floor(5002.00 / 30.60) = 163 under floor((25000 - 5880) / 40.00) = 478; cost
    # 163 x 30.60 = 4987.80; 25k value 6520.00; carry 5002.00 - 4987.80 = 14.20.
    assert figures(h2) == "36.00 30.60 5002.00 163 478 False 4987.80 6520.00 14.20 0.00"
    # FMV of shares at each row's own FMV: 147 x 52.30 + 163 x 36.00 = 7688.10 + 5868.00.
    assert totals(result) == "12400.00 9985.80 13556.10 12600.00 310 10000.00 0.00 True"


def test_run_modeler_chains_recorded_purchases_into_the_25k_cap():
    # Both periods 60000.00 at 25% (15000.00 each), each ending on its lot's purchase date.
    stored = [
        stored_period(1, H1_2031, date(2030, 9, 1), date(2031, 2, 28)),
        stored_period(2, H2_2031, date(2031, 3, 1), date(2031, 8, 29)),
    ]
    rows, warnings = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    assert warnings == []
    result = calc.run_modeler(
        rows, purchase_fmv=D("36.00"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    h1, h2 = result.periods
    # H1: the lot's 441 shares at 34.00; cost 441 x 34.00 = 14994.00 of 15000.00, so 6.00
    # carries; 25k value 441 x 40.00 = 17640.00.
    assert figures(h1) == "52.30000 34.00000 15000.00 441 625 False 14994.00 17640.00 6.00 0.00"
    # H2: floor((25000 - 17640) / 40.00) = 184 = the lot's shares, so the cap binds: cost
    # 184 x 32.30 = 5943.20 of 15006.00 and 15006.00 - 5943.20 = 9062.80 is refunded.
    assert figures(h2) == "38.00000 32.30000 15006.00 184 184 True 5943.20 7360.00 0.00 9062.80"
    assert (h1.shares_before_limit, h2.shares_before_limit) == (441, 464)  # floor(15006/32.30)
    # FMV of shares: 441 x 52.30 + 184 x 38.00 = 23064.30 + 6992.00 = 30056.30.
    assert totals(result) == "25000.00 20937.20 30056.30 0.00 625 30000.00 9062.80 True"


def test_run_modeler_takes_a_recorded_purchase_without_a_period_as_shares_only():
    rows, _ = calc.plan_year_rows(
        2031, [], [FIRST], None, None, lots=[LOT_FEB, LOT_AUG], today=WATCH_TODAY
    )
    result = calc.run_modeler(
        rows, purchase_fmv=D("36.00"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    h1, h2 = result.periods
    assert figures(h1) == "52.30000 34.00000 None 441 625 False None 17640.00 None None"
    assert figures(h2) == "38.00000 32.30000 None 184 184 True None 7360.00 None None"
    assert h1.contribution is None
    # The cash sums cover no row, so they are 0.00 and the totals say they are incomplete.
    assert totals(result) == "25000.00 0.00 30056.30 0.00 625 0.00 0.00 False"


def test_run_modeler_caps_a_purchase_at_120000_shares():
    row = calc.RowPlan(
        period_id=None,
        stored=False,
        label=H2_2031,
        period_start=date(2031, 3, 1),
        period_end=date(2031, 8, 29),
        semi_annual_base=D("200000.00"),
        additional_payments=D("0.00"),
        contribution_pct=D("0.25"),
        subscription_price=D("0.20"),
        offering_start=None,
    )
    result = calc.run_modeler(
        [row], purchase_fmv=D("0.25"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    (only,) = result.periods
    # ceil2(0.85 x 0.20) = 0.17; floor(50000.00 / 0.17) = 294117 shares of cash, the 25k
    # limit allows floor(25000 / 0.20) = 125000, and the plan caps a purchase at 120000.
    # Cost 120000 x 0.17 = 20400.00; 25k value 120000 x 0.20 = 24000.00; the cap binds, so
    # 50000.00 - 20400.00 = 29600.00 is refunded.
    assert only.shares_before_limit == 294117
    assert figures(only) == "0.25 0.17 50000.00 120000 125000 True 20400.00 24000.00 0.00 29600.00"


def test_run_modeler_clamps_a_recorded_purchase_its_period_could_not_have_paid_for():
    # 4000.00 at 25% puts in 1000.00; the lot cost 441 x 34.00 = 14994.00.
    stored = [stored_period(1, H1_2031, date(2030, 9, 1), date(2031, 2, 28), base="4000.00")]
    rows, _ = calc.plan_year_rows(
        2031, stored, [FIRST], None, None, lots=[LOT_FEB], today=WATCH_TODAY
    )
    result = calc.run_modeler(
        rows, purchase_fmv=D("36.00"), carry_forward=D("0.00"), discount=DISCOUNT
    )
    assert (result.periods[0].carry_forward_out, result.periods[0].refund) == (
        D("0.00"),
        D("0.00"),
    )
    assert result.warnings == [
        "Sep 2030–Feb 2031: the recorded purchase cost $14,994.00, more than the $1,000.00 "
        "its stored period put in — check the period's pay and rate"
    ]


def test_run_modeler_refuses_a_row_without_an_fmv():
    rows, _ = calc.plan_year_rows(2032, [], [FIRST], None, None)
    with pytest.raises(ValueError, match="without an FMV"):
        calc.run_modeler(rows, purchase_fmv=None, carry_forward=D("0.00"), discount=DISCOUNT)
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py -q -p no:cacheprovider
```

Expected: FAIL — 8 failed: three with `AttributeError: module 'app.services.espp_calc' has no attribute
'price_row_fmvs'`, three with `AttributeError: 'PeriodResult' object has no attribute 'purchase_fmv'`, the clamp
test because the old chain re-prices the recorded row from its contributions (a carry of 20.80, not 0.00), and
the no-FMV test with a `TypeError` inside `min` instead of the `ValueError`.

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, replace:

```python
from dataclasses import dataclass
```

with:

```python
from dataclasses import dataclass, field, replace
```

In `backend/app/services/espp_calc.py`, replace:

```python
ANNUAL_LIMIT = Decimal("25000.00")
```

with:

```python
ANNUAL_LIMIT = Decimal("25000.00")
# Rule D: the plan buys at most this many shares for one person on one purchase date.
MAX_SHARES_PER_PURCHASE = 120_000
```

In `backend/app/services/espp_calc.py`, replace the whole `PeriodResult` class with:

```python
@dataclass(frozen=True)
class PeriodResult:
    period: RowPlan
    eligible_earnings: Decimal
    # None only on a recorded purchase with no stored period (contribution_known False).
    contribution: Decimal | None
    available: Decimal | None
    purchase_price: Decimal
    shares_before_limit: int
    unused_25k: Decimal  # the limit remaining at the START of this period
    max_shares_25k: int
    over_limit: bool
    # A whole count — a recorded lot's stored shares are whole too, unless hand-typed.
    shares: int | Decimal
    cost: Decimal | None
    carry_forward_out: Decimal | None
    refund: Decimal | None
    value_25k: Decimal
    purchase_fmv: Decimal  # the FMV this row was priced at (its own, else the argument)
```

In `backend/app/services/espp_calc.py`, replace the whole `ModelerTotals` class with:

```python
@dataclass(frozen=True)
class ModelerTotals:
    total_25k_value: Decimal
    out_of_pocket_cost: Decimal
    fmv_of_shares: Decimal
    remaining_25k: Decimal
    # 2026-09-07 spec §3.3 — the chain meter's labels and tiles, exposed so no client sums.
    total_shares: int | Decimal
    total_contribution: Decimal
    total_refund: Decimal
    # 2026-12-06 spec §6: the cash sums cover the rows whose contributions are known; this
    # says whether that was every row.
    contributions_complete: bool
```

In `backend/app/services/espp_calc.py`, replace the whole `ModelerResult` class with:

```python
@dataclass(frozen=True)
class ModelerResult:
    purchase_fmv: Decimal | None
    carry_forward: Decimal
    periods: list[PeriodResult]
    totals: ModelerTotals
    warnings: list[str] = field(default_factory=list)


def _whole(shares: Decimal) -> int | Decimal:
    """A stored share count as the chain counts shares: an int when whole (the wire then
    reads "441", not "441.0000"), else the exact Decimal a hand-typed fraction holds."""
    return int(shares) if shares == shares.to_integral_value() else shares.normalize()
```

In `backend/app/services/espp_calc.py`, replace the whole `run_modeler` function with:

```python
def run_modeler(
    rows: list[RowPlan],
    purchase_fmv: Decimal | None,
    carry_forward: Decimal,
    discount: Decimal,
) -> ModelerResult:
    """The sheet's chained per-period model over ONE calendar year.

    The subscription price is PER ROW — offerings resolve it per purchase (2026-08-23
    spec §4), so a mid-cycle reset year chains two different prices. So is the FMV
    (2026-12-06 spec §6): a row priced by price_row_fmvs carries its own, and
    `purchase_fmv` is only the fallback for a row that carries none. `rows` must already
    be the target year's, in chain order; every row must be priced (the router 422s
    unpriced rows before calling). `discount` is the plan's fraction — 0.15 = 15 % off —
    and is the caller's to supply.

    The two branches are the whole model. Under the limit, the leftover cash CARRIES into
    the next period; at or over it, the purchase is capped and the leftover is REFUNDED
    instead (nothing carries). The cap is the smaller of `max_shares_25k` and the plan's
    120,000 shares per purchase date (rule D). The trigger is `>=`, not `>`, so a purchase
    that exactly exhausts the limit refunds its change.

    A RECORDED row is a fact, not a model: it takes the lot's shares and price, and its
    25k value is lot shares x lot subscription price, so the rows after it continue from
    what was bought. Its cash fields come from its stored period; without one they are
    None (contribution_known False) and nothing carries out of it.
    """
    unused = ANNUAL_LIMIT
    carry = carry_forward
    results: list[PeriodResult] = []
    warnings: list[str] = []
    for row in rows:
        if row.subscription_price is None:
            raise ValueError(f"unpriced row {row.label!r} reached run_modeler")
        fmv = row.purchase_fmv if row.purchase_fmv is not None else purchase_fmv
        if fmv is None:
            raise ValueError(f"row {row.label!r} reached run_modeler without an FMV")
        eligible = row.semi_annual_base + row.additional_payments
        # The 25k limit is valued at the SUBSCRIPTION price, never at the discounted
        # purchase price — that is what makes max_shares_25k bite before the cash does.
        max_shares = floor_int(unused / row.subscription_price)
        cap = min(max_shares, MAX_SHARES_PER_PURCHASE)
        if row.recorded is not None:
            lot = row.recorded
            purchase_price = lot.purchase_price
            shares: int | Decimal = _whole(lot.shares)
            value_25k = half_up2(lot.shares * lot.subscription_price)
            if row.contribution_known:
                contribution = half_up2(eligible * row.contribution_pct)
                available = contribution + carry
                shares_before_limit = (
                    floor_int(available / purchase_price) if purchase_price > 0 else int(shares)
                )
                over_limit = shares_before_limit >= cap
                # The lots table's own cost (lot_metrics' cost_basis), so the two never drift.
                cost = half_up2(lot.shares * purchase_price)
                left = available - cost
                if left < 0:
                    warnings.append(
                        f"{row.label}: the recorded purchase cost {price_text(cost)}, more "
                        f"than the {price_text(available)} its stored period put in — check "
                        "the period's pay and rate"
                    )
                    left = ZERO
                carry_next = ZERO if over_limit else left
                carry_out = half_up2(carry_next)
                refund = half_up2(left if over_limit else ZERO)
            else:
                contribution = available = cost = carry_out = refund = None
                shares_before_limit = int(shares)
                over_limit = lot.shares >= cap
                carry_next = ZERO
        else:
            # (1 - discount) x min(sub, fmv), rounded UP to a cent (rule C) — per period,
            # per its offering, at the plan's own rate (spec §1.5).
            purchase_price = ceil2((ONE - discount) * min(row.subscription_price, fmv))
            contribution = half_up2(eligible * row.contribution_pct)
            available = contribution + carry
            shares_before_limit = floor_int(available / purchase_price)
            over_limit = shares_before_limit >= cap
            shares = min(shares_before_limit, cap)
            cost = ceil2(Decimal(shares) * purchase_price)
            value_25k = half_up2(Decimal(shares) * row.subscription_price)
            # ONE expression for "what rolls into the next period": the reported
            # carry_forward_out and the chained `carry` must never be able to drift apart.
            carry_next = ZERO if over_limit else available - cost
            carry_out = half_up2(carry_next)
            refund = half_up2(available - cost if over_limit else ZERO)
        results.append(
            PeriodResult(
                period=row,
                eligible_earnings=eligible,
                contribution=contribution,
                available=available,
                purchase_price=purchase_price,
                shares_before_limit=shares_before_limit,
                unused_25k=unused,
                max_shares_25k=max_shares,
                over_limit=over_limit,
                shares=shares,
                cost=cost,
                carry_forward_out=carry_out,
                refund=refund,
                value_25k=value_25k,
                purchase_fmv=fmv,
            )
        )
        unused = unused - value_25k
        carry = carry_next

    total_value = half_up2(sum((row.value_25k for row in results), ZERO))
    return ModelerResult(
        purchase_fmv=purchase_fmv,
        carry_forward=carry_forward,
        periods=results,
        totals=ModelerTotals(
            total_25k_value=total_value,
            out_of_pocket_cost=half_up2(
                sum((row.cost for row in results if row.cost is not None), ZERO)
            ),
            # Each row's shares at ITS purchase FMV (spec §6) — r31's every-share-at-one-FMV
            # quirk retired with the single knob.
            fmv_of_shares=half_up2(
                sum((Decimal(row.shares) * row.purchase_fmv for row in results), ZERO)
            ),
            remaining_25k=half_up2(ANNUAL_LIMIT - total_value),
            total_shares=sum((row.shares for row in results), 0),
            total_contribution=half_up2(
                sum((row.contribution for row in results if row.contribution is not None), ZERO)
            ),
            total_refund=half_up2(
                sum((row.refund for row in results if row.refund is not None), ZERO)
            ),
            contributions_complete=all(row.period.contribution_known for row in results),
        ),
        warnings=warnings,
    )


def price_row_fmvs(
    rows: list[RowPlan],
    closes: EmployerCloses,
    fallback: Decimal | None,
    fallback_source: str,
) -> tuple[list[RowPlan], list[str]]:
    """Each row's own purchase FMV (rule B, spec §6): a recorded lot's FMV (already on the
    row); else the stored close on a purchase date the history has reached; else
    `fallback` — the typed FMV (`fallback_source` "override") or the latest quote
    ("quote"). The knob therefore moves only purchases that have not happened. A purchase
    date the history has reached but holds no close for (a gap, or a stored period ending
    on a non-trading day) falls back too, and says so."""
    priced: list[RowPlan] = []
    warnings: list[str] = []
    for row in rows:
        if row.recorded is not None:
            priced.append(row)
            continue
        reached = closes.newest_day is not None and row.period_end <= closes.newest_day
        close = closes.close_on(row.period_end) if reached else None
        if close is not None:
            priced.append(replace(row, purchase_fmv=close, fmv_source="close"))
            continue
        if reached:
            what = "typed FMV" if fallback_source == "override" else "latest quote"
            warnings.append(
                f"no stored close on {long_day(row.period_end)} for {row.label}; "
                f"its FMV is the {what}"
            )
        priced.append(
            replace(
                row,
                purchase_fmv=fallback,
                fmv_source=None if fallback is None else fallback_source,
            )
        )
    return priced, warnings
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_calc.py tests/test_espp_api.py tests/test_espp_pace.py -q -p no:cacheprovider
```

Expected: PASS. The pre-existing chain tests price every row at one FMV, where the per-row sum equals the old
`total_shares × purchase_fmv`; the router does not read the new fields until Task 12.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py tests/test_espp_policy_calc.py
git commit -m "feat(espp): chain each row at its own FMV, recorded rows as facts, 120k cap" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 12: The modeler endpoint — recorded rows, per-row FMVs, summaries (spec §6, §14)

**Files:**
- Modify: `backend/app/schemas/espp.py` (`ModelerPeriodOut`, `ModelerTotalsOut`, `ModelerOut` sources)
- Modify: `backend/app/api/espp.py` (imports, `_recorded`, `_summary`, the whole `modeler`)
- Test: `backend/tests/test_espp_policy_api.py`, `backend/tests/test_espp_api.py` (two existing pins)

The router now hands `plan_year_rows` the lots and the product day, prices each row's FMV from the stored closes,
and puts the new fields on the wire:
- per row: `subscription_source`, `purchase_fmv`, `fmv_source`, `recorded`, `contribution_known`, `illustrative`;
  `contribution`, `available`, `cost`, `carry_forward_out` and `refund` are nullable (null only when
  `contribution_known` is false);
- `totals.contributions_complete`;
- `fmv_source` and `price_source` at the payload level summarize the rows: the shared source when every row
  agrees (`"override"`, or `"latest_price"` for the quote), else `"mixed"`. A year priced from lots and closes is
  therefore `"mixed"` — the rows say which. `subscription_source` keeps its four values the same way.
- `quoted_at` is set only when some row actually fell back to the quote. The payload's `purchase_fmv` echoes the
  fallback (the knob, else the quote); a year with neither is still the 422 that names `purchase_fmv`.
- Year chips add the years that have recorded purchases.
- The chain's warnings (a missing close, an unchained lot, an overdrawn period) join the planner's.

- [ ] **Step 1: Write the failing tests.**

In `backend/tests/test_espp_policy_api.py`, after the line containing `MODELER = "/api/v1/espp/modeler"`, insert:

```python
PERIODS = "/api/v1/espp/periods"
```

Append to `backend/tests/test_espp_policy_api.py`:

```python
# --- the modeler: recorded purchases and per-row FMVs (spec §6) ---

# Fri Feb 28, 2031 closed at 52.30 and Fri Aug 29, 2031 at 38.00.
LOT_CLOSES = {"2031-02-28": "52.3000", "2031-08-29": "38.0000"}


async def add_lots(auth_client, feb_shares: str = "441", aug_shares: str = "184") -> None:
    """The two recorded purchases under the 40.00 offering, at the plan's prices:
    ceil2(0.85 x min(40.00, 52.30)) = 34.00 and ceil2(0.85 x min(40.00, 38.00)) = 32.30."""
    for day, shares, fmv in (
        ("2031-02-28", feb_shares, "52.30"),
        ("2031-08-29", aug_shares, "38.00"),
    ):
        resp = await auth_client.post(
            LOTS,
            json={
                "purchase_date": day,
                "shares": shares,
                "subscription_price": "40.00",
                "purchase_fmv": fmv,
            },
        )
        assert resp.status_code == 201, resp.text


async def add_period(auth_client, label: str, start: str, end: str, base: str, pct: str) -> None:
    resp = await auth_client.post(
        PERIODS,
        json={
            "label": label,
            "period_start": start,
            "period_end": end,
            "semi_annual_base": base,
            "contribution_pct": pct,
        },
    )
    assert resp.status_code == 201, resp.text


def chain_row(row: dict) -> str:
    """A modeler row's chain in one line: FMV, price, available, shares, 25k max, over the
    limit, cost, 25k value, carry out, refund."""
    keys = (
        "purchase_fmv",
        "purchase_price",
        "available",
        "shares",
        "max_shares_25k",
        "over_limit",
        "cost",
        "value_25k",
        "carry_forward_out",
        "refund",
    )
    return " ".join(str(row[key]) for key in keys)


async def test_modeler_models_a_lot_only_year_from_the_recorded_purchases(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=LOT_CLOSES)
    await add_offering(auth_client)
    await add_lots(auth_client)

    body = (await auth_client.get(MODELER)).json()  # 2031: lots, no stored periods
    assert body["subscription_source"] == "offering"
    assert (body["fmv_source"], body["price_source"]) == ("mixed", "mixed")  # the lots'
    assert body["quoted_at"] is None  # the quote priced nothing
    assert body["purchase_fmv"] == "36.0000"  # the fallback, unused by these rows
    assert body["available_years"] == [2031, 2032]
    assert body["warnings"] == []
    feb, aug = body["periods"]
    assert feb["recorded"] is True and feb["contribution_known"] is False
    assert feb["illustrative"] is False and feb["stored"] is False and feb["id"] is None
    assert (feb["subscription_source"], feb["fmv_source"]) == ("offering", "lot")
    assert (feb["semi_annual_base"], feb["contribution_pct"]) == ("0.00", "0.000000000")
    assert chain_row(feb) == "52.30000 34.00000 None 441 625 False None 17640.00 None None"
    # floor((25000 - 17640) / 40.00) = 184: the August lot reaches the limit exactly.
    assert chain_row(aug) == "38.00000 32.30000 None 184 184 True None 7360.00 None None"
    assert body["totals"] == {
        "total_25k_value": "25000.00",
        "out_of_pocket_cost": "0.00",
        "fmv_of_shares": "30056.30",  # 441 x 52.30 + 184 x 38.00 = 23064.30 + 6992.00
        "remaining_25k": "0.00",
        "total_shares": "625",
        "total_contribution": "0.00",
        "total_refund": "0.00",
        "contributions_complete": False,
    }


async def test_modeler_chains_stored_periods_through_their_recorded_purchases(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=LOT_CLOSES)
    await add_offering(auth_client)
    await add_lots(auth_client)
    # 60000.00 a half at 25% puts 15000.00 into each purchase.
    await add_period(auth_client, "Sep 2030–Feb 2031", "2030-09-01", "2031-02-28", "60000", "0.25")
    await add_period(auth_client, "Mar–Aug 2031", "2031-03-01", "2031-08-29", "60000", "0.25")

    body = (await auth_client.get(MODELER)).json()
    assert body["warnings"] == []
    feb, aug = body["periods"]
    assert (feb["stored"], feb["recorded"], feb["contribution_known"]) == (True, True, True)
    # 441 x 34.00 = 14994.00 of 15000.00: 6.00 carries.
    assert chain_row(feb) == "52.30000 34.00000 15000.00 441 625 False 14994.00 17640.00 6.00 0.00"
    # The lot's 184 shares reach the limit: 184 x 32.30 = 5943.20 of 15006.00, and the
    # other 9062.80 is refunded.
    assert chain_row(aug) == "38.00000 32.30000 15006.00 184 184 True 5943.20 7360.00 0.00 9062.80"
    assert body["totals"] == {
        "total_25k_value": "25000.00",
        "out_of_pocket_cost": "20937.20",  # 14994.00 + 5943.20
        "fmv_of_shares": "30056.30",
        "remaining_25k": "0.00",
        "total_shares": "625",
        "total_contribution": "30000.00",
        "total_refund": "9062.80",
        "contributions_complete": True,
    }


# Both 2031 purchases are behind Dec 8 and have closes: 52.30, then 36.00.
KNOB_CLOSES = {"2031-02-28": "52.3000", "2031-08-29": "36.0000"}


async def test_the_fmv_knob_moves_only_purchases_that_have_not_happened(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=KNOB_CLOSES)
    await add_offering(auth_client)
    # 50000.00 a half at 10% puts 5000.00 into each purchase.
    await add_period(auth_client, "Sep 2030–Feb 2031", "2030-09-01", "2031-02-28", "50000", "0.10")
    await add_period(auth_client, "Mar–Aug 2031", "2031-03-01", "2031-08-29", "50000", "0.10")

    body = (await auth_client.get(MODELER, params={"purchase_fmv": "45"})).json()
    assert body["purchase_fmv"] == "45.00000"  # the knob's echo ...
    feb, aug = body["periods"]
    assert [row["fmv_source"] for row in (feb, aug)] == ["close", "close"]  # ... unused here
    # ceil2(0.85 x min(40.00, 52.30)) = 34.00: 147 shares for 4998.00; 2.00 carries.
    assert chain_row(feb) == "52.3000 34.00 5000.00 147 625 False 4998.00 5880.00 2.00 0.00"
    # ceil2(0.85 x min(40.00, 36.00)) = 30.60: 163 shares for 4987.80 of 5002.00.
    assert chain_row(aug) == "36.0000 30.60 5002.00 163 478 False 4987.80 6520.00 14.20 0.00"
    assert (body["fmv_source"], body["price_source"]) == ("mixed", "mixed")
    assert body["quoted_at"] is None
    assert body["totals"]["fmv_of_shares"] == "13556.10"  # 147 x 52.30 + 163 x 36.00

    # 2032's purchases have not happened: the knob prices them.
    ahead = (await auth_client.get(MODELER, params={"purchase_fmv": "45", "year": 2032})).json()
    assert [(row["purchase_fmv"], row["fmv_source"]) for row in ahead["periods"]] == [
        ("45.00000", "override"),
        ("45.00000", "override"),
    ]
    assert ahead["fmv_source"] == "override"
```

Two existing totals pins gain the new field.

In `backend/tests/test_espp_api.py`, inside `test_modeler_golden_chain_over_the_two_real_periods`, after the line containing `"total_refund":`, insert:

```python
        "contributions_complete": True,
```

In `backend/tests/test_espp_api.py`, inside `test_a_zero_contribution_pct_crosses_the_wire_in_plain_notation`, after the line containing `"total_refund":`, insert:

```python
        "contributions_complete": True,
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_api.py tests/test_espp_api.py -q -p no:cacheprovider
```

Expected: FAIL — 5 failed: the lot-only test because the payload's `fmv_source` is still `latest_price` (the
router passes no lots yet, so the rows are derived), the other two new tests with `KeyError: 'recorded'` and
`KeyError: 'fmv_source'`, and the two totals pins (no `contributions_complete`).

- [ ] **Step 3: Implement.**

In `backend/app/schemas/espp.py`, replace the whole `ModelerPeriodOut` class with:

```python
class ModelerPeriodOut(BaseModel):
    # Stored inputs, echoed so the card renders without a second call. id is None on a
    # DERIVED row (stored=False): it fills an empty half-year slot and materializes only
    # when the user saves it (POST /espp/periods).
    id: int | None
    stored: bool
    label: str
    period_start: date
    period_end: date
    semi_annual_base: Decimal
    additional_payments: Decimal
    contribution_pct: Pct9
    # The price THIS row was chained at, plus its provenance: offering_start is None when
    # the row fell back to the latest quote or an override priced it.
    subscription_price: Decimal
    offering_start: date | None
    subscription_source: Literal["override", "offering", "latest_price"]
    # The FMV THIS row was priced at (spec §6): a recorded lot's, the purchase-date close,
    # the typed knob or the latest quote.
    purchase_fmv: Decimal
    fmv_source: Literal["lot", "close", "override", "quote"]
    # A recorded purchase is a fact: the lot's shares, prices and 25k value. Its cash
    # fields come from its stored period; without one contribution_known is false and
    # contribution, available, cost, carry_forward_out and refund are null.
    recorded: bool
    contribution_known: bool
    # A derived row, seeded from the latest stored period rather than stored or recorded.
    illustrative: bool
    # --- computed chain (espp_calc.run_modeler)
    eligible_earnings: Decimal
    contribution: Decimal | None
    available: Decimal | None
    purchase_price: Decimal
    shares_before_limit: Decimal
    unused_25k: Decimal  # remaining limit at the START of this period
    max_shares_25k: Decimal
    over_limit: bool
    shares: Decimal
    cost: Decimal | None
    carry_forward_out: Decimal | None
    refund: Decimal | None
    value_25k: Decimal
```

In `backend/app/schemas/espp.py`, replace the whole `ModelerTotalsOut` class with:

```python
class ModelerTotalsOut(BaseModel):
    total_25k_value: Decimal
    out_of_pocket_cost: Decimal
    fmv_of_shares: Decimal
    remaining_25k: Decimal  # 25000 - total_25k_value, for the gauge
    # 2026-09-07 spec §3.3: the meter's labels and tiles, so the client sums nothing. Share
    # counts are Decimals on this wire, like the periods' — the module's one numeric type.
    total_shares: Decimal
    # The cash sums cover the rows whose contributions are known (2026-12-06 spec §6);
    # false when a recorded purchase had no stored period behind it.
    total_contribution: Decimal
    total_refund: Decimal
    contributions_complete: bool
```

In `backend/app/schemas/espp.py`, replace:

```python
    # LEGACY, kept one deploy cycle as stale-tab armor (spec §5.2): "params" iff BOTH
    # prices were overridden, else "latest_price". New UI reads the two sources below.
    price_source: Literal["params", "latest_price"]
    subscription_source: Literal["override", "offering", "latest_price", "mixed"]
    fmv_source: Literal["override", "latest_price"]
```

with:

```python
    # LEGACY, kept one deploy cycle as stale-tab armor (spec §5.2): "params" iff BOTH
    # prices were overridden, "mixed" when the rows' FMVs came from different places, else
    # "latest_price". New UI reads the two sources below.
    price_source: Literal["params", "latest_price", "mixed"]
    # Summaries of the rows' own sources: the shared one, else "mixed" (2026-12-06 spec §6).
    # fmv_source "mixed" also covers rows priced from lots and closes — the rows say which.
    subscription_source: Literal["override", "offering", "latest_price", "mixed"]
    fmv_source: Literal["override", "latest_price", "mixed"]
```

In `backend/app/schemas/espp.py`, replace:

```python
    # Server-owned year-chip list: stored period years ∪ offering-covered purchase years
    # ∪ {current, current + 1}, sorted (the frontend has no other source once
    # fetchPeriods is gone).
```

with:

```python
    # Server-owned year-chip list: stored period years ∪ recorded purchase years ∪
    # offering-covered purchase years ∪ {current, current + 1}, sorted (the frontend has no
    # other source once fetchPeriods is gone).
```

In `backend/app/api/espp.py`, replace:

```python
    OfferingInfo,
    ResetWatch,
```

with:

```python
    OfferingInfo,
    RecordedLot,
    ResetWatch,
```

In `backend/app/api/espp.py`, replace:

```python
    position_totals,
    purchase_dates,
```

with:

```python
    position_totals,
    price_row_fmvs,
    purchase_dates,
```

In `backend/app/api/espp.py`, replace:

```python
# --- modeler ---


@router.get("/modeler", response_model=ModelerOut)
```

with:

```python
# --- modeler ---


def _recorded(lot: EsppLot) -> RecordedLot:
    return RecordedLot(
        purchase_date=lot.purchase_date,
        shares=lot.shares,
        subscription_price=lot.subscription_price,
        purchase_fmv=lot.purchase_fmv,
        purchase_price=lot.purchase_price,
    )


def _summary(sources: set[str | None], words: dict[str, str]) -> str:
    """One payload-level word for the rows' own sources: the shared one when every row
    agrees and the payload vocabulary has a word for it, else "mixed"."""
    if len(sources) == 1:
        (source,) = sources
        if source in words:
            return words[source]
    return "mixed"


@router.get("/modeler", response_model=ModelerOut)
```

In `backend/app/api/espp.py`, replace the whole `modeler` function with:

```python
@router.get("/modeler", response_model=ModelerOut)
async def modeler(
    subscription_price: Decimal | None = None,
    purchase_fmv: Decimal | None = None,
    carry_forward: Decimal | None = None,
    year: YearQuery = None,
    db: AsyncSession = Depends(get_db),
) -> ModelerOut:
    """One calendar year chained against the 25k limit, rows planned by stored-wins /
    recorded-is-fact / derive-to-fill (spec 2026-08-23 §3.3, §5.2; 2026-12-06 §6).
    Nothing here is stored; a derived row materializes only when the user saves it.

    Knobs: blank subscription = per-purchase offering resolution (quote fallback +
    warning); blank FMV = the latest quote. Either FMV moves only purchases that have not
    happened — a recorded lot keeps its FMV and a past purchase takes its stored close.
    Blank carry = 0.
    """
    stored = list(
        (
            await db.execute(select(EsppPeriod).order_by(EsppPeriod.period_end, EsppPeriod.id))
        ).scalars()
    )
    offerings = await _offering_infos(db)
    lots = [_recorded(lot) for lot in await _ordered_lots(db)]
    today = clock.product_today()
    discount = await read_espp_discount(db)
    target_year = year if year is not None else today.year
    ticker, latest_price, quoted_at = await _espp_quote(db)
    if latest_price is not None and latest_price <= 0:
        # run_modeler's documented precondition is a POSITIVE price (it divides by both
        # the subscription price and the derived purchase price). A quote that cannot
        # price a purchase reads as NO quote — the 422s below then name the param that
        # fixes it, which is the honest answer and never a 500 on a GET. The typed knobs
        # keep their own `_positive_price` fence.
        latest_price, quoted_at = None, None
    # MODELER_PRICE_MAX_ABS, not the lot family's 10^9: these values are never stored, and
    # they DEFAULT to latest_prices.price — a 10^9 fence here would let the price job write
    # a quote that 422s a no-param GET. Lots keep 10^9, which is their real column limit.
    sub_override = (
        None
        if subscription_price is None
        else _positive_price(subscription_price, "subscription_price", MODELER_PRICE_MAX_ABS)
    )
    fmv_override = (
        None
        if purchase_fmv is None
        else _positive_price(purchase_fmv, "purchase_fmv", MODELER_PRICE_MAX_ABS)
    )
    fmv = fmv_override if fmv_override is not None else latest_price
    if fmv is None:
        raise HTTPException(
            status_code=422,
            detail=f"no live price for {ticker or 'the espp ticker'}; pass purchase_fmv",
        )
    carry = _non_negative_money(
        carry_forward if carry_forward is not None else ZERO, "carry_forward"
    )
    closes = await _employer_closes(db, ticker)
    stored_periods = [
        StoredPeriod(
            id=row.id,
            label=row.label,
            period_start=row.period_start,
            period_end=row.period_end,
            semi_annual_base=row.semi_annual_base,
            additional_payments=row.additional_payments,
            contribution_pct=row.contribution_pct,
        )
        for row in stored
    ]

    rows, warnings = plan_year_rows(
        target_year, stored_periods, offerings, latest_price, sub_override, lots=lots, today=today
    )
    unpriced = [row.label for row in rows if row.subscription_price is None]
    if unpriced:
        raise HTTPException(
            status_code=422,
            detail=(
                f"no offering covers {', '.join(unpriced)} and no live price for "
                f"{ticker or 'the espp ticker'}; pass subscription_price"
            ),
        )
    rows, fmv_warnings = price_row_fmvs(
        rows, closes, fmv, "override" if fmv_override is not None else "quote"
    )
    warnings.extend(fmv_warnings)

    result = run_modeler(rows, purchase_fmv=fmv, carry_forward=carry, discount=discount)
    warnings.extend(result.warnings)
    watch = reset_watch(
        offerings,
        purchase_dates([lot.purchase_date for lot in lots], [p.period_end for p in stored], today),
        closes,
        latest_price,
        today,
    )
    below = watch.below_subscription
    if below is not None and target_year >= below.purchase_date.year:
        warnings.append(reset_watch_warning(below, ticker))

    # Year chips (spec §5.2): stored years ∪ recorded years ∪ offering-covered purchase
    # years ∪ now/next.
    years = (
        {row.period_end.year for row in stored}
        | {lot.purchase_date.year for lot in lots}
        | {today.year, today.year + 1}
    )
    if offerings:
        first = offerings[0].offering_start
        # An offering's first purchase is the first Feb/Aug purchase on or after its start
        # (coverage keys on the purchase date, 2026-12-06 spec §3): a start up to the last
        # weekday of August still buys that year; any later one waits for next February.
        first_purchase_year = (
            first.year if first <= last_weekday_of(first.year, 8) else first.year + 1
        )
        years.update(range(first_purchase_year, today.year + 1))

    subscription_source = _summary(
        {row.period.subscription_source for row in result.periods},
        {"override": "override", "offering": "offering", "latest_price": "latest_price"},
    )
    fmv_source = _summary(
        {row.period.fmv_source for row in result.periods},
        {"override": "override", "quote": "latest_price"},
    )
    if sub_override is not None and fmv_source == "override":
        price_source = "params"
    elif fmv_source == "mixed":
        price_source = "mixed"
    else:
        price_source = "latest_price"
    # Provenance, not data: the quote is only behind these numbers when a value actually
    # fell back to it.
    used_quote = any(
        row.period.fmv_source == "quote" or row.period.subscription_source == "latest_price"
        for row in result.periods
    )
    return ModelerOut(
        year=target_year,
        espp_ticker=ticker,
        price_source=price_source,
        subscription_source=subscription_source,
        fmv_source=fmv_source,
        quoted_at=quoted_at if used_quote else None,
        subscription_price=sub_override,
        purchase_fmv=fmv,
        carry_forward=result.carry_forward,
        discount_pct=discount,
        available_years=sorted(years),
        warnings=warnings,
        periods=[
            ModelerPeriodOut(
                id=row.period.period_id,
                stored=row.period.stored,
                label=row.period.label,
                period_start=row.period.period_start,
                period_end=row.period.period_end,
                semi_annual_base=row.period.semi_annual_base,
                additional_payments=row.period.additional_payments,
                contribution_pct=row.period.contribution_pct,
                subscription_price=row.period.subscription_price,
                offering_start=row.period.offering_start,
                subscription_source=row.period.subscription_source,
                purchase_fmv=row.purchase_fmv,
                fmv_source=row.period.fmv_source,
                recorded=row.period.recorded is not None,
                contribution_known=row.period.contribution_known,
                illustrative=row.period.illustrative,
                eligible_earnings=row.eligible_earnings,
                contribution=row.contribution,
                available=row.available,
                purchase_price=row.purchase_price,
                shares_before_limit=row.shares_before_limit,
                unused_25k=row.unused_25k,
                max_shares_25k=row.max_shares_25k,
                over_limit=row.over_limit,
                shares=row.shares,
                cost=row.cost,
                carry_forward_out=row.carry_forward_out,
                refund=row.refund,
                value_25k=row.value_25k,
            )
            for row in result.periods
        ],
        totals=ModelerTotalsOut(
            total_25k_value=result.totals.total_25k_value,
            out_of_pocket_cost=result.totals.out_of_pocket_cost,
            fmv_of_shares=result.totals.fmv_of_shares,
            remaining_25k=result.totals.remaining_25k,
            total_shares=Decimal(result.totals.total_shares),
            total_contribution=result.totals.total_contribution,
            total_refund=result.totals.total_refund,
            contributions_complete=result.totals.contributions_complete,
        ),
        reset_watch=_reset_watch_out(watch),
    )
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_api.py tests/test_espp_api.py tests/test_espp_policy_calc.py tests/test_espp_calc.py tests/test_changelog_espp.py -q -p no:cacheprovider
```

Expected: PASS. The other pre-existing modeler tests store no lots and no closes, so every row is priced at the
knob or the quote and their sources, `quoted_at` and figures are what they were.

- [ ] **Step 5: Commit.**

```bash
git add app/schemas/espp.py app/api/espp.py tests/test_espp_policy_api.py tests/test_espp_api.py
git commit -m "feat(espp): modeler chains recorded purchases and per-row FMVs" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 13: The modeler's "assume a reset" toggle (spec §5)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (`assume_resets`)
- Modify: `backend/app/schemas/espp.py` (`ModelerPeriodOut.subscription_source` += `"assumed_reset"`;
  `ModelerOut.assume_reset`)
- Modify: `backend/app/api/espp.py` (the `assume_reset` query parameter)
- Test: `backend/tests/test_espp_policy_calc.py`, `backend/tests/test_espp_policy_api.py`

`GET /espp/modeler?assume_reset=true`: for each purchase in the modeled year that has not happened, priced at the
knob or the quote, whose FMV is below its covering subscription price, the year's later purchases from the same
offering price from a hypothetical one — subscription price = that FMV, grant date = the first trading day of
the next month (an estimate: no close exists for it yet; it only labels the row). Those rows say
`subscription_source: "assumed_reset"`. Off by default. Recorded purchases, rows under a typed subscription price
and purchases under a later offering the user already stored keep their own price. `assume_reset` on the payload
echoes whether the assumption was APPLIED: a typed `subscription_price` prices every row, so it switches the
toggle off.

The 2032 scenario below: Mon Dec 8, 2031 is today, so both 2032 purchases (Fri Feb 27 and Tue Aug 31) are ahead
and priced at the 36.00 quote, below the 40.00 subscription price. The month after Feb 27 starts on Mon
Mar 1, 2032, a trading day.

- [ ] **Step 1: Write the failing tests.**

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- the "assume a reset" toggle (spec §5) ---


def test_assume_resets_moves_later_purchases_to_a_hypothetical_offering():
    rows, _ = calc.plan_year_rows(2032, [], [FIRST], None, None)  # Feb 27, Aug 31, 2032
    rows, _ = calc.price_row_fmvs(rows, calc.EmployerCloses(), D("36.0000"), "quote")
    reset = calc.assume_resets(rows, WATCH_TODAY)
    assert reset[0] == rows[0]  # the purchase that would trigger it keeps its offering
    aug = reset[1]
    # The Feb 27 FMV (36.00) is below its 40.00 subscription price: the next offering's
    # price is that FMV, granted Mon Mar 1, 2032 (estimated: no close is stored yet).
    assert (aug.subscription_price, aug.offering_start, aug.subscription_source) == (
        D("36.0000"),
        date(2032, 3, 1),
        "assumed_reset",
    )


def test_assume_resets_leaves_past_typed_and_at_price_purchases_alone():
    rows, _ = calc.plan_year_rows(2032, [], [FIRST], None, None)
    rows, _ = calc.price_row_fmvs(rows, calc.EmployerCloses(), D("36.0000"), "quote")
    # On Mon Mar 15, 2032 the February purchase has happened: no assumption about it.
    assert calc.assume_resets(rows, date(2032, 3, 15)) == rows
    # A typed subscription price prices every row: nothing to reset.
    typed, _ = calc.plan_year_rows(2032, [], [FIRST], None, D("40.00"))
    typed, _ = calc.price_row_fmvs(typed, calc.EmployerCloses(), D("36.0000"), "quote")
    assert calc.assume_resets(typed, WATCH_TODAY) == typed
    # An FMV at the subscription price is not below it.
    at_price, _ = calc.price_row_fmvs(rows, calc.EmployerCloses(), D("40.00"), "quote")
    assert calc.assume_resets(at_price, WATCH_TODAY) == at_price


def test_assume_resets_keeps_a_reset_offering_the_user_stored():
    # On Wed Jan 15, 2031 the Feb 28 purchase is ahead and below FIRST's 40.00, but Aug 29
    # belongs to the stored RESET offering (Mar 3, 2031 at 30.00) already.
    rows, _ = calc.plan_year_rows(2031, [], [FIRST, RESET], None, None)
    rows, _ = calc.price_row_fmvs(rows, calc.EmployerCloses(), D("36.0000"), "quote")
    assert calc.assume_resets(rows, date(2031, 1, 15)) == rows
```

Append to `backend/tests/test_espp_policy_api.py`:

```python
# --- the "assume a reset" toggle (spec §5) ---


async def test_assume_reset_prices_the_later_purchase_from_a_hypothetical_offering(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000")
    await add_offering(auth_client)
    # 60000.00 a half at 25% puts 15000.00 into each 2032 purchase.
    await add_period(auth_client, "Sep 2031–Feb 2032", "2031-09-01", "2032-02-27", "60000", "0.25")
    await add_period(auth_client, "Mar–Aug 2032", "2032-03-01", "2032-08-31", "60000", "0.25")

    plain = (await auth_client.get(MODELER, params={"year": 2032})).json()
    assert plain["assume_reset"] is False
    feb, aug = plain["periods"]
    # Feb 27 at the 36.00 quote: ceil2(0.85 x 36.00) = 30.60; floor(15000.00 / 30.60) = 490
    # shares for 14994.00, 25k value 490 x 40.00 = 19600.00, and 6.00 carries.
    assert chain_row(feb) == "36.0000 30.60 15000.00 490 625 False 14994.00 19600.00 6.00 0.00"
    # Aug 31 at 40.00: floor((25000 - 19600) / 40.00) = 135 shares, cost 135 x 30.60 =
    # 4131.00, and 15006.00 - 4131.00 = 10875.00 is refunded.
    assert chain_row(aug) == "36.0000 30.60 15006.00 135 135 True 4131.00 5400.00 0.00 10875.00"

    reset = (await auth_client.get(MODELER, params={"year": 2032, "assume_reset": "true"})).json()
    assert reset["assume_reset"] is True
    assert reset["subscription_source"] == "mixed"
    feb, aug = reset["periods"]
    assert feb["subscription_source"] == "offering"
    assert (aug["subscription_source"], aug["subscription_price"], aug["offering_start"]) == (
        "assumed_reset",
        "36.0000",
        "2032-03-01",
    )
    # Aug 31 at 36.00: floor(5400.00 / 36.00) = 150 shares, cost 150 x 30.60 = 4590.00,
    # and 15006.00 - 4590.00 = 10416.00 is refunded.
    assert chain_row(aug) == "36.0000 30.60 15006.00 150 150 True 4590.00 5400.00 0.00 10416.00"
    assert RESET_LINE in reset["warnings"]

    # A typed subscription price prices every row, so the toggle has nothing to move.
    typed = (
        await auth_client.get(
            MODELER, params={"year": 2032, "assume_reset": "true", "subscription_price": "40"}
        )
    ).json()
    assert typed["assume_reset"] is False
    assert {row["subscription_source"] for row in typed["periods"]} == {"override"}
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py -q -p no:cacheprovider
```

Expected: FAIL — 4 failed: the three pure tests with `AttributeError: module 'app.services.espp_calc' has no
attribute 'assume_resets'`, the API test with `KeyError: 'assume_reset'`.

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, after the whole `price_row_fmvs` function, insert:

```python
def assume_resets(rows: list[RowPlan], today: date) -> list[RowPlan]:
    """The modeler's "assume a reset" toggle (spec §5) — never on unless asked, because the
    plan documents only link to the reset rule. In chain order: a purchase that has not
    happened, priced at the knob or the quote, whose FMV is below its subscription price
    moves the year's LATER purchases from the same offering into a hypothetical one —
    subscription price = that FMV, grant date = the first trading day of the next month
    (estimated: no close exists for it yet). Recorded purchases, typed subscription
    prices and a later offering the user already stored all keep their own price."""
    planned = list(rows)
    for index, row in enumerate(planned):
        if (
            row.recorded is not None
            or row.period_end < today
            or row.fmv_source not in ("override", "quote")
            or row.subscription_source == "override"
            or row.subscription_price is None
            or row.purchase_fmv is None
            or row.purchase_fmv >= row.subscription_price
        ):
            continue
        month = first_of_next_month(row.period_end)
        grant = first_trading_day_estimate(month.year, month.month)
        for later_index in range(index + 1, len(planned)):
            later = planned[later_index]
            if (
                later.recorded is None
                and later.subscription_source != "override"
                and later.offering_start == row.offering_start
            ):
                planned[later_index] = replace(
                    later,
                    subscription_price=row.purchase_fmv,
                    offering_start=grant,
                    subscription_source="assumed_reset",
                )
    return planned
```

In `backend/app/schemas/espp.py`, replace:

```python
    # The price THIS row was chained at, plus its provenance: offering_start is None when
    # the row fell back to the latest quote or an override priced it.
    subscription_price: Decimal
    offering_start: date | None
    subscription_source: Literal["override", "offering", "latest_price"]
```

with:

```python
    # The price THIS row was chained at, plus its provenance: offering_start is None when
    # the row fell back to the latest quote or an override priced it. "assumed_reset" is
    # the modeler's hypothetical offering (?assume_reset=true, 2026-12-06 spec §5).
    subscription_price: Decimal
    offering_start: date | None
    subscription_source: Literal["override", "offering", "latest_price", "assumed_reset"]
```

In `backend/app/schemas/espp.py`, replace:

```python
    totals: ModelerTotalsOut
    reset_watch: ResetWatchOut
```

with:

```python
    totals: ModelerTotalsOut
    # True when the "assume a reset" toggle was APPLIED (spec §5) — a typed
    # subscription_price prices every row, so it switches the assumption off.
    assume_reset: bool
    reset_watch: ResetWatchOut
```

In `backend/app/api/espp.py`, replace:

```python
    StoredPeriod,
    ceil2,
```

with:

```python
    StoredPeriod,
    assume_resets,
    ceil2,
```

In `backend/app/api/espp.py`, inside `modeler`, replace the line containing `year: YearQuery = None,` with:

```python
    year: YearQuery = None,
    assume_reset: bool = False,
```

In `backend/app/api/espp.py`, replace:

```python
    Blank carry = 0.
    """
```

with:

```python
    Blank carry = 0.
    `assume_reset=true` prices the year's later purchases from a hypothetical reset
    offering after a future purchase below its subscription price (off by default: the
    rule is the plan's, not its documents').
    """
```

In `backend/app/api/espp.py`, replace:

```python
    warnings.extend(fmv_warnings)

    result = run_modeler(rows, purchase_fmv=fmv, carry_forward=carry, discount=discount)
```

with:

```python
    warnings.extend(fmv_warnings)
    # A typed subscription price prices every row, so there is nothing left to reset.
    reset_applied = assume_reset and sub_override is None
    if reset_applied:
        rows = assume_resets(rows, today)

    result = run_modeler(rows, purchase_fmv=fmv, carry_forward=carry, discount=discount)
```

In `backend/app/api/espp.py`, replace:

```python
            contributions_complete=result.totals.contributions_complete,
        ),
        reset_watch=_reset_watch_out(watch),
```

with:

```python
            contributions_complete=result.totals.contributions_complete,
        ),
        assume_reset=reset_applied,
        reset_watch=_reset_watch_out(watch),
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py -q -p no:cacheprovider
```

Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py app/schemas/espp.py app/api/espp.py tests/test_espp_policy_calc.py tests/test_espp_policy_api.py
git commit -m "feat(espp): modeler assume-a-reset toggle (rule K)" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 14: The carry into a year defaults to the previous year's last carry (spec §6)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (`carry_into_year`)
- Modify: `backend/app/api/espp.py` (the modeler's blank `carry_forward`)
- Test: `backend/tests/test_espp_policy_calc.py`, `backend/tests/test_espp_policy_api.py`

A blank `carry_forward` is now the previous year's last `carry_forward_out` when it is known, else 0. The earlier
years replay on stored facts alone — offerings or the quote for subscription prices; lots, closes or the quote for
FMVs; no knobs and no assumed reset — because the carry is history the modeled year continues from, not a
what-if. It is not known when the last row is derived (illustrative), is a recorded purchase with no stored period
behind it, or the year cannot be priced. A typed `carry_forward` (including 0) still wins.

The scenario: in 2031, 60000.00 a half at 15% contributes 9000.00 per purchase. 264 shares at 34.00 cost 8976.00,
leaving 24.00; then 279 shares at 32.30 cost 9011.70 of 9024.00, leaving 12.30 to carry into Feb 2032.

- [ ] **Step 1: Write the failing tests.**

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- the carry into a year (spec §6) ---


def carry_lot(day: date, shares: str, fmv: str, price: str) -> calc.RecordedLot:
    return calc.RecordedLot(day, D(shares), D("40.00000"), D(fmv), D(price))


# 2031 at 60000.00 a half and 15%: 9000.00 per purchase.
CARRY_PERIODS = [
    stored_period(1, H1_2031, date(2030, 9, 1), date(2031, 2, 28), pct="0.15"),
    stored_period(2, H2_2031, date(2031, 3, 1), date(2031, 8, 29), pct="0.15"),
]
CARRY_LOTS = [
    carry_lot(date(2031, 2, 28), "264", "52.30", "34.00"),
    carry_lot(date(2031, 8, 29), "279", "38.00", "32.30"),
]


def carry_into_2032(periods, lots, offerings=None, quote: str | None = "36.00") -> Decimal:
    return calc.carry_into_year(
        2032,
        periods,
        [FIRST] if offerings is None else offerings,
        lots,
        calc.EmployerCloses(),
        None if quote is None else D(quote),
        DISCOUNT,
        WATCH_TODAY,
    )


def test_carry_into_year_is_the_previous_years_last_known_carry():
    # 264 x 34.00 = 8976.00 of 9000.00 leaves 24.00; 279 x 32.30 = 9011.70 of 9024.00
    # leaves 12.30.
    assert str(carry_into_2032(CARRY_PERIODS, CARRY_LOTS)) == "12.30"


def test_carry_into_year_is_zero_when_the_last_carry_is_not_known():
    assert str(carry_into_2032([], [])) == "0.00"  # nothing stored or recorded
    # The lots alone: no stored period says what was contributed.
    assert carry_into_2032([], CARRY_LOTS) == D("0")
    # Only the February period is stored: August 2031 is a derived row, not a fact.
    assert carry_into_2032(CARRY_PERIODS[:1], []) == D("0")
    # Nothing can price 2031: no offering and no quote.
    assert carry_into_2032(CARRY_PERIODS, [], offerings=[], quote=None) == D("0")
```

Append to `backend/tests/test_espp_policy_api.py`:

```python
# --- the carry into a year (spec §6) ---


async def test_modeler_carries_the_previous_years_last_carry_in_by_default(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_acme(db, quote="36.0000", closes=LOT_CLOSES)
    await add_offering(auth_client)
    await add_lots(auth_client, feb_shares="264", aug_shares="279")
    # 60000.00 a half at 15% puts 9000.00 into each purchase.
    await add_period(auth_client, "Sep 2030–Feb 2031", "2030-09-01", "2031-02-28", "60000", "0.15")
    await add_period(auth_client, "Mar–Aug 2031", "2031-03-01", "2031-08-29", "60000", "0.15")
    await add_period(auth_client, "Sep 2031–Feb 2032", "2031-09-01", "2032-02-27", "60000", "0.15")

    body = (await auth_client.get(MODELER, params={"year": 2032})).json()
    # 2031: 264 x 34.00 = 8976.00 of 9000.00 leaves 24.00; 279 x 32.30 = 9011.70 of
    # 9024.00 leaves 12.30, which carries into Feb 2032.
    assert body["carry_forward"] == "12.30"
    assert body["periods"][0]["available"] == "9012.30"  # 9000.00 + 12.30
    typed = (await auth_client.get(MODELER, params={"year": 2032, "carry_forward": "0"})).json()
    assert typed["carry_forward"] == "0.00"  # a typed carry, 0 included, still wins
    assert typed["periods"][0]["available"] == "9000.00"
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py -q -p no:cacheprovider
```

Expected: FAIL — 3 failed: the two pure tests with `AttributeError: module 'app.services.espp_calc' has no
attribute 'carry_into_year'`, and the API test with `assert '0.00' == '12.30'`.

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, after the whole `assume_resets` function, insert:

```python
def carry_into_year(
    year: int,
    stored_rows: list[StoredPeriod],
    offerings: list[OfferingInfo],
    lots: Sequence[RecordedLot],
    closes: EmployerCloses,
    latest_quote: Decimal | None,
    discount: Decimal,
    today: date,
) -> Decimal:
    """The carry into `year` (spec §6): the previous year's last carry_forward_out when it
    is known, else 0. Earlier years replay on stored facts alone — offerings or the quote
    for subscription prices; lots, closes or the quote for FMVs; no knobs, no assumed reset
    — because the carry is history the modeled year continues from, not a what-if. Not
    known: a derived (illustrative) last row, a recorded purchase with no stored period
    behind it, a year nothing can price."""
    data_years = {row.period_end.year for row in stored_rows} | {
        lot.purchase_date.year for lot in lots
    }
    carry = MONEY_ZERO
    for prior in range(min(data_years, default=year), year):
        rows, _ = plan_year_rows(
            prior, stored_rows, offerings, latest_quote, None, lots=lots, today=today
        )
        rows, _ = price_row_fmvs(rows, closes, latest_quote, "quote")
        if not rows or any(
            row.subscription_price is None or row.purchase_fmv is None for row in rows
        ):
            carry = MONEY_ZERO
            continue
        last = run_modeler(rows, purchase_fmv=None, carry_forward=carry, discount=discount)
        final = last.periods[-1]
        known = not final.period.illustrative and final.carry_forward_out is not None
        carry = final.carry_forward_out if known else MONEY_ZERO
    return carry
```

In `backend/app/api/espp.py`, replace:

```python
    assume_resets,
    ceil2,
```

with:

```python
    assume_resets,
    carry_into_year,
    ceil2,
```

In `backend/app/api/espp.py`, replace:

```python
    Blank carry = 0.
```

with:

```python
    Blank carry = the previous year's last carry when it is known, else 0.
```

In `backend/app/api/espp.py`, replace:

```python
    carry = _non_negative_money(
        carry_forward if carry_forward is not None else ZERO, "carry_forward"
    )
    closes = await _employer_closes(db, ticker)
```

with:

```python
    typed_carry = (
        None if carry_forward is None else _non_negative_money(carry_forward, "carry_forward")
    )
    closes = await _employer_closes(db, ticker)
```

In `backend/app/api/espp.py`, replace:

```python
    if reset_applied:
        rows = assume_resets(rows, today)

    result = run_modeler(rows, purchase_fmv=fmv, carry_forward=carry, discount=discount)
```

with:

```python
    if reset_applied:
        rows = assume_resets(rows, today)
    carry = (
        typed_carry
        if typed_carry is not None
        else carry_into_year(
            target_year, stored_periods, offerings, lots, closes, latest_price, discount, today
        )
    )

    result = run_modeler(rows, purchase_fmv=fmv, carry_forward=carry, discount=discount)
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py tests/test_espp_calc.py -q -p no:cacheprovider
```

Expected: PASS. No pre-existing modeler test models a year after one whose last row is a known fact, so their
blank carry is still 0.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py app/api/espp.py tests/test_espp_policy_calc.py tests/test_espp_policy_api.py
git commit -m "feat(espp): carry into a year defaults to the previous year's last carry" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 15: Periods — the 0 or 1–25% range and the paycheck rate beside them (spec §7, period half)

**Files:**
- Modify: `backend/app/services/espp_calc.py` (`ESPP_PCT_MIN`, `ESPP_PCT_MAX`, `ESPP_PCT_RANGE_MESSAGE`,
  `period_rate_check`)
- Modify: `backend/app/schemas/espp.py` (`PeriodOut` += `profile_pct`, `rate_warning`)
- Modify: `backend/app/api/espp.py` (`_validated_pct`, the `PCT_INPUT_MAX_ABS` comment, `_rate_timeline`,
  `_period_out`, `_period_response`; the period routes answer through them)
- Test: `backend/tests/test_espp_policy_calc.py`, `backend/tests/test_espp_policy_api.py`,
  `backend/tests/test_espp_api.py` (`test_create_period_validation_rules`)

Rule F: a period's `contribution_pct` is 0 (not participating) or 0.01–0.25. Anything else is a 422 with the
spec's sentence. Write only: stored values are never rejected on read. (The paycheck profile's `espp_pct` gets the
same range in lane E2's `api/paycheck.py`; it spells the same sentence, since the lanes run in parallel.)

`GET /espp/periods` — and the create and update answers — carry `profile_pct` and `rate_warning` on each period
that has not purchased yet (`period_end >= today`; null otherwise). `profile_pct` is the ESPP participant's
paycheck `espp_pct` in force on the period's start. The participant is `api/paycheck.py`'s
`_espp_participants(db, today)[0]` (enrolled people, primary first; nobody enrolled means the primary alone), read
through a function-level import: E2's pace imports this router's quote helper, so a top-level import each way
would be a circular import. A profile that starts after the period does has funded none of it, so there is no
fallback to the earliest profile. `rate_warning` is set when the two differ: "This period is stored at 8% but your
paycheck deducts 10%".

- [ ] **Step 1: Write the failing tests.**

Append to `backend/tests/test_espp_policy_calc.py`:

```python
# --- the period's rate against the paycheck (spec §7) ---

# The participant's paycheck rate: 10% from Jan 1, 2031, then 20% from Jan 1, 2032. Any order.
TIMELINE = [(date(2032, 1, 1), D("0.200000000")), (date(2031, 1, 1), D("0.100000000"))]


def test_period_rate_check_names_a_coming_period_stored_at_another_rate():
    # Sep 2031–Feb 2032 starts under the 10% profile and is stored at 8%.
    profile_pct, warning = calc.period_rate_check(
        date(2031, 9, 1), date(2032, 2, 27), D("0.080000000"), TIMELINE, WATCH_TODAY
    )
    assert profile_pct == D("0.100000000")
    assert warning == "This period is stored at 8% but your paycheck deducts 10%"


def test_period_rate_check_is_quiet_when_the_rates_agree():
    # Mar–Aug 2032 starts under the 20% profile and is stored at 20%.
    assert calc.period_rate_check(
        date(2032, 3, 1), date(2032, 8, 31), D("0.200000000"), TIMELINE, WATCH_TODAY
    ) == (D("0.200000000"), None)


def test_period_rate_check_is_null_for_a_purchased_period_or_no_profile_in_force():
    # Aug 29, 2031 is before Dec 8, 2031: that period has purchased.
    assert calc.period_rate_check(
        date(2031, 3, 1), date(2031, 8, 29), D("0.080000000"), TIMELINE, WATCH_TODAY
    ) == (None, None)
    # Only the 2032 profile exists, and it starts after Sep 1, 2031: it funded none of it.
    later_only = TIMELINE[:1]
    assert calc.period_rate_check(
        date(2031, 9, 1), date(2032, 2, 27), D("0.080000000"), later_only, WATCH_TODAY
    ) == (None, None)
    assert calc.period_rate_check(
        date(2031, 9, 1), date(2032, 2, 27), D("0.080000000"), [], WATCH_TODAY
    ) == (None, None)
```

In `backend/tests/test_espp_policy_api.py`, replace:

```python
from app.models import EsppLot
```

with:

```python
from app.models import EsppLot, PaycheckProfile, Person
```

Append to `backend/tests/test_espp_policy_api.py`:

```python
# --- periods: the plan's range and the paycheck rate (spec §7) ---

PCT_RANGE = "ESPP contributions are 1–25% of eligible pay — or 0 to not participate"


def period_body(label: str, pct: str, start: str = "2031-09-01", end: str = "2032-02-27") -> dict:
    return {
        "label": label,
        "period_start": start,
        "period_end": end,
        "semi_annual_base": "60000",
        "contribution_pct": pct,
    }


async def seed_participant(db, *profiles: tuple[date, str]) -> None:
    """The primary person and their paycheck profiles, as (effective_date, espp_pct)."""
    me = Person(name="Me", is_primary=True)
    db.add(me)
    await db.flush()
    for effective, pct in profiles:
        db.add(
            PaycheckProfile(
                person_id=me.id,
                effective_date=effective,
                annual_salary=D("120000.00"),
                espp_pct=D(pct),
            )
        )
    await db.commit()


async def test_period_rates_are_0_or_1_to_25_percent(auth_client):
    for pct in ("0", "0.01", "0.25"):
        resp = await auth_client.post(PERIODS, json=period_body(f"At {pct}", pct))
        assert resp.status_code == 201, resp.text
    above = await auth_client.post(PERIODS, json=period_body("Above", "0.26"))
    assert above.status_code == 422
    assert above.json()["detail"] == PCT_RANGE
    period_id = (await auth_client.get(PERIODS)).json()[0]["id"]
    patched = await auth_client.patch(f"{PERIODS}/{period_id}", json={"contribution_pct": "0.005"})
    assert patched.status_code == 422
    assert patched.json()["detail"] == PCT_RANGE


async def test_periods_carry_the_paycheck_rate_beside_a_period_that_has_not_purchased(
    auth_client, db, monkeypatch
):
    pin_today(monkeypatch, TODAY)
    await seed_participant(db, (date(2031, 1, 1), "0.10"), (date(2032, 1, 1), "0.20"))
    await add_period(auth_client, "Mar–Aug 2031", "2031-03-01", "2031-08-29", "60000", "0.08")
    await add_period(auth_client, "Sep 2031–Feb 2032", "2031-09-01", "2032-02-27", "60000", "0.08")
    await add_period(auth_client, "Mar–Aug 2032", "2032-03-01", "2032-08-31", "60000", "0.20")

    past, coming, later = (await auth_client.get(PERIODS)).json()
    assert (past["profile_pct"], past["rate_warning"]) == (None, None)  # purchased Aug 29
    assert coming["profile_pct"] == "0.100000000"  # the profile in force on Sep 1, 2031
    assert coming["rate_warning"] == "This period is stored at 8% but your paycheck deducts 10%"
    assert (later["profile_pct"], later["rate_warning"]) == ("0.200000000", None)

    # "Use 10%" PATCHes the period; the answer carries the same check.
    fixed = await auth_client.patch(f"{PERIODS}/{coming['id']}", json={"contribution_pct": "0.10"})
    assert fixed.status_code == 200, fixed.text
    assert (fixed.json()["profile_pct"], fixed.json()["rate_warning"]) == ("0.100000000", None)


async def test_period_rate_is_null_without_anyone_on_the_roster(auth_client, monkeypatch):
    pin_today(monkeypatch, TODAY)
    created = await auth_client.post(PERIODS, json=period_body("Sep 2031–Feb 2032", "0.08"))
    assert created.status_code == 201, created.text
    assert (created.json()["profile_pct"], created.json()["rate_warning"]) == (None, None)
```

The existing range pins change: the old sentence becomes the spec's, and three in-range-for-the-column but
out-of-plan rates join them.

In `backend/tests/test_espp_api.py`, after the line containing `MODELER = "/api/v1/espp/modeler"`, insert:

```python
PCT_RANGE = "ESPP contributions are 1–25% of eligible pay — or 0 to not participate"
```

In `backend/tests/test_espp_api.py`, inside `test_create_period_validation_rules`, replace the lines from `({"contribution_pct": "1.000000001"}` through `({"contribution_pct": "14"}` with:

```python
        # Rule F (2026-12-06 spec §7): 0, or 1–25 % of eligible pay.
        ({"contribution_pct": "1.000000001"}, PCT_RANGE),
        ({"contribution_pct": "-0.01"}, PCT_RANGE),
        # -0.000000000 after the 9dp quantize — the raw value is what still says "negative".
        ({"contribution_pct": "-0.0000000001"}, PCT_RANGE),
        ({"contribution_pct": "14"}, PCT_RANGE),  # 14%, mis-scaled
        ({"contribution_pct": "0.30"}, PCT_RANGE),  # above the plan's 25 %
        ({"contribution_pct": "0.251"}, PCT_RANGE),
        ({"contribution_pct": "0.005"}, PCT_RANGE),  # between "not participating" and 1 %
```

- [ ] **Step 2: Run them and see them fail.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py -q -p no:cacheprovider
```

Expected: FAIL — 13 failed: the three pure tests (`AttributeError: ... 'period_rate_check'`), the seven
`contribution_pct` cases of `test_create_period_validation_rules` (the old sentence, or a 201 for 0.30, 0.251 and
0.005), and the three new period API tests (a 201 for 0.26, and `KeyError: 'profile_pct'`).

- [ ] **Step 3: Implement.**

In `backend/app/services/espp_calc.py`, after the line containing `RESET_WINDOW_DAYS = 45`, insert:

```python
# Rule F: a contribution rate is 0 (not participating) or 1–25 % of eligible pay. The API
# refuses anything else on WRITE; stored values are never rejected on read (spec §7).
ESPP_PCT_MIN = Decimal("0.01")
ESPP_PCT_MAX = Decimal("0.25")
ESPP_PCT_RANGE_MESSAGE = "ESPP contributions are 1–25% of eligible pay — or 0 to not participate"
```

Append to `backend/app/services/espp_calc.py`:

```python
def period_rate_check(
    period_start: date,
    period_end: date,
    contribution_pct: Decimal,
    timeline: Sequence[tuple[date, Decimal]],
    today: date,
) -> tuple[Decimal | None, str | None]:
    """Spec §7: a period that has not purchased yet (period_end >= today) beside the ESPP
    participant's paycheck rate in force on the period's start. `timeline` is that
    person's (effective_date, espp_pct) pairs, any order. A profile that starts after the
    period does has funded none of it, so there is no fallback to the earliest one
    (pace_walk.in_force has one; this deliberately does not)."""
    if period_end < today:
        return None, None
    in_force = [pair for pair in timeline if pair[0] <= period_start]
    if not in_force:
        return None, None
    profile_pct = max(in_force, key=lambda pair: pair[0])[1]
    if profile_pct == contribution_pct:
        return profile_pct, None
    return profile_pct, (
        f"This period is stored at {pct_text(contribution_pct)} but your paycheck deducts "
        f"{pct_text(profile_pct)}"
    )
```

In `backend/app/schemas/espp.py`, replace:

```python
    additional_payments: Decimal
    contribution_pct: Pct9


class ModelerPeriodOut(BaseModel):
```

with:

```python
    additional_payments: Decimal
    contribution_pct: Pct9
    # 2026-12-06 spec §7, on a period that has not purchased yet (null otherwise): the ESPP
    # participant's paycheck rate in force on the period's start, and the sentence when the
    # stored rate differs from it.
    profile_pct: Pct9 | None
    rate_warning: str | None


class ModelerPeriodOut(BaseModel):
```

In `backend/app/api/espp.py`, replace:

```python
from app.models import EsppLot, EsppOffering, EsppPeriod, LatestPrice, PriceHistory, Security
```

with:

```python
from app.models import (
    EsppLot,
    EsppOffering,
    EsppPeriod,
    LatestPrice,
    PaycheckProfile,
    PriceHistory,
    Security,
)
```

In `backend/app/api/espp.py`, replace:

```python
from app.services.espp_calc import (
    EmployerCloses,
```

with:

```python
from app.services.espp_calc import (
    ESPP_PCT_MAX,
    ESPP_PCT_MIN,
    ESPP_PCT_RANGE_MESSAGE,
    EmployerCloses,
```

In `backend/app/api/espp.py`, replace:

```python
    offering_checks,
    plan_year_rows,
```

with:

```python
    offering_checks,
    period_rate_check,
    plan_year_rows,
```

In `backend/app/api/espp.py`, replace:

```python
# Numeric(10,9) really only holds ONE integer digit, but the 0..1 check below is what
# enforces that — this bound is only the NaN/absurd-magnitude fence, kept loose so a
# `contribution_pct=14` (meaning 14%) reports the mis-scale, not a "10^1" complaint.
```

with:

```python
# Numeric(10,9) really only holds ONE integer digit, but the plan-range check below is what
# enforces that — this bound is only the NaN/absurd-magnitude fence, kept loose so a
# `contribution_pct=14` (meaning 14%) reports the plan's range, not a "10^1" complaint.
```

In `backend/app/api/espp.py`, replace the whole `_validated_pct` function with:

```python
def _validated_pct(value: Decimal, field: str) -> Decimal:
    """Rule F (2026-12-06 spec §7): 0 (not participating) or 1–25 % of eligible pay. It
    is also the Plan 1 mis-scale guard: a 14 meant as 14% must never reach the chain."""
    quantized = _quantize_bounded(value, field, PCT_QUANTUM_9, PCT_INPUT_MAX_ABS) + ZERO
    # The RAW value too: "-0.0000000001" quantizes to a zero that would pass.
    if value < 0 or not (quantized == 0 or ESPP_PCT_MIN <= quantized <= ESPP_PCT_MAX):
        raise HTTPException(status_code=422, detail=ESPP_PCT_RANGE_MESSAGE)
    return quantized
```

In `backend/app/api/espp.py`, after the whole `_get_period` function, insert:

```python
async def _rate_timeline(db: AsyncSession, today: date) -> list[tuple[date, Decimal]]:
    """The ESPP participant's (effective_date, espp_pct) pairs — the person the stored
    periods belong to (api/paycheck.py's _espp_participants, primary first). Empty when
    the roster is."""
    # Imported here, not at the top: api/paycheck.py's pace reads this module's quote, and
    # a top-level import each way would make the two routers a circular import.
    from app.api.paycheck import _espp_participants

    participants = await _espp_participants(db, today)
    if not participants:
        return []
    rows = (
        await db.execute(
            select(PaycheckProfile.effective_date, PaycheckProfile.espp_pct).where(
                PaycheckProfile.person_id == participants[0].id
            )
        )
    ).all()
    return [(row[0], row[1]) for row in rows]


def _period_out(period: EsppPeriod, timeline: list[tuple[date, Decimal]], today: date) -> PeriodOut:
    profile_pct, rate_warning = period_rate_check(
        period.period_start, period.period_end, period.contribution_pct, timeline, today
    )
    return PeriodOut(
        id=period.id,
        label=period.label,
        period_start=period.period_start,
        period_end=period.period_end,
        semi_annual_base=period.semi_annual_base,
        additional_payments=period.additional_payments,
        contribution_pct=period.contribution_pct,
        profile_pct=profile_pct,
        rate_warning=rate_warning,
    )


async def _period_response(db: AsyncSession, period: EsppPeriod) -> PeriodOut:
    today = clock.product_today()
    return _period_out(period, await _rate_timeline(db, today), today)
```

In `backend/app/api/espp.py`, replace the whole `list_periods` function with:

```python
@router.get("/periods", response_model=list[PeriodOut])
async def list_periods(db: AsyncSession = Depends(get_db)) -> list[PeriodOut]:
    today = clock.product_today()
    timeline = await _rate_timeline(db, today)
    periods = (
        await db.execute(select(EsppPeriod).order_by(EsppPeriod.period_end, EsppPeriod.id))
    ).scalars()
    return [_period_out(period, timeline, today) for period in periods]
```

In `backend/app/api/espp.py`, inside `create_period`, replace the line containing `) -> EsppPeriod:` with:

```python
) -> PeriodOut:
```

In `backend/app/api/espp.py`, inside `create_period`, replace the line containing `    return period` with:

```python
    return await _period_response(db, period)
```

In `backend/app/api/espp.py`, inside `update_period`, replace the line containing `) -> EsppPeriod:` with:

```python
) -> PeriodOut:
```

In `backend/app/api/espp.py`, inside `update_period`, replace the line containing `    return period` with:

```python
    return await _period_response(db, period)
```

- [ ] **Step 4: Run them and see them pass.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py tests/test_changelog_espp.py tests/test_paycheck_espp_participant.py -q -p no:cacheprovider
```

Expected: PASS — `tests/test_paycheck_espp_participant.py` (the participant rule this task reads) included to
show the function-level import leaves the paycheck router as it was.

- [ ] **Step 5: Commit.**

```bash
git add app/services/espp_calc.py app/schemas/espp.py app/api/espp.py tests/test_espp_policy_calc.py tests/test_espp_policy_api.py tests/test_espp_api.py
git commit -m "feat(espp): period rates 0 or 1-25% and the paycheck rate beside each period" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 16: Verify the whole lane

**Files:** none. This task changes nothing and commits nothing. If a step fails, fix the cause in a new
`fix(espp): …` commit on this branch (never by editing an earlier commit), then run this task again from Step 1.

- [ ] **Step 1: Lint and format.**

```bash
../../../backend/.venv/Scripts/python.exe -m ruff check app tests && ../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: PASS — "All checks passed!", and every file already formatted.

- [ ] **Step 2: Run the full backend suite.**

```bash
FINANCE_TEST_DB=finance_test_espp1 ../../../backend/.venv/Scripts/python.exe -m pytest -n 4 -q -p no:cacheprovider
```

Expected: PASS, with 81 more tests than `main` collects. The dry run against `main` @ 398c3ba5 collected 3,119
tests against 3,038, and finished with 3,115 passed and 4 skipped. The pace, calendar, assistant, paycheck and
tax suites pass unchanged: a year's rows with no lots are the rows they always were. If
`tests/test_import_api.py::test_import_rejects_oversize_upload` fails with `MemoryError`, the machine ran short of
memory under four workers. Run that file alone; it passes.

- [ ] **Step 3: Check the wire contract that lane E3 builds against (spec §14).**

```bash
../../../backend/.venv/Scripts/python.exe - <<'EOF'
from app.main import app

spec = app.openapi()
schemas = spec["components"]["schemas"]


def kind(prop: dict) -> str:
    if "anyOf" in prop:
        return " | ".join(kind(option) for option in prop["anyOf"])
    if "$ref" in prop:
        return prop["$ref"].rsplit("/", 1)[-1]
    if "enum" in prop:
        return " | ".join(repr(value) for value in prop["enum"])
    if prop.get("type") == "array":
        return f"list[{kind(prop['items'])}]"
    return prop.get("format", prop.get("type", "?"))


E1_FIELDS = {
    "LotIn": ["qualifying_date"],
    "LotOut": ["derived_qualifying_date", "suggested_fmv", "warnings"],
    "OfferingOut": ["warnings", "suggested_start", "suggested_price"],
    "PeriodOut": ["profile_pct", "rate_warning"],
    "LotsOut": ["reset_watch"],
    "ResetWatchOut": ["below_subscription", "suggested_offerings"],
    "BelowSubscriptionOut": ["purchase_date", "subscription_price", "quote", "gap_pct"],
    "ResetSuggestionOut": ["after_purchase", "offering_start", "subscription_price"],
    "ModelerPeriodOut": [
        "subscription_source", "purchase_fmv", "fmv_source", "recorded", "contribution_known",
        "illustrative", "contribution", "available", "cost", "carry_forward_out", "refund",
    ],
    "ModelerTotalsOut": ["contributions_complete"],
    "ModelerOut": ["subscription_source", "fmv_source", "price_source", "assume_reset", "reset_watch"],
}
for model, fields in E1_FIELDS.items():
    schema = schemas[model]
    for field in fields:
        optional = "" if field in schema.get("required", []) else " (optional)"
        print(f"{model}.{field}: {kind(schema['properties'][field])}{optional}")
for param in spec["paths"]["/api/v1/espp/modeler"]["get"]["parameters"]:
    if param["name"] == "assume_reset":
        print(f"GET /espp/modeler ?assume_reset: {kind(param['schema'])} = {param['schema'].get('default')}")
EOF
```

Expected: PASS, printing exactly these lines. Decimals travel as JSON strings, so a `Decimal` field prints as
`string`:

```text
LotIn.qualifying_date: date | null (optional)
LotOut.derived_qualifying_date: date | null
LotOut.suggested_fmv: string | null
LotOut.warnings: list[string]
OfferingOut.warnings: list[string]
OfferingOut.suggested_start: date | null
OfferingOut.suggested_price: string | null
PeriodOut.profile_pct: string | null
PeriodOut.rate_warning: string | null
LotsOut.reset_watch: ResetWatchOut
ResetWatchOut.below_subscription: BelowSubscriptionOut | null
ResetWatchOut.suggested_offerings: list[ResetSuggestionOut]
BelowSubscriptionOut.purchase_date: date
BelowSubscriptionOut.subscription_price: string
BelowSubscriptionOut.quote: string
BelowSubscriptionOut.gap_pct: string
ResetSuggestionOut.after_purchase: date
ResetSuggestionOut.offering_start: date
ResetSuggestionOut.subscription_price: string | null
ModelerPeriodOut.subscription_source: 'override' | 'offering' | 'latest_price' | 'assumed_reset'
ModelerPeriodOut.purchase_fmv: string
ModelerPeriodOut.fmv_source: 'lot' | 'close' | 'override' | 'quote'
ModelerPeriodOut.recorded: boolean
ModelerPeriodOut.contribution_known: boolean
ModelerPeriodOut.illustrative: boolean
ModelerPeriodOut.contribution: string | null
ModelerPeriodOut.available: string | null
ModelerPeriodOut.cost: string | null
ModelerPeriodOut.carry_forward_out: string | null
ModelerPeriodOut.refund: string | null
ModelerTotalsOut.contributions_complete: boolean
ModelerOut.subscription_source: 'override' | 'offering' | 'latest_price' | 'mixed'
ModelerOut.fmv_source: 'override' | 'latest_price' | 'mixed'
ModelerOut.price_source: 'params' | 'latest_price' | 'mixed'
ModelerOut.assume_reset: boolean
ModelerOut.reset_watch: ResetWatchOut
GET /espp/modeler ?assume_reset: boolean = False
```

- [ ] **Step 4: Check the lane's footprint and line endings.**

```bash
git diff --name-only main...HEAD | diff - <(printf '%s\n' backend/app/api/espp.py backend/app/importer/apply.py backend/app/models/comp.py backend/app/schemas/espp.py backend/app/services/espp_calc.py backend/tests/espp_factories.py backend/tests/test_changelog_espp.py backend/tests/test_espp_api.py backend/tests/test_espp_calc.py backend/tests/test_espp_policy_api.py backend/tests/test_espp_policy_calc.py backend/tests/test_importer_apply.py) && git ls-files --eol -- app/api/espp.py app/importer/apply.py app/models/comp.py app/schemas/espp.py app/services/espp_calc.py tests/espp_factories.py tests/test_changelog_espp.py tests/test_espp_api.py tests/test_espp_calc.py tests/test_espp_policy_api.py tests/test_espp_policy_calc.py tests/test_importer_apply.py | awk '{print $2}' | sort | uniq -c
```

Expected: PASS, printing only `     12 w/lf`. The `diff` is silent: the branch changes exactly these twelve files.
So no lane E2 file is touched (`tax_whatif.py`, `api/taxes.py`, `schemas/taxes.py`, `espp_pace.py`,
`api/paycheck.py`, the calendar package and `schemas/calendar.py`, `assistant_evidence.py`,
`withholding_calc.py`), there is no migration, and `importer/parsers.py` is unchanged.

- [ ] **Step 5: Check that every figure the lane adds is one of this plan's invented ones.**

```bash
../../../backend/.venv/Scripts/python.exe - <<'EOF'
import re
import subprocess
import sys

PLAN = "../../../docs/superpowers/plans/2026-12-06-espp-e1-backend-core.md"
diff = subprocess.run(
    ["git", "diff", "-U0", "main...HEAD"], capture_output=True, check=True
).stdout.decode("utf-8")
added = [line for line in diff.splitlines() if line.startswith("+") and not line.startswith("+++")]
with open(PLAN, encoding="utf-8") as handle:
    known = set(re.findall(r"\d+(?:\.\d+)?", handle.read()))
stray = sorted({n for line in added for n in re.findall(r"\d+(?:\.\d+)?", line)} - known)
print(f"not in the plan: {stray}" if stray else "every number the lane adds is in the plan")
sys.exit(1 if stray else 0)
EOF
```

Expected: PASS — "every number the lane adds is in the plan". A number outside the plan means a test or
comment was improvised. Replace it with an invented figure, and never with a value read from the user's data or
from the real-figure fixtures named in the ground rules.

No commit: this task changes nothing.

---

## Self-review

### Spec coverage

Lane E1 is the first lane in spec §13. This table lists every item the lane owns and the task that builds it.

| Spec item | Task |
|---|---|
| §2 `first_qualifying_day` and `anniversary` (Feb 29 → Feb 28), checked against the spec's four examples | 1 |
| §2 the covering offering is the latest one with `offering_start <= purchase_date`; its start is the grant date | 2 |
| §2 `GET /espp/lots`: `derived_qualifying_date` and the "Qualifies on …, not …" warning | 5 |
| §2 `POST /espp/lots`: a blank `qualifying_date` is derived; no covering offering → 422; an earlier typed date → 422; a later one is kept | 6 |
| §2 `PATCH /espp/lots/{id}`: the check runs only when the body carries `qualifying_date` or `purchase_date` | 6 |
| §2 the importer replaces an earlier sheet date with the derived one and reports both; a later or equal date is kept | 8 |
| §2 `lot_metrics` keeps `qualified = reference_date >= qualifying_date` | unchanged, as the spec says |
| §3 coverage keys on the purchase date (`_resolve_subscription`, the year chips) | 2 |
| §3 the closes lookup: `close_on`, and `first_close_on_or_after` at most 10 days ahead | 3 |
| §3 offering `warnings`, `suggested_start`, `suggested_price`; quiet when no close is near the start | 7 |
| §4 a blank purchase price derives to `ceil2((1 − discount) × min(subscription, fmv))`; a typed price is kept; the column stays Numeric(14,5) | 4 |
| §4 lot warnings: an FMV more than half a cent off the purchase-date close (plus `suggested_fmv`), and a price 0.01 or more off the derived price; a split-adjusted price stays quiet | 5 |
| §4 create and update stay permissive for FMV and price: a warning, never a 422 | 5 |
| §5 `reset_watch`: `below_subscription`, and `suggested_offerings` (no offering within 45 days; the first trading day on or after the 1st, else the 1st; that day's close or null) | 9 |
| §5 `reset_watch` on `GET /espp/lots` and `GET /espp/modeler`, and the modeler's shorter warning | 9 |
| §5 `?assume_reset=true`: the year's later purchases price from a hypothetical offering and say `"assumed_reset"`; off by default | 13 |
| §6 each row's own FMV: the lot's, else the purchase-date close, else the knob or the quote | 11 (pure), 12 (API) |
| §6 recorded purchases are rows: the lot's shares, prices and 25k value; cash from the stored period, else null with `contribution_known: false`; the 25k chain continues from the recorded value | 10, 11, 12 |
| §6 totals: shares and 25k usage count recorded rows; contribution and refund sum the known ones; `contributions_complete` | 11, 12 |
| §6 a year with lots and no stored periods builds its rows from the lots; a year with neither stays derived and says `illustrative: true` | 10, 12 |
| §6 the carry into a year defaults to the previous year's last known `carry_forward_out`, else 0 | 14 |
| §6 `shares = min(shares, 120000)` | 11 |
| §6 payload `price_source` and `fmv_source` become summaries: `"mixed"` when the rows differ | 12 |
| §7 a period's `contribution_pct` is 0 or 0.01–0.25 on write, else a 422 with the spec's sentence | 15 |
| §7 `profile_pct` and `rate_warning` on each period that has not purchased yet | 15 |
| §15 unit tests: the four §2 cases and a Feb 29 case (1); ceil against half-up (4, 5); the share cap binding (11); the 25k cap binding (11, 12, 13); a reset (9, 13) | as listed |

Not in this lane:
- **E2:** `tax_whatif.first_anniversary`, the paycheck profile's range, and §8–§10.
- **E3:** every UI piece — the offering form's close chip, the banner, "Add reset offering", the toggle's hint,
  the Overview attention item, the slider and Max ESPP, the guide copy and the frontend `firstQualifyingDay`.
- **After the merge:** §12's production corrections, and §15's scratchpad replay and browser smoke.

### The §14 fields this lane owns

Task 16 Step 3 prints every one of them from the OpenAPI document.

- `LotOut` += `derived_qualifying_date: date | null`, `suggested_fmv: Decimal | null`, `warnings: list[str]` — Task 5.
- `LotIn.qualifying_date: date | None = None` — Task 6.
- `OfferingOut` += `warnings: list[str]`, `suggested_start: date | null`, `suggested_price: Decimal | null` — Task 7.
- `PeriodOut` += `profile_pct: Pct9 | null`, `rate_warning: str | null` — Task 15.
- `ResetWatchOut = { below_subscription: {purchase_date, subscription_price, quote, gap_pct} | null,
  suggested_offerings: [{after_purchase, offering_start, subscription_price: Decimal | null}] }`, on
  `LotsOut.reset_watch` and `ModelerOut.reset_watch` — Task 9.
- `ModelerPeriodOut` += `purchase_fmv: Decimal`, `fmv_source: "lot" | "close" | "override" | "quote"`,
  `recorded: bool`, `contribution_known: bool`, `illustrative: bool`. `contribution`, `available`, `cost`,
  `carry_forward_out` and `refund` become nullable (null only when `contribution_known` is false) — Task 12.
  Per-row `subscription_source` gains `"assumed_reset"` — Task 13.
- `ModelerTotalsOut` += `contributions_complete: bool` — Task 12.
- `ModelerOut.fmv_source` and `ModelerOut.price_source` gain `"mixed"` — Task 12.
- `ModelerOut` += `assume_reset: bool`, and the new query parameter `assume_reset` — Task 13.

These §14 items belong to lane E2, not this one: `EsppSaleIn` and the ESPP detail's new fields,
`PaceItemOut.soft_limit_basis`, and the calendar event types.

### Existing tests that change

| Task | Test | Change |
|---|---|---|
| 2 | `test_espp_api.py::test_modeler_available_years_skips_an_uncovered_off_cycle_start_year` | the offering now starts Tue Sep 3, 2024, after the Aug 30 purchase, so 2024 still gets no chip |
| 2 | `test_espp_calc.py`: comments in `_stored`, `test_plan_year_rows_stored_rows_win_verbatim`, `test_plan_year_rows_derives_empty_slots_with_carried_values` | wording only: coverage keys on the purchase date |
| 4 | `test_espp_api.py::lot_payload`, `test_changelog_espp.py::LOT` | invented figures: 120 shares, subscription price 40.05, FMV 52.30 |
| 4 | the twelve lot tests in Task 4's table, and `test_changelog_espp.py::test_lot_create_edit_delete_each_log_one_labelled_batch` | the values in that table (price "34.05000", cost "4086.00", …) |
| 9 | `test_espp_api.py::test_lots_list_is_empty_before_anything_is_stored` | the envelope gains `"reset_watch": {"below_subscription": None, "suggested_offerings": []}` |
| 12 | `test_espp_api.py::test_modeler_golden_chain_over_the_two_real_periods`, `::test_a_zero_contribution_pct_crosses_the_wire_in_plain_notation` | the totals gain `"contributions_complete": True`; every figure stays |
| 15 | `test_espp_api.py::test_create_period_validation_rules` | the four `contribution_pct` cases expect the plan's range sentence; 0.30, 0.251 and 0.005 join them |

Task 8 adds two tests to `test_importer_apply.py` and changes none.

### Decisions the spec left open

1. **Where the importer's replacement happens.** §2 names `parse_espp` / `apply_espp`. The parser has no
   database, so `apply_espp` reads the offerings and replaces the date (Task 8); `importer/parsers.py` is unchanged.
   `models/comp.py` is outside §13's file list, but Task 8 corrects two comments in it, because they would
   otherwise be false.
2. **PATCH with `qualifying_date: null`.** "The body carries `qualifying_date`" means the key is present and not
   null. An explicit null is a no-op, as on this route's other NOT NULL columns (Task 6).
3. **Year chips.** The first purchase year follows purchase-date coverage. Years with recorded lots also get a
   chip (Tasks 2, 12).
4. **Recorded rows ignore the knobs.** A recorded row is a fact: it ignores the `subscription_price` and `fmv`
   knobs. Its `subscription_source` is `"offering"`, and its `offering_start` names the covering offering as
   provenance (Task 10).
5. **Matching lots to stored periods.** A lot matches a stored period only when its `purchase_date` is the
   period's `period_end`. In a year with stored periods, a lot that matches none is left out, with a warning.
   Two lots in one half each get a row, labelled "label · Mon D, YYYY" (Task 10).
6. **The other half of a lot year.** In a year with lots and no stored periods, a past half without a lot is
   omitted, because nothing was bought. A future half is derived and says `illustrative: true` (Task 10).
7. **The cash of a recorded row with a stored period.** Cost = shares × price, half-up to the cent. A cost
   above the period's available cash leaves a carry and a refund of 0, with a warning that names the period
   (Task 11).
8. **A reached purchase date with no stored close** falls back to the knob or the quote, with a warning
   (Task 11).
9. **The payload's `purchase_fmv`** echoes the fallback: the knob, else the quote. A year with neither still
   answers the 422 that names `purchase_fmv`, even when lots and closes price every row (Task 12).
10. **Payload summaries.** `fmv_source` and `price_source` report the rows' shared source, else `"mixed"`.
    `subscription_source` keeps its four payload values, so an assumed reset reads `"mixed"` there and
    `"assumed_reset"` on its row (Tasks 12, 13).
11. **The share cap.** The 120,000 cap combines with the 25k cap: `shares = min(floor(available / price),
    max_shares_25k, 120000)`. `max_shares_25k` still reports the 25k figure, and cash the cap leaves unused is
    refunded (Task 11).
12. **The reset watch.** A past purchase is one dated before today. `gap_pct` is a fraction at 6 dp. The
    modeler adds the warning only when the modeled year is the next purchase's year or later (Task 9).
13. **Estimated grant dates.** With no stored close, a suggestion's `offering_start` falls back to the 1st, and
    its price is null (Task 9). The assumed reset's grant date is an estimate: the first weekday of the month,
    skipping New Year's Day and Labor Day. It only labels the hypothetical row (Tasks 3, 13).
14. **The `assume_reset` echo** is the state that was applied. A typed `subscription_price` switches it off
    (Task 13).
15. **The carry default** replays the earlier years on stored facts alone: no knobs, no assumed reset. When the
    last carry is unknown, it is 0. A typed carry, including 0, still wins (Task 14).
16. **`profile_pct`** is the first ESPP participant's profile in force on the period's start. There is no
    fallback to the earliest profile, because a profile that starts later funded none of the period (Task 15).
17. **The range sentence** lives in `espp_calc.ESPP_PCT_RANGE_MESSAGE`. Lane E2 keeps its own copy in
    `api/paycheck.py`. Integration keeps one of the two (see the cross-lane notes).
18. **Suggested prices** (`suggested_fmv`, `suggested_price`, a suggestion's `subscription_price`) are 5 dp, the
    lot and offering columns' precision (Tasks 5, 7, 9).
19. **Warning wording.** Warnings are plain text, so the spec's asterisks are dropped. Dates print as
    "Sep 4, 2032" and money as "$40.00" (Task 3).
20. **Writes stay permissive** for offerings and lots: they get warnings only. The exceptions are the two
    refusals the spec names: an early qualifying date and an out-of-range rate.
21. **No migration:** every new field is computed on read.
22. **Test placement.** New tests live in two new files, so the invented figures never sit beside the fixtures
    that hold real ones. `seed_acme` and `pin_today` live in `tests/espp_factories.py`.
23. **The function-level import of `_espp_participants`** avoids an import cycle between the E1 and E2 routers
    (Task 15).

### Cross-lane notes (for the integration step)

- **Lane E2 relies on these call shapes, and this plan keeps all of them.**
  - `plan_year_rows(Y, stored, [], None, None)` stays callable positionally. The new `lots` and `today`
    parameters are keyword-only, with defaults.
  - Its rows keep `period_start`, `period_end`, `label`, `semi_annual_base`, `additional_payments` and
    `contribution_pct`.
  - `OfferingInfo(offering_start=…, subscription_price=…)` is unchanged.
  - `ceil2` and `half_up2` stay exported.
  - `_espp_quote(db)` is untouched.
- **The range sentence.** E2's `ESPP_PCT_MESSAGE` in `api/paycheck.py` and this plan's
  `ESPP_PCT_RANGE_MESSAGE` are the same string, byte for byte: U+2013 in "1–25%", and an em dash before "or".
  Keep one of them.
- **Coverage.** E2's `covering_subscription_price` implements the purchase-date coverage that
  `espp_calc.covering_offering` implements here. It can point at that function, so there is one rule.
- **No import cycle.** Each router imports the other inside a function: E1 reads `_espp_participants`,
  and E2 reads `_espp_quote`.
