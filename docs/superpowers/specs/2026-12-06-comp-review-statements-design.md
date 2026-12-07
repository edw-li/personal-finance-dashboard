# Comp review statements: design

Date: 2026-12-06. Status: approved by the user on 2026-12-06 ("Approve — write spec & build").

**Privacy:** this repository is public. Nothing in this document, the plans, the tests or the commits may
carry the user's real compensation figures: salaries, grant values, share counts, award IDs or statement
dates. Every example below is invented. The real statements stay in the user's local folders. The
verification and production-correction scripts that use them live in the session scratchpad, outside the repo.

---

## 0. Why

The user read four years of the employer's annual "Total Pay" review statements and the broker's
future-vest schedule against the production dashboard. The disagreements were not typos. The model
cannot hold what the documents say:

1. **December vests are dated a week late.**
   - The grid puts every vest on the 3rd Wednesday, but the employer vests on the 2nd Wednesday in
     December. This was verified for four consecutive Decembers.
   - The wrong date reaches every surface that reads `rsu_vesting.schedule()`: Comp, Calendar, Taxes'
     withholding estimate, Projection and Portfolio's unvested awards.
2. **Past vests are priced on the wrong day.**
   - They are priced at the vest-day close. The employer's taxable fair market value (FMV) is the close
     of the last trading day *before* the vest date.
   - That rule reproduces two years of W-2 "Stock/RSUs" income to the cent. The vest-day close does not.
3. **A grant is a cliff plus fixed 6.25% steps.**
   - A one-time special grant that vests over 2 years at 12.5% per quarter cannot be expressed.
4. **"Special" is not a grant kind.**
   - A special grant issued beside a focal grant was merged into the focal grant.
   - That loses its separate vest rounding: a grant made before a stock split vests in whole
     *pre-split* shares, each grant on its own.
5. **One row per focal year.**
   - `comp_events.focal_year` is unique, so an accelerated focal in December of the same calendar
     year as that year's standard focal cannot be recorded.
6. **The total-comp chart double-counts.**
   - A statement's "total unvested" already includes the new grants, and the chart adds them a
     second time.
7. **Nowhere to put what the statement says.**
   - Missing fields: the base effective date, the equity effective (grant) date, the conversion price,
     the stated total unvested value and its as-of date, the stated annual pay, pre-split share units,
     the award ID and the grant's target value.
   - So nothing can check the dashboard against the document.
8. **Payroll dates are synthetic.**
   - The withholding grid prices paychecks on dates spaced `ceil(i·365/P)` apart, so a raise
     effective on the 1st lands on the wrong check.
   - The Taxes salary chip offers *today's* profile for every year, past years included.
9. **The workbook importer overwrites.**
   - It (Settings → Data → Import workbook) upserts comp events by focal year.
   - It also writes a paycheck profile dated Jan 1 of the latest focal year. That is how production
     came to hold a profile whose date is wrong, and a re-import would overwrite corrected rows.
10. **Nothing prompts the follow-up work.**
    - After a raise the user must remember to add a paycheck profile, update ESPP eligible pay and
      update the tax inputs.

## 1. Employer rules this design encodes

These are verified against the documents and are company-wide, not personal:

| Rule | Encoded as |
|---|---|
| Quarterly vests fall on the 3rd Wednesday of the month, except December, which uses the **2nd** Wednesday. | `vest_grid_date()` (§2.1) |
| Taxable vest value = close of the **last trading day before** the vest date. | `prior_close()` (§2.5) |
| A grant made before a stock split vests in whole pre-split shares: tranches floor to multiples of the split factor. | `vest_quantum` = split factor (exists; now set by the form, §5) |
| Statement RSU count = `ceil(target value ÷ conversion price)`, in statement units. | RSU check (§4.3) |
| Statement "Annual pay" = new base + the focal grant's target value. Special grants are **excluded**. | `annual_pay` (§4.2) |
| Statement "Total unvested" (count and value), as of a date just after the grant, **includes** the new grants. | `tc_after`, unvested check (§4.2–4.3) |
| First vest = the first company vest date at least one cliff period after the grant date. That is 3 months for 6.25% or 12.5% quarterly grants and 12 months for a 25% one-year cliff. | First-vest suggestion (§5.3) |
| A special grant may vest on any schedule. One verified special grant vested over 4 years at 6.25%, another over 2 years at 12.5%. **Kind never implies a schedule.** | Vesting preset per grant (§3) |
| Broker schedules more than about 2 years out show placeholder dates (the 15th, sometimes a Saturday). They are not real dates. | Guide copy only |

## 2. Vesting engine (`backend/app/services/rsu_vesting.py`)

### 2.1 Grid date

```python
def vest_grid_date(year: int, month: int) -> date:
    """The company vest day of a month: the 3rd Wednesday, except December's 2nd."""
```

- `vest_dates()` uses it for every computed date. The first vest stays verbatim, as stored.
- `third_wednesday()` stays as a helper.
- The module docstring and every "3rd Wednesday" sentence in code, UI and guide name the months: "the 3rd
  Wednesday of March, June and September, and the 2nd Wednesday of December".

### 2.2 Step per grant

