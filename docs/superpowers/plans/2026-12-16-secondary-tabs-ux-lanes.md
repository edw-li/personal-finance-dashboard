# Secondary tabs UX: lane plans (2026-12-16)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this
> plan lane by lane. Each lane is one implementer in its own worktree; the controller reviews, integrates and
> verifies.

**Goal:** Ship the six approved UI ideas (and the two mocked "same problem" sections) on the secondary tabs,
frontend only.

**Architecture:** One integration branch, `feat/secondary-ux`, carrying the spec and this plan. Eight lanes in
two waves, each in its own worktree and branch, integrated by cherry-pick. Wave 2 branches from the integration
branch after wave 1 is in.

**Tech stack:** React 19, TypeScript, Vite 6, vitest + Testing Library (jsdom), plain CSS with tokens.

Spec: `docs/superpowers/specs/2026-12-16-secondary-tabs-ux-design.md`. Read it whole first; § numbers below are
its sections. Line numbers are as of the base commit; re-read before editing.

| Wave | Lane | Branch | Worktree | Spec |
|---|---|---|---|---|
| 1 | wio | `feat/secondary-ux-wio` | `.worktrees/sx-wio` | §1 |
| 1 | rows-a | `feat/secondary-ux-rows-a` | `.worktrees/sx-rows-a` | §3 |
| 1 | badges | `feat/secondary-ux-badges` | `.worktrees/sx-badges` | §5 |
| 1 | alloc | `feat/secondary-ux-alloc` | `.worktrees/sx-alloc` | §4 |
| 2 | accounts | `feat/secondary-ux-accounts` | `.worktrees/sx-accounts` | §2 |
| 2 | budgets | `feat/secondary-ux-budgets` | `.worktrees/sx-budgets` | §6 |
| 2 | sandbox | `feat/secondary-ux-sandbox` | `.worktrees/sx-sandbox` | §7 |
| 2 | rows-b | `feat/secondary-ux-rows-b` | `.worktrees/sx-rows-b` | §3 |

## All lanes

- **Cosmetic only (§0).** Nothing under `backend/`. No request, payload, schema or computation changes. A
  page's save, delete, undo and reload run exactly as before; you change what is seen and where.
- **The mock is the look.** Open your lane's screenshots with the Read tool before you write CSS, and read the
  mock source for the CSS values. Paths are in the spec's header. They hold real household figures: never copy
  a figure or a name from them into code, tests, comments or commits. Tests use invented figures and names.
- **Your worktree is your world.** Edit and run only inside your worktree (absolute paths under it). Never
  `cd` into another worktree or the main checkout, and never edit files outside your lane's list without
  saying so in your report.
- **Commands** (run from your worktree root):
  - vitest: `npx vitest run <paths> --minWorkers=1 --maxWorkers=1`. Run your new and touched test files and
    the directories of the files you edited. Do not run the whole suite; the controller does.
  - tsc: `npx tsc -p tsconfig.app.json --noEmit` then `npx tsc -p tsconfig.node.json --noEmit`. Never
    `tsc -b` (the build info is shared between checkouts through the node_modules junction).
  - eslint on the files you changed: `npx eslint <files>`. 0 errors; do not add warnings.
  - The machine is short on memory. Run one heavy command at a time. If a command is killed, wait a minute
    and run it once more.
  - Do not start a dev server or a browser; the controller does the live checks.
- **jsdom has no layout, no `animate`, no Popover API behaviour and no container queries.** Existing tests must
  keep passing unless the spec changes what they pin; then change the test and name the spec section in it.
  CSS that cannot be exercised in jsdom is pinned as text in the directory's `*Css.test.ts`, as its neighbours
  are.
- **Motion:** tokens only (`--t-*`, `--ease-out`, `MOTION_MS`). Every animation is gated by
  `prefers-reduced-motion: no-preference` or reads a token the reduce block zeroes. A JS animation checks
  `prefersReducedMotion()` (`src/components/useReducedMotion`) and `typeof el.animate === 'function'`.
- **Skeletons and the guide** (§0.6, §0.7): search `src/components/skeletonMetrics.ts` and `src/guide/` for your
  view before you finish.
