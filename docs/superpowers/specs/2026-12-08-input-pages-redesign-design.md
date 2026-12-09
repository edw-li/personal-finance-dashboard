# Input pages redesign — Taxes → Inputs and the Monthly update (2026-12-08)

**Ask (user, 2026-12-08, after the Tax tables redesign shipped):**
> "I really like the UI redesign for the tax bracket tables - is there anywhere else in the dashboard where we can apply this same design language to make things look and feel cleaner? I'm thinking perhaps the tax inputs tab, maybe the monthly update page, anywhere else where there are a multitude of user inputs that could get visually busy. […] I'll defer to your recommendations for a redesign to make these UI elements friendlier. But don't compromise on the actual underlying data itself."

## 0. Survey and scope

Read-only production screenshots of every input-heavy view (1440 px, dark, every non-GET request aborted) ranked the candidates:

| View | What makes it busy |
|---|---|
| **Taxes → Inputs** | One flat run of ~45 rows. Computed totals ("DERIVED" pill, formula captions wrapping to 3 lines) interleaved with the boxes. Long labels ellipsised. Household lines squeezed into a person's column on married years. Single-status years lay rows out row-major in two columns, so a total and its components zig-zag left/right. |
| **Monthly update → Balances** | ~50 rows in one ledger. A "derived"/"component" pill on ~10 rows. The liability cue and its Flip sign button squeeze into the amount cell (a three-line row). The sign rule sits under the table. A tiny "Jump to" strip. |
| **Monthly update → Spending** | The budget sits under each box ("of $200.00"), so most rows are two lines and the amounts do not line up. Take-home floats above the table with no frame. |
| Paycheck → Profiles, Comp → Manage, Credit cards → Manage, Settings → Household | One shared pattern: a 9–13 field "add" form always open above its list; Edit/Retire/Delete triples. |
| What-if, Portfolio → Manage, Calendar | Moderate. |
| Summary, Filing status, Projection, Paycheck → Summary | Display pages, already sectioned — left alone. |

**This spec is batch 1:** the shared form grammar (§1), Taxes → Inputs (§2), and the Monthly update's Balances and Spending steps (§3). The manage tabs share one problem and get their own spec as batch 2. The Review step, What-if and the rest are out of scope.

**Invariants — nothing below may change any of these:**
- **Storage and the API:** what is stored, what is sent, what is read. The batch is frontend only.
- **Order:** the server's item order, the categories' order and the accounts' order — the order a pasted spreadsheet column fills.
- **Keyboard and paste:** the Enter / Arrow walk is DOM order and must still equal the model order of the entry cells. Paste targets, the paste notes and the pasted flash are unchanged.
- **Ids:** every element id (`tax-input-*`, `bal-*`, `amt-*`, `balance-owner-*`), and so the `#tax-input-…` deep links and `revealEditor`.
- **Form state:** drafts and restore, the live preview, the save diff, the sticky save bar and live footers, and every banner.
- **Accessible names:** every input's and output's accessible name, except where §3.1 says otherwise.
- **Figures:** every figure on screen. A figure may MOVE (§2, §3); none may disappear, change its value, or change which box it belongs to.

## 1. The shared form grammar (panels.css)

The Tax tables redesign drew its look with page-specific classes in `components/taxes/taxes.css`. The generic parts move to `components/panels.css` — the app-wide vocabulary that every page with an input already loads (AmountInput imports it). Each value below is copied verbatim from the taxes.css rule named.

| Class | What it is | Taken from |
|---|---|---|
| `.form-section` | A titled run of cards; `margin-top: 1.5rem` | `.bracket-section` |
| `.form-section-title` | The section's h3, with a rule running to the card's edge (`::after`) | `.bracket-section-title` |
| `.form-columns`, `.form-column` | Two independent stacks; one stack below 900 px of PAGE (`@container page (max-width: 899px)`) | `.bracket-columns`, `.bracket-column` |
| `.form-card`, `.form-card-title`, `.form-card-note` | The raised card (surface-2, 10 px radius); its h4; its one muted line | `.bracket-group`, `.bracket-card-title`, `.bracket-card-note` |
| `.form-rules` | The entry rules above what they govern; `max-width: 110ch` | `.bracket-rules` |
| `.form-bar`, `.form-bar-head`, `.form-bar-label` | The raised control band; label and hint | `.bracket-status-row`, `-head`, `-label` |
| `.segmented.form-tabs` | The band's larger segmented control: the pressed button in the accent with on-accent ink, its inset on-accent focus ring. Also `button[aria-current="location"]`, for a scroll-spy (§3.1) | `.segmented.bracket-status-tabs` (every rule) |
| `.form-subcard`, `.form-subcard-head`, `.form-subcard-title`, `.form-pill` | The accent-tinted sub-card, its head row, its h3, and the pill beside it | `.status-figures`, `-head`, `-title`, `-for` |
| `.form-inset`, `.form-inset-title` | An inset panel on the page surface; its h5 | `form.bracket-person`, `.bracket-person-head` |
| `.button.form-add` | The dashed "add" slot (two classes, so it outranks `.button` whatever the load order) | `.bracket-person .bracket-person-add` |