- New column `rsu_grants.step_pct`: `Numeric(7,4)`, NOT NULL, `server_default '0.0625'`, Python default
  `Decimal("0.0625")`. Tests build schemas with `create_all` and build ORM rows directly, so both
  defaults are needed.
- `vest_count(cliff_pct, step_pct=QUARTERLY_STEP)` returns `1 + (1 - cliff) / step`. It raises
  `ValueError(f"(1 - cliff_pct) must be a whole number of {pct}% steps")`.
  - `pct` is the step printed as a percentage with trailing zeros trimmed: 6.25, 12.5, 25.
  - So the existing 6.25% text and its pins stay byte-identical.
- `vest_shares(total, cliff_pct, quantum=1, step_pct=QUARTERLY_STEP)`: the cumulative share at
  vest *k* is `cliff + step·k`. Everything else (the floor to the quantum, the final true-up) is unchanged.
- `schedule(grant, exceptions=None)` reads `grant.step_pct`. Duck-typed test fakes (`SimpleNamespace`
  grants in the calendar generator tests, `test_rsu_vesting.Grant`) gain the attribute. The
  engine does not use `getattr` defaults.
- Presets the UI offers (the engine knows only numbers):

  | Preset | cliff_pct | step_pct | Vests |
  |---|---|---|---|
  | 4 years, quarterly | 0.0625 | 0.0625 | 16 |
  | 1-year cliff, then quarterly (4 years) | 0.25 | 0.0625 | 13 |
  | 2 years, quarterly | 0.125 | 0.125 | 8 |
  | Custom | any valid | any valid | — |

### 2.3 Zero-share tranches are not vests

- With a quantum above 1, a small grant floors some quarters to 0 shares.
  - Example: a 30-share grant with quantum 10 at 6.25% vests 10 every few quarters, not every quarter.
- `schedule()` **omits** zero-share tranches, so the vest table, calendar and withholding leg never
  show "0 sh" rows.
- `vest_count` still reports the number of grid dates, because it describes the grant's term. The
  grants table keeps showing it.

### 2.4 Vest-date exceptions (company-wide)

- New table `vest_date_exceptions`:

  | Column | Type |
  |---|---|
  | `id` | PK |
  | `scheduled_date` | Date, NOT NULL, unique |
  | `actual_date` | Date, NOT NULL |
  | `note` | String(200), nullable |

- **Meaning:** "the company vested on `actual_date` instead of the grid's `scheduled_date`". One row
  moves every grant's tranche on that date, because a company vest day is shared by all grants.
- `schedule(grant, exceptions: Mapping[date, date] | None = None)` maps each **computed** grid date
  (vest 2 onward) through `exceptions`. The stored first vest date is already exact, so it is never mapped.
- **Loader:** `async def load_vest_exceptions(db) -> dict[date, date]` in a new
  `backend/app/services/vest_exceptions.py`. Every caller of `schedule()` loads it once per request and
  passes it. There are seven call sites:

  | Caller | Uses `schedule()` in |
  |---|---|
  | `comp.py` | `_grant_out`, `vesting_schedule`, `_unvested_shares` |
  | `projection.py` | `_scheduled_vests` |
  | `taxes.py` | `withholding_estimate`'s vest block |
  | `calendar/generators/rsu.py` | `resolve` (its caller `_load_sources` loads the map) |
  | `portfolio.py` | the unvested-awards block |

  A helper that hides the load is not used: the read caches must see the table (next bullet), and an
  explicit argument keeps the pure module pure.
- **Caches:** `read_cache.WITHHOLDING_TABLES` and `PROJECTION_TABLES` gain `VestDateException`. The pin
  `test_projection_cache` `len(PROJECTION_TABLES) == 16` becomes 17.
- **Export, snapshot and undo:**
  - `snapshot.EXPORTED_TABLES` gains `vest_date_exceptions`. It has no foreign keys, so it goes right
    after `rsu_grants`.
  - The change log logs the table, and `test_changelog_pin` is updated.
  - Writes go through `ChangeBatch`, so Undo and the Activity card cover them.
- **Validation:**
  - `scheduled_date` must fall in a company vest month (March, June, September, December) and equal
    `vest_grid_date(its year, its month)`. Otherwise 422: "Scheduled date must be a company vest
    date — the 3rd Wednesday of March, June or September, or the 2nd Wednesday of December".
  - `actual_date` must differ from `scheduled_date` and lie within 45 days of it (422).
  - A duplicate `scheduled_date` is a 409.
- **Endpoints:**

  | Request | Body | Returns |
  |---|---|---|
  | `GET /comp/vest-date-exceptions` | — | list, ascending by `scheduled_date` |
  | `POST /comp/vest-date-exceptions` | `{scheduled_date, actual_date, note?}` | 201 |
  | `PATCH /comp/vest-date-exceptions/{id}` | — | — |
  | `DELETE /comp/vest-date-exceptions/{id}` | — | 204 + `X-Change-Batch` |

- **Calendar:** event keys and ICS UIDs follow the actual date. Production holds zero
  `calendar_event_overrides` (census 2026-12-06), so moving December dates orphans nothing and no key
  migration is needed.

### 2.5 Vest FMV = prior trading day's close

