# Filing-status comparison — design

Date: 2026-12-07. Status: design approved in conversation on 2026-12-07; this document is the written spec.

## 1. Summary

The Taxes page gets a **Filing status** view. For the selected tax year it computes the household's
total tax three ways from the same Inputs and Tax tables the Summary uses:

- **Married filing jointly (MFJ)** — one joint return;
- **Married filing separately (MFS)** — one return per spouse, under the MFS rules;
- **If unmarried: two Single returns** — a reference column, never recommended on a married year.

The cheapest status the household can legally use for that year is highlighted as the recommendation,
with a one-click way to switch the year to it. What-if stays, moved to the last tab.

Three supporting changes make the comparison possible and correct:

1. The three figures that depend on filing status — the federal standard deduction, the state standard
   deduction and the state exemption credits — move out of Inputs into Tax tables, stored per
   (year, filing status).
2. The marriage date (Settings → Household) decides which statuses a year can use.
3. The SALT cap follows its statutory inflation steps from 2026.

## 2. Decisions

Approved on 2026-12-07:

1. **Tabs:** Summary · Filing status · Inputs · Tax tables · What-if. What-if is unchanged apart from its
   position, and every link into it keeps working (ESPP "Model sale →", the Portfolio sale link, the
   assistant's "Open in what-if" links, the Guide).
2. **Single on a married year is a reference only** ("If unmarried: two Single returns"), never
   recommended. On a year the household was not married on Dec 31, Single is the only status.
3. **Separate returns put every household line on the primary's return** (v1). Household lines are the
   inputs not tied to a person: investments, itemized deductions, 1099 income, capital-loss deductions.
4. **The three figures move to Tax tables**, one set per (year, status).
5. **The server computes everything.** The browser shows the server's numbers and composes sentences
   from them; it owns no tax rule.
6. **An exact tie recommends MFJ.**
7. **The year's own Summary numbers do not change**, with one carve-out: §7.3's SALT fixes legitimately
   move a Summary whose SALT cap binds. From 2026 on, the yearly steps move it where the SALT exceeds
   either the old cap (40,000) or the new one, or where the MAGI passes EITHER the old 500,000 threshold
   or the new one, each figure halved on an MFS return. On a year stored MFS, from 2025 on, the
   statute's order also moves it where the MAGI passes the halved threshold. A year filed MFS still
   shows only the primary's return there; the Filing status view is where both separate returns appear.
   The Summary view gains only a note and a link (§13).
8. **Legal statuses only, when the marriage date is known:** the status menu and the year PATCH refuse a
   status the household could not use that year. A new year for a married household starts as MFJ.
9. **SALT cap indexing** is fixed as part of this work (the MFS column depends on it).

## 3. Background

### 3.1 Tax rules this design relies on

- **Marital status on Dec 31 decides the status for the whole year** (IRS Pub 501). Married then: MFJ or
  MFS. Not married: Single (head of household is not modeled by this app).
- **MFS deduction coupling:** if one spouse itemizes, the other must itemize too, even with nothing to
  itemize.
- **MFS per-return figures:** the federal 37% threshold, the capital-gains 20% threshold, the Additional
  Medicare threshold, the NIIT threshold, the SALT cap / phase-down threshold / floor and the
  capital-loss limit are each half the joint figure, give or take the IRS's rounding: the capital-gains
  threshold is published on its own and has sat $25 under half (2024: $291,850; 2025: $300,000). Every
  other MFS bracket equals Single's. The federal
  and California standard deductions and the California exemption credit for MFS equal Single's; MFJ's
  are double Single's.
- **Why MFJ almost always wins:** MFS brackets are exactly half of MFJ's, so splitting a couple's income
  across two half-width schedules can never cost less on the brackets alone. MFS can only come out ahead
  through threshold effects (NIIT when the lower earner holds the investment income; the SALT
  phase-down) or through things this app does not model: medical costs above 7.5% of AGI,
  income-driven student-loan repayment, keeping tax liabilities separate.
- **California is a community-property state.** On separate returns, income earned during the marriage
  is split 50/50 between the spouses (Form 8958). Not modeled here. The split moves the MFS total toward
  MFJ's; on brackets alone it cannot carry MFS below MFJ, but it can move threshold effects, which is
  why an MFS recommendation carries a "confirm with a preparer" line (§12.2).
- **California generally requires the same status as the federal return.** The app models one status
  per year for both.

### 3.2 What the code does today

- `_return_people` (`backend/app/api/taxes.py`) returns everyone on the roster for MFJ and only the
  primary for Single and MFS. The engine feed, the Inputs columns, the preview, the Tax tables per-person
  strip, the status options and the Overview all read it. So today's MFS path computes the primary's
  return alone and drops the spouse's rows entirely.
- The three figures are household `TaxInput` rows (`tax_keys.TAX_INPUT_DEFINITIONS`, sort orders 80, 150,
  160). The engine reads them as `values["standard_deduction"]`, `values["state_standard_deduction"]`
  and `values["state_exemption_credits"]`. Inputs offers last year's value as a "last year's" chip
  (`CARRY_FORWARD_KEYS`, `_carried_forward`). Because they are stored once per year, a year can hold only
  one status' figures.
- Social Security and disability tables are stored per status **and** per person (the 2026-09-11
  per-worker tables). A household's Single default can be one earner's employer Voluntary Plan schedule
  while its MFJ default is the statutory one, with the Voluntary Plan stored against that earner.
- The Tax tables editor shows the Single tab, the year's own status tab and any status that already has
  rows, so a married year filed MFJ has no MFS tab until MFS rows exist. The clone helper copies a
  year's Single rows (person rows included) into another status and returns review flags.
- `salt_cap` uses a 40,000 cap and a 500,000 phase-down threshold for every year from 2025.
- New years are auto-created as Single (`_ensure_year`, the `tax_years.filing_status` default).

## 4. Who was married at year-end

One helper, used everywhere the answer matters:

```
married_at_year_end(year, marriage_date, filing_status) -> (married: bool, basis: "marriage_date" | "filing_status")
```

- Marriage date set: married when `marriage_date <= Dec 31 of year`; basis `marriage_date`.
- No marriage date: married when the year's status is MFJ or MFS; basis `filing_status`. This keeps
  today's behavior for households that never entered a date.

The marriage date comes from `household._read_marriage_date` (it already degrades a malformed setting to
`None`). Callers: the comparison, the status options, the year PATCH, `_ensure_year`, the Inputs
columns, the preview columns and the Tax tables tabs.

## 5. Statuses a year can use

| Household on Dec 31 of the year | Available | Unavailable, with reason |
|---|---|---|
| Married (by marriage date) | MFJ, MFS | Single: "Single isn't available for {year}: you were married on Dec 31 (marriage date {date})." |
| Not married (marriage date after the year) | Single | MFJ / MFS: "{Status} isn't available for {year}: your marriage date, {date}, is after this year ended." |
| No marriage date | all three | — |

- `GET /taxes/years/{year}/status-options`: each option gains `available: bool` and
  `unavailable_reason: str | null`; the payload gains `married_at_year_end: bool` and
  `married_basis`.
- **FilingStatusMenu** renders an unavailable status as a disabled radio with its reason beneath. If the
  year's *current* status is unavailable (stored before the marriage date was entered or changed), the
  dialog shows that reason as a warning line.
- **`PATCH /taxes/years/{year}`** refuses an unavailable status with 422 and the same sentence. No GET
  ever rejects stored data that breaks the rule; it renders and warns.
- **`_ensure_year`** creates a new year as MFJ when the marriage date says the household was married on
  its Dec 31, otherwise Single. The **importer** keeps creating years as Single: the workbook is a single
  filer's sheet and only ever writes Single data.

## 6. Data model

### 6.1 New table `tax_status_figures`

| Column | Type | Notes |
|---|---|---|
| `id` | integer PK | |
| `year` | int FK → `tax_years.year`, `ON DELETE CASCADE` | deleting a year removes its figures, like inputs and brackets |
| `filing_status` | `String(20)` | one of `FILING_STATUSES` |
| `key` | `String` | one of `STATUS_FIGURE_KEYS` |
| `value` | `Numeric(14,4)` | the `tax_inputs` scale |

Unique on (`year`, `filing_status`, `key`). Model `TaxStatusFigure` beside `TaxBracket` in
`backend/app/models/taxes.py`.

`tax_keys.STATUS_FIGURE_KEYS` lists the three keys with their labels: `standard_deduction` "Standard
deduction", `state_standard_deduction` "State standard deduction", `state_exemption_credits` "State
exemption credits". The keys keep their names, so the engine's input dict and every reader downstream of
it are unchanged.

### 6.2 Migration

**Upgrade:**

1. Create the table.
2. For each `tax_inputs` row whose key is one of the three, insert (`year`, that year's
   `tax_years.filing_status`, `key`, `value`). The API and the importer only ever write these keys with
   `person_id` NULL. If a person-scoped row of these keys exists anyway, the migration stops with an
   error naming the rows, so nothing is silently dropped.
3. Delete those `tax_inputs` rows, then the three `tax_input_definitions` rows (`tax_inputs.key`
   references the definitions, so the inputs go first).

**Downgrade:** re-create the three definitions (original labels, section `deductions`, sort orders
80/150/160, `is_derived` false, `is_per_person` false). Copy each year's figures **for that year's own
status** back to household inputs, then drop the table. Figures stored under other statuses are lost;
the downgrade logs how many. This is the documented-lossy posture earlier migrations took.

**Seed:** the three entries leave `TAX_INPUT_DEFINITIONS`. The seed is insert-only, so they do not come
back on boot.

### 6.3 Export and restore

Add `(TaxStatusFigure, "tax_status_figures")` to `snapshot.EXPORTED_TABLES` after `tax_years`, which it
references, and update the pinned table list in `test_export_api`. Restore already requires an identical
table set and alembic head, so pre-migration backups restore only into a pre-migration app, as with
every earlier migration.

## 7. Engine (`backend/app/services/tax_service.py`)

1. **Deduction option.** `compute_breakdown` gains a keyword `deduction` with values `best` (the
   default), `standard` and `itemized`. `best` is today's `max(standard, itemized)`; the other two force
   that figure. §199A is still added on top in every mode. The default path is byte-identical, so no
   golden moves.
2. **Which deduction was taken.** `TaxBreakdown` gains `deduction_method` (`standard` | `itemized`) and
   `deduction_amount` (the chosen figure, before §199A), both with defaults. Under `best`, `itemized` is
   reported only when itemized exceeds standard; a tie reads `standard`, as `max` does. Tests that
   compare whole `TaxBreakdown` objects must include the new fields.
3. **SALT cap steps** (the 2025 reconciliation act's SALT amendment):
   - through 2024: 10,000 cap, no phase-down (unchanged);
   - 2025: 40,000 cap, phase-down above 500,000 MAGI;
   - 2026: 40,400 and 505,000;
   - 2027–2029: each 101% of the previous year's figures, unrounded, until the IRS publishes the
     figures (then the published ones replace the computed ones);
   - 2030 on: 10,000 cap, no phase-down.

   The 30% phase-down rate and the 10,000 floor stay. MFS follows the statute's order (IRC
   §164(b)(6)(B) and (7)(B), as the IRS 2025 Schedule A SALT worksheet applies them): the threshold is
   halved, the **full** cap is phased down over it and floored at 10,000, and only the result is halved.
   The engine used to halve the cap and the floor first, which shed the cap twice as fast as the law.
4. Nothing else in the engine changes. The NIIT thresholds per status and the halved MFS capital-loss
   limit already exist.

## 8. Engine feed (`backend/app/api/taxes.py`)

1. `_engine_feed` loads the year's figures **for the year's own status**, and `_engine_feed_from_rows`
   takes them as a new `figures` argument. They are merged into the household dict **before**
   `_assemble_inputs`, exactly where the three household rows used to sit, so `feed.inputs` stays
   identical to its pre-migration value for every stored year. That holds the Summary, the trend feed,
   the What-if baseline, the Overview and the money flow steady.
2. `EngineFeed` gains a `figures` field, so callers that re-assemble a feed over overlaid rows (the
   withholding card) pass the same figures through.
3. Only stored figures are merged. A missing figure stays absent, so the engine's missing-input handling
   and `DEDUCTION_MISSING_WARNING` behave as before.
4. **What-if:** baseline and scenario numbers are unchanged. Its override vocabulary is the input
   definitions, so the three keys are no longer overridable; an old URL that overrides one gets the
   existing unknown-key 422.

## 9. Inputs

- **Columns.** The Inputs payload and the preview list **everyone on the roster when the household was
  married at year-end**, otherwise the primary alone. Until now they followed `_return_people`. MFJ years
  look the same; MFS years gain the spouse's column, so the comparison's joint and separate columns can
  be filled from the page; unmarried years look the same. The engine feed behind the Summary keeps
  `_return_people`.
- **Deductions section.** The three rows disappear. In their place goes one line: "Standard deductions
  and exemption credits depend on filing status. Set them in Tax tables." It links to the year's own
  status tab.
- `CARRY_FORWARD_KEYS` and `_carried_forward` leave the Inputs payload; the chip moves to Tax tables
  (§10.2).

## 10. Tax tables

### 10.1 Tabs

Single, the year's status, every status with rows, and **both MFJ and MFS whenever the household was
married at year-end**. `BracketsOut` gains `married_at_year_end: bool` so the editor needs no second
request.

### 10.2 "Deductions & credits" card

At the top of every status tab:

- Three money fields: Standard deduction, State standard deduction, State exemption credits, each
  showing the stored value for (year, this status).
- An empty field shows a "last year's $X" chip when the previous year holds that figure **for the same
  status**. Pressing the chip fills the field; it is never applied without a press.
- Save writes the three through the new PUT. It is change-logged, so a save offers Undo, as the
  figures did when they were inputs.
- `BracketsOut` gains `figures: [{key, label, value | null, last_year | null}]`, in
  `STATUS_FIGURE_KEYS` order.

**New endpoint:** `PUT /taxes/years/{year}/figures`, body `{filing_status, figures: {key: value | null}}`.

- `null` deletes the figure.
- An unknown key, a negative value, or a value outside the money bound returns 422; values are quantized
  to 4 decimal places, like inputs.
- The year is auto-created through `_ensure_year`, like the other PUTs.
- The response is `BracketsOut` for that status, with the change batch id in `X-Change-Batch`.
- Re-import posture: a Single figure of an imported year is sheet-owned, so the next import overwrites
  it (§13).

### 10.3 Clone

`POST /taxes/years/{year}/clone-brackets-from/{source_year}?target_status=…` also copies the source
year's **Single** figures into the target status **when the target has no figures at all for that
year**. A partial set is left alone, and existing figures are never overwritten.

`review_flags` gains `figures: "verbatim_ok" | "review"`:

- `verbatim_ok` only when cloning a year's own Single figures into MFS, because MFS figures equal
  Single's.
- `review` otherwise:
  - into MFJ: joint figures are normally twice Single's;
  - from another year: the figures belong to that year.

The editor shows a one-line hint beside the figures card while the flag stands, as it does for the
jurisdiction flags.

## 11. The comparison (backend)

### 11.1 Endpoint

`GET /taxes/years/{year}/filing-comparison` returns `FilingComparisonOut`. An unknown year is a 404,
like the Summary. Stored data never causes a 409 or 422: anything missing is reported per scenario.

The pure computation lives in a new module, `backend/app/services/filing_comparison.py`. The endpoint in
`api/taxes.py` loads rows, tables, figures, roster and marriage date, and hands them to the module
through the existing `_input_views` / `_assemble_earners` assembly. Keeping the module pure keeps the
3,100-line router from growing a second engine and makes the rules testable without a database.

### 11.2 Scenarios

Married at year-end: `[MFJ (option), MFS (option), Single (reference)]`. Otherwise: `[Single (option)]`.

**Tables per scenario.**

- Each scenario walks **its own status'** federal, state, capital-gains and Medicare tables. These are
  the status-sensitive four, the router's existing `REVIEW_JURISDICTIONS`.
- Each scenario uses its own status' figures.
- **Social Security and disability** (defaults and per-person tables) come from the **year's own
  status** in every scenario. Payroll taxes do not depend on filing status, so they match across columns
  and every difference is a filing-status effect. This also keeps a spouse from inheriting the other
  earner's Voluntary Plan schedule out of the Single tables.
- The Additional Medicare tier uses each scenario's own threshold: the scenario's Medicare table, walked
  over each return's combined wages, as the engine already does.

**MFJ.** One joint return covering the whole roster, assembled exactly as the Summary feed assembles an
MFJ year. When the year is MFJ, this column equals the Summary to the cent, except when the Summary's
state line is negative (the floor below).

**Separate returns.** These are MFS, and the Single reference on a married year.

- One return per roster person, primary first.
- The primary's return carries every household row, plus every per-person row stored with no person
  (the pre-household spelling of "the primary's").
- Each return is assembled through the same `_input_views` / `_assemble_earners` chain over its one
  column. A return with its own per-worker table gets a bundle carrying that table.
- With more than two people on the roster, each non-primary person gets their own return. The MFJ
  column already assumes the roster is the couple.
- Every return but the primary's runs with the household's stored keys at zero beneath its own rows and
  figures: those lines ride on the primary's return by design, so the engine's "missing inputs" warning
  names only that person's own gaps. No figure changes, since the engine already reads an absent key as 0.

**MFS rules.**

- *Deduction coupling:* compute every return with `deduction=standard` and again with
  `deduction=itemized`, sum each set, and keep the cheaper set. A tie keeps standard. The scenario
  reports `deduction_rule: both_standard | both_itemized`.
- *Capital loss:* a stored loss beyond the MFS per-return limit (−1,500, the engine's halved
  `CAPITAL_LOSS_LIMIT`) is clamped to it on the primary's return for this scenario. When the clamp
  changes the value, the scenario says so in a note. A positive stored value (a sign mistake the engine
  already warns about) is left as it is.

**Single reference.** Each return takes `deduction=best`, and the capital-loss limit is the Single one,
so no clamp.

**Unmarried year.** The one Single scenario is the primary's return, the same return the Summary
computes for a Single year. It equals the Summary to the cent, except when the Summary's state line is
negative (the floor below).

**The state line's floor, in every column.** The comparison floors each return's state line at zero in
every column: the state exemption credits are nonrefundable (Form 540: "If less than zero, enter -0-").
The unusable credit goes back onto that return's total, the engine's negative-state warning is dropped,
and the column carries a note naming the return: "State exemption credits limited to the state tax on
{name}’s separate return." on an MFS return, "… on {name}’s return." on a Single return (the
reference's, and an unmarried year's), and "… on the joint return." on MFJ ("your" in place of
"{name}’s" on a database with no roster). The floor applies inside each run, so the MFS coupling
compares floored sums. The engine and the Summary keep the unfloored line (the money flow depends on
it), so on an MFJ or Single year the year's own column equals its Summary EXCEPT when the Summary's
state line is negative. (An MFS year's column doesn't in general equal its Summary, which files the
primary's return alone, with neither the deduction coupling nor the capital-loss clamp.)

### 11.3 Readiness

- `tables_missing`: which of the scenario's four status tables are absent. Any missing means the scenario
  is **not computable**: no totals.
- `figures_missing`: which of the three figures have no stored row for that (year, status). A stored zero
  counts as present. If any is missing, the scenario still computes (totals are shown, flagged) but is
  **not comparable**: a missing standard deduction would inflate that column and skew the
  recommendation.
- `payroll_tables_missing` (top level): which Social Security or disability DEFAULT tables the year's own
  status lacks; it is judged on those defaults alone. Every scenario walks the year status' payroll, so
  the line is the same in every column, and zero only for anyone without their own table under that
  status (a person with one still walks it), so the differences between columns hold. The response says
  so.

### 11.4 Recommendation

- **Married year:** MFJ and MFS must both be comparable. The lower total wins; an exact tie (to the cent)
  goes to MFJ. Otherwise `recommended` is `null`, and the view says what is missing.
- **Unmarried year:** `recommended` is `single`, the only legal status.
- Each scenario's `difference` is its total minus the recommended total. It is `null` when there is no
  recommendation or the scenario is not computable. The reference column can be negative (a marriage
  penalty); it is still never recommended.

### 11.5 Response

```
FilingComparisonOut
  year: int
  filing_status: str                       # the year's own STORED status: a plain str, as on the
                                           # Summary, so a stored status outside the three never
                                           # 500s the GET
  married_at_year_end: bool
  married_basis: "marriage_date" | "filing_status"
  marriage_date: date | null
  recommended: FilingStatus | null
  payroll_tables_missing: str[]
  scenarios: ScenarioOut[]                 # order as in §11.2

ScenarioOut
  filing_status: FilingStatus              # stays the three-value Literal: the columns are the
                                           # comparison's own
  label: str                               # FILING_STATUS_LABELS; the reference is labelled by the client
  role: "option" | "reference"
  is_current: bool                         # the year's own status
  tables_missing: str[]
  figures_missing: str[]
  computable: bool
  comparable: bool
  total_tax: Decimal | null                # 2dp
  difference: Decimal | null               # 2dp
  lines: LinesOut | null                   # summed over the returns
  deduction_rule: "each_best" | "both_standard" | "both_itemized"
  returns: ReturnOut[]                     # one for MFJ and for an unmarried Single; one per person otherwise
  notes: str[]                             # the comparison's own rules, per return they touched:
                                           # the MFS capital-loss clamp, the state-credit floor
  warnings: str[]                          # engine warnings, de-duplicated across returns

ReturnOut
  person_id: int | null
  name: str | null
  total_tax: Decimal
  lines: LinesOut
  agi: Decimal
  deduction_method: "standard" | "itemized"
  deduction_amount: Decimal

LinesOut: federal, capital_gains, niit, state, medicare, social_security, disability   # each Decimal, 2dp
```

Money is quantized with the router's plain `_money`, as the Summary is. One request costs up to seven
engine runs for a couple (MFJ 1, MFS 4, Single 2): 1 + 3·max(n, 1) on a married year with a roster of
n, since a year with no roster still files one return per column, and one on an unmarried year. The
route runs six statements: the year (read once), the marriage date, the roster, the rows, every status'
tables and every status' figures. `compute_breakdown` is pure, so this is milliseconds.

## 12. The Filing status view (frontend)

A new component, `src/components/taxes/FilingStatusPanel.tsx`, in a `LocalSectionPanel` with section
id `filing` (`/taxes?section=filing`). It sits second in `PAGE_SECTIONS`; What-if moves to last. The
legacy resolver is unchanged, so `?whatif=`, `?whatif-lot=`, `?sale_ticker=` and `?espp_lot=` still open
What-if.

The page fetches the comparison for the selected year next to the Summary, shares it with the Summary
note (§13), and refetches it after any save on the page that can move it: inputs, brackets, figures,
filing status. The marriage date is edited in Settings, and returning to Taxes remounts the page, which
fetches afresh.

### 12.1 Headline

One sentence, composed from the response:

- MFJ recommended: "File jointly for {year}: {difference} less than filing separately."
- MFS recommended: "File separately for {year}: {difference} less than filing jointly." Then a second
  line: "This doesn't split community income between your returns as California requires; confirm with a
  tax preparer before filing separately."
- Exact tie: "Filing jointly and separately cost the same for {year}, so file jointly."
- Not comparable: "To compare, add {what} for {status} in Tax tables." Here {what} is the tables
  and/or the deductions & credits. A door opens Tax tables on that status' tab, via
  `?section=tables&status=…`; the page passes the status to the editor's active tab. The param is
  consumed on arrival (a replace: Back and reload never replay it; an unknown value is stripped) and
  honoured only on the Tax tables view over an editor with nothing unsaved; a refused ask says why above
  the editor. An ask for the tab already on screen leaves the editor alone (a clone's review badges
  survive); any other ask remounts it onto the asked tab. A year switch, a status change or a failed
  load drops a pending ask.
- Unmarried by marriage date: "You weren't married on Dec 31, {year}, so Single is your only filing
  status." Shown with the Single total.
- No marriage date and a Single year: "Married on or before Dec 31, {year}? Set your marriage date in
  Settings to compare filing jointly and separately." A door goes to Settings → Household.
- No marriage date and a married-status year: the comparison runs on the year's status, and a muted line
  adds "Set your marriage date in Settings to confirm which statuses {year} allows."

When the year's own status lacks a DEFAULT Social Security or disability table (`payroll_tables_missing`,
§11.3), a muted line under the headline says so, with a door to the year's own tab: "No default {X} table
for {year} ({status}): every column counts it as $0 for anyone without a table of their own, so each total
is low by the same amount and the differences hold." (Two tables: "tables … counts them".)

