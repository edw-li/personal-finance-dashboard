# Comp lane 2 — real paydays + per-year salary chip: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Fix two paycheck timing problems: raises that take effect on the 1st land on the wrong paycheck
in the withholding estimate, and the Taxes salary chip offers *today's* salary for past years.

**Architecture:** This is spec §6 of `docs/superpowers/specs/2026-12-06-comp-review-statements-design.md`.
It has two changes:
- `withholding_calc.check_dates` returns the real semi-monthly paydays when there are 24 periods. These
  come from `business_days.semi_monthly_paydays` and are the same dates the pace strip and the calendar
  already use. Every other cadence keeps the synthetic grid.
- `taxes._profile_salaries` takes an as-of day per tax year.

**Tech Stack:** FastAPI, SQLAlchemy async, pytest (+ pytest-asyncio, xdist).

**Ground rules (read first):**
- **The repo is PUBLIC.** Never put the user's real salaries, grant numbers or dates into code, tests,
  comments or commits. Every number below is invented.
- **Where to work:** the worktree `C:\Users\edyli\personal-finance-dashboard\.worktrees\comp-payroll`
  (branch `comp-payroll`).
- **How to run backend tests:** from the worktree's `backend` directory, with the shared venv and a
  private test DB name:
  `FINANCE_TEST_DB=finance_test_payroll ../../../backend/.venv/Scripts/python.exe -m pytest <paths> -q`.
  The tests need the dev Postgres on 127.0.0.1:5433 (`backend/docker-compose.yml`, already running).
- **Lint:** `../../../backend/.venv/Scripts/python.exe -m ruff check app tests` and `... ruff format --check app tests`.
- **Do not touch** `rsu_vesting.py`, `comp.py` or the vest block of `taxes.py` (≈ lines 2290–2360).
  Lane 1 owns them. This lane touches `taxes.py` only inside `_profile_salaries` and its one caller
  (≈ lines 708–790).
- **Commit style:** `fix(withholding): …` / `fix(taxes): …`, ending with
  `Co-Authored-By: Claude <noreply@anthropic.com>`.

---

### Task 1: Real semi-monthly paydays in the withholding grid

**Files:**
- Modify: `backend/app/services/withholding_calc.py` (`check_dates`, ≈ line 214, and the `_salary_leg`
  docstring, ≈ line 328)
- Test: `backend/tests/test_withholding_calc.py`

Background: `check_dates(year, periods)` builds `jan1 + ceil(i·days/periods) − 1` for i = 1..P. With P = 24,
the 4th 2026 check falls on Mar 2. A raise effective Mar 1 then prices that check at the new salary,
although the real Feb 27 paycheck paid the old one. December has the same problem: check 22 falls on
Dec 1. Real semi-monthly payroll pays on the 15th and on the last day of each month, each moved back to
the previous business day. `business_days.semi_monthly_paydays(year, month)` already computes exactly
that, and the pace strip and the calendar use it.

- [ ] **Step 1: Rewrite the P=24 grid pins as real-payday pins (failing tests)**

Replace `test_check_dates_grid_p24` with:

```python
def test_check_dates_p24_are_the_real_semi_monthly_paydays():
    # The 15th and the month's last day, each moved BACK to a business day
    # (business_days.semi_monthly_paydays) — the dates the pace strip and calendar use.
    dates = check_dates(2026, 24)
    assert len(dates) == 24
    assert dates[:6] == [
        date(2026, 1, 15),  # Thu
        date(2026, 1, 30),  # Jan 31 is a Saturday -> Fri
        date(2026, 2, 13),  # Feb 15 is a Sunday -> Fri (backward, never into Mon's holiday)
        date(2026, 2, 27),  # Feb 28 is a Saturday -> Fri
        date(2026, 3, 13),  # Mar 15 is a Sunday -> Fri
        date(2026, 3, 31),  # Tue
    ]
    assert dates[-2:] == [date(2026, 12, 15), date(2026, 12, 31)]
    assert dates == sorted(dates)
```

In `test_check_dates_leap_year_and_biweekly_still_end_dec_31`, replace the leap half (P=24) with:

