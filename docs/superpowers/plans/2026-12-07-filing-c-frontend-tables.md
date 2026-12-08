# Filing-status comparison — Lane C (frontend: tax tables, inputs, status menu) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every Tax tables status tab its own "Deductions & credits" card (values, last year's chip, logged save with Undo), show both married tabs on years married at year-end and open a requested tab, point the Inputs form's Deductions section at Tax tables, and make the filing-status dialog honour the server's availability rules — all against lane A's new API.

**Architecture:** Types and a logged client (`putStatusFigures`) mirror lane A's wire exactly. A new `StatusFiguresCard` component owns the three boxes, their diff, validation, save and Undo, and reports `dirty`/`saving` up to `BracketsEditor`, which folds them into its existing single-flight lock, discard confirm and the page's `onDirtyChange`. The Inputs chip markup moves into a shared `SuggestionChip` so the card's "last year's" chip is the same component and styling. `FilingStatusMenu` reads `available`/`unavailable_reason` from the options it already fetches.

**Tech Stack:** React 19.2, react-router-dom 7, TypeScript 5.9, vitest 3.2 + Testing Library (jsdom), eslint 9 with `eslint-plugin-react-hooks` 7 (recommended, incl. `set-state-in-effect` and `refs`).

---

## Ground rules (read before Task 1)

- **Working directory for every command:** `C:\Users\edyli\personal-finance-dashboard\.worktrees\filing-frontend` (PowerShell: `Set-Location C:\Users\edyli\personal-finance-dashboard\.worktrees\filing-frontend`; Git Bash: `cd /c/Users/edyli/personal-finance-dashboard/.worktrees/filing-frontend`). `node_modules` there is a junction to main's — never recreate it, and never run `tsc -b` (it writes build info into the shared tree). Type-check only with `npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.node.json --noEmit`.
- **Implementers run on model `opus`** (house rule).
- **Lane boundaries.** Lane D runs after this lane in the same worktree and owns `src/pages/TaxesPage.tsx`, the new `FilingStatusPanel`, the comparison types/client, and all guide/settings copy. Do not touch those. The ONE exception this plan uses: `src/pages/TaxesPage.test.tsx` and `src/pages/TaxesPage.sandboxLink.test.tsx` get two fixture lines each (Task 1, Step 7) because `TaxBracketsOut` gains two required fields — nothing else in them changes.
- **Privacy.** Every figure in code and tests is invented or statutory (14,600 / 29,200 style). No real names: tests use Alex and Sam, as the files already do.
- **Every "replace" snippet below is byte-exact against `main @ b0324715`.** If one does not match, stop and re-read the file — do not improvise a near match.
- **This plan was dry-run end to end** (2026-12-07), applying every Replace/Create step in plan order to a scratch copy of `main @ b0324715`:
  - Every replacement matched exactly once, in order.
  - The red steps of Tasks 1, 3, 5, 6, 7 and 8 failed with exactly the tests they name, and nothing else. Tasks 2 and 4 fail on the missing module.
  - At the end of every task, its own test runs and `tsc -p tsconfig.app.json --noEmit` passed.
  - At the end of the plan, both type-checks passed, eslint passed on every changed file, and the whole suite passed (342 files, 5,197 tests).

  A different result means the tree has moved from that base: stop and report rather than adapt.
- **Commit after each task** with exactly the files listed. No other commits.

## File map

| File | Status | Responsibility |
|---|---|---|
| `src/types/api.ts` | Modify | `StatusFigureKey`, `StatusFigure`, `StatusFiguresUpdate`; `TaxBracketsOut.figures` + `married_at_year_end`; `BracketCloneReviewFlags.figures`; `TaxStatusOption.available` + `unavailable_reason`; `TaxStatusOptions.married_at_year_end` + `married_basis`; comment updates for `suggestion_source` and `TaxInputsOut`. |
| `src/api/taxes.ts` | Modify | `putStatusFigures` (apiLogged PUT); `cloneBrackets` comment. |
| `src/api/taxes.test.ts` | Modify | Wire pin for `putStatusFigures`. |
| `src/api/loggedClients.test.ts` | Modify | `putStatusFigures` joins the logged-from-birth table (real transport). |
| `src/components/taxes/SuggestionChip.tsx` | Create | The grey "word + figure" offer and its Apply button, shared by InputsForm and the card. |
| `src/components/taxes/SuggestionChip.test.tsx` | Create | Its markup and press. |
| `src/components/taxes/InputsForm.tsx` | Modify | Uses `SuggestionChip`; drops the dead carry-forward word; Deductions pointer `Link`; one-column hint on MFS too; stale column comments. |
| `src/components/taxes/InputsForm.test.tsx` | Modify | Router wrapper; carry-forward test deleted; pointer, MFS columns and MFS hint tests. |
| `src/components/taxes/StatusFiguresCard.tsx` | Create | The "Deductions & credits" card. |
| `src/components/taxes/StatusFiguresCard.test.tsx` | Create | Values, chips, save, Undo, validation, dirty, clone notes. |
| `src/components/taxes/BracketsEditor.tsx` | Modify | Married tabs (`tabsOf`), the card at the top of every tab, figures in the single flight and discard gate, clone note lifecycle, `initialStatus`. |
| `src/components/taxes/BracketsEditor.test.tsx` | Modify | Fixture gains figures; tab, card-integration and `initialStatus` tests. |
| `src/components/taxes/FilingStatusMenu.tsx` | Modify | Disabled options with reasons, current-unavailable warning, InfoHint copy. |
| `src/components/taxes/FilingStatusMenu.test.tsx` | Modify | Availability tests. |
| `src/components/taxes/taxes.css` | Modify | `.filing-status-option.is-unavailable`, `.filing-status-reason`, `.filing-status-warning`; two stale column comments. |
| `src/components/taxes/MarginalPanel.test.tsx`, `src/components/taxes/taxScenario.test.ts`, `src/pages/TaxesPage.test.tsx`, `src/pages/TaxesPage.sandboxLink.test.tsx` | Modify | `figures: []`, `married_at_year_end: false` on their `TaxBracketsOut` literals (type-only). |

## Contract notes and deviations (for the orchestrator and lane D)

1. **Types and client are exactly the contract's "Lane C adds".** `putStatusFigures(year, body): Promise<Logged<TaxBracketsOut>>` goes through `apiLogged` (PUT `/taxes/years/{year}/figures`). It also joins `loggedClients.test.ts`'s logged-from-birth table: the file's own rule is that a client that joins C2 joins its table.
2. **The card renders only when `payload.figures` is non-empty.** The server always sends three. An empty or absent list means a server from before the field (or a minimal test fixture), and gets no card. This is the same defensive window `per_person ?? []` already covers. The page-test fixtures use `figures: []`, so no page test sees the card.
3. **`married_at_year_end` is assumed to be a YEAR fact.** That is spec §4: no marriage date means "the year's status", not the tab's. The editor reads it off whichever status' payload is on screen. If lane A computed it from the tab's status instead, the tab set would change as tabs are opened.
4. **`initialStatus` is read once, at mount.**
   - It is ignored when it equals the payload's status or names a tab the year does not show.
   - The page keys the editor by `brackets-${year}-${filing_status}`, so a year-status change remounts the editor and the prop is read again. Lane D should therefore drop `status=` from the URL once honoured, or pass it only on the arrival that carried it.
   - If lane D wants a later `?status=` change to move an already-mounted editor, it must remount it. Typed tables survive that through §W9 drafts; typed figures do not.
5. **No sessionStorage drafts for figures.** The editor's §W9 drafts stay tables-only. Typed figures are protected in-app by the discard gate (tab switch confirm, and the page's year-switch confirm via `onDirtyChange`), but not across a reload.
6. **The Inputs pointer link keeps the page's current params.**
   - It goes to `pathname /taxes` with the current params, plus `section=tables` and `status=<inputs.filing_status>`, and no hash.
   - With no other params, that is exactly the contract's `/taxes?section=tables&status=<status>`. With a year it is e.g. `/taxes?year=2024&section=tables&status=single`.
   - It keeps the params because dropping `year=` would land on a different year, and dropping what-if params would reset that view.
   - No new prop: `inputs.filing_status` IS the year's own status (`_inputs_payload` reads the year row).
7. **InputsForm now needs a Router context** (`Link`, `useLocation`). The app and both page test files already provide one.
8. **The one-column hint now shows on MFS years too.** Its condition was `married_joint && !split`; it is now `filing_status !== 'single' && !split`. Since §9, MFS years list both people, so a one-column MFS year is a roster missing its second person.
9. **FilingStatusMenu InfoHint copy rewritten.** "…whether the per-person inputs … split into two columns. Every year starts as Single." became false under §4/§9 (columns follow the marriage; `_ensure_year` creates married years as MFJ). The `consequences()` sentence naming What-if is untouched and still true: spec §1 keeps What-if.
10. **New CSS, existing tokens only:** `.filing-status-option.is-unavailable`, `.filing-status-reason`, `.filing-status-warning`. The warning is a copy of the page's `.filing-status-caveat` recipe, because a component never imports the page sheet. Two stale "Married-joint" comments on `.tax-input-grid.is-split` are updated. The card itself needs no new CSS: it reuses `.tax-section`, `.tax-input-grid`, `.tax-input-row`, `.tax-suggestion`, `.chip` and `.bracket-actions`.
11. **For lane D (guide copy):** `src/guide/content/routines.tsx:331` says "An **Apply** chip fills a box with its suggestion — last year’s figure, or a formula’s." In Inputs it is now a formula's (or the paycheck profile's) only. Last year's figure is the Tax tables card's chip.
12. **`BracketsEditor.onSaved` now also fires** for a figures save's echo and for the payload re-read after its Undo. `onDirtyChange` now reports tables OR figures. The page's existing `onBracketsSaved`/`setBracketsDirty` handle both unchanged.

---

## Task 0: Pre-flight

**Files:** none.

- [ ] **Step 1: Confirm the worktree and its branch**

Run: `git status --short --branch`
Expected: a clean tree on the lane's branch (e.g. `## feat/filing-frontend`). If the tree is dirty or the directory does not exist, stop and ask.

- [ ] **Step 2: Confirm the shared node_modules**

Run (PowerShell): `Test-Path node_modules\react`
Expected: `True`. If `False`, stop and ask. Do not create the junction yourself — and never with Git Bash `ln`.

- [ ] **Step 3: Baseline the files this lane touches**

Run: `npx vitest run src/api/taxes.test.ts src/api/loggedClients.test.ts src/components/taxes src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx --maxWorkers=2`
Expected: every test passes. If anything already fails, stop and report — do not start on a red baseline.

---

## Task 1: Types, the logged client, and fixtures that need the new fields

**Files:**
- Modify: `src/types/api.ts` (TaxStatusOption ~L804-816, TaxInputItemOut.suggestion_source ~L867-870, TaxInputsOut ~L884-893, TaxBracketsOut ~L974-978, BracketCloneReviewFlags ~L994-1001)
- Modify: `src/api/taxes.ts` (imports L3-17, cloneBrackets ~L157-175)
- Test: `src/api/taxes.test.ts`, `src/api/loggedClients.test.ts`
- Modify (fixtures): `src/components/taxes/BracketsEditor.test.tsx`, `src/components/taxes/MarginalPanel.test.tsx`, `src/components/taxes/taxScenario.test.ts`, `src/pages/TaxesPage.test.tsx`, `src/pages/TaxesPage.sandboxLink.test.tsx`

- [ ] **Step 1: Write the failing wire pin in `src/api/taxes.test.ts`**

Replace:

```ts
  putTaxBrackets,
  putTaxInputs,
} from './taxes'
```

with:

```ts
  putStatusFigures,
  putTaxBrackets,
  putTaxInputs,
} from './taxes'
import type { TaxBracketsOut } from '../types/api'
```

Replace:

```ts
vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./client')>()),
  api: vi.fn(),
  // The status PATCH reads its change batch off the response headers (2026-09-23 spec §W8).
  apiWithHeaders: vi.fn(),
}))
import { api, apiWithHeaders } from './client'
```

with:

```ts
vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./client')>()),
  api: vi.fn(),
  // The status PATCH reads its change batch off the response headers (2026-09-23 spec §W8).
  apiWithHeaders: vi.fn(),
  // The figures PUT goes through the logged reader (2026-12-07 spec §10.2); that reader's own
  // header read is pinned through the real transport in loggedClients.test.ts.
  apiLogged: vi.fn(),
}))
import { api, apiLogged, apiWithHeaders } from './client'
```

Replace (the end of the file):

```ts
    const [path, options] = vi.mocked(api).mock.calls[0]
    expect(path).toBe('/taxes/years/2026/inputs/preview')
    expect(options?.method).toBe('POST')
    expect(options?.body).toBe(
      '{"values":{"qualified_dividends":"100"},' +
        '"rows":[{"key":"annual_salary","person_id":4,"value":"90000"}]}',
    )
  })
})
```

with:

```ts
    const [path, options] = vi.mocked(api).mock.calls[0]
    expect(path).toBe('/taxes/years/2026/inputs/preview')
    expect(options?.method).toBe('POST')
    expect(options?.body).toBe(
      '{"values":{"qualified_dividends":"100"},' +
        '"rows":[{"key":"annual_salary","person_id":4,"value":"90000"}]}',
    )
  })

  it('PUTs one status’ deductions & credits through the logged reader, batch and all', async () => {
    // A sub-resource of the YEAR, not of the brackets: the figures are per (year, status) and live
    // in their own table (2026-12-07 spec §6.1, §10.2). Only the keys named travel, and a null
    // deletes one. The answer is that status' whole BracketsOut, so the editor needs no re-read.
    const echo: TaxBracketsOut = {
      year: 2026,
      filing_status: 'married_separate',
      statuses_with_rows: ['single'],
      jurisdictions: {},
      people: [],
      per_person: [],
      figures: [],
      married_at_year_end: true,
    }
    vi.mocked(apiLogged).mockResolvedValueOnce({ data: echo, batchId: 'batch-9' })
    const out = await putStatusFigures(2026, {
      filing_status: 'married_separate',
      figures: { standard_deduction: '14600', state_exemption_credits: null },
    })
    const [path, options] = vi.mocked(apiLogged).mock.calls[0]
    expect(path).toBe('/taxes/years/2026/figures')
    expect(options?.method).toBe('PUT')
    expect(options?.body).toBe(
      '{"filing_status":"married_separate",' +
        '"figures":{"standard_deduction":"14600","state_exemption_credits":null}}',
    )
    expect(out).toEqual({ data: echo, batchId: 'batch-9' })
  })
})
```

- [ ] **Step 2: Write the failing transport pin in `src/api/loggedClients.test.ts`**

Replace:

```ts
import { putTaxInputs, putTaxInputsLogged } from './taxes'
import type { CreditCardIn, PaycheckProfileCreate, ReviewIn, VestDateExceptionCreate } from '../types/api'
```

with:

```ts
import { putStatusFigures, putTaxInputs, putTaxInputsLogged } from './taxes'
import type { CreditCardIn, PaycheckProfileCreate, ReviewIn, StatusFiguresUpdate, VestDateExceptionCreate } from '../types/api'
```

Replace:

```ts
const EXCEPTION: VestDateExceptionCreate = {
  scheduled_date: '2031-06-18',
  actual_date: '2031-06-17',
  note: null,
}

/** [name, the logged write, verb, path, body] */
const LOGGED_WRITES: [string, () => Promise<{ data: unknown; batchId: string | null }>, string, string, unknown][] = [
  ['createReview', () => createReview(REVIEW), 'POST', '/comp/reviews', REVIEW],
  ['createVestException', () => createVestException(EXCEPTION), 'POST', '/comp/vest-date-exceptions', EXCEPTION],
]
```

with:

```ts
const EXCEPTION: VestDateExceptionCreate = {
  scheduled_date: '2031-06-18',
  actual_date: '2031-06-17',
  note: null,
}
// A status' deductions & credits (2026-12-07 filing-status spec §10.2): logged from birth too, and
// a null rides the wire — it is how one figure is deleted.
const FIGURES: StatusFiguresUpdate = {
  filing_status: 'married_separate',
  figures: { standard_deduction: '14600', state_exemption_credits: null },
}

/** [name, the logged write, verb, path, body] */
const LOGGED_WRITES: [string, () => Promise<{ data: unknown; batchId: string | null }>, string, string, unknown][] = [
  ['createReview', () => createReview(REVIEW), 'POST', '/comp/reviews', REVIEW],
  ['createVestException', () => createVestException(EXCEPTION), 'POST', '/comp/vest-date-exceptions', EXCEPTION],
  ['putStatusFigures', () => putStatusFigures(2030, FIGURES), 'PUT', '/taxes/years/2030/figures', FIGURES],
]
```

- [ ] **Step 3: Run the two files to see them fail**

Run: `npx vitest run src/api/taxes.test.ts src/api/loggedClients.test.ts --maxWorkers=2`
Expected: FAIL. The new `taxes client` test and both `putStatusFigures` cases fail with `TypeError: … putStatusFigures is not a function`; every other test passes.

- [ ] **Step 4: Add the types to `src/types/api.ts`**

Replace:

```ts
  /** Whose withholding the Will I owe? card would count under this status — the card's own
   *  rule; empty off the card's year. Optional on older payloads (none then moves). */
  withholding_people?: TaxPersonOut[]
}

export interface TaxStatusOptions {
  year: number
  current: FilingStatus
  options: TaxStatusOption[]
}
```

with:

```ts
  /** Whose withholding the Will I owe? card would count under this status — the card's own
   *  rule; empty off the card's year. Optional on older payloads (none then moves). */
  withholding_people?: TaxPersonOut[]
  /** Whether the year may be filed under this status (2026-12-07 spec §5): not Single for a
   *  household married on Dec 31, not MFJ or MFS for one whose marriage date is after the year.
   *  Optional on older payloads — and absent means available. */
  available?: boolean
  /** The server's sentence for an unavailable status, shown under its disabled radio; null while
   *  available. */
  unavailable_reason?: string | null
}

export interface TaxStatusOptions {
  year: number
  current: FilingStatus
  options: TaxStatusOption[]
  /** Was the household married on Dec 31 of the year (2026-12-07 spec §4)? Optional on older
   *  payloads. */
  married_at_year_end?: boolean
  /** What decided it: the marriage date in Settings → Household, or — with none entered — the
   *  year's own status. */
  married_basis?: 'marriage_date' | 'filing_status'
}
```

Replace:

```ts
  // Where `suggested` came from when it is NOT this key's sheet formula — "last year's" for
  // the deduction rows carried forward from the prior year. Null means the formula, and the
  // chip keeps its default "suggested" wording.
  suggestion_source: string | null
```

with:

```ts
  // Where `suggested` came from when it is NOT this key's sheet formula. Always null since
  // 2026-12-07 (filing-status spec §9): the one source it ever named — "last year's", for the
  // deduction rows carried forward — moved with those rows to Tax tables (StatusFigure.last_year).
  // Still on the wire, so still in the type.
  suggestion_source: string | null
```

Replace:

```ts
  // The status these columns were assembled under — the payload's own answer, so the form
  // can never draw two columns for a year the engine is reading as one return.
  filing_status: FilingStatus
  // The person columns, primary first. Empty on a roster-less database, which reproduces
  // the pre-household payload exactly.
  people: TaxPersonOut[]
```

with:

```ts
  // The YEAR's own status (the year row's) — the tab the Deductions pointer opens in Tax tables.
  // The columns no longer follow it alone (2026-12-07 spec §9).
  filing_status: FilingStatus
  // The person columns, primary first: everyone on the roster when the household was married on
  // Dec 31 — MFS years too, so both returns can be filled — and the primary alone otherwise.
  // Empty on a roster-less database, which reproduces the pre-household payload exactly.
  people: TaxPersonOut[]
```

Replace:

```ts
  // One entry per person above: the per-worker tables that earner walks INSTEAD of the
  // defaults. Always present, so a person with no table of their own is an entry of empty
  // lists rather than an absence.
  per_person: PersonBracketsOut[]
}
```

with:

```ts
  // One entry per person above: the per-worker tables that earner walks INSTEAD of the
  // defaults. Always present, so a person with no table of their own is an entry of empty
  // lists rather than an absence.
  per_person: PersonBracketsOut[]
  // THIS status' deductions & credits for the year (2026-12-07 filing-status spec §10.2): always
  // the three, in STATUS_FIGURE_KEYS order (backend app/tax_keys.py), each with its stored value
  // and the same status' figure for the year before.
  figures: StatusFigure[]
  // Was the household married on Dec 31 of the year (spec §4)? A YEAR fact, the same on every
  // status' payload: it puts both married tabs in the editor (spec §10.1).
  married_at_year_end: boolean
}
```

Replace:

```ts
export interface BracketCloneReviewFlags {
  verbatim_ok: string[]
  review: string[]
}

export interface TaxBracketsCloneOut extends TaxBracketsOut {
  review_flags: BracketCloneReviewFlags
}
```

with:

```ts
export interface BracketCloneReviewFlags {
  verbatim_ok: string[]
  review: string[]
  // What the clone did to the DEDUCTIONS & CREDITS (2026-12-07 spec §10.3), which it copies from
  // the source year's Single figures into a status that has none: 'verbatim_ok' only for a year's
  // own Single figures into MFS (separate figures equal Single's), 'review' otherwise (joint
  // figures are normally twice Single's; another year's belong to that year), null — or absent,
  // from an older server — when it copied none.
  figures?: 'verbatim_ok' | 'review' | null
}

export interface TaxBracketsCloneOut extends TaxBracketsOut {
  review_flags: BracketCloneReviewFlags
}

// The three published figures that move with filing status (2026-12-07 filing-status spec §6.1):
// stored per (year, status) in their own table, never among the inputs. Mirrors the backend's
// STATUS_FIGURE_KEYS (app/tax_keys.py), whose order every payload keeps.
export type StatusFigureKey =
  | 'standard_deduction'
  | 'state_standard_deduction'
  | 'state_exemption_credits'

export interface StatusFigure {
  key: StatusFigureKey
  label: string
  // The stored figure for (year, this status), 4dp; null when none is stored.
  value: string | null
  // The same status' figure for the year before, 4dp — what the "last year's" chip offers an
  // empty box. Null when that year holds none.
  last_year: string | null
}

// PUT /taxes/years/{year}/figures. Only the keys named are touched, and null deletes that figure;
// an unknown key, a negative value or one past the money bound is a 422.
export interface StatusFiguresUpdate {
  filing_status: FilingStatus
  figures: Partial<Record<StatusFigureKey, string | null>>
}
```

- [ ] **Step 5: Add the client to `src/api/taxes.ts`**

Replace:

```ts
import type {
  DerivedPreviewOut,
  FilingStatus,
  TaxBracketsCloneOut,
```

with:

```ts
import type {
  DerivedPreviewOut,
  FilingStatus,
  StatusFiguresUpdate,
  TaxBracketsCloneOut,
```

Replace:

```ts
// married status from the SAME year's single tables (source year === target year).
export function cloneBrackets(
  year: number,
  sourceYear: number,
  targetStatus?: FilingStatus,
): Promise<TaxBracketsCloneOut> {
  const query = targetStatus === undefined ? '' : `?target_status=${targetStatus}`
  return api<TaxBracketsCloneOut>(
    `/taxes/years/${year}/clone-brackets-from/${sourceYear}${query}`,
    { method: 'POST' },
  )
}
```

with:

```ts
// married status from the SAME year's single tables (source year === target year). The source's
// Single deductions & credits come along into a target that has none (2026-12-07 spec §10.3);
// `review_flags.figures` says how far to trust them.
export function cloneBrackets(
  year: number,
  sourceYear: number,
  targetStatus?: FilingStatus,
): Promise<TaxBracketsCloneOut> {
  const query = targetStatus === undefined ? '' : `?target_status=${targetStatus}`
  return api<TaxBracketsCloneOut>(
    `/taxes/years/${year}/clone-brackets-from/${sourceYear}${query}`,
    { method: 'POST' },
  )
}

// One status' deductions & credits (2026-12-07 filing-status spec §10.2): only the keys named
// are written, and null deletes one. Change-logged like the inputs PUT, so the batch rides
// X-Change-Batch for the card's Undo; the answer is that status' whole BracketsOut, figures
// included, so the editor adopts it without a second read.
export function putStatusFigures(
  year: number,
  body: StatusFiguresUpdate,
): Promise<Logged<TaxBracketsOut>> {
  return apiLogged<TaxBracketsOut>(`/taxes/years/${year}/figures`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}
```

- [ ] **Step 6: Run the two files to see them pass**

Run: `npx vitest run src/api/taxes.test.ts src/api/loggedClients.test.ts --maxWorkers=2`
Expected: PASS, every test.

- [ ] **Step 7: Run the type-check and fix the fixtures it names**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: FAIL. You should see `TS2739: Type … is missing the following properties from type 'TaxBracketsOut': figures, married_at_year_end` in exactly these five files:
- `src/components/taxes/BracketsEditor.test.tsx`
- `src/components/taxes/MarginalPanel.test.tsx`
- `src/components/taxes/taxScenario.test.ts`
- `src/pages/TaxesPage.test.tsx`
- `src/pages/TaxesPage.sandboxLink.test.tsx`

Fix each as below.

`src/components/taxes/BracketsEditor.test.tsx` — replace:

```ts
import type { FilingStatus, TaxBracketsOut } from '../../types/api'
```

with:

```ts
import type { FilingStatus, StatusFigure, TaxBracketsOut } from '../../types/api'
```

and replace (the tail of `bracketsFixture`):

```ts
    people: [{ id: 1, name: 'Alex' }],
    per_person: [
      { person_id: 1, name: 'Alex', jurisdictions: { social_security: [], disability: [] } },
    ],
  }
}
```

with:

```ts
    people: [{ id: 1, name: 'Alex' }],
    per_person: [
      { person_id: 1, name: 'Alex', jurisdictions: { social_security: [], disability: [] } },
    ],
    // The tab's deductions & credits (2026-12-07 spec §10.2) and the year's marriage fact (§10.1).
    figures: figuresFixture(),
    married_at_year_end: false,
  }
}

// The three deductions & credits every status' payload carries, in STATUS_FIGURE_KEYS order —
// statutory-style round figures: one stored, one empty with last year's to offer, one with nothing.
function figuresFixture(): StatusFigure[] {
  return [
    { key: 'standard_deduction', label: 'Standard deduction', value: '14600.0000', last_year: '14000.0000' },
    { key: 'state_standard_deduction', label: 'State standard deduction', value: null, last_year: '5500.0000' },
    { key: 'state_exemption_credits', label: 'State exemption credits', value: null, last_year: null },
  ]
}
```

`src/components/taxes/MarginalPanel.test.tsx` — replace:

```ts
      capital_gains: [],
      ...over,
    },
    people: [],
    per_person: [],
  }
}
```

with:

```ts
      capital_gains: [],
      ...over,
    },
    people: [],
    per_person: [],
    figures: [],
    married_at_year_end: false,
  }
}
```

`src/components/taxes/taxScenario.test.ts` — replace:

```ts
      people: [],
      per_person: [],
    }
    const holdings = [holding(7, 'VTI'
```

with:

```ts
      people: [],
      per_person: [],
      figures: [],
      married_at_year_end: false,
    }
    const holdings = [holding(7, 'VTI'
```