### 12.2 Tiles

One `StatTile` per scenario:

- **MFJ and MFS:** the total; a **Recommended** text badge (never color alone) or "+{difference} vs.
  recommended"; "Your {year} status" on the current one.
- **The reference tile:** titled "If unmarried", with the subtitle "Two Single returns · not an option
  for {year}", muted, the total and its difference. A negative difference reads "{amount} less than
  {recommended label}" and nothing more; the tile never suggests filing Single. When the reference lacks
  tables or deductions & credits, a line under the tiles opens Single's tab: "For the If unmarried
  column, add {what} for Single in Tax tables."
- **A computable but not comparable scenario** (figures missing): its total, marked "Missing deductions
  & credits", with the door to that status' Tax tables tab. It gets no difference and no badge.
- **A not-computable scenario:** an em dash and the missing-tables door instead of a total.

### 12.3 Breakdown table

One column per scenario. Rows: Federal income tax · Capital gains tax · Net investment income tax ·
State income tax · Medicare · Social Security · State disability (SDI) · **Total** · Difference ·
Deduction.

- The Deduction row reads "Itemized" or "Standard" for MFJ, "Both standard" or "Both itemized" for MFS,
  and "Each return's better one" for the reference.
- The recommended column carries a header badge.
- A "Show each return" disclosure splits the MFS and reference columns into per-person sub-columns,
  showing each return's lines, AGI and deduction (method and amount).
