# ESPP E2 — taxes, pace, calendar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** Bring the backend's tax what-if, contribution pace strip, ESPP calendar dates and paycheck-profile writer in line with the plan rules of `docs/superpowers/specs/2026-12-06-espp-policy-conformance-design.md` (lane E2):

- a Feb 29 purchase's first anniversary is Feb 28;
- an ESPP what-if leg can sell part of a lot on a chosen day, and it reports that day and its tax basis;
- a paycheck profile's ESPP rate is 0 or 1–25 %;
- the pace strip's practical cap is priced at today's quote;
- from September 1 the pace window is next year's purchases;
- the calendar shows the withdrawal deadline and open enrollment around every purchase.

**Architecture:**

- **Pure modules hold the rules.**
  - `tax_whatif.py`: the anniversary, the decomposition judged on the leg's sale date, and the adjusted basis.
  - `espp_pace.py`: the purchase year, the covering subscription price and the practical cap.
  - `calendar/generators/espp.py`: the two new derived events.
- **Routers only read, validate and wire.**
  - `api/taxes.py`, inside the what-if region: each leg's shares and sale date (with 422s) and the default sale day.
  - `api/paycheck.py`: the ESPP range check on every write. `_pace_inputs` reads the offerings and the employer's quote once, and `_pace_rows` picks the purchase year.
- **Wire additions:**
  - `EsppSaleIn` gains `shares` and `sale_date`;
  - `EsppSaleDetailOut` gains `sale_date` and `adjusted_basis`;
  - `PaceItemOut` gains `soft_limit_basis`;
  - the calendar Literal gains two types.
- **Copy:**
  - The assistant evidence names the price the practical cap assumed.
  - The assistant tool description and the sandbox-link grammar carry the two new leg fields.
- **No migration.**

**Tech Stack:** Python 3.12, FastAPI, pydantic v2, SQLAlchemy 2 async on PostgreSQL, pytest with pytest-asyncio (auto mode) and pytest-xdist, ruff.

**Spec:** `docs/superpowers/specs/2026-12-06-espp-policy-conformance-design.md`. This plan covers:

- the Feb 29 part of §2;
- the profile half of §7;
- §8, §9 and §10;
- the `withholding_calc.py` line of §11;
- the "Practical ESPP cap" copy in `assistant_evidence.py`.

The wire fields are the E2 lines of §14. If this plan and the spec disagree, the spec wins: stop and report.

**Base:** main **after comp lanes 1 and 2 merged** (main @398c3ba5 or later; the spec says "Base: main after the comp-review-statements batch merges"). A dry run on a copy of that tree checked every red and green result below and the final full suite. The quoted counts are from that run.

---

## Ground rules

1. **Where you work.**
   - The worktree is `C:\Users\edyli\personal-finance-dashboard\.worktrees\espp-tax`, on branch `espp-tax`. The coordinator creates it.
   - In Git Bash the worktree root is `/c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax`. Its `backend/` is where every test and lint command runs.
   - Task 0 checks the worktree and its base. If either is wrong, stop and report. Never create, reset or rebase the worktree yourself.
2. **Tests.** Run them from the worktree's `backend/`:
   ```bash
   FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest <paths> -q -p no:cacheprovider
   ```
   - For the full suite, add `-n 4`.
   - The venv lives in the main checkout: `../../../backend` from the worktree's `backend/`.
   - Postgres must be up on 127.0.0.1:5433 (Docker).
3. **Lint.** Run from the worktree's `backend/`:
   - `../../../backend/.venv/Scripts/python.exe -m ruff check app tests`
   - `../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests`

   If the format check names a file you touched, run `-m ruff format <that file>`, re-run that task's tests, and only then commit.
4. **LF line endings** in every file you write. The Edit and Write tools keep LF. If you script an edit, open the file with `newline=""` for both read and write: `path.open(encoding="utf-8", newline="")`.
5. **No migration.** There is no new table and no column change.
6. **E1 owns** `backend/app/services/espp_calc.py`, `backend/app/api/espp.py`, `backend/app/schemas/espp.py` and the importer (`backend/app/importer/*`).
   - Do not edit those files.
   - E2 only imports from them: `ceil2`, `half_up2`, `OfferingInfo`, `StoredPeriod` and `plan_year_rows` from `espp_calc`, and `_espp_quote` from `api/espp` (the existing cross-router borrow).
   - Small helpers go in E2's own modules.
7. **`api/taxes.py` stays in the what-if region.** That means the `_espp_leg_*` helpers just above `@router.post("/what-if"` and the `what_if` body. There are only two edits outside it, and both are forced:
   - `require_reasonable_date` is appended to the existing `app.services.money` import.
   - Task 2 renames `decompose_espp`'s `today` parameter to `sale_date`, so the tax-reconciliation call changes its keyword (`today=lot.sold_date` becomes `sale_date=lot.sold_date`). The value and the behaviour stay the same.
8. **Git.**
   - Do not push, merge, rebase or amend.
   - Make one commit per task, with the message given. Every message ends with `Co-Authored-By: Claude <noreply@anthropic.com>`.
   - Run git from the worktree root.
9. **The repo is public.** Use invented figures only.
   - Several files you edit hold real figures and real names in lines this plan never touches. Leave those lines byte for byte as they are.
   - Never copy them into a new test, a comment or a commit message.
   - Every figure in this plan is invented or is arithmetic on invented inputs.
10. **Edits are written as blocks.** Use the Edit tool:
    - **Find** … **Replace with** — the Find text is exact and occurs once in the file.
    - **Replace the one occurrence** / **Replace both occurrences** of an inline fragment.
    - **Append** to the end of a file — add after its last line, with two blank lines between.
    - **Create** a file.

    Anchor by content, never by line number: the comp merges moved lines.
11. **Expected results.** Each one names the tests that must fail and how. The pass counts are the dry run's, on main @398c3ba5.
    - If the base has moved, the counts may differ. The failure list must still match exactly, and the green runs must have 0 failed and 0 errors.
    - A different failure means stop and report. Do not adapt the test to the code.
12. **The clock in tests** is `monkeypatch.setattr("app.services.clock.product_today", lambda: date(...))`, the house idiom.

### Dates this plan relies on (each weekday checked)

| Date | Day | Used for |
| --- | --- | --- |
| 2020-02-27 / 2020-02-28 | Thu / Fri | the day before / day of `seed_lot`'s purchase (sale-date fence) |
| 2023-11-20 | Mon | a clock in the year before a 2024 what-if |
| 2024-06-14 | Fri | a clock inside the 2024 what-if year |
| 2025-02-28 / 2025-08-29 | Fri / Fri | the last weekdays of Feb and Aug 2025 (re-dated participant periods) |
| 2025-08-30 | Sat | the re-dated participant test's TODAY, the day after the Aug 29 purchase |
| 2025-09-02 | Tue | an offering start (Mon 2025-09-01 was Labor Day) |
| 2026-02-14 / 2026-02-17 / 2026-02-27 | Sat / Tue / Fri | Feb 2026 enrollment / withdrawal / purchase |
| 2026-08-14 / 2026-08-20 / 2026-08-21 | Fri / Thu / Fri | Aug 2026 enrollment / a pace clock / withdrawal |
| 2026-08-24 | Mon | `tests/test_calendar_api.py`'s existing TODAY |
| 2026-08-31 | Mon | the Aug 2026 purchase (last weekday) |
| 2026-09-01 | Tue | the first day of the 2027 window; an offering start |
| 2026-09-11 / 2026-09-12 | Fri / Sat | a quote time / `tests/test_month_review_api.py`'s TODAY (the evidence tests' clock) |
| 2026-10-02 / 2026-10-05 | Fri / Mon | a quote time / the pace clock inside the 2027 window |
| 2026-12-07 | Mon | a clock after the 2024 what-if year |
| 2026-12-14 | Mon | enrollment for a period starting Mon 2027-01-04 |
| 2027-02-26 / 2027-03-01 / 2027-08-31 | Fri / Mon / Tue | 2027 purchases / the March offering reset |
| 2027-09-01 / 2027-09-08 | Wed / Wed | an offering grant day / a sandbox-entry date |
| 2028-02-29 | Tue | the leap-day purchase |
| 2029-02-28 / 2029-03-01 | Wed / Thu | its first anniversary / its first long-term day |
| 2029-09-03 / 2029-09-04 | Mon (Labor Day) / Tue | an offering's grant day |
| 2030-02-28 | Thu | a purchase on the last weekday of Feb 2030 |
| 2031-02-28 / 2031-03-03 | Fri / Mon | its first anniversary / the next trading day |
| 2031-09-04 / 2031-09-05 | Thu / Fri | the day before / day of its first qualifying day |

### Invented figures (and the arithmetic behind every expected value)

- **ESPP lot** (`seed_lot` in `tests/test_taxes_api.py`, and the `espp()` helper defaults in `tests/test_tax_whatif.py`): 10 shares, subscription 100, purchase FMV 120, purchase price 85, discount 15 %, sale price 150.
  - **Disqualified:** ordinary (120 − 85) × 10 = 350.00; capital (150 − 120) × 10 = 300.00; basis 10 × 85 = 850.00, plus 350.00 = 1,200.00.
  - **Qualified:** ordinary = min(gain 650.00, 10 × 100 × 15 % = 150.00) = 150.00; basis 1,000.00; capital 500.00.
  - **Four shares:** proceeds 600.00, ordinary 140.00, capital 120.00, basis 340.00 + 140.00 = 480.00.
- **Pace** (192,000 salary at 10 % over 24 checks): 800.00 a payday, 12 paydays a half, so 9,600.00 + 9,600.00 = 19,200.00 a window.
  - Limit 25,000; the practical cap without a quote is 25,000 × 0.85 = 21,250.00.
  - **Subscription 40.00, quote 30.00:** 25,000 / 40 = 625 shares, each at ceil2(0.85 × 30.00) = 25.50, so 15,937.50.
  - **Quote 30.04:** 0.85 × 30.04 = 25.534, which ceils to 25.54; 625 × 25.54 = 15,962.50 (half-up would give 25.53 and 15,956.25).
  - **Quote 52.00:** min(40, 52) = 40; ceil2(34.00) = 34.00; 625 × 34.00 = 21,250.00.
  - **Ratios:** 19,200 / 25,000 = 0.7680; 19,200 / 21,250 = 0.9035 ("ok"); 19,200 / 15,937.50 = 1.2047 ("over"), so the excess is 19,200.00 − 15,937.50 = 3,262.50.
  - **A 5 % scenario from Oct 5:** Sep 15 and Sep 30 stay at 800.00; the other 22 paydays are 400.00. 1,600 + 8,800 = 10,400.00.

---

## File map

| File | Change | Task |
| --- | --- | --- |
| `backend/app/services/tax_whatif.py` | `first_anniversary` Feb 29 → Feb 28; `decompose_espp(sale_date=…)`; `EsppSaleDetail` += `sale_date`, `adjusted_basis` | 1, 2 |
| `backend/app/schemas/taxes.py` | `EsppSaleDetailOut` += `sale_date`, `adjusted_basis`; `EsppSaleIn` += `shares`, `sale_date` | 2, 3 |
| `backend/app/api/taxes.py` | reconciliation keyword; default sale day; money import; `ESPP_SHARES_MAX_ABS`, `_espp_leg_shares`, `_espp_leg_sale_date`; each leg's shares and sale date | 2, 3 |
| `backend/app/services/sandbox_links.py` | `espp_entry` four-field grammar; `whatif_entries` | 4 |
| `backend/app/services/assistant_tools.py` | `run_tax_whatif` description | 4 |
| `backend/app/api/paycheck.py` | ESPP range constants, `_validated_espp_pct`, `_validated_profile(espp_range=…)`, PATCH and preview wiring | 5 |
| `backend/app/services/espp_pace.py` | `purchase_year`, `covering_subscription_price`, `_practical_cap`; `espp_pace_item(subscription_price=…, quote=…)` | 6 |
| `backend/app/services/limit_check.py` | `PaceItem.soft_limit_basis` | 6 |
| `backend/app/schemas/paycheck.py` | `PaceItemOut.soft_limit_basis` | 6 |
| `backend/app/api/paycheck.py` | `PaceInputs` += `offerings`, `quote`; `_pace_inputs` reads them; `_pace_rows` window and cap inputs | 7 |
| `backend/app/services/assistant_evidence.py` | "Practical ESPP cap" definition by basis | 8 |
| `backend/app/services/calendar/model.py` | `EVENT_TYPES`, `TYPE_SOURCE` += two types | 9 |
| `backend/app/schemas/calendar.py` | `CalendarEventType` += two types | 9 |
| `backend/app/services/calendar/generators/espp.py` | withdrawal and enrollment events; plans one year past the window | 9 |
| `backend/app/services/withholding_calc.py` | the CA supplemental comment | 10 |
| `backend/tests/test_tax_whatif.py` | Feb 29 test; helper keyword; hand-built detail; new basis test | 1, 2 |
| `backend/tests/test_taxes_api.py` | disqualified pin; `seed_lot` keywords; five new tests | 2, 3 |
| `backend/tests/test_sandbox_links.py` | new test | 4 |
| `backend/tests/test_assistant_tools.py` | new test | 4 |
| `backend/tests/test_paycheck_espp_range.py` (new) | the rate range on every write | 5 |
| `backend/tests/test_espp_pace.py` | basis asserts; seven new tests | 6 |
| `backend/tests/test_limit_check.py` | basis is None on non-ESPP rows | 6 |
| `backend/tests/test_paycheck_espp_pace_api.py` (new) | window and cap through the router | 7 |
| `backend/tests/test_paycheck_espp_participant.py` | re-dated one year back | 7 |
| `backend/tests/test_paycheck_preview_api.py` | two comments | 7 |
| `backend/tests/test_assistant_evidence.py` | imports; new test | 8 |
| `backend/tests/calendar/test_model.py` | vocabulary | 9 |
| `backend/tests/calendar/test_generators.py` | three new tests | 9 |
| `backend/tests/test_calendar_api.py` | one new test | 9 |

## Existing tests that pin today's behaviour and change

1. **`backend/tests/test_tax_whatif.py`:**
   - **The `espp()` helper (Task 2)** now passes `sale_date=today` to `decompose_espp`. The helper's own `today` parameter keeps its name, so none of its callers change.
   - **`test_february_29_has_its_anniversary_on_march_1` (Task 1)** becomes `test_february_29_has_its_anniversary_on_february_28`:
     - `first_anniversary(date(2028, 2, 29))` is now `date(2029, 2, 28)`; it was `date(2029, 3, 1)`.
     - `is_long_term(date(2028, 2, 29), date(2029, 3, 1))` is now `True`; it was `False`.
     - The old `date(2029, 3, 2)` assert gives way to a decomposition check: a sale on Wed 2029-02-28 is short-term and one on Thu 2029-03-01 is long-term.
     - The leap-year-anniversary lines at the end stay.
   - **`test_apply_scenario_bumps_the_component_and_leaves_the_total_to_the_engine` (Task 2):** its hand-built `EsppSaleDetail` gains `sale_date=TODAY` and `adjusted_basis=D("1200.00")`. Its assertions do not change.
2. **`backend/tests/test_taxes_api.py`:**
   - **`test_what_if_espp_disqualified_hits_w2_not_fica` (Task 2):** the clock is frozen on Mon 2026-12-07. The expected detail gains `"sale_date": "2026-12-07"` and `"adjusted_basis": "1200.00"`; every other value stays.
   - **`seed_lot` (Task 3)** gains keyword-only `purchase_date` and `qualifying_date`. Their defaults are today's literals, so every caller is unchanged.
3. **`backend/tests/test_espp_pace.py` (Task 6):**
   - `test_the_golden_window_and_verdict` also asserts `soft_limit_basis == "subscription"`.
   - `test_a_missing_limit_is_a_call_to_action_with_no_meter` also asserts `soft_limit_basis is None`.