**The Tax tables page switches to these classes in the same change.** Its markup gains the shared class next to its own (`className="form-card bracket-group"`, and so on). taxes.css drops every declaration the shared rule now makes, and keeps only what is the page's own. The page must render **pixel-identical** before and after: checked by screenshot diff, §4.3. The `.bracket-status-tabs` SegmentedGroup keeps `animateIndicator={false}`.

`taxesCss.test.ts` pins move with the rules they pin. New pins in `surfaceGrammar.test.ts` (or a sibling `formGrammar.test.ts`) cover every shared rule above.

## 2. Taxes → Inputs

### 2.1 Layout

The page, top to bottom:

1. **Card title** (h2 eyebrow "Tax inputs — {year}" + its InfoHint) — unchanged.
2. **The rules line** (`.drill-hint.form-rules`) — today's sentence, unchanged: "Stored values feed the engine; computed lines follow their components. Clearing a field unsets that input. Enter the whole year’s figures, including paychecks and vests still to come."
3. **Notes** — unchanged: the one-column hint, the restored-draft note, the dropped-draft note.
4. **One `.form-section` per server section.** Its `h3.form-section-title` reads "Ordinary income", "Deductions" or "Capital gains" (`sectionLabel`, unchanged). This replaces today's small eyebrow h3. Deductions keeps its pointer sentence to Tax tables (unchanged text and link), directly under its title.
5. **Within a section, its groups (§2.2) as `.form-card`s in `.form-columns`.** Two stacks, split by `balancedSplit` (§2.6) and contiguous, so the left stack reads down, then the right. Below 900 px of page, one stack.
6. **The paste note and the sticky save bar** — unchanged.

### 2.2 Groups

A frontend map, `components/taxes/inputGroups.ts`, assigns keys to cards in the server's order. A card is one of two kinds:
- **TITLED:** the title comes from the map.
- **TOTALLED:** the card is headed by a derived key. Its title is that key's server label; its note is that key's server `formula`; its figure sits on a Total row at the card's foot (§2.3).

| Section | Card | Kind | Keys, in server order |
|---|---|---|---|
| Ordinary income | **Salary** | titled; note "Base pay for the whole year — the paycheck lines below it are computed from it." | annual_salary, gross_paycheck†, pay_periods, latest_w2_income† |
| | **Other W2 Income** | totalled by other_w2_income | w2_stock_rsus_sold, w2_bonuses, w2_salary_checkpoint, w2_espp_sale_component, w2_employer_hsa, w2_other |
| | **W-2 withholding** | titled; note "Read by Will I owe? only — the tax itself never uses them." | w2_fed_withholding, w2_state_withholding, w2_bonus_withholding |
| | **Short Term Capital Gain/Loss** | totalled by stcg_total | stcg_standard, stcg_espp_component |
| | **Unqualified Dividends** | totalled by unqualified_dividends | unq_div_us_treasuries_etf, unq_div_state_exempt_pct, unq_div_other |
| | **Interest** | totalled by interest_total | interest_standard, interest_us_treasuries |
| | **Other Income** | single entry (below) | other_income_1099 |
| Deductions | **Retirement & HSA** | titled; note "Pre-tax payroll contributions for the whole year." | trad_401k_contributions, hsa_contributions, hsa_contributions_employer |
| | **Capital Loss Deductions** | single entry | capital_loss_deductions |
| | **Other Pre-tax Deductions** | totalled by other_pretax_deductions | pretax_dental, pretax_vision |
| | **Itemized Deduction** | totalled by itemized_deduction | itemized_salt, itemized_donations, itemized_vehicle_reg, itemized_sec199a_div, itemized_other |
| Capital gains | **Long Term Capital Gain/Loss** | totalled by ltcg_total | ltcg_brokerage, ltcg_espp_component |
| | **Qualified dividends & other gains** | titled; no note | qualified_dividends, other_capital_gains |