- **No dead code.** A class, rule, pin or helper your change orphans is removed with it.
- **Git:** small, meaningful commits on your lane branch, subject in the repo's style (a sentence saying what
  the user now sees). Never `--no-verify`, never `git stash`, no pushes, no merges, no rebases.
- **Final report** (your last message):
  1. what you built, against the spec's sections;
  2. the commits (sha, subject);
  3. the files you touched;
  4. the tests you ran, with counts;
  5. any deviation from the spec, with its reason;
  6. anything you could not finish or could not verify without a browser;
  7. what a reviewer should look at first.

## Lane wio: "Will I owe?" (§1)

Files: `src/components/taxes/WithholdingPanel.tsx`, `src/components/taxes/reconciliation.ts` (+ test),
`src/components/taxes/taxes.css`, `src/components/taxes/taxesCss.test.ts`,
`src/components/taxes/WithholdingPanel.test.tsx`, `src/pages/TaxesPage.test.tsx` (only where it reads this
card), `src/components/skeletonMetrics.ts` if the Taxes summary reserves this card's height.

1. **Pure helpers first** (testable without the component), in a new `src/components/taxes/withholdingTrack.ts`
   (+ test):
   - `trackGeometry({ liability, ytd, projected, harbor })` returns the segments (kind `sofar` | `tocome` |
     `gap` | `over-sofar` | `over-tocome`, each with a `grow` number), the scale, the liability tick position
     (refund only) and the harbor tick position with its label side, per §1.2. Inputs are the server's decimal
     strings; `liability === null` returns null. Clamp everything to the track.
   - `effectBar(value, max)` returns `{ side: 'down' | 'up', pct } | null` (null under half a dollar), per §1.6.
   - `sharedPaycheckDetail(rows, year)` returns the detail every paycheck-sourced row of a person shares, or
     null, per §1.6.
   - In `reconciliation.ts`: `matchedParts(value)` → `{ label, value, tone } | null` (and `matchedFace` built on
     it), `effectShort(value, atReference)` → the figure without the trailing word.