4. **`backend/tests/test_limit_check.py::test_every_row_carries_the_default_measure_and_no_espp_extras` (Task 6)** also asserts `item.soft_limit_basis is None`.
5. **`backend/tests/test_paycheck_espp_participant.py` (Task 7)** is re-dated one year earlier. Its amounts do not change.
   - **Why:** on its frozen 2026-09-23 the strip now models the Sep 2026–Aug 2027 window. The two stored 2026 purchases it grades are not in that window.
   - **What moves:**
     - TODAY becomes Sat 2025-08-30, the day after the Fri 2025-08-29 purchase.
     - The limits year becomes 2025.
     - The stored periods become Sep 1 2024–Fri Feb 28 2025 and Mar 1–Fri Aug 29 2025, with labels "February 2025 Purchase" and "August 2025 Purchase".
     - The profile dates 2026-01-01 and 2027-01-01 become 2025-01-01 and 2026-01-01.
6. **`backend/tests/test_paycheck_preview_api.py` (Task 7):** two comments only. Its assertions hold in both windows.
7. **`backend/tests/calendar/test_model.py::test_vocabularies_are_the_spec_lists` (Task 9):** `EVENT_TYPES` gains `"espp_withdrawal", "espp_enrollment"` at the end.

**Checked and unaffected:**

- **`tests/test_paycheck_comp_api.py`:**
  - Its ESPP pace pin runs on the real clock with no ticker and no offering, so the cap keeps the subscription basis, 21,250.00, in either window.
  - Every `espp_pct` it POSTs or PATCHes is 0, inside 0.01–0.25, or the mis-scaled `"11"`, which keeps the 0–1 sentence.
- **`tests/test_projection_api.py`** writes an out-of-range `espp_pct` through the ORM. The range is write-only on the API.
- **`tests/test_sandbox_purity.py`:** `_pace_inputs` adds SELECTs only.
- **`tests/test_employer_ticker.py`:** no direct `espp_ticker` read is added; the quote comes through `_espp_quote`.
- **`tests/calendar/*`** (including `test_ics.py` and `test_feed_api.py`): the new types are not `DEADLINE_TYPES`, so they get no VALARM. The existing tests assert per type.
- **`tests/test_limits_api.py`, `tests/test_assistant_context.py`:** unaffected.

The dry run's full suite passed with all of this applied.

---

### Task 0: Pre-flight (no code)

**Files:** none.

- [ ] **Step 1: Check the worktree, its branch and its base**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git status --short --branch
grep -c semi_monthly_paydays backend/app/services/withholding_calc.py
grep -c load_vest_exceptions backend/app/api/taxes.py
```

Expected:

- `## espp-tax` and nothing else (a clean tree).
- Both counts are at least 1: comp lane 2 put `semi_monthly_paydays` in `withholding_calc.py`, and comp lane 1 put `load_vest_exceptions` in `api/taxes.py`.

Stop and report in any of these cases. Do not create, reset or rebase anything.

- The directory does not exist.
- The branch is not `espp-tax`.
- The tree is dirty.
- Either count is 0, which means the base predates the comp merges.

- [ ] **Step 2: Check the anchors this plan edits**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
grep -cF "today=lot.sold_date," app/api/taxes.py
grep -cF "discount=espp_discount," app/api/taxes.py
grep -cF "return date(purchase.year + 1, 3, 1)" app/services/tax_whatif.py
grep -cF "plan_year_rows(today.year, inputs.periods, [], None, None)" app/api/paycheck.py
grep -cF "MATCH_RATE_MAX = Decimal(2)" app/api/paycheck.py
grep -cF "soft_limit = None if limit is None else half_up2(limit * (ONE - discount))" app/services/espp_pace.py
grep -cF "for year in range(window.start.year, window.end.year + 1):" app/services/calendar/generators/espp.py
grep -cF "CA stock-option/ESPP supplemental rate" app/services/withholding_calc.py
grep -cF "def espp_entry(lot_id: int, sale_price: Decimal | None = None) -> str:" app/services/sandbox_links.py
grep -cF '"[{lot_id, sale_price?}]. overrides: {input_key: amount|null}."' app/services/assistant_tools.py
```

Expected: every line prints `1`. If any prints something else, a lane has already touched that code: stop and report.

- [ ] **Step 3: Baseline — the files this lane touches are green**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_tax_whatif.py tests/test_taxes_api.py tests/test_sandbox_links.py tests/test_assistant_tools.py tests/test_paycheck_preview_api.py tests/test_paycheck_comp_api.py tests/test_paycheck_espp_participant.py tests/test_espp_pace.py tests/test_limit_check.py tests/test_sandbox_purity.py tests/test_assistant_evidence.py tests/calendar tests/test_calendar_api.py -q -p no:cacheprovider -n 4
```

Expected: 0 failed and 0 errors (`542 passed` on main @398c3ba5). If anything fails before you change a line, stop and report it as a pre-existing failure.

There is no commit for Task 0.

---

### Task 1: A Feb 29 purchase's first anniversary is Feb 28 (§2, rule H)

**Files:**
- Modify: `backend/app/services/tax_whatif.py` (`first_anniversary`)
- Test: `backend/tests/test_tax_whatif.py` (the Feb 29 test)

- [ ] **Step 1: Rewrite the Feb 29 test**

**Find** in `backend/tests/test_tax_whatif.py`:
```python
def test_february_29_has_its_anniversary_on_march_1():
    """A leap-day purchase has no anniversary in a non-leap year; the decision is March 1,
    so the sale must be March 2 or later to be long-term."""
    leap_day = date(2028, 2, 29)
    assert first_anniversary(leap_day) == date(2029, 3, 1)
    assert not is_long_term(leap_day, date(2029, 2, 28))
    assert not is_long_term(leap_day, date(2029, 3, 1))
    assert is_long_term(leap_day, date(2029, 3, 2))
```

**Replace with:**
```python
def test_february_29_has_its_anniversary_on_february_28():
    """2026-12-06 spec §2 (rule H): a leap-day purchase's anniversary in a non-leap year is
    February 28, the same anniversary the first-qualifying-day rule counts from (it was
    March 1). Long-term still means STRICTLY after it, so the sale must be March 1 or later."""
    leap_day = date(2028, 2, 29)  # a Tuesday, the last weekday of February 2028
    assert first_anniversary(leap_day) == date(2029, 2, 28)
    assert not is_long_term(leap_day, date(2029, 2, 28))
    assert is_long_term(leap_day, date(2029, 3, 1))
    # The decomposition reads the same rule. An offering granted Wed 2027-09-01 puts the
    # first qualifying day at max(2029-09-01, 2029-02-28) + 1 = 2029-09-02, so both sales
    # below are disqualifying and only the capital term moves.
    for sale_day, term in ((date(2029, 2, 28), "short"), (date(2029, 3, 1), "long")):
        detail = espp(
            sale_price="150",
            purchase_date=leap_day,
            qualifying_date=date(2029, 9, 2),
            today=sale_day,
        )
        assert (detail.disposition, detail.term) == ("disqualified", term)
```

The test's last three lines stay as they are: the comment "And a purchase whose anniversary year IS a leap year keeps its own date." and its two asserts.

- [ ] **Step 2: Run it and watch it fail**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_tax_whatif.py -q -p no:cacheprovider
```

Expected: `1 failed, 13 passed`. The failure is `test_february_29_has_its_anniversary_on_february_28` with `AssertionError: assert datetime.date(2029, 3, 1) == datetime.date(2029, 2, 28)`.

- [ ] **Step 3: Implement**

**Find** in `backend/app/services/tax_whatif.py`:
```python
    February 29 has no anniversary in a non-leap year; the decision (2026-09-09 spec 4i) is
    March 1, which is also where the IRS's "the day after the anniversary" counting lands.
    """
    try:
        return purchase.replace(year=purchase.year + 1)
    except ValueError:
        return date(purchase.year + 1, 3, 1)
```

**Replace with:**
```python
    February 29 has no anniversary in a non-leap year: there it is February 28 (2026-12-06
    spec §2, rule H), the anniversary the first-qualifying-day rule counts from too. It was
    March 1 (2026-09-09 spec 4i). `is_long_term` still wants a sale STRICTLY after it, so a
    Feb 29 purchase turns long-term on March 1.
    """
    try:
        return purchase.replace(year=purchase.year + 1)
    except ValueError:
        return date(purchase.year + 1, 2, 28)
```

- [ ] **Step 4: Run it and watch it pass, then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_tax_whatif.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `14 passed`, then `All checks passed!` and `… files already formatted`.

- [ ] **Step 5: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/services/tax_whatif.py backend/tests/test_tax_whatif.py
git commit -F - <<'EOF'
fix(taxes): a Feb 29 ESPP purchase's first anniversary is Feb 28

2026-12-06 spec §2 (rule H): in a non-leap year a leap-day purchase's anniversary is
Feb 28, the one the first-qualifying-day rule counts from. Long-term still means strictly
after it, so such a lot turns long-term on Mar 1.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 2: Each ESPP leg carries its sale date and adjusted basis; the default sale day (§9)

**Files:**
- Modify: `backend/app/services/tax_whatif.py` (module docstring, `EsppSaleDetail`, `decompose_espp`)
- Modify: `backend/app/schemas/taxes.py` (`EsppSaleDetailOut`)
- Modify: `backend/app/api/taxes.py`
  - the reconciliation call's keyword;
  - the `what_if` docstring;
  - `default_sale_date`;
  - the what-if `decompose_espp` call.
- Test: `backend/tests/test_tax_whatif.py`, `backend/tests/test_taxes_api.py`

- [ ] **Step 1: Write the failing tests**

**Find** in `backend/tests/test_tax_whatif.py`:
```python
        sale_price=D(sale_price),
        today=today,
        discount=D(discount),
    )
```

**Replace with:**
```python
        sale_price=D(sale_price),
        sale_date=today,  # the leg's sale day: the disposition and the term are judged on it
        discount=D(discount),
    )
```

**Find** in `backend/tests/test_tax_whatif.py`:
```python
# --- key mapping ---
```

**Replace with:**
```python
def test_each_leg_carries_its_sale_date_and_adjusted_basis():
    """2026-12-06 spec §9 (rule I): the tax basis is the purchase cost plus the ordinary
    income the sale reports, so proceeds less it is the capital leg; and the disposition is
    judged on the leg's own sale date."""
    disqualified = espp(sale_price="150")
    assert disqualified.sale_date == TODAY
    assert str(disqualified.adjusted_basis) == "1200.00"  # 10 x 85 = 850.00 + 350.00 ordinary
    # 1500.00 - 1200.00 = 300.00
    assert disqualified.proceeds - disqualified.adjusted_basis == disqualified.capital_gain
    qualified = espp(sale_price="150", today=QUALIFYING)
    assert qualified.sale_date == QUALIFYING
    assert str(qualified.adjusted_basis) == "1000.00"  # 850.00 + the 150.00 capped ordinary
    # 1500.00 - 1000.00 = 500.00
    assert qualified.proceeds - qualified.adjusted_basis == qualified.capital_gain
    loss = espp(sale_price="80", today=QUALIFYING)
    assert str(loss.adjusted_basis) == "850.00"  # a qualified loss reports no ordinary income
    # The day before the first qualifying day is still a disqualifying sale.
    day_before = espp(sale_price="150", today=QUALIFYING - timedelta(days=1))
    assert day_before.disposition == "disqualified"


# --- key mapping ---
```

**Find** in `backend/tests/test_tax_whatif.py`:
```python
        shares=D("10"),
        sale_price=D("150"),
        proceeds=D("1500.00"),
        ordinary_income=D("350.00"),
```

**Replace with:**
```python
        shares=D("10"),
        sale_date=TODAY,
        sale_price=D("150"),
        proceeds=D("1500.00"),
        adjusted_basis=D("1200.00"),  # 10 x 85 = 850.00 + the 350.00 ordinary
        ordinary_income=D("350.00"),