`src/pages/TaxesPage.test.tsx` (lane D's file — fixture lines only) — replace:

```ts
function bracketsFor(year: number): TaxBracketsOut {
  return {
    year,
    filing_status: 'single',
    statuses_with_rows: ['single'],
    jurisdictions: {
      federal: [{ bracket_index: 1, rate: '0.1000', threshold: '0.00' }],
      state: [],
      medicare: [],
      social_security: [],
      disability: [],
      capital_gains: [],
    },
    people: [],
    per_person: [],
  }
}
```

with:

```ts
function bracketsFor(year: number): TaxBracketsOut {
  return {
    year,
    filing_status: 'single',
    statuses_with_rows: ['single'],
    jurisdictions: {
      federal: [{ bracket_index: 1, rate: '0.1000', threshold: '0.00' }],
      state: [],
      medicare: [],
      social_security: [],
      disability: [],
      capital_gains: [],
    },
    people: [],
    per_person: [],
    figures: [],
    married_at_year_end: false,
  }
}
```

`src/pages/TaxesPage.sandboxLink.test.tsx` (fixture lines only) — replace:

```ts
const bracketsFor = (year: number): TaxBracketsOut => ({
  year,
  filing_status: 'single',
  statuses_with_rows: ['single'],
  jurisdictions: {
    federal: [{ bracket_index: 1, rate: '0.1000', threshold: '0.00' }],
    state: [],
    medicare: [],
    social_security: [],
    disability: [],
    capital_gains: [],
  },
  people: [],
  per_person: [],
})
```

with:

```ts
const bracketsFor = (year: number): TaxBracketsOut => ({
  year,
  filing_status: 'single',
  statuses_with_rows: ['single'],
  jurisdictions: {
    federal: [{ bracket_index: 1, rate: '0.1000', threshold: '0.00' }],
    state: [],
    medicare: [],
    social_security: [],
    disability: [],
    capital_gains: [],
  },
  people: [],
  per_person: [],
  figures: [],
  married_at_year_end: false,
})
```

- [ ] **Step 8: Re-run the type-checks**

Run: `npx tsc -p tsconfig.app.json --noEmit` then `npx tsc -p tsconfig.node.json --noEmit`
Expected: both exit 0 with no output. If tsc names any other `TaxBracketsOut` literal, add the same two lines there; the grep for `statuses_with_rows` on main found only these five.

- [ ] **Step 9: Run every test file this task touched**

Run: `npx vitest run src/api/taxes.test.ts src/api/loggedClients.test.ts src/components/taxes/BracketsEditor.test.tsx src/components/taxes/MarginalPanel.test.tsx src/components/taxes/taxScenario.test.ts src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx --maxWorkers=2`
Expected: PASS. No behaviour changed yet — the editor does not read `figures` until Task 6.

- [ ] **Step 10: Commit**

```bash
git add src/types/api.ts src/api/taxes.ts src/api/taxes.test.ts src/api/loggedClients.test.ts src/components/taxes/BracketsEditor.test.tsx src/components/taxes/MarginalPanel.test.tsx src/components/taxes/taxScenario.test.ts src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx
git commit -m "feat(filing-ui): status figures types and the logged figures client"
```

---

## Task 2: Share the suggestion chip; drop the dead carry-forward word

The "last year's" chip leaves Inputs (the server stops sending the three rows, and `suggestion_source` is always null). Only `InputsForm` ever read `suggestion_source` (grep: no other reader in `src`), so its path goes. The generic chip stays, extracted so the Tax tables card can use the very same markup.

**Files:**
- Create: `src/components/taxes/SuggestionChip.tsx`
- Test: `src/components/taxes/SuggestionChip.test.tsx`
- Modify: `src/components/taxes/InputsForm.tsx` (imports ~L17, Cell ~L93-97, cellOf ~L172-177, row render ~L745-750 and ~L832-851)
- Modify: `src/components/taxes/InputsForm.test.tsx` (delete the test at ~L557-580)

- [ ] **Step 1: Write the failing chip test**

Create `src/components/taxes/SuggestionChip.test.tsx`:

```tsx
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SuggestionChip from './SuggestionChip'

afterEach(() => {
  cleanup()
})

describe('SuggestionChip', () => {
  it('says where the figure comes from, and fills the box only when Apply is pressed', () => {
    const onApply = vi.fn()
    render(
      <SuggestionChip word="last year's" figure="$14,600.00" label="Standard deduction" onApply={onApply} />,
    )
    // The words and the figure read as one line, and the figure survives a narrow track.
    expect(screen.getByText("last year's $14,600.00").getAttribute('title')).toBe('$14,600.00')
    const apply = screen.getByRole('button', { name: 'Apply suggestion for Standard deduction' })
    // A plain button, never a submit: the form's own Save is the only write.
    expect(apply.getAttribute('type')).toBe('button')
    expect(apply.textContent).toBe('Apply')
    expect(apply.getAttribute('title')).toBe('Apply $14,600.00')
    expect(onApply).not.toHaveBeenCalled()
    fireEvent.click(apply)
    expect(onApply).toHaveBeenCalledTimes(1)
  })
})
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/components/taxes/SuggestionChip.test.tsx --maxWorkers=2`
Expected: FAIL — `Failed to resolve import "./SuggestionChip"`.

- [ ] **Step 3: Create the component**

Create `src/components/taxes/SuggestionChip.tsx`:

```tsx
import './taxes.css'

/**
 * The grey offer beside a box: where a figure comes from and what it is — "suggested $210,000.00"
 * on an Inputs row, "last year's $14,600.00" on a Tax tables figure (2026-12-07 spec §10.2) — and
 * an Apply that fills the box with it. It never writes anything: the form's own Save does, so
 * nothing is applied without the press. One component, so the two read and behave as one chip.
 */
export default function SuggestionChip({
  word,
  figure,
  label,
  onApply,
}: {
  /** Where the figure comes from: "suggested" (a sheet formula, a profile's offer) or "last year's". */
  word: string
  /** The figure as it reads outside a box ("$14,600.00"). */
  figure: string
  /** The row's label: the Apply button's accessible name carries it. */
  label: string
  onApply: () => void
}) {
  return (
    <>
      <span className="tax-suggestion-value" title={figure}>
        {word} {figure}
      </span>
      <button
        type="button"
        className="chip"
        aria-label={`Apply suggestion for ${label}`}
        title={`Apply ${figure}`}
        onClick={onApply}
      >
        Apply
      </button>
    </>
  )
}
```

- [ ] **Step 4: Run the chip test to see it pass**

Run: `npx vitest run src/components/taxes/SuggestionChip.test.tsx --maxWorkers=2`
Expected: PASS.

- [ ] **Step 5: Put InputsForm on the shared chip and drop the carry-forward word**

In `src/components/taxes/InputsForm.tsx` replace:

```tsx
import { UNIT_KINDS, figureText, isEntry, isWholeCount, toBox, toWire } from './inputUnits'
```

with:

```tsx
import { UNIT_KINDS, figureText, isEntry, isWholeCount, toBox, toWire } from './inputUnits'
import SuggestionChip from './SuggestionChip'
```

Replace:

```tsx
  value: string | null
  suggested: string | null
  /** "last year's" when the suggestion is a carry-forward rather than a sheet formula. */
  suggestionSource: string | null
}
```

with:

```tsx
  value: string | null
  suggested: string | null
}
```

Replace:

```tsx
    value: item.value,
    suggested: item.suggested,
    suggestionSource: item.suggestion_source,
  }
}
```

with:

```tsx
    value: item.value,
    suggested: item.suggested,
  }
}
```

Replace:

```tsx
                    : figureText(suggestionCell.unit, suggestionCell.suggested)
                // "last year's $15,750" for a carry-forward, "suggested …" for a formula.
                const suggestionWord = suggestionCell.suggestionSource ?? 'suggested'
                return (
```

with:

```tsx
                    : figureText(suggestionCell.unit, suggestionCell.suggested)
                return (
```

Replace:

```tsx
                      {!row.computed && suggestion !== null && (
                        <>
                          <span className="tax-suggestion-value" title={suggestion}>
                            {suggestionWord} {suggestion}
                          </span>
                          <button
                            type="button"
                            className="chip"
                            aria-label={`Apply suggestion for ${row.label}`}
                            title={`Apply ${suggestion}`}
                            onClick={() =>
                              edit((current) => ({
                                ...current,
                                [suggestionCell.id]: applies ?? '',
                              }))
                            }
                          >
                            Apply
                          </button>
                        </>
                      )}
```

with:

```tsx
                      {!row.computed && suggestion !== null && (
                        // A sheet formula's figure or the paycheck profile's offer. Last year's
                        // deductions left this form for Tax tables (2026-12-07 spec §9), and with
                        // them the only chip that ever said anything but "suggested".
                        <SuggestionChip
                          word="suggested"
                          figure={suggestion}
                          label={row.label}
                          onApply={() =>
                            edit((current) => ({
                              ...current,
                              [suggestionCell.id]: applies ?? '',
                            }))
                          }
                        />
                      )}
```

- [ ] **Step 6: Delete the carry-forward test from `src/components/taxes/InputsForm.test.tsx`**

Its behaviour moves to `StatusFiguresCard.test.tsx` (Task 4). Replace:

```tsx
  it("labels a carried-forward suggestion as last year's", async () => {
    // 4e (2026-09-09): the three published deduction rows are suggested from the prior
    // year, and a chip that just said "suggested $14,600" would look like a sheet formula.
    const carried = inputsFixture()
    carried.sections[1].items.push({
      key: 'standard_deduction', label: 'Standard Deduction', sort_order: 80,
      is_derived: false, unit: 'money', value: null, formula: null,
      suggested: '14600.0000', suggestion_source: "last year's",
      is_per_person: false, person_id: null,
    })
    render(<InputsForm inputs={carried} onSaved={vi.fn()} />)

    expect(screen.getByText("last year's $14,600.00")).toBeTruthy()
    // A profile offer keeps the default word.
    expect(screen.getByText('suggested $210,000.00')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Apply suggestion for Standard Deduction' }))
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(vi.mocked(putTaxInputs)).toHaveBeenCalledWith(2024, {
        values: { standard_deduction: '14600.0000' },
      }),
    )
  })

  it('refuses a fractional count in the form, not at the server', async () => {
```

with:

```tsx
  it('refuses a fractional count in the form, not at the server', async () => {
```

- [ ] **Step 7: Run the Inputs and chip tests**

Run: `npx vitest run src/components/taxes/InputsForm.test.tsx src/components/taxes/SuggestionChip.test.tsx --maxWorkers=2`
Expected: PASS. The remaining Inputs tests still find "suggested $210,000.00" and "Apply suggestion for …", which proves the extraction kept the DOM.

- [ ] **Step 8: Lint and type-check**

Run: `npx eslint src/components/taxes/SuggestionChip.tsx src/components/taxes/SuggestionChip.test.tsx src/components/taxes/InputsForm.tsx src/components/taxes/InputsForm.test.tsx` then `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output from either.

- [ ] **Step 9: Commit**

```bash
git add src/components/taxes/SuggestionChip.tsx src/components/taxes/SuggestionChip.test.tsx src/components/taxes/InputsForm.tsx src/components/taxes/InputsForm.test.tsx
git commit -m "refactor(filing-ui): share the suggestion chip and drop the carry-forward chip word"
```

---

## Task 3: Inputs — the Deductions pointer, both columns on MFS years, the one-column hint

**Files:**
- Modify: `src/components/taxes/InputsForm.tsx` (imports L1-3, cellOf doc ~L157-163, modelOf comment ~L206-208, component head ~L298-299, one-column hint ~L665-668, sections render ~L703-706)
- Modify: `src/components/taxes/taxes.css` (two comments at ~L113 and ~L121)
- Test: `src/components/taxes/InputsForm.test.tsx`

- [ ] **Step 1: Put the test file inside a router, and write the failing tests**

In `src/components/taxes/InputsForm.test.tsx` replace:

```tsx
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
```

with:

```tsx
import { StrictMode } from 'react'
import type { ReactElement } from 'react'
import { act, cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
```

Replace:

```tsx
import { previewTaxInputs, putTaxInputs } from '../../api/taxes'
import { expectInDocumentOrder } from '../../testing/domOrder'
```

with:

```tsx
import { previewTaxInputs, putTaxInputs } from '../../api/taxes'
import { expectInDocumentOrder } from '../../testing/domOrder'

// The Deductions pointer is a router Link (2026-12-07 spec §9), so every form renders inside a
// router, as it does on the page. One wrapper for the whole file; `rerender` keeps it.
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MemoryRouter })
```

Append the new block at the end of the file — replace:

```tsx
      bar.querySelector('kbd') as HTMLElement,
      screen.getByRole('button', { name: 'Save inputs' }),
    )
  })
})
```

with:

```tsx
      bar.querySelector('kbd') as HTMLElement,
      screen.getByRole('button', { name: 'Save inputs' }),
    )
  })
})

describe('InputsForm — filing-status comparison (2026-12-07 spec §9)', () => {
  it('points the Deductions section at the year’s own status tab in Tax tables', () => {
    render(
      <InputsForm inputs={{ ...marriedInputs(), filing_status: 'married_separate' }} onSaved={vi.fn()} />,
    )
    // The three published deductions left this form: they depend on filing status, so each
    // status' tab holds its own — and the door opens the YEAR's status, which this payload names.
    const link = screen.getByRole('link', { name: 'Tax tables' })
    expect(link.getAttribute('href')).toBe('/taxes?section=tables&status=married_separate')
    const line = link.closest('p') as HTMLElement
    expect(line.textContent).toBe(
      'Standard deductions and exemption credits depend on filing status. Set them in Tax tables.',
    )
    // Under the Deductions heading, and not a row of the grid (rows are boxes; this is a note).
    const section = line.closest('.tax-section') as HTMLElement
    expect(within(section).getByRole('heading', { level: 3 }).textContent).toBe('Deductions')
    expect(line.closest('.tax-input-row')).toBeNull()
    // Once: the other sections carry no pointer.
    expect(screen.getAllByRole('link', { name: 'Tax tables' })).toHaveLength(1)
  })

  it('keeps the page’s own params on the door — the year above all', () => {
    rtlRender(<InputsForm inputs={inputsFixture()} onSaved={vi.fn()} />, {
      wrapper: ({ children }) => (
        <MemoryRouter initialEntries={['/taxes?year=2024&section=inputs']}>{children}</MemoryRouter>
      ),
    })
    expect(screen.getByRole('link', { name: 'Tax tables' }).getAttribute('href')).toBe(
      '/taxes?year=2024&section=tables&status=single',
    )
  })

  it('shows both people’s columns on an MFS year — the server lists everyone once married', () => {
    render(
      <InputsForm inputs={{ ...marriedInputs(), filing_status: 'married_separate' }} onSaved={vi.fn()} />,
    )
    // The comparison fills the joint AND the separate returns from these columns.
    expect(field('Annual Salary — Alex').value).toBe('$200,000.00')
    expect(field('Annual Salary — Sam').value).toBe('$90,000.00')
    expect(screen.queryByText(/One column:/)).toBeNull()
  })

  it('says where to fix a single column on an MFS year too', () => {
    render(
      <InputsForm inputs={{ ...marriedNoRoster(), filing_status: 'married_separate' }} onSaved={vi.fn()} />,
    )
    // An MFS year now lists both people, so one column is a roster missing its second person.
    expect(screen.getByText(/One column: add the second person in Settings → Household/)).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run them to see the new ones fail**

Run: `npx vitest run src/components/taxes/InputsForm.test.tsx --maxWorkers=2`
Expected:
- FAIL: `points the Deductions section…` and `keeps the page’s own params…`, both with `Unable to find an accessible element with the role "link" and name "Tax tables"`.
- FAIL: `says where to fix a single column on an MFS year too`, with `Unable to find an element with the text: /One column: add the second person in Settings → Household/`.
- PASS: `shows both people’s columns on an MFS year…`. The columns are the server's, and this pins the client side of §9.
- PASS: every older test. The router wrapper changes nothing for them.

- [ ] **Step 3: Implement the pointer, the hint and the comments in `src/components/taxes/InputsForm.tsx`**

Replace:

```tsx
import { useEffect, useRef, useState } from 'react'
import type { ClipboardEvent } from 'react'
import { previewTaxInputs, putTaxInputs } from '../../api/taxes'
```

with:

```tsx
import { useEffect, useRef, useState } from 'react'
import type { ClipboardEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { previewTaxInputs, putTaxInputs } from '../../api/taxes'
```

Replace:

```tsx
 * One item's box. The server already narrowed the payload to the columns THIS year's status
 * covers and stamped each item with its `person_id`, so the only decision left here is
 * whether to QUALIFY it: with a single column — a single-status year, an MFS return, or a
 * roster-less database — the id stays the bare key and the write stays unqualified, which is
 * what keeps that year's DOM, paste targets and PUT body identical to today's.
```

with:

```tsx
 * One item's box. The server already narrowed the payload to the columns THIS year shows and
 * stamped each item with its `person_id`, so the only decision left here is whether to
 * QUALIFY it: with a single column — a year the household was not married at the end of, or a
 * roster-less database — the id stays the bare key and the write stays unqualified, which is
 * what keeps that year's DOM, paste targets and PUT body identical to today's.
```

Replace:

```tsx
  // `people` is the server's own column list, already primary-first and already narrowed to
  // the people this year's return covers — everybody under married-joint, the primary alone
  // under single and MFS. Two boxes therefore need nothing but two columns.
```

with:

```tsx
  // `people` is the server's own column list, already primary-first and already narrowed —
  // everybody on the roster when the household was married at year-end, MFS years included
  // (2026-12-07 spec §9: the comparison fills both returns from here), the primary alone
  // otherwise. Two boxes therefore need nothing but two columns.
```

Replace:

```tsx
  const { columns, split, sections, flatCells, allCells } = modelOf(inputs)
  const draftKey = inputsDraftKey(inputs.year)
```

with:

```tsx
  const { columns, split, sections, flatCells, allCells } = modelOf(inputs)
  const draftKey = inputsDraftKey(inputs.year)
  // The Deductions pointer's door (2026-12-07 spec §9): Tax tables, on the YEAR's own status tab.
  // This payload's `filing_status` is the year row's (the server reads it there), so no prop is
  // needed. The page's own params ride along — the year above all, which a bare link would drop —
  // like every door on the page; the hash does not (it addresses an Inputs box).
  const location = useLocation()
  const tablesDoor = new URLSearchParams(location.search)
  tablesDoor.set('section', 'tables')
  tablesDoor.set('status', inputs.filing_status)
```

Replace:

```tsx
      {/* Married-JOINT alone: an MFS return is one person's by design (the CA caveat in the
          year card is exactly about what that does not model), so its single column is the
          right answer rather than a roster that needs fixing. */}
      {inputs.filing_status === 'married_joint' && !split && (
```

with:

```tsx
      {/* A married year with one column is a roster missing its second person: since
          2026-12-07 (spec §9) an MFS year lists both people as well — the comparison fills
          both returns from here — so the hint stands on either married status, while a single
          year keeps its one column by design. */}
      {inputs.filing_status !== 'single' && !split && (
```

Replace:

```tsx
        {sections.map((section) => (
          <div key={section.name} className="tax-section">
            <h3 className="eyebrow">{sectionLabel(section.name)}</h3>
            <div className={`tax-input-grid${split ? ' is-split' : ''}`}>
```

with:

```tsx
        {sections.map((section) => (
          <div key={section.name} className="tax-section">
            <h3 className="eyebrow">{sectionLabel(section.name)}</h3>
            {section.name === 'deductions' && (
              // The three published deduction rows left this form (2026-12-07 spec §9): they
              // depend on filing status, so each status' tab in Tax tables holds its own.
              <p className="drill-hint">
                Standard deductions and exemption credits depend on filing status. Set them in{' '}
                <Link to={{ pathname: '/taxes', search: `?${tablesDoor.toString()}` }} preventScrollReset>
                  Tax tables
                </Link>
                .
              </p>
            )}
            <div className={`tax-input-grid${split ? ' is-split' : ''}`}>
```

- [ ] **Step 4: Bring the two column comments in `src/components/taxes/taxes.css` up to date**

Replace:

```css
/* Married-joint years only. The auto-fill masonry collapses to ONE grid column so a section's
   person header sits directly over the boxes it names — at two grid columns the header would
   line up with the left one and lie about the right. A one-column year never gets this class,
   so its two-up layout is untouched. */
```

with:

```css
/* Two-column years only: married at year-end, MFJ or MFS (2026-12-07 spec §9). The auto-fill
   masonry collapses to ONE grid column so a section's person header sits directly over the boxes
   it names — at two grid columns the header would line up with the left one and lie about the
   right. A one-column year never gets this class, so its two-up layout is untouched. */
```

Replace:

```css
/* Married-joint rows: the label track is CAPPED and the row left-justified (2026-09-13 polish
```

with:

```css
/* Two-column rows: the label track is CAPPED and the row left-justified (2026-09-13 polish
```

- [ ] **Step 5: Run the Inputs tests, then the page tests that render the form**

Run: `npx vitest run src/components/taxes/InputsForm.test.tsx --maxWorkers=2`
Expected: PASS, every test.

Run: `npx vitest run src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx --maxWorkers=2`
Expected: PASS. Both already render inside a `MemoryRouter`, and their link queries are by other names.

- [ ] **Step 6: Lint and type-check**

Run: `npx eslint src/components/taxes/InputsForm.tsx src/components/taxes/InputsForm.test.tsx` then `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output from either.

- [ ] **Step 7: Commit**

```bash
git add src/components/taxes/InputsForm.tsx src/components/taxes/InputsForm.test.tsx src/components/taxes/taxes.css
git commit -m "feat(filing-ui): point Inputs deductions at Tax tables; both columns on MFS years"
```

---

## Task 4: The "Deductions & credits" card

**Behaviour contract:**
- **Boxes.** Three money boxes show `StatusFigure.value`.
- **Chip.** An EMPTY box whose figure has `last_year` shows the shared chip "last year's $X". Pressing it fills the box; nothing is applied without the press.
- **Diff and save.** Save sends only the boxes whose text moved off the stored figure (canonical text, and blank = `null`), through `putStatusFigures`. It wears the house save state.
- **Undo.** The toast offers Undo in the page's logged-save grammar (`TaxesPage.undoAppliedInputs`): `undoBatch`, re-read the status through `fetchTaxBrackets`, hand the re-read up, and announce it. If the refresh fails after the undo landed, say so. Focus returns to the card's Save.
- **Validation.** Mirrors the server: a number, never below zero, worded like the Inputs form. The 10^10 bound is left to the server's 422, shown verbatim beside Save.
- **Reporting up.** The card reports `dirty` and `saving` to the editor. It follows a newer payload in untouched boxes and keeps typed ones. It shows the clone's one-line note.

**Files:**
- Create: `src/components/taxes/StatusFiguresCard.tsx`
- Test: `src/components/taxes/StatusFiguresCard.test.tsx`

- [ ] **Step 1: Write the failing test file**

Create `src/components/taxes/StatusFiguresCard.test.tsx`:

```tsx
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import type { FilingStatus, StatusFigure, TaxBracketsOut } from '../../types/api'
import StatusFiguresCard from './StatusFiguresCard'

// The labels stay real; the figures PUT and the Undo's re-read are stubbed (BracketsEditor.test's
// posture), and so is the activity log's undo (TaxesPage.test's).
vi.mock('../../api/taxes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/taxes')>()),
  putStatusFigures: vi.fn(),
  fetchTaxBrackets: vi.fn(),
}))
vi.mock('../../api/lifecycle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/lifecycle')>()),
  undoBatch: vi.fn(),
}))
// Toasts are an ambient layer (a NOOP outside the provider): spied here, so a test can read what
// a save said and press the Undo it offered.
const toast = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }))
vi.mock('../ToastProvider', () => ({ useToast: () => toast }))
import { fetchTaxBrackets, putStatusFigures } from '../../api/taxes'
import { undoBatch } from '../../api/lifecycle'