2. **Split the component.** `WithholdingPanel.tsx` is 913 lines. Keep the feed, the Apply write and the
   props where they are; move the drawn parts into siblings in `src/components/taxes/withholding/`:
   `Verdict.tsx` (kicker, figure, words, sub line), `Track.tsx` (bar, ticks, legend), `ActionCard.tsx`
   (§1.5), `ReconciliationTable.tsx` (§1.6, from today's `ReconciliationStrip`), `Notes.tsx` (§1.7). Each takes
   server objects and callbacks, holds no fetch.
3. **States.** Build and test every state in §1.2–§1.5: owing with checks left; owing with none left; refund;
   even; refused year (with and without `goTo`); split with both legs owing, with one refund and one shortfall,
   and with the checks spent; partner simulated, partner entered, no partner; no reconciliation; a
   reconciliation with no flagged row, with every row flagged, with a mix.
4. **Reconciliation table** (§1.6): the toggle's state is local and starts closed. Keep the row key, the
   row's `aria-label`, the Apply chip's name, title, busy, inert and error line, and the focus hand-off in
   `writeVestIncome` (it looks up `[aria-label^="Open Inputs"]`; the chevron button keeps that name). A row
   click must not fire when the click came from a button inside the row.
5. **Info hints** all survive: the heading's, the balance's (kicker), the tax tile's (legend total), the
   withholding tile's (legend key), the recon heading's, the Medicare gap's, the two or three harbor hints in
   the disclosure, the jurisdiction and payroll hints (§1.4).
6. **Figure.** Use `RollingFigure` for the verdict only if its API gives the small-`$`, small-cents look
   without changing `RollingFigure`; otherwise draw the figure statically. Do not edit `RollingFigure` or
   `StatTile`.
7. **CSS** in `taxes.css` under a "Will I owe?" banner comment, prefix `wio-`, ported from `wio.mjs`. Reuse
   `.tax-breakdown-bar`, `.badge`, `.eyebrow`, `.drill-hint`, `.data-table`, `.recon-table`, `.recon-scroll`,
   `.recon-figure`, `.recon-detail`, `.recon-source`, `.recon-actions` where they still fit. The answer grid
   collapses to one column under a 760px container (`@container page`). Remove the rules §1.9 orphans and
   their pins; add pins for the new ones.
8. **Copy** is exactly the spec's. Sentences that exist today keep their words.

Reviewer's first look: the state matrix tests; that no figure is computed in the browser beyond geometry;
keyboard path through a reconciliation row; nothing from §1.9 left behind.

## Lane rows-a: quiet rows, component + Settings + Credit cards (§3)

Files: new `src/components/RowActions.tsx`, `src/components/rowActions.css`, `RowActions.test.tsx`,
`rowActionsCss.test.ts`; `src/components/settings/CategoriesCard.tsx`, `AccountsCard.tsx`, `settings.css`;
`src/components/creditcards/CardsPanel.tsx`, `CategoriesPanel.tsx`, `roster.css`, `categories.css`;
`src/pages/CreditCardsPage.css`; their tests and CSS pin files; `src/components/feedback/useDeleteWithUndo.ts`
only if the caret rule (§3.2) cannot be met from the call sites.

1. **`RowActions`** (§3.2). Suggested shape:
   ```tsx
   <RowActions name={category.name} locked={rowLocked} busy={rowBusy}
     primary={<BusyButton data-edit … >Edit</BusyButton>}>
     <BusyButton … >Retire</BusyButton>
     <RowActions.Danger><BusyButton data-delete … >Delete</BusyButton></RowActions.Danger>
   </RowActions>
   ```
   Children are the caller's own buttons, so names, handlers, `data-*` hooks and busy props stay at the call
   site. The component adds the classes, the kebab (lucide `Ellipsis`, 16px), the separator before the danger
   group, the popover (`popover="auto"`, a `useId` id), close-on-click, arrow keys, the anchor fallback and the
   no-Popover fallback. The kebab is a native `<button disabled={locked}>` like the roster's.
2. **CSS** from `rows-shared.mjs`, renamed (`qr-` → `row-action-`), in `rowActions.css`: the reserved,
   hover-revealed primary; the kebab as a quiet 28px icon button; the menu box (the roster popover's look);
   menu rows; the danger ink; the separator; the row wash on `tr:is(:hover, :focus-within,
   :has(.row-action-menu:popover-open))`. Reduced motion and `(hover: none)` per §0.
3. **Caret rules** (§3.2). Read `useDeleteWithUndo.ts` (the index-among-focusables logic, lines ~42–51,
   164–178, 234) and each table's `focusAfter`. Make "delete from the menu" land on the neighbour's kebab and
   Undo on the restored row's kebab. Prefer a `data-row-more` hook on the kebab and call-site changes; touch
   the hook only if that cannot work, and keep its existing tests green.
4. **Apply to the four tables** (§3.4). In each: wrap the actions, drop `display:flex` from the `td`
   (`settings.css:203-213`), print the status pill only for the exception and render the Status column only
   when a listed row is not active. The roster's own `.roster-more` / `.roster-popover` markup and CSS are
   replaced by the component; `.roster-actions` / `.categories-actions` inner wrappers go if nothing else
   needs them.
5. **Tests.** Keep every existing role query passing where the button still exists with its name. Rewrite the
   structure checks the inventory lists (`CategoriesCard.test.tsx:434-440`, the roster badge check at
   `CreditCardsPage.test.tsx:1920-1921`, the Dining order check at `3543-3556`, `manageCss.test.ts`,
   `settingsCss.test.ts`). New: `RowActions.test.tsx` (structure, names, locked, close on click, arrow keys,
   danger last) and status-column tests per table.

Reviewer's first look: caret after delete and Undo; a locked row cannot open its menu; the Status column
appearing and leaving; no `display:flex` left on a `td`.

## Lane badges: tab badges (§5)

Files: `src/components/shell/LocalSections.tsx`, `localSections.css`, `LocalSections.test.tsx`;
`src/pages/TaxesPage.tsx`, `SpendingPage.tsx`, `PortfolioPage.tsx`, `EsppPage.tsx`, `CompPage.tsx` and their
tests; `src/components/spending/BudgetPanel.tsx` (extract and report only); a new
`src/components/spending/budgetOver.ts` (+ test).

1. **`LocalSectionNav`**: add `badges` (§5). Render `<span className="local-section-badge" data-tone=…
   aria-hidden="true">` inside the tab and a visually hidden description span outside the tablist's buttons,
   referenced by `aria-describedby`. Keep the existing `badge?: ReactNode` field of `LocalSection` working.
   The indicator effect (lines ~188–208) re-places when the badges change: add a stable key of the badge
   texts to its dependencies. Tests: name unchanged, description wired, tones, indicator re-place, no badge
   when the map has no entry.
2. **CSS**: replace the bare `[role=tab] > span` rule with `.local-section-badge` rules (from `tabs-taxes.mjs`).
3. **Taxes**: read `getSnapshot(TAX_FLAG_SNAPSHOT)` and subscribe with `onSnapshotChange`
   (`src/components/shell/navTasks.ts` is the pattern; export the value's type from there). Badge only when
   `selectedYear === currentYear()`, the snapshot's year matches and `count > 0`. No request.
4. **Spending**: move the row and over-count logic (`BudgetPanel.tsx` ~272–361: `activeBook`, opening index,
   rows, `overCount`, not-entered state) into pure functions in `budgetOver.ts`, used by the panel and by the
   page. The page computes the default-month count from its matrix; `BudgetPanel` reports
   `{ over, month, entered }` through a new optional callback whenever they change (the `onDefaultMonth`
   pattern), and the page prefers the reported value once it has one. The panel's output must not change:
   its existing tests stay green untouched.
5. **Portfolio**: Holdings from `holdings.holdings.length`. Allocation: one `fetchClassifications()` in the
   page's load, kept in state, failure ignored (no banner, no badge), re-read when `onClassificationsChanged`
   fires; count with `isUnclassified` from `classificationRows.ts`. This is the batch's one new request.
6. **ESPP**: lots with warnings plus offerings with warnings. **Comp**: `schedule?.tiles.next_vest?.vest_date`
   through `dayName` (`src/utils/timeWords.ts`).
7. Page tests: one per page for the badge appearing with its description, and one for its absence.

Reviewer's first look: tab names unchanged for assistive tech and tests; `guideContent.test.ts` still reads
the section literals; BudgetPanel's behaviour identical; exactly one new request in the batch.

## Lane alloc: Portfolio › Allocation (§4)

Files: `src/components/portfolio/AllocationPanel.tsx`, `ClassificationEditor.tsx`,
`AllocationTargetEditor.tsx`, `allocation.css`, their tests and `allocationCss` pins if present,
`src/components/skeletonMetrics.ts` (Portfolio allocation), guide copy.

1. **Order** the workspace's children per §4. Employer errors and the classification error banner travel with
   their cards.
2. **Unclassified note**: restyle `.allocation-review` (no `.card`), amber rule, plain button.
3. **Classifications card**: the collapsed row and the toggle live in `ClassificationEditor`; its handle gains
   `open()` and `focusUnclassified()` opens before focusing. The body stays mounted (`hidden`). The toggle's
   label, `aria-expanded` and `aria-controls` per §4. Opening from "Classify these N holdings" scrolls the card
   into view under the sticky header as today.
4. **Targets empty state** in `AllocationTargetEditor`: one row; the hint becomes an `InfoHint` on the title.
5. **CSS** from `portfolio-allocation.mjs`, prefix `allocation-` (no `alloc2-`).
6. Tests: collapsed at rest (controls not shown), toggle opens and closes, classify buttons open it, drafts
   survive a close, targets empty row, order of the cards.

Reviewer's first look: nothing in the editor unmounts on close; the three classify entry points; skeleton
height.

## Lane accounts: Net worth › Accounts (§2), wave 2

Files: `src/pages/NetWorthPage.tsx`, `NetWorthPage.css`, `NetWorthPage.test.tsx`,
`src/components/ComparisonPicker.tsx`, `comparisonPicker.css`, its test, a new
`src/components/networth/ComparisonReadout.tsx` (+ test), skeleton figure, guide copy.

1. `ComparisonPicker`: `chips?: boolean` (default true). Spending's use is untouched.
2. `ComparisonReadout` per §2, fed by the page (`drill`, balances, `changeHeader`, `updateDrill`), placed in the
   chart card's footer. Row hover uses `accountLink.row` as the table rows do. Row motion: use the app's
   existing table-row motion helper (`rowMotion`), not a new one.
3. Accounts toolbar: the finder first. `viewComparison` and the line-594 finder lookup keep working.
4. CSS per §2 with `@container page (min-width: 1100px)`; fixed column widths from the mock; the list's cap so
   the tab fits one screen at 1600×1000 without breaking `TableScroll`'s own cap logic.
5. Tests: read-out rows follow the selection, remove and clear work, the picker without chips, the jump buttons
   still rendered (CSS hides them when wide).

## Lane budgets: meters and selection motion (§6), wave 2

Files: `src/components/spending/BudgetPanel.tsx`, `CategoryHistory.tsx`, `budgets.css`, their tests,
`budgetsCss.test.ts`.

1. Meters per §6.1: the scale from the listed rows; fill width, split fill and tick as inline custom
   properties; the key. Keep the `role="meter"` attributes byte for byte.
2. Marker per §6.2 inside `BudgetRows`: an absolutely positioned bar measured from the selected entry
   (`offsetTop`, `offsetHeight`), re-measured on selection, list change and resize; first placement without a
   transition (the `data-placed` pattern of `LocalSectionNav`).
3. Inspector per §6.2: `RollingFigure` for the headline figure, bars kept as the same elements across
   categories (key by month slot, not by category), cross-fade for the title and notes through a small
   `useCrossFade(key)` hook that restarts a CSS animation.
4. Tests: scale and tick maths (pure function), marker placement with mocked offsets, bars keep identity across
   a selection change, reduced motion.

## Lane sandbox: scenario bar (§7), wave 2

Files: `src/sandbox/SandboxPanel.tsx`, `sandbox.css`, `SandboxPanel.test.tsx`, `sandboxConformance.test.ts`,
page call sites only if needed.

1. Move the pins row into the result card as its footer with the label (§7). Keep `pinRowRef` and whatever
   reads it.
2. CSS from `sandbox-keep.mjs`, prefix `sandbox-keep`. Check the `preview / scroll-state` container at
   `sandbox.css:323` and the compact summary still behave.
3. Tests: the row is inside `.sandbox-preview`; pin, unpin and copy-link tests stay green.

## Lane rows-b: quiet rows on the remaining tables (§3), wave 2

Files: `src/components/comp/CompReviewsPanel.tsx`, `RsuGrantsPanel.tsx`, `src/pages/CompPage.css`;
`src/components/portfolio/SecuritiesPanel.tsx`, `TransactionsPanel.tsx`, `DividendsPanel.tsx`,
`portfolio.css`, `dividends.css`; `src/pages/EsppPage.tsx`, `EsppPage.css`; `src/pages/PaycheckPage.tsx`,
`PaycheckPage.css`; their tests and CSS pins.

Apply `RowActions` (built by rows-a) to the eight tables in §3.4. Names and hooks stay; icon-only Duplicate and
Delete become text items with today's accessible names; "Model sale →" becomes a link item. Fix
`display:flex` on `td` in `EsppPage.css:186-189` (and its pin in `esppPageCss.test.ts:49-55`). Global bare
`.row-actions button` rules in `portfolio.css:88-109` are scoped or replaced. Paycheck's row `onClick` guard
(`PaycheckPage.tsx:1129-1135`) keeps ignoring the actions cell.

## Integration and verification (controller)

1. Review each lane's diff against the spec; fix or send back.
2. Cherry-pick lane commits onto `feat/secondary-ux` in the order: rows-a, badges, wio, alloc; then wave 2:
   rows-b, budgets, accounts, sandbox.
3. Gates on the integration branch: full vitest (`--minWorkers=1 --maxWorkers=2`), tsc on both projects,
   eslint (`--ignore-pattern "scratchpad/**"`), `npm run build`.
4. Live read-only pass (§8), then a whole-branch review.
5. Merge `--no-ff` to `main`, push, deploy by the README's routine deploy with a database dump before and
   after, then a deployed smoke.
