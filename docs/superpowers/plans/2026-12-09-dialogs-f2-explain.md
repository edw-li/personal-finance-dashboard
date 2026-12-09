# Lane F2 "Explain" (dialog surfaces, batch 3) — implementation plan (2026-12-09)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:test-driven-development for every task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** A chart selection opens an explain dialog that says more than its value: the figure, its share of a
whole, what the element is, its flows, its notes, and ‹ › to step through the chart. Every figure comes from the
chart's own option data. The metric receipt takes the same layout.

**Spec:** `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` — §3.4 (the explain dialog), §3.5 (units,
helper series, pies, sankey shares and flows, builder fields), §5.2–5.3 (other charts, the metric receipt), §8
Phase 1 F2.

**Contract:** commit `3a18542e` — `ChartSelection.explain?: SelectionExplain` with `SelectionFlow`
(`src/types/metrics.ts`), `DetailPanelRequest.size`, and `src/components/details/inDialog.ts` (`useInDialog()`,
false until lane F1's provider supplies true around a dialog's content).

**Tech stack:** React 19 + TypeScript (strict), Vitest 3 + Testing Library on jsdom (no jest-dom), plain CSS with
the app's tokens, ESLint with eslint-plugin-react-hooks 7. Per-file runs:
`npx vitest run <files> --minWorkers=1 --maxWorkers=1`; one full run at the end with `--maxWorkers=2`. Type checks:
`npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.node.json --noEmit`.

**Not this lane's files:** `DetailPanelProvider.tsx`, `details.css`, `src/components/dialog/**`,
`src/components/feedback/**` (lane F1); `paycheckSankeyOptions.ts`, `moneyFlowOptions.ts`,
`spendingSankeyOptions.ts`, `src/charts/sankey.ts` (lane F3). New CSS goes in a new
`src/components/details/explain.css`.

## Rules every task keeps

- **Cosmetic only.** No request, no backend change, no handler or write payload change. Every figure in an explain
  dialog is read from the option the chart draws (its series, its links); no figure may differ from what the
  tooltip shows for the same element. A share shows one decimal.
- **Custom adapters' values are left alone.** The eleven cards with their own `selectionAdapter` keep their values
  exactly; they gain the layout and "About this chart" only.
- **Names.** "Explain selection", "Clear selection", "Show details", "Pinned: {label}", the article's
  "{label} selected values" and "About this number: {label}" keep their exact words. New controls take new names:
  "Previous: {label}" / "Next: {label}" ("Previous" / "Next" at the ends).

## Decisions taken in this plan (reported at the end)

- **E1. The figure** is the selection's first value when it carries a unit. A value without a unit is not a
  figure: the table twin's row selections (`selectionFromRow`, CSV cells, no units — spec §3.5 scopes units to
  `selectionFromOption`) keep today's receipt list with no figure block. *Amended:* the figure is the clicked
  series (C4); a row's numbers take the card's units (review round 2, minor 2), its label cell still leads it, so
  a row keeps the list and no figure block.
- **E2. The clicked series comes first.** On a multi-series axis chart the generic adapter lists the clicked
  series' value first (the figure), then the other series in series order, as today.
- **E3. One axis.** The generic adapter lists only the series on the clicked series' own x axis (the Spending
  small multiples put one category per grid; their axis tooltip shows that grid's series alone).