// Statutory-style round figures, in STATUS_FIGURE_KEYS order: a stored federal deduction (last
// year's behind it), an empty state deduction last year's return can fill, and empty credits with
// nothing to offer.
function figures(): StatusFigure[] {
  return [
    { key: 'standard_deduction', label: 'Standard deduction', value: '29200.0000', last_year: '28000.0000' },
    { key: 'state_standard_deduction', label: 'State standard deduction', value: null, last_year: '11000.0000' },
    { key: 'state_exemption_credits', label: 'State exemption credits', value: null, last_year: null },
  ]
}

/** 2026 married-joint as the PUT and the Undo's re-read answer it, with some figures moved. */
function payload(moved: Partial<Record<string, string | null>> = {}): TaxBracketsOut {
  return {
    year: 2026,
    filing_status: 'married_joint',
    statuses_with_rows: ['single', 'married_joint'],
    jurisdictions: {},
    people: [],
    per_person: [],
    married_at_year_end: true,
    figures: figures().map((figure) =>
      figure.key in moved ? { ...figure, value: moved[figure.key] ?? null } : figure,
    ),
  }
}

type CardProps = Parameters<typeof StatusFiguresCard>[0]

/** The editor's half, in miniature: it holds the payload's figures and adopts every answer the
 *  card hands up — a save's echo, an Undo's re-read — as BracketsEditor's adoptFigures does. */
function Harness({ initial, onSaved, ...rest }: Omit<CardProps, 'figures'> & { initial: StatusFigure[] }) {
  const [current, setCurrent] = useState(initial)
  return (
    <StatusFiguresCard
      {...rest}
      figures={current}
      onSaved={(echo) => {
        setCurrent(echo.figures)
        onSaved(echo)
      }}
    />
  )
}

function mount(props: Partial<Omit<CardProps, 'figures'>> = {}) {
  const handlers = { onSavingChange: vi.fn(), onDirtyChange: vi.fn(), onSaved: vi.fn() }
  const view = render(
    <Harness initial={figures()} year={2026} status="married_joint" busy={false} {...handlers} {...props} />,
  )
  return { ...view, ...handlers }
}

const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const saveButton = () =>
  screen.getByRole('button', { name: 'Save Married filing jointly deductions & credits' }) as HTMLButtonElement
/** Presses the Undo the latest success toast offered — the provider's job, done by hand. */
const pressUndo = () => {
  const options = toast.success.mock.lastCall?.[1] as { action: { onAction: () => Promise<unknown> } }
  return options.action.onAction()
}

beforeEach(() => {
  vi.mocked(putStatusFigures).mockResolvedValue({ data: payload(), batchId: 'batch-1' })
  vi.mocked(fetchTaxBrackets).mockResolvedValue(payload())
  vi.mocked(undoBatch).mockResolvedValue({} as never)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('StatusFiguresCard (2026-12-07 spec §10.2)', () => {
  it('shows the stored figures, and offers last year’s only to an empty box', () => {
    mount()
    expect(screen.getByText('Deductions & credits')).toBeTruthy()
    // A stored figure reads as money while its box is not being edited (AmountInput's echo).
    expect(box('Standard deduction').value).toBe('$29,200.00')
    expect(box('State standard deduction').value).toBe('')
    expect(box('State exemption credits').value).toBe('')
    // The chip is for an EMPTY box whose figure last year (same status) is known — never over a
    // stored figure, never without one to offer.
    expect(screen.getByText("last year's $11,000.00")).toBeTruthy()
    expect(screen.queryByText("last year's $28,000.00")).toBeNull()
    expect(screen.queryByRole('button', { name: 'Apply suggestion for State exemption credits' })).toBeNull()
  })

  it('fills a box only when its chip is pressed', () => {
    const { onDirtyChange } = mount()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    fireEvent.click(screen.getByRole('button', { name: 'Apply suggestion for State standard deduction' }))
    expect(box('State standard deduction').value).toBe('$11,000.00')
    // The box is no longer empty: the offer has been taken, and goes.
    expect(screen.queryByText("last year's $11,000.00")).toBeNull()
    // Filled, not saved: unsaved work for the page's discard gate, and no request yet.
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    expect(vi.mocked(putStatusFigures)).not.toHaveBeenCalled()
  })

  it('saves only what moved — canonical, blank as a deletion — and tells the editor', async () => {
    const echo = payload({ standard_deduction: null, state_exemption_credits: '1250.0000' })
    vi.mocked(putStatusFigures).mockResolvedValueOnce({ data: echo, batchId: 'batch-1' })
    const { onSaved, onSavingChange, onDirtyChange } = mount()
    fireEvent.change(box('Standard deduction'), { target: { value: '' } })
    fireEvent.change(box('State exemption credits'), { target: { value: '$1,250' } })
    fireEvent.click(saveButton())
    // The two boxes that moved, and only those: an untouched box is never sent — blank, it would
    // DELETE a figure nobody looked at.
    expect(vi.mocked(putStatusFigures)).toHaveBeenCalledWith(2026, {
      filing_status: 'married_joint',
      figures: { standard_deduction: null, state_exemption_credits: '1250' },
    })
    // The editor's single flight is held for exactly the request.
    expect(onSavingChange).toHaveBeenCalledWith(true)
    await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(false))
    expect(onSaved).toHaveBeenCalledWith(echo)
    // The echo is what is stored now (4dp): the boxes show it and nothing is left to save.
    expect(box('State exemption credits').value).toBe('$1,250.00')
    expect(box('Standard deduction').value).toBe('')
    expect(within(saveButton().parentElement as HTMLElement).getByRole('status').textContent).toContain('Saved')
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('offers Undo for the change batch, and restores through a re-read of the status', async () => {
    vi.mocked(putStatusFigures).mockResolvedValueOnce({
      data: payload({ state_exemption_credits: '150.0000' }),
      batchId: 'batch-1',
    })
    const { onSaved } = mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveButton())
    // The change log's own words; the batch is what Undo reverts.
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Changed 2026 Married filing jointly deductions & credits', {
        action: { label: 'Undo', onAction: expect.any(Function) },
      }),
    )
    expect(box('State exemption credits').value).toBe('$150.00')

    vi.mocked(fetchTaxBrackets).mockResolvedValueOnce(payload())
    await act(async () => {
      expect(await pressUndo()).toBe(true)
    })
    expect(vi.mocked(undoBatch)).toHaveBeenCalledWith('batch-1')
    // The status' own payload, re-read: the Undo's truth is the server's, not a local rewind.
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2026, 'married_joint')
    expect(onSaved).toHaveBeenLastCalledWith(payload())
    expect(box('State exemption credits').value).toBe('')
    expect(toast.success).toHaveBeenLastCalledWith('Restored the 2026 Married filing jointly deductions & credits.')
  })

  it('says the Undo happened when only the refresh after it failed', async () => {
    mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(toast.success).toHaveBeenCalled())

    vi.mocked(fetchTaxBrackets).mockRejectedValueOnce(new ApiError('offline', 0))
    await act(async () => {
      await expect(pressUndo()).rejects.toThrow(
        'The 2026 Married filing jointly deductions & credits were restored, but their refresh failed. Reload the year to see them.',
      )
    })
    // A refused Undo is the toast's to report (the provider shows the rejection's own sentence).
    vi.mocked(undoBatch).mockRejectedValueOnce(new ApiError('already undone', 409))
    await act(async () => {
      await expect(pressUndo()).rejects.toThrow('already undone')
    })
  })

  it('offers no Undo when the save recorded no change', async () => {
    vi.mocked(putStatusFigures).mockResolvedValueOnce({ data: payload(), batchId: null })
    mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Changed 2026 Married filing jointly deductions & credits', undefined),
    )
  })

  it('refuses a non-number and a negative before any request, in the Inputs form’s words', () => {
    mount()
    fireEvent.change(box('State standard deduction'), { target: { value: 'lots' } })
    fireEvent.change(box('State exemption credits'), { target: { value: '-150' } })
    fireEvent.click(saveButton())
    expect(vi.mocked(putStatusFigures)).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe(
      'Enter a number for: State standard deduction · Enter zero or more for: State exemption credits',
    )
    // The sentence described the boxes as they were; the next keystroke may be the fix.
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('renders a server 422 verbatim beside Save', async () => {
    vi.mocked(putStatusFigures).mockRejectedValueOnce(
      new ApiError('standard_deduction: |value| must be below 10^10', 422),
    )
    const { onSavingChange } = mount()
    // Past the money bound, which only the server checks.
    fireEvent.change(box('Standard deduction'), { target: { value: '99999999999' } })
    fireEvent.click(saveButton())
    expect((await screen.findByRole('alert')).textContent).toBe('standard_deduction: |value| must be below 10^10')
    expect(onSavingChange).toHaveBeenLastCalledWith(false)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('leaves nothing unsaved behind when it goes', () => {
    const { onDirtyChange, unmount } = mount()
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    // A tab switch remounts the card: the editor must not keep counting work that is gone.
    unmount()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('follows a newer payload in the boxes nobody typed in, and keeps the typed ones', () => {
    const props = {
      year: 2026,
      status: 'married_joint' as const,
      busy: false,
      onSavingChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onSaved: vi.fn(),
    }
    const { rerender } = render(<StatusFiguresCard {...props} figures={figures()} />)
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    // A clone, or an Undo's re-read, lands under the typing.
    const newer = figures().map((figure) => ({
      ...figure,
      value: figure.key === 'standard_deduction' ? '29500.0000' : '9000.0000',
    }))
    rerender(<StatusFiguresCard {...props} figures={newer} />)
    expect(box('Standard deduction').value).toBe('$29,500.00')
    expect(box('State standard deduction').value).toBe('$9,000.00')
    // Typed work is never overwritten by a payload that arrives under it.
    expect(box('State exemption credits').value).toBe('$150.00')
  })

  it('holds Save while the editor is busy with another write', () => {
    mount({ busy: true })
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    expect(saveButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(saveButton())
    expect(vi.mocked(putStatusFigures)).not.toHaveBeenCalled()
  })
})

describe('StatusFiguresCard — what a clone did to the figures (2026-12-07 spec §10.3)', () => {
  it.each<[FilingStatus, 'verbatim_ok' | 'review', string]>([
    ['married_separate', 'verbatim_ok', "Deductions & credits copied from Single — separate returns use Single's figures."],
    ['married_joint', 'review', "Deductions & credits copied from Single — check them: joint figures are normally twice Single's."],
    ['married_separate', 'review', "Deductions & credits copied — check them against this year's published figures."],
  ])('on a %s tab, a %s flag says so in one line', (status, flag, sentence) => {
    mount({ status, cloneFlag: flag })
    expect(screen.getByText(sentence)).toBeTruthy()
  })

  it('says nothing when the clone copied no figures', () => {
    mount({ cloneFlag: null })
    expect(screen.queryByText(/^Deductions & credits copied/)).toBeNull()
  })
})
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/components/taxes/StatusFiguresCard.test.tsx --maxWorkers=2`
Expected: FAIL — `Failed to resolve import "./StatusFiguresCard"`.

- [ ] **Step 3: Create the component**

Create `src/components/taxes/StatusFiguresCard.tsx`:

```tsx
import { useEffect, useRef, useState } from 'react'
import { undoBatch } from '../../api/lifecycle'
import { fetchTaxBrackets, FILING_STATUS_LABELS, putStatusFigures } from '../../api/taxes'
import type {
  BracketCloneReviewFlags,
  FilingStatus,
  StatusFigure,
  StatusFigureKey,
  StatusFiguresUpdate,
  TaxBracketsOut,
} from '../../types/api'
import { quantize } from '../../utils/amount'
import { formatCurrency } from '../../utils/format'
import AmountInput from '../AmountInput'
import InfoHint from '../InfoHint'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useSaveState } from '../feedback/useSaveState'
import { useToast } from '../ToastProvider'
import { isEntry, toWire } from './inputUnits'
import SuggestionChip from './SuggestionChip'
import './taxes.css'

/** The boxes as a payload fills them: each stored figure verbatim, blank where none is stored. */
function textsOf(figures: StatusFigure[]): Record<string, string> {
  return Object.fromEntries(figures.map((figure) => [figure.key, figure.value ?? '']))
}

/**
 * A newer payload for this status — a clone, an Undo's re-read, the editor adopting a save's echo:
 * a box still showing what the older payload held follows the newer one, and a box the user has
 * typed into keeps its text (InputsForm's protect-typed-work rule).
 */
function follow(
  current: Record<string, string>,
  before: StatusFigure[],
  after: StatusFigure[],
): Record<string, string> {
  const was = textsOf(before)
  const next = { ...current }
  for (const figure of after) {
    if ((current[figure.key] ?? '') === (was[figure.key] ?? '')) next[figure.key] = figure.value ?? ''
  }
  return next
}

/** The one line a clone leaves beside the figures (2026-12-07 spec §10.3), while its flag stands. */
function cloneNote(flag: BracketCloneReviewFlags['figures'], status: FilingStatus): string | null {
  if (flag === 'verbatim_ok') {
    return "Deductions & credits copied from Single — separate returns use Single's figures."
  }
  if (flag === 'review') {
    return status === 'married_joint'
      ? "Deductions & credits copied from Single — check them: joint figures are normally twice Single's."
      : "Deductions & credits copied — check them against this year's published figures."
  }
  return null
}

/**
 * One status' deductions & credits (2026-12-07 filing-status spec §10.2): the three published
 * figures that move with filing status — the federal and state standard deductions and the state
 * exemption credits — stored per (year, status), at the top of each Tax tables tab and saved on
 * their own. A save is change-logged, so its toast offers Undo the way the page's other logged
 * saves do. An empty box offers last year's figure for the same status, applied only when its
 * chip is pressed. The editor owns the payload these come from and the cross-card single flight
 * (`busy` in, `onSavingChange` out); this card owns its boxes, their diff and their checks.
 */
export default function StatusFiguresCard({
  year,
  status,
  figures,
  cloneFlag = null,
  busy,
  onSavingChange,
  onDirtyChange,
  onSaved,
}: {
  year: number
  status: FilingStatus
  /** The payload's three, in STATUS_FIGURE_KEYS order: `value` is stored, `last_year` the chip. */
  figures: StatusFigure[]
  /** What the last clone into this status said about the figures it copied; null when none. */
  cloneFlag?: BracketCloneReviewFlags['figures']
  /** Another write, or a tab load, holds the editor's single flight: Save goes quiet. */
  busy: boolean
  /** This card's PUT starts (true) and settles (false) — the editor's single flight. */
  onSavingChange: (saving: boolean) => void
  /** Typed figures not saved yet: the editor folds them into the page's discard gate. */
  onDirtyChange: (dirty: boolean) => void
  /** A save's echo, or the payload re-read after its Undo. */
  onSaved: (echo: TaxBracketsOut) => void
}) {
  const toast = useToast()
  const [values, setValues] = useState(() => textsOf(figures))
  // A sentence of this card's own (its checks); the server's 422 arrives through the save state.
  const [problem, setProblem] = useState<string | null>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  // The payload these boxes were last squared with. Adjusted during render (BracketsEditor's
  // seenBrackets): a newer one moves the untouched boxes and leaves the typed ones alone.
  const [seen, setSeen] = useState(figures)
  if (figures !== seen) {
    setSeen(figures)
    setValues((current) => follow(current, seen, figures))
  }

  const label = FILING_STATUS_LABELS[status]
  const textOf = (figure: StatusFigure) => (values[figure.key] ?? '').trim()
  // InputsForm's diff: a box whose text has moved off the stored figure is a change, and an
  // untouched box is never sent — blank, it would delete a figure nobody looked at.
  const edited = figures.filter((figure) => textOf(figure) !== (figure.value ?? ''))
  const dirty = edited.length > 0
  const saveState = useSaveState({ dirty })
  const shown = problem === null ? saveState : { ...saveState, status: 'error' as const, error: problem }

  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])
  // A card that goes — a tab switch, a remount — leaves nothing unsaved behind it.
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])

  const clearProblem = () => {
    setProblem(null)
    saveState.clearError()
  }

  // The page's logged-save Undo (TaxesPage's undoAppliedInputs): revert the batch, re-read this
  // status so the boxes show what is stored again, and say so. A refresh that fails AFTER the
  // revert says the revert happened; a refused revert rejects with its own sentence, which the
  // toast provider shows. Focus comes back to this card's Save when the toast was holding it.
  const undo = async (batchId: string): Promise<boolean> => {
    const anchor = document.activeElement
    let undone = false
    try {
      await undoBatch(batchId)
      undone = true
      onSaved(await fetchTaxBrackets(year, status))
      toast.success(`Restored the ${year} ${label} deductions & credits.`)
      return true
    } catch (err) {
      if (undone) {
        throw new Error(
          `The ${year} ${label} deductions & credits were restored, but their refresh failed. Reload the year to see them.`,
        )
      }
      throw err
    } finally {
      requestAnimationFrame(() => {
        if (document.activeElement !== anchor && document.activeElement !== document.body) return
        saveRef.current?.focus({ preventScroll: true })
      })
    }
  }

  const submit = () => {
    if (busy || !dirty) return
    // The server's own checks, first, so a slip never costs a request: a number (any form the
    // box accepts, "=" arithmetic included) and never below zero; blank is a deletion. Worded
    // like the Inputs form. The money bound (10^10) is the server's: its 422 lands beside Save.
    const invalid = edited.filter((figure) => textOf(figure) !== '' && !isEntry('money', textOf(figure)))
    const negative = edited.filter(
      (figure) =>
        textOf(figure) !== '' &&
        isEntry('money', textOf(figure)) &&
        Number(quantize(toWire('money', textOf(figure)), 4)) < 0,
    )
    const problems = [
      invalid.length > 0 ? `Enter a number for: ${invalid.map((figure) => figure.label).join(', ')}` : '',
      negative.length > 0 ? `Enter zero or more for: ${negative.map((figure) => figure.label).join(', ')}` : '',
    ].filter((sentence) => sentence !== '')
    if (problems.length > 0) {
      setProblem(problems.join(' · '))
      return
    }
    setProblem(null)
    // What each box held when Save was pressed, and the wire's canonical form of it.
    const sent: Partial<Record<StatusFigureKey, string>> = {}
    const body: StatusFiguresUpdate['figures'] = {}
    for (const figure of edited) {
      sent[figure.key] = textOf(figure)
      body[figure.key] = textOf(figure) === '' ? null : toWire('money', textOf(figure))
    }
    void saveState.run(() => {
      onSavingChange(true)
      return putStatusFigures(year, { filing_status: status, figures: body })
        .then(({ data, batchId }) => {
          // The echo is the stored truth (4dp): each box that was sent shows it — unless it was
          // typed over while the request was out. The rest follow the payload the editor adopts.
          setValues((current) => {
            const next = { ...current }
            for (const figure of data.figures) {
              const text = sent[figure.key]
              if (text !== undefined && (current[figure.key] ?? '').trim() === text) {
                next[figure.key] = figure.value ?? ''
              }
            }
            return next
          })
          onSaved(data)
          // The change log's own words; no batch, no Undo (the wizard's contract).
          toast.success(
            `Changed ${year} ${label} deductions & credits`,
            batchId === null
              ? undefined
              : { action: { label: 'Undo', onAction: () => undo(batchId) } },
          )
        })
        .finally(() => onSavingChange(false))
    })
  }

  const note = cloneNote(cloneFlag, status)
  return (
    <form
      className="tax-section"
      data-entry-scope=""
      onChangeCapture={clearProblem}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <h3 className="eyebrow">
        Deductions &amp; credits
        <InfoHint text="The three published figures that move with filing status, for this year under the status of this tab. They save on their own, apart from the tables; a cleared box unsets its figure." />
      </h3>
      {note !== null && <p className="drill-hint">{note}</p>}
      <div className="tax-input-grid">
        {figures.map((figure) => {
          const id = `status-figure-${figure.key}`
          const text = values[figure.key] ?? ''
          // Last year's figure for the same status, offered only to an EMPTY box: a stored or
          // typed value is never second-guessed, and nothing is applied without the press.
          const offer = text.trim() === '' ? figure.last_year : null
          return (
            <div key={figure.key} className="tax-input-row">
              <span className="tax-input-label">
                <label htmlFor={id} title={figure.label}>
                  {figure.label}
                </label>
              </span>
              <AmountInput
                id={id}
                className={text.trim() !== '' && !isEntry('money', text) ? 'invalid' : undefined}
                value={text}
                onValueChange={(next) => setValues((current) => ({ ...current, [figure.key]: next }))}
              />
              {/* The track is reserved whether or not the chip shows (InputsForm's rule), so a
                  chip appearing as a box is cleared never moves the box under the cursor. */}
              <span className="tax-suggestion">
                {offer !== null && (
                  <SuggestionChip
                    word="last year's"
                    figure={formatCurrency(offer)}
                    label={figure.label}
                    onApply={() => {
                      clearProblem()
                      setValues((current) => ({ ...current, [figure.key]: offer }))
                    }}
                  />
                )}
              </span>
            </div>
          )
        })}
      </div>
      <div className="bracket-actions">
        <SaveButton
          ref={saveRef}
          state={shown}
          type="submit"
          data-entry-primary=""
          className="button button-primary"
          aria-label={`Save ${label} deductions & credits`}
          aria-disabled={busy || !dirty}
        >
          Save
        </SaveButton>
        <SaveStatus state={shown} />
      </div>
    </form>
  )
}
```

- [ ] **Step 4: Run the card tests to see them pass**

Run: `npx vitest run src/components/taxes/StatusFiguresCard.test.tsx --maxWorkers=2`
Expected: PASS, every test.

- [ ] **Step 5: Lint and type-check**

Run: `npx eslint src/components/taxes/StatusFiguresCard.tsx src/components/taxes/StatusFiguresCard.test.tsx` then `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output from either. If `react-hooks` flags the render-time adjustment, compare it with `BracketsEditor`'s `seenBrackets` block, which is the same shape and passes today. Do not add an eslint-disable.