- Scenario notes appear under the table with the scenario named: the capital-loss clamp (MFS), and the
  state-credit floor, which any column can carry (§11.2). Under them, each column's engine warnings
  (§11.5), verbatim and muted: each distinct sentence once, named by every column that raised it. They are
  the one place a spouse's own missing per-person inputs surface, on the separate returns.

### 12.4 Action

When `recommended` is set and differs from the year's status: a **Change {year} to {label}** button. It
calls the page's existing `changeFilingStatus(next, anchor)`, so the PATCH is change-logged and the
toast offers Undo.

### 12.5 Notes

Shown under the table on married years, in the page's muted note style. Each note is about separate
returns, so an unmarried year, with its one Single column, shows none:

- Household lines (investments, itemized deductions, 1099 income) sit on the primary's return in the
  separate columns.
- California community-property splitting isn't modeled. Credits the app doesn't model (education,
  dependent care, earned income) are mostly unavailable on separate returns, which would only add to
  filing jointly's advantage.
- Filing separately can still be right for reasons the app can't see: medical costs above 7.5% of AGI,
  income-driven student-loan payments, or keeping tax liabilities separate.

### 12.6 States

- Loading uses a measured skeleton ghost, like the other taxes panels.
- A failed fetch shows the page's standard error banner with a retry.
- No year selected shows the page's existing empty state.