† An **in-place computed line** (§2.3): a derived key that is not its card's total.

**A SINGLE-ENTRY card** is a map entry holding exactly one entry key and no title. The line itself heads the card: the h4 holds the line's `<label>` (short label, §2.4), the head row holds its box(es), and the label's note (if any) is the card note. That avoids "Other income / Other Income" twice.

**Server order is law.** Cards are built by walking each section's rows in server order. A row joins the card its key maps to, and a NEW card starts whenever the mapped card changes. So:
- the visual order of the entry boxes always equals the model order — the Enter walk and a positional paste agree with the screen;
- a key the map does not know (only an importer can create one), or a mapped key the server moved, can never be reordered. An unknown key goes to an untitled-by-map card titled **"Other lines"**, in place.
- The map's `section` is a check, not a placement rule: a key whose server section differs from the map's renders where the server put it.

### 2.3 Card anatomy

All of a card's rows share one track template, so the boxes line up down the stack:
- one-column years: `minmax(0, 1fr) 120px`;
- split years: `minmax(0, 1fr) 120px 120px`.

Today's 170 px suggestion track goes (see the chip below).

- **Head row.** The h4 `.form-card-title` sits in the label track. The value tracks hold the first of these that applies:
  - **The entry box(es)** — a single-entry card, in either kind of year.
  - **Nothing** — any other card on a one-column year.
  - **Person names** — a per-person card on a split year: the existing `tax-input-person` look, aria-hidden as today.
  - **"Household"**, spanning both tracks — a household card on a split year. It is aria-hidden too: the boxes' accessible names already say what they are, as today.

  A card is per-person when any of its rows' items is per-person (the payload's `is_per_person`). The map's groups are all-or-nothing; for a mixed card, the head shows person names, and a household row's box spans both tracks (`tax-input-wide`, as today).
- **Note** (`.form-card-note`) under the head, full width, one line where it fits. It holds the titled card's map note, or the totalled card's server formula. A totalled card's note is the formula that used to wrap three lines in the suggestion track.
- **Entry rows** (`.tax-input-row`, kept — `revealEditor` and `.status-figures-grid` read it). A row shows:
  - the short label (§2.4), with its note as a second muted line when it has one;
  - its box(es).
  - **The suggestion chip**, only when one is offered, on its own line under the row (`grid-column: 1 / -1`, left-aligned). A chip appearing mid-keystroke can push the rows BELOW down, but never moves the box being typed into — the reason the old reserved track existed.