- [ ] **Step 6: Commit**

```bash
git add src/components/taxes/StatusFiguresCard.tsx src/components/taxes/StatusFiguresCard.test.tsx
git commit -m "feat(filing-ui): deductions & credits card with last year's chip and undoable save"
```

---

## Task 5: Both married tabs on years married at year-end

**Files:**
- Modify: `src/components/taxes/BracketsEditor.tsx` (after `serialize` ~L124-128; the tab set ~L356-363)
- Test: `src/components/taxes/BracketsEditor.test.tsx` (inside `describe('BracketsEditor — filing-status tabs'`)

- [ ] **Step 1: Write the failing tests**

In `src/components/taxes/BracketsEditor.test.tsx` replace:

```tsx
    expect(tab('Single').getAttribute('aria-pressed')).toBe('false')
    expect(tab('Married filing jointly').getAttribute('aria-pressed')).toBe('true')
    expect(tab('Married filing separately')).toBeTruthy()
  })
```

with:

```tsx
    expect(tab('Single').getAttribute('aria-pressed')).toBe('false')
    expect(tab('Married filing jointly').getAttribute('aria-pressed')).toBe('true')
    expect(tab('Married filing separately')).toBeTruthy()
  })

  it('offers both married statuses on a year the household was married at the end of (2026-12-07 spec §10.1)', () => {
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_separate'), married_at_year_end: true }}
        yearStatus="married_separate"
        onSaved={vi.fn()}
      />,
    )
    // Either return can be set up — and compared — before the year is filed under it.
    const group = screen.getByRole('group', { name: 'Tables for status' })
    expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Single',
      'Married filing jointly',
      'Married filing separately (this year’s status)',
    ])
  })

  it('adds no married tab to a year the household was not married at the end of', () => {
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" onSaved={vi.fn()} />)
    const group = screen.getByRole('group', { name: 'Tables for status' })
    expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Single (this year’s status)',
    ])
  })
```

- [ ] **Step 2: Run them to see the first fail**

Run: `npx vitest run src/components/taxes/BracketsEditor.test.tsx --maxWorkers=2`
Expected:
- FAIL: `offers both married statuses…`. Expected `['Single', 'Married filing jointly', 'Married filing separately (this year’s status)']`, received only `Single` and the MFS tab.
- PASS: the second test, which pins today's behaviour, and every older test.

- [ ] **Step 3: Implement the tab set as a module function**

In `src/components/taxes/BracketsEditor.tsx` replace:

```tsx
function serialize(tables: Record<string, RowState[]>): string {
  return JSON.stringify(
    Object.entries(tables).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  )
}
```

with:

```tsx
function serialize(tables: Record<string, RowState[]>): string {
  return JSON.stringify(
    Object.entries(tables).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  )
}

/**
 * The tab set (2026-12-07 spec §10.1): 'single' ALWAYS (the column default, the only status the
 * importer writes and the source every clone copies from), the year's own status (the one the
 * engine walks, even before it has tables), any status that already has rows — so an MFJ table
 * entered ahead of the wedding stays reachable from a year still filed single — and both married
 * statuses whenever the household was married on Dec 31, so either return can be set up (and
 * compared) before the year is filed under it.
 */
function tabsOf(payload: TaxBracketsOut, yearStatus: FilingStatus): FilingStatus[] {
  return FILING_STATUSES.filter(
    (status) =>
      status === 'single' ||
      status === yearStatus ||
      payload.statuses_with_rows.includes(status) ||
      payload.married_at_year_end,
  )
}
```

Replace:

```tsx
  // The tab set: 'single' ALWAYS (the column default, the only status the importer writes and
  // the source every clone copies from), the year's own status (the one the engine walks,
  // even before it has tables), and any status that already has rows — so an MFJ table
  // entered ahead of the wedding stays reachable from a year still filed single.
  const tabs = FILING_STATUSES.filter(
    (status) =>
      status === 'single' || status === yearStatus || payload.statuses_with_rows.includes(status),
  )
```

with:

```tsx
  const tabs = tabsOf(payload, yearStatus)
```

- [ ] **Step 4: Run the editor tests to see them pass**

Run: `npx vitest run src/components/taxes/BracketsEditor.test.tsx --maxWorkers=2`
Expected: PASS, every test.

- [ ] **Step 5: Commit**

```bash
git add src/components/taxes/BracketsEditor.tsx src/components/taxes/BracketsEditor.test.tsx
git commit -m "feat(filing-ui): both married tabs on years married at year-end"
```

---

## Task 6: The card in the editor — single flight, discard gate, payload, clone note

