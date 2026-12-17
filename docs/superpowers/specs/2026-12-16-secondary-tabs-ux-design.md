# Secondary tabs UX: design (2026-12-16)

Six approved ideas from the 2026-12-16 UI brainstorm, plus the two "same problem" sections that were mocked with
them. The user approved the before/after report on 2026-12-16 ("This all looks good to me, can you begin
implementing these?"). The report, its screenshots and the mock sources are local and gitignored:

- report: `scratchpad/ui-brainstorm-2026-12-16/index.html` (local only, not in the repository)
- screenshots: `...\ui-brainstorm-2026-12-16\img\<name>.dark.{before,after}.png`
- mock sources (CSS and DOM of every "after"): `...\ui-brainstorm-2026-12-16\mock-source\<name>.mjs`

The screenshots are the visual contract. The mock CSS is the starting point for the real CSS: port it, rename the
`*2-` / `qr-` / `bm-` / `sbx-` / `nw2-` / `alloc2-` prefixes to the names this spec gives, and replace every
page-side DOM rebuild with real React. Those files hold real household figures: never copy a figure or a name out
of them into a test, a comment or a commit.

## 0. Rules for every section

1. **Frontend only.** Nothing under `backend/` changes. No request, payload, schema or computation changes. One
   new read is allowed, and only where §5 names it. No file under `src/api/` changes unless a section names it.
2. **Nothing is lost.** Every figure, sentence, hint and action on screen today stays reachable: in place, moved,
   hoisted, or folded behind a toggle or disclosure. The only removals are the ones a section names.
3. **Money math stays on the server.** New geometry (bar widths, tick positions) is display-only arithmetic on
   server figures and prints no new number. No new printed money figure is computed in the browser.
4. **Tokens only.** Colours through the CSS variables (`--accent`, `--positive`, `--negative`, `--warn`, `--text`,
   `--muted`, `--border`, `--rule`, `--surface`, `--surface-2`, `--accent-wash`, `--link-ink`). Motion through
   `--t-*` and `--ease-out`, gated by `prefers-reduced-motion: no-preference` or by a token the reduce block
   zeroes. Both themes and both densities must hold.
5. **Accessibility.** Every action stays reachable by keyboard. Anything revealed on hover is also revealed on
   `:focus-within` and always shown under `@media (hover: none)`. Colour never carries a meaning alone.
   Accessible names that tests and the guide rely on are kept unless a section changes them.
6. **First-paint heights.** A view whose resting height changes updates its skeleton figure
   (`src/components/skeletonMetrics.ts` and its tests) so the skeleton still stands at the card's height.
7. **Guide.** `src/guide/**` copy and anchors that name a control this batch moves or renames are updated in the
   same lane.
8. **Tests.** A test that pins replaced structure is rewritten against the new structure and names this spec's
   section in a comment. New logic gets unit tests. Directories with a `*Css.test.ts` pin file get pins for their
   new rules. Invented figures and names only.

## 1. "Will I owe?": answer, why, what to do

Lane `wio`. Files: `src/components/taxes/WithholdingPanel.tsx`, `reconciliation.ts`, `taxes.css`, their tests,
`src/pages/TaxesPage.test.tsx` where it reads the card. Mock: `wio.mjs`, `wio.dark.after.png`,
`wio.dark.after-all.png`, `wio.light.after.png`.

The card keeps its heading ("Will I owe? — {year}" with its hint), its feed, its loading and error surfaces, its
Apply write and its props. Only what is drawn between the heading and the disclosure changes. Class prefix: `wio-`.

### 1.1 Layout

```
h2  Will I owe? — 2026 (i)
.wio
  .wio-answer                      two columns: the answer | the action (action column 372px; one column when
    .wio-verdict-block             there is no action, and under a 760px container)
      kicker, verdict, sub line
      track (figure) + legend
      facts lines
    aside.wio-act                  the one call to action
  section.wio-recon                "Your inputs vs your records"
  ul.wio-notes                     side findings, one register
  Disclosure .withholding-method   "How this is estimated (N notes)"
```

### 1.2 The answer, combined mode (`jurisdictions === null`)

- **Kicker:** "Projected balance" with the balance tile's hint.
- **Verdict:** the balance as today's tile prints it (`formatCurrency(Math.abs(balance))`), drawn large with a
  small `$` and small cents, then the words from `balanceFace` with the triangle glyph (up when owing, down on a
  refund, none when even) in the face's tone. The figure is the same server string as today.
- **Sub line:** "**{liability_total}** projected tax ({effective rate text}) − **{total.projected}** projected
  withholding". The effective-rate text is today's tile delta ("14.3% effective"); the parenthesis is dropped
  when the page passes no rate.
- **Track** (`figure.wio-track`, `aria-label="Projected tax against projected withholding"`): one bar on the
  scale `max(liability_total, total.projected)`.
  - solid accent = withheld so far (`total.ytd`); dim accent (opacity .45) = the rest of `total.projected`;
  - **owing:** an outlined `--negative` segment from `total.projected` to `liability_total`;
  - **refund:** no outlined segment. The part of the withholding past `liability_total` is drawn in
    `--positive` (solid where already withheld, dim where still to come), and a tick marks `liability_total`;
  - **even:** two segments only.
  - **Safe-harbor tick** when `safe_harbor !== null`: at `effective_threshold` on the same scale (clamped to the
    track), with the label "Safe harbor (approx.) {effective_threshold} · ✓ covered" in `--positive`, or
    "· not covered" in `--warn`. The label sits left of the tick; under 50% of the track it sits right of it.
    The full statutory sentence stays in the disclosure.
  - Segments and ticks are `aria-hidden`; the legend carries the figures.
- **Legend:** "Withheld so far · {total.ytd}", "Projected for the year · {total.projected}" (with the
  withholding tile's hint), then "To pay at filing · {balance}" (outlined swatch) or "Refund expected ·
  {balance}" (green swatch), nothing when even; right-aligned "Projected tax {liability_total}" with the tax
  tile's hint.
- **Facts line 1:** "{checks_elapsed} of {checks_total} checks · vest income so far {vest.income_ytd}" (today's
  drill hint without its first clause, which the legend now says).
- **Facts line 2**, when `partner_wages !== null`: "Includes {partner grid name, else "your partner"}"
  + a `.badge` reading "simulated" or "entered, not simulated" + the partner facts in today's words:
  "W-2 wages", then "Withheld so far" and "Projected for the year" (simulated) or "Federal withheld" and
  "State withheld" with "not entered" (entered).

### 1.3 The answer when the engine refused the year (`liability_total === null`)

No track. Verdict figure "—" with "no liability to compare" in neutral ink. Sub line: "**{total.projected}**
projected withholding · {total.ytd whole dollars} so far". Facts lines as above.

### 1.4 The answer under the jurisdiction split (`jurisdictions !== null`)

Two facts lead, as today: a federal balance and a California balance can point opposite ways.

- **Kicker:** "Projected balance by jurisdiction".
- Two verdict columns, "Federal" and "California": each has its figure and words from `balanceFace(leg.balance)`,
  its hint (today's tile hint, ending "Fix a shortfall on W-4 line 4c." / "… on DE 4."), and its own track and
  legend built from `leg.liability`, `leg.withheld_ytd`, `leg.withheld_projected` and `leg.safe_harbor` by the
  rules of §1.2 (legend labels "Withheld so far", "Projected for the year", the balance key, and "Federal tax" /
  "California tax"). The harbor label reads "Safe harbor" without "(approx.)": per jurisdiction it is the
  statutory rule.
- **Payroll line** (facts): "Payroll taxes **{payroll.withheld_projected}** withheld · {payroll.liability whole
  dollars} owed" with today's payroll hint.
- **Combined line** (facts), verbatim from today: "Combined: {liability_total} tax · {total.projected} projected
  withholding · {balance} {words}".
- Facts lines 1 and 2 as in §1.2.

### 1.5 The action (`aside.wio-act`)

Blocks, top to bottom; the aside is not rendered when it would be empty.

| Block | When | Content |
|---|---|---|
| Price the year | `brackets_missing_for_status.length > 0` | today's sentence ("No … bracket table …") and the "Open Tax tables" button when `goTo` is given |
| Remedy, combined | split null and `perCheck !== null` | "Add **{perCheck}** per remaining paycheck", meta "W-4 line 4c · {remaining} of {checks_total} checks left this year" |
| Remedy, split | split set; one line per leg with `remedy_per_check > 0` | "Add **{remedy_per_check}** per remaining paycheck", meta "W-4 line 4c" / "DE 4"; one closing meta "{remaining} of {checks_total} checks left this year" |
| Split nudge | split null | today's sentence with its `paycheck profile` link, under a hairline when a block sits above it |

Heading (`h3`): "To price this year" when the first block shows, else "To close the gap" when a remedy shows,
else "Sharpen this estimate".

### 1.6 Your inputs vs your records (`section.wio-recon`)

- **Head row:** the `h3` with its hint; right-aligned "Balance if they matched your records" followed by the
  value in bold in its tone ("owe ≈ $1,234", "refund ≈ $1,234", "even"). `reconciliation.ts` gains a function
  that returns the label and the value separately; `matchedFace` keeps its meaning.
- **Lead line** as today, with the amber rule when anything is flagged.
- **Table** columns: Line · Your inputs · Your records · Difference · Tax effect · (actions) · (go).
  - **Only flagged rows show at rest.** A toggle under the table reads "Show N matching lines" / "Hide N
    matching lines" (`aria-expanded`, `aria-controls`); it is absent when no row is unflagged. A person header
    whose rows are all hidden is hidden with them. With no flagged row the table shows only when toggled.
  - **Person header:** rendered when the household has names (today's rule) or when the group's paycheck rows
    share one projection detail. It carries the name and, when every paycheck-sourced row of the group has the
    same `projectedDetail`, that detail once: "Paycheck projects 24 checks from Jan 15". Those rows then print
    neither the source words nor that detail. A group whose paycheck rows disagree keeps both on each row.
  - **Flagged rows** keep the amber inset rule and carry a visually hidden "differs". Unflagged rows, when
    shown, are in `--muted` ink.
  - **Tax effect:** a diverging bar on one scale (the largest absolute `tax_effect` in the table), green to the
    left of the axis when the line lowers tax, red to the right when it raises it, no bar under half a dollar;
    then the figure without the trailing word: "≈ −$738", "no change", "no change at today’s quote". The
    column header carries "lowers tax | raises tax" over the axis. Bars are `aria-hidden`.
  - **The row opens Inputs.** With `goTo`, the whole row is a pointer target (hover wash, `cursor: pointer`) and
    its last cell holds a chevron button named "Open Inputs — {label}, {whose}" (today's name). A click on the
    row, outside its buttons, does what that button does. The text chip "Open Inputs" is gone.
  - **Apply** stays a chip in the actions cell with today's name, title, busy and error behaviour, and today's
    focus hand-off (to the row's "Open Inputs" button, else the card's first).
- **Foot:** the server's notes as today, beside the toggle.

### 1.7 Side findings (`ul.wio-notes`)

One list, one register: a 3px rule (accent, or amber for a warning), the sentence, an optional action at the
right. In order, each only when today's condition holds:

1. Additional Medicare gap (accent) with its hint.
2. The primary's early-checks sentence (amber), action link "Paycheck profiles →" to `/paycheck?section=profiles`.
3. The partner's early-checks sentence (amber), same link.
4. The entered-partner paragraph ("Your side is simulated … don’t add them again.") (accent), action button
   "Open Inputs" when `goTo` is given, with today's target.
5. The vest-income reminder shown when there is no reconciliation (accent).

### 1.8 The disclosure

Today's notes, plus the sentences that used to sit in the open: the "Each check is priced by the paycheck
profile in force on its date…" rule (once, when any grid has a start date) and, in simulated mode, the
"Simulated from …'s paycheck profile — …" sentence. The summary's count includes them.

### 1.9 Removed or renamed

The three `StatTile`s, `.withholding-partner*`, `.withholding-trap`, `.withholding-remedy`, `.withholding-cta`,
`.withholding-start`, `.recon-strip`, `.recon-matched`, `.recon-flag` and the "Open Inputs" chip leave the
component; their CSS and CSS pins go with them unless another component uses the class.

## 2. Net worth › Accounts: one way to pick, one inspector

Lane `accounts`. Files: `src/pages/NetWorthPage.tsx`, `NetWorthPage.css`, `src/components/ComparisonPicker.tsx`,
`comparisonPicker.css`, tests, guide copy. Mock: `networth-accounts.mjs`, `networth-accounts.dark.after.png`.

- **Wide layout** (`@container page (min-width: 1100px)`): the Accounts tab is two columns,
  `minmax(0, 1.4fr) minmax(0, 1fr)`. The accounts card is the picker on the left. The chart card is the inspector
  on the right: it fills the row to the accounts card's height (its plot takes the spare height), and the list
  scrolls inside its card, so the inspector stays in view. DOM order is unchanged (chart first). The accounts list scrolls inside its card and the whole tab fits one screen at
  1600×1000. No horizontal scroll in the table at any width in this layout: column widths are fixed, numeric
  headers wrap, the name column takes the rest.
- **Narrow layout:** stacked as today, chart first.
- **Search moves to the table.** The accounts card's toolbar is: search · order · grouping. `ComparisonPicker`
  gains a prop that renders the finder and the replace dialog without the chip row, the count and the Clear
  button (`chips={false}`); Spending keeps the full picker unchanged.
- **The selection reads out under the chart** (the chart card's footer): a head row with "Accounts to compare",
  "{n} of {limit} selected" (`role="status"`) and "Clear selection"; then a table with one row per selected
  account: colour swatch and name, Balance, Change ($), the change-percent column of the accounts table, and a
  "Remove {name}" button. With nothing selected it reads "No accounts selected. Select a row or search to
  compare.". Rows enter and leave with the app's existing row motion. Hovering a read-out row highlights its
  line, as hovering its table row does.
- **"View comparison ↑"** (both buttons) is hidden in the wide layout, where the chart never leaves the screen,
  and kept in the narrow one.
- Selecting, replacing at the limit, legend sync, zoom, CSV and the chart's own tools are unchanged.

## 3. Quiet rows

Lanes `rows-a` and `rows-b`. Scope and files: §3.4. Mock: `rows-shared.mjs`,
`rows-settings.dark.after-nostatus.png`, `rows-settings.dark.accounts-after-nostatus.png`,
`rows-cards.dark.after-nostatus.png`.

### 3.1 The grammar

- At rest a row shows one quiet kebab (an ellipsis icon, `aria-label="More actions for {row name}"`).
- On row hover or keyboard focus inside the row, the row's primary action ("Edit") appears beside the kebab. Its
  space is always reserved, so nothing moves. Under `(hover: none)` it is always visible.
- The kebab opens a menu with the row's other actions in today's order, a separator, then the destructive action
  in `--negative` ink, last.
- The row takes the hover wash (`--accent-wash`) on hover, focus-within and while its menu is open.
- A status pill speaks only for the exception. "Active" is not printed. A Status column whose every row is active
  is not rendered; it returns as soon as one row is not.
- The actions cell is a real table cell (`display: table-cell`), which also fixes the stepped hairlines that
  `display: flex` on `td.row-actions` causes in Settings.

### 3.2 One shared component

`src/components/RowActions.tsx` with `rowActions.css`, generalising the card roster's menu
(`CardsPanel.tsx`, `CreditCardsPage.css` `.roster-more` / `.roster-popover`), which it replaces.

- **Structure:** `div.row-actions-group` > the primary button (`.row-action-primary`), the kebab
  (`.row-action-more`, a native button with `popoverTarget`), and `div[popover="auto"].row-action-menu`
  (`role="group"`, `aria-label="More actions for {name}"`) holding the other actions.
- **The actions stay buttons** (`BusyButton .button`, or a `Link` for a navigation item) with the accessible
  names, `data-*` hooks, `aria-haspopup`, busy and inert states they have today. The component arranges
  elements; it does not re-type them. Role queries in existing tests keep resolving.
- **Behaviour:** the native popover gives light dismiss, Escape and focus return. The component adds: closing on
  any click inside the menu, ArrowUp / ArrowDown / Home / End between items, and a fixed-position fallback
  under the kebab where CSS anchor positioning is unsupported.
- **Locked rows:** when the row is locked (its table's own busy / lifted / pending rule) the kebab is disabled
  and the menu cannot open. While one of the row's menu actions is in flight the kebab shows the busy state.
- **Caret:** an action chosen from the menu leaves the caret on the row's kebab. After a delete it lands on the
  neighbour row's kebab; after Undo, on the restored row's kebab. A confirmation that anchored to a row button
  anchors to the kebab.
- **Without Popover API support** (`@supports not selector(:popover-open)`): the menu's actions render inline
  after the primary, as the rows look today, and the kebab is hidden.

### 3.3 What does not change

Drag handles, in-cell controls (segmented kinds, radios, links, row toggles), "+ New …" slots, forms, dialogs,
row motion on delete and Undo, the sticky pinned actions column, and every request.

### 3.4 Scope

Twelve tables on six pages, in two lanes.

| Lane | Table | File | Primary | Menu |
|---|---|---|---|---|
| `rows-a` | Spending categories | `settings/CategoriesCard.tsx` | Edit | Retire / Restore · Delete |
| `rows-a` | Net-worth accounts | `settings/AccountsCard.tsx` | Edit | Retire / Restore · Delete |
| `rows-a` | Card roster | `creditcards/CardsPanel.tsx` | Edit | Archive / Unarchive · Delete |
| `rows-a` | Reward categories | `creditcards/CategoriesPanel.tsx` | Edit | Hide / Show · Delete |
| `rows-b` | Comp reviews | `comp/CompReviewsPanel.tsx` | Edit | Delete |
| `rows-b` | RSU grants | `comp/RsuGrantsPanel.tsx` | Edit | Delete |
| `rows-b` | Securities | `portfolio/SecuritiesPanel.tsx` | Edit | Set price (when offered) · Delete |
| `rows-b` | Transactions | `portfolio/TransactionsPanel.tsx` | Edit | Duplicate as new · Delete |
| `rows-b` | Dividends | `portfolio/DividendsPanel.tsx` | Edit | Delete |
| `rows-b` | ESPP lots | `pages/EsppPage.tsx` | Edit | Model sale → (when unsold) · Delete |
| `rows-b` | ESPP offerings | `pages/EsppPage.tsx` | Edit | Delete |
| `rows-b` | Paycheck profiles | `pages/PaycheckPage.tsx` | Edit | Delete |

Menu items carry text labels; the Transactions and Dividends icon buttons become "Duplicate as new" and
"Delete" in the menu with the accessible names they have today.

**Status pills** change only in the four `rows-a` tables (Active / Retired, Active / Archived, Active / Hidden):
the active word is not printed, and the Status column and its header render only while at least one listed row
is not active. Informational badges elsewhere (Component, Pending, cycle, kind, disposition, In effect) stay.

**Out of scope:** rows with one action or none (vest exceptions, feed tokens, backups, activity, household
members, purchase periods, card credits and limits, budgets, bracket rows) and the reconciliation table (§1).

## 4. Portfolio › Allocation: reading first, upkeep on demand

Lane `alloc`. Files: `src/components/portfolio/AllocationPanel.tsx`, `ClassificationEditor.tsx`,
`AllocationTargetEditor.tsx`, `allocation.css`, tests, skeleton figure, guide copy. Mock:
`portfolio-allocation.mjs`, `portfolio-allocation.dark.after.png`, `…after-expanded.png`.

- **Order:** allocation card, the unclassified note, employer equity, targets, security classifications.
- **Unclassified note:** today's `.allocation-review` content as a slim advisory row with the amber rule, not a
  card. Its "Classify these N holdings" button is a plain button. It opens the classifications card, then does
  what it does today (focuses the first unclassified security).
- **Security classifications at rest:** one row: the title, the coverage sentence with its numbers in bold, and
  a button "Review classifications" with a chevron (`aria-expanded`, `aria-controls`). Open, the button reads
  "Hide classifications" and the card shows everything it shows today. The body stays mounted while hidden, so
  drafts and scroll survive. Every "Classify these N holdings" button on the view (the note, a slice's detail,
  the target editor) opens it first.
- **Targets with no targets set:** one row: the title, the empty-state sentence, and the card's action. The
  explanatory hint moves into an info hint on the title. With targets set, the card is as today.
- Requests, saves, dialogs and the chart are unchanged.

## 5. Tabs that say what is inside

Lane `badges`. Files: `src/components/shell/LocalSections.tsx`, `localSections.css`, their tests, the five pages
below, `src/components/spending/BudgetPanel.tsx` (extract only). Mocks: `tabs-*.mjs`, `tabs-*.dark.after.png`.

- **API.** The section constants stay literals (`guideContent.test.ts` reads them). `LocalSectionNav` takes a new
  optional prop: `badges?: Partial<Record<T, LocalBadge>>` with
  `LocalBadge = { text: string; tone?: 'warn' | 'info'; description: string }`.
- **Rendering.** The visible badge is `aria-hidden`, so a tab's accessible name stays its label. The tab gets
  `aria-describedby` pointing at a visually hidden span holding `description`. `warn` is amber ink on a 15% amber
  wash; `info` is muted ink on today's badge ground; both use tabular figures.
- **Indicator.** The sliding indicator re-places when a badge appears, changes or leaves.
- **Badges.** None is shown while its data is loading, absent or zero.

| Page | Tab | Badge | Tone | Description | Source |
|---|---|---|---|---|---|
| Taxes | Inputs | "{n} differ" | warn | "{n} inputs differ from your records" | the shell's `taxes:nav-flagged` snapshot (read and subscribe; no request), only when the selected year is the current year |
| Spending | Budgets | "{n} over" | warn | "{n} budgeted categories over in {month}" | the page's matrix through a pure helper extracted from `BudgetPanel`; once the panel is mounted, the count it reports |
| Portfolio | Holdings | "{n}" | info | "{n} holdings" | `holdings.holdings.length` |
| Portfolio | Allocation | "{n} to classify" | warn | "{n} securities have no asset class" | **one new read:** `fetchClassifications()` at page level, silent on failure, refreshed when classifications change |
| ESPP | Lots | "{n} to review" | warn | "{n} checks to review" | lots with warnings plus offerings with warnings (page state) |
| Comp | Vesting | "next {Mar 17}" | info | "Next vest {Mar 17}" | `schedule.tiles.next_vest.vest_date` through `dayName` |

The Spending badge is absent when the month's spending is not entered.

## 6. Spending › Budgets: meters on one scale, and a selection that carries

Lane `budgets`. Files: `src/components/spending/BudgetPanel.tsx`, `CategoryHistory.tsx`, `budgets.css`, tests.
Mocks: `budget-meters.mjs`, `budget-meters.dark.after.png`; the motion demo in the report.

### 6.1 Bullet meters

- One dollar scale for the listed rows: `max(spent, budget)` over the rows in the list.
- The fill's width is `spent / scale`. A 2px tick in `--text` marks the budget at `budget / scale`.
- Over budget: the fill is a lighter red (38% `--negative`) up to the budget and solid `--negative` past it.
  Under budget: today's fill colour. "No entry": no fill, the tick alone.
- The old overflow tick is removed; the limit tick is the position channel for every row.
- A key above the list: "Spent within the limit", "Past the limit", "Limit", "One dollar scale for the list".
- `role="meter"` and its values and text stay as they are. Fills tween their width (`--t-enter`).

### 6.2 Carry the selection

When the selected category changes (side-by-side layout only):

- a 3px accent marker at the list's left edge glides to the selected row (`--t-glide`), and the selected row
  takes the wash;
- the inspector's headline figure rolls with the app's `RollingFigure` (`--t-roll`);
- the inspector's month bars tween their widths (`--t-enter`): the bars are the same elements across
  selections;
- the title and the notes cross-fade (`--t-xfade`).

Fast changes never queue: the latest selection wins. Reduced motion: everything lands at once. The shared
inspector behaves the same on the History tab.

## 7. Planning sandboxes: the scenario bar joins the card it acts on

Lane `sandbox`. Files: `src/sandbox/SandboxPanel.tsx`, `sandbox.css`, tests (`sandboxConformance.test.ts`
included), page call sites only if the bar is placed by pages. Mock: `sandbox-keep.mjs`,
`sandbox-keep.dark.after.png`.

The "name / pin / copy link" row leaves its place under the cards and becomes the result card's footer: a
hairline, the label "Keep this scenario", then the same controls on one line (wrapping when narrow). It applies
to Paycheck › Try changes, Taxes › What-if and Projection alike. Pinning, pins as table columns, the link and
every request are unchanged.

## 8. Verification

- Per lane: its vitest paths, `tsc` on both projects, eslint on changed files.
- Controller: full vitest, `npm run build`, eslint, and a read-only browser pass on live data (branch dev server,
  GET-only proxy) comparing every changed view with its mock, in both themes, at 1600, 1280, 1024 and 390 px,
  with the unmocked "Will I owe?" states driven by fulfilled payloads in the browser.