```python
    leap = check_dates(2028, 24)
    assert len(leap) == 24
    assert leap[0] == date(2028, 1, 14)  # Jan 15 2028 is a Saturday -> Fri
    assert leap[-1] == date(2028, 12, 29)  # Dec 31 2028 is a Sunday -> Fri
```

Keep the biweekly half byte-identical. P=26 still uses the synthetic grid.

Add the two raise pins, which motivate the change:

```python
def test_a_raise_on_the_first_prices_that_months_mid_month_check_not_the_one_before():
    # Old: gross 10000, taxable 10000 - (500 + 50 + 100) = 9350, withholding 2805.
    # New: gross 15000, taxable 15000 - (750 + 50 + 100) = 14100, withholding 4230.
    # Real paydays: Jan 15, Jan 30, Feb 13, Feb 27 pay the old salary; Mar 13 onward the new:
    # 4 x 2805 + 20 x 4230 = 95820. (The synthetic grid's Mar 2 check made it 3 + 21 = 97245.)
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[Profile(date(2025, 1, 1), D("240000")), Profile(date(2026, 3, 1), D("360000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.checks_total == 24
    assert result.salary_projected == D("95820.00")


def test_a_december_raise_reaches_only_the_two_december_checks():
    # Nov 30 is the old salary's last check; Dec 15 and Dec 31 pay the new one:
    # 22 x 2805 + 2 x 4230 = 70170. (The synthetic grid's Dec 1 check made it 21 + 3 = 71595.)
    result = estimate(
        year=2026,
        today=date(2026, 12, 31),
        profiles=[Profile(date(2025, 1, 1), D("240000")), Profile(date(2026, 12, 1), D("360000"))],
        past_vests=[],
        future_vests=[],
        medicare=MEDICARE,
        social_security=SS,
        disability=SDI,
    )
    assert result.salary_projected == D("70170.00")
```

- [ ] **Step 2: Run and watch them fail**

Run: `FINANCE_TEST_DB=finance_test_payroll ../../../backend/.venv/Scripts/python.exe -m pytest tests/test_withholding_calc.py -q`
Expected: the three new or rewritten tests FAIL. The first still sees Jan 16 and Jan 31; the raise tests
see 97245.00 and 71595.00.

- [ ] **Step 3: Implement**

In `backend/app/services/withholding_calc.py`:

```python
from app.services.business_days import semi_monthly_paydays

SEMI_MONTHLY = 24


def check_dates(year: int, periods: int) -> list[date]:
    """The year's paycheck dates for a cadence of `periods` checks.

    Semi-monthly (24) is REAL payroll: the 15th and the month's last day, each moved back
    to the previous business day — `business_days.semi_monthly_paydays`, the dates the pace
    strip and the calendar already use (2026-12-06 spec §6). A synthetic grid priced a
    raise effective on the 1st onto the check BEFORE it (the 4th 2026 grid check fell on
    Mar 2). Every other cadence keeps the even grid: jan1 + ceil(i x days / periods) - 1.
    """
    if periods == SEMI_MONTHLY:
        return [day for month in range(1, 13) for day in semi_monthly_paydays(year, month)]
    days = 366 if isleap(year) else 365
    jan1 = date(year, 1, 1)
    return [jan1 + timedelta(days=-(-i * days // periods) - 1) for i in range(1, periods + 1)]
```

Keep the existing body for the non-24 branch exactly as it is. Only the 24 branch is new.

Update `_salary_leg`'s docstring paragraph "One payroll start (§W1)". The sentence "The grid's check on the
1st pays the half-month BEFORE it, so a job that starts on the 1st is first paid on the 16th" is true only
of the synthetic grid now. Replace it with:

> On the real semi-monthly calendar a check pays the half-month that ENDS on it, so a job
> starting on the 1st is first paid on the 15th (or the business day before it). Other
> cadences keep the even grid, where the check on the 1st pays the half-month before it.

The fence itself (`check_day <= starts → skip`) is unchanged.

- [ ] **Step 4: Run the file and re-derive every other P=24 pin**

Run: `... -m pytest tests/test_withholding_calc.py -q`