- **In-place computed rows** (Salary's gross_paycheck and latest_w2_income): the label (short, plain text, not a `<label>`), the formula as the muted second line, and the figure(s) in the value tracks as the existing `<output class="tax-computed">` (same id, same aria-label "… (computed)", same `title`). The "derived" badge is dropped: the boxless figure and its formula now say it.
- **Total row** (totalled cards only), at the card's foot under a divider:
  - the word "Total" in the label track;
  - the derived key's figure(s) as the same `<output>` elements (same ids, aria-labels and `title`s), at text colour and weight 600 rather than muted — the card's result. A household total spans both tracks on a split year.

  The output moves from the top of the block (sheet order) to the foot. Its model slot does not move: a positional paste still counts it where the sheet's grey cell is.

### 2.4 Labels

The server label stays the source.
- **Shown:**
  - strip one leading prefix: `W2: `, `W-2: `, `STCG: `, `LTCG: `, `Unq Div: `, `Interest: `, `Pre-tax: ` or `Itemized: `;
  - then move a trailing parenthetical that contains a space into the row's note;
  - then upper-case the first letter.

  For example:
  - "W2: Bonuses" → "Bonuses";
  - "W-2: bonus withholding (actual, optional)" → "Bonus withholding", note "Actual, optional";
  - "Pay periods (semi-monthly periods in the whole year — 24 for a full year, including those still to come)" → "Pay periods" plus that note;
  - "Other Income (e.g. 1099 MISC)" → "Other Income", note "E.g. 1099 MISC".
  - "HSA Contributions (Employer)" and "… state-exempt share (%)" keep their parentheses (no space inside).
- **Per-key note override (one):** itemized_sec199a_div's note reads "20% of qualified REIT/PTP dividends — added to the federal deduction on its own, not part of the itemized total". This is true of the engine (`fed_deduction = deduction_amount + itemized_sec199a_div`). It is needed because the card's grouping would otherwise suggest a term of the sum.
- **Accessible names are UNCHANGED.**
  - A one-box row: its `<label htmlFor>` wraps the short label, and the box carries `aria-label` = the full server label. The aria-label wins, so the name is today's; the visible text is contained in it (WCAG 2.5.3).
  - A split row: today's `cellLabel` aria-label.
  - The full label is also the label's `title`.
  - Keyed paste and error sentences already use the full `itemLabel` — untouched.

### 2.5 Unchanged behaviour (explicit)

- **Model and data flow:** `modelOf`, `valuesOf`, `figuresOf`, `bodyOf`, `previewBodyOf`, the diff, drafts, preview debounce and sequencing, save and echo adoption, `handlePaste` (positional and keyed, computed slots counted), the flash, `onDirtyChange`.
- **Classes:** `data-entry-scope` on the form; `data-entry-primary` on Save.
- **`tax-input-*` ids:** one per cell, outputs included.
- **The sticky save bar:** `tax-form-actions entry-footer`.
- **Chips:** the salary chip rule (`storedMatches`); `SuggestionChip` props.

### 2.6 The column split

`balancedSplit` (`components/taxes/bracketColumns.ts`, unchanged) splits each section's cards. Each card's weight is an estimate:

`CARD + NOTE·[has note] + ROW·entry rows + COMPUTED·in-place computed rows + ROW_NOTE·rows with a note + TOTAL·[totalled]`

The constants are calibrated in Edge on production data (read-only, §4.3), the way `bracketColumns` was. They live beside the map with the same kind of comment. The split depends only on the model (fixed per year), so it never moves while typing.

## 3. The Monthly update

### 3.1 Balances

ONE table stays: its sticky header, its context label, and its single vertical track of boxes are the Enter walk the sheet's muscle memory expects (the page's own §4.2 comment). Changes:

1. **The sign rule moves above the table.**
   - Today's "Liabilities are stored signed — enter card balances as negative numbers." is now the `.drill-hint.form-rules` line before the table.
   - When the book has no accounts it is hidden with the table.
2. **Notes moves below the table.** The optional Notes box (same `meta-row` label) moves from above the table to just after it, before the paste note and the live footer. It is not an entry cell (not in the walk, not a paste target), so nothing else moves.
3. **The owner bar.** The sticky context row's "Jump to" strip becomes `.form-bar-label` "Jump to" plus a `div.segmented.form-tabs` of the same buttons (same labels and handlers; the nav keeps its aria-label). `useEntryHeaders` already finds the first visible row's owner on every scroll frame. It now also sets `aria-current="location"` on that owner's button and removes it from the others. Buttons carry `data-entry-owner={section.label}` to be matched. This is DOM-only, like the context label: no re-render.
4. **Quiet hierarchy marks.**
   - **"component" and "derived" badges:** their spans swap `badge` for panels.css' existing `visually-hidden` utility. The text nodes are unchanged, so the accessible names keep the words — a component's label "401(k) pre-tax component" stays exactly that.
   - **Components:** each component row's name cell draws a guide rule down its indent, so the eye ties components to their parent.
   - **A derived parent's figure:** keeps `entry-derived-value`.
   - **"inactive"** (a retired component still counted) stays a visible badge: a state, not a structure.
5. **The liability cue gets its own row.**
   - The cue moves out of the amount cell into a `tr.entry-cue-row` directly under the account's row: one cell spanning the table, its text and **Flip sign** button aligned under the amount column, in `--warn`.
   - Same text ("liabilities are entered negative"), same `role="status"`, same button aria-label and handler, same condition. The amount cell holds only its box.
   - The cue row has no `data-entry-group`, so the context logic skips it.
6. **More air between people.** Each owner's band after the first gets a larger top padding. The owner total row keeps its rule and weight. The classes the tests pin (`entry-owner-row`, `entry-owner-subtotal-row`, `entry-subtotal-row`, `entry-group-row`) stay.

### 3.2 Spending

1. **Take-home becomes the step's sub-card.** `TakeHomeInputs`' section, or the one-box "Household take-home" fallback when there are no people, is wrapped in a `.form-subcard`, headed by `h3.form-subcard-title` "Take-home pay" and a `.form-pill` with the month name.
   - The internals are unchanged: boxes, total output, hint, the Clear button, aria-labels, autofocus.
   - It sits where it does today: after the banners, before the table.