```

**Find** in `backend/tests/test_taxes_api.py`:
```python
async def test_what_if_espp_disqualified_hits_w2_not_fica(auth_client, db, definitions):
```

**Replace with:**
```python
async def test_what_if_espp_disqualified_hits_w2_not_fica(
    auth_client, db, definitions, monkeypatch
):
```

**Find** in `backend/tests/test_taxes_api.py`:
```python
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)

    body = await what_if(auth_client, espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}])

    assert body["espp_sale_details"] == [
```

**Replace with:**
```python
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    # The leg names no sale day, so it sells on the default one (2026-12-06 spec §9): read on
    # Mon 2026-12-07, a 2024 what-if can only sell today.
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 12, 7))

    body = await what_if(auth_client, espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}])

    assert body["espp_sale_details"] == [
```

**Find** in `backend/tests/test_taxes_api.py`:
```python
            "shares": "10.0000",
            "sale_price": "150.0000",
            "proceeds": "1500.00",
            "ordinary_income": "350.00",  # (120 - 85) x 10, the bargain element at purchase
```

**Replace with:**
```python
            "shares": "10.0000",
            "sale_date": "2026-12-07",
            "sale_price": "150.0000",
            "proceeds": "1500.00",
            "adjusted_basis": "1200.00",  # 10 x 85 = 850.00 + the 350.00 ordinary
            "ordinary_income": "350.00",  # (120 - 85) x 10, the bargain element at purchase
```

**Find** in `backend/tests/test_taxes_api.py`:
```python
async def test_sale_summary_with_legs_only_is_the_delta(auth_client, db, definitions):
```

**Replace with:**
```python
@pytest.mark.parametrize(
    ("today", "expected"),
    [
        (date(2024, 6, 14), "2024-06-14"),  # a Friday in the what-if year: today
        (date(2023, 11, 20), "2024-01-01"),  # a Monday the year before: Jan 1 of the year
        (date(2026, 12, 7), "2026-12-07"),  # a Monday after it: never a day already behind us
    ],
)
async def test_an_espp_leg_without_a_sale_date_sells_on_the_default_day(
    auth_client, db, definitions, monkeypatch, today, expected
):
    """2026-12-06 spec §9: today when the what-if year is the current one, else Jan 1 of
    that year, but never earlier than today."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    monkeypatch.setattr("app.services.clock.product_today", lambda: today)
    body = await what_if(auth_client, espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000"}])
    [detail] = body["espp_sale_details"]
    assert detail["sale_date"] == expected
    # Bought 2020-02-28, qualifying 2099: every default day is a long-held disqualifying sale.
    assert (detail["disposition"], detail["term"]) == ("disqualified", "long")


async def test_sale_summary_with_legs_only_is_the_delta(auth_client, db, definitions):
```

- [ ] **Step 2: Run them and watch them fail**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_tax_whatif.py tests/test_taxes_api.py -q -p no:cacheprovider
```

Expected: `16 failed, 127 passed`.

- **In `test_tax_whatif.py`:**
  - Every test that decomposes through the `espp()` helper (11 of them, including the two above) fails with `TypeError: decompose_espp() got an unexpected keyword argument 'sale_date'`.
  - `test_apply_scenario_bumps_the_component_and_leaves_the_total_to_the_engine` fails with `TypeError: EsppSaleDetail.__init__() got an unexpected keyword argument 'sale_date'`.
- **In `test_taxes_api.py`:**
  - `test_what_if_espp_disqualified_hits_w2_not_fica` fails on the detail comparison: there are no `sale_date` or `adjusted_basis` keys yet.
  - The three `test_an_espp_leg_without_a_sale_date_sells_on_the_default_day` cases fail with `KeyError: 'sale_date'`.

- [ ] **Step 3: Implement**

**Find** in `backend/app/services/tax_whatif.py`:
```python
disposition from the stored qualifying_date, the disqualified bargain element from the
```

**Replace with:**
```python
disposition from the stored qualifying_date, judged on the leg's own sale date (2026-12-06
spec §9), the disqualified bargain element from the
```

**Find** in `backend/app/services/tax_whatif.py`:
```python
class EsppSaleDetail:
    lot_id: int
    purchase_date: date
    shares: Decimal
    sale_price: Decimal
    proceeds: Decimal
    ordinary_income: Decimal
```

**Replace with:**
```python
class EsppSaleDetail:
    lot_id: int
    purchase_date: date
    shares: Decimal
    # The day the leg sells: the disposition and the capital term are judged on it.
    sale_date: date
    sale_price: Decimal
    proceeds: Decimal
    # The TAX basis (rule I): the purchase cost plus the ordinary income the sale reports.
    # The 1099-B reports the cost alone; Form 8949 adjusts it.
    adjusted_basis: Decimal
    ordinary_income: Decimal
```

**Find** in `backend/app/services/tax_whatif.py`:
```python
    sale_price: Decimal,
    today: date,
    discount: Decimal,
) -> EsppSaleDetail:
    proceeds = (shares * sale_price).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
    total_gain = (shares * (sale_price - purchase_price)).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
    qualified = today >= qualifying_date
```

**Replace with:**
```python
    sale_price: Decimal,
    sale_date: date,
    discount: Decimal,
) -> EsppSaleDetail:
    """One leg sold on `sale_date` (2026-12-06 spec §9): qualified from the stored first
    qualifying day on, and a disqualified leg's capital term from its holding since purchase.

    `adjusted_basis` is the spec's price x shares + ordinary income. Each figure is rounded to
    the cent on its own, so proceeds - adjusted_basis can sit a cent off `capital_gain`.
    """
    proceeds = (shares * sale_price).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
    total_gain = (shares * (sale_price - purchase_price)).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
    qualified = sale_date >= qualifying_date
```

**Find** in `backend/app/services/tax_whatif.py`:
```python
        term = "long" if is_long_term(purchase_date, today) else "short"
    return EsppSaleDetail(
        lot_id=lot_id,
        purchase_date=purchase_date,
        shares=shares,
        sale_price=sale_price,
        proceeds=proceeds,
        ordinary_income=ordinary,
```

**Replace with:**
```python
        term = "long" if is_long_term(purchase_date, sale_date) else "short"
    cost = (shares * purchase_price).quantize(MONEY_Q, rounding=ROUND_HALF_UP)
    return EsppSaleDetail(
        lot_id=lot_id,
        purchase_date=purchase_date,
        shares=shares,
        sale_date=sale_date,
        sale_price=sale_price,
        proceeds=proceeds,
        adjusted_basis=cost + ordinary,
        ordinary_income=ordinary,
```

**Find** in `backend/app/schemas/taxes.py`:
```python
class EsppSaleDetailOut(BaseModel):
    lot_id: int
    purchase_date: date
    shares: Decimal
    sale_price: Decimal
    proceeds: Decimal
    ordinary_income: Decimal
```

**Replace with:**
```python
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
```

This one keyword is outside the what-if region (Ground rule 7). It is the tax reconciliation over the year's recorded sales: same value, new parameter name.

**Find** in `backend/app/api/taxes.py`:
```python
                sale_price=lot.sold_price,
                today=lot.sold_date,
```

**Replace with:**
```python
                sale_price=lot.sold_price,
                sale_date=lot.sold_date,
```

**Find** in `backend/app/api/taxes.py`:
```python
    (paycheck.py's clock posture) for ESPP disposition dating."""
```

**Replace with:**
```python
    (paycheck.py's clock posture) for the ESPP legs' default sale day."""
```

**Find** in `backend/app/api/taxes.py`:
```python
        espp_discount = await read_espp_discount(db)
        for leg in body.espp_sales:
```

**Replace with:**
```python
        espp_discount = await read_espp_discount(db)
        # A leg's default sale day (2026-12-06 spec §9): today in the current year, Jan 1 of a
        # future one, and never a day already behind us, which is today again for a past year.
        default_sale_date = max(today, date(year, 1, 1))
        for leg in body.espp_sales:
```

**Find** in `backend/app/api/taxes.py`:
```python
                    sale_price=sale_price,
                    today=today,
                    discount=espp_discount,
```

**Replace with:**
```python
                    sale_price=sale_price,
                    sale_date=default_sale_date,
                    discount=espp_discount,
```

- [ ] **Step 4: Run them and watch them pass, then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_tax_whatif.py tests/test_taxes_api.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `143 passed`, then `All checks passed!` and `… files already formatted`.

- [ ] **Step 5: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/services/tax_whatif.py backend/app/schemas/taxes.py backend/app/api/taxes.py backend/tests/test_tax_whatif.py backend/tests/test_taxes_api.py
git commit -F - <<'EOF'
feat(taxes): ESPP what-if legs carry their sale date and adjusted basis

2026-12-06 spec §9: decompose_espp judges the disposition and the capital term on the leg's
sale date, and each detail reports it with the tax basis (purchase cost + ordinary income).
A leg sells today, or on Jan 1 of a future what-if year, never on a day already behind us.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 3: An ESPP leg can sell part of a lot on a chosen day (§9)

**Files:**
- Modify: `backend/app/schemas/taxes.py` (`EsppSaleIn`)
- Modify: `backend/app/api/taxes.py`
  - the money import;
  - `ESPP_SHARES_MAX_ABS`, `_espp_leg_shares` and `_espp_leg_sale_date`;
  - the what-if loop.
- Test: `backend/tests/test_taxes_api.py` (`seed_lot`, four new tests)

- [ ] **Step 1: Write the failing tests**

**Find** in `backend/tests/test_taxes_api.py`:
```python
async def seed_lot(db, *, sold: bool = False) -> int:
    """One unsold ESPP lot, hand-computable: 10 sh, sub 100, FMV 120, price 85.

    The dates are chosen so BOTH the disposition and the term are the same on any day the
    suite runs — the router reads the real clock, so a lot whose qualifying date is decades
    out is always disqualified, and a purchase decades back is always long-term.
    """
    lot = EsppLot(
        purchase_date=date(2020, 2, 28),
        qualifying_date=date(2099, 1, 1),
```

**Replace with:**
```python
async def seed_lot(
    db,
    *,
    sold: bool = False,
    purchase_date: date = date(2020, 2, 28),
    qualifying_date: date = date(2099, 1, 1),
) -> int:
    """One unsold ESPP lot, hand-computable: 10 sh, sub 100, FMV 120, price 85.

    The default dates are chosen so BOTH the disposition and the term are the same on any day
    the suite runs — the router reads the real clock, so a lot whose qualifying date is
    decades out is always disqualified, and a purchase decades back is always long-term.
    """
    lot = EsppLot(
        purchase_date=purchase_date,
        qualifying_date=qualifying_date,
```

**Find** in `backend/tests/test_taxes_api.py`:
```python
async def test_sale_summary_with_legs_only_is_the_delta(auth_client, db, definitions):
```

**Replace with:**
```python
async def test_what_if_espp_sells_part_of_a_lot(auth_client, db, definitions):
    """2026-12-06 spec §9: `shares` sells part of the lot, and every figure scales with it."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    body = await what_if(
        auth_client, espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000", "shares": "4"}]
    )
    [detail] = body["espp_sale_details"]
    assert detail["shares"] == "4.0000"  # the lot column's 4 dp
    assert detail["proceeds"] == "600.00"  # 4 x 150
    assert detail["ordinary_income"] == "140.00"  # (120 - 85) x 4
    assert detail["capital_gain"] == "120.00"  # (150 - 120) x 4
    assert detail["adjusted_basis"] == "480.00"  # 4 x 85 = 340.00 + 140.00
    assert body["sale_summary"]["proceeds"] == "600.00"
    assert body["sale_summary"]["gain"] == "260.00"  # 140.00 ordinary + 120.00 capital


@pytest.mark.parametrize(
    ("shares", "message"),
    [
        ("12", "selling 12.0000 shares of lot {lot} — only 10.0000 held"),
        ("0", "shares must be positive"),
        ("-1", "shares must be positive"),
        ("0.00001", "shares must be positive"),  # 0.0000 at the column's 4 dp
        ("1e9", "shares: |value| must be below 10^8"),  # espp_lots.shares is Numeric(12,4)
    ],
)
async def test_what_if_espp_shares_stay_inside_the_lot(
    auth_client, db, definitions, shares, message
):
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    resp = await auth_client.post(
        WHAT_IF,
        json={
            "year": 2024,
            "espp_sales": [{"lot_id": lot_id, "sale_price": "150", "shares": shares}],
        },
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == message.format(lot=lot_id)


@pytest.mark.parametrize(
    ("sale_date", "disposition", "term", "ordinary", "capital", "basis"),
    [
        # Fri: the first anniversary itself is still short-term.
        ("2031-02-28", "disqualified", "short", "350.00", "300.00", "1200.00"),
        # Mon: the next trading day is past it.
        ("2031-03-03", "disqualified", "long", "350.00", "300.00", "1200.00"),
        # Thu: the day before the first qualifying day.
        ("2031-09-04", "disqualified", "long", "350.00", "300.00", "1200.00"),
        # Fri: the first qualifying day; ordinary = min(650.00 gain, 10 x 100 x 15 % = 150.00).
        ("2031-09-05", "qualified", "long", "150.00", "500.00", "1000.00"),
    ],
)
async def test_what_if_espp_judges_each_leg_on_its_sale_date(
    auth_client, db, definitions, sale_date, disposition, term, ordinary, capital, basis
):
    """2026-12-06 spec §9: QD/DD and the capital term follow the leg's own sale day. The lot
    was bought Thu 2030-02-28 in an offering granted Tue 2029-09-04 (Mon Sep 3 is Labor Day),
    so its first qualifying day is max(2031-09-04, 2031-02-28) + 1 = 2031-09-05. Disqualified:
    ordinary (120 - 85) x 10, capital (150 - 120) x 10, basis 850.00 + 350.00."""
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db, purchase_date=date(2030, 2, 28), qualifying_date=date(2031, 9, 5))
    body = await what_if(
        auth_client,
        espp_sales=[{"lot_id": lot_id, "sale_price": "150.0000", "sale_date": sale_date}],
    )
    [detail] = body["espp_sale_details"]
    assert (detail["sale_date"], detail["disposition"], detail["term"]) == (
        sale_date,
        disposition,
        term,
    )
    assert (detail["ordinary_income"], detail["capital_gain"], detail["adjusted_basis"]) == (
        ordinary,
        capital,
        basis,
    )


@pytest.mark.parametrize(
    ("sale_date", "message"),
    [
        ("2020-02-27", "sale_date must be on or after the lot's purchase date (2020-02-28)"),
        ("3026-01-01", "sale_date: date must be between 1900-01-01 and 2100-12-31"),
    ],
)
async def test_what_if_espp_sale_date_is_fenced(auth_client, db, definitions, sale_date, message):
    await seeded_2024(auth_client)
    lot_id = await seed_lot(db)
    resp = await auth_client.post(
        WHAT_IF,
        json={
            "year": 2024,
            "espp_sales": [{"lot_id": lot_id, "sale_price": "150", "sale_date": sale_date}],
        },
    )
    assert resp.status_code == 422
    assert resp.json()["detail"] == message


async def test_sale_summary_with_legs_only_is_the_delta(auth_client, db, definitions):
```

- [ ] **Step 2: Run them and watch them fail**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_api.py -q -p no:cacheprovider
```

Expected: `12 failed, 128 passed`. Pydantic drops the unknown fields and the router sells the whole lot on the default day.

- `test_what_if_espp_sells_part_of_a_lot` fails with `AssertionError: assert '10.0000' == '4.0000'`.
- The five `test_what_if_espp_shares_stay_inside_the_lot` cases fail with `assert 200 == 422`.
- The four `test_what_if_espp_judges_each_leg_on_its_sale_date` cases fail with `AssertionError`: the detail's `sale_date` is the run day, not the typed day.
- The two `test_what_if_espp_sale_date_is_fenced` cases fail with `assert 200 == 422`.

- [ ] **Step 3: Implement**

**Find** in `backend/app/schemas/taxes.py`:
```python
class EsppSaleIn(BaseModel):
    lot_id: int
    sale_price: Decimal | None = None  # None -> the ESPP ticker's latest quote
```

**Replace with:**
```python
class EsppSaleIn(BaseModel):
    lot_id: int
    sale_price: Decimal | None = None  # None -> the ESPP ticker's latest quote
    # None -> the whole lot; else > 0 and <= the lot's shares (2026-12-06 spec §9). Modelled
    # only: recording a partial sale needs a sales table (a follow-up).
    shares: Decimal | None = None
    # None -> today, Jan 1 of a future what-if year, never a day already behind us.
    sale_date: date | None = None
```

**Find** in `backend/app/api/taxes.py`:
```python
    quantize_shares,
)
from app.services.people import load_people, primary_person
```

**Replace with:**
```python
    quantize_shares,
    require_reasonable_date,
)
from app.services.people import load_people, primary_person
```

**Find** in `backend/app/api/taxes.py`:
```python
@router.post("/what-if", response_model=WhatIfOut)
```

**Replace with:**
```python
# espp_lots.shares is Numeric(12,4): eight integer digits, four decimals.
ESPP_SHARES_MAX_ABS = Decimal(10) ** 8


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
    what-if year: the default for a past year is today, outside it too (spec §9)."""
    require_reasonable_date(value, "sale_date")
    if value < lot.purchase_date:
        raise HTTPException(
            status_code=422,
            detail=f"sale_date must be on or after the lot's purchase date ({lot.purchase_date})",
        )
    return value


@router.post("/what-if", response_model=WhatIfOut)
```

**Find** in `backend/app/api/taxes.py`:
```python
            if lot.sold_date is not None:
                raise HTTPException(status_code=409, detail=f"lot {leg.lot_id} already sold")
```

**Replace with:**
```python
            if lot.sold_date is not None:
                raise HTTPException(status_code=409, detail=f"lot {leg.lot_id} already sold")
            leg_shares = lot.shares if leg.shares is None else _espp_leg_shares(leg.shares, lot)
            leg_sale_date = (
                default_sale_date
                if leg.sale_date is None
                else _espp_leg_sale_date(leg.sale_date, lot)
            )
```

**Find** in `backend/app/api/taxes.py`:
```python
                    shares=lot.shares,
                    subscription_price=lot.subscription_price,
                    purchase_fmv=lot.purchase_fmv,
                    purchase_price=lot.purchase_price,
                    sale_price=sale_price,
                    sale_date=default_sale_date,
```

**Replace with:**
```python
                    shares=leg_shares,
                    subscription_price=lot.subscription_price,
                    purchase_fmv=lot.purchase_fmv,
                    purchase_price=lot.purchase_price,
                    sale_price=sale_price,
                    sale_date=leg_sale_date,
```

- [ ] **Step 4: Run them and watch them pass, then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_taxes_api.py tests/test_tax_whatif.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `155 passed`, then `All checks passed!` and `… files already formatted`.

- [ ] **Step 5: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/schemas/taxes.py backend/app/api/taxes.py backend/tests/test_taxes_api.py
git commit -F - <<'EOF'
feat(taxes): an ESPP what-if leg can sell part of a lot on a chosen day

2026-12-06 spec §9: EsppSaleIn takes shares (more than none, no more than the lot holds,
at the column's 4 dp) and sale_date (a real date, not before the purchase). Modelled only:
recording a partial sale needs a sales table.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 4: The sandbox grammar and the assistant's what-if tool carry the two leg fields (§9)

**Files:**
- Modify: `backend/app/services/sandbox_links.py` (`espp_entry`, `whatif_entries`)
- Modify: `backend/app/services/assistant_tools.py` (the `run_tax_whatif` description)
- Test: `backend/tests/test_sandbox_links.py`, `backend/tests/test_assistant_tools.py`

**Why:**

- `whatif_entries` turns a what-if body into the page's sandbox link. Without the new fields, a partial or dated leg would come back from a link as a whole-lot sale on the default day.
- The tool's description is the only place a model learns the fields exist.

`backend/tests/fixtures/sandbox_entries.json`, the codec fixture shared with the frontend, is **not** changed here. Its new case lands with E3's codec; see the cross-lane notes.

- [ ] **Step 1: Write the failing tests**

**Find** in `backend/tests/test_sandbox_links.py`:
```python
import json
from decimal import Decimal
```

**Replace with:**
```python
import json
from datetime import date
from decimal import Decimal
```

**Find** in `backend/tests/test_sandbox_links.py`:
```python
def test_whatif_entries_follow_the_page_codecs_canonical_order():
```

**Replace with:**
```python
def test_espp_entries_carry_the_shares_and_the_sale_date():
    """2026-12-06 spec §9: `espp:<lot_id>[:<price>[:<shares>[:<sale_date>]]]`. An empty field
    is the API's omit case, and trailing empty fields are dropped, so every link minted before
    the two fields existed is unchanged."""
    assert espp_entry(3) == "espp:3"
    assert espp_entry(4, Decimal("150.0000")) == "espp:4:150.0000"
    assert espp_entry(4, shares=Decimal("4")) == "espp:4::4"
    assert espp_entry(4, sale_date=date(2027, 9, 8)) == "espp:4:::2027-09-08"
    assert (
        espp_entry(4, Decimal("150.0000"), Decimal("4.5"), date(2027, 9, 8))
        == "espp:4:150.0000:4.5:2027-09-08"
    )
    body = WhatIfIn(
        year=2024,
        espp_sales=[EsppSaleIn(lot_id=4, shares=Decimal("4"), sale_date=date(2027, 9, 8))],
    )
    assert whatif_entries(body) == ["espp:4::4:2027-09-08"]


def test_whatif_entries_follow_the_page_codecs_canonical_order():
```

**Find** in `backend/tests/test_assistant_tools.py`:
```python
async def test_unknown_tool_returns_an_error_result_never_raises(db):
```

**Replace with:**
```python
def test_the_what_if_tool_names_the_espp_leg_fields():
    """2026-12-06 spec §9: a model can sell part of a lot on a chosen day, and the schema's
    prose is the only place it learns the two fields exist."""
    [tool] = [t for t in TOOL_SCHEMAS if t["function"]["name"] == "run_tax_whatif"]
    assert "[{lot_id, sale_price?, shares?, sale_date?}]" in tool["function"]["description"]


async def test_unknown_tool_returns_an_error_result_never_raises(db):
```

- [ ] **Step 2: Run them and watch them fail**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_sandbox_links.py tests/test_assistant_tools.py -q -p no:cacheprovider
```

Expected: `2 failed, 18 passed`.

- `test_espp_entries_carry_the_shares_and_the_sale_date` fails with `TypeError: espp_entry() got an unexpected keyword argument 'shares'`.
- `test_the_what_if_tool_names_the_espp_leg_fields` fails with `AssertionError: assert '[{lot_id, sale_price?, shares?, sale_date?}]' in '…'`.

- [ ] **Step 3: Implement**

**Find** in `backend/app/services/sandbox_links.py`:
```python
from decimal import Decimal
from urllib.parse import parse_qs, urlencode, urlsplit
```

**Replace with:**
```python
from datetime import date
from decimal import Decimal
from urllib.parse import parse_qs, urlencode, urlsplit
```

**Find** in `backend/app/services/sandbox_links.py`:
```python
def espp_entry(lot_id: int, sale_price: Decimal | None = None) -> str:
    fields = ["espp", str(lot_id)]
    if sale_price is not None:
        fields.append(_text(sale_price))
    return ":".join(fields)
```

**Replace with:**
```python
def espp_entry(
    lot_id: int,
    sale_price: Decimal | None = None,
    shares: Decimal | None = None,
    sale_date: date | None = None,
) -> str:
    """`espp:<lot_id>[:<price>[:<shares>[:<sale_date>]]]` (2026-12-06 spec §9). An empty field
    is the API's omit case (the latest quote, the whole lot, the default sale day), and the
    trailing empty ones are dropped, so a whole-lot sale at the quote is still `espp:<lot_id>`.
    """
    fields = [
        "" if sale_price is None else _text(sale_price),
        "" if shares is None else _text(shares),
        "" if sale_date is None else sale_date.isoformat(),
    ]
    while fields and fields[-1] == "":
        fields.pop()
    return ":".join(["espp", str(lot_id), *fields])
```

**Find** in `backend/app/services/sandbox_links.py`:
```python
        *(espp_entry(leg.lot_id, leg.sale_price) for leg in body.espp_sales),
```

**Replace with:**
```python
        *(
            espp_entry(leg.lot_id, leg.sale_price, leg.shares, leg.sale_date)
            for leg in body.espp_sales
        ),
```

**Find** in `backend/app/services/assistant_tools.py`:
```python
                "[{lot_id, sale_price?}]. overrides: {input_key: amount|null}."
```

**Replace with:**
```python
                "[{lot_id, sale_price?, shares?, sale_date?}] (shares omitted = the whole lot; "
                "sale_date YYYY-MM-DD, omitted = today, or Jan 1 of a future year). "
                "overrides: {input_key: amount|null}."
```

- [ ] **Step 4: Run them and watch them pass, then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_sandbox_links.py tests/test_assistant_tools.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `20 passed`, then `All checks passed!` and `… files already formatted`.

- [ ] **Step 5: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/services/sandbox_links.py backend/app/services/assistant_tools.py backend/tests/test_sandbox_links.py backend/tests/test_assistant_tools.py
git commit -F - <<'EOF'
feat(assistant): ESPP sandbox entries and the what-if tool carry shares and a sale date

2026-12-06 spec §9: espp:<lot_id>[:<price>[:<shares>[:<sale_date>]]], with an empty field
for "omitted" and trailing empties dropped, so every older link is unchanged. The
run_tax_whatif description names the two new leg fields.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 5: A paycheck profile's ESPP rate is 0 or 1–25 % (§7, rule F)

**Files:**
- Modify: `backend/app/api/paycheck.py`
  - `ESPP_PCT_MIN`, `ESPP_PCT_MAX` and `ESPP_PCT_MESSAGE`;
  - `_validated_espp_pct`;
  - `_validated_profile(espp_range=…)`;
  - `update_profile`;
  - `_scenario_profile`.
- Create: `backend/tests/test_paycheck_espp_range.py`

**The rule:**

- Every write that sends the rate gets the check: a POST, a PATCH that sends a non-null `espp_pct`, and a preview override.
- A stored rate outside the range still reads and computes, and a PATCH that leaves the rate alone still saves ("Applied on write only; stored values are never rejected on read").
- A mis-scaled value such as `13` meant as 13 % keeps today's 0–1 sentence, which is checked first.

The sentence matches the spec byte for byte: the en dash in "1–25%" is U+2013 and the dash before "or" is an em dash, U+2014. E1's period writer must refuse with the same sentence.

- [ ] **Step 1: Write the failing test file**

**Create** `backend/tests/test_paycheck_espp_range.py`:
```python
"""The ESPP rate's plan range on every write (2026-12-06 spec §7, rule F): 0 (not
participating) or 1–25 % of eligible pay. 15 % is the plan's maximum DISCOUNT, never the
rate's ceiling. Write-only: a stored rate outside the range still reads, and a PATCH that
leaves the rate alone still saves. Every figure is invented."""

from datetime import date
from decimal import Decimal

import pytest

from app.api.paycheck import ESPP_PCT_MESSAGE
from app.models import PaycheckProfile, Person

PROFILES = "/api/v1/paycheck/profiles"
BREAKDOWN = "/api/v1/paycheck/breakdown"
PREVIEW = "/api/v1/paycheck/preview"


def payload(**fields) -> dict:
    return {
        "effective_date": "2025-01-01",
        "annual_salary": "96000",
        "pay_periods_per_year": 24,
        "espp_pct": "0.10",
        **fields,
    }


@pytest.fixture
async def me(db) -> Person:
    """paycheck_profiles.person_id is NOT NULL and `create_all` seeds no roster."""
    person = Person(name="Me", is_primary=True)
    db.add(person)
    await db.commit()
    return person


def test_the_sentence_names_the_range_and_the_way_out():
    assert ESPP_PCT_MESSAGE == (
        "ESPP contributions are 1–25% of eligible pay — or 0 to not participate"
    )


@pytest.mark.parametrize("value", ["0.30", "0.005", "0.250000001"])
async def test_a_rate_outside_the_plan_range_is_refused(auth_client, me, value):
    resp = await auth_client.post(PROFILES, json=payload(espp_pct=value))
    assert resp.status_code == 422
    assert resp.json()["detail"] == ESPP_PCT_MESSAGE


@pytest.mark.parametrize(
    ("value", "stored"),
    [("0", "0.000000000"), ("0.01", "0.010000000"), ("0.25", "0.250000000")],
)
async def test_zero_and_both_ends_of_the_range_are_accepted(auth_client, me, value, stored):
    resp = await auth_client.post(PROFILES, json=payload(espp_pct=value))
    assert resp.status_code == 201, resp.text
    assert resp.json()["espp_pct"] == stored


@pytest.mark.parametrize("value", ["1.5", "-0.05"])
async def test_a_mis_scaled_rate_keeps_the_zero_to_one_sentence(auth_client, me, value):
    resp = await auth_client.post(PROFILES, json=payload(espp_pct=value))
    assert resp.status_code == 422
    assert resp.json()["detail"] == "espp_pct must be between 0 and 1"


async def test_a_stored_rate_outside_the_range_reads_and_survives_other_edits(auth_client, db, me):
    """Write-only (spec §7): a stored 30 % (imported, or saved before the rule) computes,
    and an edit that leaves it alone goes through. Only SENDING the rate checks it."""
    row = PaycheckProfile(
        person_id=me.id,
        effective_date=date(2025, 1, 1),
        annual_salary=Decimal("96000.00"),
        pay_periods_per_year=24,
        espp_pct=Decimal("0.300000000"),
    )
    db.add(row)
    await db.commit()
    # The shared fixture session still holds the writer's Python int defaults until refreshed.
    await db.refresh(row)
    assert (await auth_client.get(BREAKDOWN)).status_code == 200
    edited = await auth_client.patch(f"{PROFILES}/{row.id}", json={"annual_salary": "98000"})
    assert edited.status_code == 200, edited.text
    assert (edited.json()["annual_salary"], edited.json()["espp_pct"]) == (
        "98000.00",
        "0.300000000",
    )
    refused = await auth_client.patch(f"{PROFILES}/{row.id}", json={"espp_pct": "0.3"})
    assert refused.status_code == 422
    assert refused.json()["detail"] == ESPP_PCT_MESSAGE
    fixed = await auth_client.patch(f"{PROFILES}/{row.id}", json={"espp_pct": "0.25"})
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["espp_pct"] == "0.250000000"


async def test_the_preview_refuses_the_same_rates_in_the_same_words(auth_client, me):
    created = await auth_client.post(PROFILES, json=payload())
    assert created.status_code == 201, created.text
    refused = await auth_client.post(PREVIEW, json={"overrides": {"espp_pct": "0.30"}})
    assert refused.status_code == 422
    assert refused.json()["detail"] == ESPP_PCT_MESSAGE
    allowed = await auth_client.post(PREVIEW, json={"overrides": {"espp_pct": "0.25"}})
    assert allowed.status_code == 200, allowed.text
```

- [ ] **Step 2: Run it and watch it fail**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_paycheck_espp_range.py -q -p no:cacheprovider
```

Expected: `1 error` during collection: `ImportError: cannot import name 'ESPP_PCT_MESSAGE' from 'app.api.paycheck'`, followed by `Interrupted: 1 error during collection`.

- [ ] **Step 3: Implement**

**Find** in `backend/app/api/paycheck.py`:
```python
MATCH_RATE_MAX = Decimal(2)
```

**Replace with:**
```python
MATCH_RATE_MAX = Decimal(2)
# The plan's contribution range (2026-12-06 spec §7, rule F): 1–25 % of eligible pay, or 0
# to not participate. 15 % is the maximum DISCOUNT, never the rate's ceiling. Write-only: a
# stored rate outside it still computes, and only a write that SENDS the rate is checked.
# The ESPP periods writer (api/espp.py, lane E1) refuses with this same sentence.
ESPP_PCT_MIN = Decimal("0.01")
ESPP_PCT_MAX = Decimal("0.25")
ESPP_PCT_MESSAGE = "ESPP contributions are 1–25% of eligible pay — or 0 to not participate"
```

**Find** in `backend/app/api/paycheck.py`:
```python
def _validated_match_rate(value: Decimal, field: str) -> Decimal:
```

**Replace with:**
```python
def _validated_espp_pct(value: Decimal, field: str) -> Decimal:
    """`_validated_pct` first, so a 13 meant as 13 % keeps the mis-scale sentence; then the
    plan's own range."""
    quantized = _validated_pct(value, field)
    if quantized != 0 and not ESPP_PCT_MIN <= quantized <= ESPP_PCT_MAX:
        raise HTTPException(status_code=422, detail=ESPP_PCT_MESSAGE)
    return quantized


def _validated_match_rate(value: Decimal, field: str) -> Decimal:
```

**Find** in `backend/app/api/paycheck.py`:
```python
    match: dict[str, Decimal],
) -> dict:
    """One profile's stored columns, validated as a WHOLE row (Plan 4 house law) so a
    PATCH can hand over the merged values and get the same rules as a POST.

    Raises before it returns anything, so a rejected request leaves no partial state.
```

**Replace with:**
```python
    match: dict[str, Decimal],
    espp_range: bool = True,
) -> dict:
    """One profile's stored columns, validated as a WHOLE row (Plan 4 house law) so a
    PATCH can hand over the merged values and get the same rules as a POST.

    `espp_range` is False on a PATCH that does not send `espp_pct`: the plan's 1–25 % range
    is write-only (2026-12-06 spec §7), and a stored rate outside it must never block an
    unrelated edit. The 0–1 fence still applies to every row.

    Raises before it returns anything, so a rejected request leaves no partial state.
```

**Find** in `backend/app/api/paycheck.py`:
```python
        **{name: _validated_pct(pcts[name], name) for name in PCT_FIELDS},
```

**Replace with:**
```python
        **{
            name: (
                _validated_espp_pct(pcts[name], name)
                if name == "espp_pct" and espp_range
                else _validated_pct(pcts[name], name)
            )
            for name in PCT_FIELDS
        },
```

**Find** in `backend/app/api/paycheck.py`:
```python
        match={name: _merged(provided, name, getattr(profile, name)) for name in MATCH_FIELDS},
    )
```

**Replace with:**
```python
        match={name: _merged(provided, name, getattr(profile, name)) for name in MATCH_FIELDS},
        # Only a rate the body SENDS meets the plan's range (an explicit null is `_merged`'s
        # no-op, so it is not one).
        espp_range=provided.get("espp_pct") is not None,
    )
```

**Find** in `backend/app/api/paycheck.py`:
```python
            if getattr(overrides, name) is None
            else _validated_pct(getattr(overrides, name), name)
        )
        for name in PCT_FIELDS
```

**Replace with:**
```python
            if getattr(overrides, name) is None
            else (_validated_espp_pct if name == "espp_pct" else _validated_pct)(
                getattr(overrides, name), name
            )
        )
        for name in PCT_FIELDS
```

- [ ] **Step 4: Run it, and the paycheck suites that write `espp_pct`, and watch them pass; then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_paycheck_espp_range.py tests/test_paycheck_preview_api.py tests/test_paycheck_comp_api.py tests/test_paycheck_espp_participant.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `162 passed`, then `All checks passed!` and `… files already formatted`.

- [ ] **Step 5: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/api/paycheck.py backend/tests/test_paycheck_espp_range.py
git commit -F - <<'EOF'
feat(paycheck): ESPP contributions are 0 or 1–25% of eligible pay

2026-12-06 spec §7 (rule F): a POST, a PATCH that sends the rate and a preview override all
refuse a rate outside the plan's range with one sentence. Write-only: a stored rate still
computes and never blocks an unrelated edit; a mis-scaled 13 keeps the 0–1 sentence.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 6: The practical cap prices today's quote — the pure half (§8, rule E)

**Files:**
- Modify: `backend/app/services/espp_pace.py`
  - module docstring and import;
  - `NEXT_WINDOW_FROM_MONTH`, `purchase_year`, `covering_subscription_price` and `_practical_cap`;
  - `espp_pace_item`.
- Modify: `backend/app/services/limit_check.py` (`PaceItem.soft_limit_basis`)
- Modify: `backend/app/schemas/paycheck.py` (`PaceItemOut.soft_limit_basis`)
- Test: `backend/tests/test_espp_pace.py`, `backend/tests/test_limit_check.py`

**The practical cap:**

- The limit counts shares at the **subscription** price, and each share costs the discount on the lower of that price and the purchase-day price, rounded **up** to the cent (rules C and E).
- With both prices known (each above 0), the cap is `limit × ceil2((1 − d) × min(sub, quote)) / sub`. Its basis is `"quote"`.
- Otherwise it stays `limit × (1 − d)`, with basis `"subscription"`, which holds while the price stays above the subscription price.
- The tone is judged against the cap.

**The subscription price** is the covering offering's: the latest offering that starts on or before the window's **next purchase** (purchase-date coverage, as in spec §3).

`purchase_year` lives here so Task 7 can use it.

- [ ] **Step 1: Write the failing tests**

**Find** in `backend/tests/test_espp_pace.py`:
```python
from app.services.espp_pace import espp_pace_item
```

**Replace with:**
```python
from app.services.espp_pace import covering_subscription_price, espp_pace_item, purchase_year
```

**Find** in `backend/tests/test_espp_pace.py`:
```python
    assert row.soft_limit == D("21250.00")  # 25,000 x (1 - 0.15)
```

**Replace with:**
```python
    assert row.soft_limit == D("21250.00")  # 25,000 x (1 - 0.15)
    assert row.soft_limit_basis == "subscription"  # no quote handed over
```

**Find** in `backend/tests/test_espp_pace.py`:
```python
    assert (row.limit, row.ratio, row.soft_limit, row.soft_ratio) == (None, None, None, None)
```

**Replace with:**
```python
    assert (row.limit, row.ratio, row.soft_limit, row.soft_ratio) == (None, None, None, None)
    assert row.soft_limit_basis is None
```

**Append** to the end of `backend/tests/test_espp_pace.py`:
```python
# --- the practical cap at today's price (2026-12-06 spec §8) ---------------------------------
# Invented: 192,000 at 10 % over 24 checks is 800.00 a payday, so each half of the 2027
# purchase window (Sep 2026–Feb 2027, Mar–Aug 2027) is 12 x 800.00 = 9,600.00.
ROUND = FakeProfile(
    effective_date=date(2020, 1, 1), annual_salary=D("192000.00"), espp_pct=D("0.100000000")
)
AUTUMN = date(2026, 10, 5)  # a Monday


def capped(**kwargs):
    args = {
        "rows": rows_for(2027),
        "profiles": [ROUND],
        "scenario_from_today": ROUND,
        "limit": LIMIT,
        "discount": DISCOUNT,
        "today": AUTUMN,
    }
    return espp_pace_item(**{**args, **kwargs})


def test_without_both_prices_the_cap_assumes_the_price_holds():
    for prices in (
        {},
        {"subscription_price": D("40.00000")},
        {"quote": D("30.0000")},
        {"subscription_price": D("40.00000"), "quote": D("0")},
    ):
        row = capped(**prices)
        # 25,000 x (1 - 0.15)
        assert (row.soft_limit, row.soft_limit_basis) == (D("21250.00"), "subscription"), prices


def test_a_quote_below_the_subscription_price_shrinks_the_cap():
    """The limit counts shares at the subscription price: 25,000 / 40.00 = 625 of them, each
    bought at ceil2(0.85 x 30.00) = 25.50, so only 625 x 25.50 = 15,937.50 of contributions
    can ever buy stock."""
    row = capped(subscription_price=D("40.00000"), quote=D("30.0000"))
    assert row.annualized == D("19200.00")  # 24 paydays x 800.00
    assert (row.soft_limit, row.soft_limit_basis) == (D("15937.50"), "quote")
    # 19,200 / 25,000 and 19,200 / 15,937.50: the tone is judged on the second.
    assert (row.ratio, row.soft_ratio, row.tone) == (D("0.7680"), D("1.2047"), "over")
    assert row.projected_excess == D("3262.50")  # 19,200.00 - 15,937.50


def test_a_quote_above_the_subscription_price_prices_the_subscription():
    # min(40.00, 52.00) = 40.00: ceil2(0.85 x 40.00) = 34.00, and 625 x 34.00 = 21,250.00.
    row = capped(subscription_price=D("40.00000"), quote=D("52.0000"))
    assert (row.soft_limit, row.soft_limit_basis) == (D("21250.00"), "quote")
    assert (row.soft_ratio, row.tone) == (D("0.9035"), "ok")  # 19,200 / 21,250
    assert row.projected_excess == D("0")  # 19,200 is under the cap


def test_the_purchase_price_rounds_up_to_the_cent():
    # 0.85 x 30.04 = 25.534, which the plan charges as 25.54 (rule C): 625 x 25.54 = 15,962.50.
    # Rounding half-up would have said 25.53 and 15,956.25.
    row = capped(subscription_price=D("40.00000"), quote=D("30.0400"))
    assert row.soft_limit == D("15962.50")


def test_a_missing_limit_prices_no_cap_whatever_the_quote():
    row = capped(limit=None, subscription_price=D("40.00000"), quote=D("30.0000"))
    assert (row.soft_limit, row.soft_limit_basis, row.tone) == (None, None, "ok")


@dataclass
class FakeOffering:
    offering_start: date
    subscription_price: Decimal


OFFERINGS = [
    FakeOffering(date(2025, 9, 2), D("55.00000")),  # Tue: Mon Sep 1 2025 was Labor Day
    FakeOffering(date(2026, 9, 1), D("40.00000")),  # Tue
    FakeOffering(date(2027, 3, 1), D("33.00000")),  # Mon: a reset after the February purchase
]


def test_the_next_purchase_is_priced_by_the_offering_covering_its_date():
    rows = rows_for(2027)  # purchases Fri 2027-02-26 and Tue 2027-08-31
    assert covering_subscription_price(OFFERINGS, rows, date(2026, 10, 5)) == D("40.00000")
    # The purchase day itself is still the next purchase.
    assert covering_subscription_price(OFFERINGS, rows, date(2027, 2, 26)) == D("40.00000")
    # Past February's purchase, August's is next, and the reset offering covers it.
    assert covering_subscription_price(OFFERINGS, rows, date(2027, 4, 1)) == D("33.00000")
    # Both purchases behind today: the window's last one.
    assert covering_subscription_price(OFFERINGS, rows, date(2027, 9, 1)) == D("33.00000")
    # No offering on or before the purchase, or no window at all: nothing to price with.
    assert covering_subscription_price(OFFERINGS[2:], rows, date(2026, 10, 5)) is None
    assert covering_subscription_price(OFFERINGS, [], date(2026, 10, 5)) is None


def test_the_purchase_year_turns_over_on_september_1():
    assert purchase_year(date(2026, 8, 31)) == 2026
    assert purchase_year(date(2026, 9, 1)) == 2027
    assert purchase_year(date(2026, 12, 31)) == 2027
    assert purchase_year(date(2027, 1, 1)) == 2027
```

**Find** in `backend/tests/test_limit_check.py`:
```python
        assert item.soft_limit is None and item.soft_ratio is None
```

**Replace with:**
```python
        assert item.soft_limit is None and item.soft_ratio is None
        assert item.soft_limit_basis is None
```

- [ ] **Step 2: Run them and watch them fail**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_pace.py tests/test_limit_check.py -q -p no:cacheprovider
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_limit_check.py -q -p no:cacheprovider
```

Expected:

- **First command:** `1 error` during collection, `ImportError: cannot import name 'covering_subscription_price' from 'app.services.espp_pace'`, then `Interrupted: 1 error during collection`.
- **Second command:** `1 failed, 48 passed`. The failure is `test_every_row_carries_the_default_measure_and_no_espp_extras` with `AttributeError: 'PaceItem' object has no attribute 'soft_limit_basis'`.

- [ ] **Step 3: Implement**

**Find** in `backend/app/services/espp_pace.py`:
```python
date, so Sep–Dec checks fund next February's purchase and belong to NEXT year's cap.
A soft cap, because contribution dollars can never use the whole 25,000 — at most
`limit x (1 - discount)` of them ever buy stock, and the TONE is judged there so the verdict
can never disagree with the tick beside it. And every figure is a STATED ESTIMATE, never a
ledger (spec §5): the app has no per-paycheck history, so a past payday is priced from the
profile in force on it, and a payday on or before the person's earliest profile credits nothing
(2026-09-23 spec §W1) — `starts_on` says when the job starts.
```

**Replace with:**
```python
date, so Sep–Dec checks fund next February's purchase and belong to NEXT year's cap — which is
why the strip models next year's window from September 1 (`purchase_year`).
A soft cap, because contribution dollars can never use the whole 25,000: the limit counts
shares at the SUBSCRIPTION price, and each costs the discount on the lower of that price and
the purchase-day price, rounded up to the cent (2026-12-06 spec §8, `_practical_cap`). The
TONE is judged there so the verdict can never disagree with the tick beside it. And every
figure is a STATED ESTIMATE, never a ledger (spec §5): the app has no per-paycheck history, so
a past payday is priced from the profile in force on it, and a payday on or before the person's
earliest profile credits nothing (2026-09-23 spec §W1) — `starts_on` says when the job starts.
```

**Find** in `backend/app/services/espp_pace.py`:
```python
from app.services.day_labels import month_year
from app.services.limit_check import OVER_ABOVE, RATIO_QUANTUM, WARN_AT, PaceHalf, PaceItem
```

**Replace with:**
```python
from app.services.day_labels import month_year
from app.services.espp_calc import ceil2
from app.services.limit_check import OVER_ABOVE, RATIO_QUANTUM, WARN_AT, PaceHalf, PaceItem
```

**Find** in `backend/app/services/espp_pace.py`:
```python
ONE = Decimal("1")
```

**Replace with:**
```python
ONE = Decimal("1")
# From September 1 today's paychecks fund NEXT year's purchases (the Sep–Feb half).
NEXT_WINDOW_FROM_MONTH = 9


def purchase_year(today: date) -> int:
    """The purchase year today's paychecks fund (2026-12-06 spec §8): this year's through
    August, next year's from September 1, when the window that just closed has nothing left
    to fund."""
    return today.year + 1 if today.month >= NEXT_WINDOW_FROM_MONTH else today.year


def covering_subscription_price(offerings: list, rows: list, today: date) -> Decimal | None:
    """The subscription price of the window's NEXT purchase: the first half whose purchase is
    today or later, else the window's last. Its offering is the latest one starting on or
    before the PURCHASE date (2026-12-06 spec §3: coverage keys on the purchase, so a reset
    offering that starts after February's purchase prices August's). None without a window or
    without a covering offering; the cap then assumes the price holds."""
    if not rows:
        return None
    purchase = next(
        (row.period_end for row in rows if row.period_end >= today), rows[-1].period_end
    )
    covering = max(
        (offering for offering in offerings if offering.offering_start <= purchase),
        key=lambda offering: offering.offering_start,
        default=None,
    )
    return None if covering is None else covering.subscription_price


def _practical_cap(
    limit: Decimal | None,
    discount: Decimal,
    subscription_price: Decimal | None,
    quote: Decimal | None,
) -> tuple[Decimal | None, str | None]:
    """(soft limit, basis): the contribution dollars that can ever buy stock under `limit`.

    The limit counts shares at the subscription price (rule E), and each share costs the
    discount on the lower of that price and the purchase-day price, rounded UP to the cent
    (rule C). With both prices known: limit x ceil2((1 - d) x min(sub, quote)) / sub, at
    today's price ('quote'). Without them: limit x (1 - d), which holds while the price stays
    above the subscription price ('subscription'). `half_up2`, not money.py's bounded
    quantizer: a pure module must never raise an HTTPException, and a GET must never 500 on
    data that is already stored."""
    if limit is None:
        return None, None
    if subscription_price is not None and quote is not None and min(subscription_price, quote) > 0:
        price = ceil2((ONE - discount) * min(subscription_price, quote))
        return half_up2(limit * price / subscription_price), "quote"
    return half_up2(limit * (ONE - discount)), "subscription"
```

**Find** in `backend/app/services/espp_pace.py`:
```python
    discount: Decimal,
    today: date,
) -> PaceItem | None:
```

**Replace with:**
```python
    discount: Decimal,
    today: date,
    subscription_price: Decimal | None = None,
    quote: Decimal | None = None,
) -> PaceItem | None:
```

**Find** in `backend/app/services/espp_pace.py`:
```python
    is today's "not enrolled" rule widened from the rate to the window.
    """
```

**Replace with:**
```python
    is today's "not enrolled" rule widened from the rate to the window.

    `subscription_price` (`covering_subscription_price`) and `quote` (the employer's latest
    price) price the practical cap at today's price; without both it stays limit x (1 - d).
    """