- **Helper** (pure, in `rsu_vesting.py`):

  ```python
  def prior_close(days: list[date], closes: list[Decimal], vest_date: date) -> tuple[date, Decimal] | None:
      """The last stored close strictly BEFORE vest_date (the employer's taxable FMV)."""
  ```

  It is a bisect over the same sorted bar lists `_close_on_or_before` already takes.
- **Every priced past vest uses it:**
  - `comp.vesting_schedule` (the vest rows, the day rows and the "vested this year" tile);
  - `taxes.withholding_estimate`'s past-vest leg.
- The "no stored price" warnings keep their wording.
- **Past/future split:** still `vest_date <= today`, i.e. vested. A vest dated today is now priced at
  yesterday's close, which is known.
- **Payload additions:**
  - `VestOut` gains `fmv_date: date | null`, the close the value used, so the UI can say "Dec 8 close".
  - `VestOut` and `VestDayOut` gain `moved_from: date | null` when an exception moved the date.
- Future vests are unchanged: valued at the latest quote, marked "est.".

## 3. Grants (`rsu_grants`)

- **`kind`** becomes `new_hire | refresh | special`. The column is `String(10)` with no CHECK, so it
  needs no DDL. The UI shows them as **New hire**, **Focal** and **Special**: the employer's statements
  call the yearly grant a focal grant, and *refresh* stays the stored value.
- **New columns:**

  | Column | Type |
  |---|---|
  | `step_pct` | §2.2 |
  | `grant_date` | Date, nullable: the equity effective date |
  | `grant_value` | `Numeric(14,2)`, nullable, ≥ 0: the statement's target value |
  | `award_id` | String(40), nullable, unique (Postgres allows many NULLs); a duplicate is a 409 |
  | `comp_event_id` | Integer, nullable, FK `comp_events.id` `ON DELETE SET NULL`, indexed |

- **New validation:**
  - `0 < step_pct <= 1`, and `(1 - cliff) / step` must be whole, at most 64 vests (422).
  - `grant_date <= first_vest_date` (422 "First vest must be on or after the grant date").
  - `comp_event_id` must exist (422).
  - `award_id` is trimmed; blank becomes null.
- **`RsuGrantOut`** gains the five columns plus:
  - `pending: bool`, true when `grant_date` is set and later than today. Pending grants still vest in
    the schedule, because the statement commits them.
  - `value_at_grant: string | null`: `grant_value`, or else `shares × grant_price`, at 2dp.
- **`RsuGrantCreate` and `RsuGrantUpdate`** gain the columns, with explicit-null clearing as today.
  `step_pct` defaults to `"0.0625"` on create.
- **Seed candidates**, re-keyed by review:
  - A review with `refresh_rsus` and `grant_price` but **no linked grant** offers one candidate:

    ```
    {comp_event_id, review_label, label: "<review label> grant", kind: "refresh",
     shares: refresh_rsus × split_factor, grant_price: grant_price ÷ split_factor (4dp),
     vest_quantum: split_factor, grant_date, grant_value: null,
     first_vest_date: suggestion (§5.3), or the June grid date of focal_year when grant_date is null}
    ```

  - The year-keyed version is removed. With repeatable focal years it is ambiguous.
- **Drift warnings** follow links only:
  - For each review with linked focal (non-special) grants, compare Σ linked focal shares with
    `refresh_rsus × split_factor`. Different →
    `"<review label>: its focal grants hold N shares; the statement lists M."`
  - Unlinked legacy grants raise nothing.

## 4. Comp reviews (`comp_events`)

### 4.1 Columns

| Column | Type | Note |
|---|---|---|
| `label` | String(60) NOT NULL unique | New. Migration backfills `"<focal_year> focal"`. The UI calls it **Name**. |
| `cycle` | String(12) NOT NULL `server_default 'standard'` | New: `standard \| accelerated \| off_cycle`. |
| `level` | String(60) nullable | New. Free text, e.g. "Engineer IV · IC4". |
| `focal_year` | int, **no longer unique** | Defaults to `base_effective_date.year` when omitted. 422 if both are missing. |
| `base_effective_date` | Date nullable | New. |
| `grant_date` | Date nullable | New: the equity effective date. |
| `current_base`, `new_base` | unchanged | |
| `unvested_rsus` | unchanged | **Statement units** (pre-split when `split_factor > 1`). |
| `unvested_value` | `Numeric(14,2)` nullable | New, **replaces `unvested_price`**. Migration: `round(unvested_rsus × unvested_price, 2)`. |
| `unvested_as_of` | Date nullable | New. |
| `refresh_rsus` | unchanged | Statement units: the focal grant's RSUs (specials excluded). |
| `grant_price` | unchanged | The statement's **conversion price**, statement units. |
| `split_factor` | Integer NOT NULL `server_default 1`, 1..1000 | New: "1 statement share = N shares today". |
| `stated_annual_pay` | `Numeric(14,2)` nullable | New. |
| `notes` | unchanged | |

- Ordering everywhere is `(base_effective_date NULLS LAST → focal_year, focal_year, id)`. In practice
  that is effective date, then year.
- A review stores **what the statement says**. Grants store **today's units**, because the engine
  vests grants.