## 13. Other page changes

- **Summary note.** When `recommended` is set and differs from the year's status, and the year's own
  column is comparable with a positive difference, the Summary shows one line under its tiles:
  "{Recommended label} would cost {amount} less than {current label} for {year}. Compare →", linking to
  `?section=filing` (the door is named "Compare filing statuses for {year}"). {amount} is always the year's
  own column's `difference`, never the Summary's total minus the recommended total. On a married year
  still filed Single the own column is the reference, and {current label} reads "two Single returns"; on a
  year filed separately it reads "two separate returns", since the amount is measured against both while
  the Summary shows the primary's alone (wire 15).
  Nothing shows when the year is already on its cheapest status, or when no column is the year's own (a
  stored status the marriage date rules out: the status menu already warns about it). While the
  comparison refreshes the note dims; an answer that failed to refresh shows no note until a fresh one
  lands, so the line never states an amount the totals beside it have moved past.
- **Deduction-missing alert.** The engine sentence stays as it is: changing it would move the goldens'
  warnings and break `SummaryPanel`'s `DEDUCTION_WARNING_OPENING` match. The alert gains a door, "Set
  the standard deduction in Tax tables", opening the year's own status tab.
- **MFS caveat banner** (standing, on MFS years) becomes: "California is a community-property state; a
  true separate return splits community income 50/50 (Form 8958), which this calculator does not model.
  Summary shows {primary}'s separate return; Filing status compares both returns."