```

**Find** in `backend/app/services/espp_pace.py`:
```python
    # `half_up2`, not money.py's bounded quantizer — a pure module must never raise an
    # HTTPException, and a GET must never 500 on data that is already stored.
    soft_limit = None if limit is None else half_up2(limit * (ONE - discount))
```

**Replace with:**
```python
    soft_limit, soft_limit_basis = _practical_cap(limit, discount, subscription_price, quote)
```

**Find** in `backend/app/services/espp_pace.py`:
```python
        soft_limit=soft_limit,
        soft_ratio=soft_ratio,
```

**Replace with:**
```python
        soft_limit=soft_limit,
        soft_limit_basis=soft_limit_basis,
        soft_ratio=soft_ratio,
```

**Find** in `backend/app/services/limit_check.py`:
```python
    soft_limit: Decimal | None = None  # ESPP: limit x (1 - discount), the practical cap
```

**Replace with:**
```python
    soft_limit: Decimal | None = None  # ESPP: the practical cap (espp_pace._practical_cap)
    # ESPP: the price the cap assumed (2026-12-06 spec §8): 'quote' (today's, against the
    # subscription price) or 'subscription' (the price holds). None exactly when soft_limit is.
    soft_limit_basis: str | None = None
```

**Find** in `backend/app/schemas/paycheck.py`:
```python
from typing import Annotated
```

**Replace with:**
```python
from typing import Annotated, Literal
```

**Find** in `backend/app/schemas/paycheck.py`:
```python
    # The practical cap, `limit x (1 - discount)`, and the ratio the TONE was judged on —
    # ESPP only, so the verdict can never disagree with the tick beside it.
    soft_limit: Decimal | None