### 4.2 Computed metrics (`comp_calc.metrics(event, linked_grants)`)

- **Grant values:** `value(g) = g.grant_value if not None else g.shares × g.grant_price`.
  - `focal_value` = Σ value over linked grants with kind ≠ `special`.
  - `special_value` = Σ over linked specials.
  - Legacy fallback: a review with no linked grant uses `refresh_rsus × grant_price` as `focal_value`,
    or null.
- **Equity:**
  - `equity_delta` = this review's new equity: `focal_value + special_value`, null only when both are null.
  - `unvested_equity` = `unvested_value`, **as stated** (it includes this review's grants).
  - `unvested_before` = `max(0, unvested_value − (equity_delta or 0))`, null when `unvested_value` is
    null. It is the equity already on the table before this review.
- **Annual pay:**
  - `annual_pay` = `(new_base ?? current_base) + (focal_value or 0)`.
  - `annual_pay_status` = `match` when `|annual_pay − stated_annual_pay| < 1`, else `differs`. Null
    when nothing is stated.
- **Total comp:**
  - `tc_before` = `current_base + (unvested_before or 0)`.
  - `tc_after` = `(new_base ?? current_base) + (unvested_value or 0)`.
  - **This removes the double count.**
- `base_delta`, `base_delta_pct` and `equity_delta_pct` keep their meaning. `equity_delta_pct` is now
  `equity_delta / unvested_before`.
- Money is 2dp and ratios 6dp; null-tolerance and the `PCT_MAX_ABS` guard are unchanged.

### 4.3 Checks against the statement

These are computed on every read of `GET /comp/events` and in the preview (§5.1).

- **RSU counts.**
  - For each linked grant with `grant_value`, and a review `grant_price`:
    `expected = ceil(grant_value ÷ grant_price) × split_factor`.
  - Result shape: `{grant_id, label, expected_shares, shares, status: match|differs}`.
  - Example: $50,000 at a $123.45 conversion price → `ceil(405.02)` = 406 RSUs.
- **Total unvested.** Requires `unvested_rsus` and `unvested_as_of`.
  - The dashboard figure is Σ, over the grants made by `unvested_as_of`, of shares whose vest date
    is after `unvested_as_of`. Exceptions apply.
  - A grant was made by `unvested_as_of` when `grant_date <= unvested_as_of`. A grant with no
    `grant_date` is placed by its first vest instead: no grant vests before it is made (§3 holds
    `grant_date <= first_vest_date`), so `first_vest_date <= unvested_as_of` counts it.
  - Result shape:

    ```
    {as_of, stated_shares: unvested_rsus × split_factor (int), dashboard_shares,
     difference: dashboard − stated, status: match|differs|incomplete,
     by_grant: [{grant_id, label, unvested_shares}], undated_grants: [label]}
    ```

  - `incomplete` when a grant lacks `grant_date` and first vests after `unvested_as_of`: it could
    have been made on either side of the day. Those grants are listed in `undated_grants` and left
    out of the sum; the fix is to add their dates. Example (invented): as of Mar 20, an undated
    grant that first vested the December before is counted; one first vesting in June is listed.
  - A stored grant the engine cannot schedule (a hand-edited row the writer would refuse) is listed
    the same way, as "<label> (cannot be scheduled)", rather than failing the read.
- **Annual pay:** `annual_pay_status` above.
- **Unvested value** is displayed as stated and never "checked". The employer prices the
  already-held portion at a price the documents do not always give.
- `CompEventOut` gains:
  - every new column;
  - the computed `unvested_before`, `annual_pay`, `annual_pay_status`, `rsu_checks` and `unvested_check`;
  - `grant_ids: number[]`, the linked grants.
- `unvested_price` leaves the API, so `CompEventCreate` and `CompEventUpdate` lose it.

### 4.4 Writes

- `POST`, `PATCH` and `DELETE /comp/events` keep their shape plus the new columns.
- **Collisions:** a `label` collision is a 409 "A review named … already exists". A `focal_year`
  collision is no longer an error.
- **Delete:** deleting a review leaves its grants (FK SET NULL). Undo restores the link, because the
  change log replays the grants' before-images in the same batch. The delete records the SET NULL
  updates as `record_update` on each linked grant before deleting.
- Batch labels say `the comp review "<label>"` instead of `the <year> comp event`.

## 5. Recording a statement in one step

### 5.1 `POST /comp/reviews/preview` (read-only)

Body: `ReviewIn` = the `CompEventCreate` fields plus `grants: ReviewGrantIn[]` (0–10):

```
ReviewGrantIn {
  label,
  kind = "refresh",
  shares,                      // statement units, >= 1
  grant_value?,
  first_vest_date?,            // null -> suggestion (§5.3)
  cliff_pct = 0.0625,
  step_pct = 0.0625,
  award_id?,
  notes?
}
```

**Conversion to stored grants** (shared by the preview and the create):

| Stored field | Value |
|---|---|
| `shares` | `shares × split_factor` |
| `grant_price` | review `grant_price ÷ split_factor` (4dp) |
| `vest_quantum` | `split_factor` |
| `grant_date` | review `grant_date` |
| `focal_year` | review `focal_year` |
| `comp_event_id` | the new review |

A review with grants requires both `grant_price` (the conversion price) and `grant_date`; otherwise 422.
That 422, like every other review-level validation error, is the same in both routes. Each grant row
goes through the grant writer's own validation (§3); a row it refuses does not fail the preview, which
lists it in `problems` instead (the form is mid-edit).

Response `ReviewPreviewOut`:

```
{
  review: { the CompEventOut computed fields, as if saved },
  grants: [{
    label, kind, shares, grant_price, vest_quantum,          // stored units
    first_vest_date, suggested_first_vest_date,
    expected_shares, shares_status,                          // today's units, like shares
    vest_count,
    vests: [{vest_date, shares}]
  }],                           // a refused row keeps its dates; its expected_shares and
                                // shares_status are null, vest_count 0 and vests []
  unvested_check,               // existing grants + the valid rows, as if saved
  problems: [string]            // what would block a save, in the order Save reports it
}
```

`problems` lists, in order:

1. each refused grant row, as the grant writer's sentence prefixed with the row's label ("Grant N",
   its position, when the label is blank), e.g. "FY31 grant: first_vest_date must be on or after
   grant_date" or "Grant 2: label must not be blank";
2. then each conflict: a taken review label, then per valid row a taken grant label or award ID,
   taken by a stored grant or by an earlier row of the same statement.

The preview never answers a refused row with a 422 or a conflict with a 409.

Pydantic shape errors are still 422.

### 5.2 `POST /comp/reviews` (the one-step write)

- Same body.
- Creates the review and its grants in **one** `ChangeBatch` labelled `comp review "<label>"`, so one
  Undo removes all of it.
- Returns 201 `{event: CompEventOut, grants: RsuGrantOut[]}` with `X-Change-Batch`.
- A refused grant row is a 422 with its sentence, checked before any conflict. Only a statement
  whose rows are all valid can be a 409, naming the first conflict. Either way the error is the
  preview's `problems[0]` (§5.1).

### 5.3 First-vest suggestion

```python
def suggest_first_vest(grant_date: date, cliff_pct: Decimal, step_pct: Decimal) -> date:
    """The first company vest date (Mar/Jun/Sep/Dec grid, §2.1) on or after
    grant_date + 3·(cliff_pct/step_pct) months (whole months; day clamped to month end)."""
```

Worked cases (invented dates, shape-faithful):

| Grant date | Cliff / step | Suggested first vest |
|---|---|---|
| Apr 9 | 6.25% / 6.25% | Sep 3rd Wed (Jun's grid date falls before Jul 9) |
| Mar 10 | 6.25% / 6.25% | Jun 3rd Wed |
| Dec 8 | 12.5% / 12.5% | Mar 3rd Wed |
| Sep 11 | 25% / 6.25% | the next Sep 3rd Wed |

The company months are `(3, 6, 9, 12)`, a module constant. The suggestion is a prefill only and the
stored date stays verbatim.

### 5.4 Follow-ups: `GET /comp/events/{id}/follow-ups`

```
{
  paycheck: null | {
    person_id, person_name, effective_date, annual_salary,
    exists: bool,              // a profile of that person already has this date AND salary
    existing_profile_id: int | null,
                               // that person's profile dated the raise day, whatever its
                               // salary; null when there is none (additive field)
    existing_salary: decimal | null,
                               // that profile's annual salary, which an update overwrites;
                               // null exactly when existing_profile_id is (additive field)
    body: { ...ProfileIn }     // the person's profile in force on the raise date (else their
                               // earliest), copied; effective_date and annual_salary
                               // replaced, notes cleared — ready for POST /paycheck/profiles
  },
  espp_periods: [{
    period_id, label, start_date, end_date,
    current_base, suggested_base, contribution_pct
  }],
  tax_year: int | null
}
```

- **Who `paycheck` is for:** the household's primary person (comp is household-level; the first earner
  is the review's subject). It is present when the review has `new_base` and `base_effective_date`
  and the person has at least one profile for `body` to copy.
- **Which paycheck action applies.** Profiles are unique on (person, effective date), so:
  - `exists` true: the profile is already there; nothing to do.
  - `existing_profile_id` set and `exists` false: a profile is dated the raise day with another
    salary, and POSTing `body` would be a 409. The UI offers "Update the <date> profile" instead:
    `PATCH /paycheck/profiles/{existing_profile_id}` with `{annual_salary}`.
  - `existing_profile_id` null: `POST /paycheck/profiles` with `body`.
- **Which `espp_periods` are offered:** periods whose `end_date >= max(today, base_effective_date)`
  and whose `suggested_base` differs from the stored base by at least $0.01.
- **How `suggested_base` is computed:** eligible pay over the window.
  - Sum, over the person's paydays in `[start_date, end_date]`, of `salary(payday) ÷ P`.
  - `salary(payday)` follows the stored profile timeline. On or after `base_effective_date` it is
    `new_base`, until a profile dated strictly after `base_effective_date` (a later raise) is in force
    on the payday: that profile's salary supersedes `new_base`. A profile dated the raise day itself is
    the raise (or a stale copy of it) and does not override `new_base`.
  - Before `base_effective_date`, `salary(payday)` is the annual salary of the person's profile in
    force on that payday, falling back to `current_base`.
  - Example (invented): profiles at 120,000 from Jan 1, 130,000 from Mar 1 and 144,000 from Dec 1. For
    the review raising to 130,000 from Mar 1, a Sep–Feb window's twelve paydays pay 130,000 through
    November and 144,000 from December: (6 × 130,000 + 6 × 144,000) ÷ 24 = 68,500.00, not the
    12 × 130,000 ÷ 24 = 65,000.00 that ignoring the later profile would suggest.
  - `P` is the pay cadence of the profile in force on `base_effective_date` (else the latest
    profile's, else 24).
  - **Paydays** with `P = 24` are the real semi-monthly paydays (`business_days.semi_monthly_paydays`).
  - Any other `P` prorates `salary × days ÷ 365` piecewise.
  - The sum is exact and then quantized to 2dp half-up.
- **`tax_year`:** `base_effective_date.year`. The UI links to Taxes → Inputs for that year. Tax inputs
  stay manual: a standing user rule, never auto-fed.
- **Applying:** the UI uses the existing logged endpoints (`POST /paycheck/profiles` with `body`,
  `PATCH /espp/periods/{id}` with the base), so validation, logging and Undo are theirs.

## 6. Payroll consistency (lane 2)

- **`withholding_calc.check_dates(year, periods)`:**
  - With `periods == 24` it returns the 24 real semi-monthly paydays (`semi_monthly_paydays(year, m)`
    for m = 1..12), the dates the pace strip and calendar already use.
  - Other cadences keep the synthetic grid.
  - `_salary_leg`'s rules are unchanged: the start fence `check_day <= starts → skip`, and pricing by
    the profile in force on the check day.
  - A raise effective on the 1st now prices that month's mid-month check at the new salary. Pinned
    by tests on a March and a December raise.
- **Taxes salary chip** (`taxes._profile_salaries`):
  - It reads the profile in force on `date(year, 12, 31)` for a past year, and on today otherwise.
  - A past year's chip then offers that year's salary, not today's.

## 7. Importer hardening (`backend/app/importer/apply.py`)

- **`apply_focal_history`** becomes **create-only**.
  - A sheet row whose `focal_year` already has any review is skipped.
  - The report lists the columns where the sheet and the dashboard's first review of that year differ:
    "Kept the dashboard's 2026 review; the sheet differs in New base, Refresh RSUs."
  - New rows get `label = "<year> focal"`; on a clash a numeric suffix is added.
  - `unvested_value = unvested_rsus × unvested_price` from the sheet's two columns.
  - The parser's "duplicate focal year" refusal stays, because the sheet has no label column.
- **`apply_paycheck`** creates the primary person's profile **only when that person has no profile at
  all**. Otherwise it skips: "Kept your paycheck profiles — add a new one dated when a raise took effect."
- **Settings confirm text:** "Import adds what's missing. It never overwrites comp reviews or paycheck
  profiles you already have — the report lists any differences."

## 8. Comp page (lane 3)

`src/pages/CompPage.tsx` keeps three views (Summary, Vesting, Manage) and its snapshot cache keys.

### 8.1 Manage: Comp reviews card (replaces "Focal history")

- **Header action:** **Record a comp review** (`id="comp-review-add"`). It opens the statement form
  (§8.2) in place.
- **Table:** one row per review, in order.

  | Column | Content |
  |---|---|
  | Review | Name, plus a cycle badge: Accelerated / Off-cycle |
  | Effective | Base effective date |
  | Base | current → new, with Δ% |
  | New equity | `equity_delta`, with a "+ special" suffix when any |
  | Annual pay | Value plus ✓ / △ |
  | Unvested (stated) | Shares (today's units), the value, and "as of" |
  | Check | ✓ when every check matches. △ names the first difference, e.g. "Δ 5 sh — see grants". "Add grant dates" for `incomplete`. "—" when nothing is stated. |

  The existing Entered / Computed / All column sets carry over: Entered = the statement fields,
  Computed = the metrics, All = both.
- **Row actions:**
  - **Edit** opens the same form in edit mode, without the grants section: `PATCH` of the review fields.
  - **Delete** acts at once, with Undo in the toast.
- **Expansion:** a row expands to show its linked grants and the per-grant unvested breakdown of the
  check.
- **Follow-ups strip** (`ReviewFollowUps`), shown under the table for the newest review and right
  after any save, from `GET /comp/events/{id}/follow-ups`:

  | Chip | Action |
  |---|---|
  | **Add paycheck profile** ($X from <date>), or ✓ "Paycheck profile in place — <name>: $X from <date>" when `exists` | POST, then a toast with Undo |
  | **Update the <date> profile** ($A → $X, from `existing_salary`), instead of Add, when `existing_profile_id` is set and `exists` is false | PATCH `{annual_salary}`, then a toast with Undo |
  | **Update ESPP eligible pay**, one chip per period: "<label>: $A → $B" | PATCH, then a toast with Undo |
  | **Review <year> tax inputs** | A link to `/taxes?view=inputs&year=<year>` (whatever route form the Taxes page already accepts) |

### 8.2 The statement form (`CompReviewForm`)

The fields follow the statement's reading order, so it copies top to bottom:

1. **Statement:** Name (placeholder "e.g. FY30 Focal"), Type (Standard focal / Accelerated focal /
   Off-cycle), Level (optional).
2. **Base salary:** Current base, New base, Effective.
3. **Equity:**
   - Grant date (helper text: "the equity effective date");
   - Conversion price;
   - Share units: "Today's shares", or "Pre-split — 1 statement share = [N] today".
4. **Grants**, repeatable rows (Add grant / Remove). Each row:
   - Name, Kind (Focal / Special / New hire), RSUs, Target value;
   - Vesting (the §2.2 presets, plus Custom with cliff % and step %);
   - First vest (prefilled from the suggestion and marked "suggested" until edited);
   - Award ID (optional; "add when it appears at your broker").
5. **Statement totals:** Annual pay, Total unvested RSUs, Total unvested value, As of.
6. **Checks**, live from `/comp/reviews/preview`, debounced 400 ms, the last response winning:
   - RSUs per grant: `ceil($value ÷ $price) = N ✓`;
   - Annual pay: base + focal grants = $X ✓;
   - Unvested: "dashboard N sh on <date> ✓", or "Δ n sh" with the per-grant breakdown;
   - plus the blocking `problems`.
   - ✓ is never colour-only: the text says "matches" or "differs by".
7. **Notes.**

- **Buttons:** **Save review** (disabled while problems exist) and Cancel.
- **On save:** a toast "Saved <name> — N grants" with **Undo**, then the follow-ups strip.

### 8.3 RSU grants card

- **Kind** select: New hire / Focal / Special.
- **Vesting** preset select replaces "cliff by kind". The kind no longer sets the cliff; the preset or
  Custom does.
- **New fields:**
  - Grant date and Target value;
  - Award ID;
  - Review: a select of reviews, or "None".
- **Badges:**
  - **Pending** while `pending`.
  - **Add award ID** when the award ID is missing and the grant date has passed. It names what to
    copy from the broker.
- **Seed chips** come from the re-keyed candidates (§3) and prefill the form, including the review link.

### 8.4 Vest-date exceptions card (Manage)

- A small table (Scheduled · Actual · Note) and an add form: Scheduled date, Actual date, Note.
- Delete acts at once, with Undo.
- Empty state: "None — every vest follows the company grid: the 3rd Wednesday of March, June and September, and the 2nd Wednesday of December."

### 8.5 Vesting view and Summary chart

- **Schedule hint:** "Every vest from your grants — the 3rd Wednesday of March, June and September, and
  the 2nd Wednesday of December. Past vests at the prior trading day's close (the taxable value),
  future vests at <quote> …"
- **Moved dates:** a day row moved by an exception shows "moved from <date>".
- **Past tranches:** the FMV cell's title reads "<fmv_date> close".
- **TC chart** (`compChartOptions`):
  - The x-axis is one category per review, labelled by the effective date ("Mar 2026"), falling back
    to the focal year. The tooltip title is the review name.
  - `TC_LABELS[1]` becomes **"Unvested equity (as stated)"**.
  - The stack is `tc_after − base`, which now equals the stated unvested value. The double count is gone.
  - The CSV header follows.

## 9. Guide, copy, assistant (end of lane 3)

- **`routines.tsx`:** a new routine, **After a comp review**:
  1. Comp → Manage → **Record a comp review**; copy the statement top to bottom.
  2. Read the checks; a △ usually means a missing pre-split factor or grant date.
  3. Press **Save review**.
  4. Press the follow-up chips: paycheck profile and ESPP eligible pay.
  5. Open Taxes → Inputs for the year: salary, pay periods left, checkpoint.
  6. When the grants appear at the broker, add each **Award ID** and compare the vest dates. If the
     broker shows a different real date, add a **vest-date exception**. Dates far out at the broker
     are placeholders.
- **`pages-income.tsx` (Comp tasks):**
  - Replace "Record a focal year" with "Record a comp review".
  - Rewrite the grant-kind sentences: Kind no longer sets the cliff; **Vesting** does. Special grants
    exist.
  - Remove "One row per focal year".
  - Update the drift note to say "its review".
  - Add the exceptions task.
  - Update the schedule sentence: 2nd Wednesday in December, prior-day close.
- **`reference.tsx`:**
  - Add glossary entries: **Comp review**, **Conversion price**, **Pre-split shares**,
    **Vest-date exception**, **Vest value (FMV)**.
  - Update **Focal year**: no longer a key; reviews may share it.
- **`dataSources.tsx`:** the Focal History sheet's note says import creates missing reviews only.
- **Guide ids:** `guideContent.test.ts`'s required ids swap `comp-focal-add` → `comp-review-add`. Every
  bolded **Label** must exist in the UI.
- **`SettingsPage`:** the import confirm text from §7.
- **Assistant:** `_comp` already passes `focal_events`, which now carry the checks. It also gains
  `drift_warnings`, so "is my comp data consistent?" has an answer. The samples are unchanged.

## 10. Migration

One revision. File `backend/alembic/versions/20261206_0100_f12026120601_comp_review_statements.py`,
`revision = "f12026120601"`, `down_revision = "f12026092901"` (the single head on 2026-12-06).

**upgrade:**

1. `comp_events`:
   - add `label` (nullable), `UPDATE comp_events SET label = focal_year || ' focal'`, set NOT NULL,
     create `uq_comp_events_label`;
   - drop `uq_comp_events_focal_year`;
   - add `cycle` (NOT NULL, server_default `'standard'`), `level`, `base_effective_date`, `grant_date`,
     `unvested_value`, `unvested_as_of`, `stated_annual_pay`, `split_factor` (NOT NULL,
     server_default `1`);
   - backfill `unvested_value = round(unvested_rsus * unvested_price, 2)` where both are present;
   - drop `unvested_price`.
2. `rsu_grants`: add `step_pct` (NOT NULL, server_default `'0.0625'`), `grant_date`, `grant_value`,
   `award_id` + `uq_rsu_grants_award_id`, and `comp_event_id` + FK (`ON DELETE SET NULL`) + index.
3. Create `vest_date_exceptions`.

**downgrade:** the reverse.

- `unvested_price = unvested_value / unvested_rsus` (4dp), where `unvested_rsus > 0`.
- Re-creating `uq_comp_events_focal_year` **fails if two reviews share a year**. This is documented
  in the docstring, the same posture as earlier one-way-in-practice migrations.

**Production:** the backend runs `alembic upgrade head` at boot. Take a backup snapshot right after
deploying: restore requires matching heads.

## 11. Lanes

| Lane | Worktree / branch | Scope | Depends on |
|---|---|---|---|
| 1 | `comp-backend` | §2, §3, §4, §5, §7, §10 + every consumer thread (§2.4) | — |
| 2 | `comp-payroll` | §6 | — (touches `taxes.py` hunks far from lane 1's) |
| 3 | `comp-ui` | §8, §9 against the §3–§5 contract | the contract (spec), not lane 1's code |

- **Implementers** run on Opus (user mandate). Each lane is reviewed before merge.
- **Merge order:** 1 → 2 → 3. Then the full gates on main:
  - backend `pytest -n 4`, ruff, `alembic check`;
  - vitest, `tsc -p … --noEmit`, lint, build.
- Worktree `node_modules` must be a PowerShell **junction**. Lane vite runs from its own worktree with
  a private `cacheDir`. Type-check with `tsc -p … --noEmit`, not `tsc -b`.

## 12. Verification (integration, before deploy)

On a **local copy of production**:

- a read-only `pg_dump` over ssh, restored into a scratch database; the dump stays in the scratchpad;
- migrate, start the merged backend against it, and run the correction script (§13) through the API.

Then assert:

1. **Statements.** All four statements reconcile ✓: RSU counts, annual pay and unvested shares at each
   as-of date.
2. **Broker schedule.** Every listed future vest matches the dashboard's date and per-grant shares,
   through the last real (non-placeholder) date.
3. **W-2 income.** 2024 and 2025 W-2 RSU income is reproduced to the cent from the vests and
   prior-day closes.
4. **Withholding.** The 2026 RSU income equals the estimate inputs. The salary leg prices the Mar and
   Dec raise checks correctly.
5. **Follow-ups.** They suggest the ESPP bases worked out by hand.
6. **Browser smoke** of Comp (all three views, the form, the checks, the follow-ups), Paycheck, Taxes,
   Calendar (December), Projection, Portfolio allocation and ESPP, in both themes. Zero console errors.

## 13. Production rollout

1. Take a fresh encrypted backup on the host (the lifecycle CLI), and confirm it verifies.
2. Push main; on the host run `git pull && docker compose -f docker-compose.prod.yml up -d --build`.
3. Confirm the alembic head is `f12026120601` and `/health` is OK. Take a snapshot right after the deploy.
4. Apply the corrections with the scratchpad script, through the API, with a short-lived token minted
   inside the backend container:
   - **Reviews:** relabel and complete the four statements' reviews (adding the newest), with links.
   - **Grants:** split the merged focal + special grant into two quantum-correct grants; add the newest
     review's two grants as pending; add grant dates, values and award IDs.
   - **Paycheck profiles:** a Jan 1 profile at the prior salary, the raise profile re-dated to its real
     effective date, and the newest raise.
   - **ESPP:** two open periods' eligible pay.
   - **2026 tax inputs:** checkpoint, salary, pay periods left, RSU income.

   Every write is a logged batch with Undo. The figures live in the script and the batch memory, never
   in the repo.
5. Re-run the census and the §12 checks against production GETs.

## 14. Out of scope and follow-ups

- **ESPP policy conformance review.** Queued by the user for right after this batch; it has its own spec.
- **The newest grants.** They appear at the broker on their grant date. The user confirms the award IDs
  and vest quantities then; the form's **Add award ID** badge prompts it.
- **Cash bonuses and sign-on payments.** None of the statements carries them.
- **Per-person comp.** It stays household-level.
- **A broker CSV import of vest records.**
- **Privacy:** older committed docs in this public repo contain real salary figures. Flagged to the
  user; not rewritten here, because rewriting history is destructive and is the user's call.