- **Importer.** The parser still emits the three keys. `apply_taxes` routes them to **Single figures**
  for the imported years **before** its known-keys check, which would otherwise reject them as
  undefined. Same sheet-wins posture as the inputs: upsert within imported years; a figure whose cell
  left the sheet is deleted for that year. Figures of other statuses are invisible to the importer, as
  married bracket tables are today.
- **Year menu.** The create hint says what a create copies: "Copies the newest year’s Single tables and
  deductions & credits; update both for the new year in Tax tables." The delete confirmation names what a
  delete takes: "All of its inputs, brackets and deductions & credits will be deleted. This cannot be
  undone."
- **Settings → workbook import.** The import's confirmation and note name what it resets for
  sheet-covered years: the taxes inputs, and the Single brackets and deductions & credits (other statuses'
  rows are invisible to the importer).
- **Settings → Household.** A hint under the marriage date: "Also decides which filing statuses each tax
  year can use."

## 14. Guide, palette and copy

- `src/guide/content/pages-income.tsx`:
  - Taxes `views` becomes `['Summary', 'Filing status', 'Inputs', 'Tax tables', 'What-if']`.
  - New task "Compare filing statuses" (where "Taxes → Filing status", `to: '/taxes?section=filing'`),
    with steps:
    1. Open Filing status.
    2. Add whatever a column says it's missing.
    3. Read the recommendation.
    4. Press **Change {year} to …** if it differs from the current status.
  - Keywords: married, joint, separate, MFJ, MFS, compare, which status.
  - "Set the filing status" points at the comparison first and keeps the **Change…** door.