2. **A rules line above the categories table** (`.drill-hint.form-rules`): "Type each category’s spend for {Month}. A column pasted from a spreadsheet fills down from the box it lands in, in this order. A budget is a guide, never a limit."
3. **The budget gets its own column.**
   - A `th.num` "Budget" goes between "Typical (3-mo median)" and the month column.
   - **Each cell:** the budget (`formatCurrency`), or "—" when the category has none.
   - **Over budget:** the cell takes `entry-budget delta-negative`, with an aria-hidden "▲ " glyph and a visually hidden " — over budget".
   - **The span under the box is removed.** So every row is one box tall and the amounts line up.
   - **Narrow viewports (≤ 720 px):** the column stays when Typical and Δ hide — it is data the old layout showed at every width.
   - The cell keeps the class `entry-budget` (tests read it). Its text changes from "of $200.00" to "$200.00", and the tests change with it.
4. Unchanged:
   - the "Confirm remaining categories as $0" box and its hint;
   - the paste note and the live footer;
   - the wizard footer.

### 3.3 Unchanged

The steps bar, the month timeline, What's due, the Review step, part actions, every banner, drafts, Back/Next/Save, and every id.

## 4. Testing

### 4.1 Component tests (TDD; new tests fail without their change)

**Inputs:**
- **Cards:** one card per group, in server order; the right title, note, person or Household head, and Total row.
- **Placement:** the in-place computed rows; the single-entry heads.
- **Unknown keys:** an unknown key makes an "Other lines" card in place; a moved key never reorders.
- **Labels:** short labels with unchanged accessible names.
- **Chips:** a chip renders on its own line.
- **Split:** the split is contiguous and balanced from the weights.
- **Existing behaviour:** every existing InputsForm test passes, updated only where it read the derived badge or a long visible label.

**Monthly update:**
- **Balances:** the rules line before the table; Notes after it; `aria-current` follows the scroll owner; the derived/component words are `visually-hidden` with unchanged names; the cue row renders under its account with Flip sign working.
- **Spending:** the Budget column, the over-budget tone and glyph, the hidden words, "—" with no budget; the take-home sub-card title and pill.

### 4.2 CSS pins

Every shared rule in panels.css. taxes.css loses the moved declarations (pins updated). The component guide rule. The 720 px rule keeps the Budget column.

### 4.3 Visual and data checks (no Docker needed)

A dev vite runs from the worktree. Its `/api` proxy points at the production tunnel, and its `bypass` rejects every non-GET, so nothing can write. Edge/playwright also aborts every non-GET.
- **Tables page:** screenshots before (main) and after (branch), on the same data, identical pixels — 1440 and 1280, dark and light, both densities.
- **Inputs:** 2025 (single) and 2026 (split) at 1440 / 1280 / 390.
  - A data smoke: for every year and every item of `GET /taxes/{year}/inputs`, the box or output with its id shows the API's value (in its unit), and sits in the card the map says.
  - Accessible names equal the full server labels (or `cellLabel`).
  - The split is calibrated here.
- **Monthly update, Balances and Spending:** before and after, the multiset of (row label → every figure and box value in the row) must be identical. The budget figures move from under the box into their column. Shots at 1440 / 1280 / 390, dark and light.

### 4.4 Gates

- Full vitest (`--minWorkers=1 --maxWorkers=2` on this box)
- tsc app and node (`--noEmit`, not `tsc -b`)
- eslint
- `vite build`
- leak scan

## 5. Guide

`src/guide/content`:
- **pages-income `taxes-inputs`:** the first step names the cards — "Each section groups its lines into cards; a total sits at its card's foot."
- **pages-income `taxes-derived-rows`:** "A computed line has no box: the figure is the server's and its formula sits under its name — a card's total sits at its foot."
- **routines `update-balances`:** step 3 reads "Type into the component rows, set in under their parent; the parent sums them and takes no typing." Add "**Jump to** in the bar above the table moves to a person; the bar marks whose balances you are in."
- **routines `update-spending`:** "A budgeted category shows its budget in the **Budget** column, red with ▲ when over — advisory, never a block."

## 6. Batch 2 (not this spec)

Paycheck → Profiles, Comp → Manage (grants, vest exceptions), Credit cards → Manage (card roster, categories & weights), Settings → Household (members, categories, accounts):
- the list first;
- "+ Add …" (`.button.form-add`) opens its form as a `.form-inset` with grouped fields;
- the long rules paragraphs become one rules line above the list.

It uses the grammar §1 creates.