**Files:**
- Modify: `src/components/taxes/BracketsEditor.tsx` (imports ~L33; constants ~L53; tab-state ~L310; dirty ~L365-371; openStatus confirm ~L396-405; badgeFor end ~L528-532; submit's flag filter ~L686-695; JSX after the tab banner ~L833-834; clone paragraph ~L854-860)
- Test: `src/components/taxes/BracketsEditor.test.tsx` (mock factory and imports L1-15, heading test ~L135-145, new describe at the end)

- [ ] **Step 1: Write the failing tests**

In `src/components/taxes/BracketsEditor.test.tsx` replace:

```tsx
import { ApiError } from '../../api/client'
import type { FilingStatus, StatusFigure, TaxBracketsOut } from '../../types/api'
import BracketsEditor from './BracketsEditor'

// JURISDICTIONS, the labels and the status vocabulary stay real (they drive render order and
// wording); only the two writers and the tab reader are stubbed.
vi.mock('../../api/taxes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/taxes')>()),
  fetchTaxBrackets: vi.fn(),
  putTaxBrackets: vi.fn(),
  cloneBrackets: vi.fn(),
}))
import { cloneBrackets, fetchTaxBrackets, putTaxBrackets } from '../../api/taxes'
```

with:

```tsx
import { ApiError } from '../../api/client'
import type { Logged } from '../../api/client'
import type { FilingStatus, StatusFigure, TaxBracketsOut } from '../../types/api'
import { expectInDocumentOrder } from '../../testing/domOrder'
import BracketsEditor from './BracketsEditor'

// JURISDICTIONS, the labels and the status vocabulary stay real (they drive render order and
// wording); only the writers and the tab reader are stubbed.
vi.mock('../../api/taxes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/taxes')>()),
  fetchTaxBrackets: vi.fn(),
  putTaxBrackets: vi.fn(),
  cloneBrackets: vi.fn(),
  // The deductions & credits card's write (2026-12-07 spec §10.2).
  putStatusFigures: vi.fn(),
}))
import { cloneBrackets, fetchTaxBrackets, putStatusFigures, putTaxBrackets } from '../../api/taxes'
```

Replace:

```tsx
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(headings).toEqual([
      'Federal brackets',
```

with:

```tsx
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(headings).toEqual([
      // The tab's deductions & credits head it (2026-12-07 spec §10.2); the six tables follow.
      'Deductions & credits',
      'Federal brackets',
```

Append the new describe at the end of the file. Replace:

```tsx
    for (let i = 0; i < 6; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Add Federal bracket' }))
    expect(stacks()).toEqual([3, 3])
  })
})
```

with:

```tsx
    for (let i = 0; i < 6; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Add Federal bracket' }))
    expect(stacks()).toEqual([3, 3])
  })
})

describe('BracketsEditor — deductions & credits (2026-12-07 spec §10.2)', () => {
  const tab = (name: string) =>
    screen.getByRole('button', { name: new RegExp(`^${name}( \\(this year’s status\\))?$`) }) as HTMLButtonElement
  const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement
  const saveFigures = (status: string) =>
    screen.getByRole('button', { name: `Save ${status} deductions & credits` }) as HTMLButtonElement
  const NOTE_JOINT =
    "Deductions & credits copied from Single — check them: joint figures are normally twice Single's."
  const NOTE_SEPARATE = "Deductions & credits copied from Single — separate returns use Single's figures."

  it('heads every tab with its status’ deductions & credits, above the tables', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    expectInDocumentOrder(
      screen.getByRole('group', { name: 'Tables for status' }),
      screen.getByText('Deductions & credits'),
      screen.getByRole('heading', { level: 3, name: 'Federal brackets' }),
    )
    // The payload's figures as the card shows them: stored, empty with last year's offer, empty.
    expect(box('Standard deduction').value).toBe('$14,600.00')
    expect(box('State standard deduction').value).toBe('')
    expect(screen.getByText("last year's $5,500.00")).toBeTruthy()
    expect(saveFigures('Single')).toBeTruthy()
  })

  it('draws no card for a payload without figures (a server from before them)', () => {
    render(<BracketsEditor brackets={{ ...bracketsFixture(), figures: [] }} onSaved={vi.fn()} />)
    expect(screen.queryByText('Deductions & credits')).toBeNull()
  })

  it('saves through the editor’s single flight: the tabs and the tables wait for it', async () => {
    let settle: (answer: Logged<TaxBracketsOut>) => void = () => {}
    vi.mocked(putStatusFigures).mockReturnValue(
      new Promise<Logged<TaxBracketsOut>>((resolve) => {
        settle = resolve
      }),
    )
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    // A table with work in it, so its Save has something to go quiet ABOUT.
    fireEvent.change(rate('Federal', 1), { target: { value: '11' } })
    expect(save('Federal').getAttribute('aria-disabled')).not.toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Apply suggestion for State standard deduction' }))
    fireEvent.click(saveFigures('Single'))
    expect(vi.mocked(putStatusFigures)).toHaveBeenCalledWith(2024, {
      filing_status: 'single',
      figures: { state_standard_deduction: '5500.0000' },
    })
    // One write at a time across the whole editor: a tab switch would replace the payload the
    // echo is about to land in, and a table save would race it.
    expect(save('Federal').getAttribute('aria-disabled')).toBe('true')
    expect(tab('Married filing jointly').getAttribute('aria-disabled')).toBe('true')

    const echo = bracketsFixture()
    echo.figures[1] = { ...echo.figures[1], value: '5500.0000' }
    settle({ data: echo, batchId: 'b-1' })
    await waitFor(() => expect(save('Federal').getAttribute('aria-disabled')).not.toBe('true'))
    expect(tab('Married filing jointly').getAttribute('aria-disabled')).not.toBe('true')
  })

  it('takes the echo’s figures into the payload, so nothing reads as unsaved, and tells the page', async () => {
    const echo = bracketsFixture()
    echo.figures[1] = { ...echo.figures[1], value: '5500.0000' }
    vi.mocked(putStatusFigures).mockResolvedValue({ data: echo, batchId: 'b-1' })
    const onSaved = vi.fn()
    const onDirtyChange = vi.fn()
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={onSaved} onDirtyChange={onDirtyChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Apply suggestion for State standard deduction' }))
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    fireEvent.click(saveFigures('Single'))
    // The page refreshes what the figures feed — the estimate, the year's chips — through the
    // door a table save uses.
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(echo))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    expect(box('State standard deduction').value).toBe('$5,500.00')
  })

  it('asks before a tab switch would drop typed figures, and names what would go', () => {
    confirmSpy.mockReturnValue(false)
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
      />,
    )
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    fireEvent.click(tab('Married filing jointly'))
    expect(confirmSpy).toHaveBeenLastCalledWith('Discard unsaved Single deductions & credits for 2024?')
    expect(vi.mocked(fetchTaxBrackets)).not.toHaveBeenCalled()
    expect(box('State exemption credits').value).toBe('$150.00')

    fireEvent.change(rate('Federal', 2), { target: { value: '12' } })
    fireEvent.click(tab('Married filing jointly'))
    expect(confirmSpy).toHaveBeenLastCalledWith(
      'Discard unsaved Single deductions & credits and bracket changes for 2024?',
    )
  })

  it('an accepted switch drops the typed figures and stops reporting them', async () => {
    // The pressed status answers with rows of its own — as it must have, to be offered as a tab.
    // (The file's default reader answers ['single'], and a status without rows on a year that is
    // neither its own nor married at year-end leaves the tab set once loaded.)
    vi.mocked(fetchTaxBrackets).mockResolvedValue(statusFixture('married_joint', ['single', 'married_joint']))
    const onDirtyChange = vi.fn()
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        onSaved={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    )
    fireEvent.change(box('State exemption credits'), { target: { value: '150' } })
    // Typed figures are unsaved work to the page too: its year-switch confirm asks about them.
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    fireEvent.click(tab('Married filing jointly'))
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-pressed')).toBe('true'))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
    expect(box('State exemption credits').value).toBe('')
    expect(saveFigures('Married filing jointly')).toBeTruthy()
  })

  it('copies the figures with a clone, says what it did, and retires the note on their own save', async () => {
    const cloned = statusFixture('married_joint', ['single', 'married_joint'])
    vi.mocked(cloneBrackets).mockResolvedValue({
      ...cloned,
      review_flags: {
        verbatim_ok: ['social_security', 'disability'],
        review: ['federal', 'state', 'capital_gains', 'medicare'],
        figures: 'review',
      },
    })
    vi.mocked(putTaxBrackets).mockResolvedValue(cloned)
    vi.mocked(putStatusFigures).mockResolvedValue({
      data: {
        ...cloned,
        figures: cloned.figures.map((figure) =>
          figure.key === 'standard_deduction' ? { ...figure, value: '29200.0000' } : figure,
        ),
      },
      batchId: null,
    })
    render(
      <BracketsEditor
        brackets={{
          ...statusFixture('married_joint'),
          jurisdictions: EMPTY_TABLES,
          // An untouched status: no tables, and no figures of its own either.
          figures: figuresFixture().map((figure) => ({ ...figure, value: null })),
        }}
        yearStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    expect(screen.getByText(/deductions & credits come across too/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    expect(await screen.findByText(NOTE_JOINT)).toBeTruthy()
    // Single's figures landed in the boxes nobody had typed in.
    expect(box('Standard deduction').value).toBe('$14,600.00')

    // A table's save answers that table's badge — not the figures'.
    fireEvent.change(rate('Federal', 1), { target: { value: '11' } })
    fireEvent.click(save('Federal'))
    await waitFor(() => expect(screen.getAllByText('review thresholds')).toHaveLength(3))
    expect(screen.getByText(NOTE_JOINT)).toBeTruthy()

    // Saving the figures is their review.
    fireEvent.change(box('Standard deduction'), { target: { value: '29200' } })
    fireEvent.click(saveFigures('Married filing jointly'))
    await waitFor(() => expect(screen.queryByText(NOTE_JOINT)).toBeNull())
    expect(vi.mocked(putStatusFigures)).toHaveBeenCalledWith(2024, {
      filing_status: 'married_joint',
      figures: { standard_deduction: '29200' },
    })
  })

  it('clears the clone’s figures note with the badges when another tab is opened', async () => {
    vi.mocked(cloneBrackets).mockResolvedValue({
      ...statusFixture('married_separate', ['single', 'married_separate']),
      review_flags: { verbatim_ok: [], review: ['federal'], figures: 'verbatim_ok' },
    })
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_separate'), jurisdictions: EMPTY_TABLES }}
        yearStatus="married_separate"
        onSaved={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Clone from 2024 single tables' }))
    expect(await screen.findByText(NOTE_SEPARATE)).toBeTruthy()
    await waitFor(() => expect(tab('Single').getAttribute('aria-disabled')).not.toBe('true'))
    fireEvent.click(tab('Single'))
    await waitFor(() => expect(tab('Single').getAttribute('aria-pressed')).toBe('true'))
    expect(screen.queryByText(NOTE_SEPARATE)).toBeNull()
  })
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/components/taxes/BracketsEditor.test.tsx --maxWorkers=2`
Expected:
- FAIL: `renders the six jurisdictions in JURISDICTIONS order…`, because `'Deductions & credits'` is missing from the headings.
- FAIL: every new test except `draws no card for a payload without figures`, which passes before and after. They fail with `Unable to find an element with the text: Deductions & credits`, or no `Save … deductions & credits` button, or no `Apply suggestion for State standard deduction` button.

- [ ] **Step 3: Wire the card into `src/components/taxes/BracketsEditor.tsx`**

Replace:

```tsx
import BracketForm from './BracketForm'
```

with:

```tsx
import BracketForm from './BracketForm'
import StatusFiguresCard from './StatusFiguresCard'
```

Replace:

```tsx
const STACK_GAP = 16
```

with:

```tsx
const STACK_GAP = 16

// The key the deductions & credits card's save holds the editor's single flight under. Never a
// table's: a table key is a jurisdiction name, or one with ":<person id>" after it.
const FIGURES_SAVE_KEY = ':figures'
```

Replace:

```tsx
  const [tabError, setTabError] = useState<string | null>(null)
  const confirm = useConfirm()
```

with:

```tsx
  const [tabError, setTabError] = useState<string | null>(null)
  // The deductions & credits card's own unsaved work, as it reports it: one half of `unsaved`.
  const [figuresDirty, setFiguresDirty] = useState(false)
  const confirm = useConfirm()
```

Replace:

```tsx
  const dirty = serialize(tables) !== serialize(tablesOf(payload))
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
```

with:

```tsx
  const dirty = serialize(tables) !== serialize(tablesOf(payload))
  // The page's discard gate asks about BOTH halves of a tab: the tables, and the deductions &
  // credits card's typed-but-unsaved figures (2026-12-07 spec §10.2). The draft below stays the
  // tables' alone — the card's three boxes keep no draft.
  const unsaved = dirty || figuresDirty
  useEffect(() => {
    onDirtyChange?.(unsaved)
  }, [unsaved, onDirtyChange])
```

Replace:

```tsx
    if (status === activeStatus || tabBusy || saving !== null) return
    if (dirty) {
      if (!await confirm({
        anchor,
        title: `Discard unsaved ${FILING_STATUS_LABELS[activeStatus]} bracket changes for ${brackets.year}?`,
        body: 'The tables on this tab will be replaced by the stored values.',
        confirmLabel: 'Discard changes',
        tone: 'default',
      })) return
```

with:

```tsx
    if (status === activeStatus || tabBusy || saving !== null) return
    if (dirty || figuresDirty) {
      // Named by what would be lost: the tables, the card's figures, or both (spec §10.2).
      const lost =
        dirty && figuresDirty
          ? 'deductions & credits and bracket changes'
          : figuresDirty
            ? 'deductions & credits'
            : 'bracket changes'
      if (!await confirm({
        anchor,
        title: `Discard unsaved ${FILING_STATUS_LABELS[activeStatus]} ${lost} for ${brackets.year}?`,
        body: figuresDirty
          ? 'Everything on this tab will be replaced by the stored values.'
          : 'The tables on this tab will be replaced by the stored values.',
        confirmLabel: 'Discard changes',
        tone: 'default',
      })) return
```

Replace:

```tsx
    if (reviewFlags.verbatim_ok.includes(name)) {
      return <span className="badge">copied verbatim — usually correct</span>
    }
    return null
  }
```

with:

```tsx
    if (reviewFlags.verbatim_ok.includes(name)) {
      return <span className="badge">copied verbatim — usually correct</span>
    }
    return null
  }

  // A figures save — or the payload its Undo re-read — landed (2026-12-07 spec §10.2). Only THAT
  // status' figures move, and only while it is the tab on screen: an Undo pressed after a tab
  // switch belongs to a card that has gone. The tables' dirty baseline is the table saves'
  // business, so the rest of the payload stays. A save of the figures answers the clone's note
  // about them, and the page refreshes what the figures feed (the estimate, the year's chips)
  // through the door a table save uses.
  const adoptFigures = (echo: TaxBracketsOut) => {
    setPayload((current) =>
      current.year === echo.year && current.filing_status === echo.filing_status
        ? { ...current, figures: echo.figures }
        : current,
    )
    if (latest.current.activeStatus === echo.filing_status) {
      setReviewFlags((current) => (current?.figures ? { ...current, figures: null } : current))
    }
    onSaved(echo)
  }
```

Replace:

```tsx
          setReviewFlags((current) =>
            current === null
              ? null
              : {
                  verbatim_ok: current.verbatim_ok.filter((j) => j !== name),
                  review: current.review.filter((j) => j !== name),
                },
          )
```

with:

```tsx
          setReviewFlags((current) =>
            current === null
              ? null
              : {
                  // The figures' note is the card's to retire, by a save of the figures.
                  ...current,
                  verbatim_ok: current.verbatim_ok.filter((j) => j !== name),
                  review: current.review.filter((j) => j !== name),
                },
          )
```

Replace:

```tsx
      <FeedBanner error={tabError} />
      {/* Advisory, never an error: nothing failed — work was preserved (the wizard's note). */}
```

with:

```tsx
      <FeedBanner error={tabError} />
      {/* The status' deductions & credits (2026-12-07 spec §10.2), at the top of every tab: the
          three published figures that move with filing status, saved on their own and undoable.
          Keyed by the tab, so a switch starts the card afresh from that status' payload. The
          server always sends the three; an empty list (a server from before them) draws no card. */}
      {(payload.figures ?? []).length > 0 && (
        <StatusFiguresCard
          key={activeStatus}
          year={brackets.year}
          status={activeStatus}
          figures={payload.figures}
          cloneFlag={reviewFlags?.figures ?? null}
          busy={saving !== null || tabBusy}
          onSavingChange={(on) => setSaving(on ? { key: FIGURES_SAVE_KEY, removing: false } : null)}
          onDirtyChange={setFiguresDirty}
          onSaved={adoptFigures}
        />
      )}
      {/* Advisory, never an error: nothing failed — work was preserved (the wizard's note). */}
```

Replace:

```tsx
            No {FILING_STATUS_LABELS[activeStatus]} tables for {brackets.year} yet. Copying
            this year&apos;s single-filer tables gives every jurisdiction the right shape —
            Social Security and Disability are per-person parameters and come across correct,
            including any per-person tables, while the thresholds that move with filing status
            are then edited below.
          </p>
```

with:

```tsx
            No {FILING_STATUS_LABELS[activeStatus]} tables for {brackets.year} yet. Copying
            this year&apos;s single-filer tables gives every jurisdiction the right shape —
            Social Security and Disability are per-person parameters and come across correct,
            including any per-person tables, while the thresholds that move with filing status
            are then edited below. Single&apos;s deductions &amp; credits come across too when
            this status has none of its own.
          </p>
```

- [ ] **Step 4: Run the editor tests to see them pass**

Run: `npx vitest run src/components/taxes/BracketsEditor.test.tsx src/components/taxes/StatusFiguresCard.test.tsx --maxWorkers=2`
Expected: PASS, every test.

- [ ] **Step 5: Run the page tests (the editor renders there with `figures: []`)**

Run: `npx vitest run src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx --maxWorkers=2`
Expected: PASS. No card is drawn for the page fixtures, and `onDirtyChange` still reports the tables.

- [ ] **Step 6: Lint and type-check**

Run: `npx eslint src/components/taxes/BracketsEditor.tsx src/components/taxes/BracketsEditor.test.tsx` then `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output from either.

- [ ] **Step 7: Commit**

```bash
git add src/components/taxes/BracketsEditor.tsx src/components/taxes/BracketsEditor.test.tsx
git commit -m "feat(filing-ui): deductions & credits card at the top of every tax tables tab"
```

---

## Task 7: `initialStatus` — open the tab a link asks for

**Files:**
- Modify: `src/components/taxes/BracketsEditor.tsx` (react import L1; after `tabsOf`; props ~L256-271; state ~L276-277 and ~L308-309; openStatus ~L390-445; a new effect after openStatus)
- Test: `src/components/taxes/BracketsEditor.test.tsx` (new describe before the Task 6 one)

- [ ] **Step 1: Write the failing tests**

In `src/components/taxes/BracketsEditor.test.tsx` replace:

```tsx
describe('BracketsEditor — deductions & credits (2026-12-07 spec §10.2)', () => {
```

with:

```tsx
describe('BracketsEditor — the tab a link asks for (initialStatus)', () => {
  const tab = (name: string) =>
    screen.getByRole('button', { name: new RegExp(`^${name}( \\(this year’s status\\))?$`) }) as HTMLButtonElement

  it('opens the requested tab first, through the load a tab press uses', async () => {
    vi.mocked(fetchTaxBrackets).mockResolvedValue({
      ...statusFixture('married_separate', ['single', 'married_joint']),
      married_at_year_end: true,
      jurisdictions: EMPTY_TABLES,
    })
    render(
      <BracketsEditor
        brackets={{ ...statusFixture('married_joint', ['single', 'married_joint']), married_at_year_end: true }}
        yearStatus="married_joint"
        initialStatus="married_separate"
        onSaved={vi.fn()}
      />,
    )
    // Asked for at mount; until it lands the tabs wait, the requested one wearing the progress.
    expect(vi.mocked(fetchTaxBrackets)).toHaveBeenCalledWith(2024, 'married_separate')
    expect(tab('Married filing separately').getAttribute('aria-busy')).toBe('true')
    expect(tab('Single').getAttribute('aria-disabled')).toBe('true')
    await waitFor(() => expect(tab('Married filing separately').getAttribute('aria-pressed')).toBe('true'))
    // That status' tables and figures are the ones on screen now.
    expect(screen.getByRole('button', { name: 'Clone from 2024 single tables' })).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Save Married filing separately deductions & credits' }),
    ).toBeTruthy()
  })

  it('stays put, with no request, when the tab asked for is the one on screen', () => {
    render(<BracketsEditor brackets={bracketsFixture()} yearStatus="single" initialStatus="single" onSaved={vi.fn()} />)
    expect(vi.mocked(fetchTaxBrackets)).not.toHaveBeenCalled()
    expect(tab('Single').getAttribute('aria-pressed')).toBe('true')
  })

  it('ignores a status this year shows no tab for', () => {
    render(
      <BracketsEditor brackets={bracketsFixture()} yearStatus="single" initialStatus="married_joint" onSaved={vi.fn()} />,
    )
    expect(vi.mocked(fetchTaxBrackets)).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /^Married filing jointly/ })).toBeNull()
    expect(tab('Single').getAttribute('aria-disabled')).not.toBe('true')
  })

  it('keeps the payload’s tab, with the reason, when the requested one fails to load', async () => {
    vi.mocked(fetchTaxBrackets).mockRejectedValue(new ApiError('brackets unavailable', 503))
    render(
      <BracketsEditor
        brackets={statusFixture('single', ['single', 'married_joint'])}
        yearStatus="single"
        initialStatus="married_joint"
        onSaved={vi.fn()}
      />,
    )
    expect(await screen.findByText('brackets unavailable')).toBeTruthy()
    expect(tab('Single').getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(tab('Married filing jointly').getAttribute('aria-disabled')).not.toBe('true'))
  })
})