- **E4. Markers.** A scatter datum `[category, y]` resolves its category on the axis (today it read the marker's
  own index as a category index, so a buy marker showed another week's values). A datum carrying `events` (the
  app's `ChartEventPoint` / `RugPoint`) annotates its category — its `y` is where it rides the line, so it is not
  listed; any other scatter (the projection's dots, the live ping) lists its own value first.
- **E5. `explainValue` on a datum** (`figure` in the first draft, renamed by C4). Where a chart draws geometry
  rather than the figure its tooltip reports — the movers' magnitudes (a loss drawn as a positive bar), the
  waterfall's step heights (a credit-driven step), the ladder's bracket spans (the tooltip leads with the rate) —
  the builder adds `explainValue` beside `value`, the way the vesting chart already carries `estimate` on a datum.
  The adapter reads `explainValue` before `value`. echarts ignores the key; nothing drawn changes. Its sibling
  `explainNote` (review round 2, minor 3) carries the words a tooltip qualifies a datum with.
- **E6. Sankey wholes. — Withdrawn (C5):** a node's share is F3's builder field, copied as given. *As first
  planned:* a node's share is of the depth-0 total. Depth 0 is a node's explicit `depth: 0`, or, for
  a node without one, no incoming link (echarts' own placement). The whole is named after the one depth-0 node;
  with several, after the node that collects every one of them (Money flow's Gross income) when there is one; else
  the sources joined with " + " (three or fewer) or "all N sources". The whole itself shows no share.
- **E7. A node's total** is its datum's `value` when it has one (the figure the builders' tooltip factory echoes),
  else echarts' own `max(in, out)`. Flow shares divide by that total. A link's share line divides by its source's
  outflow; its From/To rows show each end's total and this flow's share of that end's outflow / inflow.
  *Amended (C5):* a link's share, and each From/To share, divides by that end's total as above, not its flows.
- **E8. Pie shares. — Replaced (I12):** the share is the click's own `percent / 100`, "… of {shareOf}". *As
  first planned:* `value / sum` of the slice's own ring, "… of the total".
- **E9. Arrow keys** step while focus is on the dialog itself or on the ‹ › buttons, never elsewhere (no widget
  loses its own arrow keys). A document `keydown` listener checks that the event's target sits in the dialog that
  holds this chart's content: no provider change.
- **E10. Context through portals.** ChartCard's selection content reaches the dialog by a portal from the page's
  React tree, so F1's provider context cannot reach it: ChartCard supplies `InDialogContext` `true` around that
  portal (and around the inline selection while expanded, a native dialog too).

## Binding decisions from the independent review (2026-12-09, spec §10.2) — as built

These override the spec's first draft and the decisions above where they differ; the code follows them.

- **C3 — units reproduce the tooltip.** `selectionUnit?: SelectionUnit | Record<string, SelectionUnit>`,
  `SelectionUnit = { unit: 'USD' | 'ratio' | 'percent' | 'count'; precision?: number }`, describing the series
  DATA (replaces the string units). `formatSelectionValue` (utils/metricReceipt.ts) prints the tooltip's string.
  Every card's entry lives in `src/charts/selectionUnits.ts` (`SELECTION_UNITS`, `SHARE_OF`); pages pass the
  entry, never a literal. `selectionUnits.test.tsx` holds each of the 22 cards to its tooltip, and its page to
  the entry; `mounts.audit.test.ts` fences `selectionUnit` on every generic card, nested ones included.
- **C4 — the figure is the clicked series** (`selection.series`), never `values[0]` (E1 amended). The datum key a
  builder sets beside drawn geometry is `explainValue` (E5 renamed): the movers, the tax waterfall, the ladder.
- **C5 — sankey shares come from the builders.** A node's share is F3's `share: { value, of }`, copied as given;
  E6's computed depth-0 whole is withdrawn. A link's share and a flow row's share divide by a node's own drawn
  `value` (E7 kept for the total; `max(in, out)` only where a node has none).
- **C6 — context through portals** (E10 as planned): ChartCard wraps the portaled selection in
  `InDialogContext` true. Inside a dialog a ChartCard pins inline, offers no Show details, no Expand, no Export
  menu (I17, I11) — its Table twin stays.
- **I12 — pies.** The share is the click's own `percent / 100` (E8 replaced); `of` is the card's `shareOf`
  ("tax", "the month"). A ‹ › step has no click, so it seats the slice as echarts' percent does.
- **M10 — stepping.** No ‹ › on inline selections; steps stay inside the zoom window (the preset or the
  reader's); the figure block is a polite live region.
- **M16 — the way back.** A dialog a click on the canvas opened returns focus to "Show details".

## Task 1 — the generic adapter formats, skips helpers, reads markers and figures (`src/charts/selection.ts`)

Files: `src/charts/selection.ts`, `src/charts/selection.test.ts`.

- [x] Failing tests first:
  - a unit (`SelectionUnit`, C3 — the first draft's string units are gone) lands on every value; a per-series map
    (`{ Shares: { unit: 'count' }, default: { unit: 'USD' } }`) picks by name and falls back to `default`; a series
    named `toString` takes the default, not `Object.prototype`'s;
  - a `silent: true` series (the waterfall's placeholder) and a `tooltip.show: false` series never become rows;
  - the clicked series' value is first;
  - only the clicked series' own x axis contributes (two grids);
  - a `[category, y]` marker with `events` pins its category's values and lists no own row; the live ping
    (`[category, y]`, no `events`) lists its own value first; a projection dot lists its own value first;
  - `explainValue` is read before `value`; a horizontal `[x, category]` datum reads `x`, never the label (by the
    axis that holds the value — review round 2, minor 4);
  - a pie slice gets `explain.share` from the click's percent (I12; E8's ring sum is replaced); its value is
    labelled with the slice;
  - an empty element name falls through to the next label source.
- [x] Implement; keep every existing test passing.

## Task 2 — sankey nodes and links explain themselves (`src/charts/selection.ts`)

- [x] Failing tests on synthetic options (the three real builders are F3's; the tests carry F3's fields):
  - a node: its total (datum `value`, else `max(in, out)`), `explain.share` copied from F3's `share` (C5 — the
    depth-0 whole of the first draft, with its one-source / collector / several-sources naming, is withdrawn);
  - `explain.flows`: incoming / outgoing from the links, largest first, each share of the node's total; a node
    without a `value` still selects (it used to return null);
  - a link: share of its source's outflow, `of` the source; From/To rows (each end's total, the flow's share);
  - `description` → `about` (`aboutScope: 'element'`), `notes` (string or list) → `notes`; a link's
    `description` → `about`; links that name nodes by index resolve.
- [x] Implement.

## Task 3 — stepping (`src/charts/selection.ts`)

- [x] Failing tests: `anchorFromEvent` resolves the series; `stepFromOption` steps `dataIndex ± 1` skipping the
  selected series' nulls, stops at the ends (null), names the neighbour the way a click would (datum name, x
  category, y category), steps sankey nodes in data order and links in link order, pie slices in order.
- [x] Implement.

## Task 4 — builders carry `explainValue` (E5)

Files: `src/components/networth/netWorthChartOptions.ts` (+test), `src/charts/waterfall.ts` (+test),
`src/components/taxes/taxChartOptions.ts` (+test).

- [x] Failing tests: each movers datum carries `explainValue: delta` (signed) beside its magnitude; each waterfall
  Amount datum carries `explainValue: amount`; each ladder bracket datum carries `explainValue: rate`; through
  `selectionFromOption`, a loss reads negative and a bracket reads its rate.
- [x] Add the key; update the one waterfall assertion that pins the datum's exact shape.

## Task 5 — the explain layout (`SelectionDetail.tsx`, `explain.css`)

Files: `src/components/details/SelectionDetail.tsx`, new `src/components/details/SelectionDetail.test.tsx`, new
`src/components/details/explain.css`, `src/components/details/MetricInspector.test.tsx` (its one SelectionDetail
row assertion moves: the first value is now the figure).

- [x] Failing tests: the figure (formatted, label under it), the share line ("23.5% of Gross pay"), About (headed
  "About this chart" only for `aboutScope: 'chart'`), the receipt list = Scope + the rest of the values, formatted;
  Comes from / Goes to tables (amount, share, largest first); a link's From/To rows; Notes; the calculation
  disclosures unchanged; Explain selection / Clear selection unchanged; parts with no content render nothing; a
  row selection (no units) keeps the plain list with no figure.
- [x] Implement with the Tax tables' figures sub-card language (`.form-subcard`'s accent-tinted border and fill),
  tokens only, two-class selectors over details.css's `.selection-detail p` / `h3`.

## Task 6 — ChartCard: units, About this chart, size, inside a dialog

Files: `src/components/ChartCard.tsx`, `src/components/ChartCard.test.tsx`, `src/charts/selection.ts`
(`withChartAbout`).

- [x] Failing tests: `selectionUnit` reaches the generic adapter's values (formatted in the dialog); a selection
  without `explain.about` shows the hint under "About this chart" (default render and `renderSelection` both); one
  with element text keeps it; `inspect()` opens with `size: 'm'`; inside `InDialogContext` `true` a click pins
  inline, opens nothing, offers no Show details; the portaled content sees `useInDialog() === true` (a nested chart
  pins inline instead of stacking a dialog).
- [x] Implement.

## Task 7 — ‹ › stepping in ChartCard

- [x] Failing tests: a generic chart's dialog header carries "Previous: {label}" / "Next: {label}"; pressing Next
  re-runs the selection (title, pin row "Pinned: {label}", onSelectionChange); at an end the control is
  `aria-disabled`, named "Previous" / "Next", never natively disabled, and a press does nothing; ArrowRight /
  ArrowLeft on the dialog itself step, inside a field (or with a modifier) they do not; a custom adapter shows no
  ‹ › (the first draft's `selectionStep` opt-in was not built — no adapter asked for it); the panel-context
  render-loop guard still holds.
- [x] Implement: a stable actions host (the `detailHost` idiom), the live buttons portaled into it; the step reads
  the anchor kept with the pin. *As built after review round 2:* the host joins the open dialog by
  `update(id, { actions })`, not in the open request, and only while there is something to step.

## Task 8 — `selectionUnit` on the 22 cards, and a fence

Files: the 19 generic cards and 3 sankeys (spec §3.5 list), `src/charts/mounts.audit.test.ts`.

- [x] Failing fence: every `<ChartCard` (nested ones included) without a top-level `selectionAdapter` or `onClick`
  passes `selectionUnit`; the walk finds at least 22.
- [x] Add the prop, each from the chart's tooltip unit (report lists the evidence per card).

## Task 9 — MetricInspector in the explain layout (§5.3)

Files: `src/components/details/MetricInspector.tsx`, `MetricInspector.test.tsx`.

- [x] Failing tests: the value sits in the figure block, the definition is the About paragraph after it (title
  attribute kept), then the rows; every part it shows today still shows; nothing added; `MetricInfoButton` opens
  with `size: 'm'`.
- [x] Implement.

## Task 10 — gates

- [x] One full `npx vitest run --maxWorkers=2`; fix what this lane broke (tests asserting raw values become
  formatted — named in the commit). *Review round 2:* the controller runs the full suite; this lane runs its own
  suites and every file that imports ChartCard, SelectionDetail, MetricInspector or selection.ts, in one process.
- [x] `tsc` app + node; ESLint on every touched file against the baseline (1 old warning: MetricInspector.tsx
  react-refresh).

## Acceptance checks

- Click → dialog: figure = tooltip lead for that element on every one of the 22 cards' element kinds; shares one
  decimal; a sankey node's flows equal its links and each table's shares sum to 100% ± 0.1.
- ‹ › and the arrow keys step and the pin follows; quiet at the ends.
- Inside a dialog no chart stacks a second dialog.
- No raw number in any generic selection, nor in a Table twin row the generic row reader reads.

## Notes for the integrator (filled in at the end)

- F3's builder fields the adapter reads: node `share: { value: number (0..1), of: string }` (copied as given; a
  malformed one is ignored), `description: string`, `notes: string[] | string` (verbatim, figures included —
  review I13); link `description: string`. `kind` is not read. A node's drawn `value` is the total its flow
  shares divide by.
- F1's `<Dialog>` portals page-owned children too: like ChartCard, it must provide `InDialogContext` `true` around
  them itself, because React context follows the React tree, not the DOM.
- The ‹ › pair travels in the open dialog's `actions` (a stable slot, the detail-host idiom), set by
  `update(id, { actions })` while the dialog is on top and has a neighbour to step to — never in the open request,
  so nothing that comes and goes with the dialog re-opens a closed one. F1's header renders `actions`; the pair
  are F1's `BusyButton`s with `.dialog-icon-button`, as its Back and Close are. The arrow keys find the dialog as
  the content host's `[role="dialog"]` ancestor and step only while that element itself, or the pair, holds the
  caret.
- M16 relies on `update(id, { returnTo })` overwriting the way back, and on the provider returning focus there
  when the caret is lost. P1-1: a canvas pin always names Show details (a browser focuses `<main>` on the
  mousedown, so the caret is never "lost" there).
- Every explain open passes `size: 'm'`; MetricInfoButton too.

## Review round 2 — as built (2026-12-09)

The second review found no criticals; these are its required fixes and the quality items, each with its test.

- **P1-1 — the way back, by where the pin came from.** A press on the canvas focuses the focusable `<main>` in a
  browser, not `<body>`, so the caret-lost rule sent focus to `<main>`. Both canvas branches now always name Show
  details (or the flag that names it once drawn); a Table twin row and a ‹ › step keep the caret-lost rule; a
  selection the page sets opens with Show details as its way back. Tested inside `<main tabIndex={-1}>` with
  `installRealisticFocus()`.
- **P1-2 — D20.** "Explain selection" dispatches the selection without its `explain` block, so the assistant's
  context and a saved finding keep their shape; the values keep `unit`/`precision` and the signed figures.
- **P2-1 — the live region names its element** (a visually hidden "{label}: " first), so a ‹ › step is announced
  with what it landed on.
- **Minor 2 — table rows take the card's units.** `selectionFromRow` prints each plain-number cell in its
  column's unit (a map's key, else its default); text cells stay text. The registry names the columns that are
  not their chart's unit (Vesting's Shares, ESPP's purchase and sale shares, the ladder's Bracket / From / To), and
  the three page-adapter cards with a generic Table twin pass a table-only entry; `mounts.audit.test.ts` fences
  every card whose rows the generic reader reads. Caveat: a map's key names a column and a series alike, so a
  grant named exactly "Shares" would read its chart value as a count.
- **Minor 3 — qualifiers reach the dialog.** `explainNote` on a datum: the vesting estimate ("Estimated at today’s
  quote (est.)", the tooltip's mark), the drill's and the projection trend's provisional snapshot (the tooltip
  head's sentence). The Net worth stack's own month adapter reads the head's helper (`provisionalHead`), so Share
  % says it too. Drawn values unchanged.
- **Minor 4 — a pair is read by the axis that holds the value**, so a horizontal `[value, category]` pair never
  prints its category as money.
- **Quality:** the ‹ › slot only while there is something to step (no empty `.dialog-actions`); neighbours and the
  keydown listener only while the dialog is on top; the ‹ › are F1's `BusyButton` + `.dialog-icon-button` (a
  straight swap; `.explain-step-button` is gone); `pieShare` is pinned against echarts' own `getPercentSeats`
  (fuzzed); a count's precision is fixed decimals; the long one-liners in `selection.ts` are wrapped;
  `sourceTags.ts` states its brace-counting limit; MetricInspector's re-export comment names its real importers.
- **Follow-ups (not built):** the custom adapters with qualifiers of their own (Overview › Net worth trend and
  Recent spending, Spending's bars, the tax trend) carry no `explain.notes` yet; ChartCard's open effect re-opens a
  closed dialog when its request's identity changes (a title change) — pre-existing, kept.

## Review round 3 — as built (2026-12-09)

Three items: the custom adapters' qualifiers, decision D23, and the Taxes lane review's question about the
composition test under the provider. Both round-2 follow-ups are built here.

- **The custom adapters' qualifiers reach the dialog.** Each note is the tooltip's own words, read from the helper
  the tooltip reads, so the two cannot drift. Drawn values and figures are unchanged.
  - `explainNotes(...notes)` (`selection.ts`) is what a custom adapter spreads: `{ explain: { notes } }` with empty
    and repeated notes dropped, `{}` when none is left.
  - `periodSentence(month, todayIso, partly)` (`partlyEntered.ts`) is the period head's note as a sentence, `null`
    for a whole month. The Period column (`periodColumnFor`) reads it too.
  - Overview › Net worth trend: `netWorthTrendNotes(ts, index)` is `provisionalHead(ts)`'s sentence. The trend's
    tooltip head now reads `provisionalHead` too, with the same words as before.
  - Overview › Recent spending: `recentSpendNotes(month, notEntered, { todayIso, flowsDue })` gives the period
    sentence, plus "Not entered" for a month the tooltip marks "(not entered)". One constant serves both.
  - Spending's bars: `spendingBarsNotes(month, { todayIso, flowsDue })`, through the bars card's own
    `barsSelection`, so a canvas pin, a Table row and `?month=` all carry it. Savings rate keeps `periodSelection`,
    because its tooltip draws every month whole.
  - The tax trend: `trendYearNotes(year, today)` gives "Estimate (in progress)" for a year still running, through
    CompositionPanel's `selectYear`. `ESTIMATE_STATUS` is the tooltip head's `ESTIMATE_NOTE` as a sentence, and the
    CSV's status cell reads it too.
  - Tests cover each helper and builder, and the pages through the inline selection (page tests render without the
    provider): Overview's trend and bars, Spending's bars from a row and from `?month=`, and Taxes' `?comp=`.
- **Decision D23: a closed explain dialog never reopens by itself.** ChartCard keys its open effect by scope and
  selection id (`shownKey`).
  - A selection the page sets opens its dialog once per id in a scope.
  - The same id again leaves a closed dialog closed. That covers a refetch's new object, a title that follows the
    data, a section shown again, and an Expand put away. An open dialog takes the new words through
    `update(id, words)`, which reopens nothing and leaves a dialog opened over it in place.
  - The reader's own acts open it whatever was shown: a click, Show details, a Table row, ‹ ›. A pin shown inline in
    Expand counts as shown. A cleared selection makes its id new again.
  - An unmount forgets what was shown (a `[]` cleanup). In development, StrictMode's rehearsal mount therefore
    opens what its first mount opened. Without it, a `?month=` arrival never opened under `npm run dev`; production
    was unaffected.
  - Per page that passes `selection=`, these re-ran the old effect with no act of the reader's:
    - Spending's bars: the period selection is rebuilt on every matrix refetch, on the coverage answer and when today
      rolls over; the title follows the top-N count.
    - Projection: `readout(selectedIndex)` is a new object every render (sandbox runs, the legend,
      window/log/dollars, revalidation); the panel id follows the dollars toggle; the scope follows the start month
      and years.
    - Taxes › composition: `selectYear(...)` is a new object on every page render, a keystroke in a field included,
      and on every refresh.
    - Allocation: the selection is state the reader alone sets; its title follows the dimension and its scope the
      data.
    - Cards without `selection=` re-ran it only for a title that follows the data (Net worth's movers), an Expand and
      a section.
  - One assertion changed. "pins a source-backed selection and expands the same live canvas…" expected the dialog
    back once Expand was put away; it now stays closed and Show details opens it. In a browser the modal blocks
    Expand, so the reader had already closed the dialog.
  - Known consequence: a page that re-picks the same id through its own control (Allocation's aside, the same slice
    after a close) no longer reopens the dialog. Show details does.
- **The Taxes lane review: the composition test under the provider.** "pins a year beside the unchanged trend…"
  fails under `DetailPanelProvider` only on a locator. The dialog's subtitle repeats the card's title, as main's
  dock did, so `getByText('Tax composition by year')` finds two.
  - What the reader sees matches main. The dialog (the dock on main) holds the year's figures, its return link and
    its breakdown donut. The trend stays mounted with both years and the pin on its card, and `?comp=` stays in the
    URL.
  - The inline test stays as it is. A separate test pins the dialog under the provider.
  - That test found one change from main. The page's own Clear selection left the dialog open over nothing; main's
    dock also stayed open and empty, but a modal blocks the page. A selection the page lets go now takes its dialog
    with it.
  - The close is asked from `getSnapshotBeforeUpdate` (`<LetGo>`), before that commit takes the detail out of the
    dialog. The exit fade therefore copies the dialog as the reader saw it, not a header over an empty body. It is
    the means F1's `<Dialog>` takes for review I-1, and it covers a scope change too.
- **Notes for the integrator.** D23 relies on `update(id, …)` doing nothing for an absent id and leaving entries
  above in place. `<LetGo>` relies on `close(id)` doing nothing for an absent id, and on the provider copying the
  dialog as `close` runs (`beginDialogExit`). The tests ran on e43277b5's provider. Read at c0317ae8 (F1 rounds
  1–2), the provider keeps all three, and F1's rounds touch none of this lane's files.
- **Follow-ups (not built):**
  - The Overview trend's Table twin row has no provisional note (the generic row reader).
  - Recent spending's Table carries a Period column, not notes.
  - Savings rate's dialog has no period note; it is one line into `periodSelection` if wanted.
  - The unit-map key collision and the "Unavailable" empty cells are on the coordinator's list.