```

**Replace with:**
```python
    # The practical cap, the contribution dollars that can ever buy stock under the entered
    # limit, and the ratio the TONE was judged on — ESPP only, so the verdict can never
    # disagree with the tick beside it.
    soft_limit: Decimal | None
    # Which price the cap assumed (2026-12-06 spec §8): 'quote' is limit x ceil2((1 - d) x
    # min(subscription, quote)) / subscription ("at today's price"); 'subscription' is
    # limit x (1 - d) ("while the price stays above your subscription price"). Null exactly
    # when soft_limit is null.
    soft_limit_basis: Literal["quote", "subscription"] | None = None
```

- [ ] **Step 4: Run them and watch them pass, then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_espp_pace.py tests/test_limit_check.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `68 passed`, then `All checks passed!` and `… files already formatted`.

- [ ] **Step 5: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/services/espp_pace.py backend/app/services/limit_check.py backend/app/schemas/paycheck.py backend/tests/test_espp_pace.py backend/tests/test_limit_check.py
git commit -F - <<'EOF'
feat(paycheck): the ESPP practical cap prices today's quote

2026-12-06 spec §8 (rules C, E): with a subscription price and a quote the cap is
limit x ceil2((1 - d) x min(sub, quote)) / sub; without them it stays limit x (1 - d).
Each pace row says which price it assumed in soft_limit_basis.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 7: The pace window turns to next year's purchases on September 1, and the router prices the cap (§8)

**Files:**
- Modify: `backend/app/api/paycheck.py`
  - imports;
  - `PaceInputs` (`offerings`, `quote`);
  - `_pace_inputs` (reads both);
  - `_pace_rows` (`purchase_year`; the cap inputs).
- Create: `backend/tests/test_paycheck_espp_pace_api.py`
- Modify: `backend/tests/test_paycheck_espp_participant.py` (re-dated; see "Existing tests that change")
- Modify: `backend/tests/test_paycheck_preview_api.py` (two comments)

**Why each choice:**

- **The ESPP window** becomes `purchase_year(today)`.
- **The limit is today's calendar year's.** The strip still measures against the entered §423 cap for that year, the one the router read `limits` for. The figure is statutory, and next year's row is rarely entered by September.
- **The quote** is `_espp_quote(db)`, None unless it is above 0. The offerings are every `EsppOffering` row. Both are read once, in `_pace_inputs`, so the preview's two strips agree and `_pace_rows` stays pure.
- **`_espp_quote` is imported inside the function.** E1 may come to import this router from `api/espp.py` (spec §7's `profile_pct`). Two routers importing each other at load time would be a cycle; `portfolio.employer_exposure` is the precedent for this fix.

- [ ] **Step 1: Write the failing tests and re-date the participant test**

**Create** `backend/tests/test_paycheck_espp_pace_api.py`:
```python
"""The ESPP pace row through the router (2026-12-06 spec §8): from September 1 the window is
NEXT year's purchases, and the practical cap is priced at today's quote against the
subscription price of the offering that covers the window's next purchase. Every figure is
invented: 192,000 at 10 % over 24 checks is 800.00 a payday, twelve paydays a half."""

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest

