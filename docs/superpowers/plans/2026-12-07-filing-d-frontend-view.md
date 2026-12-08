# Filing-status comparison — Lane D (frontend: the Filing status view) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the Taxes page's **Filing status** view — the selected year priced as one joint return, as two separate returns and (for reference) as two Single returns, with a recommendation, the doors to whatever a column is missing and a **Change {year} to {status}** button — plus the Summary's one-line note, the missing-deduction alert's door, `?section=tables&status=…` arrivals, the new MFS caveat, the Household hint, the year menu's and the workbook import's words for the deductions & credits, and the guide copy (2026-12-07 filing-status spec §12, §13, §14 and the frontend half of §15.2).

**Architecture:** The page owns the comparison feed beside its three year payloads (`fetchFilingComparison`, stamped with the status it was asked under, refetched after every save that can move it) and hands it to two readers: a new `FilingStatusPanel` (a `Feed` around one card: headline, `StatTile` row, breakdown table, a "Show each return" `Disclosure`, notes and the engine's warnings) and `SummaryPanel`'s note. Every sentence the view shows is a pure function of the server's answer in `filingComparison.ts`, tested without a DOM. The `?status=` param is consumed by the existing `useArrivalParam` and honoured by remounting `BracketsEditor` with lane C's `initialStatus`, through a sequence number on its key.

**Tech Stack:** React 19.2, react-router-dom 7, TypeScript 5.9, vitest 3.2 + Testing Library (jsdom), eslint 9 with `eslint-plugin-react-hooks` 7 (recommended: `exhaustive-deps`, `refs`, `set-state-in-effect`, `set-state-in-render`, `preserve-manual-memoization`, …).

---

## Ground rules (read before Task 1)

- **Working directory for every command:** `C:\Users\edyli\personal-finance-dashboard\.worktrees\filing-frontend` (PowerShell: `Set-Location C:\Users\edyli\personal-finance-dashboard\.worktrees\filing-frontend`; Git Bash: `cd /c/Users/edyli/personal-finance-dashboard/.worktrees/filing-frontend`), branch `feat/filing-frontend`. Lane C ran first in this worktree. Tasks 10 and 11 run in D2's worktree instead — see "Parallel split" below.
- **`node_modules` is a junction to main's.** Never recreate it (and never with Git Bash `ln`). Never run `tsc -b`, and never `npm run build` — that script IS `tsc -b && vite build`, and `tsc -b` writes build info into the shared tree. Type-check with `npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.node.json --noEmit`; build with `npx vite build`. Never start a dev vite from either worktree for this lane.
- **Implementers run on model `opus`** (house rule).
- **Lane boundaries.**
  - Never edit lane C's components: `BracketsEditor`, `StatusFiguresCard`, `SuggestionChip`, `InputsForm`, `FilingStatusMenu` (and their tests). This lane only READS their props and labels.
  - In `src/types/api.ts`, `src/api/taxes.ts`, `src/api/taxes.test.ts` and `src/components/taxes/taxes.css` (files lane C also changed), insert only at the anchors given below.
  - Lane B builds `GET /taxes/years/{year}/filing-comparison` in parallel. No backend file is touched here; every test mocks the client.
  - No new design language: `StatTile`, `LocalSectionPanel`, `InfoHint`, `Feed`/`FeedBanner`, `BusyButton`, `Disclosure` and the `.data-table` / `.tax-warnings` / `.drill-hint` registers are reused. The new CSS (Tasks 5 and 7) is layout only, on existing tokens.
- **Privacy.** Every figure in code, tests and commit messages is invented (round numbers such as 60,000.00 and 1,250.00) or statutory (the $1,500 capital-loss limit, 37% / 20% / 0.9%). Names are the house test pair, Alex and Sam, and Jordan for a third person. Fixture marriage dates are 2020-06-14 and 2027-04-10 — never a 2026 date. Two existing test files carry names that are not invented test names; Tasks 7 and 10 swap them out with scripts that find them by their place in the fixtures, so this plan never spells them.
- **Apostrophes.** Every apostrophe in this lane's copy — on screen, in `aria-label`s and in the guide — is ’ (U+2019), the frontend's convention and the server's for every comparison note since lane B's fix C7, even where spec §12–13 typed a straight '. Code comments and commit messages keep the straight one. The one straight apostrophe the view can show is the house's shared `describeError` ("Couldn't load …"), which every banner in the app uses and this lane does not touch.
- **Every "replace" snippet below is byte-exact** against the lane C tree (HEAD `52cce37d` at planning time, with lane C's review fixes committed; LF line endings). If one does not match, stop and re-read the file — do not improvise a near match.
- **Commit after each task** with exactly the files listed. No other commits, except Task 12's merge of D2.
- **Dry-run at planning time:** every Create / Replace / Append step below (93 in all) and both rename scripts were applied in order to a fresh copy of the lane C tree at `52cce37d`, and every anchor matched exactly once. On that copy both `tsc` projects exit 0, `eslint` on the 31 changed files prints nothing, the affected test files pass (23 files, 373 tests), so does the full suite (345 files, 5,315 tests), and `npx vite build` succeeds (with one advisory that predates this plan — Task 12, Step 6). Each task's red step was also staged on its own — the tree up to that task's new tests — and fails exactly as its Expected line says. Task 6's focus test fails, too, on a page that hands the panel `changeFilingStatus` itself (focus stays on the body). The split was rehearsed on the same copy: Tasks 1–9 alone (D1's tree) and Tasks 1–6 then 10–11 alone (D2's) each apply cleanly, pass both `tsc` projects, `eslint` and their own tests, and each differs from the full run only in the other half's files — so Task 12's merge reproduces the sequential tree byte for byte. Task 8's eslint fallback was not needed.

## Parallel split (D1 and D2)

The lane runs as two halves at once, and they never edit the same file after Task 6:

- **D1 — Tasks 1–9, then Task 12**, in `.worktrees/filing-frontend` on `feat/filing-frontend`. After Task 6, D1 edits only `src/components/taxes/SummaryPanel.tsx`, `src/components/taxes/SummaryPanel.test.tsx`, `src/components/taxes/taxes.css` (Task 7), `src/pages/TaxesPage.tsx`, `src/pages/TaxesPage.test.tsx` (Tasks 8 and 9) and `src/components/taxes/TaxYearMenu.tsx` (Task 9).
- **D2 — Tasks 10 and 11**, in a second worktree branched from D1's Task 6 commit. D2 edits only `src/components/settings/HouseholdCard.tsx`, `src/components/settings/HouseholdCard.test.tsx`, `src/pages/SettingsPage.tsx`, `src/pages/SettingsPage.test.tsx` (Task 10), the five guide content files (`pages-income.tsx`, `routines.tsx`, `start.tsx`, `dataSources.tsx`, `pages-planning.tsx`), `src/guide/filingGuide.test.ts` (new), `src/guide/search.test.ts` and `src/guide/palette.test.ts` (Task 11).
- **No file is in both lists.** Task 6 edits `pages-income.tsx` (its `views`) and `src/guide/testing/fixtures.ts`, but that is before the branch point, so D2 starts from it; D1 does not touch a guide file afterwards. Task 11 needs Task 6's five views (the guide's fences read `PAGE_SECTIONS`), which is why D2 branches there and not earlier.
- **Setting D2 up** is the orchestrator's job, once D1's Task 6 commit exists (PowerShell; the junction is made the house way, never with Git Bash `ln`):

```powershell
git -C C:\Users\edyli\personal-finance-dashboard worktree add -b feat/filing-frontend-d2 .worktrees\filing-frontend-d2 <D1's Task 6 commit>
New-Item -ItemType Junction -Path C:\Users\edyli\personal-finance-dashboard\.worktrees\filing-frontend-d2\node_modules -Target C:\Users\edyli\personal-finance-dashboard\node_modules
```

  D2's implementer works from `C:\Users\edyli\personal-finance-dashboard\.worktrees\filing-frontend-d2` under the same ground rules, and runs Task 1's Steps 2 and 5 there first (the junction and a green baseline).
- **Task 12 merges D2 into D1** (after checking that the halves still share no file) and verifies the whole lane on the merged tree.

## File map

| File | Status | Responsibility |
|---|---|---|
| `src/types/api.ts` | Modify | `ComparisonLines`, `ComparisonReturn`, `ComparisonScenario`, `FilingComparison` (the contract's "Lane D adds"). |
| `src/api/taxes.ts` | Modify | `fetchFilingComparison(year)`. |
| `src/api/taxes.test.ts` | Modify | Its wire pin. |
| `src/testing/filingFixtures.ts` | Create | Invented comparison payloads every test shares: joint wins, separate wins, a tie, missing figures, missing tables, unmarried, no marriage date. |
| `src/components/taxes/filingComparison.ts` | Create | Pure words of the view: headline, tiles, table cells, doors, notes, warnings, the Summary note's `cheaperStatus`, `isFilingStatus` / `statusWords` for an odd stored status. |
| `src/components/taxes/filingComparison.test.ts` | Create | Every sentence and cell, and that the fixtures add up. |
| `src/components/skeletonMetrics.ts` / `.test.ts` | Modify | `FEED_SKELETON.taxesFiling` (710, derived). |
| `src/components/PageSkeleton.test.tsx` | Modify | Pins the panel's ghost to the metric. |
| `src/components/taxes/FilingStatusPanel.tsx` | Create | The view: `Feed` → heading, headline, Change button, tiles, doors, table, per-return disclosure, notes and warnings. |
| `src/components/taxes/FilingStatusPanel.test.tsx` | Create | Every headline variant, tiles and badges, both tables, the Change button, doors, warnings, the unmarried and no-date states, an odd stored status, loading and failure. |
| `src/components/taxes/taxes.css` | Modify | `.filing-*` layout (Task 5) and `.tax-filing-note` (Task 7), appended. |
| `src/pages/TaxesPage.tsx` | Modify | Fifth view, the comparison feed and its refetches, the focus landing after the view's Change, `openTables`, the MFS caveat, the `?status=` ask, Summary wiring, the create hint, a stale comment. |
| `src/pages/TaxesPage.test.tsx` | Modify | Mock + default answer; the caveat, create-hint and delete-confirmation pins; two new describes (the view; `?status=` and the Summary). |
| `src/pages/TaxesPage.sandboxLink.test.tsx` | Modify | Mocks the new client so the page never reaches the network. |
| `src/components/taxes/taxSections.ts` | Modify | `TaxSection` gains `'filing'`. |
| `src/components/taxes/TaxYearMenu.tsx` | Modify | The delete confirmation names the deductions & credits (Task 9). |
| `src/components/taxes/SummaryPanel.tsx` | Modify | The one-line note (`cheaper`) and the missing-deduction door (`openTables`). |
| `src/components/taxes/SummaryPanel.test.tsx` | Modify | A privacy rename in three existing tests; the note's and the door's tests appended. |
| `src/components/settings/HouseholdCard.tsx` | Modify | "Also decides which filing statuses each tax year can use." |
| `src/components/settings/HouseholdCard.test.tsx` | Modify | A privacy rename in one existing test, the `domOrder` import, the hint's test. |
| `src/pages/SettingsPage.tsx` / `.test.tsx` | Modify | The workbook import's confirmation and note name the Single deductions & credits it resets; `CLOBBER_WARNING` follows (Task 10). |
| `src/guide/content/pages-income.tsx` | Modify | Views; the new "Compare filing statuses" task; status, tables, clone, create and delete copy; What-if Apply folded under More. |
| `src/guide/content/routines.tsx`, `start.tsx`, `dataSources.tsx`, `pages-planning.tsx` | Modify | Tax-season routine, marriage-date lines, "tax tables" wording. |
| `src/guide/testing/fixtures.ts` | Modify | The fixture Taxes card follows the new views. |
| `src/guide/filingGuide.test.ts` | Create | Pins the new words and the task's place. |
| `src/guide/search.test.ts`, `src/guide/palette.test.ts` | Modify | The new task is found as `mfs`/`mfj` and lands on its anchor. |

## Contract notes and deviations (for the orchestrator)

1. **Types and client are exactly the contract's "Lane D adds"**, `FilingComparison.filing_status: string` included (the year's stored status, served even when it is not one of the three — wire 14). `fetchFilingComparison(year): Promise<FilingComparison>` is a plain `api` GET of `/taxes/years/{year}/filing-comparison`. Money stays a 2dp string end to end and is rendered verbatim through `formatCurrency` / `formatCurrencyWhole`; the browser takes no difference of its own (global rule 9) — the only arithmetic is `Math.sign` on the server's `difference`. A stored status the app does not know is checked with `isFilingStatus` before it is linked to and worded with `statusWords` (itself, never "undefined").
2. **Views:** `PAGE_SECTIONS` becomes summary · filing ("Filing status") · inputs · tables ("Tax tables") · whatif, as the contract says. The legacy resolver is unchanged, so `?whatif=`, `?whatif-lot=`, `?sale_ticker=` and `?espp_lot=` still land on What-if (pinned). `TaxSection` gains `'filing'`.
3. **The comparison feed is the page's**, not the panel's: the Summary note reads the same answer. It is stamped with the status it was ASKED under and shown only while that equals the year's status, the answer's year is the selected year and the year's own payloads are on screen — so a year switch or a status flip shows the ghost, never the previous answer. No snapshot cache (the other taxes panel feeds keep none either); returning to the page fetches afresh, which is how a marriage date edited in Settings arrives (spec §12).
4. **Refetches** (spec §12, coordinator notes): `onInputsSaved` (which is also the landing of the withholding card's vest Apply, the what-if Apply and both their Undos); `onBracketsSaved` (any status tab's table save, a clone, a deductions & credits save and the re-read after that save's Undo — lane C fires `onSaved` for all four); and the year load effect (every door into a year: a chip, a create, Retry, a status change and its Undo). A refresh asks under the page's CURRENT status (a ref), so a handler rendered before a status flip cannot stamp an answer with the old one. While a save's refetch is in flight the answer stays up, dimmed. The comparison has its own banner and Retry, and never takes the year's editors down.
5. **`?status=`** (coordinator notes 1, 4 and 6): consumed by `useArrivalParam` (replace; Back and reload never replay it; an unknown value is stripped). It is honoured only on the Tax tables view over an editor with nothing unsaved (`bracketsDirty`, which lane C made cover the deductions & credits too). Honouring it bumps a sequence on `BracketsEditor`'s key and passes `initialStatus`, so a visited (still-mounted) editor remounts onto the asked tab; the editor itself ignores an ask equal to the payload's status or one the year does not show. The ask is dropped when the year's payload identity moves (a year switch, a status change, a failed load), except for the first payload a cold arrival waits for. Typed tables would survive a remount through drafts and typed figures would not — which is why the remount never runs over unsaved work.
6. **Doors:** the view's doors (`openTables`) are a PUSH like a tab, keeping the page's params (the year among them) and dropping the hash; only the Settings door is a `<Link>` (`/settings?section=household#household`). StatTile has no children, so a column's door sits on the headline line that names it, or on a line under the tiles (the reference column, an unmarried year's Single, the payroll note). A stored status the app does not know gets no door.
7. **Tiles:** the reference tile's subtitle "Two Single returns · not an option for {year}" is StatTile's `unit` line (a block line under the figure); the tile is muted through `.filing-reference`. Deltas are whole dollars (the house tile rule), the table keeps cents. "Your {year} status" is a second clause. A zero difference reads "Same as {recommended}". A difference the server sends for a column that is not comparable is never shown (wire 2). The **Recommended** badge goes only on a married year's recommended option.
8. **Deviation — standing notes on married years only.** Spec §12.5 says "always", but all three notes are about separate returns; on an unmarried year (one Single column) they would describe columns that are not there. The first note uses the spec's own words, parentheses included. (The controller amends §12.5 to "shown on married years" at merge time.)
9. **Scenario `warnings` are rendered** (plan review): verbatim and muted in the `.tax-warnings` register under the scenario notes, each distinct sentence once and named by every column that raised it (`scenarioWarnings`). The Summary shows only the year's own return; the separate returns are the one place a spouse's own missing per-person inputs surface (lane B's fix round), and one status' capital-gains table can raise the NIIT advisory in its own column. SummaryPanel's rule holds: everything the engine says is shown.
10. **Scenario `notes` are rendered verbatim**, named by their column, in column order: one per return whose state line the server floored at 0 — on any column, the joint one included ("State exemption credits limited to the state tax on the joint return.", "…on {whose} return." for the reference and an unmarried Single, "…on {whose} separate return." for a separate return) — and the capital-loss clamp ("Capital loss limited to $1,500 on {whose} separate return."). Every one arrives with ’. Never parsed.
11. **Invented copy (no spec text):**
    - the payroll note — "No default Disability table for 2024 (Married filing jointly): every column counts it as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold." — with a door to the year's own tab (none for a status the app does not know);
    - the reference column's door line, "For the If unmarried column, add {what} for Single in Tax tables.", and an option's, "Add {what} for {status} in Tax tables.";
    - the column-door label "Open {status} tables" and the Settings door "Open Settings → Household";
    - the tile clauses "Missing tables", "Missing deductions & credits" and "Same as {recommended}";
    - the card's InfoHint ("Each column walks its own status’ tables and deductions & credits over the same stored inputs. …");
    - the two tables' captions ("Total tax for {year} under each filing status", "Each return behind the {year} comparison"), the per-return headings "Joint return" / "Primary’s return" and the "AGI" row;
    - "Loading the filing-status comparison…", "Retry the filing-status comparison", and the banner "Couldn't load the {year} filing-status comparison — …" (the house's `describeError`);
    - the Summary note's door name, "Compare filing statuses for {year}";
    - the delete confirmation "All of its inputs, brackets and deductions & credits will be deleted. This cannot be undone." (Task 9) and the import's "taxes inputs, brackets and Single deductions & credits …" (Task 10).
12. **The Summary note** (`cheaperStatus`) needs a recommendation that differs from the year's status AND the year's own column comparable with a positive difference; its amount is always that column's `difference`, never the Summary's total minus the recommended total (wire 15). That also covers a married year still filed Single: the year's own column is then the reference. **Deviation** from §13's literal "{current label}": there the note reads "Married filing jointly would cost $X less than two Single returns for 2024." — the amount is measured against two Single returns, while the Summary above it shows one, and "less than Single" would invite exactly the subtraction wire 15 rules out. The note sits under the tiles, not under the heading: it usually lands after the Summary, and there it pushes nothing the eye is already on (Task 12's eyeball list checks the shift). Its door is `goTo('filing')`, a push like a tab, named "Compare filing statuses for {year}".
13. **The missing-deduction door** sits inside the alert, under the engine's verbatim sentence (`DEDUCTION_WARNING_OPENING` still matches); it opens the year's OWN status tab through the same `openTables`. One existing page assertion changes from the alert's whole text to its first paragraph.
14. **The MFS caveat** takes the primary's name from `detail.inputs.people[0]` (the payload lists the primary first — `TaxPersonOut`'s own comment and `_return_people`'s `people[:1]`), and reads "the primary’s" with no roster or before the year's payloads land.
15. **Skeleton:** `FEED_SKELETON.taxesFiling = 710` is derived term by term (the comment says how), not measured — there was no real comparison to measure. It heads the eyeball list in Task 12.
16. **The create hint** is narrowed from the coordinator's example to what the backend copies — `createYear` clones only Single, and the figures follow into Single's tab: "Copies the newest year’s Single tables and deductions & credits; update both for the new year in Tax tables." It uses ’ (the old hint's straight apostrophe goes). The existing page test that pinned the old wording is updated. Copying every status on a create is a follow-up outside lane D.
17. **Focus after the view's Change** (plan review M-8): the button unmounts with the answer it read, so a change that went through hands focus to the scope row's selected chip — the landing `undoFilingStatus` already uses (the pressed chip of `.tax-scope-bar`, which is the selected YEAR's chip), with the same `requestAnimationFrame` and the same "unless the user moved it" guard. Pinned by a page test.
18. **Signed off — "Your {year} status" on the reference tile** (plan review M-9): a married year still filed Single marks the reference tile as the year's own, even though its subtitle says it is not an option; wire 4 needs the marker.
19. **Not adopted — `TableScroll`** for the two tables (plan review M-3): it is the house's capped box for long tables (a height cap, a sticky header, edge fades), not a drop-in for an eleven-row table that only scrolls sideways; the plain `.filing-table-scroll` box stays. The per-return table's group headers use `scope="col"`, as the house's `AccountsCard` records.
20. **Lane-D-only additions** (no contract change): `src/testing/filingFixtures.ts`; the `filingComparison.ts` helpers; `TaxSection` `'filing'`; SummaryPanel's optional `cheaper` / `openTables` props; `FEED_SKELETON.taxesFiling`; `FilingStatusPanel`'s props; the sandbox-link test's mock of the new client; `changeFromComparison` on the page.

## Lane C names this plan depends on (Task 1 checks each)

- `TaxBracketsOut.figures: StatusFigure[]` and `TaxBracketsOut.married_at_year_end: boolean`; `StatusFigure`; `putStatusFigures`; `FILING_STATUSES` (`src/api/taxes.ts`).
- `BracketsEditor`: the `initialStatus?: FilingStatus` prop (read once, at mount; ignored when it equals the payload's status or names a tab the year does not show); the `role="group"` named **Tables for status**; the tab text suffix ` (this year’s status)`; `tabsOf` showing both married tabs when `payload.married_at_year_end`; `const unsaved = dirty || figuresDirty` reported through `onDirtyChange`; `adoptFigures` → `onSaved(echo)` for a figures save and for its Undo's re-read.
- `StatusFiguresCard` exists (the guide copy describes it).
- `InputsForm`'s pointer: `tablesDoor.set('status', inputs.filing_status)` — a `<Link>` push carrying the page's params plus `section=tables&status=…`, which this plan's `?status=` handling serves.
- `FilingStatusMenu`: `unavailable_reason` (disabled options with reasons — the guide's new watch line), the radio names and **Change to {label}**.
- The page-test fixtures' `figures: []` and `married_at_year_end: false` lines (both page test files).
- `useArrivalParam` (`src/components/useArrivalParam.ts`, pre-existing).

---

## Task 1: Pre-flight — lane C's names, and the files this lane edits untouched

**Files:** none.

- [ ] **Step 1: Confirm the worktree, its branch and a clean tree**

Run: `git status --short --branch`
Expected: `## feat/filing-frontend` and nothing else (a clean tree). If the tree is dirty — lane C's review fixes still in progress — or the directory does not exist, stop and ask.

Run: `git log --oneline -1`
Expected: lane C's last commit — `52cce37d test(portfolio): wait for the form reset before asserting the add button` at planning time, or a later lane C commit.

- [ ] **Step 2: Confirm the shared node_modules**

Run (PowerShell): `Test-Path node_modules\react`
Expected: `True`. If `False`, stop and ask. Do not create the junction yourself.

- [ ] **Step 3: Grep for every lane C name this plan uses**

Run (Git Bash, from the worktree root):

```bash
missing=0; need() { if grep -qF -- "$2" "$1"; then echo "ok      $1: $2"; else echo "MISSING $1: $2"; missing=1; fi; }
need src/types/api.ts 'export interface StatusFigure {'
need src/types/api.ts 'figures: StatusFigure[]'
need src/types/api.ts 'married_at_year_end: boolean'
need src/api/taxes.ts 'export function putStatusFigures('
need src/api/taxes.ts "export const FILING_STATUSES = ['single', 'married_joint', 'married_separate'] as const"
need src/components/taxes/BracketsEditor.tsx 'initialStatus?: FilingStatus'
need src/components/taxes/BracketsEditor.tsx 'aria-label="Tables for status"'
need src/components/taxes/BracketsEditor.tsx "' (this year’s status)'"
need src/components/taxes/BracketsEditor.tsx 'payload.married_at_year_end'
need src/components/taxes/BracketsEditor.tsx 'const unsaved = dirty || figuresDirty'
need src/components/taxes/BracketsEditor.tsx 'const adoptFigures = (echo: TaxBracketsOut) => {'
need src/components/taxes/BracketsEditor.tsx 'onSaved={adoptFigures}'
need src/components/taxes/StatusFiguresCard.tsx 'export default function StatusFiguresCard'
need src/components/taxes/InputsForm.tsx "tablesDoor.set('status', inputs.filing_status)"
need src/components/taxes/FilingStatusMenu.tsx 'unavailable_reason'
need src/components/useArrivalParam.ts 'export function useArrivalParam<T extends string>('
need src/pages/TaxesPage.test.tsx 'married_at_year_end: false'
need src/pages/TaxesPage.sandboxLink.test.tsx 'married_at_year_end: false'
echo "missing=$missing"
```

Expected: eighteen `ok` lines and `missing=0`. Any `MISSING` line: stop and report it — lane C has not delivered what this plan builds on.

- [ ] **Step 4: Confirm lane C left this lane's files alone**

Run (Git Bash):

```bash
git diff --quiet main...HEAD -- src/pages/TaxesPage.tsx src/components/taxes/SummaryPanel.tsx src/components/taxes/SummaryPanel.test.tsx src/components/taxes/taxSections.ts src/components/taxes/TaxYearMenu.tsx src/components/skeletonMetrics.ts src/components/skeletonMetrics.test.ts src/components/PageSkeleton.test.tsx src/components/settings/HouseholdCard.tsx src/components/settings/HouseholdCard.test.tsx src/pages/SettingsPage.tsx src/pages/SettingsPage.test.tsx src/guide && echo UNTOUCHED
```

Expected: `UNTOUCHED`. The three dots compare against the commit this branch left main from, so anything merged into main since (lane A's or lane B's backend work) cannot trip it; Step 1's clean tree makes HEAD the files on disk. No output means lane C moved one of them after this plan was written: stop and report.

- [ ] **Step 5: Baseline**

Run: `npx vitest run src/api/taxes.test.ts src/components/taxes src/components/skeletonMetrics.test.ts src/components/PageSkeleton.test.tsx src/components/settings/HouseholdCard.test.tsx src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx src/pages/SettingsPage.test.tsx src/guide --maxWorkers=2`
Expected: every test passes.

Run: `npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.node.json --noEmit`
Expected: both exit 0 with no output. If anything is already red, stop and report — do not start on a red baseline.

---

## Task 2: The comparison types and client

**Files:**
- Modify: `src/types/api.ts` (insert before `// --- taxes: what-if ---`)
- Modify: `src/api/taxes.ts` (import list; after `fetchTaxSummary`)
- Test: `src/api/taxes.test.ts`

- [ ] **Step 1: Write the failing test**

In `src/api/taxes.test.ts` replace:

```ts
  cloneBrackets,
  fetchStatusOptions,
```

with:

```ts
  cloneBrackets,
  fetchFilingComparison,
  fetchStatusOptions,
```

Append to the end of `src/api/taxes.test.ts`:

```ts
describe('filing-status comparison client (2026-12-07 filing spec §11.1)', () => {
  it('GETs the year’s comparison by path alone', async () => {
    // Every column is computed server-side from the year's stored inputs, tables and figures, so
    // the request carries nothing but the year — no status, no body.
    vi.mocked(api).mockResolvedValueOnce({ year: 2026 })
    await fetchFilingComparison(2026)
    const [path, options] = vi.mocked(api).mock.calls[0]
    expect(path).toBe('/taxes/years/2026/filing-comparison')
    expect(options).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/api/taxes.test.ts --maxWorkers=2`
Expected: FAIL — the new test only, with a TypeError saying `fetchFilingComparison` is not a function. Every other test in the file passes.

- [ ] **Step 3: Add the types**

In `src/types/api.ts` replace:

```ts
// --- taxes: what-if ---
```

with:

```ts
// --- taxes: filing-status comparison ---
// GET /taxes/years/{year}/filing-comparison (2026-12-07 filing-status spec §11): the year priced
// under each status it can use, from the same stored inputs. Money arrives as 2dp Decimal strings
// and is rendered verbatim — the browser takes no difference of its own.

/** One column's tax, line by line — summed over its returns. The state line is floored at 0 on
 *  every return (its credits are nonrefundable), so no line here is negative. */
export interface ComparisonLines {
  federal: string
  capital_gains: string
  niit: string
  state: string
  medicare: string
  social_security: string
  disability: string
}

/** One return behind a column: the joint return, or one person's separate (or Single) return. */
export interface ComparisonReturn {
  /** null on the joint return, and on a roster-less database's one return. */
  person_id: number | null
  name: string | null
  total_tax: string
  lines: ComparisonLines
  /** The federal line's AGI; it can be negative. */
  agi: string
  deduction_method: 'standard' | 'itemized'
  deduction_amount: string
}

/** One column: an option the year can be filed under, or the unmarried reference. */
export interface ComparisonScenario {
  filing_status: FilingStatus
  /** FILING_STATUS_LABELS[status]; the reference column is labelled by the client. */
  label: string
  role: 'option' | 'reference'
  /** The year's own status. */
  is_current: boolean
  /** Status-sensitive tables this status lacks, in the server's order: federal, state, medicare, capital_gains. */
  tables_missing: string[]
  /** Deductions & credits keys this status lacks. */
  figures_missing: string[]
  /** False when any table is missing: no totals at all. */
  computable: boolean
  /** False when anything is missing: the column takes no part in the recommendation. */
  comparable: boolean
  total_tax: string | null
  /** This total minus the recommended total; null without a recommendation or a total. Negative
   *  only on the reference (two Single returns cheaper: a marriage penalty). Can be set on a
   *  column that is not comparable (the reference with its figures missing); the view never
   *  shows it there. */
  difference: string | null
  lines: ComparisonLines | null
  deduction_rule: 'each_best' | 'both_standard' | 'both_itemized'
  returns: ComparisonReturn[]
  /** Sentences about this column, rendered verbatim: one per return whose state line was floored
   *  at 0 (on any column, the joint one included) and the capital-loss clamp on a separate return. */
  notes: string[]
  /** Engine warnings, de-duplicated across the column's returns; a spouse's separate return
   *  names only that spouse's own missing per-person inputs. */
  warnings: string[]
}

export interface FilingComparison {
  year: number
  /** The year's own STORED status: a plain string on the wire (an odd stored value is served
   *  rather than refused). Check it with isFilingStatus before labelling or linking it. */
  filing_status: string
  married_at_year_end: boolean
  /** What decided `married_at_year_end`: the marriage date, or the status when none is entered. */
  married_basis: 'marriage_date' | 'filing_status'
  marriage_date: string | null
  /** The cheaper of MFJ and MFS when both are comparable (a tie goes to MFJ); 'single' on an
   *  unmarried year; null otherwise. */
  recommended: FilingStatus | null
  /** Social Security / disability DEFAULT tables the year's own status lacks. Every column walks the year status' payroll, so the line is the same in every column — $0 for anyone without a table of their own. */
  payroll_tables_missing: string[]
  /** Married: [married_joint, married_separate, single (reference)]. Otherwise: [single]. */
  scenarios: ComparisonScenario[]
}

// --- taxes: what-if ---
```

- [ ] **Step 4: Add the client**

In `src/api/taxes.ts` replace:

```ts
  DerivedPreviewOut,
  FilingStatus,
```

with:

```ts
  DerivedPreviewOut,
  FilingComparison,
  FilingStatus,
```

In `src/api/taxes.ts` replace:

```ts
export function fetchTaxSummary(year: number): Promise<TaxSummaryOut> {
  return api<TaxSummaryOut>(`/taxes/years/${year}/summary`)
}
```

with:

```ts
export function fetchTaxSummary(year: number): Promise<TaxSummaryOut> {
  return api<TaxSummaryOut>(`/taxes/years/${year}/summary`)
}

// The year priced under every status it can use (2026-12-07 filing-status spec §11): the
// Filing status view's feed, and the Summary's one-line note. A 404 for an unknown year; it never
// refuses stored data — a column it cannot compute says what it is missing instead.
export function fetchFilingComparison(year: number): Promise<FilingComparison> {
  return api<FilingComparison>(`/taxes/years/${year}/filing-comparison`)
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run src/api/taxes.test.ts --maxWorkers=2`
Expected: PASS (every test in the file).

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx eslint src/types/api.ts src/api/taxes.ts src/api/taxes.test.ts`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/types/api.ts src/api/taxes.ts src/api/taxes.test.ts
git commit -m "feat(filing-view): filing-status comparison types and client"
```

---
## Task 3: Invented comparisons and the view's words

**Files:**
- Create: `src/testing/filingFixtures.ts`
- Create: `src/components/taxes/filingComparison.ts`
- Test: `src/components/taxes/filingComparison.test.ts`

Every sentence, tile and cell the Filing status view shows is a pure function of the server's answer, so it lives in `filingComparison.ts` and is tested here without a DOM. The fixtures are shared by this test, the panel's (Task 5) and the page's (Tasks 6 and 8).

- [ ] **Step 1: Create the fixtures**

The figures are invented and chosen to add up exactly: each column's lines sum to its total, and its returns sum to it line by line (Step 2's first test checks this). Joint and separate totals are 60,000.00 and 61,250.00, or the other way round; the unmarried reference is 61,550.00. The Social Security and Disability lines are the same in every column; Medicare walks each column's own status table and is equal here only for simplicity. No line is negative: the server floors each return's state line at 0, so only a reference difference or a return's AGI can carry a minus sign (the tests below and the panel's give one of each).

Create `src/testing/filingFixtures.ts`:

```ts
// Invented filing-status comparisons (2026-12-07 filing-status spec §11) for the Filing status
// view's tests. Every figure is made up, and they add up: each column's lines sum to its total,
// and its returns sum to it line by line (filingComparison.test.ts checks). Alex and Sam are the
// house test pair; both marriage dates sit far from the years under test.
import type {
  ComparisonLines,
  ComparisonReturn,
  ComparisonScenario,
  FilingComparison,
  FilingStatus,
} from '../types/api'

const LABELS: Record<FilingStatus, string> = {
  single: 'Single',
  married_joint: 'Married filing jointly',
  married_separate: 'Married filing separately',
}

// Social Security and Disability come from the year's own status in every column (spec §11.2),
// so every column carries the same two. Medicare walks each column's own status table; it is
// the same here only to keep the invented figures simple.
const PAYROLL = { medicare: '2900.00', social_security: '12400.00', disability: '2200.00' }

/** The cheaper option's lines: 60,000.00 in all. */
const CHEAPER_LINES: ComparisonLines = {
  federal: '31000.00',
  capital_gains: '0.00',
  niit: '0.00',
  state: '11500.00',
  ...PAYROLL,
}
/** The dearer option's lines: 61,250.00 in all. */
const DEARER_LINES: ComparisonLines = {
  federal: '32000.00',
  capital_gains: '0.00',
  niit: '0.00',
  state: '11750.00',
  ...PAYROLL,
}
/** Two Single returns' lines: 61,550.00 in all. */
const REFERENCE_LINES: ComparisonLines = {
  federal: '32200.00',
  capital_gains: '0.00',
  niit: '0.00',
  state: '11850.00',
  ...PAYROLL,
}

// One person's lines: half the household's Medicare and Social Security each.
function personLines(federal: string, state: string, disability: string): ComparisonLines {
  return {
    federal,
    capital_gains: '0.00',
    niit: '0.00',
    state,
    medicare: '1450.00',
    social_security: '6200.00',
    disability,
  }
}

function personReturn(
  person_id: number | null,
  name: string | null,
  total_tax: string,
  lines: ComparisonLines,
  agi: string,
  deduction_amount: string,
): ComparisonReturn {
  return { person_id, name, total_tax, lines, agi, deduction_method: 'standard', deduction_amount }
}

const JOINT_RETURN = personReturn(null, null, '60000.00', CHEAPER_LINES, '290000.00', '30000.00')

/** Separate returns adding up to DEARER_LINES: 36,250.00 + 25,000.00. */
const SEPARATE_DEARER = [
  personReturn(1, 'Alex', '36250.00', personLines('20000.00', '7000.00', '1600.00'), '180000.00', '15000.00'),
  personReturn(2, 'Sam', '25000.00', personLines('12000.00', '4750.00', '600.00'), '110000.00', '15000.00'),
]
/** Separate returns adding up to CHEAPER_LINES: 35,650.00 + 24,350.00. */
const SEPARATE_CHEAPER = [
  personReturn(1, 'Alex', '35650.00', personLines('19500.00', '6900.00', '1600.00'), '180000.00', '15000.00'),
  personReturn(2, 'Sam', '24350.00', personLines('11500.00', '4600.00', '600.00'), '110000.00', '15000.00'),
]
/** Two Single returns adding up to REFERENCE_LINES: 36,400.00 + 25,150.00. */
const REFERENCE_RETURNS = [
  personReturn(1, 'Alex', '36400.00', personLines('20100.00', '7050.00', '1600.00'), '180000.00', '15000.00'),
  personReturn(2, 'Sam', '25150.00', personLines('12100.00', '4800.00', '600.00'), '110000.00', '15000.00'),
]

/** One column with nothing missing and nothing computed yet; `over` fills it in. */
export function filingScenario(
  status: FilingStatus,
  over: Partial<ComparisonScenario> = {},
): ComparisonScenario {
  return {
    filing_status: status,
    label: LABELS[status],
    role: 'option',
    is_current: false,
    tables_missing: [],
    figures_missing: [],
    computable: true,
    comparable: true,
    total_tax: null,
    difference: null,
    lines: null,
    deduction_rule: 'each_best',
    returns: [],
    notes: [],
    warnings: [],
    ...over,
  }
}

// The year's own column on a married year filed jointly.
function jointColumn(over: Partial<ComparisonScenario> = {}): ComparisonScenario {
  return filingScenario('married_joint', {
    is_current: true,
    total_tax: '60000.00',
    lines: CHEAPER_LINES,
    returns: [JOINT_RETURN],
    ...over,
  })
}

// The unmarried reference: two Single returns, never an option on a married year.
function referenceColumn(difference: string | null): ComparisonScenario {
  return filingScenario('single', {
    role: 'reference',
    total_tax: '61550.00',
    difference,
    lines: REFERENCE_LINES,
    returns: REFERENCE_RETURNS,
  })
}

function married(year: number, over: Partial<FilingComparison>): FilingComparison {
  return {
    year,
    filing_status: 'married_joint',
    married_at_year_end: true,
    married_basis: 'marriage_date',
    marriage_date: '2020-06-14',
    recommended: 'married_joint',
    payroll_tables_missing: [],
    scenarios: [],
    ...over,
  }
}

/** A married year filed jointly, where jointly is 1,250.00 cheaper than separately. */
export function jointWins(year: number, over: Partial<FilingComparison> = {}): FilingComparison {
  return married(year, {
    scenarios: [
      jointColumn({ difference: '0.00' }),
      filingScenario('married_separate', {
        total_tax: '61250.00',
        difference: '1250.00',
        lines: DEARER_LINES,
        deduction_rule: 'both_standard',
        returns: SEPARATE_DEARER,
      }),
      referenceColumn('1550.00'),
    ],
    ...over,
  })
}

/** A married year filed jointly, where separately is 1,250.00 cheaper. */
export function separateWins(year: number): FilingComparison {
  return married(year, {
    recommended: 'married_separate',
    scenarios: [
      jointColumn({
        total_tax: '61250.00',
        difference: '1250.00',
        lines: DEARER_LINES,
        returns: [{ ...JOINT_RETURN, total_tax: '61250.00', lines: DEARER_LINES }],
      }),
      filingScenario('married_separate', {
        total_tax: '60000.00',
        difference: '0.00',
        lines: CHEAPER_LINES,
        deduction_rule: 'both_standard',
        returns: SEPARATE_CHEAPER,
      }),
      referenceColumn('1550.00'),
    ],
  })
}

/** Both married options cost exactly the same: the tie goes to filing jointly (spec §11). */
export function tiedComparison(year: number): FilingComparison {
  return married(year, {
    scenarios: [
      jointColumn({ difference: '0.00' }),
      filingScenario('married_separate', {
        total_tax: '60000.00',
        difference: '0.00',
        lines: CHEAPER_LINES,
        deduction_rule: 'both_standard',
        returns: SEPARATE_CHEAPER,
      }),
      referenceColumn('1550.00'),
    ],
  })
}

/** The separate option has its tables but not its deductions & credits: priced, not compared. */
export function missingFigures(year: number): FilingComparison {
  return married(year, {
    recommended: null,
    scenarios: [
      jointColumn(),
      filingScenario('married_separate', {
        figures_missing: ['standard_deduction'],
        comparable: false,
        total_tax: '61250.00',
        lines: DEARER_LINES,
        deduction_rule: 'both_standard',
        returns: SEPARATE_DEARER,
      }),
      referenceColumn(null),
    ],
  })
}

/** The separate option lacks two tables: no totals at all. */
export function missingTables(year: number): FilingComparison {
  return married(year, {
    recommended: null,
    scenarios: [
      jointColumn(),
      filingScenario('married_separate', {
        tables_missing: ['federal', 'state'],
        computable: false,
        comparable: false,
        deduction_rule: 'both_standard',
      }),
      referenceColumn(null),
    ],
  })
}

function single(year: number, over: Partial<FilingComparison>): FilingComparison {
  const alex = SEPARATE_DEARER[0]
  return {
    year,
    filing_status: 'single',
    married_at_year_end: false,
    married_basis: 'marriage_date',
    marriage_date: '2027-04-10',
    recommended: 'single',
    payroll_tables_missing: [],
    scenarios: [
      filingScenario('single', {
        is_current: true,
        total_tax: alex.total_tax,
        difference: '0.00',
        lines: alex.lines,
        returns: [alex],
      }),
    ],
    ...over,
  }
}

/** A year before the marriage date: Single is the only status. */
export function unmarriedByDate(year: number): FilingComparison {
  return single(year, {})
}

/** No marriage date entered and the year filed Single: the server takes the status's word. */
export function noDateSingle(year: number): FilingComparison {
  return single(year, { married_basis: 'filing_status', marriage_date: null })
}

/** No marriage date entered and the year filed jointly: compared, with a nudge to enter the date. */
export function noDateMarried(year: number): FilingComparison {
  return jointWins(year, { married_basis: 'filing_status', marriage_date: null })
}
```

- [ ] **Step 2: Write the failing test**

Create `src/components/taxes/filingComparison.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import {
  filingScenario,
  jointWins,
  missingFigures,
  missingTables,
  noDateMarried,
  noDateSingle,
  separateWins,
  tiedComparison,
  unmarriedByDate,
} from '../../testing/filingFixtures'
import type { ComparisonLines, FilingComparison } from '../../types/api'
import {
  HOUSEHOLD_SETTINGS,
  SEPARATE_CAUTION,
  STANDING_NOTES,
  cheaperStatus,
  deductionText,
  differenceText,
  extraDoors,
  filingHeadline,
  isRecommendedColumn,
  missingPieces,
  payrollNote,
  returnDeductionText,
  returnTitle,
  scenarioNotes,
  scenarioTiles,
  scenarioTitle,
  scenarioWarnings,
  statusWords,
} from './filingComparison'

// Every sentence, tile and cell of the Filing status view (2026-12-07 filing-status spec §12),
// read from invented comparisons.
const cents = (value: string) => Math.round(Number(value) * 100)
const KEYS: (keyof ComparisonLines)[] = [
  'federal',
  'capital_gains',
  'niit',
  'state',
  'medicare',
  'social_security',
  'disability',
]
const sumLines = (lines: ComparisonLines) => KEYS.reduce((sum, key) => sum + cents(lines[key]), 0)

describe('the invented comparisons', () => {
  it('add up: each column to its lines, and to its returns line by line', () => {
    const all = [
      jointWins(2024),
      separateWins(2024),
      tiedComparison(2024),
      missingFigures(2024),
      missingTables(2024),
      unmarriedByDate(2024),
      noDateSingle(2024),
      noDateMarried(2024),
    ]
    let columns = 0
    for (const c of all) {
      for (const s of c.scenarios) {
        const lines = s.lines
        if (s.total_tax === null || lines === null) continue
        columns += 1
        expect(sumLines(lines)).toBe(cents(s.total_tax))
        expect(s.returns.reduce((sum, r) => sum + cents(r.total_tax), 0)).toBe(cents(s.total_tax))
        for (const r of s.returns) expect(sumLines(r.lines)).toBe(cents(r.total_tax))
        for (const key of KEYS) {
          expect(s.returns.reduce((sum, r) => sum + cents(r.lines[key]), 0)).toBe(cents(lines[key]))
        }
      }
    }
    // Three columns each, but missingTables' separate column has no totals, and the two
    // unmarried years have one column each.
    expect(columns).toBe(19)
  })
})

describe('filingHeadline (spec §12.1)', () => {
  it('recommends filing jointly by the separate column’s difference', () => {
    expect(filingHeadline(jointWins(2024))).toEqual({
      lines: [{ text: 'File jointly for 2024: $1,250.00 less than filing separately.' }],
      caution: null,
      marriageDate: null,
    })
  })

  it('recommends filing separately, with the community-income caution', () => {
    expect(filingHeadline(separateWins(2024))).toEqual({
      lines: [{ text: 'File separately for 2024: $1,250.00 less than filing jointly.' }],
      caution: SEPARATE_CAUTION,
      marriageDate: null,
    })
  })

  it('sends an exact tie to filing jointly', () => {
    expect(filingHeadline(tiedComparison(2024)).lines).toEqual([
      { text: 'Filing jointly and separately cost the same for 2024, so file jointly.' },
    ])
  })

  it('asks for what a column is missing, with a door to that status’ tables', () => {
    expect(filingHeadline(missingFigures(2024)).lines).toEqual([
      {
        text: 'To compare, add the deductions & credits for Married filing separately in Tax tables.',
        tablesFor: 'married_separate',
      },
    ])
    expect(filingHeadline(missingTables(2024)).lines).toEqual([
      {
        text: 'To compare, add the Federal and State tables for Married filing separately in Tax tables.',
        tablesFor: 'married_separate',
      },
    ])
  })

  it('says Single is the only status before the marriage date', () => {
    expect(filingHeadline(unmarriedByDate(2024))).toEqual({
      lines: [{ text: 'You weren’t married on Dec 31, 2024, so Single is your only filing status.' }],
      caution: null,
      marriageDate: null,
    })
  })

  it('asks for the marriage date on a Single year that has none', () => {
    expect(filingHeadline(noDateSingle(2024))).toEqual({
      lines: [],
      caution: null,
      marriageDate: {
        text: 'Married on or before Dec 31, 2024? Set your marriage date in Settings to compare filing jointly and separately.',
        muted: false,
      },
    })
  })

  it('compares a married year without a date, and adds a muted aside', () => {
    expect(filingHeadline(noDateMarried(2024))).toEqual({
      lines: [{ text: 'File jointly for 2024: $1,250.00 less than filing separately.' }],
      caution: null,
      marriageDate: {
        text: 'Set your marriage date in Settings to confirm which statuses 2024 allows.',
        muted: true,
      },
    })
  })
})

describe('missingPieces', () => {
  it('names the tables first, then the deductions & credits', () => {
    expect(missingPieces(filingScenario('married_separate', { tables_missing: ['federal'] }))).toBe(
      'the Federal table',
    )
    expect(
      missingPieces(
        filingScenario('married_separate', { tables_missing: ['federal', 'state', 'capital_gains'] }),
      ),
    ).toBe('the Federal, State and Capital gains tables')
    expect(
      missingPieces(
        filingScenario('married_separate', {
          tables_missing: ['medicare'],
          figures_missing: ['standard_deduction'],
        }),
      ),
    ).toBe('the Medicare table and the deductions & credits')
    expect(missingPieces(filingScenario('married_separate'))).toBeNull()
  })
})

describe('differenceText (the Difference row)', () => {
  it('signs the server’s difference and keeps the cents', () => {
    expect(differenceText(filingScenario('married_separate', { difference: '1250.00' }))).toBe('+$1,250.00')
    expect(differenceText(filingScenario('single', { role: 'reference', difference: '-300.00' }))).toBe(
      '-$300.00',
    )
    expect(differenceText(filingScenario('married_joint', { difference: '0.00' }))).toBe('$0.00')
    expect(
      differenceText(filingScenario('married_separate', { comparable: false, difference: '1250.00' })),
    ).toBe('—')
  })
})

describe('scenarioTiles (spec §12.2)', () => {
  it('badges the recommendation and sets every other column against it', () => {
    expect(scenarioTiles(jointWins(2024))).toEqual([
      {
        status: 'married_joint',
        reference: false,
        label: 'Married filing jointly',
        value: '$60,000.00',
        delta: 'Your 2024 status',
        badge: 'Recommended',
      },
      {
        status: 'married_separate',
        reference: false,
        label: 'Married filing separately',
        value: '$61,250.00',
        delta: '+$1,250 vs. recommended',
      },
      {
        status: 'single',
        reference: true,
        label: 'If unmarried',
        value: '$61,550.00',
        unit: 'Two Single returns · not an option for 2024',
        delta: '+$1,550 vs. recommended',
      },
    ])
  })

  it('reads a cheaper reference as an amount less, and nothing more', () => {
    const c = jointWins(2024)
    c.scenarios[2] = { ...c.scenarios[2], total_tax: '59700.00', difference: '-300.00' }
    expect(scenarioTiles(c)[2].delta).toBe('$300 less than Married filing jointly')
  })

  it('reads a tie as the same', () => {
    expect(scenarioTiles(tiedComparison(2024))[1].delta).toBe('Same as Married filing jointly')
  })

  it('marks a column that is missing something, and badges nothing without a recommendation', () => {
    const figures = scenarioTiles(missingFigures(2024))
    expect(figures[1]).toEqual({
      status: 'married_separate',
      reference: false,
      label: 'Married filing separately',
      value: '$61,250.00',
      delta: 'Missing deductions & credits',
      tone: 'warn',
    })
    expect(figures.map((tile) => tile.badge)).toEqual([undefined, undefined, undefined])
    const tables = scenarioTiles(missingTables(2024))[1]
    expect([tables.value, tables.delta, tables.tone]).toEqual(['—', 'Missing tables', 'warn'])
  })

  it('gives an unmarried year one Single tile, unbadged', () => {
    expect(scenarioTiles(unmarriedByDate(2024))).toEqual([
      { status: 'single', reference: false, label: 'Single', value: '$36,250.00', delta: 'Your 2024 status' },
    ])
  })

  it('hides a difference the server sent for a column that is not comparable (wire 2)', () => {
    const c = jointWins(2024)
    // Only the reference's figures are missing: the server still sends its difference.
    c.scenarios[2] = { ...c.scenarios[2], figures_missing: ['standard_deduction'], comparable: false }
    expect(c.scenarios[2].difference).toBe('1550.00')
    expect(scenarioTiles(c)[2]).toMatchObject({ delta: 'Missing deductions & credits', tone: 'warn' })
    expect(differenceText(c.scenarios[2])).toBe('—')
  })

  it('marks the reference as the year’s own on a married year still filed Single (wire 4)', () => {
    const base = jointWins(2024, { filing_status: 'single' })
    const c = { ...base, scenarios: base.scenarios.map((s) => ({ ...s, is_current: s.role === 'reference' })) }
    expect(scenarioTiles(c).map((tile) => tile.delta)).toEqual([
      undefined,
      '+$1,250 vs. recommended',
      '+$1,550 vs. recommended · Your 2024 status',
    ])
  })

  it('marks no column on an unmarried year filed jointly; the headline stays the unmarried one (wire 4)', () => {
    const base = unmarriedByDate(2024)
    const c: FilingComparison = {
      ...base,
      filing_status: 'married_joint',
      scenarios: base.scenarios.map((s) => ({ ...s, is_current: false })),
    }
    expect(scenarioTiles(c)[0].delta).toBeUndefined()
    expect(cheaperStatus(c)).toBeNull()
    expect(filingHeadline(c).lines).toEqual([
      { text: 'You weren’t married on Dec 31, 2024, so Single is your only filing status.' },
    ])
  })
})

describe('the Deduction cells and the per-return headings (spec §12.3)', () => {
  it('reads each column’s deduction rule', () => {
    expect(jointWins(2024).scenarios.map(deductionText)).toEqual([
      'Standard',
      'Both standard',
      'Each return’s better one',
    ])
    expect(deductionText(missingTables(2024).scenarios[1])).toBe('—')
  })

  it('counts the returns behind a deduction rule', () => {
    const [, separate] = jointWins(2024).scenarios
    expect(deductionText({ ...separate, returns: separate.returns.slice(0, 1) })).toBe('Standard')
    expect(deductionText({ ...separate, returns: [...separate.returns, separate.returns[1]] })).toBe('All standard')
  })

  it('titles each return', () => {
    const [joint, separate] = jointWins(2024).scenarios
    expect(returnTitle(joint, joint.returns[0])).toBe('Joint return')
    expect(separate.returns.map((r) => returnTitle(separate, r))).toEqual(['Alex', 'Sam'])
    expect(returnTitle(separate, { ...separate.returns[0], name: null })).toBe('Primary’s return')
  })

  it('reads a return’s deduction with its amount', () => {
    const r = jointWins(2024).scenarios[0].returns[0]
    expect(returnDeductionText(r)).toBe('Standard · $30,000.00')
    expect(returnDeductionText({ ...r, deduction_method: 'itemized', deduction_amount: '31500.00' })).toBe(
      'Itemized · $31,500.00',
    )
    // Forced to itemize nothing under both_itemized (wire 8): the zero is the answer, not a gap.
    expect(returnDeductionText({ ...r, deduction_method: 'itemized', deduction_amount: '0.00' })).toBe('Itemized · $0.00')
  })
})

describe('column titles and the Recommended badge', () => {
  it('names the reference column for what it is', () => {
    expect(jointWins(2024).scenarios.map(scenarioTitle)).toEqual([
      'Married filing jointly',
      'Married filing separately',
      'If unmarried',
    ])
  })

  it('badges only a married year’s recommended option', () => {
    const c = jointWins(2024)
    expect(c.scenarios.map((s) => isRecommendedColumn(c, s))).toEqual([true, false, false])
    const u = unmarriedByDate(2024)
    expect(isRecommendedColumn(u, u.scenarios[0])).toBe(false)
  })
})

describe('extraDoors (the doors no headline line holds)', () => {
  it('gives the reference column its own door', () => {
    const c = jointWins(2024)
    c.scenarios[2] = {
      ...c.scenarios[2],
      figures_missing: ['standard_deduction'],
      comparable: false,
      difference: null,
    }
    expect(extraDoors(c, filingHeadline(c))).toEqual([
      { status: 'single', text: 'For the If unmarried column, add the deductions & credits for Single in Tax tables.' },
    ])
  })

  it('gives an unmarried year’s Single column a door', () => {
    const c = unmarriedByDate(2024)
    c.scenarios[0] = {
      ...c.scenarios[0],
      tables_missing: ['state'],
      computable: false,
      comparable: false,
      total_tax: null,
      difference: null,
      lines: null,
      returns: [],
    }
    expect(extraDoors(c, filingHeadline(c))).toEqual([
      { status: 'single', text: 'Add the State table for Single in Tax tables.' },
    ])
  })

  it('never repeats a door the headline already holds', () => {
    const c = missingFigures(2024)
    expect(extraDoors(c, filingHeadline(c))).toEqual([])
  })
})

describe('cheaperStatus (the Summary note, spec §13)', () => {
  it('names a cheaper recommendation and what it saves', () => {
    expect(cheaperStatus(separateWins(2024))).toEqual({ status: 'married_separate', saves: '1250.00' })
  })

  it('stays quiet when the year follows its recommendation, or nothing was compared', () => {
    expect(cheaperStatus(jointWins(2024))).toBeNull()
    expect(cheaperStatus(missingFigures(2024))).toBeNull()
    expect(cheaperStatus(noDateSingle(2024))).toBeNull()
    const unpriced = separateWins(2024)
    unpriced.scenarios[0] = { ...unpriced.scenarios[0], comparable: false }
    expect(cheaperStatus(unpriced)).toBeNull()
  })

  it('reads a married year still filed Single through its reference column', () => {
    const base = jointWins(2024, { filing_status: 'single' })
    const filedSingle = {
      ...base,
      scenarios: base.scenarios.map((s) => ({ ...s, is_current: s.filing_status === 'single' })),
    }
    expect(cheaperStatus(filedSingle)).toEqual({ status: 'married_joint', saves: '1550.00' })
    // …and stays quiet when that reference is priced but not comparable (its figures missing).
    const unfigured = {
      ...filedSingle,
      scenarios: filedSingle.scenarios.map((s) =>
        s.role === 'reference' ? { ...s, figures_missing: ['standard_deduction'], comparable: false } : s,
      ),
    }
    expect(cheaperStatus(unfigured)).toBeNull()
  })

  it('never claims a saving the year’s own column does not show', () => {
    // A marriage penalty: a married year still filed Single, and two Single returns cheaper.
    const base = jointWins(2024, { filing_status: 'single' })
    const penalty = {
      ...base,
      scenarios: base.scenarios.map((s) =>
        s.role === 'reference'
          ? { ...s, is_current: true, total_tax: '59700.00', difference: '-300.00' }
          : { ...s, is_current: false },
      ),
    }
    expect(cheaperStatus(penalty)).toBeNull()
    // An exact tie on a year filed separately: the tie goes to jointly, which saves nothing.
    const tied = tiedComparison(2024)
    const filedSeparately = {
      ...tied,
      filing_status: 'married_separate',
      scenarios: tied.scenarios.map((s) => ({ ...s, is_current: s.filing_status === 'married_separate' })),
    }
    expect(cheaperStatus(filedSeparately)).toBeNull()
  })

  it('stays quiet when no column is the year’s own', () => {
    // Unmarried by the marriage date but stored jointly: recommended Single, no column current.
    const unmarried = unmarriedByDate(2024)
    expect(
      cheaperStatus({
        ...unmarried,
        filing_status: 'married_joint',
        scenarios: unmarried.scenarios.map((s) => ({ ...s, is_current: false })),
      }),
    ).toBeNull()
    // A stored status the app does not know (the wire's filing_status is a plain str).
    const odd = jointWins(2024, { filing_status: 'head_of_household' })
    expect(cheaperStatus({ ...odd, scenarios: odd.scenarios.map((s) => ({ ...s, is_current: false })) })).toBeNull()
  })
})

describe('the notes (spec §12.3, §12.5)', () => {
  it('names each scenario note by its column', () => {
    const c = jointWins(2024)
    c.scenarios[1] = { ...c.scenarios[1], notes: ['Capital loss limited to $1,500 on Alex’s separate return.'] }
    expect(scenarioNotes(c)).toEqual([
      'Married filing separately: Capital loss limited to $1,500 on Alex’s separate return.',
    ])
  })

  it('keeps every column’s notes in column order, verbatim', () => {
    const c = jointWins(2024)
    // A state floor can land on any column, the joint one included.
    c.scenarios[0] = { ...c.scenarios[0], notes: ['State exemption credits limited to the state tax on the joint return.'] }
    c.scenarios[1] = {
      ...c.scenarios[1],
      notes: [
        'Capital loss limited to $1,500 on Alex’s separate return.',
        'State exemption credits limited to the state tax on Sam’s separate return.',
      ],
    }
    c.scenarios[2] = { ...c.scenarios[2], notes: ['State exemption credits limited to the state tax on Sam’s return.'] }
    expect(scenarioNotes(c)).toEqual([
      'Married filing jointly: State exemption credits limited to the state tax on the joint return.',
      'Married filing separately: Capital loss limited to $1,500 on Alex’s separate return.',
      'Married filing separately: State exemption credits limited to the state tax on Sam’s separate return.',
      'If unmarried: State exemption credits limited to the state tax on Sam’s return.',
    ])
  })

  it('explains payroll tables the year’s own status lacks', () => {
    expect(payrollNote(jointWins(2024))).toBeNull()
    expect(payrollNote(jointWins(2024, { payroll_tables_missing: ['disability'] }))).toBe(
      'No default Disability table for 2024 (Married filing jointly): every column counts it as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
    )
    expect(payrollNote(jointWins(2024, { payroll_tables_missing: ['social_security', 'disability'] }))).toBe(
      'No default Social Security and Disability tables for 2024 (Married filing jointly): every column counts them as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
    )
  })

  it('words a stored status the app does not know as itself', () => {
    expect(
      payrollNote({ ...jointWins(2024), filing_status: 'head_of_household', payroll_tables_missing: ['disability'] }),
    ).toBe(
      'No default Disability table for 2024 (head_of_household): every column counts it as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
    )
    expect(statusWords('married_separate')).toBe('Married filing separately')
  })

  it('names each engine warning once, by every column that raised it, verbatim', () => {
    const c = jointWins(2024)
    const spouse = 'missing inputs defaulted to 0: hsa_contributions'
    const deduction = 'No standard or itemized deduction entered for 2024 — federal tax is overstated'
    c.scenarios[1] = { ...c.scenarios[1], warnings: [spouse, deduction] }
    c.scenarios[2] = { ...c.scenarios[2], warnings: [spouse] }
    expect(scenarioWarnings(c)).toEqual([
      `Married filing separately and If unmarried: ${spouse}`,
      `Married filing separately: ${deduction}`,
    ])
    expect(scenarioWarnings(jointWins(2024))).toEqual([])
  })

  it('keeps three standing notes and the Settings door', () => {
    expect(STANDING_NOTES).toHaveLength(3)
    expect(HOUSEHOLD_SETTINGS).toBe('/settings?section=household#household')
  })
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run src/components/taxes/filingComparison.test.ts --maxWorkers=2`
Expected: FAIL — the suite does not load: `Failed to resolve import "./filingComparison" from "src/components/taxes/filingComparison.test.ts"`.

- [ ] **Step 4: Write the view's words**

Create `src/components/taxes/filingComparison.ts`:

```ts
// The Filing status view's words (2026-12-07 filing-status spec §12): the headline, the tiles,
// the table's cells, the doors and the notes are pure functions of the server's comparison,
// tested without a DOM (filingComparison.test.ts). Money is the server's 2dp strings rendered
// verbatim (global rule 9): the browser's only arithmetic is the sign of a difference.
import { FILING_STATUSES, FILING_STATUS_LABELS, jurisdictionLabel } from '../../api/taxes'
import type {
  ComparisonLines,
  ComparisonReturn,
  ComparisonScenario,
  FilingComparison,
  FilingStatus,
} from '../../types/api'
import { formatCurrency, formatCurrencyWhole } from '../../utils/format'

/** Where the marriage date is entered: Settings → Household (the guide's own address for it). */
export const HOUSEHOLD_SETTINGS = '/settings?section=household#household'

/** The breakdown's tax lines, in the spec's row order (§12.3). */
export const LINE_ROWS: readonly { key: keyof ComparisonLines; label: string }[] = [
  { key: 'federal', label: 'Federal income tax' },
  { key: 'capital_gains', label: 'Capital gains tax' },
  { key: 'niit', label: 'Net investment income tax' },
  { key: 'state', label: 'State income tax' },
  { key: 'medicare', label: 'Medicare' },
  { key: 'social_security', label: 'Social Security' },
  { key: 'disability', label: 'State disability (SDI)' },
]

/** The notes under the comparison (§12.5). The view shows them on married years only: all three
 *  are about separate returns, and an unmarried year has no such column. */
export const STANDING_NOTES: readonly string[] = [
  'Household lines (investments, itemized deductions, 1099 income) sit on the primary’s return in the separate columns.',
  'California community-property splitting isn’t modeled. Credits the app doesn’t model (education, dependent care, earned income) are mostly unavailable on separate returns, which would only add to filing jointly’s advantage.',
  'Filing separately can still be right for reasons the app can’t see: medical costs above 7.5% of AGI, income-driven student-loan payments, or keeping tax liabilities separate.',
]

/** The second headline line under a recommendation to file separately (§12.1). */
export const SEPARATE_CAUTION =
  'This doesn’t split community income between your returns as California requires; confirm with a tax preparer before filing separately.'

/** Is this one of the three statuses the app files under? The year's own status arrives as a
 *  plain string (FilingComparisonOut.filing_status: str — an odd stored value is served, not
 *  refused), so it is checked before it is labelled or linked to. */
export function isFilingStatus(status: string): status is FilingStatus {
  return (FILING_STATUSES as readonly string[]).includes(status)
}

/** A status in words; one the app does not know reads as itself, never "undefined". */
export function statusWords(status: string): string {
  return isFilingStatus(status) ? FILING_STATUS_LABELS[status] : status
}

/** A column's title: the reference column is named for what it is, not for its status (§12.2). */
export function scenarioTitle(s: ComparisonScenario): string {
  return s.role === 'reference' ? 'If unmarried' : s.label
}

// "A", "A and B", "A, B and C".
function listOf(items: string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/** What a column lacks, as one phrase ("the Federal and State tables and the deductions &
 *  credits"), or null when it lacks nothing. */
export function missingPieces(s: ComparisonScenario): string | null {
  const pieces: string[] = []
  if (s.tables_missing.length > 0) {
    const names = s.tables_missing.map(jurisdictionLabel)
    pieces.push(`the ${listOf(names)} table${names.length === 1 ? '' : 's'}`)
  }
  if (s.figures_missing.length > 0) pieces.push('the deductions & credits')
  return pieces.length === 0 ? null : pieces.join(' and ')
}

// The sign of a server difference: the one piece of arithmetic the browser does on money.
const sign = (value: string) => Math.sign(Number(value))
const unsigned = (value: string) => value.replace(/^-/, '')

/** The table's Difference cell: signed, with the cents; an em dash where the column takes no
 *  part in the comparison. */
export function differenceText(s: ComparisonScenario): string {
  if (!s.computable || !s.comparable || s.difference === null) return '—'
  return sign(s.difference) > 0 ? `+${formatCurrency(s.difference)}` : formatCurrency(s.difference)
}

/** Does this column carry the Recommended badge? Only a married year's recommended option: an
 *  unmarried year's one column has nothing it is recommended over. */
export function isRecommendedColumn(c: FilingComparison, s: ComparisonScenario): boolean {
  return c.married_at_year_end && s.role === 'option' && c.recommended === s.filing_status
}

/** One headline sentence; `tablesFor` puts a door to that status' Tax tables tab beside it. */
export interface HeadlineLine {
  text: string
  tablesFor?: FilingStatus
}

export interface FilingHeadline {
  lines: HeadlineLine[]
  /** The second line under a recommendation to file separately. */
  caution: string | null
  /** The marriage-date nudge, with its Settings door; `muted` when it is an aside. */
  marriageDate: { text: string; muted: boolean } | null
}

/** The headline (§12.1), composed from the response. */
export function filingHeadline(c: FilingComparison): FilingHeadline {
  if (!c.married_at_year_end) {
    if (c.married_basis === 'marriage_date') {
      return {
        lines: [{ text: `You weren’t married on Dec 31, ${c.year}, so Single is your only filing status.` }],
        caution: null,
        marriageDate: null,
      }
    }
    return {
      lines: [],
      caution: null,
      marriageDate: {
        text: `Married on or before Dec 31, ${c.year}? Set your marriage date in Settings to compare filing jointly and separately.`,
        muted: false,
      },
    }
  }
  const marriageDate =
    c.married_basis === 'filing_status'
      ? { text: `Set your marriage date in Settings to confirm which statuses ${c.year} allows.`, muted: true }
      : null
  const option = (status: FilingStatus) =>
    c.scenarios.find((s) => s.role === 'option' && s.filing_status === status)
  const joint = option('married_joint')
  const separate = option('married_separate')
  if (c.recommended === 'married_joint' && separate !== undefined && separate.difference !== null) {
    const text =
      sign(separate.difference) === 0
        ? `Filing jointly and separately cost the same for ${c.year}, so file jointly.`
        : `File jointly for ${c.year}: ${formatCurrency(separate.difference)} less than filing separately.`
    return { lines: [{ text }], caution: null, marriageDate }
  }
  if (c.recommended === 'married_separate' && joint !== undefined && joint.difference !== null) {
    return {
      lines: [
        { text: `File separately for ${c.year}: ${formatCurrency(joint.difference)} less than filing jointly.` },
      ],
      caution: SEPARATE_CAUTION,
      marriageDate,
    }
  }
  // No recommendation: say what each option needs before it can be compared.
  const lines: HeadlineLine[] = []
  for (const s of c.scenarios) {
    if (s.role !== 'option' || s.comparable) continue
    const what = missingPieces(s)
    if (what !== null) {
      lines.push({ text: `To compare, add ${what} for ${s.label} in Tax tables.`, tablesFor: s.filing_status })
    }
  }
  return { lines, caution: null, marriageDate }
}

/** A door the headline does not already hold: the reference column's, or an unmarried year's. */
export interface TablesDoorLine {
  status: FilingStatus
  text: string
}

export function extraDoors(c: FilingComparison, headline: FilingHeadline): TablesDoorLine[] {
  const named = new Set(headline.lines.map((line) => line.tablesFor))
  const doors: TablesDoorLine[] = []
  for (const s of c.scenarios) {
    const what = missingPieces(s)
    if (what === null) continue
    if (s.role === 'reference') {
      doors.push({
        status: s.filing_status,
        text: `For the If unmarried column, add ${what} for ${FILING_STATUS_LABELS[s.filing_status]} in Tax tables.`,
      })
    } else if (!named.has(s.filing_status)) {
      doors.push({ status: s.filing_status, text: `Add ${what} for ${s.label} in Tax tables.` })
    }
  }
  return doors
}

/** One StatTile per column (§12.2). */
export interface ScenarioTile {
  status: FilingStatus
  reference: boolean
  label: string
  value: string
  /** The reference tile's subtitle, on StatTile's unit line. */
  unit?: string
  delta?: string
  tone?: 'warn'
  badge?: string
}

export function scenarioTiles(c: FilingComparison): ScenarioTile[] {
  const recommendedLabel = c.recommended === null ? null : FILING_STATUS_LABELS[c.recommended]
  return c.scenarios.map((s): ScenarioTile => {
    const missing = !s.computable ? 'Missing tables' : !s.comparable ? 'Missing deductions & credits' : null
    const clauses: string[] = []
    if (missing !== null) {
      clauses.push(missing)
    } else if (
      !(s.role === 'option' && s.filing_status === c.recommended) &&
      s.difference !== null &&
      recommendedLabel !== null
    ) {
      // Whole dollars on a tile (the house tile rule); the table keeps the cents. A cheaper
      // reference says by how much and nothing more: the tile never suggests filing Single.
      const d = sign(s.difference)
      clauses.push(
        d > 0
          ? `+${formatCurrencyWhole(s.difference)} vs. recommended`
          : d < 0
            ? `${formatCurrencyWhole(unsigned(s.difference))} less than ${recommendedLabel}`
            : `Same as ${recommendedLabel}`,
      )
    }
    if (s.is_current) clauses.push(`Your ${c.year} status`)
    return {
      status: s.filing_status,
      reference: s.role === 'reference',
      label: scenarioTitle(s),
      value: formatCurrency(s.total_tax),
      unit: s.role === 'reference' ? `Two Single returns · not an option for ${c.year}` : undefined,
      delta: clauses.length > 0 ? clauses.join(' · ') : undefined,
      tone: missing !== null ? 'warn' : undefined,
      badge: isRecommendedColumn(c, s) ? 'Recommended' : undefined,
    }
  })
}

/** The Deduction row (§12.3). "Both" is a couple's two returns; one return reads its own method,
 *  and a roster of three or more reads "All". */
export function deductionText(s: ComparisonScenario): string {
  if (!s.computable || s.returns.length === 0) return '—'
  if (s.returns.length === 1) return s.returns[0].deduction_method === 'itemized' ? 'Itemized' : 'Standard'
  const all = s.returns.length === 2 ? 'Both' : 'All'
  if (s.deduction_rule === 'both_standard') return `${all} standard`
  if (s.deduction_rule === 'both_itemized') return `${all} itemized`
  return 'Each return’s better one'
}

/** A return's column heading in "Show each return". */
export function returnTitle(s: ComparisonScenario, r: ComparisonReturn): string {
  if (s.filing_status === 'married_joint') return 'Joint return'
  return r.name ?? 'Primary’s return'
}

/** A return's deduction: its method and amount. */
export function returnDeductionText(r: ComparisonReturn): string {
  return `${r.deduction_method === 'itemized' ? 'Itemized' : 'Standard'} · ${formatCurrency(r.deduction_amount)}`
}

/** The Summary's one-line note (§13): a recommendation that differs from the year's status, and
 *  what it saves against the year's own column. Null when the year already follows it, or when
 *  the year's own column was not compared. */
export function cheaperStatus(c: FilingComparison): { status: FilingStatus; saves: string } | null {
  if (c.recommended === null || c.recommended === c.filing_status) return null
  const current = c.scenarios.find((s) => s.is_current)
  if (current === undefined || !current.comparable || current.difference === null) return null
  if (sign(current.difference) <= 0) return null
  return { status: c.recommended, saves: current.difference }
}

/** Scenario notes, each named by its column, in column order and verbatim (§12.3): one per return
 *  whose state line was floored at 0 (on any column, the joint one included) and the capital-loss
 *  clamp on a separate return. */
export function scenarioNotes(c: FilingComparison): string[] {
  return c.scenarios.flatMap((s) => s.notes.map((note) => `${scenarioTitle(s)}: ${note}`))
}

/** The engine's own warnings (spec §11.5: each once across a column's returns), each sentence
 *  once across the columns, named by every column that raised it, in column order. Verbatim,
 *  never reworded — the Summary shows the year's own the same way. These add what only the
 *  comparison runs: a spouse's own missing inputs on the separate returns, and advisories
 *  about one status' tables. */
export function scenarioWarnings(c: FilingComparison): string[] {
  const raisedBy = new Map<string, string[]>()
  for (const s of c.scenarios) {
    for (const warning of s.warnings) {
      const columns = raisedBy.get(warning) ?? []
      if (!columns.includes(scenarioTitle(s))) columns.push(scenarioTitle(s))
      raisedBy.set(warning, columns)
    }
  }
  return Array.from(raisedBy, ([warning, columns]) => `${listOf(columns)}: ${warning}`)
}

/** DEFAULT payroll tables the year's own status lacks (wire 7). Every column walks the year
 *  status' payroll tables, so the line is the same in every column — $0 for anyone without a
 *  table of their own (a person with one still walks it) — and the differences hold. */
export function payrollNote(c: FilingComparison): string | null {
  if (c.payroll_tables_missing.length === 0) return null
  const labels = c.payroll_tables_missing.map(jurisdictionLabel)
  const one = labels.length === 1
  return `No default ${listOf(labels)} table${one ? '' : 's'} for ${c.year} (${statusWords(c.filing_status)}): every column counts ${one ? 'it' : 'them'} as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.`
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run src/components/taxes/filingComparison.test.ts --maxWorkers=2`
Expected: PASS — 38 tests.

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx eslint src/testing/filingFixtures.ts src/components/taxes/filingComparison.ts src/components/taxes/filingComparison.test.ts`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/testing/filingFixtures.ts src/components/taxes/filingComparison.ts src/components/taxes/filingComparison.test.ts
git commit -m "feat(filing-view): comparison fixtures and the view's words"
```

---

## Task 4: The Filing status card's skeleton height

**Files:**
- Modify: `src/components/skeletonMetrics.ts` (the end of `FEED_SKELETON`)
- Test: `src/components/skeletonMetrics.test.ts`

Every feed ghost on the app reserves a height from `FEED_SKELETON`, never a literal at the call site (the house rule `PageSkeleton.test.tsx` enforces). There is no real comparison to measure yet, so this height is derived term by term from the panel's CSS (Task 5) and the shared metrics; it is on the eyeball list for a measurement at 1440 in Edge once lane B's endpoint serves real data.

- [ ] **Step 1: Write the failing test**

In `src/components/skeletonMetrics.test.ts` replace:

```ts
    expect([FEED_SKELETON.paycheckBreakdown, FEED_SKELETON.compVesting, FEED_SKELETON.compEvents, FEED_SKELETON.compGrants, FEED_SKELETON.esppLots, FEED_SKELETON.esppOfferings]).toEqual([396, 41, 334, 604, 790, 276])
```

with:

```ts
    expect([FEED_SKELETON.paycheckBreakdown, FEED_SKELETON.compVesting, FEED_SKELETON.compEvents, FEED_SKELETON.compGrants, FEED_SKELETON.esppLots, FEED_SKELETON.esppOfferings, FEED_SKELETON.taxesFiling]).toEqual([396, 41, 334, 604, 790, 276, 710])
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/components/skeletonMetrics.test.ts --maxWorkers=2`
Expected: FAIL in "converts an outer box to a ghost BODY (never negative), sizes a chart card, derives each feed" — the received array ends in `undefined` where `710` is expected.

- [ ] **Step 3: Add the metric**

In `src/components/skeletonMetrics.ts` replace:

```ts
  esppOfferings: 276,
} as const
```

with:

```ts
  esppOfferings: 276,
  // The Filing status card (2026-12-07 filing-status spec §12.6), derived rather than measured — no
  // real comparison existed to measure: the header's 7px over the ghost label CARD_CHROME counts; the
  // headline 46 (a 0.9rem line 21.6, its 0.4rem gap 6.4, the block's 0.2rem top 3.2 and 0.9rem bottom
  // 14.4); the tile row — a tile, its unit line 19 and the 1rem under the row; the table's 0.4rem top
  // and eleven rows (header, seven lines, Total, Difference, Deduction); the "Show each return" summary
  // 28 and its 0.75rem margin 12; the three standing notes (1rem margin, four hint lines, 0.5rem
  // between paragraphs × 3). A one-column unmarried year is shorter, and the ghost errs tall there.
  taxesFiling: 7 + 46 + (STAT_TILE + 19 + 16) + (6 + 11 * TABLE_ROW) + (28 + 12) + (16 + 4 * HINT_LINE + 3 * 8),
} as const
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/components/skeletonMetrics.test.ts --maxWorkers=2`
Expected: PASS (every test in the file).

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx eslint src/components/skeletonMetrics.ts src/components/skeletonMetrics.test.ts`
Expected: no output.

- [ ] **Step 5: Commit**

```bash
git add src/components/skeletonMetrics.ts src/components/skeletonMetrics.test.ts
git commit -m "feat(filing-view): the Filing status card's skeleton height"
```

---

## Task 5: The Filing status panel

**Files:**
- Create: `src/components/taxes/FilingStatusPanel.tsx`
- Modify: `src/components/taxes/taxes.css` (append only)
- Test: `src/components/taxes/FilingStatusPanel.test.tsx`
- Test: `src/components/PageSkeleton.test.tsx` (one pin)

The panel is a `Feed` around one card, in the order spec §12 lists: the heading, the headline (with its doors, the caution, the marriage-date line and the **Change {year} to {status}** button), a payroll note when the year's own status lacks a payroll table, the tile row, the doors no headline line holds, the breakdown table, the "Show each return" disclosure, the scenario notes with the engine's warnings after them (one muted `.tax-warnings` box, each warning once, named by the columns that raised it) and the standing notes. It owns no fetch: the page passes the comparison, its busy flag, its error and the Retry (Task 6).

Three layout facts to keep:
- `StatTile` takes no children, so a column's door never sits inside its tile: it sits on the headline line that names the column, or on a `.filing-door` line under the tiles (the reference column, an unmarried year's Single).
- The tile fence (`src/components/tileRowFence.test.ts`) allows only `StatTile`s in a `.kpi-row`, or a `div.stat-tile-slot` holding exactly one. The reference tile is wrapped in a slot (for `.filing-reference`), and nothing else — not even a JSX comment — may sit inside that slot.
- The **Recommended** badge is text (never color alone): `StatTile`'s `badge` on the tile and a `.badge` span in the table's header cell.
- The two tables scroll sideways in a plain `.filing-table-scroll` box, not `TableScroll`: that component is the house's capped box for long tables (a height cap, a sticky header, edge fades), and these are eleven-row tables that never need a cap.

- [ ] **Step 1: Pin the ghost to its metric**

In `src/components/PageSkeleton.test.tsx` replace:

```tsx
    expect(page('EsppPage')).toContain('height: FEED_SKELETON.esppOfferings')
```

with:

```tsx
    expect(page('EsppPage')).toContain('height: FEED_SKELETON.esppOfferings')
    expect(readFileSync(path.join(__dirname, 'taxes', 'FilingStatusPanel.tsx'), 'utf8')).toContain('height: FEED_SKELETON.taxesFiling')
```

- [ ] **Step 2: Write the failing panel test**

Create `src/components/taxes/FilingStatusPanel.test.tsx`:

```tsx
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FEED_SKELETON } from '../skeletonMetrics'
import {
  filingScenario,
  jointWins,
  missingFigures,
  missingTables,
  noDateMarried,
  noDateSingle,
  separateWins,
  tiedComparison,
  unmarriedByDate,
} from '../../testing/filingFixtures'
import type { ComparisonReturn, FilingComparison } from '../../types/api'
import FilingStatusPanel, { type FilingStatusPanelProps } from './FilingStatusPanel'
import { SEPARATE_CAUTION, STANDING_NOTES } from './filingComparison'

afterEach(cleanup)

type ChangeStatus = FilingStatusPanelProps['onChangeStatus']

function props(): Omit<FilingStatusPanelProps, 'comparison'> {
  return {
    busy: false,
    error: null,
    onRetry: vi.fn(),
    onChangeStatus: vi.fn<ChangeStatus>().mockResolvedValue(true),
    changing: false,
    locked: false,
    onOpenTables: vi.fn(),
  }
}

// The panel renders a <Link> (the Settings door), so every render goes through a router.
function renderPanel(comparison: FilingComparison | null, over: Partial<FilingStatusPanelProps> = {}) {
  const base: FilingStatusPanelProps = { ...props(), comparison, ...over }
  const view = render(
    <MemoryRouter>
      <FilingStatusPanel {...base} />
    </MemoryRouter>,
  )
  return {
    ...base,
    rerenderWith: (more: Partial<FilingStatusPanelProps>) =>
      view.rerender(
        <MemoryRouter>
          <FilingStatusPanel {...base} {...more} />
        </MemoryRouter>,
      ),
  }
}

// A promise the test settles by hand: the only way to hold a status change in flight.
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const tile = (label: string): HTMLElement => {
  const found = Array.from(document.querySelectorAll<HTMLElement>('.stat-tile')).find(
    (el) => el.querySelector('.stat-label-text')?.textContent === label,
  )
  if (found === undefined) throw new Error(`no tile labelled ${label}`)
  return found
}
const tileValue = (label: string) => tile(label).querySelector('.stat-value-figure')?.textContent
const tileDelta = (label: string) => tile(label).querySelector('.stat-delta')?.textContent
const tileBadge = (label: string) => tile(label).querySelector('.stat-badge')?.textContent ?? null

const headerTexts = (table: Element) =>
  Array.from(table.querySelectorAll('thead tr')).map((tr) =>
    Array.from(tr.querySelectorAll('th')).map((th) => th.textContent),
  )
const rowLabels = (table: Element) =>
  Array.from(table.querySelectorAll('tbody tr')).map((tr) => tr.querySelector('td')?.textContent)
const row = (table: Element, label: string) => {
  const found = Array.from(table.querySelectorAll('tbody tr')).find(
    (tr) => tr.querySelector('td')?.textContent === label,
  )
  if (found === undefined) throw new Error(`no row ${label}`)
  return Array.from(found.querySelectorAll('td'))
    .slice(1)
    .map((td) => td.textContent)
}
const mainTable = (year: number) =>
  screen.getByRole('table', { name: `Total tax for ${year} under each filing status` })
const returnsTable = (): Element => {
  const table = document.querySelector('details.filing-returns table')
  if (table === null) throw new Error('no per-return table')
  return table
}

describe('FilingStatusPanel (2026-12-07 filing-status spec §12)', () => {
  it('recommends filing jointly: headline, tiles, the breakdown and the standing notes', () => {
    renderPanel(jointWins(2024))

    expect(screen.getByText('File jointly for 2024: $1,250.00 less than filing separately.')).toBeTruthy()
    // The year already follows the recommendation: nothing to change.
    expect(screen.queryByRole('button', { name: /^Change 2024 to/ })).toBeNull()

    expect(tileValue('Married filing jointly')).toBe('$60,000.00')
    expect(tileDelta('Married filing jointly')).toBe('Your 2024 status')
    expect(tileBadge('Married filing jointly')).toBe('Recommended')
    expect(tileDelta('Married filing separately')).toBe('+$1,250 vs. recommended')
    expect(tileBadge('Married filing separately')).toBeNull()
    const reference = tile('If unmarried')
    expect(reference.querySelector('.stat-value-unit')?.textContent?.trim()).toBe(
      'Two Single returns · not an option for 2024',
    )
    expect(reference.parentElement?.className).toBe('stat-tile-slot filing-reference')

    const table = mainTable(2024)
    expect(headerTexts(table)).toEqual([
      ['Tax', 'Married filing jointly Recommended', 'Married filing separately', 'If unmarried'],
    ])
    expect(rowLabels(table)).toEqual([
      'Federal income tax',
      'Capital gains tax',
      'Net investment income tax',
      'State income tax',
      'Medicare',
      'Social Security',
      'State disability (SDI)',
      'Total',
      'Difference',
      'Deduction',
    ])
    expect(row(table, 'Federal income tax')).toEqual(['$31,000.00', '$32,000.00', '$32,200.00'])
    expect(row(table, 'Total')).toEqual(['$60,000.00', '$61,250.00', '$61,550.00'])
    expect(row(table, 'Difference')).toEqual(['$0.00', '+$1,250.00', '+$1,550.00'])
    expect(row(table, 'Deduction')).toEqual(['Standard', 'Both standard', 'Each return’s better one'])

    for (const note of STANDING_NOTES) expect(screen.getByText(note).className).toBe('drill-hint')
  })

  it('splits each column into its returns under "Show each return"', () => {
    renderPanel(jointWins(2024))

    expect(document.querySelector('details.filing-returns .disclosure-summary')?.textContent).toBe(
      'Show each return',
    )
    const table = returnsTable()
    expect(table.querySelector('caption')?.textContent).toBe('Each return behind the 2024 comparison')
    expect(headerTexts(table)).toEqual([
      ['Tax', 'Married filing jointly', 'Married filing separately', 'If unmarried'],
      ['Joint return', 'Alex', 'Sam', 'Alex', 'Sam'],
    ])
    expect(
      Array.from(table.querySelectorAll('thead tr:first-child th')).map((th) => th.getAttribute('colspan')),
    ).toEqual([null, '1', '2', '2'])
    expect(row(table, 'Total')).toEqual(['$60,000.00', '$36,250.00', '$25,000.00', '$36,400.00', '$25,150.00'])
    expect(row(table, 'AGI')).toEqual([
      '$290,000.00',
      '$180,000.00',
      '$110,000.00',
      '$180,000.00',
      '$110,000.00',
    ])
    expect(row(table, 'Deduction')).toEqual([
      'Standard · $30,000.00',
      'Standard · $15,000.00',
      'Standard · $15,000.00',
      'Standard · $15,000.00',
      'Standard · $15,000.00',
    ])
  })

  it('has no per-return split when every column is one return', () => {
    renderPanel(unmarriedByDate(2024))
    expect(document.querySelector('details.filing-returns')).toBeNull()
  })

  it('recommends filing separately with the caution, and its Change button calls the page', async () => {
    const view = renderPanel(separateWins(2024))

    expect(screen.getByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    expect(screen.getByText(SEPARATE_CAUTION).className).toBe('filing-headline-caution')
    expect(tileBadge('Married filing separately')).toBe('Recommended')
    expect(tileDelta('Married filing jointly')).toBe('+$1,250 vs. recommended · Your 2024 status')

    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    fireEvent.click(change)
    expect(view.onChangeStatus).toHaveBeenCalledWith('married_separate', change)
    // The page's promise settles: the button lets go of its own press.
    await act(async () => {})
  })

  it('spins only for its own press, and goes quiet while the page is busy', async () => {
    const view = renderPanel(separateWins(2024), { changing: true, locked: true })
    const change = () => screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    // A change the scope row's dialog started: quiet, but no spinner on this button.
    expect(change().getAttribute('aria-busy')).toBeNull()
    expect(change().getAttribute('aria-disabled')).toBe('true')

    const pending = deferred<boolean>()
    const onChangeStatus = vi.fn<ChangeStatus>().mockReturnValue(pending.promise)
    view.rerenderWith({ onChangeStatus, changing: false, locked: false })
    fireEvent.click(change())
    view.rerenderWith({ onChangeStatus, changing: true, locked: true })
    expect(change().getAttribute('aria-busy')).toBe('true')

    await act(async () => pending.resolve(true))
    // Settled: the spinner goes even while the page still reports a change in flight.
    await waitFor(() => expect(change().getAttribute('aria-busy')).toBeNull())
  })

  it('sends an exact tie to filing jointly', () => {
    renderPanel(tiedComparison(2024))
    expect(screen.getByText('Filing jointly and separately cost the same for 2024, so file jointly.')).toBeTruthy()
    expect(tileDelta('Married filing separately')).toBe('Same as Married filing jointly')
    expect(row(mainTable(2024), 'Difference')).toEqual(['$0.00', '$0.00', '+$1,550.00'])
  })

  it('prices a column missing its deductions & credits, and opens that status’ tables', () => {
    const view = renderPanel(missingFigures(2024))

    const line = screen.getByText(
      'To compare, add the deductions & credits for Married filing separately in Tax tables.',
    )
    expect(tileValue('Married filing separately')).toBe('$61,250.00')
    expect(tileDelta('Married filing separately')).toBe('Missing deductions & credits')
    expect(tile('Married filing separately').querySelector('.stat-delta')?.className).toContain('stat-delta-warn')
    // No recommendation: no badge anywhere, no differences, nothing to change to.
    expect(document.querySelectorAll('.stat-badge')).toHaveLength(0)
    expect(row(mainTable(2024), 'Difference')).toEqual(['—', '—', '—'])
    expect(screen.queryByRole('button', { name: /^Change 2024 to/ })).toBeNull()

    fireEvent.click(within(line).getByRole('button', { name: 'Open Married filing separately tables' }))
    expect(view.onOpenTables).toHaveBeenCalledWith('married_separate')
  })

  it('reads a column missing tables as a dash, and leaves it out of the per-return split', () => {
    renderPanel(missingTables(2024))

    expect(
      screen.getByText('To compare, add the Federal and State tables for Married filing separately in Tax tables.'),
    ).toBeTruthy()
    expect(tileValue('Married filing separately')).toBe('—')
    expect(tileDelta('Married filing separately')).toBe('Missing tables')
    const table = mainTable(2024)
    expect(row(table, 'Federal income tax')[1]).toBe('—')
    expect(row(table, 'Total')[1]).toBe('—')
    expect(row(table, 'Deduction')[1]).toBe('—')
    expect(headerTexts(returnsTable())[0]).toEqual(['Tax', 'Married filing jointly', 'If unmarried'])
  })

  it('gives a year before the marriage date its one Single column', () => {
    renderPanel(unmarriedByDate(2024))

    expect(screen.getByText('You weren’t married on Dec 31, 2024, so Single is your only filing status.')).toBeTruthy()
    expect(Array.from(document.querySelectorAll('.stat-label-text')).map((el) => el.textContent)).toEqual(['Single'])
    expect(tileValue('Single')).toBe('$36,250.00')
    expect(tileDelta('Single')).toBe('Your 2024 status')
    expect(tileBadge('Single')).toBeNull()
    expect(headerTexts(mainTable(2024))).toEqual([['Tax', 'Single']])
    // The standing notes are about separate returns, which this year has no column for.
    expect(screen.queryByText(STANDING_NOTES[0])).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open Settings → Household' })).toBeNull()
  })

  it('asks a Single year with no marriage date for one, with a door to Settings', () => {
    renderPanel(noDateSingle(2024))

    const line = screen.getByText(
      /^Married on or before Dec 31, 2024\? Set your marriage date in Settings to compare filing jointly and separately\.$/,
    )
    expect(line.className).toBe('filing-headline-line')
    expect(within(line).getByRole('link', { name: 'Open Settings → Household' }).getAttribute('href')).toBe(
      '/settings?section=household#household',
    )
  })

  it('compares a married year with no marriage date, with a muted aside', () => {
    renderPanel(noDateMarried(2024))

    expect(screen.getByText('File jointly for 2024: $1,250.00 less than filing separately.')).toBeTruthy()
    const aside = screen.getByText('Set your marriage date in Settings to confirm which statuses 2024 allows.')
    expect(aside.className).toBe('drill-hint')
    expect(within(aside).getByRole('link', { name: 'Open Settings → Household' }).getAttribute('href')).toBe(
      '/settings?section=household#household',
    )
  })

  it('explains a missing payroll table, names scenario notes, and gives the reference its door', () => {
    const base = jointWins(2024, { payroll_tables_missing: ['disability'] })
    const [joint, separate] = base.scenarios
    const comparison: FilingComparison = {
      ...base,
      scenarios: [
        joint,
        { ...separate, notes: ['Capital loss limited to $1,500 on Alex’s separate return.'] },
        filingScenario('single', {
          role: 'reference',
          tables_missing: ['federal'],
          computable: false,
          comparable: false,
        }),
      ],
    }
    const view = renderPanel(comparison)

    const payroll = screen.getByText(
      'No default Disability table for 2024 (Married filing jointly): every column counts it as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
    )
    fireEvent.click(within(payroll).getByRole('button', { name: 'Open Married filing jointly tables' }))
    expect(view.onOpenTables).toHaveBeenLastCalledWith('married_joint')

    expect(
      screen.getByText('Married filing separately: Capital loss limited to $1,500 on Alex’s separate return.'),
    ).toBeTruthy()

    const door = screen.getByText('For the If unmarried column, add the Federal table for Single in Tax tables.')
    fireEvent.click(within(door).getByRole('button', { name: 'Open Single tables' }))
    expect(view.onOpenTables).toHaveBeenLastCalledWith('single')
  })

  it('words a stored status it does not know as itself, and offers no door to it', async () => {
    const base = noDateSingle(2024)
    const view = renderPanel({
      ...base,
      filing_status: 'head_of_household',
      payroll_tables_missing: ['social_security', 'disability'],
      scenarios: base.scenarios.map((s) => ({ ...s, is_current: false })),
    })
    expect(
      screen.getByText(
        'No default Social Security and Disability tables for 2024 (head_of_household): every column counts them as $0 for anyone without a table of their own, so each total is low by the same amount and the differences hold.',
      ),
    ).toBeTruthy()
    expect(document.body.textContent).not.toContain('undefined')
    expect(screen.queryByRole('button', { name: /^Open .* tables$/ })).toBeNull()
    const change = screen.getByRole('button', { name: 'Change 2024 to Single' })
    fireEvent.click(change)
    expect(view.onChangeStatus).toHaveBeenCalledWith('single', change)
    await act(async () => {})
  })

  it('shows the engine’s warnings once each, muted, named by the columns that raised them', () => {
    const c = jointWins(2024)
    const spouse = 'missing inputs defaulted to 0: hsa_contributions'
    c.scenarios[1] = { ...c.scenarios[1], warnings: [spouse] }
    c.scenarios[2] = { ...c.scenarios[2], warnings: [spouse] }
    renderPanel(c)
    const line = screen.getByText(`Married filing separately and If unmarried: ${spouse}`)
    expect(line.closest('.tax-warnings')?.className).toBe('tax-warnings')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the unmarried headline when the one Single column cannot compute (wire 3)', () => {
    const base = unmarriedByDate(2024)
    const view = renderPanel({
      ...base,
      scenarios: [
        {
          ...base.scenarios[0],
          tables_missing: ['medicare'],
          computable: false,
          comparable: false,
          total_tax: null,
          difference: null,
          lines: null,
          returns: [],
        },
      ],
    })
    expect(screen.getByText('You weren’t married on Dec 31, 2024, so Single is your only filing status.')).toBeTruthy()
    expect(tileValue('Single')).toBe('—')
    expect(tileDelta('Single')).toBe('Missing tables · Your 2024 status')
    const table = mainTable(2024)
    for (const label of ['Federal income tax', 'Total', 'Difference', 'Deduction']) expect(row(table, label)).toEqual(['—'])
    expect(document.querySelector('section.card')?.textContent).not.toMatch(/null|NaN|undefined|\$0\.00/)
    const door = screen.getByText('Add the Medicare table for Single in Tax tables.')
    fireEvent.click(within(door).getByRole('button', { name: 'Open Single tables' }))
    expect(view.onOpenTables).toHaveBeenCalledWith('single')
  })

  it('offers a married year still filed Single the recommended status (wire 4)', async () => {
    const base = jointWins(2024, { filing_status: 'single' })
    const view = renderPanel({ ...base, scenarios: base.scenarios.map((s) => ({ ...s, is_current: s.role === 'reference' })) })
    expect(tileDelta('If unmarried')).toBe('+$1,550 vs. recommended · Your 2024 status')
    expect(tileDelta('Married filing jointly')).toBe('')
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing jointly' })
    fireEvent.click(change)
    expect(view.onChangeStatus).toHaveBeenCalledWith('married_joint', change)
    await act(async () => {})
  })

  it('offers Single to an unmarried year filed jointly, with no column its own (wire 4)', async () => {
    const base = unmarriedByDate(2024)
    const view = renderPanel({ ...base, filing_status: 'married_joint', scenarios: base.scenarios.map((s) => ({ ...s, is_current: false })) })
    expect(tileDelta('Single')).toBe('')
    const change = screen.getByRole('button', { name: 'Change 2024 to Single' })
    fireEvent.click(change)
    expect(view.onChangeStatus).toHaveBeenCalledWith('single', change)
    await act(async () => {})
  })

  it('reads each column’s Total from the server, never re-adding its lines (wire 11)', () => {
    const c = jointWins(2024)
    c.scenarios[0] = { ...c.scenarios[0], total_tax: '60000.01' }
    renderPanel(c)
    expect(row(mainTable(2024), 'Total')[0]).toBe('$60,000.01')
    expect(tileValue('Married filing jointly')).toBe('$60,000.01')
  })

  it('splits a roster of three into three returns per separate column, a negative AGI signed', () => {
    const c = jointWins(2024)
    const jordan = (r: ComparisonReturn): ComparisonReturn => ({ ...r, person_id: 3, name: 'Jordan', agi: '-1500.00' })
    c.scenarios[1] = { ...c.scenarios[1], returns: [...c.scenarios[1].returns, jordan(c.scenarios[1].returns[1])] }
    c.scenarios[2] = { ...c.scenarios[2], returns: [...c.scenarios[2].returns, jordan(c.scenarios[2].returns[1])] }
    renderPanel(c)
    const table = returnsTable()
    expect(headerTexts(table)).toEqual([
      ['Tax', 'Married filing jointly', 'Married filing separately', 'If unmarried'],
      ['Joint return', 'Alex', 'Sam', 'Jordan', 'Alex', 'Sam', 'Jordan'],
    ])
    expect(Array.from(table.querySelectorAll('thead tr:first-child th')).map((th) => th.getAttribute('colspan'))).toEqual([null, '1', '3', '3'])
    expect(row(table, 'AGI')).toEqual(['$290,000.00', '$180,000.00', '$110,000.00', '-$1,500.00', '$180,000.00', '$110,000.00', '-$1,500.00'])
    expect(row(mainTable(2024), 'Total')).toEqual(['$60,000.00', '$61,250.00', '$61,550.00'])
    // Three returns behind a rule read "All", never "Both".
    expect(row(mainTable(2024), 'Deduction')).toEqual(['Standard', 'All standard', 'Each return’s better one'])
  })

  it('ghosts the first load, banners a failure with its Retry, and keeps a stale answer up', () => {
    renderPanel(null, { busy: true })
    expect(screen.getByText('Loading the filing-status comparison…')).toBeTruthy()
    expect((document.querySelector('.skeleton-body') as HTMLElement).style.height).toBe(
      `${FEED_SKELETON.taxesFiling}px`,
    )
    cleanup()

    const failed = renderPanel(null, {
      error: "Couldn't load the 2024 filing-status comparison — comparison unavailable",
    })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain("Couldn't load the 2024 filing-status comparison — comparison unavailable")
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry the filing-status comparison' }))
    expect(failed.onRetry).toHaveBeenCalledTimes(1)
    cleanup()

    renderPanel(jointWins(2024), { error: 'Network down' })
    expect(screen.getByRole('alert').textContent).toContain('the comparison may be showing earlier data.')
    expect(screen.getByRole('heading', { name: /^Filing status — 2024/ })).toBeTruthy()
  })
})
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run src/components/taxes/FilingStatusPanel.test.tsx src/components/PageSkeleton.test.tsx --maxWorkers=2`
Expected: FAIL — `FilingStatusPanel.test.tsx` does not load (`Failed to resolve import "./FilingStatusPanel"`), and in `PageSkeleton.test.tsx` "leaves no hand-written ghost height at the call sites this lane owns" fails with `ENOENT` for `FilingStatusPanel.tsx`. Every other `PageSkeleton` test passes.

- [ ] **Step 4: Write the panel**

Create `src/components/taxes/FilingStatusPanel.tsx`:

```tsx
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FILING_STATUS_LABELS } from '../../api/taxes'
import Disclosure from '../Disclosure'
import BusyButton from '../feedback/BusyButton'
import InfoHint from '../InfoHint'
import Feed from '../shell/Feed'
import { FEED_SKELETON } from '../skeletonMetrics'
import StatTile from '../StatTile'
import type { ComparisonReturn, ComparisonScenario, FilingComparison, FilingStatus } from '../../types/api'
import { formatCurrency } from '../../utils/format'
import {
  HOUSEHOLD_SETTINGS,
  LINE_ROWS,
  STANDING_NOTES,
  deductionText,
  differenceText,
  extraDoors,
  filingHeadline,
  isFilingStatus,
  isRecommendedColumn,
  payrollNote,
  returnDeductionText,
  returnTitle,
  scenarioNotes,
  scenarioTiles,
  scenarioTitle,
  scenarioWarnings,
} from './filingComparison'
import './taxes.css'

export interface FilingStatusPanelProps {
  /** The page's comparison for the year and status on screen; null while there is none (the
   *  first load, a failure, a year switch or a status flip in flight). */
  comparison: FilingComparison | null
  /** A comparison is on its way: the ghost before the first one, the dim over a refresh. */
  busy: boolean
  /** The comparison's own failure, already worded; the year's editors are unaffected. */
  error: string | null
  onRetry: () => void
  /** The page's changeFilingStatus: the change-logged PATCH whose toast offers Undo (§12.4). */
  onChangeStatus: (next: FilingStatus, anchor: HTMLElement) => Promise<boolean>
  /** The page's status PATCH is in flight, whoever started it. */
  changing: boolean
  /** The page is mid-write or mid-load: the Change button goes quiet. */
  locked: boolean
  /** Opens Tax tables on one status' tab (`?section=tables&status=…`). */
  onOpenTables: (status: FilingStatus) => void
}

type CardProps = Omit<FilingStatusPanelProps, 'comparison' | 'busy' | 'error' | 'onRetry'>

// The Filing status view (2026-12-07 filing-status spec §12): the year priced under each status
// it can use. The page owns the feed — the Summary's one-line note reads the same answer — and
// this panel renders it; every word comes from filingComparison.ts.
export default function FilingStatusPanel({ comparison, busy, error, onRetry, ...card }: FilingStatusPanelProps) {
  return (
    <Feed
      data={comparison}
      error={error}
      busy={busy}
      staleNoun="the comparison"
      retry={onRetry}
      retryLabel="Retry the filing-status comparison"
      skeleton={{ height: FEED_SKELETON.taxesFiling, label: 'Loading the filing-status comparison…' }}
    >
      {(c) => <ComparisonCard c={c} {...card} />}
    </Feed>
  )
}

// A door into Tax tables on one status' tab — the column's missing pieces are entered there.
function TablesDoor({
  status,
  onOpenTables,
}: {
  status: FilingStatus
  onOpenTables: (status: FilingStatus) => void
}) {
  return (
    <button type="button" className="button" onClick={() => onOpenTables(status)}>
      Open {FILING_STATUS_LABELS[status]} tables
    </button>
  )
}

// One cell per return, across the columns that have returns.
function cells(scenarios: ComparisonScenario[], read: (r: ComparisonReturn) => string) {
  return scenarios.flatMap((s) =>
    s.returns.map((r, i) => (
      <td key={`${s.filing_status}-${i}`} className="num">
        {read(r)}
      </td>
    )),
  )
}

function ComparisonCard({
  c,
  onChangeStatus,
  changing,
  locked,
  onOpenTables,
}: CardProps & { c: FilingComparison }) {
  // This button's own press: it spins for the change IT asked for, never for one the scope
  // row's dialog started (that one only quiets it, through `locked`).
  const [asked, setAsked] = useState(false)
  const headline = filingHeadline(c)
  const doors = extraDoors(c, headline)
  const tiles = scenarioTiles(c)
  const notes = scenarioNotes(c)
  const warnings = scenarioWarnings(c)
  const payroll = payrollNote(c)
  const recommended = c.recommended
  const withReturns = c.scenarios.filter((s) => s.returns.length > 0)
  // "Show each return" only says something when some column is more than one return.
  const split = c.scenarios.some((s) => s.returns.length > 1)
  return (
    <section className="card">
      <h2 className="eyebrow">
        Filing status — {c.year}
        <InfoHint text="Each column walks its own status’ tables and deductions & credits over the same stored inputs. Social Security and Disability come from the year’s own status in every column, so each difference is the filing status alone." />
      </h2>
      <div className="filing-headline">
        {headline.lines.map((line) => (
          <p key={line.text} className="filing-headline-line">
            {line.text}
            {line.tablesFor !== undefined && (
              <>
                {' '}
                <TablesDoor status={line.tablesFor} onOpenTables={onOpenTables} />
              </>
            )}
          </p>
        ))}
        {headline.caution !== null && <p className="filing-headline-caution">{headline.caution}</p>}
        {headline.marriageDate !== null && (
          <p className={headline.marriageDate.muted ? 'drill-hint' : 'filing-headline-line'}>
            {headline.marriageDate.text}{' '}
            <Link to={HOUSEHOLD_SETTINGS}>Open Settings → Household</Link>
          </p>
        )}
        {recommended !== null && recommended !== c.filing_status && (
          <BusyButton
            type="button"
            className="button button-primary"
            busy={asked && changing}
            inert={locked}
            onClick={(event) => {
              setAsked(true)
              void onChangeStatus(recommended, event.currentTarget).finally(() => setAsked(false))
            }}
          >
            Change {c.year} to {FILING_STATUS_LABELS[recommended]}
          </BusyButton>
        )}
      </div>
      {payroll !== null && (
        <div className="tax-warnings">
          <p>
            {payroll}
            {/* A status the app does not know has no tab to open. */}
            {isFilingStatus(c.filing_status) && (
              <>
                {' '}
                <TablesDoor status={c.filing_status} onOpenTables={onOpenTables} />
              </>
            )}
          </p>
        </div>
      )}
      {/* One tile per column (§12.2). The reference sits in a slot for its muted figure; the
          tile fence allows a slot with exactly one tile in it, and nothing else. */}
      <div className="kpi-row">
        {tiles.map((tile) =>
          tile.reference ? (
            <div key={tile.status} className="stat-tile-slot filing-reference">
              <StatTile
                label={tile.label}
                value={tile.value}
                unit={tile.unit}
                delta={tile.delta}
                tone={tile.tone}
                direction="none"
              />
            </div>
          ) : (
            <StatTile
              key={tile.status}
              label={tile.label}
              value={tile.value}
              delta={tile.delta}
              tone={tile.tone}
              direction="none"
              badge={tile.badge}
            />
          ),
        )}
      </div>
      {doors.map((door) => (
        <p key={door.text} className="filing-door">
          {door.text}{' '}
          <TablesDoor status={door.status} onOpenTables={onOpenTables} />
        </p>
      ))}
      <div className="filing-table-scroll">
        <table className="data-table filing-table">
          <caption className="visually-hidden">Total tax for {c.year} under each filing status</caption>
          <thead>
            <tr>
              <th scope="col">Tax</th>
              {c.scenarios.map((s) => (
                <th key={s.filing_status} scope="col" className="num">
                  {scenarioTitle(s)}
                  {isRecommendedColumn(c, s) && (
                    <>
                      {' '}
                      <span className="badge">Recommended</span>
                    </>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {LINE_ROWS.map((line) => (
              <tr key={line.key}>
                <td>{line.label}</td>
                {c.scenarios.map((s) => (
                  <td key={s.filing_status} className="num">
                    {formatCurrency(s.lines?.[line.key])}
                  </td>
                ))}
              </tr>
            ))}
            <tr className="filing-total-row">
              <td>Total</td>
              {c.scenarios.map((s) => (
                <td key={s.filing_status} className="num">
                  {formatCurrency(s.total_tax)}
                </td>
              ))}
            </tr>
            <tr>
              <td>Difference</td>
              {c.scenarios.map((s) => (
                <td key={s.filing_status} className="num">
                  {differenceText(s)}
                </td>
              ))}
            </tr>
            <tr>
              <td>Deduction</td>
              {c.scenarios.map((s) => (
                <td key={s.filing_status} className="num">
                  {deductionText(s)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {split && (
        <Disclosure summary="Show each return" className="filing-returns">
          <div className="filing-table-scroll">
            <table className="data-table filing-table">
              <caption className="visually-hidden">Each return behind the {c.year} comparison</caption>
              <thead>
                <tr>
                  <th scope="col" rowSpan={2}>
                    Tax
                  </th>
                  {withReturns.map((s) => (
                    // scope="col", not "colgroup": the table has no <colgroup> to point at, and a
                    // header spanning columns covers each column it spans (AccountsCard's rule).
                    <th key={s.filing_status} scope="col" colSpan={s.returns.length} className="num">
                      {scenarioTitle(s)}
                    </th>
                  ))}
                </tr>
                <tr>
                  {withReturns.flatMap((s) =>
                    s.returns.map((r, i) => (
                      <th key={`${s.filing_status}-${i}`} scope="col" className="num">
                        {returnTitle(s, r)}
                      </th>
                    )),
                  )}
                </tr>
              </thead>
              <tbody>
                {LINE_ROWS.map((line) => (
                  <tr key={line.key}>
                    <td>{line.label}</td>
                    {cells(withReturns, (r) => formatCurrency(r.lines[line.key]))}
                  </tr>
                ))}
                <tr className="filing-total-row">
                  <td>Total</td>
                  {cells(withReturns, (r) => formatCurrency(r.total_tax))}
                </tr>
                <tr>
                  <td>AGI</td>
                  {cells(withReturns, (r) => formatCurrency(r.agi))}
                </tr>
                <tr>
                  <td>Deduction</td>
                  {cells(withReturns, returnDeductionText)}
                </tr>
              </tbody>
            </table>
          </div>
        </Disclosure>
      )}
      {(notes.length > 0 || warnings.length > 0) && (
        // The comparison's own notes, then the engine's warnings: verbatim, in the muted register
        // SummaryPanel gives the year's (React text nodes, escaped by construction).
        <div className="tax-warnings">
          {notes.map((note, i) => (
            // Index key: a fixed list, rendered straight from the payload.
            <p key={`note-${i}`}>{note}</p>
          ))}
          {warnings.map((warning) => (
            // Distinct by construction: scenarioWarnings names each sentence once.
            <p key={`warning-${warning}`}>{warning}</p>
          ))}
        </div>
      )}
      {c.married_at_year_end && (
        <div className="filing-notes">
          {STANDING_NOTES.map((note) => (
            <p key={note} className="drill-hint">
              {note}
            </p>
          ))}
        </div>
      )}
    </section>
  )
}
```

- [ ] **Step 5: Add the panel's layout**

Append to the end of `src/components/taxes/taxes.css`:

```css
/* The Filing status view (2026-12-07 filing-status spec §12): layout only, on existing tokens.
   The headline block sits under the card's title, one sentence per line. */
.filing-headline {
  margin: 0.2rem 0 0.9rem;
}

.filing-headline-line {
  margin: 0 0 0.4rem;
  font-size: 0.9rem;
}

/* The caution under a recommendation to file separately: the advisory amber, never an error. */
.filing-headline-caution {
  margin: 0 0 0.5rem;
  padding-left: 8px;
  border-left: 3px solid var(--warn);
  font-size: 0.8rem;
}

/* The unmarried reference is never an option on a married year: its figure is muted. */
.filing-reference .stat-value-figure {
  color: var(--muted);
}

/* A door for a column no headline line names (the reference, an unmarried year's Single). */
.filing-door {
  margin: 0 0 0.5rem;
  font-size: 0.8rem;
}

/* The breakdown and the per-return tables scroll sideways rather than squeeze. */
.filing-table-scroll {
  overflow-x: auto;
  margin-top: 0.4rem;
}

/* Total is the row the columns are compared on. */
.filing-total-row td {
  font-weight: 600;
}

.filing-returns {
  margin-top: 0.75rem;
}

/* The standing notes sit apart from the table they qualify. */
.filing-notes {
  margin-top: 1rem;
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run src/components/taxes/FilingStatusPanel.test.tsx src/components/PageSkeleton.test.tsx src/components/tileRowFence.test.ts src/components/taxes/taxesCss.test.ts --maxWorkers=2`
Expected: PASS — the panel's 20 tests, and every test in the other three files (the tile fence reads the new `.kpi-row` too).

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx eslint src/components/taxes/FilingStatusPanel.tsx src/components/taxes/FilingStatusPanel.test.tsx src/components/PageSkeleton.test.tsx`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add src/components/taxes/FilingStatusPanel.tsx src/components/taxes/FilingStatusPanel.test.tsx src/components/taxes/taxes.css src/components/PageSkeleton.test.tsx
git commit -m "feat(filing-view): Filing status panel — headline, tiles, breakdown, returns, notes"
```

---

## Task 6: The Filing status view on Taxes — its feed, refetches and doors

**Files:**
- Modify: `src/pages/TaxesPage.tsx` (imports; `PAGE_SECTIONS` and the new `mfsCaveat`; the comparison state, derivation, load, refresh and Retry; the two save landings; a stale comment; `changeFromComparison`, the focus landing after the view's Change; `openTables`; the subheader caveat; the new panel)
- Modify: `src/components/taxes/taxSections.ts` (`TaxSection` gains `'filing'`)
- Modify: `src/guide/content/pages-income.tsx` (the Taxes card's `views` only)
- Modify: `src/guide/testing/fixtures.ts` (the fixture Taxes card's `views`)
- Test: `src/pages/TaxesPage.test.tsx` (mock, default answer, the caveat pin, a new describe)
- Test: `src/pages/TaxesPage.sandboxLink.test.tsx` (mock only)

The page owns the comparison beside its three year payloads. Three rules carry the design:
- **Stamped answers.** Each answer is stored with the status it was ASKED under, and shown only while that is the year's status, its year is the selected year and the year's own payloads are up. A year switch or a status flip therefore shows the ghost until the new answer lands, never the previous one. A failure is stamped the same way and is the comparison's own banner: it never takes the year's editors down.
- **Every door into a year asks again**: the comparison is fetched in the same effect as the year's payloads (a chip, a create, Retry, a status change and its Undo all re-run it). After a save, `refreshComparison` asks again under the status as it stands at that moment (a ref, so a handler rendered before a status flip cannot stamp the answer with the old one).
- **Saves that move it**: `onInputsSaved` (which is also where the withholding card's vest Apply, the what-if Apply and both their Undos land) and `onBracketsSaved` (lane C fires it for a table save on any status tab, a clone, a deductions & credits save and the re-read after that save's Undo).
- **Focus after the view's Change**: the button unmounts with the answer it read (the ghost stands in while the comparison is asked again under the new status), so `changeFromComparison` wraps the page's `changeFilingStatus` and, on a change that went through, hands focus to the scope row's selected chip — the landing `undoFilingStatus` already uses, the same `requestAnimationFrame` and the same "unless the user moved it" guard.

`loadComparison` touches only setters and a ref, like `loadYears`, so the load effect can call it without listing it (react-hooks' exhaustive-deps treats such a function as stable). The guide test reads `PAGE_SECTIONS` as a literal and fences the guide card's `views` against it, which is why the two `views` arrays change in this task.

- [ ] **Step 1: Mock the client in both page test files, and pin the new caveat**

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
  fetchWithholding: vi.fn(),
  putTaxInputs: vi.fn(),
```

with:

```tsx
  fetchWithholding: vi.fn(),
  fetchFilingComparison: vi.fn(),
  putTaxInputs: vi.fn(),
```

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
  deleteTaxYear,
  fetchAllTaxSummaries,
  fetchTaxBrackets,
```

with:

```tsx
  deleteTaxYear,
  fetchAllTaxSummaries,
  fetchFilingComparison,
  fetchTaxBrackets,
```

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
import { expectInDocumentOrder } from '../testing/domOrder'
```

with:

```tsx
import { expectInDocumentOrder } from '../testing/domOrder'
import { missingFigures, noDateSingle, separateWins } from '../testing/filingFixtures'
```

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
  vi.mocked(fetchWithholding).mockImplementation(async (year: number) => withholdingFor(year))
```

with:

```tsx
  vi.mocked(fetchWithholding).mockImplementation(async (year: number) => withholdingFor(year))
  // The Filing status view's feed (2026-12-07 filing-status spec §12): a Single year with no
  // marriage date, which recommends nothing — so no test meets a Summary note it did not ask for.
  vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => noDateSingle(year))
```

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
  const CA_CAVEAT =
    'California is a community-property state; true MFS requires 50/50 community-income ' +
    'splitting (Form 8958), which this calculator does not model.'
```

with:

```tsx
  // Since 2026-12-07 (filing-status spec §13) the caveat names whose separate return the Summary
  // shows — the payload's primary, Alex here — and says the Filing status view compares both.
  const CA_CAVEAT =
    'California is a community-property state; a true separate return splits community income 50/50 ' +
    '(Form 8958), which this calculator does not model. Summary shows Alex’s separate return; ' +
    'Filing status compares both returns.'
```

In `src/pages/TaxesPage.sandboxLink.test.tsx` replace:

```tsx
  fetchAllTaxSummaries: vi.fn(),
  fetchWithholding: vi.fn(),
}))
```

with:

```tsx
  fetchAllTaxSummaries: vi.fn(),
  fetchWithholding: vi.fn(),
  fetchFilingComparison: vi.fn(),
}))
```

In `src/pages/TaxesPage.sandboxLink.test.tsx` replace:

```tsx
  fetchAllTaxSummaries,
  fetchTaxBrackets,
```

with:

```tsx
  fetchAllTaxSummaries,
  fetchFilingComparison,
  fetchTaxBrackets,
```

In `src/pages/TaxesPage.sandboxLink.test.tsx` replace:

```tsx
  vi.mocked(fetchWithholding).mockRejectedValue(new Error('not asked for a past year'))
```

with:

```tsx
  vi.mocked(fetchWithholding).mockRejectedValue(new Error('not asked for a past year'))
  // The Filing status view is never opened here; a refusal keeps its feed off the network.
  vi.mocked(fetchFilingComparison).mockRejectedValue(new Error('not under test here'))
```

- [ ] **Step 2: Write the failing view tests**

Append to the end of `src/pages/TaxesPage.test.tsx`:

```tsx
describe('TaxesPage — the Filing status view (2026-12-07 filing-status spec §12)', () => {
  const searchOf = () =>
    new URLSearchParams(screen.getByTestId('location').textContent?.split('?')[1] ?? '')
  const filingHeading = (year: number) =>
    screen.findByRole('heading', { name: new RegExp(`^Filing status — ${year}`) })

  it('lists five views: Filing status second, What-if last', async () => {
    renderPage('/taxes?section=summary')
    await readyInputs()
    const views = within(screen.getByRole('tablist', { name: 'Taxes views' }))
    expect(views.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Summary',
      'Filing status',
      'Inputs',
      'Tax tables',
      'What-if',
    ])
  })

  it('opens on ?section=filing and asks for the selected year’s comparison', async () => {
    renderPage('/taxes?section=filing')
    expect(await filingHeading(2024)).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Filing status' }).getAttribute('aria-selected')).toBe('true')
    // The default answer: a Single year with no marriage date asks for one.
    const line = screen.getByText(/^Married on or before Dec 31, 2024\?/)
    expect(within(line).getByRole('link', { name: 'Open Settings → Household' }).getAttribute('href')).toBe(
      '/settings?section=household#household',
    )
    expect(fetchFilingComparison).toHaveBeenCalledWith(2024)
  })

  it.each(['?whatif=sale%3A7%3A40', '?whatif-lot=7', '?sale_ticker=ACME', '?espp_lot=7'])(
    'still lands %s on What-if',
    async (query) => {
      renderPage(`/taxes${query}`)
      expect(await screen.findByTestId('whatif-panel')).toBeTruthy()
      expect(screen.getByRole('tab', { name: 'What-if' }).getAttribute('aria-selected')).toBe('true')
    },
  )

  it('asks for the new year’s comparison on a year switch', async () => {
    renderPage('/taxes?section=filing')
    expect(await filingHeading(2024)).toBeTruthy()
    expect(fetchFilingComparison).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '2023' }))
    expect(await filingHeading(2023)).toBeTruthy()
    expect(fetchFilingComparison).toHaveBeenLastCalledWith(2023)
  })

  it('drops an answer for a year it has left', async () => {
    const old = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    vi.mocked(fetchFilingComparison).mockImplementation((year: number) =>
      year === 2024 ? old.promise : Promise.resolve(noDateSingle(year)),
    )
    renderPage('/taxes?section=filing')
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledWith(2024))
    fireEvent.click(await screen.findByRole('button', { name: '2023' }))
    expect(await filingHeading(2023)).toBeTruthy()

    await act(async () => old.resolve(separateWins(2024)))
    expect(screen.queryByRole('heading', { name: /^Filing status — 2024/ })).toBeNull()
    expect(screen.getByRole('heading', { name: /^Filing status — 2023/ })).toBeTruthy()
  })

  it('asks again after an inputs save, and after a table save on another status’ tab', async () => {
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year, status) => ({
      ...bracketsFor(year),
      filing_status: status,
      statuses_with_rows: ['single', 'married_joint'],
    }))
    vi.mocked(putTaxBrackets).mockImplementation(async (year, body) => ({
      ...bracketsFor(year),
      filing_status: body.filing_status,
      statuses_with_rows: ['single', 'married_joint'],
    }))
    renderPage('/taxes?section=inputs')
    await readyInputs()
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))

    fireEvent.change(salary(), { target: { value: '$250,000' } })
    fireEvent.click(saveInputs())
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))

    // Married filing jointly is not the year's status: its tables move only its own column.
    fireEvent.click(screen.getByRole('tab', { name: 'Tax tables' }))
    const tabs = within(screen.getByRole('group', { name: 'Tables for status' }))
    fireEvent.click(tabs.getByRole('button', { name: /^Married filing jointly/ }))
    await waitFor(() =>
      expect(tabs.getByRole('button', { name: /^Married filing jointly/ }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    )
    await waitFor(() => expect(tabs.getByRole('button', { name: /^Single/ }).getAttribute('aria-disabled')).toBeNull())
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Federal brackets' }))
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(3))
    expect(fetchFilingComparison).toHaveBeenLastCalledWith(2024)
  })

  it('keeps the answer up, dimmed rather than ghosted, while a save’s refetch is in flight', async () => {
    const refetch = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    vi.mocked(fetchFilingComparison)
      .mockImplementationOnce(async (year: number) => noDateSingle(year))
      .mockImplementationOnce(() => refetch.promise)
    renderPage('/taxes?section=inputs')
    await readyInputs()
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(1))
    fireEvent.change(salary(), { target: { value: '$250,000' } })
    fireEvent.click(saveInputs())
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    expect(await filingHeading(2024)).toBeTruthy()
    expect(screen.queryByText('Loading the filing-status comparison…')).toBeNull()
    await act(async () => refetch.resolve(noDateSingle(2024)))
  })

  it('changes the year to the recommended status through the change-logged PATCH', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => separateWins(year))
    renderPage('/taxes?section=filing')

    expect(await screen.findByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    await waitFor(() => expect(change.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(change)

    await waitFor(() => expect(patchTaxYear).toHaveBeenCalledWith(2024, { filing_status: 'married_separate' }))
    // The flip re-runs the year's load, and the comparison with it.
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(2))
    expect(toast.success).toHaveBeenCalledWith(
      'Changed 2024 filing status to Married filing separately',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
    )
    // Its Undo restores the status through the list reload, and the comparison follows it.
    const options = toast.success.mock.calls[0][1] as { action: { onAction: () => void } }
    options.action.onAction()
    await waitFor(() => expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('batch-status'))
    await waitFor(() => expect(fetchFilingComparison).toHaveBeenCalledTimes(3))
  })

  it('hands focus to the scope row’s selected chip after a change from the view, as the Undo does', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => separateWins(year))
    renderPage('/taxes?section=filing')

    expect(await screen.findByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    await waitFor(() => expect(change.getAttribute('aria-disabled')).toBeNull())
    change.focus()
    fireEvent.click(change)
    await waitFor(() => expect(patchTaxYear).toHaveBeenCalledWith(2024, { filing_status: 'married_separate' }))
    // The button unmounts with the answer it read: focus lands on the year's chip, never the body.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '2024' })))
  })

  it('shows the ghost, never the old answer, while a status change reloads the comparison', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    const after = deferred<Awaited<ReturnType<typeof fetchFilingComparison>>>()
    vi.mocked(fetchFilingComparison)
      .mockImplementationOnce(async (year: number) => separateWins(year))
      .mockImplementationOnce(() => after.promise)
    renderPage('/taxes?section=filing')
    expect(await screen.findByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    await waitFor(() => expect(change.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(change)
    expect(await screen.findByText('Loading the filing-status comparison…')).toBeTruthy()
    expect(screen.queryByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeNull()
    await act(async () => after.resolve(separateWins(2024)))
  })

  it('keeps the comparison and lets go of the button when the change fails', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => separateWins(year))
    vi.mocked(patchTaxYear).mockRejectedValueOnce(new Error('offline'))
    renderPage('/taxes?section=filing')
    expect(await screen.findByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    const change = screen.getByRole('button', { name: 'Change 2024 to Married filing separately' })
    await waitFor(() => expect(change.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(change)
    expect((await screen.findByRole('alert')).textContent).toContain('Failed to set the filing status for 2024')
    await waitFor(() => expect(change.getAttribute('aria-busy')).toBeNull())
    expect(screen.getByText('File separately for 2024: $1,250.00 less than filing jointly.')).toBeTruthy()
    expect(fetchFilingComparison).toHaveBeenCalledTimes(1)
  })

  it('banners a failed comparison with its own Retry, and leaves the year alone', async () => {
    vi.mocked(fetchFilingComparison).mockRejectedValueOnce(new Error('comparison unavailable'))
    renderPage('/taxes?section=filing')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't load the 2024 filing-status comparison — comparison unavailable")
    // The year itself loaded: the Summary has its totals, and the comparison's banner stays on its own view.
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    expect(await screen.findByText('Totals — 2024')).toBeTruthy()
    expect(screen.queryAllByRole('alert').map((a) => a.textContent).join(' ')).not.toContain('filing-status comparison')
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry the filing-status comparison' }))
    expect(await filingHeading(2024)).toBeTruthy()
    expect(fetchFilingComparison).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens Tax tables from a column’s door, keeping the year in the address', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?year=2024&section=filing')

    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Tax tables' }).getAttribute('aria-selected')).toBe('true'),
    )
    expect(searchOf().get('section')).toBe('tables')
    expect(searchOf().get('year')).toBe('2024')
  })

  it('names the primary’s return generically on a year with no roster', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_separate' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => ({
      ...marriedNoRosterFor(year),
      filing_status: 'married_separate',
    }))
    renderPage('/taxes?section=summary')
    await screen.findByText('Totals — 2024')
    expect(document.querySelector('.filing-status-caveat')?.textContent).toBe(
      'California is a community-property state; a true separate return splits community income 50/50 (Form 8958), which this calculator does not model. Summary shows the primary’s separate return; Filing status compares both returns.',
    )
  })
})
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx --maxWorkers=2`
Expected: FAIL. In the new describe every test fails except the four "still lands … on What-if" cases, which pin behaviour the page already has; "stands the California community-property caveat under MFS only" fails on the new wording. Every other test — the whole sandbox-link file included — passes.

- [ ] **Step 4: The views, the caveat and the imports**

In `src/pages/TaxesPage.tsx` replace:

```tsx
  cloneBrackets,
  deleteTaxYear,
  fetchTaxBrackets,
```

with:

```tsx
  cloneBrackets,
  deleteTaxYear,
  fetchFilingComparison,
  fetchTaxBrackets,
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
import FilingStatusMenu from '../components/taxes/FilingStatusMenu'
```

with:

```tsx
import FilingStatusMenu from '../components/taxes/FilingStatusMenu'
import FilingStatusPanel from '../components/taxes/FilingStatusPanel'
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
import type {
  ChangedInput,
  FilingStatus,
```

with:

```tsx
import type {
  ChangedInput,
  FilingComparison,
  FilingStatus,
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
const PAGE_SECTIONS = [{"id":"summary","label":"Summary"},{"id":"whatif","label":"What-if"},{"id":"inputs","label":"Inputs"},{"id":"tables","label":"Tax tables"}] as const
```

with:

```tsx
// Five views (2026-12-07 filing-status spec §12): Filing status sits beside the Summary it
// qualifies, and What-if moves to the end. The legacy resolver below still lands the what-if
// params on What-if, and guideContent.test.ts reads this literal for the guide's `views`.
const PAGE_SECTIONS = [{"id":"summary","label":"Summary"},{"id":"filing","label":"Filing status"},{"id":"inputs","label":"Inputs"},{"id":"tables","label":"Tax tables"},{"id":"whatif","label":"What-if"}] as const

// The standing MFS caveat (2026-12-07 filing-status spec §13), naming whose separate return the
// Summary shows: the inputs payload lists the primary first, and "the primary’s" stands in
// without a roster or before the year's payloads land.
function mfsCaveat(primary: string | null): string {
  const whose = primary === null ? 'the primary’s' : `${primary}’s`
  return (
    'California is a community-property state; a true separate return splits community income 50/50 ' +
    `(Form 8958), which this calculator does not model. Summary shows ${whose} separate return; ` +
    'Filing status compares both returns.'
  )
}
```

In `src/components/taxes/taxSections.ts` replace:

```ts
 * The Taxes page's four views — the ids of TaxesPage's PAGE_SECTIONS, spelled once here so the
```

with:

```ts
 * The Taxes page's five views — the ids of TaxesPage's PAGE_SECTIONS, spelled once here so the
```

In `src/components/taxes/taxSections.ts` replace:

```ts
export type TaxSection = 'summary' | 'whatif' | 'inputs' | 'tables'
```

with:

```ts
export type TaxSection = 'summary' | 'filing' | 'inputs' | 'tables' | 'whatif'
```

In `src/guide/content/pages-income.tsx` replace:

```tsx
    views: ['Summary', 'What-if', 'Inputs', 'Tax tables'],
```

with:

```tsx
    views: ['Summary', 'Filing status', 'Inputs', 'Tax tables', 'What-if'],
```

In `src/guide/testing/fixtures.ts` replace:

```ts
        views: ['Summary', 'What-if', 'Inputs', 'Tax tables'],
```

with:

```ts
        views: ['Summary', 'Filing status', 'Inputs', 'Tax tables', 'What-if'],
```

- [ ] **Step 5: The comparison's state, derivation and load**

In `src/pages/TaxesPage.tsx` replace:

```tsx
  const [withholdingRefresh, setWithholdingRefresh] = useState(0)
```

with:

```tsx
  const [withholdingRefresh, setWithholdingRefresh] = useState(0)
  // The year's filing-status comparison (2026-12-07 filing-status spec §12): the Filing status
  // view's feed, and the Summary note's. Stamped with the status it was ASKED under, so an answer
  // that outlived a status flip is never shown as the new status' (see `filing` below).
  const [comparison, setComparison] = useState<{ status: FilingStatus; data: FilingComparison } | null>(null)
  // Its own failure, stamped the same way. It is the comparison's banner, never the year's.
  const [comparisonError, setComparisonError] = useState<{
    year: number
    status: FilingStatus
    message: string
  } | null>(null)
  // A refetch after a save is in flight: the panel dims over the answer it replaces.
  const [comparisonRefreshing, setComparisonRefreshing] = useState(false)
  // Only the newest comparison request may land — two saves in a row are two requests.
  const comparisonSeqRef = useRef(0)
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
    setArrivalNoted(false)
    setYearError(null)
```

with:

```tsx
    setArrivalNoted(false)
    setYearError(null)
    // The comparison's banner is about the year being left.
    setComparisonError(null)
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
  const filingStatus: FilingStatus =
    years.find((y) => y.year === selectedYear)?.filing_status ?? 'single'
```

with:

```tsx
  const filingStatus: FilingStatus =
    years.find((y) => y.year === selectedYear)?.filing_status ?? 'single'
  // A refresh asks under the status as it stands when it is asked, not the one its handler was
  // rendered with: a save's echo can land after a status flip.
  const filingStatusRef = useLatest(filingStatus)
  // The comparison on screen: only an answer asked under the year's CURRENT status, for the
  // selected year, while that year's own payloads are up. A year switch or a status flip shows
  // the ghost until the new answer lands, never the previous one.
  const filing =
    comparison !== null &&
    comparison.status === filingStatus &&
    comparison.data.year === selectedYear &&
    detail !== null &&
    detail.summary.year === selectedYear
      ? comparison.data
      : null
  const filingError =
    comparisonError !== null && comparisonError.year === selectedYear && comparisonError.status === filingStatus
      ? comparisonError.message
      : null
  // The ghost while nothing is up and nothing failed; the dim over an answer being refreshed.
  const filingBusy = filing === null ? filingError === null : comparisonRefreshing
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
  useEffect(() => {
    // `arrivalYear` is pinned at mount, so this still runs exactly once.
    loadYears(arrivalYear)
  }, [arrivalYear])
```

with:

```tsx
  useEffect(() => {
    // `arrivalYear` is pinned at mount, so this still runs exactly once.
    loadYears(arrivalYear)
  }, [arrivalYear])

  // The year's comparison, asked under `status` and stamped with it. Setters and a ref only,
  // like loadYears, so the load effect below can call it without listing it. A failure is the
  // comparison's own banner: the year's payloads and editors are not touched.
  const loadComparison = (year: number, status: FilingStatus) => {
    const seq = ++comparisonSeqRef.current
    fetchFilingComparison(year)
      .then((data) => {
        if (seq !== comparisonSeqRef.current) return
        setComparison({ status, data })
        setComparisonError(null)
      })
      .catch((err: unknown) => {
        if (seq !== comparisonSeqRef.current) return
        setComparisonError({ year, status, message: describeError(err, `the ${year} filing-status comparison`) })
      })
      .finally(() => {
        if (seq === comparisonSeqRef.current) setComparisonRefreshing(false)
      })
  }
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
    summarySeqRef.current += 1
    const seq = ++seqRef.current
```

with:

```tsx
    summarySeqRef.current += 1
    // The comparison follows every door into a year, and a status flip (2026-12-07 spec §12).
    loadComparison(year, filingStatus)
    const seq = ++seqRef.current
```

- [ ] **Step 6: Refetch after saves, Retry, and the stale comment**

In `src/pages/TaxesPage.tsx` replace:

```tsx
  // A save that outlived a year switch echoes for a year nobody is looking at: the updaters
```

with:

```tsx
  // A save moved the engine's answer for `year`: the comparison is asked again under the
  // year's status as it stands NOW, and the panel dims over the answer it replaces.
  const refreshComparison = (year: number) => {
    setComparisonRefreshing(true)
    loadComparison(year, filingStatusRef.current)
  }

  // The comparison banner's Retry: the year's payloads are fine, so only the comparison reloads.
  const retryComparison = () => {
    if (selectedYear === null) return
    setComparisonError(null)
    refreshComparison(selectedYear)
  }

  // A save that outlived a year switch echoes for a year nobody is looking at: the updaters
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
    refreshSummary(echo.year)
    // The chips carry input/bracket counts, and this save just moved one of them.
```

with:

```tsx
    refreshSummary(echo.year)
    // Every column prices the same stored inputs, so the comparison moves with them.
    refreshComparison(echo.year)
    // The chips carry input/bracket counts, and this save just moved one of them.
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
    // Only the year's OWN status' tables are the ones the engine walks.
    if (echo.filing_status === filingStatus) setWithholdingRefresh((n) => n + 1)
    refreshSummary(echo.year)
```

with:

```tsx
    // Only the year's OWN status' tables are the ones the engine walks.
    if (echo.filing_status === filingStatus) setWithholdingRefresh((n) => n + 1)
    refreshSummary(echo.year)
    // …but the comparison walks every status' tables and deductions & credits: a table save on
    // any tab, a clone, a figures save and its Undo's re-read each move one of its columns.
    refreshComparison(echo.year)
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
  // The FIFTH reload door (chips, Retry, create, delete, status). Everything the engine
  // reads moves with the status — bracket tables are stored per (jurisdiction, status), the
  // per-person inputs split into two columns, and the summary is computed against the
  // status-selected tables — so it goes through the SAME discard gate and the same
  // loadYear(), whose fresh `{year}` object (together with the row this replaces) is what
  // re-runs the load effect for the year already on screen. Reached only through the
  // Change… dialog's confirm (2026-09-23 spec §W8), and change-logged: the Undo rides the
  // standard toast.
```

with:

```tsx
  // The FIFTH reload door (chips, Retry, create, delete, status). Everything the engine
  // reads moves with the status — bracket tables and deductions & credits are stored per
  // status, and the summary is computed against the status-selected ones (the inputs' columns
  // follow the marriage at year-end, not the status, since the 2026-12-07 filing-status spec
  // §9) — so it goes through the SAME discard gate and the same loadYear(), whose fresh
  // `{year}` object (together with the row this replaces) is what re-runs the load effect for
  // the year already on screen. Reached through the Change… dialog's confirm (2026-09-23 spec
  // §W8) and the Filing status view's Change button (2026-12-07 spec §12.4), and change-logged:
  // the Undo rides the standard toast.
```

- [ ] **Step 7: The focus landing, the door into Tax tables, the caveat and the panel**

In `src/pages/TaxesPage.tsx` replace:

```tsx
      .finally(() => setStatusSaving(false))
  }

  // Saving inputs or brackets moves the engine's answer, so the totals line is refetched.
```

with:

```tsx
      .finally(() => setStatusSaving(false))
  }

  // The Filing status view's Change (2026-12-07 filing-status spec §12.4). Its button unmounts
  // with the answer it read — the ghost stands in while the comparison is asked again under the
  // new status — so a change that went through hands focus to the scope row's selected chip,
  // where the status Undo lands it too, unless the user has already moved it somewhere else.
  const changeFromComparison = async (next: FilingStatus, anchor: HTMLElement) => {
    const changed = await changeFilingStatus(next, anchor)
    if (changed) {
      requestAnimationFrame(() => {
        if (document.activeElement !== anchor && document.activeElement !== document.body) return
        pageRef.current?.querySelector<HTMLElement>('.tax-scope-bar button[aria-pressed="true"]')?.focus({ preventScroll: true })
      })
    }
    return changed
  }

  // Saving inputs or brackets moves the engine's answer, so the totals line is refetched.
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
    navigate({ pathname: location.pathname, search: `?${next.toString()}`, hash: `#${encodeURIComponent(id)}` }, { preventScrollReset: true })
  }
```

with:

```tsx
    navigate({ pathname: location.pathname, search: `?${next.toString()}`, hash: `#${encodeURIComponent(id)}` }, { preventScrollReset: true })
  }
  // The Filing status view's doors, and the Summary's missing-deduction door (2026-12-07 spec
  // §12.1, §13): Tax tables on one status' tab. A push like a tab's, keeping the page's params —
  // the year among them — and dropping any input anchor.
  const openTables = (status: FilingStatus) => {
    const next = new URLSearchParams(searchParams)
    next.set('section', 'tables')
    next.set('status', status)
    navigate({ pathname: location.pathname, search: `?${next.toString()}` }, { preventScrollReset: true })
  }
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
        // Standing, never dismissible: MFS brackets without Form-8958 community-income splitting
        // are wrong in California, and the sentence has to sit wherever the number does (audit
        // §3.2, design decision log "MFS"). The frame's subheader is where a page-wide caveat
        // goes — under the title, above the sticky row that names the status it is about.
        subheader={
          selectedYear !== null && filingStatus === 'married_separate' ? (
            <p className="filing-status-caveat" role="note">
              California is a community-property state; true MFS requires 50/50
              community-income splitting (Form 8958), which this calculator does not model.
            </p>
```

with:

```tsx
        // Standing, never dismissible: MFS brackets without Form-8958 community-income splitting
        // are wrong in California, and the sentence has to sit wherever the number does (audit
        // §3.2, design decision log "MFS"). The frame's subheader is where a page-wide caveat
        // goes — under the title, above the sticky row that names the status it is about. Since
        // 2026-12-07 (filing-status spec §13) it names whose separate return the Summary shows,
        // and that the Filing status view compares both.
        subheader={
          selectedYear !== null && filingStatus === 'married_separate' ? (
            <p className="filing-status-caveat" role="note">
              {mfsCaveat(detail?.inputs.people[0]?.name ?? null)}
            </p>
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
                <CompositionPanel refreshKey={trendRefresh} />
              </LocalSectionPanel>
              <LocalSectionPanel state={views} section="whatif">
```

with:

```tsx
                <CompositionPanel refreshKey={trendRefresh} />
              </LocalSectionPanel>
              <LocalSectionPanel state={views} section="filing">
                {/* The year priced under each status it can use (2026-12-07 filing-status spec
                    §12). The feed is the page's: the Summary's note reads the same answer. */}
                <FilingStatusPanel
                  comparison={filing}
                  busy={filingBusy}
                  error={filingError}
                  onRetry={retryComparison}
                  onChangeStatus={changeFromComparison}
                  changing={statusSaving}
                  locked={statusSaving || busy}
                  onOpenTables={openTables}
                />
              </LocalSectionPanel>
              <LocalSectionPanel state={views} section="whatif">
```

- [ ] **Step 8: Run the tests to verify they pass**

Run: `npx vitest run src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx src/guide --maxWorkers=2`
Expected: PASS — every test in the three targets (the seventeen new page tests included; the guide's view fence now reads five views on both sides).

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx eslint src/pages/TaxesPage.tsx src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx src/components/taxes/taxSections.ts src/guide/content/pages-income.tsx src/guide/testing/fixtures.ts`
Expected: no output.

- [ ] **Step 9: Commit**

```bash
git add src/pages/TaxesPage.tsx src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx src/components/taxes/taxSections.ts src/guide/content/pages-income.tsx src/guide/testing/fixtures.ts
git commit -m "feat(filing-view): Filing status view on Taxes, its feed and refetches"
```

---

## Task 7: The Summary's filing-status note and the missing-deduction door

**Files:**
- Modify: `src/components/taxes/SummaryPanel.tsx` (two optional props; the note under the tiles; the door in the alert)
- Modify: `src/components/taxes/taxes.css` (append only)
- Test: `src/components/taxes/SummaryPanel.test.tsx` (a privacy rename in three existing tests, then a new describe appended)

Both additions are optional props, so the panel's existing tests and its other callers are untouched; the page wires them in Task 8.
- **The note** (spec §13): "{Recommended label} would cost {amount} less than {current label} for {year}. Compare →". The page computes `cheaper` with `cheaperStatus` (Task 3); the panel only renders it. The amount is the server's difference in cents, like the comparison's table. On a married year still filed Single the amount is measured against two Single returns (the reference column), so the note says "two Single returns" there, never just "Single" — the Summary above it shows one return, and the two must not read as comparable (contract note 12).
- **Where it sits**: under the tile row, before the jurisdiction table. The comparison takes up to seven engine runs and usually lands after the Summary, so a note above the tiles would push them down as it arrives; under them it moves only what follows (the eyeball list in Task 12 checks how much).
- **The door**: the engine's deduction sentence stays verbatim as the alert's first paragraph (so `DEDUCTION_WARNING_OPENING` still matches it), and a second paragraph holds the button, which opens the year's OWN status tab.
- **Compare →** carries an accessible name of its own, "Compare filing statuses for {year}" (the house's arrow-button precedent, `src/guide/TaskDetail.tsx`).

- [ ] **Step 1: Swap a real-looking name out of three existing tests (privacy)**

Three per-earner tests in `SummaryPanel.test.tsx` (the fixtures at lines 139, 166 and 195, and the assertions that read the name back at 153, 181 and 209) use a first name that is not one of the house's invented test names. Swap it for Alex. The script finds the name by its place in the fixtures instead of spelling it, and replaces only its quoted occurrences (Git Bash, from the worktree root):

```bash
node -e 'const fs = require("fs"); const f = "src/components/taxes/SummaryPanel.test.tsx"; const t = fs.readFileSync(f, "utf8"); const names = [...new Set([...t.matchAll(/person_id: 1, name: \x27([^\x27]+)\x27/g)].map((m) => m[1]))].filter((n) => n !== "Alex"); if (names.length !== 1) throw new Error("expected one name to swap, found " + names.length); const quoted = "\x27" + names[0] + "\x27"; const count = t.split(quoted).length - 1; fs.writeFileSync(f, t.split(quoted).join("\x27Alex\x27")); console.log("renamed " + count)'
```

Expected: `renamed 6`. Any other count, or the error: stop and report — the file is not the one this plan was written against.

Run: `npx vitest run src/components/taxes/SummaryPanel.test.tsx --maxWorkers=2`
Expected: PASS (every test in the file; the three renamed tests read Alex back).

- [ ] **Step 2: Write the failing tests**

Append to the end of `src/components/taxes/SummaryPanel.test.tsx`:

```tsx
describe('SummaryPanel — the filing-status note and the deduction door (2026-12-07 filing-status spec §13)', () => {
  const DEDUCTION = 'No standard or itemized deduction entered for 2026 — federal tax is overstated'

  it('names a cheaper status, and its door opens the comparison', () => {
    const goTo = vi.fn()
    render(
      <SummaryPanel
        summary={summaryFixture()}
        filingStatus="married_joint"
        goTo={goTo}
        cheaper={{ status: 'married_separate', saves: '1250.00' }}
      />,
    )
    const note = screen.getByText(
      'Married filing separately would cost $1,250.00 less than Married filing jointly for 2026.',
    )
    expect(note.className).toBe('tax-filing-note')
    // Under the tiles, so its late arrival never pushes them down.
    expect(note.previousElementSibling?.className).toBe('kpi-row')
    const compare = within(note).getByRole('button', { name: 'Compare filing statuses for 2026' })
    expect(compare.textContent).toBe('Compare →')
    fireEvent.click(compare)
    expect(goTo).toHaveBeenCalledWith('filing')
  })

  it('says nothing when the year is already on its cheapest status', () => {
    render(<SummaryPanel summary={summaryFixture()} filingStatus="married_joint" goTo={vi.fn()} />)
    expect(document.querySelector('.tax-filing-note')).toBeNull()
  })

  it('measures a married year still filed Single against two Single returns, without a view switch', () => {
    render(
      <SummaryPanel
        summary={summaryFixture()}
        filingStatus="single"
        cheaper={{ status: 'married_joint', saves: '1550.00' }}
      />,
    )
    const note = document.querySelector('.tax-filing-note')
    expect(note?.textContent).toBe('Married filing jointly would cost $1,550.00 less than two Single returns for 2026.')
    expect(note?.querySelector('button')).toBeNull()
  })

  it('gives the missing-deduction alert a door to the year’s own status tab', () => {
    const openTables = vi.fn()
    render(
      <SummaryPanel
        summary={summaryFixture({ warnings: [DEDUCTION] })}
        filingStatus="married_joint"
        openTables={openTables}
      />,
    )
    const alert = screen.getByRole('alert')
    // The engine's sentence stays verbatim, as the alert's first paragraph.
    expect(alert.querySelector('p')?.textContent).toBe(DEDUCTION)
    fireEvent.click(within(alert).getByRole('button', { name: 'Set the standard deduction in Tax tables' }))
    expect(openTables).toHaveBeenCalledWith('married_joint')
  })

  it('keeps the alert to the engine’s sentence when there is no door to offer', () => {
    render(<SummaryPanel summary={summaryFixture({ warnings: [DEDUCTION] })} filingStatus="single" />)
    expect(screen.getByRole('alert').textContent).toBe(DEDUCTION)
  })
})
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run src/components/taxes/SummaryPanel.test.tsx --maxWorkers=2`
Expected: FAIL — "names a cheaper status, and its door opens the comparison", "measures a married year still filed Single against two Single returns, without a view switch" and "gives the missing-deduction alert a door to the year’s own status tab" fail (no note, no door); the other two new tests already pass, and so does every existing test.

- [ ] **Step 4: Add the props, the note and the door**

In `src/components/taxes/SummaryPanel.tsx` replace:

```tsx
export default function SummaryPanel({
  summary,
  filingStatus,
  goTo,
}: {
  summary: TaxSummaryOut
  /** The YEAR's status — what the missing-tables call-to-action names. */
  filingStatus: FilingStatus
  /** The page's view switch: the missing-tables call to action opens Tax tables through it
   *  (2026-09-13 polish spec §14). Absent → the sentence alone. */
  goTo?: (section: TaxSection) => void
}) {
```

with:

```tsx
export default function SummaryPanel({
  summary,
  filingStatus,
  goTo,
  cheaper = null,
  openTables,
}: {
  summary: TaxSummaryOut
  /** The YEAR's status — what the missing-tables call-to-action names. */
  filingStatus: FilingStatus
  /** The page's view switch: the missing-tables call to action opens Tax tables through it
   *  (2026-09-13 polish spec §14), and the filing-status note opens Filing status. Absent → the
   *  sentences alone. */
  goTo?: (section: TaxSection) => void
  /** A cheaper status the year could be filed under, and what it saves (2026-12-07 filing-status
   *  spec §13): the page reads it off the comparison. Null or absent → no note. */
  cheaper?: { status: FilingStatus; saves: string } | null
  /** Opens Tax tables on one status' tab: the missing-deduction alert's door (spec §13).
   *  Absent → the engine's sentence alone. */
  openTables?: (status: FilingStatus) => void
}) {
```

In `src/components/taxes/SummaryPanel.tsx` replace:

```tsx
            hint="Total tax ÷ gross income."
          />
        </div>

        {/* Gated with the waterfall: a refusal year carries NULL sections on the wire, and
```

with:

```tsx
            hint="Total tax ÷ gross income."
          />
        </div>
        {/* A cheaper status this year could use (2026-12-07 filing-status spec §13): one line, and a
            door to the comparison behind it; nothing when the year is already the cheapest. Under
            the tiles, not above them: the comparison usually lands after the Summary, and arriving
            here it pushes nothing the eye is already on. A married year still filed Single is
            measured against the reference column — two Single returns, never this one. */}
        {cheaper !== null && (
          <p className="tax-filing-note">
            {`${FILING_STATUS_LABELS[cheaper.status]} would cost ${formatCurrency(cheaper.saves)} less than ${filingStatus === 'single' ? 'two Single returns' : FILING_STATUS_LABELS[filingStatus]} for ${summary.year}.`}
            {goTo !== undefined && (
              <>
                {' '}
                <button
                  type="button"
                  className="button"
                  aria-label={`Compare filing statuses for ${summary.year}`}
                  onClick={() => goTo('filing')}
                >
                  Compare →
                </button>
              </>
            )}
          </p>
        )}

        {/* Gated with the waterfall: a refusal year carries NULL sections on the wire, and
```

In `src/components/taxes/SummaryPanel.tsx` replace:

```tsx
            {alerts.map((warning, i) => (
              <p key={i}>{warning}</p>
            ))}
```

with:

```tsx
            {alerts.map((warning, i) => (
              <p key={i}>{warning}</p>
            ))}
            {/* The way in (2026-12-07 filing-status spec §13): the deductions are entered on each
                status' tab in Tax tables now, and this opens the year's own. */}
            {openTables !== undefined && (
              <p>
                <button type="button" className="button" onClick={() => openTables(filingStatus)}>
                  Set the standard deduction in Tax tables
                </button>
              </p>
            )}
```

Append to the end of `src/components/taxes/taxes.css`:

```css
/* The Summary's filing-status note (2026-12-07 filing-status spec §13): one line under the totals'
   tile row, the comparison's door at its end. The margins are .marginal-sentence's; the top one
   folds into the row's own bottom margin, and the jurisdiction table's 1.1rem top margin takes
   over below it. */
.tax-filing-note {
  margin: 0.2rem 0 0.9rem;
  font-size: 0.9rem;
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run src/components/taxes/SummaryPanel.test.tsx --maxWorkers=2`
Expected: PASS (every test in the file).

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx eslint src/components/taxes/SummaryPanel.tsx src/components/taxes/SummaryPanel.test.tsx`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/components/taxes/SummaryPanel.tsx src/components/taxes/SummaryPanel.test.tsx src/components/taxes/taxes.css
git commit -m "feat(filing-view): Summary note and missing-deduction door"
```

---

## Task 8: `?status=` opens a status' tables; the Summary wiring

**Files:**
- Modify: `src/pages/TaxesPage.tsx` (imports; the ask; `BracketsEditor`'s key and `initialStatus`; `SummaryPanel`'s two new props)
- Test: `src/pages/TaxesPage.test.tsx` (a type import, the fixtures import, the deduction-alert pin, a new describe)

Three doors put `?section=tables&status=<status>` in the address: the Filing status view's (Task 5), the Summary's missing-deduction door (Task 7) and lane C's pointer in the Inputs view (`InputsForm`'s `tablesDoor`, a `<Link>` push). Lane C's `BracketsEditor` takes the tab as `initialStatus`, read ONCE at mount — it ignores a status equal to its payload's or one the year does not show. A page whose Tax tables view was visited keeps that editor mounted (hidden), so the page turns each honoured ask into a remount:

- `useArrivalParam('status', FILING_STATUSES, …)` consumes the param (replace: Back and reload never replay it; an unknown value is stripped without effect).
- An ask is honoured only on the Tax tables view (so a stray `?status=` elsewhere does nothing) and only over an editor with nothing unsaved (`bracketsDirty` — lane C made it cover the deductions & credits card too). A remount would restore typed tables from their drafts but drop typed deductions & credits, so the page never remounts over either: a refused ask leaves the editor on its tab.
- An honoured ask bumps a sequence number that rides the editor's key, so asking again for a tab the editor has since left still remounts it.
- The ask is dropped when the year's tables payload changes identity (a year switch, a status change, a failed load), except for the first payload a cold arrival waits for — the ask was made for that one.

Known benign edges, none of which loses work: the door's own render mounts the editor once on the year's tab before the ask's re-render remounts it on the asked one (one render, no request); a double apply of one ask only bumps the sequence again; an ask equal to the year's own status remounts onto the same tab.

- [ ] **Step 1: Write the failing tests**

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
import type {
  TaxBracketsCloneOut,
```

with:

```tsx
import type {
  FilingStatus,
  StatusFigure,
  TaxBracketsCloneOut,
```

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
import { missingFigures, noDateSingle, separateWins } from '../testing/filingFixtures'
```

with:

```tsx
import { jointWins, missingFigures, noDateSingle, separateWins } from '../testing/filingFixtures'
```

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
    expect(alert.textContent).toBe(DEDUCTION_WARNING)
```

with:

```tsx
    // The alert carries a door now (2026-12-07 filing-status spec §13); the engine's sentence is
    // still its first paragraph, verbatim.
    expect(alert.querySelector('p')?.textContent).toBe(DEDUCTION_WARNING)
    expect(within(alert).getByRole('button', { name: 'Set the standard deduction in Tax tables' })).toBeTruthy()
```

Append to the end of `src/pages/TaxesPage.test.tsx`:

```tsx
describe('TaxesPage — a status’ tables, asked for by address (2026-12-07 filing-status spec §12.1, §13)', () => {
  const searchOf = () =>
    new URLSearchParams(screen.getByTestId('location').textContent?.split('?')[1] ?? '')
  // A married year with tables for all three statuses, each answered under the status asked.
  const marriedBrackets = (year: number, status: FilingStatus): TaxBracketsOut => ({
    ...bracketsFor(year),
    filing_status: status,
    statuses_with_rows: ['single', 'married_joint', 'married_separate'],
    married_at_year_end: true,
  })
  function marriedYear() {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year, status) => marriedBrackets(year, status))
    vi.mocked(putTaxBrackets).mockImplementation(async (year, body) => marriedBrackets(year, body.filing_status))
  }
  const statusTab = (label: string) =>
    within(screen.getByRole('group', { name: 'Tables for status' })).getByRole('button', {
      name: new RegExp(`^${label}`),
    })
  const pressed = (label: string) => statusTab(label).getAttribute('aria-pressed')
  // A tab load holds the editor's single flight: wait it out before pressing anything else.
  const tabsIdle = () =>
    waitFor(() => expect(statusTab('Single').getAttribute('aria-disabled')).toBeNull())

  it('opens the asked tab on arrival, and consumes the ask from the address', async () => {
    marriedYear()
    renderPage('/taxes?section=tables&status=married_separate')

    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    expect(pressed('Married filing jointly')).toBe('false')
    expect(fetchTaxBrackets).toHaveBeenCalledWith(2024, 'married_separate')
    expect(searchOf().get('status')).toBeNull()
    expect(searchOf().get('section')).toBe('tables')
    expect(navType()).toBe('REPLACE')
  })

  it('strips a status it does not know, and stays on the year’s own tab', async () => {
    marriedYear()
    renderPage('/taxes?section=tables&status=head_of_household')

    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    expect(searchOf().get('status')).toBeNull()
    expect(vi.mocked(fetchTaxBrackets).mock.calls.every(([, status]) => status === 'married_joint')).toBe(true)
  })

  it('honours a later ask over an editor already mounted, even for a tab it has since left', async () => {
    marriedYear()
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=filing')

    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    fireEvent.click(statusTab('Married filing jointly'))
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()

    // A visit without an ask leaves the editor on the tab it was on…
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Tax tables' }))
    expect(pressed('Married filing jointly')).toBe('true')

    // …and the door asks again.
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
  })

  it('never remounts the editor over unsaved work', async () => {
    marriedYear()
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=tables')

    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    fireEvent.change(screen.getByLabelText('Federal bracket 1 rate (%)'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))

    // Consumed, not honoured: the typed rate is still on the year's own tab.
    await waitFor(() => expect(searchOf().get('status')).toBeNull())
    expect(searchOf().get('section')).toBe('tables')
    expect(pressed('Married filing jointly')).toBe('true')
    expect(fetchTaxBrackets).not.toHaveBeenCalledWith(2024, 'married_separate')
    expect((screen.getByLabelText('Federal bracket 1 rate (%)') as HTMLInputElement).value).toMatch(/^12/)
  })

  it('never remounts the editor over typed deductions & credits, which keep no draft', async () => {
    marriedYear()
    const figures: StatusFigure[] = [
      { key: 'standard_deduction', label: 'Standard deduction', value: null, last_year: null },
      { key: 'state_standard_deduction', label: 'State standard deduction', value: null, last_year: null },
      { key: 'state_exemption_credits', label: 'State exemption credits', value: null, last_year: null },
    ]
    vi.mocked(fetchTaxBrackets).mockImplementation(async (year, status) => ({ ...marriedBrackets(year, status), figures }))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=tables')
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    fireEvent.change(screen.getByLabelText('Standard deduction'), { target: { value: '30000' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Filing status' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(searchOf().get('status')).toBeNull())
    expect(pressed('Married filing jointly')).toBe('true')
    expect(fetchTaxBrackets).not.toHaveBeenCalledWith(2024, 'married_separate')
    expect((screen.getByLabelText('Standard deduction') as HTMLInputElement).value).toMatch(/30,?000/)
  })

  it('notes a cheaper status on the Summary, and its door opens the comparison', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => separateWins(year))
    renderPage('/taxes?section=summary')

    const note = await screen.findByText(
      'Married filing separately would cost $1,250.00 less than Married filing jointly for 2024.',
    )
    fireEvent.click(within(note).getByRole('button', { name: 'Compare filing statuses for 2024' }))
    expect(await screen.findByRole('heading', { name: /^Filing status — 2024/ })).toBeTruthy()
    expect(searchOf().get('section')).toBe('filing')
    expect(navType()).toBe('PUSH')
  })

  it('shows no note when the year is already on its cheapest status', async () => {
    vi.mocked(fetchTaxYears).mockResolvedValue([{ ...year2024, filing_status: 'married_joint' }])
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => marriedInputsFor(year))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => jointWins(year))
    renderPage('/taxes?section=filing')

    // The comparison has landed before the Summary is read.
    expect(await screen.findByText('File jointly for 2024: $1,250.00 less than filing separately.')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    await screen.findByText('Totals — 2024')
    expect(screen.queryByText(/would cost/)).toBeNull()
  })

  it('opens the year’s own status tab from the missing-deduction alert, whichever tab was open', async () => {
    marriedYear()
    const sparse = summaryFor(2024)
    sparse.warnings = [DEDUCTION_WARNING]
    vi.mocked(fetchTaxSummary).mockResolvedValue(sparse)
    renderPage('/taxes?section=tables')

    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    fireEvent.click(statusTab('Married filing separately'))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }))
    const alert = await screen.findByRole('alert')
    fireEvent.click(within(alert).getByRole('button', { name: 'Set the standard deduction in Tax tables' }))
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Tax tables' }).getAttribute('aria-selected')).toBe('true'),
    )
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    expect(statusTab('Married filing jointly').textContent).toContain('(this year’s status)')
    expect(pressed('Married filing separately')).toBe('false')
    expect(searchOf().get('status')).toBeNull()
  })

  it('drops the ask when the year’s status changes, and opens the new status’ own tab', async () => {
    marriedYear()
    vi.mocked(fetchStatusOptions).mockImplementation(async (year: number) => statusOptionsFor(year, 'married_joint'))
    vi.mocked(fetchFilingComparison).mockImplementation(async (year: number) => missingFigures(year))
    renderPage('/taxes?section=filing')

    fireEvent.click(await screen.findByRole('button', { name: 'Open Married filing separately tables' }))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    fireEvent.click(screen.getByRole('button', { name: 'Change…' }))
    const dialog = screen.getByRole('dialog', { name: /^Filing status for 2024/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Single/ }))
    const confirmChange = () => within(dialog).getByRole('button', { name: 'Change to Single' })
    await waitFor(() => expect(confirmChange().getAttribute('aria-disabled') === 'true').toBe(false))
    fireEvent.click(confirmChange())

    await waitFor(() => expect(fetchTaxBrackets).toHaveBeenLastCalledWith(2024, 'single'))
    await waitFor(() => expect(pressed('Single')).toBe('true'))
    expect(pressed('Married filing separately')).toBe('false')
  })

  it('serves the Inputs view’s pointer: the year’s own tab, even after another was open', async () => {
    marriedYear()
    vi.mocked(fetchTaxInputs).mockImplementation(async (year: number) => {
      const inputs = marriedInputsFor(year)
      // The pointer sits under the Deductions heading, which shows even with no rows left in it.
      return { ...inputs, sections: [...inputs.sections, { section: 'deductions', items: [] }] }
    })
    renderPage('/taxes?section=tables')

    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    await tabsIdle()
    fireEvent.click(statusTab('Married filing separately'))
    await waitFor(() => expect(pressed('Married filing separately')).toBe('true'))
    await tabsIdle()

    fireEvent.click(screen.getByRole('tab', { name: 'Inputs' }))
    fireEvent.click(await screen.findByRole('link', { name: 'Tax tables' }))
    await waitFor(() => expect(pressed('Married filing jointly')).toBe('true'))
    expect(pressed('Married filing separately')).toBe('false')
    expect(searchOf().get('status')).toBeNull()
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/pages/TaxesPage.test.tsx --maxWorkers=2`
Expected: FAIL — every test in the new describe fails except "shows no note when the year is already on its cheapest status" (it pins an absence, so it already passes). The existing "lifts the missing-deduction warning out of the muted list" fails too, on its new door assertion (the page passes no `openTables` yet). Every other test in the file passes.

- [ ] **Step 3: The ask, the editor's key and the Summary's props**

In `src/pages/TaxesPage.tsx` replace:

```tsx
import { useEffect, useRef, useState } from 'react'
```

with:

```tsx
import { useCallback, useEffect, useRef, useState } from 'react'
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
  fetchTaxYears,
  FILING_STATUS_LABELS,
```

with:

```tsx
  fetchTaxYears,
  FILING_STATUSES,
  FILING_STATUS_LABELS,
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
import FilingStatusPanel from '../components/taxes/FilingStatusPanel'
```

with:

```tsx
import FilingStatusPanel from '../components/taxes/FilingStatusPanel'
import { cheaperStatus } from '../components/taxes/filingComparison'
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
import { useLatest } from '../components/reorder/useLatest'
```

with:

```tsx
import { useLatest } from '../components/reorder/useLatest'
import { useArrivalParam } from '../components/useArrivalParam'
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
  const dirty = detail !== null && (inputsDirty || bracketsDirty)
```

with:

```tsx
  const dirty = detail !== null && (inputsDirty || bracketsDirty)
  // `?status=` (2026-12-07 filing-status spec §12.1, §13): the Filing status view's doors, the
  // Summary's deduction door and the Inputs view's pointer open Tax tables on one status' tab.
  // The param is consumed on arrival (replace: Back and reload never replay it; an unknown value
  // is stripped) and honoured only on the Tax tables view over an editor with nothing unsaved.
  // Honouring it REMOUNTS the editor onto the asked tab — `initialStatus` is read once, at
  // mount — and a remount would drop typed deductions & credits. Each honoured ask bumps `seq`,
  // which rides the editor's key, so asking again for a tab the editor has left still remounts.
  const [ask, setAsk] = useState<{ status: FilingStatus; seq: number } | null>(null)
  const arriveOnStatus = useCallback(
    (status: FilingStatus) => {
      if (views.section !== 'tables' || bracketsDirty) return
      setAsk((prev) => ({ status, seq: (prev?.seq ?? 0) + 1 }))
    },
    [views.section, bracketsDirty],
  )
  useArrivalParam('status', FILING_STATUSES, arriveOnStatus)
  // An ask belongs to the tables it was made over: a year switch, a status change or a failed
  // load drops it, and the editor opens on the year's own status again. The first payload a cold
  // arrival waits for keeps it — that is the payload it was made for. Adjusted during render,
  // never in an effect (react-hooks 7).
  const tablesKey = detail === null ? null : bracketsKey(detail.brackets)
  const [askTables, setAskTables] = useState(tablesKey)
  if (tablesKey !== askTables) {
    setAskTables(tablesKey)
    if (askTables !== null && ask !== null) setAsk(null)
  }
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
                <BracketsEditor
                  key={bracketsKey(d.brackets)}
                  brackets={d.brackets}
                  yearStatus={filingStatus}
```

with:

```tsx
                <BracketsEditor
                  // An honoured `?status=` ask (above) remounts the editor onto the asked tab:
                  // `initialStatus` is read once, at mount, so the ask's seq rides the key.
                  key={ask === null ? bracketsKey(d.brackets) : `${bracketsKey(d.brackets)}:ask-${ask.seq}`}
                  brackets={d.brackets}
                  yearStatus={filingStatus}
                  initialStatus={ask?.status}
```

In `src/pages/TaxesPage.tsx` replace:

```tsx
                <SummaryPanel summary={d.summary} filingStatus={filingStatus} goTo={goTo} />
```

with:

```tsx
                <SummaryPanel
                  summary={d.summary}
                  filingStatus={filingStatus}
                  goTo={goTo}
                  cheaper={filing === null ? null : cheaperStatus(filing)}
                  openTables={openTables}
                />
```

If `npx eslint` in Step 4 reports `react-hooks/preserve-manual-memoization` on `arriveOnStatus`, keep the hook stable and read the two guards through a latest-value ref instead — the page's own `useLatest` — replacing the `arriveOnStatus` declaration above with:

```tsx
  const askGuard = useLatest({ section: views.section, dirty: bracketsDirty })
  const arriveOnStatus = useCallback(
    (status: FilingStatus) => {
      if (askGuard.current.section !== 'tables' || askGuard.current.dirty) return
      setAsk((prev) => ({ status, seq: (prev?.seq ?? 0) + 1 }))
    },
    [askGuard],
  )
```

(`useLatest` syncs its ref in a layout effect, which runs before `useArrivalParam`'s effect in the same commit, so the guard reads the render the param arrived with.)

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx --maxWorkers=2`
Expected: PASS (every test in both files).

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx eslint src/pages/TaxesPage.tsx src/pages/TaxesPage.test.tsx`
Expected: no output.

- [ ] **Step 5: Commit**

```bash
git add src/pages/TaxesPage.tsx src/pages/TaxesPage.test.tsx
git commit -m "feat(filing-view): ?status= opens a status' tables; Summary wiring"
```

---

## Task 9: The year menu names the deductions & credits — the create hint and the delete confirmation

**Files:**
- Modify: `src/pages/TaxesPage.tsx` (`TaxYearMenu`'s `createHint`)
- Modify: `src/components/taxes/TaxYearMenu.tsx` (the delete confirmation's body)
- Test: `src/pages/TaxesPage.test.tsx` (the hint's pin; `DELETE_2024_CONFIRM`)

A create clones only the newest year's Single tables (`createYear` asks for no other status) and, since lane C, its Single deductions & credits (spec §10.3). The hint says exactly that, and nothing more: "tax tables" alone would read as every status' tables, and since §14 it already includes the deductions & credits. A delete takes every status' deductions & credits with the year (the §6.1 cascade), which the confirmation does not say today; it names them now, beside the inputs and brackets it already names. Both strings use ’, the frontend's convention for copy — the old hint's straight apostrophe goes.

- [ ] **Step 1: Write the failing tests**

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
    // The create hint names the view the values are edited in — nothing is "below" any more.
    expect(within(dialog).getByText(/the values are then edited in Tax tables/)).toBeTruthy()
```

with:

```tsx
    // The create hint names what is copied: the newest year's Single tables and their deductions
    // & credits (2026-12-07 filing-status spec §10.3; createYear clones Single only).
    expect(
      within(dialog).getByText(
        'Copies the newest year’s Single tables and deductions & credits; update both for the new year in Tax tables.',
      ),
    ).toBeTruthy()
```

In `src/pages/TaxesPage.test.tsx` replace:

```tsx
// The one question the delete door asks — worded for a row of tables nobody can get back.
const DELETE_2024_CONFIRM =
  'All of its inputs and brackets will be deleted. This cannot be undone.'
```

with:

```tsx
// The one question the delete door asks — worded for a row of tables nobody can get back, and
// (2026-12-07 filing-status spec §6.1) for the deductions & credits the delete takes with them.
const DELETE_2024_CONFIRM =
  'All of its inputs, brackets and deductions & credits will be deleted. This cannot be undone.'
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/pages/TaxesPage.test.tsx -t "scope row and year menu|arms the delete inside the popover" --maxWorkers=2`
Expected: FAIL — two tests, each `Unable to find an element with the text`: "creates a year from the New tax year popover and closes it; Escape dismisses it" (the new hint) and "arms the delete inside the popover and asks nothing else — a "Keep" leaves the typed work" (the new confirmation). Every other test the pattern selects passes.

- [ ] **Step 3: Change the hint and the confirmation**

In `src/pages/TaxesPage.tsx` replace:

```tsx
            createHint="Copies the newest year's bracket tables; the values are then edited in Tax tables."
```

with:

```tsx
            createHint="Copies the newest year’s Single tables and deductions & credits; update both for the new year in Tax tables."
```

In `src/components/taxes/TaxYearMenu.tsx` replace:

```tsx
                  body: 'All of its inputs and brackets will be deleted. This cannot be undone.',
```

with:

```tsx
                  // The delete cascades to every status' deductions & credits too (2026-12-07
                  // filing-status spec §6.1), so the question names them.
                  body: 'All of its inputs, brackets and deductions & credits will be deleted. This cannot be undone.',
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/pages/TaxesPage.test.tsx --maxWorkers=2`
Expected: PASS (every test in the file).

Run: `npx eslint src/pages/TaxesPage.tsx src/pages/TaxesPage.test.tsx src/components/taxes/TaxYearMenu.tsx`
Expected: no output.

- [ ] **Step 5: Commit**

```bash
git add src/pages/TaxesPage.tsx src/pages/TaxesPage.test.tsx src/components/taxes/TaxYearMenu.tsx
git commit -m "feat(filing-view): the year menu names the copied and deleted deductions & credits"
```

---

## Task 10: The marriage date's hint in Settings → Household, and what the workbook import resets

**Files:**
- Modify: `src/components/settings/HouseholdCard.tsx` (one note in the marriage-date form)
- Test: `src/components/settings/HouseholdCard.test.tsx` (a privacy rename in one existing test, the `domOrder` import, one new test)
- Modify: `src/pages/SettingsPage.tsx` (the workbook import's confirmation body and its note)
- Test: `src/pages/SettingsPage.test.tsx` (`CLOBBER_WARNING`)

Spec §13: "A hint under the marriage date: 'Also decides which filing statuses each tax year can use.'" It goes directly under the date box, above the form's existing "Blank = not set" note, in the same `settings-note` register. Spec §13 also routes the workbook's three deductions & credits keys to each imported year's Single figures, sheet wins — so the import's warnings, which list what a sheet-covered year loses, name them beside the taxes inputs and brackets.

This task runs in lane D's second half (D2, see "Parallel split" in the header). It touches no file D1 edits after Task 6.

- [ ] **Step 1: Swap a real-looking name out of one existing test (privacy)**

The rename test in `HouseholdCard.test.tsx` (the `updatePerson` mock at line 26 and the two lines that type and expect the name, 72 and 75) uses a name that is not one of the house's invented test names. Swap it for Jordan, which the file does not otherwise use. The script finds the name by its place in the mock instead of spelling it (Git Bash, from the worktree root):

```bash
node -e 'const fs = require("fs"); const f = "src/components/settings/HouseholdCard.test.tsx"; const t = fs.readFileSync(f, "utf8"); const m = t.match(/mockResolvedValue\(\{ \.\.\.ME, name: \x27([^\x27]+)\x27 \}\)/); if (m === null) throw new Error("the rename fixture was not found"); const quoted = "\x27" + m[1] + "\x27"; const count = t.split(quoted).length - 1; fs.writeFileSync(f, t.split(quoted).join("\x27Jordan\x27")); console.log("renamed " + count)'
```

Expected: `renamed 3`. Any other count, or the error: stop and report.

Run: `npx vitest run src/components/settings/HouseholdCard.test.tsx --maxWorkers=2`
Expected: PASS (every test in the file; the rename test types and expects Jordan).

- [ ] **Step 2: Write the failing tests**

In `src/components/settings/HouseholdCard.test.tsx` replace:

```tsx
import HouseholdCard from './HouseholdCard'
```

with:

```tsx
import { expectInDocumentOrder } from '../../testing/domOrder'
import HouseholdCard from './HouseholdCard'
```

Append to the end of `src/components/settings/HouseholdCard.test.tsx`:

```tsx
it('says the marriage date also decides each tax year’s filing statuses (2026-12-07 filing-status spec §13)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  const date = await screen.findByLabelText('Marriage date')
  const hint = screen.getByText('Also decides which filing statuses each tax year can use.')
  expect(hint.closest('form')).toBe(date.closest('form'))
  expect(hint.closest('form')?.className).toContain('household-date')
  // Directly under the date box, above the form's "Blank = not set" note.
  expectInDocumentOrder(date, hint, screen.getByText(/^Blank = not set\./))
})
```

In `src/pages/SettingsPage.test.tsx` replace:

```tsx
// profiles are create-only since the 2026-12-06 comp review spec (§7), so it says they are kept.
const CLOBBER_WARNING =
  'Apply this workbook to the live database? Sheet values overwrite imported rows — ' +
  'taxes inputs and brackets you edited in the UI for sheet-covered years WILL be ' +
  'reset to the sheet. Comp reviews and paycheck profiles you already have are never ' +
  'overwritten (the report lists any differences). A restore point of your current data ' +
  'is saved first — you can roll back from Settings › Data › Restore.'
```

with:

```tsx
// profiles are create-only since the 2026-12-06 comp review spec (§7), so it says they are kept.
// The import writes each sheet-covered year's Single deductions & credits too (2026-12-07
// filing-status spec §13), so it names them beside the taxes inputs and brackets.
const CLOBBER_WARNING =
  'Apply this workbook to the live database? Sheet values overwrite imported rows — ' +
  'taxes inputs, brackets and Single deductions & credits you edited in the UI for ' +
  'sheet-covered years WILL be reset to the sheet. Comp reviews and paycheck profiles you ' +
  'already have are never overwritten (the report lists any differences). A restore point ' +
  'of your current data is saved first — you can roll back from Settings › Data › Restore.'
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run src/components/settings/HouseholdCard.test.tsx src/pages/SettingsPage.test.tsx --maxWorkers=2`
Expected: FAIL — 8 failed, 52 passed.
- In `HouseholdCard.test.tsx`, the new test only (`Unable to find an element with the text: Also decides which filing statuses each tax year can use.`); its other 11 tests pass.
- In `SettingsPage.test.tsx`, seven tests in the "xlsx import" describe, all of them in a row:
  - "spends no request when the clobber warning is declined" and "applies the same file once the clobber warning is accepted" fail on the new sentence (`expected 'Apply this workbook to the live datab…' to contain 'Sheet values overwrite imported rows …'`).
  - The five after them fail in a cascade: "toasts the restore point an applied import saved, and Roll back… pre-selects it in Restore", "renders a refused upload verbatim in the card error slot", "disarms Apply when the apply itself fails — the standing diff is now a guess", "keeps the standing diff when a DRY RUN fails — that pass wrote nothing" and "shuts every import door while a request is in flight". A test that stops at the warning never clicks **Apply workbook**, so the `importXlsx` answer it queued for the apply (`mockResolvedValueOnce`) is left behind — the file's `afterEach` calls `vi.clearAllMocks()`, which keeps a once-queue — and the next test's dry run receives it. Their messages vary (`expected true to be false`, `Unable to find an element with the text: File too large (max 15 MB)`, …). Run alone with `-t`, "toasts the restore point…" and "disarms Apply…" fail on the new sentence like the first two, and the other three pass; after Step 4 all seven pass.
  - The file's other 41 tests pass.

- [ ] **Step 4: Add the hint and name the deductions & credits in the import's warnings**

In `src/components/settings/HouseholdCard.tsx` replace:

```tsx
          <p className="settings-note">Blank = not set. Nothing is backfilled — partner accounts and balances start when you enter them.</p>
```

with:

```tsx
          {/* Since 2026-12-07 (filing-status spec §13) the date also decides each tax year's
              statuses: with a date, married on its Dec 31 → the married statuses, after it →
              Single; blank → all three (spec §5). */}
          <p className="settings-note">Also decides which filing statuses each tax year can use.</p>
          <p className="settings-note">Blank = not set. Nothing is backfilled — partner accounts and balances start when you enter them.</p>
```

In `src/pages/SettingsPage.tsx` replace:

```tsx
      body: 'Sheet values overwrite imported rows — taxes inputs and brackets you edited in the UI for sheet-covered years WILL be reset to the sheet. Comp reviews and paycheck profiles you already have are never overwritten (the report lists any differences). A restore point of your current data is saved first — you can roll back from Settings › Data › Restore.',
```

with:

```tsx
      // The import routes the three deductions & credits keys to each sheet-covered year's Single
      // figures, sheet wins (2026-12-07 filing-status spec §13), so the warning names them.
      body: 'Sheet values overwrite imported rows — taxes inputs, brackets and Single deductions & credits you edited in the UI for sheet-covered years WILL be reset to the sheet. Comp reviews and paycheck profiles you already have are never overwritten (the report lists any differences). A restore point of your current data is saved first — you can roll back from Settings › Data › Restore.',
```

In `src/pages/SettingsPage.tsx` replace:

```tsx
                    written. Applying overwrites imported rows: taxes inputs and brackets
                    edited here for sheet-covered years are reset to the sheet. Comp reviews and
                    paycheck profiles you already have are never overwritten — the report lists
                    any differences.
```

with:

```tsx
                    written. Applying overwrites imported rows: taxes inputs, brackets and Single
                    deductions & credits edited here for sheet-covered years are reset to the
                    sheet. Comp reviews and paycheck profiles you already have are never
                    overwritten — the report lists any differences.
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run src/components/settings/HouseholdCard.test.tsx src/pages/SettingsPage.test.tsx --maxWorkers=2`
Expected: PASS (every test in both files).

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx eslint src/components/settings/HouseholdCard.tsx src/components/settings/HouseholdCard.test.tsx src/pages/SettingsPage.tsx src/pages/SettingsPage.test.tsx`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/components/settings/HouseholdCard.tsx src/components/settings/HouseholdCard.test.tsx src/pages/SettingsPage.tsx src/pages/SettingsPage.test.tsx
git commit -m "feat(filing-view): Settings says the marriage date decides each year's statuses, and what an import resets"
```

---

## Task 11: The guide's words

**Files:**
- Modify: `src/guide/content/pages-income.tsx` (the Taxes card: purpose; the create step; the new "Compare filing statuses" task; the status, tables and clone tasks; the What-if Apply task moved under More; two card watch lines; "tax tables" in the tables task's title and the delete task)
- Modify: `src/guide/content/routines.tsx` (the tax-season routine)
- Modify: `src/guide/content/start.tsx` (the household setup step)
- Modify: `src/guide/content/dataSources.tsx` (the tax-estimate source; the get-ready step)
- Modify: `src/guide/content/pages-planning.tsx` (the marriage-date task)
- Create: `src/guide/filingGuide.test.ts`
- Test: `src/guide/search.test.ts`, `src/guide/palette.test.ts` (append only)

Spec §14, and the coordinator's notes on lane C. `guideContent.test.ts` already fences every `**Label**` against UI text, every `where` segment against a nav label, a view label or UI text, every `to` against the real views and arrival params (no `status`), steps at 160 characters, a page card's visible tasks at 3–8 and its watch lines at 5 — the copy below keeps every fence:
- **Eight visible tasks.** The Taxes card already shows eight, so the new task goes in second (after creating the year) and the What-if Apply task moves to the head of More (a judgment call: writing overrides into the stored year is the rarest of the eight jobs, and the override task that leads to it stays visible).
- **Labels.** The new bold labels are **Filing status** (the view, and the panel's heading, both from Tasks 5–6), **Change…**, **Single**, **Married filing jointly**, **Married filing separately** and **Apply** (all on screen today), and the placeholder forms `**Change <year> to <status>**`, `**Change to <status>**` and `**Clone from <year> single tables**`, which the fence exempts.
- **`setup-taxes` is untouched**: its pinned step still says "set its filing status with **Change…**".
- **`mfs` / `mfj`** appear nowhere else in the guide, so the new task is the palette's and the search's first answer to either.
- **What a create copies, and what a delete takes**: a create copies only the newest year's Single tables and Single deductions & credits (Task 9's hint says the same), and a delete takes the year's tax tables — brackets and deductions & credits — with it. The Taxes card's "bracket tables" wording becomes "tax tables" wherever it means both.

This task runs in lane D's second half (D2, see "Parallel split" in the header), from D1's Task 6 commit, which already holds the five views the guide's fences read. It touches no file D1 edits after Task 6.

- [ ] **Step 1: Write the failing tests**

Create `src/guide/filingGuide.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import type { GuideCard, GuideTask } from './types'

// The filing-status comparison in the guide's words (2026-12-07 filing-status spec §14): the new
// task's place on the Taxes card, the status task pointing at the comparison first, each status
// tab's deductions & credits, the separate-return setup, and the marriage date's new reach.
// guideContent.test.ts already fences every label and link against the UI; this pins the words.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const card = (id: string) => cards.find((c) => c.id === id)
const task = (id: string): GuideTask | undefined =>
  cards.flatMap((c) => [...c.tasks, ...(c.more ?? [])]).find((t) => t.id === id)
/** A task's steps and watch lines, one per line. */
const lines = (id: string) => {
  const found = task(id)
  return [...(found?.steps ?? []), ...(found?.watch ?? [])].join('\n')
}

describe('the filing-status comparison in the guide (2026-12-07 filing-status spec §14)', () => {
  it('puts Compare filing statuses second on the Taxes card, and folds the what-if Apply under More', () => {
    const taxes = card('page-taxes')
    expect(taxes?.tasks.map((t) => t.id)).toEqual([
      'taxes-year-create',
      'taxes-filing-compare',
      'taxes-filing-status',
      'taxes-tables',
      'taxes-inputs',
      'taxes-will-i-owe',
      'taxes-whatif-sale',
      'taxes-whatif-override',
    ])
    expect(taxes?.more?.[0].id).toBe('taxes-whatif-apply')
    expect(taxes?.purpose).toContain('a filing-status comparison')
    // A create copies Single's tables and deductions & credits, nothing more.
    expect(lines('taxes-year-create')).toContain('the copied Single tables and deductions & credits')
  })

  it('walks the comparison, its doors, the recommendation and the separate-return setup', () => {
    const compare = task('taxes-filing-compare')
    expect(compare?.title).toBe('Compare filing statuses')
    expect(compare?.where).toBe('Taxes → Filing status')
    expect(compare?.to).toBe('/taxes?section=filing')
    expect(compare?.keywords).toEqual(['married', 'joint', 'separate', 'mfj', 'mfs', 'compare', 'which status'])
    const text = lines('taxes-filing-compare')
    for (const phrase of [
      'Open **Filing status**',
      'its door opens that status’ tab in Tax tables',
      'an exact tie going to jointly',
      '**Change <year> to <status>**',
      '**Clone from <year> single tables**',
      'federal 37%, capital gains 20%, Medicare 0.9%',
      'confirm a separate filing with a tax preparer',
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  it('points the status task at the comparison first, and keeps the Change… door', () => {
    expect(task('taxes-filing-status')?.to).toBe('/taxes?section=filing')
    const text = lines('taxes-filing-status')
    expect(text).toContain('Compare first')
    expect(text).toContain('**Change…**')
    expect(text).toContain('its deductions & credits before the total is right')
    expect(text).toContain('greyed out in the dialog')
  })

  it('says each status tab holds its deductions & credits, and what a clone brings along', () => {
    expect(lines('taxes-tables')).toContain('deductions & credits')
    expect(task('taxes-tables')?.keywords).toContain('standard deduction')
    expect(lines('taxes-tables-clone')).toContain('normally twice Single’s')
  })

  it('makes the tax-season routine compare before it sets the status', () => {
    const status = task('season-status')
    expect(status?.title).toBe('Compare filing statuses, then set the year’s status')
    expect(status?.to).toBe('/taxes?section=filing')
    expect(lines('season-status')).not.toContain('Every year starts Single')
    expect(lines('season-new-year')).toContain('The Single tables and their deductions & credits arrive as copies')
    expect(lines('season-clone')).toContain('twice Single’s')
    expect(lines('season-clone')).toContain('federal 37%, capital gains 20%, Medicare 0.9%')
    expect(lines('season-tables')).toContain('last year’s figure for the same status')
    expect(lines('season-inputs')).not.toContain('last year’s figure')
  })

  it('gives the marriage date its new reach', () => {
    expect(lines('setup-household')).toContain('decides which filing statuses each tax year can use')
    expect(lines('setup-household')).not.toContain('nothing else')
    expect(lines('household-marriage-date')).toContain('decides which filing statuses each tax year can use')
  })

  it('calls them tax tables: brackets plus each status’ deductions and credits', () => {
    expect(lines('prepare-income')).toContain('published tax tables (brackets plus each status’ deductions and credits)')
    expect(card('ref-data-sources')?.searchText).toContain(
      'tax tables (brackets plus each status’ deductions and credits)',
    )
  })
})
```

Append to the end of `src/guide/search.test.ts`:

```ts
describe('the filing-status comparison by its abbreviations (2026-12-07 filing-status spec §14)', () => {
  it('answers mfs and mfj with Compare filing statuses', () => {
    expect(searchGuide('mfs', entries)[0].id).toBe('taxes-filing-compare')
    expect(searchGuide('mfj', entries)[0].id).toBe('taxes-filing-compare')
  })
})
```

Append to the end of `src/guide/palette.test.ts`:

```ts
describe('the guide’s palette entries (2026-12-07 filing-status spec §14)', () => {
  it('brings Compare filing statuses with its own aliases and its anchor', () => {
    const entry = guideEntries().find((e) => e.id === 'guide:taxes-filing-compare')
    expect(entry?.label).toBe('Compare filing statuses')
    expect(entry?.sub).toBe('Guide · Taxes')
    expect(entry?.to).toBe('/guide?section=pages#taxes-filing-compare')
    expect(entry?.keywords).toEqual(expect.arrayContaining(['mfs', 'which status']))
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/guide --maxWorkers=2`
Expected: FAIL — every test in `filingGuide.test.ts`, the new search test (`searchGuide('mfs', …)` finds nothing, so `[0]` is undefined) and the new palette test; every existing guide test passes.

- [ ] **Step 3: The Taxes card**

In `src/guide/content/pages-income.tsx` replace:

```tsx
      'The year’s tax as the engine computes it from your inputs and bracket tables — totals, marginal rates, will-I-owe, and a what-if sandbox.',
```

with:

```tsx
      'The year’s tax as the engine computes it from your inputs and tax tables — totals, a filing-status comparison, marginal rates, will-I-owe, and a what-if sandbox.',
```

In `src/guide/content/pages-income.tsx` replace:

```tsx
          'Then set its filing status and check the copied figures against this year’s published tables.',
```

with:

```tsx
          'Then check its filing status, and the copied Single tables and deductions & credits against this year’s published figures.',
```

In `src/guide/content/pages-income.tsx` replace:

```tsx
        to: '/taxes',
        keywords: ['new tax year', 'create year', 'next year'],
      },
```

with:

```tsx
        to: '/taxes',
        keywords: ['new tax year', 'create year', 'next year'],
      },
      {
        id: 'taxes-filing-compare',
        title: 'Compare filing statuses',
        where: 'Taxes → Filing status',
        steps: [
          'Open **Filing status**: the year’s tax as one joint return, as two separate returns, and as two Single returns for reference.',
          'Add whatever a column says it is missing — its door opens that status’ tab in Tax tables.',
          'Read the recommendation: the cheaper of filing jointly and separately, with an exact tie going to jointly.',
          'If it differs from the year’s status, press **Change <year> to <status>** — the toast offers Undo.',
          'Separate returns: on the Married filing separately tab, press **Clone from <year> single tables**.',
          'Then set three thresholds to half the joint figure: federal 37%, capital gains 20%, Medicare 0.9%. The rest match Single, deductions & credits included.',
        ],
        to: '/taxes?section=filing',
        watch: [
          'Household lines (investments, itemized deductions, 1099 income) sit on the primary’s return in the separate columns.',
          'California community-income splitting is not modeled: confirm a separate filing with a tax preparer.',
        ],
        keywords: ['married', 'joint', 'separate', 'mfj', 'mfs', 'compare', 'which status'],
      },
```

In `src/guide/content/pages-income.tsx` replace:

```tsx
        steps: [
          'Press **Change…** beside the filing status in the sticky row, and pick **Single**, **Married filing jointly** or **Married filing separately**.',
          'Read what it would mean — whose inputs count, missing tables, next year’s safe harbor — then press **Change to <status>**.',
          'The change is logged: **Undo** on the toast puts the old status back.',
          'The year then needs bracket tables for that status before the engine will price it.',
        ],
        to: '/taxes',
        watch: ['Married filing separately does not model California community-income splitting — treat its state figures as unreliable.'],
```

with:

```tsx
        steps: [
          'Compare first: **Filing status** shows the year’s tax under each status it can use, and **Change <year> to <status>** applies its recommendation.',
          'Or press **Change…** beside the filing status in the sticky row, and pick **Single**, **Married filing jointly** or **Married filing separately**.',
          'Read what it would mean — whose inputs count, missing tables, next year’s safe harbor — then press **Change to <status>**.',
          'The change is logged: **Undo** on the toast puts the old status back.',
          'The year then needs that status’ Tax tables before the engine prices it, and its deductions & credits before the total is right.',
        ],
        to: '/taxes?section=filing',
        watch: [
          'Married filing separately does not model California community-income splitting — treat its state figures as unreliable.',
          'A status the marriage date rules out is greyed out in the dialog, with the reason beneath it.',
        ],
```

In `src/guide/content/pages-income.tsx` replace:

```tsx
          'Saving a table with no rows deletes it, after a confirm.',
        ],
        to: '/taxes?section=tables',
        keywords: ['brackets', 'bracket tables', 'rates', 'thresholds', 'ftb'],
```

with:

```tsx
          'Saving a table with no rows deletes it, after a confirm.',
          'Each status tab also holds that status’ deductions & credits — the standard deductions and the state exemption credits.',
        ],
        to: '/taxes?section=tables',
        keywords: ['brackets', 'bracket tables', 'rates', 'thresholds', 'ftb', 'standard deduction', 'exemption credits'],
```

In `src/guide/content/pages-income.tsx` replace:

```tsx
      {
        id: 'taxes-whatif-apply',
        title: 'Apply overrides to the stored year',
        where: 'Taxes → What-if',
        steps: [
          'Press **Apply <n> overrides to <year>** — a confirm lists every input before and after.',
          'Sale and ESPP legs are never written; only the override values reach the stored return.',
          'The Inputs view reloads on the write, discarding any unsaved edits it held.',
        ],
        to: '/taxes?section=whatif',
        keywords: ['apply overrides', 'write scenario'],
      },
    ],
    more: [
      {
        id: 'taxes-tables-clone',
        title: 'Clone tables into a married status',
        where: 'Taxes → Tax tables',
        steps: [
          'On the empty married tab, press **Clone from <year> single tables**.',
          'Then edit every table badged review thresholds; the ones badged copied verbatim are already right.',
        ],
```

with:

```tsx
    ],
    more: [
      {
        id: 'taxes-whatif-apply',
        title: 'Apply overrides to the stored year',
        where: 'Taxes → What-if',
        steps: [
          'Press **Apply <n> overrides to <year>** — a confirm lists every input before and after.',
          'Sale and ESPP legs are never written; only the override values reach the stored return.',
          'The Inputs view reloads on the write, discarding any unsaved edits it held.',
        ],
        to: '/taxes?section=whatif',
        keywords: ['apply overrides', 'write scenario'],
      },
      {
        id: 'taxes-tables-clone',
        title: 'Clone tables into a married status',
        where: 'Taxes → Tax tables',
        steps: [
          'On the empty married tab, press **Clone from <year> single tables**.',
          'Then edit every table badged review thresholds; the ones badged copied verbatim are already right.',
          'The deductions & credits come across too, into a tab that has none: joint ones are normally twice Single’s, separate ones equal Single’s.',
        ],
```

In `src/guide/content/pages-income.tsx` replace:

```tsx
      'In Tax tables, **Tables for status** picks which tables you edit — the year’s own is marked, and editing another status moves no totals.',
```

with:

```tsx
      'In Tax tables, **Tables for status** picks which tables you edit — the year’s own is marked; another status’ tables move only its Filing status column, never the Summary.',
```

The Tax tables task, the delete task and the card's delete watch line say "tax tables" now: a status tab holds its deductions & credits beside its brackets, and a delete takes both.

In `src/guide/content/pages-income.tsx` replace:

```tsx
        title: 'Enter bracket tables',
```

with:

```tsx
        title: 'Enter tax tables',
```

In `src/guide/content/pages-income.tsx` replace:

```tsx
          'The year’s inputs and its bracket tables go with it.',
```

with:

```tsx
          'The year’s inputs and its tax tables go with it.',
```

In `src/guide/content/pages-income.tsx` replace:

```tsx
      'Deleting a tax year takes its inputs and its bracket tables with it, and cannot be undone.',
```

with:

```tsx
      'Deleting a tax year takes its inputs and its tax tables with it, and cannot be undone.',
```

- [ ] **Step 4: The tax-season routine**

In `src/guide/content/routines.tsx` replace:

```tsx
          'The tables arrive as copies of the newest year you have, so every figure still needs this year’s published number.',
```

with:

```tsx
          'The Single tables and their deductions & credits arrive as copies of the newest year you have, so every figure still needs this year’s published number.',
```

In `src/guide/content/routines.tsx` replace:

```tsx
        id: 'season-status',
        title: 'Set the filing status',
        where: 'Taxes → Filing status',
        steps: [
          'In the scope row, **Filing status** names the status this year is filed as; press **Change…**, pick another and confirm with **Change to <status>**.',
        ],
        to: '/taxes',
        watch: ['Every year starts Single.'],
```

with:

```tsx
        id: 'season-status',
        title: 'Compare filing statuses, then set the year’s status',
        where: 'Taxes → Filing status',
        steps: [
          'Open **Filing status**: it prices the year under each status it can use, once the tables and inputs below are in.',
          'Press **Change <year> to <status>** if it recommends another — or **Change…** in the scope row picks another status, confirmed with **Change to <status>**.',
        ],
        to: '/taxes?section=filing',
        watch: ['A year you create starts as Married filing jointly when the marriage date says you were married on its Dec 31, otherwise Single.'],
```

In `src/guide/content/routines.tsx` replace:

```tsx
          'Rates go in as percents, thresholds ascend from 0, and no table takes more than twelve rows.',
```

with:

```tsx
          'Rates go in as percents, thresholds ascend from 0, and no table takes more than twelve rows.',
          'Each status tab opens with its deductions & credits — an empty box offers last year’s figure for the same status.',
```

In `src/guide/content/routines.tsx` replace:

```tsx
          'Social Security and Disability come across verbatim — they are per worker, not per filing status.',
```

with:

```tsx
          'Social Security and Disability come across verbatim — they are per worker, not per filing status.',
          'Deductions & credits come across too, into a tab that has none: joint figures are normally twice Single’s, and separate ones equal Single’s.',
          'Separate returns differ from Single in three thresholds, each half the joint figure: federal 37%, capital gains 20%, Medicare 0.9%.',
```

In `src/guide/content/routines.tsx` replace:

```tsx
          'An **Apply** chip fills a box with its suggestion — last year’s figure, or a formula’s.',
```

with:

```tsx
          'An **Apply** chip fills a box with its suggestion — a formula’s, or the paycheck profile’s.',
```

In `src/guide/content/routines.tsx` replace:

```tsx
      'The tab inside Tax tables only says which tables you are editing — a married year left on the Single toggle in the scope row still computes as Single.',
```

with:

```tsx
      'The tab inside Tax tables only says which tables you are editing — the year still computes under the status the scope row names.',
```

- [ ] **Step 5: The marriage date and the data sources**

In `src/guide/content/start.tsx` replace:

```tsx
          'Then **Marriage date** if you are married — it marks the net-worth trend and nothing else; filing status is chosen per year on Taxes.',
```

with:

```tsx
          'Then **Marriage date** if you are married — it marks the net-worth trend and decides which filing statuses each tax year can use.',
```

In `src/guide/content/pages-planning.tsx` replace:

```tsx
          'Filing status is a separate choice, made per year on Taxes.',
```

with:

```tsx
          'It also decides which filing statuses each tax year can use; the status itself is still chosen per year on Taxes.',
```

In `src/guide/content/dataSources.tsx` replace:

```tsx
source: 'The selected year’s inputs, filing status and bracket tables. Missing tables can prevent an estimate.'
```

with:

```tsx
source: 'The selected year’s inputs, filing status and tax tables (brackets plus each status’ deductions and credits). Missing tables can prevent an estimate.'
```

(That text sits mid-line in the `SOURCES` table's seventh row; replace only the `source:` value.)

In `src/guide/content/dataSources.tsx` replace:

```tsx
          'Keep tax-year inputs, filing status and published bracket tables ready for Taxes.',
```

with:

```tsx
          'Keep tax-year inputs, filing status and published tax tables (brackets plus each status’ deductions and credits) ready for Taxes.',
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run src/guide --maxWorkers=2`
Expected: PASS — every guide test, `guideContent.test.ts`'s fences and the setup-taxes pin included.

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx eslint src/guide/content/pages-income.tsx src/guide/content/routines.tsx src/guide/content/start.tsx src/guide/content/dataSources.tsx src/guide/content/pages-planning.tsx src/guide/filingGuide.test.ts src/guide/search.test.ts src/guide/palette.test.ts`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add src/guide/content/pages-income.tsx src/guide/content/routines.tsx src/guide/content/start.tsx src/guide/content/dataSources.tsx src/guide/content/pages-planning.tsx src/guide/filingGuide.test.ts src/guide/search.test.ts src/guide/palette.test.ts
git commit -m "docs(guide): compare filing statuses; deductions & credits live in Tax tables"
```

---

## Task 12: Bring the halves together and verify the whole lane

**Files:** none change in this task — it merges D2 into D1, checks the lane as a whole and hands the eyeball list to the human. It runs in D1's worktree, `.worktrees/filing-frontend`, once both halves are done (see "Parallel split" in the header).

- [ ] **Step 1: Merge D2**

Run (Git Bash, from D1's worktree root): `git status --short`
Expected: no output.

Confirm that no file changed in both halves since D2 branched off (D1's Task 6 commit is the merge base):

```bash
base=$(git merge-base HEAD feat/filing-frontend-d2)
comm -12 <(git diff --name-only "$base"..HEAD | sort) <(git diff --name-only "$base"..feat/filing-frontend-d2 | sort)
```

Expected: no output. D1 changed `SummaryPanel.tsx` / `.test.tsx`, `taxes.css`, `TaxesPage.tsx` / `.test.tsx` and `TaxYearMenu.tsx` after the base; D2 changed `HouseholdCard.tsx` / `.test.tsx`, `SettingsPage.tsx` / `.test.tsx`, the five guide content files and the three guide tests. Any line here: stop and report — the halves were meant to be file-disjoint.

```bash
git merge --no-ff feat/filing-frontend-d2 -m "merge(filing-view): lane D2 — Settings copy and the guide's words"
```

Expected: `Merge made by the 'ort' strategy.` and no conflict. Leave D2's worktree for the orchestrator to remove — its `node_modules` is a junction to main's, so it is never deleted through.

- [ ] **Step 2: Audit every link into Taxes**

The coordinator asked that the ESPP, Portfolio, Overview, Comp and assistant links into `/taxes?` still resolve once the page has five views. List every one outside the tests and the guide (Git Bash, from the worktree root):

```bash
grep -rnoE "/taxes\?[^'\"\` ]*" src --include=*.ts --include=*.tsx | grep -v "\.test\.\|src/guide/"
```

Expected: exactly these eleven hits (the line numbers move with this plan's edits; the files and targets do not):

```text
src/components/comp/ReviewFollowUps.tsx:<line>:/taxes?section=inputs&year=${taxYear}
src/components/overview/taxDrift.ts:<line>:/taxes?section=summary
src/components/portfolio/HoldingDetailPanel.tsx:<line>:/taxes?whatif=${encodeURIComponent(
src/components/taxes/CompositionPanel.tsx:<line>:/taxes?section=summary&year=${summary.year}
src/components/taxes/SummaryPanel.tsx:<line>:/taxes?year=${summary.year}&section=inputs
src/pages/EsppPage.tsx:<line>:/taxes?whatif=${encodeURIComponent(
src/pages/OverviewPage.tsx:<line>:/taxes?year=${tax.year}
src/pages/TaxesPage.tsx:<line>:/taxes?whatif=…&year=YYYY.
src/sandbox/scenarioUrl.ts:<line>:/taxes?whatif-lot=<id>
src/sandbox/scenarioUrl.ts:<line>:/taxes?whatif=TICKER
src/sandbox/scenarioUrl.ts:<line>:/taxes?whatif-lot=<id>
```

Each one still resolves, and nothing in this plan changed how:
- `section=inputs` and `section=summary` name views that are still there (Comp's follow-up, Overview's tax drift, the composition panel, the Summary's own link).
- `whatif=` and `whatif-lot=` (Portfolio's holding panel, ESPP's lot link, and `scenarioUrl.ts`, which builds the assistant's and the sandbox's scenario links) land on What-if through the page's legacy resolver, which this plan does not touch — Task 6 pins `?whatif=`, `?whatif-lot=`, `?sale_ticker=` and `?espp_lot=` against the five-view page.
- `?year=` alone (Overview's tax tile) lands on Summary, still the default view (the page's existing tests open a bare `/taxes` and read the Summary).
- The `TaxesPage.tsx` hit is a comment.

The guide's own links are fenced by `guideContent.test.ts` (every `?section=` must name a view of `PAGE_SECTIONS`, and `status` is not an arrival param the guide may use); this plan's three new `?section=filing` links pass it in Task 11.

- [ ] **Step 3: Type-check both projects**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: exit 0, no output.

Run: `npx tsc -p tsconfig.node.json --noEmit`
Expected: exit 0, no output.

- [ ] **Step 4: Lint every file this lane changed**

Run:

```bash
npx eslint src/types/api.ts src/api/taxes.ts src/api/taxes.test.ts src/testing/filingFixtures.ts src/components/taxes/filingComparison.ts src/components/taxes/filingComparison.test.ts src/components/skeletonMetrics.ts src/components/skeletonMetrics.test.ts src/components/PageSkeleton.test.tsx src/components/taxes/FilingStatusPanel.tsx src/components/taxes/FilingStatusPanel.test.tsx src/pages/TaxesPage.tsx src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx src/components/taxes/taxSections.ts src/components/taxes/SummaryPanel.tsx src/components/taxes/SummaryPanel.test.tsx src/components/taxes/TaxYearMenu.tsx src/components/settings/HouseholdCard.tsx src/components/settings/HouseholdCard.test.tsx src/pages/SettingsPage.tsx src/pages/SettingsPage.test.tsx src/guide/content/pages-income.tsx src/guide/content/routines.tsx src/guide/content/start.tsx src/guide/content/dataSources.tsx src/guide/content/pages-planning.tsx src/guide/testing/fixtures.ts src/guide/filingGuide.test.ts src/guide/search.test.ts src/guide/palette.test.ts
```

Expected: no output (31 files; `taxes.css` is the lane's only other changed file).

- [ ] **Step 5: Run the whole frontend suite**

Run: `npx vitest run --maxWorkers=2`
Expected: PASS — every test file. At planning time this plan's end state ran 345 files and 5,315 tests on a copy of the lane C tree; a lane C commit after `52cce37d` can add to both counts. A failure outside the files this plan names is a regression to fix before reporting, not a flake to re-run past.

- [ ] **Step 6: Build**

Run: `npx vite build`
Expected: the build finishes with `✓ built in …` and no error. It also prints vite's advisory `(!) Some chunks are larger than 760 kB after minification` for the echarts chunk (`dist/assets/tooltip-*.js`, 763.78 kB at planning time): that warning is the lane C tree's own — the chunk is the same size with or without this plan — so leave it for whoever next touches the chart imports. (Not `npm run build`: that script runs `tsc -b` first, which writes build info into the `node_modules` this worktree shares with main.)

- [ ] **Step 7: Confirm the tree, and hand over the eyeball list**

Run: `git status --short`
Expected: no output — every task committed its own files, and this task's only commit is Step 1's merge.

Run: `git log --oneline 52cce37d..HEAD`
Expected: eleven commits — the ten task commits (Task 2's to Task 9's from D1, Task 10's and Task 11's from D2) and Step 1's merge of D2, newest first (Task 1 only checks, and Task 12 commits nothing else). A lane C commit made after `52cce37d` would show below them.

Report these to the human for a look in the running app; jsdom cannot judge them:
1. **The Filing status ghost** (`FEED_SKELETON.taxesFiling` = 710, derived, not measured) against the landed panel at 1440 px wide in Edge, for a married year with all three columns and the notes shown. A jump of more than about 24 px either way means the constant wants re-deriving from the real panel.
2. **The Recommended badge** in the main table's column headers: does "Married filing jointly" plus the badge wrap at the narrowest desktop width?
3. **The third standing note's wrap**, and the notes block's spacing under the table — with a scenario note and an engine warning in the muted box above it.
4. **The per-return table's width** with six columns (the line names, then one joint return, two separate and two Single): no horizontal scroll at 1440 px.
5. **The headline and the Change button**: one row when they fit, the button wrapping under the sentence when they do not — never overlapping.
6. **Settings → Household**: the marriage-date form is one line taller with the new hint, and that card's ghost height is not pinned by any test.
7. **The Summary note** under the totals' tiles (with its **Compare →** button) and the **Set the standard deduction in Tax tables** button inside the deduction alert: both sit in the existing registers without crowding.
8. **The Summary note's late arrival**: the comparison usually lands after the Summary, and the note then appears between the tiles and the jurisdiction table. Does its arrival visibly shift the table and the waterfall below it? If it jumps, the fix is a reserved line, not a move back above the tiles.

---

## Self-review

### 1. Spec coverage (2026-12-07 filing-status spec, frontend half)

| Spec | What it asks for | Where |
|---|---|---|
| §12 (intro) | `FilingStatusPanel` in a `LocalSectionPanel`, section id `filing`, second in `PAGE_SECTIONS` with What-if last; the legacy resolver unchanged; the page fetches the comparison next to the Summary, shares it with the Summary note, and refetches after inputs, brackets, figures and status saves; a marriage date edited in Settings arrives on return | Task 5 (the panel); Task 6 (the view, its order, the feed, the refetches, the four legacy addresses pinned, no snapshot cache; a late answer for a year left behind is dropped, a status change shows the ghost and never the old answer, a save's refetch dims the answer instead of ghosting it) |
| §12.1 Headline | Jointly recommended; separately recommended with the community-income caution; the exact tie to jointly; "To compare, add …" with its door; unmarried by the marriage date; no marriage date on a Single year (the Settings door) and on a married year (the muted line) | Task 3 (`filingHeadline`, `SEPARATE_CAUTION`, `missingPieces`, `extraDoors`); Task 5 (rendered and pinned, the unmarried headline kept when its one column cannot compute — wire 3) |
| §12.2 Tiles | The joint and separate tiles with **Recommended** or "+{difference} vs. recommended" and "Your {year} status"; the muted "If unmarried" reference tile, its subtitle and its "less than" wording; "Missing deductions & credits" with its door; an em dash and the missing-tables door | Task 3 (`scenarioTiles`, `differenceText`, `isRecommendedColumn`; a difference sent for a column that is not comparable stays hidden — wire 2; the reference as the year's own on a married year filed Single, and no column current on an unmarried year filed jointly — wire 4); Task 5 |
| §12.3 Breakdown table | One column per scenario; the seven tax lines, **Total**, Difference and Deduction ("Itemized" / "Standard", "Both …", "Each return’s better one"); the recommended column's header badge; "Show each return" with each return's lines, AGI and deduction; scenario notes named by column | Task 3 (`LINE_ROWS`, `returnTitle`, `returnDeductionText`, `deductionText` — "All …" behind three or more returns, one return's own method — `scenarioNotes`); Task 5 — the disclosure also shows the joint return beside the split columns; the Total is the server's, never re-added (wire 11); a roster of three and a negative AGI (wires 1 and 6); a forced zero itemized deduction (wire 8) |
| §12.4 Action | **Change {year} to {status}** calling `changeFilingStatus`, change-logged with Undo | Task 5 (the button, its busy and inert states); Task 6 (the page's change path and toast, its Undo refetching the comparison, a failed change keeping the answer up, and the focus landing on the scope row's selected chip once the button unmounts) |
| §12.5 Notes | The three standing notes and the scenarios' notes | Task 3 (`STANDING_NOTES` in the spec's words, `scenarioNotes` — the state-floor note on any column and the clamp — `scenarioWarnings`, `payrollNote`); Task 5 — deviation 8 (married years only) and note 9 (engine `warnings`, rendered muted through `scenarioWarnings`) |
| §12.6 States | A skeleton ghost while loading; the standard error banner with a retry; no year selected → the page's existing empty state | Task 4 (`FEED_SKELETON.taxesFiling`, derived rather than measured — note 15); Task 5 (`Feed`); Task 6 (an error with its own Retry that leaves the year's Summary alone; the view renders only inside the selected-year branch, so "No tax years yet" is unchanged) |
| §13 Summary note | One line naming the cheaper status and the saving, with **Compare →**; nothing when the year is already cheapest | Task 3 (`cheaperStatus`: the amount is always the year's own column's `difference` — wire 15 — and a marriage penalty, a tie, an odd stored status or no current column say nothing); Task 7 (the prop and the line, under the tiles, "two Single returns" on a married year filed Single — note 12); Task 8 (wired, pinned on the page) |
| §13 Deduction alert | The engine sentence unchanged; a door, "Set the standard deduction in Tax tables", to the year's own status tab | Task 7 (the door); Task 8 (wired through `openTables` and `?status=`, pinned on a married year with another tab open first) |
| §13 MFS caveat | The new banner text with the primary's name | Task 6 |
| §13 Importer | Routing the three keys to Single figures | Lanes A and B; this lane's Task 10 makes the import's confirmation and its note say that the imported years' Single deductions & credits are reset too |
| §13 Household hint | "Also decides which filing statuses each tax year can use." | Task 10 (under the date box, above "Blank = not set", order pinned) |
| §14 Guide, palette, copy | `views`; the new task with its keywords; the status task pointing at the comparison and keeping **Change…**; the separate-return setup in the task and the routine; the routine's retitled step and clone step; `start.tsx`; `dataSources.tsx`; the guide fixtures; palette entries derived | Task 6 (`views` in the content and the fixtures); Task 11 (the rest, with the palette and search entries pinned; a create copies Single's tables and deductions & credits only; "tax tables" wherever it means brackets plus deductions & credits) |
| §15.2 Frontend tests | `FilingStatusPanel`'s list; `TaxesPage`'s tab order, legacy params, `?section=filing`, `?section=tables&status=…`, the Summary note and the deduction door; the guide content | Task 5; Tasks 6 and 8; Tasks 6 and 11. The `BracketsEditor`, `InputsForm` and `FilingStatusMenu` items are lane C's, and Task 1 checks that the names this lane leans on are there |

The coordinator's own items are covered too: the create hint (Task 9, narrowed to what a create copies), the delete confirmation naming the deductions & credits (Task 9), the stale comment beside the page's year handling (Task 6), refetches from brackets, inputs, status and year (Task 6), the mounted-editor remount (Task 8, typed deductions & credits included), the Inputs pointer served by `?status=` (Task 8's last test), the routines line about the inputs' chips (Task 11), the `/taxes?` link audit (Task 12), the two privacy renames (Tasks 7 and 10) and the parallel split (the header, Task 12's merge).

The wire facts each have a test: 1 and 6 (Task 5, a roster of three with a negative AGI), 2 (Task 3), 3 (Task 5), 4 (Tasks 3 and 5), 5 (Task 5's missing-tables column), 7 (`tables_missing` read in order, Task 3's `missingPieces`), 8 (Task 3), 9 (Tasks 3 and 5, warnings verbatim and muted; every prompt for deductions & credits comes from `figures_missing`), 10 (Task 3, every note variant in column order), 11 (Task 5), 12 (the payroll note, Tasks 3 and 5), 13 (Task 3's column titles), 14 (Tasks 3 and 5, an odd stored status worded as itself, with no door), 15 (Task 3's `cheaperStatus`), 16 (every apostrophe in the lane's copy is ’).

### 2. Placeholder scan

No "TBD", "TODO", "implement later" or "similar to Task N"; every code step carries its full code, and every run step names its command and expected result. The one conditional instruction is Task 8's eslint fallback, whose complete code is in the plan; the dry run did not need it. The two privacy renames are scripts rather than replace steps on purpose: they find the names by their place in the fixtures, so the plan never spells them.

### 3. Type and name consistency

- The comparison types (`ComparisonLines`, `ComparisonReturn`, `ComparisonScenario`, `FilingComparison`) are defined in Task 2 and used unchanged by the fixtures and words (Task 3), the panel (Task 5) and the page (Tasks 6 and 8). `FilingComparison.filing_status` is `string`, as on the wire; the compiler then makes every reader go through `isFilingStatus` (the payroll door) or `statusWords` (the payroll note), and `cheaperStatus` only compares it.
- `FilingStatusPanelProps` (Task 5) is exactly what the page passes in Task 6; `onChangeStatus` receives `changeFromComparison`, which has `changeFilingStatus`'s signature.
- `cheaperStatus` (Task 3) returns `{ status: FilingStatus; saves: string } | null`, the type of `SummaryPanel`'s `cheaper` prop (Task 7) that the page passes in Task 8.
- `openTables: (status: FilingStatus) => void` is the same signature in the panel (Task 5), `SummaryPanel` (Task 7) and the page (Tasks 6 and 8).
- `TaxSection` gains `'filing'` in Task 6, before `SummaryPanel` calls `goTo('filing')` in Task 7.
- `FEED_SKELETON.taxesFiling` is defined in Task 4 before the panel reads it in Task 5, and `PageSkeleton.test.tsx` pins that use.
- The guide's new task id `taxes-filing-compare` is the same in the content, `filingGuide.test.ts`, the search test and the palette test (Task 11).

### 4. Order

Each task leaves the suite green. Task 3 needs Task 2's types. Task 5 needs Tasks 3 and 4. Task 6 needs Task 5. Task 7 needs Task 6 (`'filing'` in `TaxSection`). Task 8 needs Tasks 3, 5, 6 and 7. Task 9 is independent of the others. Tasks 10 and 11 run as D2 from Task 6's commit: Task 11 needs Task 6, which adds the Filing status view that the guide's labels and links name, and Task 10 needs nothing. After Task 6 the two halves share no file, so Task 12's merge is clean, and Task 12 comes last.