Every test that built a semi-monthly profile and pinned a grid-derived number now fails. Known by name:
`test_salary_leg_single_profile`, `test_salary_leg_profile_switch_mid_year`,
`test_vest_legs_supplemental_and_marginal_fica` and the §W1 start-fence tests
(`test_checks_on_or_before_the_first_profile_count_as_zero_and_are_not_counted`,
`test_a_check_dated_on_the_start_day_pays_the_half_month_before_it`,
`test_a_mid_year_raise_is_still_priced_by_date_and_starts_nothing`, …). There may be others.

Re-derive each by hand from the real paydays. **Do not weaken an assertion; recompute it.** Write the
arithmetic into the test's comment in the same style as the existing comments. Worked examples:
- `test_salary_leg_single_profile`, today Jul 1: the paydays on or before Jul 1 are Jan 15, Jan 30, Feb 13,
  Feb 27, Mar 13, Mar 31, Apr 15, Apr 30, May 15, May 29 (May 31 is a Sunday) and Jun 15, Jun 30.
  - `checks_elapsed == 12`, no longer 11.
  - `salary_ytd == 12 × 2805 = 33660.00`.
  - `salary_projected` stays `24 × 2805`.
- `test_salary_leg_profile_switch_mid_year` (raise Jul 1): Jan 15 … Jun 30 = 12 old checks, then Jul 15 …
  Dec 31 = 12 new: `12 × 2805 + 12 × 4230 = 84420.00`.
- Start-fence tests whose profile starts on the 1st: the first counted check is the 15th, or its business
  day.
  - A Mar 1 start → `salary_first_check == date(2026, 3, 13)`.
  - A Jan 16 start → the first check after Jan 16 is Jan 30.

  Rename the test titled `..._pays_the_half_month_before_it` so it states what it now proves. For example:
  `test_a_check_dated_on_the_start_day_is_not_counted` when it builds a start on a payday (e.g. a profile
  effective `date(2026, 3, 13)`: the Mar 13 check is skipped, so the first is Mar 31).

  Keep the intent of each test: what was fenced stays fenced.

Then run the other suites that read the grid:
`... -m pytest tests/test_withholding_api.py tests/test_withholding_cache.py tests/test_taxes_api.py -q`.
Re-derive any failing pins the same way. If a `test_withholding_api.py` pin involves RSU vests, change only
its salary half. Lane 1 owns the vest half.

- [ ] **Step 5: Full backend suite for the lane**

Run: `... -m pytest -q -n 4` from `backend`. Expected: all green, apart from any test that already failed on
`main` before your change. Check with `git stash` if unsure, and name it in your report.

- [ ] **Step 6: Commit**

```bash
git add backend/app/services/withholding_calc.py backend/tests/
git commit -m "fix(withholding): price semi-monthly checks on the real paydays

A raise effective on the 1st landed on the synthetic grid's check before it
(Mar 2 / Dec 1 in 2026). P=24 now uses business_days.semi_monthly_paydays,
the dates the pace strip and calendar already use; other cadences keep the
even grid. Pins re-derived from the real dates.

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 2: The Taxes salary chip reads the profile in force IN THAT YEAR

**Files:**
- Modify: `backend/app/api/taxes.py`: `_profile_salaries` (≈ line 708) and its caller in `_inputs_payload`
  (≈ line 788)
- Test: `backend/tests/test_taxes_api.py`

Background: `_inputs_payload(db, year)` offers each person's `annual_salary` chip from
`_profile_salaries(db, columns, clock.product_today())`. Every year therefore suggests today's salary,
including a 2025 return viewed in December 2026.

- [ ] **Step 1: Write the failing test**

Add it near the other `annual_salary` suggestion tests in `tests/test_taxes_api.py`. Reuse that file's
helpers for creating a paycheck profile and reading the inputs payload. If it has none for profiles, POST to
`/api/v1/paycheck/profiles` with `{"effective_date": ..., "annual_salary": ...}` (other fields default).
Freeze the product clock with `monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 12, 6))`.

```python
async def test_salary_chip_offers_the_profile_in_force_in_that_tax_year(auth_client, monkeypatch):
    monkeypatch.setattr("app.services.clock.product_today", lambda: date(2026, 12, 6))
    for effective, salary in (("2025-01-01", "100000"), ("2026-03-01", "150000")):
        resp = await auth_client.post(
            "/api/v1/paycheck/profiles",
            json={"effective_date": effective, "annual_salary": salary},
        )
        assert resp.status_code == 201, resp.text

    def salary_chip(payload) -> str | None:
        # The inputs payload groups items by section; annual_salary is per person.
        for items in payload["sections"].values():  # adapt to the payload's real shape
            for item in items:
                if item["key"] == "annual_salary":
                    return item["suggested"]
        return None

    past = (await auth_client.get("/api/v1/taxes/years/2025/inputs")).json()
    current = (await auth_client.get("/api/v1/taxes/years/2026/inputs")).json()
    # A past year: the profile in force on its Dec 31, never today's.
    assert salary_chip(past) == "100000.00"
    # The current year: the profile in force today.
    assert salary_chip(current) == "150000.00"