describe('BracketsEditor — deductions & credits (2026-12-07 spec §10.2)', () => {
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/components/taxes/BracketsEditor.test.tsx --maxWorkers=2`
Expected:
- FAIL: `opens the requested tab first…` (`fetchTaxBrackets` was not called) and `keeps the payload’s tab…` (no `brackets unavailable` text). The prop is still unknown, and vitest does not type-check.
- PASS: the two "stays put" / "ignores" tests (pins) and every other test.

- [ ] **Step 3: Implement**

In `src/components/taxes/BracketsEditor.tsx` replace:

```tsx
import { useEffect, useRef, useState } from 'react'
```

with:

```tsx
import { useCallback, useEffect, useRef, useState } from 'react'
```

Replace:

```tsx
      payload.statuses_with_rows.includes(status) ||
      payload.married_at_year_end,
  )
}
```

with:

```tsx
      payload.statuses_with_rows.includes(status) ||
      payload.married_at_year_end,
  )
}

// A tab load's failure, for the banner: the server's sentence when it gave one.
function tabLoadError(status: FilingStatus, err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : `Failed to load the ${FILING_STATUS_LABELS[status]} bracket tables`
}
```

Replace:

```tsx
export default function BracketsEditor({
  brackets,
  yearStatus = brackets.filing_status,
  onSaved,
  onDirtyChange,
}: {
  brackets: TaxBracketsOut
  /**
   * The YEAR's own status: always a tab, even before it has a single row. Defaults to the
   * payload's status, which IS the year's on every page load — the page passes it explicitly
   * so the tab survives the render in which the row has flipped but the payload has not.
   */
  yearStatus?: FilingStatus
  onSaved: (updated: TaxBracketsOut) => void
```

with:

```tsx
export default function BracketsEditor({
  brackets,
  yearStatus = brackets.filing_status,
  initialStatus,
  onSaved,
  onDirtyChange,
}: {
  brackets: TaxBracketsOut
  /**
   * The YEAR's own status: always a tab, even before it has a single row. Defaults to the
   * payload's status, which IS the year's on every page load — the page passes it explicitly
   * so the tab survives the render in which the row has flipped but the payload has not.
   */
  yearStatus?: FilingStatus
  /**
   * The tab to open first (`?section=tables&status=…`, 2026-12-07 filing-status spec), when it is
   * one this year shows and not the payload's own. Read ONCE, at mount, like `brackets` itself: a
   * page that wants a later value honoured remounts the editor.
   */
  initialStatus?: FilingStatus
  onSaved: (updated: TaxBracketsOut) => void
```

Replace:

```tsx
  const [activeStatus, setActiveStatus] = useState<FilingStatus>(brackets.filing_status)
  const [payload, setPayload] = useState<TaxBracketsOut>(brackets)
```

with:

```tsx
  const [activeStatus, setActiveStatus] = useState<FilingStatus>(brackets.filing_status)
  const [payload, setPayload] = useState<TaxBracketsOut>(brackets)
  // The tab a link asked for, when it is not the one the payload already is and the year shows it:
  // loaded once, at mount (the effect after openStatus), through the same adoption a press uses.
  // Until it lands the tabs wait, exactly as they do for a press.
  const [initialTab] = useState<FilingStatus | null>(() =>
    initialStatus !== undefined &&
    initialStatus !== brackets.filing_status &&
    tabsOf(brackets, yearStatus).includes(initialStatus)
      ? initialStatus
      : null,
  )
```

Replace:

```tsx
  const [tabBusy, setTabBusy] = useState(false)
  const [tabAction, setTabAction] = useState<FilingStatus | 'clone' | null>(null)
```

with:

```tsx
  const [tabBusy, setTabBusy] = useState(initialTab !== null)
  const [tabAction, setTabAction] = useState<FilingStatus | 'clone' | null>(initialTab)
```

Replace:

```tsx
  // Switching tabs replaces every table on screen, so it asks the same question the page's
```

with:

```tsx
  // A loaded tab becomes the tab on screen — a press's load and the mount's requested one alike:
  // that status' draft comes back on the same terms as a mount's (§W9). Setters only, so it is
  // stable and the mount effect below can name it.
  const adoptTab = useCallback((status: FilingStatus, next: TaxBracketsOut) => {
    const resumed = resumeDraft(
      bracketsDraftKey(next.year, status),
      tablesOf(next),
      isTables,
      sameRecord,
    )
    setActiveStatus(status)
    setPayload(next)
    setTables(resumed.kind === 'restored' ? resumed.edited : tablesOf(next))
    setDraftNote(resumed.kind === 'none' ? null : { status, kind: resumed.kind })
  }, [])

  // Switching tabs replaces every table on screen, so it asks the same question the page's
```

Replace:

```tsx
    fetchTaxBrackets(brackets.year, status)
      .then((next) => {
        if (seq !== tabSeqRef.current) return
        // A tab load is a load: that status' draft comes back on the same terms as a mount's.
        const resumed = resumeDraft(
          bracketsDraftKey(brackets.year, status),
          tablesOf(next),
          isTables,
          sameRecord,
        )
        setActiveStatus(status)
        setPayload(next)
        setTables(resumed.kind === 'restored' ? resumed.edited : tablesOf(next))
        setDraftNote(resumed.kind === 'none' ? null : { status, kind: resumed.kind })
      })
      .catch((err: unknown) => {
        if (seq !== tabSeqRef.current) return
        setTabError(
          err instanceof ApiError
            ? err.message
            : `Failed to load the ${FILING_STATUS_LABELS[status]} bracket tables`,
        )
      })
```

with:

```tsx
    fetchTaxBrackets(brackets.year, status)
      .then((next) => {
        if (seq === tabSeqRef.current) adoptTab(status, next)
      })
      .catch((err: unknown) => {
        if (seq === tabSeqRef.current) setTabError(tabLoadError(status, err))
      })
```

Replace:

```tsx
      .finally(() => {
        if (seq === tabSeqRef.current) setTabBusy(false)
      })
  }

  // A status tab with no rows at all. Six empty tables are not an editing surface — they are
```

with:

```tsx
      .finally(() => {
        if (seq === tabSeqRef.current) setTabBusy(false)
      })
  }

  // The requested tab's load (initialTab). The flight was opened by the state's initial values, so
  // the effect only sends the request; every write waits for the answer, as a press's does, and
  // the shared sequence lets a StrictMode double mount keep only the newer answer.
  useEffect(() => {
    if (initialTab === null) return
    const seq = ++tabSeqRef.current
    fetchTaxBrackets(brackets.year, initialTab)
      .then((next) => {
        if (seq === tabSeqRef.current) adoptTab(initialTab, next)
      })
      .catch((err: unknown) => {
        if (seq === tabSeqRef.current) setTabError(tabLoadError(initialTab, err))
      })
      .finally(() => {
        if (seq === tabSeqRef.current) setTabBusy(false)
      })
  }, [initialTab, brackets.year, adoptTab])

  // A status tab with no rows at all. Six empty tables are not an editing surface — they are
```

- [ ] **Step 4: Run the editor tests to see them pass**

Run: `npx vitest run src/components/taxes/BracketsEditor.test.tsx --maxWorkers=2`
Expected: PASS, every test. The older tab tests now exercise `adoptTab` and `tabLoadError` through `openStatus`.

- [ ] **Step 5: Lint and type-check**

Run: `npx eslint src/components/taxes/BracketsEditor.tsx src/components/taxes/BracketsEditor.test.tsx` then `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output from either. The effect sets state only in promise callbacks, which `set-state-in-effect` allows. `adoptTab` is stable, so `exhaustive-deps` is satisfied without a disable.

- [ ] **Step 6: Commit**

```bash
git add src/components/taxes/BracketsEditor.tsx src/components/taxes/BracketsEditor.test.tsx
git commit -m "feat(filing-ui): tax tables open the status tab a link asks for"
```

---

## Task 8: FilingStatusMenu — statuses the year cannot use

**Files:**
- Modify: `src/components/taxes/FilingStatusMenu.tsx` (react import L1; load ~L103-106; ids ~L89-90; derived values ~L129-131; InfoHint L152; fieldset ~L160-176; live region ~L179-181; Change button ~L194-197)
- Modify: `src/components/taxes/taxes.css` (after `.filing-status-option`, ~L890-895)
- Test: `src/components/taxes/FilingStatusMenu.test.tsx`

- [ ] **Step 1: Write the failing tests**

Append to `src/components/taxes/FilingStatusMenu.test.tsx` — replace:

```tsx
    const change = within(dialog()).getByRole('button', { name: 'Change to Single' }) as HTMLButtonElement
    expect(change.getAttribute('aria-disabled') === 'true').toBe(true)
  })
})
```

with:

```tsx
    const change = within(dialog()).getByRole('button', { name: 'Change to Single' }) as HTMLButtonElement
    expect(change.getAttribute('aria-disabled') === 'true').toBe(true)
  })
})

// 2024 for a household married on Dec 31 of it (2026-12-07 spec §5): the server refuses Single, in
// its own words. The date is invented.
const SINGLE_REFUSED =
  "Single isn't available for 2024: you were married on Dec 31 (marriage date March 3, 2024)."

function marriedOptions(current: FilingStatus): TaxStatusOptions {
  const rules = optionsFor(current, false)
  return {
    ...rules,
    married_at_year_end: true,
    married_basis: 'marriage_date',
    options: rules.options.map((option) =>
      option.status === 'single'
        ? { ...option, available: false, unavailable_reason: SINGLE_REFUSED }
        : { ...option, available: true, unavailable_reason: null },
    ),
  }
}

describe('FilingStatusMenu — statuses the year cannot use (2026-12-07 spec §5)', () => {
  const settled = () => waitFor(() => expect(dialog().textContent).not.toMatch(/Reading what/))

  it('renders a refused status as a disabled radio with the server’s reason under it', async () => {
    vi.mocked(fetchStatusOptions).mockResolvedValue(marriedOptions('married_joint'))
    mount('married_joint')
    fireEvent.click(trigger())
    await settled()
    const single = radio(/^Single/)
    expect(single.disabled).toBe(true)
    // The reason sits under the option, and is the radio's description for a reader.
    const reason = document.getElementById(single.getAttribute('aria-describedby') ?? '')
    expect(reason?.textContent).toBe(SINGLE_REFUSED)
    expect(within(dialog()).getByText(SINGLE_REFUSED)).toBe(reason)
    expect(radio(/^Married filing jointly/).disabled).toBe(false)
    expect(radio(/^Married filing separately/).disabled).toBe(false)
    // The year's own status is usable, so there is nothing to warn about.
    expect(dialog().querySelector('.filing-status-warning')).toBeNull()
  })

  it('warns when the year’s own status is one it cannot use, and still lets it change', async () => {
    vi.mocked(fetchStatusOptions).mockResolvedValue(marriedOptions('single'))
    const { onChange } = mount('single')
    fireEvent.click(trigger())
    await settled()
    // Announced as it arrives: the warning lives in the dialog's polite live region.
    const warning = dialog().querySelector('[aria-live="polite"] > .filing-status-warning')
    expect(warning?.textContent).toBe(SINGLE_REFUSED)
    // Stored before the marriage date was entered: the radio stays reachable — the caret is on
    // it — and the warning is what describes it.
    const single = radio(/^Single/)
    expect(single.disabled).toBe(false)
    expect(single.checked).toBe(true)
    expect(single.getAttribute('aria-describedby')).toBe(warning?.id)
    fireEvent.click(radio(/^Married filing jointly/))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Change to Married filing jointly' }))
    expect(onChange).toHaveBeenCalledWith('married_joint', expect.any(HTMLButtonElement))
  })

  it('drops a choice the arriving rules refuse, back to the year’s own status', async () => {
    let answer: (rules: TaxStatusOptions) => void = () => {}
    vi.mocked(fetchStatusOptions).mockReturnValue(
      new Promise<TaxStatusOptions>((resolve) => {
        answer = resolve
      }),
    )
    mount('married_joint')
    fireEvent.click(trigger())
    // Chosen while the rules were still on their way.
    fireEvent.click(radio(/^Single/))
    expect(radio(/^Single/).checked).toBe(true)
    answer(marriedOptions('married_joint'))
    await settled()
    // A disabled radio is never the checked one, and the PATCH would only 422.
    expect(radio(/^Single/).checked).toBe(false)
    expect(radio(/^Married filing jointly/).checked).toBe(true)
    const change = within(dialog()).getByRole('button', { name: 'Change to…' })
    expect(change.getAttribute('aria-disabled')).toBe('true')
  })

  it('treats an older payload without the rule as every status available', async () => {
    mount('married_joint')
    fireEvent.click(trigger())
    await settled()
    for (const name of [/^Single/, /^Married filing jointly/, /^Married filing separately/]) {
      expect(radio(name).disabled).toBe(false)
      expect(radio(name).getAttribute('aria-describedby')).toBeNull()
    }
    expect(dialog().querySelector('.filing-status-reason, .filing-status-warning')).toBeNull()
  })
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/components/taxes/FilingStatusMenu.test.tsx --maxWorkers=2`
Expected:
- FAIL: the first three new tests (`expected false to be true` on `single.disabled`, a null warning, Single still checked).
- PASS: `treats an older payload without the rule…` (today's behaviour, pinned) and every older test.

- [ ] **Step 3: Implement in `src/components/taxes/FilingStatusMenu.tsx`**

Replace:

```tsx
import { useCallback, useEffect, useId, useRef, useState } from 'react'
```

with:

```tsx
import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'
```

Replace:

```tsx
  const nowId = useId()
  const radioName = useId()
```

with:

```tsx
  const nowId = useId()
  const radioName = useId()
  const warningId = useId()
```

Replace:

```tsx
    fetchStatusOptions(year)
      .then((answer) => {
        if (seq === seqRef.current) setOptions(answer)
      })
```

with:

```tsx
    fetchStatusOptions(year)
      .then((answer) => {
        if (seq !== seqRef.current) return
        setOptions(answer)
        // A choice made while the rules were loading that the server now refuses (2026-12-07
        // spec §5) falls back to the year's own status: a disabled radio is never the checked one.
        setSelected((current) =>
          current !== status &&
          answer.options.find((option) => option.status === current)?.available === false
            ? status
            : current,
        )
      })
```

Replace:

```tsx
  const label = FILING_STATUS_LABELS[status]
  const chosen = selected !== status
  const lines = chosen ? consequences(year, status, selected, options) : []
```

with:

```tsx
  const label = FILING_STATUS_LABELS[status]
  const chosen = selected !== status
  // Which statuses the year may use (2026-12-07 spec §5), in the server's words. `available` is
  // absent before the rules load and on a payload from before the rule — and absent means
  // available, so such a dialog behaves exactly as it always did.
  const optionFor = (candidate: FilingStatus) =>
    options?.options.find((option) => option.status === candidate)
  const refused = (candidate: FilingStatus) => optionFor(candidate)?.available === false
  // The year's OWN status may be one it cannot use — stored before the marriage date was entered
  // or moved. Its radio stays enabled (the caret lands on it) and its reason is a warning line.
  const currentReason = refused(status) ? (optionFor(status)?.unavailable_reason ?? null) : null
  const lines = chosen && !refused(selected) ? consequences(year, status, selected, options) : []
```

Replace:

```tsx
      <InfoHint text="Which bracket tables the engine walks for this year, and whether the per-person inputs in the Inputs view split into two columns. Every year starts as Single." />
```

with:

```tsx
      <InfoHint text="Which bracket tables the engine walks for this year, and whose inputs count on its return. A year you add starts as Married filing jointly when your marriage date (Settings → Household) is on or before its Dec 31, and as Single otherwise." />
```

Replace:

```tsx
            {FILING_STATUSES.map((candidate) => (
              <label key={candidate} className="filing-status-option">
                <input
                  ref={candidate === status ? checkedRef : undefined}
                  type="radio"
                  name={radioName}
                  value={candidate}
                  checked={selected === candidate}
                  onChange={() => setSelected(candidate)}
                />
                {FILING_STATUS_LABELS[candidate]}
                {candidate === status ? ' (current)' : ''}
              </label>
            ))}
```

with:

```tsx
            {FILING_STATUSES.map((candidate) => {
              const isCurrent = candidate === status
              // A status the year cannot use is a disabled radio with the server's reason under it
              // (2026-12-07 spec §5), tied to it for a reader by aria-describedby. Never the year's
              // own status: that one stays reachable, described by the warning line below.
              const blocked = !isCurrent && refused(candidate)
              const reason = blocked ? (optionFor(candidate)?.unavailable_reason ?? null) : null
              const reasonId = `${radioName}-${candidate}-reason`
              const describedBy =
                reason !== null ? reasonId : isCurrent && currentReason !== null ? warningId : undefined
              return (
                <Fragment key={candidate}>
                  <label className={blocked ? 'filing-status-option is-unavailable' : 'filing-status-option'}>
                    <input
                      ref={isCurrent ? checkedRef : undefined}
                      type="radio"
                      name={radioName}
                      value={candidate}
                      checked={selected === candidate}
                      disabled={blocked}
                      aria-describedby={describedBy}
                      onChange={() => setSelected(candidate)}
                    />
                    {FILING_STATUS_LABELS[candidate]}
                    {isCurrent ? ' (current)' : ''}
                  </label>
                  {reason !== null && (
                    <span id={reasonId} className="filing-status-reason">
                      {reason}
                    </span>
                  )}
                </Fragment>
              )
            })}
```

Replace:

```tsx
          {/* A live region that is always there, so a reader hears what a status would mean
              the moment it is chosen (review nit) — the list inside it comes and goes. */}
          <div aria-live="polite">
            {lines.length > 0 && (
```

with:

```tsx
          {/* A live region that is always there, so a reader hears what a status would mean
              the moment it is chosen (review nit) — the list inside it comes and goes — and the
              warning about the year's own status the moment the rules arrive. */}
          <div aria-live="polite">
            {currentReason !== null && (
              <p id={warningId} className="filing-status-warning">
                {currentReason}
              </p>
            )}
            {lines.length > 0 && (
```

Replace:

```tsx
              // Not while the rules are still being read — the point of the dialog is that the
              // change is made with its consequences on screen — and not while the page is busy.
              busy={saving}
              inert={!chosen || loading || disabled}
```

with:

```tsx
              // Not while the rules are still being read — the point of the dialog is that the
              // change is made with its consequences on screen — not while the page is busy, and
              // never onto a status the server says the year cannot use (its PATCH would 422).
              busy={saving}
              inert={!chosen || loading || disabled || refused(selected)}
```

- [ ] **Step 4: Add the three rules to `src/components/taxes/taxes.css`**

Replace:

```css
.filing-status-option {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  cursor: pointer;
}
```

with:

```css
.filing-status-option {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  cursor: pointer;
}

/* A status the year cannot use (2026-12-07 spec §5): its radio is disabled, so the row goes muted
   and stops promising a click. */
.filing-status-option.is-unavailable {
  color: var(--muted);
  cursor: not-allowed;
}

/* The server's reason under a disabled status, set in from the radio so it reads as that option's
   fine print rather than as another option. */
.filing-status-reason {
  margin: -0.15rem 0 0.15rem 1.45rem;
  color: var(--muted);
  font-size: 0.78rem;
  line-height: 1.4;
}

/* The year's OWN status is one it cannot use (stored before the marriage date was entered or
   moved): the page's MFS-caveat recipe (TaxesPage.css .filing-status-caveat), in the text colour
   because it is the dialog's one warning. Copied, not imported — a component never depends on the
   page sheet. */
.filing-status-warning {
  margin: 0.75rem 0 0;
  padding: 0.6rem 0.75rem;
  border: 1px solid var(--border);
  border-left: 3px solid var(--warn);
  border-radius: 6px;
  color: var(--text);
  font-size: 0.82rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
```

- [ ] **Step 5: Run the menu tests, the CSS pins and the page tests**

Run: `npx vitest run src/components/taxes/FilingStatusMenu.test.tsx src/components/taxes/taxesCss.test.ts src/components/tileRowCss.test.ts src/pages/TaxesPage.test.tsx --maxWorkers=2`
Expected: PASS, every test. The page's option fixtures carry no `available`, so its dialog flows are unchanged. The hint's four-word name ("About Which bracket tables the…") is also unchanged.

- [ ] **Step 6: Lint and type-check**

Run: `npx eslint src/components/taxes/FilingStatusMenu.tsx src/components/taxes/FilingStatusMenu.test.tsx` then `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output from either.

- [ ] **Step 7: Commit**

```bash
git add src/components/taxes/FilingStatusMenu.tsx src/components/taxes/FilingStatusMenu.test.tsx src/components/taxes/taxes.css
git commit -m "feat(filing-ui): unavailable filing statuses in the status dialog"
```

---

## Task 9: Final verification

**Files:** none changed, unless a check below fails. Then fix it in the task's own files and commit the fix separately.

- [ ] **Step 1: The taxes component and api test files**

Run: `npx vitest run src/components/taxes src/api --maxWorkers=2`
Expected: PASS, every file.

- [ ] **Step 2: The page tests this lane touched or affects**

Run: `npx vitest run src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx --maxWorkers=2`
Expected: PASS.

- [ ] **Step 3: Both type-checks (never `tsc -b`)**

Run: `npx tsc -p tsconfig.app.json --noEmit` then `npx tsc -p tsconfig.node.json --noEmit`
Expected: no output, exit 0, from both.

- [ ] **Step 4: eslint on every changed file**

Run:

```bash
npx eslint src/types/api.ts src/api/taxes.ts src/api/taxes.test.ts src/api/loggedClients.test.ts src/components/taxes/SuggestionChip.tsx src/components/taxes/SuggestionChip.test.tsx src/components/taxes/StatusFiguresCard.tsx src/components/taxes/StatusFiguresCard.test.tsx src/components/taxes/BracketsEditor.tsx src/components/taxes/BracketsEditor.test.tsx src/components/taxes/InputsForm.tsx src/components/taxes/InputsForm.test.tsx src/components/taxes/FilingStatusMenu.tsx src/components/taxes/FilingStatusMenu.test.tsx src/components/taxes/MarginalPanel.test.tsx src/components/taxes/taxScenario.test.ts src/pages/TaxesPage.test.tsx src/pages/TaxesPage.sandboxLink.test.tsx
```

Expected: no output (no errors, no new warnings).

- [ ] **Step 5: The whole suite**

Run: `npx vitest run --maxWorkers=2`
Expected: every test file passes. The dry run of this plan on `main @ b0324715` passed all 342 files (5,197 tests). If a file outside this lane's list fails, run it alone; if it fails the same way on the lane's base commit, report it as pre-existing instead of fixing it here.

- [ ] **Step 6: Confirm the tree**

Run: `git status --short` then `git log --oneline -9`
Expected: a clean tree and the eight lane commits from Tasks 1-8 on top of the lane's base.

---

## Self-review

**1. Spec coverage** (spec main @ b0324715, and the contract's lane C section):

| Requirement | Where |
|---|---|
| §5: an unavailable status is a disabled radio with its reason beneath | Task 8 (fieldset, `.filing-status-reason`, test 1) |
| §5: if the current status is unavailable, its reason is a warning line | Task 8 (live-region warning, test 2) |
| §5: an older payload behaves as today | Task 8 (test 4; `available` absent = available) |
| §9: Inputs columns cover everyone when married at year-end; MFS gains the spouse | Server-side (lane A). Client: Task 3 pins both columns on MFS, extends the one-column hint, fixes stale comments |
| §9: the three rows disappear | Server-side: lane A drops their definitions. The client has no per-key code for them (grep: no `standard_deduction` outside tests). Their only client path, the carry-forward chip word, goes in Task 2 |
| §9: the pointer line links to the year's own status tab | Task 3 (`Link` to `?section=tables&status=<inputs.filing_status>`, current params kept) |
| §9: `CARRY_FORWARD` leaves the payload; the chip moves to Tax tables | Task 2 (dead path removed); Task 4 (the card's "last year's" chip) |
| §10.1: Single, the year's status, statuses with rows, both married statuses when married at year-end | Task 5 (`tabsOf`) |
| §10.2: three money fields with stored values | Task 4 (card), Task 6 (at the top of every tab) |
| §10.2: chip only on an empty field, only on press | Task 4 (tests 1-2) |
| §10.2: logged save offering Undo | Task 4 (save, Undo, refresh-failed, no-batch tests). Same toast and undo grammar as `TaxesPage.undoAppliedInputs` |
| §10.2: validation (non-negative money; empty = clear; the server's 422 verbatim) | Task 4 (tests 3, 7, 8) |
| §10.2: dirty state joins the discard gate | Task 6 (`figuresDirty` → `onDirtyChange`; tab-switch confirm titles); Task 4 (reports on unmount) |
| §10.2: the editor's payload updates from the response | Task 6 (`adoptFigures`; dirty false after the echo) |
| §10.3: clone hint, three sentences, beside the card, cleared like the jurisdiction flags | Task 4 (sentences); Task 6 (cleared by a figures save, kept by a table save, cleared by a tab switch; the clone paragraph mentions the copy) |
| Contract: `initialStatus?: FilingStatus` | Task 7 |
| Contract: the "Lane C adds" types and `putStatusFigures` | Task 1 |
| §15.2 lane C tests | BracketsEditor (Tasks 5-7), InputsForm (Task 3), FilingStatusMenu (Task 8), the card (Task 4), the api pins (Task 1) |

**2. Placeholder scan.** No TBD, TODO or "similar to Task N". Every code step carries its full code. Every command names its files and its expected result. The one conditional instruction (Task 1, Step 8: "if tsc names any other literal") is backed by the grep that found exactly five. The dry run confirmed the same five, all `TS2739`.

**3. Type consistency:**
- **Types and client.** `StatusFigureKey`, `StatusFigure`, `StatusFiguresUpdate` and `putStatusFigures(year, body): Promise<Logged<TaxBracketsOut>>` are defined in Task 1 and used with those exact names in Tasks 4 and 6.
- **`StatusFiguresCard` props.** `year`, `status`, `figures`, `cloneFlag?: BracketCloneReviewFlags['figures']`, `busy`, `onSavingChange`, `onDirtyChange` and `onSaved` are defined in Task 4 and passed with those names in Task 6.
- **`SuggestionChip` props.** `word`, `figure`, `label` and `onApply` are defined in Task 2 and used in Tasks 2 and 4.
- **Editor helpers.** `tabsOf` (Task 5) is reused by Task 7's `initialTab`. `tabLoadError` and `adoptTab` are defined and used within Task 7. `FIGURES_SAVE_KEY`, `figuresDirty` and `adoptFigures` are defined and used within Task 6.
- **Shared test helpers.** `figuresFixture` (Task 1) is used in Task 6's tests. `statusFixture`, `bracketsFixture`, `EMPTY_TABLES`, `rate`, `save` and `confirmSpy` already exist in `BracketsEditor.test.tsx`.

**4. Judgment calls made in this plan** (also listed in the contract notes above):
- **Shared chip.** `SuggestionChip` is extracted instead of copying the chip markup.
- **Where the card's state lives.** The card keeps its own diff, save state and Undo. The editor only lends it the single flight (`busy` / `onSavingChange`) and the payload, and merges only `figures` from an echo, leaving the tables' baseline alone.
- **Undo, mirroring `undoAppliedInputs`.** No discard confirm before Undo: typed boxes are protected by the follow-the-server rule, so nothing typed is lost. Focus returns to the card's Save.
- **Validation messages.** "Enter a number for: …" and "Enter zero or more for: …" (the Inputs form's grammar). The magnitude bound is left to the server.
- **Placement.** The card sits directly under the tab row and its error banner, above the draft notes and the clone offer. The clone note renders inside the card, under its heading.
- **Discard wording.** Tab-switch titles name what would be lost: tables, figures, or both. The tables-only title is unchanged.
- **Status dialog details.** The current status stays enabled when it is unavailable. A selection the arriving rules refuse is reset. Change is inert on a refused selection.
- **Inputs pointer.** It keeps the URL's params and drops the hash. The one-column hint now also shows on MFS years.
- **Copy and CSS.** The FilingStatusMenu InfoHint is rewritten. New CSS uses only existing tokens.

**5. Dry run** (see Ground rules for what it covered). It found one defect, now fixed in Task 6: the accepted-switch test first relied on the file's default reader. That reader answers `statuses_with_rows: ['single']`, so the pressed MFJ tab left the tab set once loaded. The test now mocks a payload consistent with the tab being offered.