from app.models import AppSetting, ContributionLimit, EsppOffering, LatestPrice, Person, Security

PROFILES = "/api/v1/paycheck/profiles"
BREAKDOWN = "/api/v1/paycheck/breakdown"
PREVIEW = "/api/v1/paycheck/preview"
ESPP = "limit_espp_423"
OCTOBER = date(2026, 10, 5)  # a Monday: the window is Sep 2026 – Aug 2027
AUGUST = date(2026, 8, 20)  # a Thursday: still Sep 2025 – Aug 2026


def freeze(monkeypatch, day: date) -> None:
    monkeypatch.setattr("app.services.clock.product_today", lambda: day)


@pytest.fixture
async def me(db) -> Person:
    """The primary, and this year's entered §423 cap: the strip measures against
    today.year's limit in both windows."""
    person = Person(name="Me", is_primary=True)
    db.add(person)
    db.add(ContributionLimit(year=2026, key=ESPP, value=Decimal("25000.00")))
    await db.commit()
    return person


async def enroll(auth_client) -> None:
    resp = await auth_client.post(
        PROFILES,
        json={
            "effective_date": "2020-01-01",
            "annual_salary": "192000",
            "pay_periods_per_year": 24,
            "espp_pct": "0.10",
        },
    )
    assert resp.status_code == 201, resp.text


async def quote_and_offering(db, *, quote: str, subscription: str = "40.00000") -> None:
    """The employer stock quoted at `quote`, and an offering from Tue 2026-09-01."""
    security = Security(ticker="ACME", name="Acme Corp", holding_type="stock")
    db.add(security)
    await db.flush()
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    db.add(
        LatestPrice(
            security_id=security.id,
            price=Decimal(quote),
            quoted_at=datetime(2026, 10, 2, 20, 0, tzinfo=UTC),
            source="yfinance",
        )
    )
    db.add(EsppOffering(offering_start=date(2026, 9, 1), subscription_price=Decimal(subscription)))
    await db.commit()


async def espp_row(auth_client) -> dict:
    resp = await auth_client.get(BREAKDOWN)
    assert resp.status_code == 200, resp.text
    return next(row for row in resp.json()["pace"] if row["key"] == ESPP)


async def test_from_september_the_window_is_next_years_purchases(auth_client, me, monkeypatch):
    freeze(monkeypatch, OCTOBER)
    await enroll(auth_client)
    row = await espp_row(auth_client)
    assert [(h["label"], h["start"], h["end"]) for h in row["halves"]] == [
        ("Sep 2026–Feb 2027", "2026-09-01", "2027-02-26"),
        ("Mar–Aug 2027", "2027-03-01", "2027-08-31"),
    ]
    assert row["window_label"] == "Sep 2026 – Aug 2027 purchases"
    assert [h["amount"] for h in row["halves"]] == ["9600.00", "9600.00"]  # 12 x 800.00
    assert row["annualized"] == "19200.00"
    assert row["so_far"] == "1600.00"  # Sep 15 and Sep 30 are behind Oct 5
    # No ticker and no offering: the cap assumes the price holds, 25,000 x 0.85.
    assert (row["soft_limit"], row["soft_limit_basis"]) == ("21250.00", "subscription")
    assert (row["soft_ratio"], row["tone"]) == ("0.9035", "ok")  # 19,200 / 21,250


async def test_through_august_the_window_is_this_years(auth_client, me, monkeypatch):
    freeze(monkeypatch, AUGUST)
    await enroll(auth_client)
    row = await espp_row(auth_client)
    assert [h["label"] for h in row["halves"]] == ["Sep 2025–Feb 2026", "Mar–Aug 2026"]
    assert row["window_label"] == "Sep 2025 – Aug 2026 purchases"


async def test_a_quote_below_the_subscription_price_shrinks_the_cap(
    auth_client, db, me, monkeypatch
):
    freeze(monkeypatch, OCTOBER)
    await enroll(auth_client)
    await quote_and_offering(db, quote="30.0000")
    row = await espp_row(auth_client)
    # 25,000 / 40.00 = 625 shares of headroom, each at ceil2(0.85 x 30.00) = 25.50.
    assert (row["soft_limit"], row["soft_limit_basis"]) == ("15937.50", "quote")
    assert (row["soft_ratio"], row["tone"]) == ("1.2047", "over")  # 19,200 / 15,937.50
    assert row["projected_excess"] == "3262.50"  # 19,200.00 - 15,937.50
    assert row["limit"] == "25000.00"  # the entered cap itself never moves


async def test_an_offering_that_starts_after_the_next_purchase_prices_nothing(
    auth_client, db, me, monkeypatch
):
    """On Aug 20 the next purchase is Mon Aug 31, which the Sep 1 offering does not cover:
    with no subscription price the cap keeps assuming the price holds, quote or not."""
    freeze(monkeypatch, AUGUST)
    await enroll(auth_client)
    await quote_and_offering(db, quote="30.0000")
    row = await espp_row(auth_client)
    assert (row["soft_limit"], row["soft_limit_basis"]) == ("21250.00", "subscription")


async def test_the_preview_prices_both_strips_at_todays_quote(auth_client, db, me, monkeypatch):
    freeze(monkeypatch, OCTOBER)
    await enroll(auth_client)
    await quote_and_offering(db, quote="30.0000")
    resp = await auth_client.post(PREVIEW, json={"overrides": {"espp_pct": "0.05"}})
    assert resp.status_code == 200, resp.text
    pace = resp.json()["pace"]
    before = next(row for row in pace["baseline"] if row["key"] == ESPP)
    after = next(row for row in pace["scenario"] if row["key"] == ESPP)
    assert (before["soft_limit"], before["soft_limit_basis"]) == ("15937.50", "quote")
    assert (after["soft_limit"], after["soft_limit_basis"]) == ("15937.50", "quote")
    # Sep 15 and Sep 30 at 10 % (2 x 800.00), the other 22 paydays at 5 % (22 x 400.00).
    assert after["annualized"] == "10400.00"
```

**Re-date `backend/tests/test_paycheck_espp_participant.py`.** Edit only the text below. Every other line, including the people and the amounts, stays byte for byte.

**Find** in `backend/tests/test_paycheck_espp_participant.py`:
```python
TODAY = date(2026, 9, 23)
```

**Replace with:**
```python
TODAY = date(2025, 8, 30)  # a Saturday, the day after the Fri Aug 29 purchase
```

**Find** in `backend/tests/test_paycheck_espp_participant.py`:
```python
    # Both stored purchases are behind this day, so both halves are "entered" whatever day
    # the suite runs on, and the limits year is 2026.
```

**Replace with:**
```python
    # Both stored purchases are behind this day, so both halves are "entered" whatever day
    # the suite runs on, and the limits year is 2025. Still August: from September 1 the strip
    # models NEXT year's window (2026-12-06 spec §8), which these two purchases are not in.