```

Adapt `salary_chip` to the payload's real shape. Copy how the neighbouring tests at lines 220–245 read
`items["annual_salary"]["suggested"]`. Copy the exact string format they assert too, e.g. `"123000.00"`
vs `"123000.0000"`, and use it.

- [ ] **Step 2: Run it and watch it fail**

Run: `... -m pytest tests/test_taxes_api.py -q -k salary_chip`
Expected: FAIL. The 2025 chip says 150000.

- [ ] **Step 3: Implement**

```python
def _salary_as_of(year: int, today: date) -> date:
    """The day whose paycheck profile a tax year's salary chip reads: a PAST year's
    Dec 31 (the salary that year ended on), otherwise today — the current year's chip
    is "what you earn now", and a future year has nothing better than today's profile."""
    return date(year, 12, 31) if year < today.year else today
```

In `_inputs_payload`, change the call to
`await _profile_salaries(db, columns, _salary_as_of(year, clock.product_today()))`.

Update `_profile_salaries`' docstring. It reads "the profile in force on `as_of`", and the "clock read here
is the PRODUCT day" sentence stays true for the current year. Rename its `today` parameter to `as_of`.

- [ ] **Step 4: Run the taxes tests**

Run: `... -m pytest tests/test_taxes_api.py -q` and then the full suite `-n 4`. Expected: green.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/taxes.py backend/tests/test_taxes_api.py
git commit -m "fix(taxes): salary chip reads the profile in force in that tax year

A past year's chip offered today's salary; it now reads the profile in
force on that year's Dec 31 (the current year still reads today's).

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 3: Frontend copy that describes the grid

**Files:**
- Grep: `src/` for `ceil(`, `even grid`, `synthetic`, `checks land`, `check grid`. Most hits will be in
  `src/components/taxes/WithholdingPanel.tsx` and `src/guide/content/*.tsx`.

- [ ] **Step 1:** Grep:

  ```
  rg -n "ceil\(|even grid|synthetic|grid check|check grid|evenly spaced" src
  ```

  Edit every user-facing sentence that says semi-monthly checks are evenly spaced. It should say:
  "your 24 real paydays (the 15th and month-end, moved back to a business day)". Leave code comments about
  other cadences alone.
- [ ] **Step 2:** Run `npx vitest run src/components/taxes src/guide` from the worktree root. If node_modules
  is missing, ask the controller; do not install. Expected: green. Fix any text pin you changed.
- [ ] **Step 3:** Commit `docs(withholding): say the semi-monthly grid is the real paydays`, with the
  Co-Authored-By trailer.

If the grep finds no user-facing sentence, skip Task 3 and say so in your report.

---

## Self-review checklist (for the implementer's report)

- Every changed pin carries its re-derived arithmetic in a comment.
- No assertion was deleted, only recomputed. Every rename is justified.
- `check_dates(2026, 26)` is unchanged (the biweekly pin still passes untouched).
- `ruff check` and `ruff format --check` are clean.
- Report: the test counts before and after, every pin you changed (name → old → new), and any pre-existing
  failure.