- **Separate-return setup steps** (in the task and in the tax-season routine): clone Single into MFS.
  The tables match Single's except three rows, which take the published separate figures (about half the
  joint ones): the federal 37% threshold, the capital-gains 20% threshold and Medicare's 0.9% threshold
  (the 2.35% row of the app's Medicare table, which stores 1.45% + 0.9%). The cloned Single deductions &
  credits are already right for MFS. Both lists read in the order the work is done: the task puts the
  setup before the recommendation; the routine refreshes the Single tab first, the primary's per-worker
  tables included (a married year's clone copies them), then clones and reviews one married tab at a
  time (a tab switch clears the clone's review badges), adds a spouse's own per-worker table on the joint
  tab after its clone (the Single and separate tabs offer the primary alone; payroll comes from the
  year's own status; a table saved first would block the clone), and compares after the inputs.
- `routines.tsx` tax-season routine: "Set the filing status" becomes "Compare filing statuses, then set
  the year's status". The clone step adds that deductions & credits come across too, and that joint
  figures are normally twice Single's.
- `start.tsx`: the marriage-date line drops "and nothing else"; it now also decides which filing statuses
  each tax year can use.
- `dataSources.tsx`: "bracket tables" becomes "tax tables (brackets plus each status' deductions and
  credits)".
- Guide test fixtures (`src/guide/testing/fixtures.ts`) follow the new `views`. Palette entries derive
  from guide tasks, so the new task brings its own.

## 15. Testing

### 15.1 Backend

- **Engine:**
  - `deduction=standard` and `deduction=itemized` force their figure.
  - `best` equals the default call.
  - `deduction_method` / `deduction_amount` are correct, including a tie.
  - The goldens are untouched.
  - SALT cap per year: 2024, 2025, 2026, 2027–2029 computed, 2030; MFS halving; phase-down and floor.
- **`filing_comparison` (pure, invented data):**
  - The MFJ column equals `compute_breakdown` on the joint feed while its state line is positive.
  - Every column floors a negative state line at zero, with its note; the engine and the Summary keep
    the negative line and its warning.
  - MFS is the sum of two returns.
  - Coupling picks the cheaper set both ways (a household where itemizing wins and one where standard
    wins); a tie keeps standard.
  - Household rows and NULL-person rows land on the primary.
  - The capital-loss clamp applies on MFS only, with its note.
  - The Single reference takes each return's best.
  - Payroll lines are identical across columns, using the year-status person tables (a spouse without
    an own table walks the year-status default, never another person's).
  - The Additional Medicare threshold is per scenario.
  - Tie → MFJ.
  - Readiness states: tables missing → not computable; figures missing → not comparable, no
    recommendation; payroll tables missing → the same payroll line in every column, zero for anyone
    without their own table under the year's status (§11.3).
  - Unmarried year → Single only.
  - Roster of one; roster of three.
- **API:**
  - Comparison shape and 404.
  - `married_at_year_end`, both bases.
  - Status options availability and reasons.
  - PATCH refuses an unavailable status and allows everything without a marriage date.
  - `_ensure_year` default.
  - Figures: GET and PUT, Undo, validation, auto-create, `last_year` chips per status.
  - Clone copies figures only into an empty target, with the right `review_flags.figures`.
  - Inputs and preview columns on an MFS year.
  - The brackets payload's `married_at_year_end`.
  - What-if refuses the three keys as unknown.
  - The importer routes the three keys to Single figures and still sweeps.
  - `EXPORTED_TABLES` pins the new table.
  - Delete year cascades to figures.
- **Migration:** upgrade moves every year's three inputs to that year's status and removes the
  definitions; it refuses person-scoped rows; downgrade restores own-status figures; a round trip leaves
  every year's Summary identical.
- Existing API tests that PUT the three keys as inputs (`test_taxes_api`, `test_overview_api`) seed
  them as figures instead. Engine-level tests that pass them in an input dict (`test_tax_service`,
  `test_money_flow`) are unchanged.

### 15.2 Frontend

- **`FilingStatusPanel`:** every headline variant; tiles and badges; the table and the per-return
  disclosure; the Change button calling `changeFilingStatus`; missing-pieces doors; the unmarried and
  no-date states.
- **`TaxesPage`:**
  - Tab order.
  - The legacy What-if params still land on What-if.
  - `?section=filing` opens the view.
  - `?section=tables&status=…` opens that tab.
  - The Summary note appears only when a cheaper legal status exists.
  - The deduction-missing alert has its door.
- **`BracketsEditor`:** MFS and MFJ tabs on married years; the figures card (values, chips, save, Undo,
  validation); the clone figures hint.
- **`InputsForm`:** the three rows are gone, the pointer line is there, both columns show on an MFS
  year.
- **`FilingStatusMenu`:** disabled options with reasons; a warning when the current status is
  unavailable.
- Guide content tests follow the new views and task.

### 15.3 Verification on real data

These use a local copy of production. Production stays read-only: the export is a GET.

1. Restore a fresh production export into a local database at the current head. Record
   `GET /taxes/summary`, every `GET /taxes/years/{y}/summary` and the current year's What-if baseline.
2. Upgrade. Record again. The diff must be empty, except where §7.3's SALT fixes legitimately move a
   Summary (§2, decision 7): from 2026 on, where the SALT exceeds either the old cap (40,000) or the
   new one, or the MAGI passes EITHER the old 500,000 threshold or the new one, each figure halved on an
   MFS return; and on a year stored MFS, from 2025 on, where the MAGI passes the halved threshold. A
   2026 Single or MFJ year with a MAGI of 502,000 and 39,500 of SALT moves, though its SALT is under
   both caps: the old 500,000 threshold phased its cap down to 39,400, while the new 505,000 leaves it
   40,400. Each remaining difference must trace to one of those; any other is a bug.
3. Check:
   - the Inputs payloads no longer list the three keys;
   - each year's own-status tab shows its figures;
   - the comparison's MFJ column equals the Summary on the MFJ years, except where the Summary's state
     line is negative: the comparison floors it at zero (§11.2), and the Summary does not.
4. Downgrade and confirm step 1's figures come back; upgrade again.
5. Browser smoke against that copy:
   - the Filing status view in each state the data allows;
   - the figures card and clone into MFS;
   - the status menu's disabled options;
   - the Summary note;
   - What-if links from ESPP and Portfolio.

## 16. Build order

Four lanes:

- **A — backend figures:** `tax_keys`; model and migration; feed injection; the figures GET/PUT/clone;
  importer; export; SALT steps; `married_at_year_end`; status availability and the PATCH refusal;
  `_ensure_year`; Inputs and preview columns; the brackets payload flag.
- **B — backend comparison:** the engine's deduction option and fields; `services/filing_comparison.py`;
  the endpoint and schemas.
- **C — frontend tables, inputs and menu:** the `BracketsEditor` figures card, tabs and clone hint; the
  `InputsForm` pointer and columns; the `FilingStatusMenu` availability; `api/taxes.ts` and types.
- **D — frontend view:** `FilingStatusPanel`; `TaxesPage` tabs, door params, Summary note, alert door
  and MFS banner copy; the Guide, routine, start, data-sources and Settings copy.

Order: A first. B and C in parallel once A's API exists. D after B.

## 17. First-run setup for a married household

These are product steps; the Guide carries them. Values are the user's to enter: the app ships none.

1. On each status tab the comparison needs, enter that year's deductions & credits (Single, MFJ, MFS).
   Last year's chips help.
2. On the MFS tab, clone Single, then set the three rows that take the published separate figures (§14).
3. Open Filing status.

## 18. Non-goals

- California community-property splitting (Form 8958).
- Allocating household lines between spouses on separate returns.
- An MFS year's Summary or Will I owe? card covering both returns.
- Refund or balance-due per scenario.
- Head of household, dependents, and credits beyond the state exemption credit.
- California itemized deductions: the engine uses the state standard deduction only, as today.
- An assistant tool for the comparison.

## 19. Risks

- **Households without a marriage date** see today's behavior: the year's status decides, and nothing is
  refused.
- **Old What-if URLs** that override one of the three keys now 422 with the existing unknown-key
  message. Such links are rare; the panel already shows unknown override keys as raw rows the user can
  remove.
- **Pre-migration backups** cannot be restored into the post-migration app; the existing head check says
  so.
- **The importer's known-keys check** would reject the three parsed keys if the routing in §13 were
  missed. A test pins it.
- **Tests comparing whole `TaxBreakdown` objects** must account for the two new fields.
- **Creating a year copies only Single** (its tables and deductions & credits). A married household's new
  year starts as Married filing jointly with Single's tables alone, so the Summary and the comparison ask
  for the married tables first, and a source year with no Single rows answers 404. Follow-up: copy every
  status on a create.
- **The stored-status rule is enforced on writes only.** A year stored with a status the marriage date
  later rules out keeps computing and shows the reason, rather than failing.
- **A spouse's own payroll table can live on the joint tab only.** Payroll comes from the year's own
  status in every column, and the Single and separate tabs offer the primary alone. So a year stored as
  Married filing separately walks the separate tab's DEFAULT payroll tables for a spouse (a default that
  is really the primary's own plan then applies to the spouse), and a spouse's own table on the joint
  tab stops counting. Every column moves by the same amount, so the differences hold.
  Follow-up: let a married year's separate tab hold a spouse's table, or read each person's payroll
  table across statuses.