```

**Replace the one occurrence** in `backend/tests/test_paycheck_espp_participant.py` of `ContributionLimit(year=2026, key=ESPP,` with `ContributionLimit(year=2025, key=ESPP,`.

**Find** in `backend/tests/test_paycheck_espp_participant.py`:
```python
                label="February 2026 Purchase",
                period_start=date(2025, 9, 1),
                period_end=date(2026, 2, 27),
```

**Replace with:**
```python
                label="February 2025 Purchase",
                period_start=date(2024, 9, 1),
                period_end=date(2025, 2, 28),
```

**Find** in `backend/tests/test_paycheck_espp_participant.py`:
```python
                label="August 2026 Purchase",
                period_start=date(2026, 3, 1),
                period_end=date(2026, 8, 31),
```

**Replace with:**
```python
                label="August 2025 Purchase",
                period_start=date(2025, 3, 1),
                period_end=date(2025, 8, 29),
```

**Find** in `backend/tests/test_paycheck_espp_participant.py`:
```python
        "effective_date": "2026-01-01",
```

**Replace with:**
```python
        "effective_date": "2025-01-01",
```

**Replace both occurrences** in `backend/tests/test_paycheck_espp_participant.py` of `effective_date="2027-01-01"` with `effective_date="2026-01-01"`.

**Replace the one occurrence** in `backend/tests/test_paycheck_espp_participant.py` of `("February 2026 Purchase",` with `("February 2025 Purchase",`.

**Replace the one occurrence** in `backend/tests/test_paycheck_espp_participant.py` of `("August 2026 Purchase",` with `("August 2025 Purchase",`.

**Find** in `backend/tests/test_paycheck_preview_api.py`:
```python
    The base profile starts 2025-01-01 so that every window the strip walks — this calendar
    year, and the ESPP purchase year that opens Sep 1 of LAST year — lies after the first
```

**Replace with:**
```python
    The base profile starts 2025-01-01 so that every window the strip walks — this calendar
    year, and the ESPP purchase year that opens Sep 1 of last year (of this year from
    September, 2026-12-06 spec §8) — lies after the first
```

**Find** in `backend/tests/test_paycheck_preview_api.py`:
```python
    # Only paydays from TODAY onward are repriced, so the window rises without doubling —
    # and once this year's August purchase is behind us there is nothing left to reprice.
```

**Replace with:**
```python
    # Only paydays from TODAY onward are repriced, so the window rises without doubling —
    # and in the last days of August, after that month's purchase, nothing is left to reprice
    # (from September 1 the window is next year's, 2026-12-06 spec §8).
```

- [ ] **Step 2: Run them and watch the new ones fail**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_paycheck_espp_pace_api.py tests/test_paycheck_espp_participant.py tests/test_paycheck_preview_api.py -q -p no:cacheprovider
```

Expected: `3 failed, 37 passed`.

- `test_from_september_the_window_is_next_years_purchases` fails with `AssertionError: assert [('Sep 2025–F...'2026-08-31')] == [('Sep 2026–F...'2027-08-31')]`.
- `test_a_quote_below_the_subscription_price_shrinks_the_cap` and `test_the_preview_prices_both_strips_at_todays_quote` fail with `AssertionError: assert ('21250.00', 'subscription') == ('15937.50', 'quote')`.

The two August tests and the re-dated participant tests already pass.

- [ ] **Step 3: Implement**

**Find** in `backend/app/api/paycheck.py`:
```python
from app.models import ContributionLimit, EsppPeriod, PaycheckProfile, Person
```

**Replace with:**
```python
from app.models import ContributionLimit, EsppOffering, EsppPeriod, PaycheckProfile, Person
```

**Find** in `backend/app/api/paycheck.py`:
```python
from app.services.espp_calc import StoredPeriod, plan_year_rows
from app.services.espp_pace import espp_pace_item
```

**Replace with:**
```python
from app.services.espp_calc import OfferingInfo, StoredPeriod, plan_year_rows
from app.services.espp_pace import covering_subscription_price, espp_pace_item, purchase_year
```

**Find** in `backend/app/api/paycheck.py`:
```python
    # the ESPP presets model, so the client never re-derives the rule.
    espp_participants: list[str]
```

**Replace with:**
```python
    # the ESPP presets model, so the client never re-derives the rule.
    espp_participants: list[str]
    # What prices the ESPP row's practical cap at today's price (2026-12-06 spec §8): every
    # offering (plan-wide, no owner) and the employer's latest quote, None unless positive.
    offerings: list[OfferingInfo]
    quote: Decimal | None
```

**Find** in `backend/app/api/paycheck.py`:
```python
    timeline, the stored ESPP periods (a participant's only — spec §B1) and the plan
    discount.
```

**Replace with:**
```python
    timeline, the stored ESPP periods (a participant's only — spec §B1), the plan discount,
    the ESPP offerings and the employer's latest quote.
```

**Find** in `backend/app/api/paycheck.py`:
```python
    return PaceInputs(
        profiles=profiles,
        periods=periods,
        discount=await read_espp_discount(db),
        espp_participant=participant,
        espp_participants=[person.name for person in participants],
    )
```

**Replace with:**
```python
    # Imported here, not at the top: api/espp.py may come to read this module's participant
    # rule (2026-12-06 spec §7's profile_pct), and two routers importing each other at load
    # time is a cycle (portfolio.employer_exposure's precedent).
    from app.api.espp import _espp_quote

    _ticker, quote, _quoted_at = await _espp_quote(db)
    offerings = [
        OfferingInfo(offering_start=row.offering_start, subscription_price=row.subscription_price)
        for row in (
            await db.execute(select(EsppOffering).order_by(EsppOffering.offering_start))
        ).scalars()
    ]
    return PaceInputs(
        profiles=profiles,
        periods=periods,
        discount=await read_espp_discount(db),
        espp_participant=participant,
        espp_participants=[person.name for person in participants],
        offerings=offerings,
        quote=quote if quote is not None and quote > 0 else None,
    )
```

**Find** in `backend/app/api/paycheck.py`:
```python
    disagree about which halves exist. Pure: every read happened in `_pace_inputs`.
    """
```

**Replace with:**
```python
    disagree about which halves exist. Pure: every read happened in `_pace_inputs`.

    The ESPP window is the purchase year today's paychecks fund — next year's from September 1
    (2026-12-06 spec §8) — while its limit stays the entered cap for today's calendar year,
    the one `limits` was read for: the §423 figure is statutory, and next year's row is rarely
    entered by September.
    """
```

**Find** in `backend/app/api/paycheck.py`:
```python
    rows, _warnings = plan_year_rows(today.year, inputs.periods, [], None, None)
```

**Replace with:**
```python
    rows, _warnings = plan_year_rows(purchase_year(today), inputs.periods, [], None, None)
```

**Find** in `backend/app/api/paycheck.py`:
```python
        discount=inputs.discount,
        today=today,
    )
```

**Replace with:**
```python
        discount=inputs.discount,
        today=today,
        subscription_price=covering_subscription_price(inputs.offerings, rows, today),
        quote=inputs.quote,
    )
```

- [ ] **Step 4: Run them, the other suites that read the pace strip, and the purity fence; watch them pass; then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_paycheck_espp_pace_api.py tests/test_paycheck_espp_participant.py tests/test_paycheck_preview_api.py tests/test_paycheck_comp_api.py tests/test_sandbox_purity.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `163 passed`, then `All checks passed!` and `… files already formatted`.

- [ ] **Step 5: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/api/paycheck.py backend/tests/test_paycheck_espp_pace_api.py backend/tests/test_paycheck_espp_participant.py backend/tests/test_paycheck_preview_api.py
git commit -F - <<'EOF'
feat(paycheck): the ESPP pace window turns to next year's purchases on September 1

2026-12-06 spec §8: from Sep 1 the strip grades the purchases today's paychecks fund, and
the practical cap is priced at the employer's quote against the subscription price of the
offering covering the window's next purchase. The participant test moves to Aug 2025 so its
stored purchases stay in the window it grades.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 8: The "Practical ESPP cap" evidence names the price it assumed (§8 copy)

**Files:**
- Modify: `backend/app/services/assistant_evidence.py` (the `soft_limit` definition)
- Test: `backend/tests/test_assistant_evidence.py`

**The copy** uses the pace row's own two phrasings, so the assistant's answer and the page can never describe different caps: "at today's price" and "while the price stays above your subscription price".

`definition_version` stays `"paycheck-pace-v1"`: the metric's identity is unchanged, and only its definition prose depends on the basis.

- [ ] **Step 1: Write the failing test**

**Find** in `backend/tests/test_assistant_evidence.py`:
```python
from app.limit_keys import LIMIT_401K_ELECTIVE
from app.models import (
    Account,
    AccountBalance,
    AllocationTargetSet,
    ContributionLimit,
    MonthlySpending,
    NetWorthSnapshot,
    Person,
    User,
)
```

**Replace with:**
```python
from app.limit_keys import LIMIT_401K_ELECTIVE, LIMIT_ESPP_423
from app.models import (
    Account,
    AccountBalance,
    AllocationTargetSet,
    AppSetting,
    ContributionLimit,
    EsppOffering,
    LatestPrice,
    MonthlySpending,
    NetWorthSnapshot,
    Person,
    Security,
    User,
)
```

**Find** in `backend/tests/test_assistant_evidence.py`:
```python
async def test_missing_pace_inputs_still_have_a_summary_and_reject_invented_narrative(
```

**Replace with:**
```python
async def test_the_practical_espp_cap_says_which_price_it_assumed(db):
    """2026-12-06 spec §8: the cap's definition names its assumption, today's price when a
    quote and the covering offering are both on file, else a price that holds above the
    subscription price. Invented: 192,000 at 10 %, a 25,000 cap, the default 15 % discount;
    TODAY (2026-09-12) is in September, so the window is the 2027 purchases."""
    person = Person(name="Primary", is_primary=True)
    db.add(person)
    db.add(ContributionLimit(year=2026, key=LIMIT_ESPP_423, value=Decimal("25000")))
    await db.commit()
    profile = await _seed_profile(
        db,
        person,
        effective_date=date(2020, 1, 1),
        annual_salary=Decimal("192000"),
        espp_pct=Decimal("0.10"),
    )
    # The shared session still holds the writer's Python int defaults until refreshed.
    await db.refresh(profile)
    context = {"route": "/paycheck", "search": {}, "view": {}}

    async def practical_cap():
        bundle = await contribution_pace_bundle(db, context, None)
        # Qualified ids carry a window-and-digest suffix: match the stem, like the test above.
        return next(m for m in bundle.metrics if "_limit_espp_423_soft_limit_" in m.id)

    held = await practical_cap()
    assert held.value == Decimal("21250.00")  # 25,000 x 0.85
    assert "while the price stays above your subscription price" in held.definition

    security = Security(ticker="ACME", name="Acme Corp", holding_type="stock")
    db.add(security)
    await db.flush()
    db.add(AppSetting(key="espp_ticker", value={"value": "ACME"}))
    db.add(
        LatestPrice(
            security_id=security.id,
            price=Decimal("30.0000"),
            quoted_at=datetime(2026, 9, 11, 20, 0, tzinfo=UTC),
            source="yfinance",
        )
    )
    db.add(EsppOffering(offering_start=date(2026, 9, 1), subscription_price=Decimal("40.00000")))
    await db.commit()
    priced = await practical_cap()
    assert priced.value == Decimal("15937.50")  # 625 shares at ceil2(0.85 x 30.00) = 25.50
    assert "at today's price" in priced.definition


async def test_missing_pace_inputs_still_have_a_summary_and_reject_invented_narrative(
```

- [ ] **Step 2: Run it and watch it fail**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_assistant_evidence.py -q -p no:cacheprovider
```

Expected: `1 failed, 23 passed`. The failure is `test_the_practical_espp_cap_says_which_price_it_assumed` with `AssertionError: assert 'while the price stays above your subscription price' in "The ESPP calculator's entered limit adjusted for the plan discount."`.

The value asserts before that line already pass, because Task 7 wired the cap.

- [ ] **Step 3: Implement**

**Find** in `backend/app/services/assistant_evidence.py`:
```python
        if item.soft_limit is not None:
            quantities.extend(
```

**Replace with:**
```python
        if item.soft_limit is not None:
            # Which price the cap assumed (2026-12-06 spec §8), in the pace row's own two
            # phrasings, so the answer and the page never describe different caps.
            soft_definition = (
                "The entered limit at today's price: the shares it allows at the subscription "
                "price, each bought at the plan's rounded-up purchase price on the lower of "
                "the subscription price and today's quote."
                if item.soft_limit_basis == "quote"
                else "The entered limit adjusted for the plan discount, which holds while the "
                "price stays above your subscription price."
            )
            quantities.extend(
```

**Find** in `backend/app/services/assistant_evidence.py`:
```python
                        "The ESPP calculator's entered limit adjusted for the plan discount.",
```

**Replace with:**
```python
                        soft_definition,
```

- [ ] **Step 4: Run it and watch it pass, then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_assistant_evidence.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `24 passed`, then `All checks passed!` and `… files already formatted`.

- [ ] **Step 5: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/services/assistant_evidence.py backend/tests/test_assistant_evidence.py
git commit -F - <<'EOF'
feat(assistant): the practical ESPP cap's evidence names the price it assumed

2026-12-06 spec §8: "at today's price" when the quote and the covering offering priced the
cap, else "while the price stays above your subscription price", the pace row's own words.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 9: Calendar — the ESPP withdrawal deadline and open enrollment (§10, rule G)

**Files:**
- Modify: `backend/app/services/calendar/model.py` (`EVENT_TYPES`, `TYPE_SOURCE`, the vocabulary comment)
- Modify: `backend/app/schemas/calendar.py` (`CalendarEventType`)
- Modify: `backend/app/services/calendar/generators/espp.py`
- Test: `backend/tests/calendar/test_model.py`, `backend/tests/calendar/test_generators.py`, `backend/tests/test_calendar_api.py`

**The events.** Every purchase, stored or derived, gets two derived events. Both are `basis="estimated"`, `direction="neutral"`, carry no amount, and link to `/espp`.

| Type | Date | Label | Short label | Detail | Key |
| --- | --- | --- | --- | --- | --- |
| `espp_withdrawal` | the purchase date − 10 days | "ESPP withdrawal deadline (about)" | "ESPP withdrawal deadline" | "Last day to withdraw before the {Mon D, YYYY} purchase" | `espp:withdrawal:<date>` |
| `espp_enrollment` | the 14th of the month before the period starts | "ESPP open enrollment (about)" | "ESPP open enrollment" | "Open enrollment runs about the 14th–28th: the time to raise your rate for the period starting {Mon D, YYYY}" | `espp:enrollment:<date>` |

- **The 14th rule** gives Feb 14 for a March start, Aug 14 for September, and Dec 14 of the year before for a January start.
- **The dates are exact calendar days.** Both are the plan documents' approximations, so a Saturday stays a Saturday.
- **They are not `DEADLINE_TYPES`,** so the ICS feed sets no alarm on an "about" date.
- **One year past the window.** A period that starts in September funds next year's purchases, and its enrollment falls in this year's August. So the generator plans one year past the window, capped at `date.max`'s year: `KEY_RE` admits year 9999.

- [ ] **Step 1: Write the failing tests**

**Find** in `backend/tests/calendar/test_model.py`:
```python
        "card_anniversary",
    )
    assert SOURCE_FAMILIES == (
```

**Replace with:**
```python
        "card_anniversary",
        "espp_withdrawal",
        "espp_enrollment",
    )
    assert SOURCE_FAMILIES == (
```

**Find** in `backend/tests/calendar/test_generators.py`:
```python
# --- dividends ---------------------------------------------------------------------------
```

**Replace with:**
```python
def test_espp_withdrawal_and_enrollment_bracket_every_purchase():
    """2026-12-06 spec §10 (rule G): withdraw up to 10 days before each purchase; open
    enrollment about the 14th of the month before each period starts. Nothing stored, so the
    halves are derived: purchases Fri 2026-02-27 and Mon 2026-08-31, periods from Mar 1 and
    Sep 1. The Sep 1 period funds 2027's purchases, which is why the generator plans one year
    past the window."""
    events = espp_events([], [], [], Window(date(2026, 1, 1), date(2026, 12, 31)))
    by_type: dict[str, list] = {}
    for e in events:
        by_type.setdefault(e.type, []).append(e)
    assert [e.event_date for e in by_type["espp_purchase"]] == [
        date(2026, 2, 27),
        date(2026, 8, 31),
    ]
    assert [(e.event_date, e.key, e.detail) for e in by_type["espp_withdrawal"]] == [
        (  # Tue: Fri Feb 27 - 10 days
            date(2026, 2, 17),
            "espp:withdrawal:2026-02-17",
            "Last day to withdraw before the Feb 27, 2026 purchase",
        ),
        (  # Fri: Mon Aug 31 - 10 days
            date(2026, 8, 21),
            "espp:withdrawal:2026-08-21",
            "Last day to withdraw before the Aug 31, 2026 purchase",
        ),
    ]
    assert [(e.event_date, e.key) for e in by_type["espp_enrollment"]] == [
        (date(2026, 2, 14), "espp:enrollment:2026-02-14"),  # for the period from Mar 1
        (date(2026, 8, 14), "espp:enrollment:2026-08-14"),  # for the period from Sep 1
    ]
    assert by_type["espp_enrollment"][1].detail == (
        "Open enrollment runs about the 14th–28th: the time to raise your rate for the period "
        "starting Sep 1, 2026"
    )
    for e in by_type["espp_withdrawal"] + by_type["espp_enrollment"]:
        assert (e.source, e.basis, e.amount, e.direction, e.href) == (
            "espp",
            "estimated",
            None,
            "neutral",
            "/espp",
        )
    assert {(e.label, e.short_label) for e in by_type["espp_withdrawal"]} == {
        ("ESPP withdrawal deadline (about)", "ESPP withdrawal deadline")
    }
    assert {(e.label, e.short_label) for e in by_type["espp_enrollment"]} == {
        ("ESPP open enrollment (about)", "ESPP open enrollment")
    }


def test_a_period_starting_in_january_enrolls_in_the_december_before():
    odd = [
        StoredPeriod(
            1,
            "Odd period",
            date(2027, 1, 4),
            date(2027, 6, 30),
            Decimal("0"),
            Decimal("0"),
            Decimal("0"),
        )
    ]
    events = espp_events(odd, [], [], Window(date(2026, 12, 1), date(2026, 12, 31)))
    assert [(e.type, e.event_date) for e in events] == [("espp_enrollment", date(2026, 12, 14))]


def test_the_last_representable_year_plans_no_year_past_it():
    """date() ends at 9999-12-31 and KEY_RE admits that year: planning one year past the
    window has to stop there instead of raising on year 10000. (Green before this change
    too, when nothing planned past the window; it guards the cap.)"""
    assert espp_events([], [], [], Window(date(9999, 12, 1), date(9999, 12, 31))) == []


# --- dividends ---------------------------------------------------------------------------
```

**Find** in `backend/tests/test_calendar_api.py`:
```python
async def test_calendar_omits_paydays_for_other_cadences(auth_client, db, monkeypatch):
```

**Replace with:**
```python
async def test_calendar_brackets_the_august_purchase_with_its_plan_dates(auth_client, monkeypatch):
    """2026-12-06 spec §10 through the API. Nothing stored, so August's purchase is the
    derived Mon Aug 31: its withdrawal deadline is Fri Aug 21, and the enrollment for the
    period from Sep 1 (2027's purchases) is Fri Aug 14."""
    freeze_today(monkeypatch)
    resp = await auth_client.get(f"{CALENDAR}?start=2026-08-01&end=2026-08-31")
    assert resp.status_code == 200, resp.text
    plan_dates = [
        (e["date"], e["type"], e["key"], e["short_label"])
        for e in resp.json()["events"]
        if e["type"] in {"espp_withdrawal", "espp_enrollment"}
    ]
    assert plan_dates == [
        ("2026-08-14", "espp_enrollment", "espp:enrollment:2026-08-14", "ESPP open enrollment"),
        ("2026-08-21", "espp_withdrawal", "espp:withdrawal:2026-08-21", "ESPP withdrawal deadline"),
    ]


async def test_calendar_omits_paydays_for_other_cadences(auth_client, db, monkeypatch):
```

- [ ] **Step 2: Run them and watch them fail**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/calendar tests/test_calendar_api.py -q -p no:cacheprovider
```

Expected: `4 failed, 143 passed`.

- `test_espp_withdrawal_and_enrollment_bracket_every_purchase` fails with `KeyError: 'espp_withdrawal'`.
- `test_a_period_starting_in_january_enrolls_in_the_december_before` fails with `assert [] == [('espp_enrollment', datetime.date(2026, 12, 14))]`.
- `test_vocabularies_are_the_spec_lists` fails on the `EVENT_TYPES` tuple.
- `test_calendar_brackets_the_august_purchase_with_its_plan_dates` fails with `assert [] == [('2026-08-14', …)]`.

`test_the_last_representable_year_plans_no_year_past_it` already passes; it guards the cap you add next.

- [ ] **Step 3: Implement**

**Find** in `backend/app/services/calendar/model.py`:
```python
# The wire vocabulary: the nine v1 types plus the three card types. schemas/calendar.py's
# Literal and the frontend's CalendarEventType spell exactly these twelve.
```

**Replace with:**
```python
# The wire vocabulary: the nine v1 types, the three card types and the two ESPP plan dates
# (2026-12-06 spec §10). schemas/calendar.py's Literal and the frontend's CalendarEventType
# spell exactly these fourteen.
```

**Find** in `backend/app/services/calendar/model.py`:
```python
    "card_anniversary",
)
```

**Replace with:**
```python
    "card_anniversary",
    "espp_withdrawal",
    "espp_enrollment",
)
```

**Find** in `backend/app/services/calendar/model.py`:
```python
    "card_anniversary": "card",
}
```

**Replace with:**
```python
    "card_anniversary": "card",
    "espp_withdrawal": "espp",
    "espp_enrollment": "espp",
}
```

**Find** in `backend/app/schemas/calendar.py`:
```python
    "card_anniversary",
]
```

**Replace with:**
```python
    "card_anniversary",
    "espp_withdrawal",
    "espp_enrollment",
]
```

**Find** in `backend/app/services/calendar/generators/espp.py`:
```python
"""ESPP dates (spec §6 espp row): purchase period ends (stored + derived), unsold lots'
qualifying dates, offering starts. The purchase carries the modeler's `contribution` —
eligible earnings x the period's rate — which needs no share price, so the calendar and the
ESPP modeler cannot disagree about it. Qualifying dates and offering starts carry no money.
"""

from datetime import date

from app.services.espp_calc import OfferingInfo, StoredPeriod, half_up2, plan_year_rows

from ..model import Event, Window, make_event
```

**Replace with:**
```python
"""ESPP dates (spec §6 espp row): purchase period ends (stored + derived), unsold lots'
qualifying dates, offering starts, and around every purchase the plan's two election dates
(2026-12-06 spec §10): the withdrawal deadline and open enrollment. The purchase carries the
modeler's `contribution` — eligible earnings x the period's rate — which needs no share price,
so the calendar and the ESPP modeler cannot disagree about it. The other dates carry no money.
"""

from datetime import MAXYEAR, date, timedelta

from app.services.day_labels import long_day
from app.services.espp_calc import OfferingInfo, StoredPeriod, half_up2, plan_year_rows

from ..model import Event, Window, make_event

# Rule G: a participant may withdraw up to 10 days before a purchase, and open enrollment runs
# about the 14th–28th of the month before a period starts. Both are the plan documents' own
# approximations, so the events say "(about)" and are estimated, never confirmed.
WITHDRAWAL_LEAD_DAYS = 10
ENROLLMENT_DAY = 14


def _enrollment_day(period_start: date) -> date:
    """The 14th of the month before the period starts: Feb 14 for March, Aug 14 for September."""
    if period_start.month == 1:
        return date(period_start.year - 1, 12, ENROLLMENT_DAY)
    return date(period_start.year, period_start.month - 1, ENROLLMENT_DAY)
```

**Find** in `backend/app/services/calendar/generators/espp.py`:
```python
    # Pricing inputs deliberately empty: the calendar needs labels and end dates only.
    for year in range(window.start.year, window.end.year + 1):
```

**Replace with:**
```python
    # Pricing inputs deliberately empty: the calendar needs labels and dates only. One year
    # past the window, because a period that starts in September funds NEXT year's purchases
    # and its enrollment falls in this year's August; capped where date() ends.
    for year in range(window.start.year, min(window.end.year + 1, MAXYEAR) + 1):
```

**Find** in `backend/app/services/calendar/generators/espp.py`:
```python
                        basis="estimated",
                        href="/espp",
                    )
                )
    for purchase_date, qualifying_date in unsold_lots:
```

**Replace with:**
```python
                        basis="estimated",
                        href="/espp",
                    )
                )
            withdrawal = row.period_end - timedelta(days=WITHDRAWAL_LEAD_DAYS)
            if window.contains(withdrawal):
                events.append(
                    make_event(
                        withdrawal,
                        "espp_withdrawal",
                        "withdrawal",
                        "ESPP withdrawal deadline (about)",
                        "ESPP withdrawal deadline",
                        detail=(
                            f"Last day to withdraw before the {long_day(row.period_end)} purchase"
                        ),
                        basis="estimated",
                        href="/espp",
                    )
                )
            enrollment = _enrollment_day(row.period_start)
            if window.contains(enrollment):
                events.append(
                    make_event(
                        enrollment,
                        "espp_enrollment",
                        "enrollment",
                        "ESPP open enrollment (about)",
                        "ESPP open enrollment",
                        detail=(
                            "Open enrollment runs about the 14th–28th: the time to raise your "
                            f"rate for the period starting {long_day(row.period_start)}"
                        ),
                        basis="estimated",
                        href="/espp",
                    )
                )
    for purchase_date, qualifying_date in unsold_lots:
```

- [ ] **Step 4: Run them and watch them pass, then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/calendar tests/test_calendar_api.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `147 passed`, then `All checks passed!` and `… files already formatted`.

- [ ] **Step 5: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/services/calendar/model.py backend/app/schemas/calendar.py backend/app/services/calendar/generators/espp.py backend/tests/calendar/test_model.py backend/tests/calendar/test_generators.py backend/tests/test_calendar_api.py
git commit -F - <<'EOF'
feat(calendar): ESPP withdrawal deadline and open enrollment

2026-12-06 spec §10 (rule G): every purchase gets an estimated withdrawal deadline 10 days
before it and an open-enrollment date on the 14th of the month before its period starts.
Neither is an ICS deadline, and the generator plans one year past the window so August
shows September's enrollment.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 10: The CA supplemental constant's comment drops "ESPP" (§11)

**Files:**
- Modify: `backend/app/services/withholding_calc.py` (one comment)

ESPP sales carry no withholding (rule J), so the CA supplemental rate is not an ESPP rate. The change is a comment, so the failing check is a grep rather than a test.

- [ ] **Step 1: The failing check**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
grep -c 'CA_SUPPLEMENTAL = .*ESPP' app/services/withholding_calc.py
```

Expected: `1`. The comment still names ESPP.

- [ ] **Step 2: Implement**

**Find** in `backend/app/services/withholding_calc.py`:
```python
CA_SUPPLEMENTAL = Decimal("0.1023")  # CA stock-option/ESPP supplemental rate
```

**Replace with:**
```python
CA_SUPPLEMENTAL = Decimal("0.1023")  # CA supplemental rate on stock options and RSU vests
```

- [ ] **Step 3: Re-check, run the withholding tests, then lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
grep -c 'CA_SUPPLEMENTAL = .*ESPP' app/services/withholding_calc.py
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_withholding_calc.py -q -p no:cacheprovider
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected:

- The grep prints `0`. It exits with status 1 because there is no match, which is expected.
- The withholding tests show 0 failed.
- Then `All checks passed!` and `… files already formatted`.

- [ ] **Step 4: Commit**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git add backend/app/services/withholding_calc.py
git commit -F - <<'EOF'
docs(withholding): the CA supplemental rate is not an ESPP rate

2026-12-06 spec §11 (rule J): ESPP sales carry no withholding, so the constant's comment
names stock options and RSU vests only.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 11: Full verification (no new code)

**Files:** none.

- [ ] **Step 1: The full backend suite**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
FINANCE_TEST_DB=finance_test_espp2 ../../../backend/.venv/Scripts/python.exe -m pytest -n 4 -q -p no:cacheprovider
```

Expected: 0 failed and 0 errors. The dry run on main @398c3ba5 plus this lane gave `3080 passed, 4 skipped`.

One test, `tests/test_prefs_registry.py::test_nav_paths_pin_the_frontend_registry`, reads `src/components/navItems.ts` from the checkout. It passes in a full worktree.

- [ ] **Step 2: Lint**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax/backend
../../../backend/.venv/Scripts/python.exe -m ruff check app tests
../../../backend/.venv/Scripts/python.exe -m ruff format --check app tests
```

Expected: `All checks passed!` and `… files already formatted`.

- [ ] **Step 3: LF endings, the commit list and a clean tree**

```bash
cd /c/Users/edyli/personal-finance-dashboard/.worktrees/espp-tax
git diff --name-only main...HEAD | while read -r f; do [ "$(tr -cd '\r' < "$f" | wc -c)" -eq 0 ] || echo "CR in $f"; done
git log --oneline main..HEAD
git status --short
```

Expected:

- The CR check prints nothing. Count the bytes with `tr` as above: this box's Git Bash `grep` mis-reports a `$'\r'` pattern in both directions.
- The log shows exactly ten commits, Tasks 1–10 in order:
  - `fix(taxes): a Feb 29 ESPP purchase's first anniversary is Feb 28`
  - `feat(taxes): ESPP what-if legs carry their sale date and adjusted basis`
  - `feat(taxes): an ESPP what-if leg can sell part of a lot on a chosen day`
  - `feat(assistant): ESPP sandbox entries and the what-if tool carry shares and a sale date`
  - `feat(paycheck): ESPP contributions are 0 or 1–25% of eligible pay`
  - `feat(paycheck): the ESPP practical cap prices today's quote`
  - `feat(paycheck): the ESPP pace window turns to next year's purchases on September 1`
  - `feat(assistant): the practical ESPP cap's evidence names the price it assumed`
  - `feat(calendar): ESPP withdrawal deadline and open enrollment`
  - `docs(withholding): the CA supplemental rate is not an ESPP rate`
- `git status --short` prints nothing.

- [ ] **Step 4: Report** to the coordinator:
  - the ten commits;
  - the full-suite line;
  - anything that differed from this plan;
  - the cross-lane notes below, verbatim.

  Do not push or merge.

---

## Self-review against the spec

### Every E2 spec item, mapped to a task

| Spec item | What this plan does | Task |
| --- | --- | --- |
| §2: `tax_whatif.first_anniversary` maps Feb 29 to Feb 28; `is_long_term` keeps `sale > anniversary`, so long-term from Mar 1 | `date(purchase.year + 1, 2, 28)`; the test pins Feb 28 short and Mar 1 long, directly and through `decompose_espp` | 1 |
| §7 (profile half): `espp_pct` is 0 or 0.01–0.25, else 422 with the spec's sentence; write-only | `ESPP_PCT_*`, `_validated_espp_pct` on POST, on a PATCH that sends the rate, and on preview overrides; stored values read and survive other edits | 5 |
| §8: `espp_pace_item(..., subscription_price, quote)`; `limit × ceil2((1 − d) × min(sub, quote)) ÷ sub`, else `limit × (1 − d)`; the copy says which | `_practical_cap` and `covering_subscription_price` (pure), `soft_limit_basis` on the wire; the router reads the quote and the offerings; the assistant copy uses both phrasings | 6, 7, 8 |
| §8: from Sep 1 `_pace_rows` models purchase year `today.year + 1`; through August, `today.year` | `purchase_year(today)` in `_pace_rows`; the API test pins Oct 5 (2027 window) and Aug 20 (2026 window) | 6, 7 |
| §9: `EsppSaleIn.shares` (default the whole lot; > 0 and ≤ the lot's shares) | `_espp_leg_shares` with 422s | 3 |
| §9: `EsppSaleIn.sale_date`; default today in the current year, else Jan 1 of that year, never earlier than today | `default_sale_date = max(today, date(year, 1, 1))`; `_espp_leg_sale_date` fences a typed day | 2, 3 |
| §9: `decompose_espp` judges QD/DD and the capital term on `sale_date` | the parameter is renamed and used for both | 2 |
| §9: each ESPP detail gains `shares`, `sale_date`, `adjusted_basis` (price × shares + ordinary) | `sale_date` and `adjusted_basis` added; `shares` already existed and now carries the leg's shares | 2, 3 |
| §9: the what-if panel's fields | E3's; the backend accepts both and, through `whatif_entries`, round-trips them in sandbox links | 4 (backend side) |
| §9: not in this batch — recording a partial sale | not built; the `EsppSaleIn` comment says modelled only | 3 |
| §10: `espp_withdrawal` on the purchase − 10 days, `espp_enrollment` on the 14th of the month before the period; spec labels and details; basis `"estimated"` | the generator, `EVENT_TYPES`, `TYPE_SOURCE` and the schema Literal | 9 |
| §11: `withholding_calc.py` CA supplemental comment drops "ESPP" | one comment | 10 |
| The "Practical ESPP cap" evidence copy in `assistant_evidence.py` (E2's lane list) | the definition by `soft_limit_basis` | 8 |

### The §14 fields E2 owns

| §14 line | Where it lands | Task |
| --- | --- | --- |
| `EsppSaleIn += shares: Decimal \| None, sale_date: date \| None` | `backend/app/schemas/taxes.py` | 3 |
| ESPP detail out `+= shares, sale_date, adjusted_basis` | `EsppSaleDetailOut` and `tax_whatif.EsppSaleDetail`. `shares` was already on the wire and now reflects a partial sale; `sale_date: date` and `adjusted_basis: Decimal` are always present | 2 (fields), 3 (`shares`) |
| `PaceItemOut += soft_limit_basis: "quote" \| "subscription"` | `backend/app/schemas/paycheck.py`, typed `Literal["quote", "subscription"] \| None = None` | 6 (field), 7 (priced by the router) |
| Calendar event types `+= espp_withdrawal, espp_enrollment` | `calendar/model.py` and `schemas/calendar.py` | 9 |

### Spec ambiguities and how this plan resolves them

1. **Default and typed sale dates (§9).**
   - The default is `max(today, Jan 1 of the what-if year)`. For a past year that is today.
   - A typed `sale_date` must be a real date (money.py's 1900–2100 guard) and on or after the lot's purchase date.
   - It is not fenced to the what-if year: the spec's own default for a past year already falls outside that year.
2. **The `today` → `sale_date` rename (§9)** forces one keyword change outside the what-if region: `today=lot.sold_date` becomes `sale_date=lot.sold_date` at the tax-reconciliation call, with the same value and behaviour. `require_reasonable_date` is appended to the money import. Both are named in Ground rule 7.
3. **`adjusted_basis` (rule I)** is `round(price × shares) + ordinary`, exactly as the spec writes it. Each figure is rounded on its own, so `proceeds − adjusted_basis` can sit a cent off `capital_gain`. The docstring says so; no figure is forced to reconcile.
4. **The shares bounds (§9).**
   - Quantized to the lot column's 4 dp first, so `0.00001` is 0 and is refused.
   - A 10^8 bound with money.py's own sentence covers absurd input.
   - The messages are "shares must be positive" and "selling {n} shares of lot {id} — only {held} held".
5. **Where the profile range applies (§7).**
   - It applies to a POST always, a PATCH only when the body sends a non-null `espp_pct`, and preview overrides, all with the same sentence (house rule: one rule, one sentence, both sides of the wire).
   - The 0–1 mis-scale sentence is checked first.
   - ORM and importer writes (E1) are not checked, and stored values are never rejected on read.
6. **"When both are known" (§8).**
   - Both prices must be above 0; a zero or missing quote is no quote.
   - The subscription price is the covering offering of the window's **next** purchase: the first half with `period_end >= today`, else the window's last. That is the latest offering starting on or before that purchase date, the same purchase-date coverage E1 implements for §3.
   - The limit stays today's calendar year's entered cap even when the window is next year's.
7. **`soft_limit_basis` is nullable,** null exactly when `soft_limit` is (no limit entered). §14 lists only the two strings; E3's type must allow null.
8. **Calendar details (§10).**
   - The generator plans one year past the window, capped at `MAXYEAR`, so August shows September's enrollment.
   - Dates are exact calendar days, with "(about)" and basis `estimated`.
   - The new types are not `DEADLINE_TYPES` (no ICS alarm on an approximate day).
   - The new types are appended at the end of `EVENT_TYPES`.
   - The entity refs are `withdrawal` and `enrollment`. Keys stay unique for normal data, so there is no dedupe.
   - "For each purchase (stored or derived)" includes a stored period that starts in January, which enrolls on Dec 14 of the year before.
9. **The sandbox grammar for the new leg fields** (not in the spec; needed so a link round-trips the leg) is `espp:<lot>[:<price>[:<shares>[:<sale_date>]]]`. An empty field means omitted, and trailing empties are dropped, so every existing link is byte-identical.
10. **The evidence copy:** two definitions keyed on `soft_limit_basis`, in the spec's two phrasings. `definition_version` stays `paycheck-pace-v1`.
11. **The import cycle:** `_espp_quote` is imported inside `_pace_inputs`, not at the top, so E1 can import `api/paycheck` from `api/espp` (for `profile_pct`) without a load-time cycle.
12. **Schema defaults:** `EsppSaleDetailOut.sale_date` and `.adjusted_basis` are required (always sent). `PaceItemOut.soft_limit_basis` defaults to None.
13. **The September window moves existing tests:** only the autumn-frozen ESPP pace tests. `test_paycheck_espp_participant.py` moves one year back with its amounts unchanged. The others either assert window-free facts or run in August.

### Cross-lane notes (for the coordinator)

- **E1 (ESPP core) must keep these call shapes, or update E2's call sites at integration:**
  - `plan_year_rows(year, stored_periods, offerings, latest_quote, subscription_override)` stays callable positionally as `(Y, stored, [], None, None)`. Any new parameter needs a default.
  - Its rows keep `period_start`, `period_end`, `label`, `semi_annual_base`, `additional_payments` and `contribution_pct`.
  - `OfferingInfo(offering_start=…, subscription_price=…)` stays constructible; new fields need defaults.
  - `ceil2` and `half_up2` stay exported.
  - `_espp_quote(db)` still returns `(ticker, price, quoted_at)`.
- **E1's period writer** must refuse with `ESPP_PCT_MESSAGE` byte for byte: "ESPP contributions are 1–25% of eligible pay — or 0 to not participate", with U+2013 in "1–25%" and an em dash before "or". At integration, import the constant from `app.api.paycheck` instead of a copy. A top-level import in that direction is safe; see resolution 11.
- **E1's §3 rule:** `covering_subscription_price` (E2) implements the same purchase-date coverage rule as E1's §3 change to `_resolve_subscription`. At integration, consider pointing it at E1's resolver so there is one rule.
- **E3 (frontend):**
  - `soft_limit_basis: 'quote' | 'subscription' | null`. The row copy is "at today's price" and "while the price stays above your subscription price".
  - `EsppSaleDetailOut.sale_date` and `adjusted_basis` are always present.
  - `src/sandbox/scenarioUrl.ts` `parseEspp` / `formatEspp` must accept the four-field `espp:` entry. Today it refuses more than two fields, so a link carrying shares or a date is dropped by the page until then.
  - Add the four-field cases to the shared fixture `backend/tests/fixtures/sandbox_entries.json` when E3's codec lands. E2 leaves the fixture untouched so both suites stay green alone.
- **E3 calendar maps:** the frontend's exhaustive maps need the two new types. These are `EVENT_TYPE_LABELS` in `src/components/calendar/calendarView.ts` and `TYPE_SOURCE`, `DEFAULT_REF` and `DEFAULT_HREF` in `src/testing/calendarFixtures.ts`. The `CalendarEventType` union in `src/types/api.ts` needs them too. `tsc` fails without them, and the calendar would show unlabelled events. **Merge and deploy E2 together with E3** (or E3 first).
- **Comp (already merged):**
  - The raise follow-up builds its paycheck POST by copying the in-force profile's fields (`PROFILE_COPY` in `backend/app/api/comp.py`), `espp_pct` included.
  - If that stored rate is outside 0 / 1–25 %, the follow-up's POST now gets the 422 sentence. That rate could only come from a write before this rule, the ORM, or the importer.
  - This is intended under the write-only rule, but the follow-up UI will surface it.
- **Behaviour the user will see after deploy** (no data migration; nothing else changes): from September 1 the pace strip grades next year's purchases, and when the stock trades below the subscription price the practical cap shrinks with it.
