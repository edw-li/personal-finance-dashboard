# Comp lane 3 — UI: record a comp review, checks, follow-ups, grants, exceptions: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Comp → Manage becomes a statement-shaped workflow.
- **Record a comp review:** the user copies a statement top to bottom and live checks confirm it matches.
- **Save:** one click creates the review and its grants with one Undo, then follow-up chips update the
  paycheck profile and ESPP eligible pay.
- **Grants:** they gain special kinds, vesting presets, grant dates, values, award IDs and a pending state.
- **Vest-date exceptions:** they get a small editor.
- **Charts and copy:** the total-comp chart stops double-counting, and the guide teaches the routine.

**Architecture:** This is spec `docs/superpowers/specs/2026-12-06-comp-review-statements-design.md` §8–§9.
- The API contract is fixed by lane 1's plan (`docs/superpowers/plans/2026-12-06-comp-lane1-backend.md`,
  section "Contract handed to the UI lane").
- **This lane develops against that contract with mocked API calls.** The real backend arrives at merge.
- New components live in `src/components/comp/`. `CompPage.tsx` loses its inline `EventsPanel`, which
  moves out as `CompReviewsPanel`.

**Tech Stack:** React 19 + TypeScript, Vite, Vitest + Testing Library, ECharts (via the house `charts/`
grammar), sonner toasts.

## Ground rules (read before Task 1)

- **The repo is PUBLIC.** Never put the user's real compensation figures into code, tests, fixtures,
  comments or commits. Use invented numbers only. Some existing fixtures and tests (e.g. `CompPage.test.tsx`,
  `src/charts/fixtures/tcTrajectory.fixture.ts`) hold real-looking salary and share figures.
  **When you rewrite them, switch to invented numbers.**
- **Where to work:** the worktree `C:\Users\edyli\personal-finance-dashboard\.worktrees\comp-ui` (branch `comp-ui`).
  - Its `node_modules` is a **junction** to the main checkout's. Never delete it and never `npm install`.
- **Commands,** all run from the worktree root:
  - Tests: `npx vitest run <paths>`. Full suite: `npx vitest run`.
  - Type-check: `npx tsc -p tsconfig.app.json --noEmit`. **Never `tsc -b`**: the build info is shared
    through the junction.
  - Lint: `npx eslint src`.
  - Do not run `vite build` or the dev server. The controller does that at integration.
- **House patterns: copy, don't invent.** Read these before writing a component:
  - `src/pages/CompPage.tsx` (EventsPanel);
  - `src/components/comp/RsuGrantsPanel.tsx`;
  - `useRecordFeedback`, `useDeleteWithUndo`, `SaveButton` / `BusyButton` / `SaveStatus`, `useEscapeCancel`;
  - `AmountInput`, `InfoHint`, `Segmented`, `LocalSections`;
  - `canonicalAmount` and the format helpers in `src/utils/format.ts`.
- **Undo after a create** follows `src/components/portfolio/AllocationTargetEditor.tsx` ≈ L100–112:
  read the batch id, then `toast.success(msg, { action: { label: 'Undo', onAction: () => undoBatch(batchId)… } })`.
  In this lane `createReview` returns the batch id (Task 1).
- **Accessibility:**
  - Every box has a visible `<label htmlFor>` that names its entity ("Review name", "Grant name", "Grant notes").
  - Status is never colour-only: ✓ always comes with the word "matches", and △ with "differs by …".
- **Lane 1** concurrently changes the backend. Do not edit anything under `backend/`.
- **Commits:** one per task, `feat(comp-ui): …`, ending with `Co-Authored-By: Claude <noreply@anthropic.com>`.
  Do not push or merge.

## File map

| File | Change | Task |
|---|---|---|
| `src/types/api.ts` | comp types per the contract | 1 |
| `src/api/comp.ts` | review, follow-up and exception clients | 1 |
| `src/api/loggedClients.test.ts` | pins for the new logged calls | 1 |
| `src/components/comp/compChartOptions.ts` (+ test, + `src/charts/fixtures/tcTrajectory.fixture.ts`) | x-axis by review, label | 2 |
| `src/components/comp/reviewFormat.ts` (+ test) | NEW: pure helpers: cycle/kind labels, vesting presets, check sentences | 3 |
| `src/components/comp/CompReviewsPanel.tsx` (+ test) | NEW: the reviews table + review edit form (moved out of CompPage) | 4 |
| `src/components/comp/CompReviewForm.tsx` (+ test) | NEW: the statement form with live checks | 5 |
| `src/components/comp/ReviewFollowUps.tsx` (+ test) | NEW: follow-up chips | 6 |
| `src/components/comp/RsuGrantsPanel.tsx` (+ `CompPage.test.tsx`) | kinds, presets, new fields, badges, seeds | 7 |
| `src/components/comp/VestExceptionsPanel.tsx` (+ test) | NEW | 8 |
| `src/components/comp/VestingSchedulePanel.tsx`, `vestingChartOptions.test.ts`, `src/charts/fixtures/vestingCalendar.fixture.ts` | copy, moved marker, FMV date | 9 |
| `src/pages/CompPage.tsx`, `src/pages/CompPage.css` | wiring | 4–8 |
| `src/guide/content/*.tsx`, `src/guide/guideContent.test.ts`, `src/pages/SettingsPage.tsx`, `src/components/navItems.ts`, `src/components/assistant/samples.ts` | copy | 10 |

---

### Task 1: Types and API clients

**Files:**
- Modify: `src/types/api.ts` (comp block ≈ L1818–1990), `src/api/comp.ts`
- Test: `src/api/loggedClients.test.ts`

- [ ] **Step 1: Types.** Replace the comp block's shapes with these, keeping each existing doc comment
  where it still holds and rewriting it where it lies:

```ts
export type GrantKind = 'new_hire' | 'refresh' | 'special'
export type ReviewCycle = 'standard' | 'accelerated' | 'off_cycle'
export type CheckStatus = 'match' | 'differs'
export type UnvestedCheckStatus = 'match' | 'differs' | 'incomplete'

export interface RsuCheckOut {
  grant_id: number
  label: string
  /** ceil(value ÷ conversion price) in statement units × the split factor — today's shares. */
  expected_shares: number
  shares: number
  status: CheckStatus
}

export interface UnvestedGrantOut {
  grant_id: number
  label: string
  unvested_shares: number
}

/** The statement's "total unvested" vs the dashboard's count on the same day (spec §4.3). */
export interface UnvestedCheckOut {
  as_of: string
  stated_shares: number
  dashboard_shares: number
  difference: number
  status: UnvestedCheckStatus
  by_grant: UnvestedGrantOut[]
  undated_grants: string[]
}

export interface CompEventOut {
  id: number
  label: string
  cycle: ReviewCycle
  level: string | null
  focal_year: number
  base_effective_date: string | null
  grant_date: string | null
  current_base: string
  new_base: string | null
  /** Statement units (pre-split when split_factor > 1). */
  unvested_rsus: string | null
  unvested_value: string | null
  unvested_as_of: string | null
  refresh_rsus: string | null
  /** The statement's conversion price, statement units. */
  grant_price: string | null
  split_factor: number
  stated_annual_pay: string | null
  notes: string | null
  // --- computed
  base_delta: string | null
  base_delta_pct: string | null
  /** = unvested_value, as stated (it already includes this review's grants). */
  unvested_equity: string | null
  unvested_before: string | null
  equity_delta: string | null
  equity_delta_pct: string | null
  annual_pay: string
  annual_pay_status: CheckStatus | null
  tc_before: string
  tc_after: string
  grant_ids: number[]
  rsu_checks: RsuCheckOut[]
  unvested_check: UnvestedCheckOut | null
}

export interface CompEventCreate {
  label?: string | null
  cycle?: ReviewCycle
  level?: string | null
  focal_year?: number | null
  base_effective_date?: string | null
  grant_date?: string | null
  current_base: string
  new_base?: string | null
  unvested_rsus?: string | null
  unvested_value?: string | null
  unvested_as_of?: string | null
  refresh_rsus?: string | null
  grant_price?: string | null
  split_factor?: number
  stated_annual_pay?: string | null
  notes?: string | null
}

/** Explicit nulls CLEAR the nullable columns; label/cycle/focal_year/current_base/split_factor
 *  are NOT NULL, so a null there is a no-op. */
export type CompEventUpdate = Partial<CompEventCreate>

export interface RsuGrantOut {
  id: number
  kind: GrantKind
  label: string
  focal_year: number | null
  shares: number
  grant_price: string
  first_vest_date: string
  cliff_pct: string
  step_pct: string
  vest_quantum: number
  notes: string | null
  grant_date: string | null
  grant_value: string | null
  award_id: string | null
  comp_event_id: number | null
  vest_count: number
  vested_shares: number
  unvested_shares: number
  /** grant_date is still ahead: committed by the statement, not yet at the broker. */
  pending: boolean
  value_at_grant: string | null
}

export interface RsuGrantCreate {
  kind: GrantKind
  label: string
  focal_year?: number | null
  shares: number
  grant_price: string
  first_vest_date: string
  cliff_pct: string
  step_pct?: string
  vest_quantum?: number
  notes?: string | null
  grant_date?: string | null
  grant_value?: string | null
  award_id?: string | null
  comp_event_id?: number | null
}

export type RsuGrantUpdate = Partial<RsuGrantCreate>
```

Add `fmv_date: string | null` and `moved_from: string | null` to `VestOut`, and `moved_from: string | null`
to `VestDayOut`. Replace `SeedCandidateOut` with:

```ts
export interface SeedCandidateOut {
  comp_event_id: number
  review_label: string
  focal_year: number
  label: string
  kind: GrantKind
  shares: string
  grant_price: string
  vest_quantum: number
  grant_date: string | null
  first_vest_date: string
}
```

Add the following. `PaycheckProfileCreate` already exists ≈ L1665 and is the POST body of
`/paycheck/profiles`.

```ts
export interface VestDateExceptionOut {
  id: number
  scheduled_date: string
  actual_date: string
  note: string | null
}
export interface VestDateExceptionCreate {
  scheduled_date: string
  actual_date: string
  note?: string | null
}
export type VestDateExceptionUpdate = Partial<VestDateExceptionCreate>

export interface ReviewGrantIn {
  label: string
  kind: GrantKind
  /** Statement units. */
  shares: number
  grant_value?: string | null
  /** Null → the server suggests one. */
  first_vest_date?: string | null
  cliff_pct: string
  step_pct: string
  award_id?: string | null
  notes?: string | null
}
export interface ReviewIn extends CompEventCreate {
  grants: ReviewGrantIn[]
}
export interface VestPreviewOut {
  vest_date: string
  shares: number
}
export interface ReviewGrantPreviewOut {
  label: string
  kind: GrantKind
  shares: number
  grant_price: string
  vest_quantum: number
  first_vest_date: string
  suggested_first_vest_date: string
  expected_shares: number | null
  shares_status: CheckStatus | null
  vest_count: number
  vests: VestPreviewOut[]
}
export interface ReviewMetricsOut {
  base_delta: string | null
  base_delta_pct: string | null
  unvested_equity: string | null
  unvested_before: string | null
  equity_delta: string | null
  equity_delta_pct: string | null
  annual_pay: string
  annual_pay_status: CheckStatus | null
  tc_before: string
  tc_after: string
}
export interface ReviewPreviewOut {
  review: ReviewMetricsOut
  grants: ReviewGrantPreviewOut[]
  unvested_check: UnvestedCheckOut | null
  problems: string[]
}
export interface ReviewCreatedOut {
  event: CompEventOut
  grants: RsuGrantOut[]
}
export interface PaycheckFollowUpOut {
  person_id: number
  person_name: string
  effective_date: string
  annual_salary: string
  exists: boolean
  body: PaycheckProfileCreate
}
export interface EsppFollowUpOut {
  period_id: number
  label: string
  start_date: string
  end_date: string
  current_base: string
  suggested_base: string
  contribution_pct: string
}
export interface ReviewFollowUpsOut {
  paycheck: PaycheckFollowUpOut | null
  espp_periods: EsppFollowUpOut[]
  tax_year: number | null
}
```

- [ ] **Step 2: Clients** (`src/api/comp.ts`). Rewrite the stale comments: focal_year is no longer the key,
  label is. Then add:

```ts
// Read-only: computes the checks a save would show, writes nothing. A conflict (a taken name or
// award ID) comes back in `problems`, never as a 409; a malformed body is still a 422.
export function previewReview(body: ReviewIn, signal?: AbortSignal): Promise<ReviewPreviewOut> {
  return api<ReviewPreviewOut>('/comp/reviews/preview', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}

// One batch for the review and every grant it carries: the batch id is the toast's Undo.
export async function createReview(
  body: ReviewIn,
): Promise<{ data: ReviewCreatedOut; batchId: string | null }> {
  return apiLogged<ReviewCreatedOut>('/comp/reviews', { method: 'POST', body: JSON.stringify(body) })
}

export function fetchFollowUps(eventId: number): Promise<ReviewFollowUpsOut> {
  return api<ReviewFollowUpsOut>(`/comp/events/${eventId}/follow-ups`)
}

export function fetchVestExceptions(): Promise<VestDateExceptionOut[]> {
  return api<VestDateExceptionOut[]>('/comp/vest-date-exceptions')
}
export async function createVestException(
  body: VestDateExceptionCreate,
): Promise<{ data: VestDateExceptionOut; batchId: string | null }> {
  return apiLogged<VestDateExceptionOut>('/comp/vest-date-exceptions', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}
export function updateVestException(id: number, body: VestDateExceptionUpdate): Promise<VestDateExceptionOut> {
  return api<VestDateExceptionOut>(`/comp/vest-date-exceptions/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}
export function deleteVestException(id: number): Promise<{ batchId: string | null }> {
  return apiDeleteLogged(`/comp/vest-date-exceptions/${id}`)
}
```

Check `apiLogged`'s real signature in `src/api/client.ts` (≈ L215) and whether `api()` accepts `signal`.
Adapt the calls to them; do not change client.ts.

Paycheck and ESPP writes reuse the existing clients. Find them with `rg -n "export (async )?function" src/api/paycheck.ts src/api/espp.ts`. If a create/update there does not return the batch id, add a logged
variant beside it, mirroring `createReview` (e.g. `createProfileLogged`, `updatePeriodLogged`), and pin it
in `loggedClients.test.ts`.

- [ ] **Step 3: Tests.** In `src/api/loggedClients.test.ts`, add `createReview`, `createVestException`,
  `deleteVestException` and any new logged paycheck/espp variant to the pinned logged-call list, following
  the file's pattern. Run `npx vitest run src/api` (expected: PASS).
- [ ] **Step 4: Type-check.** `npx tsc -p tsconfig.app.json --noEmit` will now flag every consumer that read
  `unvested_price` or the old seed fields. That is expected and fixed in later tasks. Record the list.
- [ ] **Step 5: Commit:** `feat(comp-ui): comp review, follow-up and vest-exception types and clients`.

---

### Task 2: The TC chart stops double-counting and reads by review

**Files:**
- Modify: `src/components/comp/compChartOptions.ts`, `src/charts/fixtures/tcTrajectory.fixture.ts`
- Test: `src/components/comp/compChartOptions.test.ts`

- [ ] **Step 1: Failing tests.** Rewrite the golden fixture with invented reviews, including two in one
  calendar year:

```ts
// tcTrajectory.fixture.ts — three reviews, two in 2030 (a standard and an accelerated focal).
// tc_after = base after + stated unvested (no double count); the stack's equity is exactly the stated value.
export const TC_EVENTS: CompEventOut[] = [
  review({ id: 1, label: 'FY30 Focal', focal_year: 2029, base_effective_date: '2029-03-01',
    current_base: '90000.00', new_base: '100000.00', unvested_value: '30000.00', tc_after: '130000.00' }),
  review({ id: 2, label: 'FY31 Focal', focal_year: 2030, base_effective_date: '2030-03-01',
    current_base: '100000.00', new_base: '110000.00', unvested_value: '40000.00', tc_after: '150000.00' }),
  review({ id: 3, label: 'FY32 Accelerated Focal', cycle: 'accelerated', focal_year: 2030,
    base_effective_date: '2030-12-01', current_base: '110000.00', new_base: '125000.00',
    unvested_value: '52000.00', tc_after: '177000.00' }),
]
```

`review()` is a local factory filling every other `CompEventOut` field with null, 0 or [] defaults. Tests:

```ts
it('draws one category per review, by effective month, in date order', () => {
  const option = tcTrajectoryOption([...TC_EVENTS].reverse())!
  expect((option.xAxis as { data: string[] }).data).toEqual(['Mar 2029', 'Mar 2030', 'Dec 2030'])
})

it('stacks the stated unvested value on the base — no refresh added on top', () => {
  const option = tcTrajectoryOption(TC_EVENTS)!
  const series = option.series as { name: string; data: number[] }[]
  expect(series[1].name).toBe('Unvested equity (as stated)')
  expect(series[1].data).toEqual([30000, 40000, 52000])
  expect(series[2].data).toEqual([130000, 150000, 177000])
})

it('falls back to the focal year when a review has no effective date', () => {
  const option = tcTrajectoryOption([{ ...TC_EVENTS[0], base_effective_date: null }])!
  expect((option.xAxis as { data: string[] }).data).toEqual(['2029'])
})

it('names the review in the CSV', () => {
  expect(tcTrajectoryCsv(TC_EVENTS).headers).toEqual([
    'Review', 'Effective', 'Base', 'Unvested equity (as stated)', 'Total comp',
  ])
  expect(tcTrajectoryCsv(TC_EVENTS).rows[2]).toEqual([
    'FY32 Accelerated Focal', '2030-12-01', '125000.00', '52000.00', '177000.00',
  ])
})
```

Adapt the axis-reading expression to the existing tests' helpers. `monthAxis` may nest `data`.

- [ ] **Step 2: Implement.**
  - `TC_LABELS = ['Base', 'Unvested equity (as stated)', 'Total comp'] as const`.
  - Rewrite the long comment above it: the stated unvested value already includes the review's grants,
    so the segment IS the statement's figure.
  - `trajectoryRows` sorts by `(base_effective_date ?? `${focal_year}-01-01`, id)`. Each row is
    `{ label, effective, category, base, equity, total }`, where:
    - `category` = `formatMonthYear(base_effective_date)` (find or add a helper in `utils/format.ts`
      producing "Mar 2030"), else `String(focal_year)`;
    - `equity = roundTo(total − base, 2)`.
  - The tooltip title shows the review label. Use the `axisTooltip` option the grammar offers for a
    custom title, or put the label into the category via `formatter`, whichever the grammar supports.
    Read `charts/tooltip.ts`. If neither fits, keep the month category.
  - CSV as in the test.
  - `src/charts/conformance.test.ts` builds from the fixture and must stay green.
- [ ] **Step 3: Run** `npx vitest run src/components/comp src/charts` (expected: PASS).
- [ ] **Step 4: Commit:** `fix(comp-ui): total-comp chart stacks the stated unvested value, one bar per review`.

---

### Task 3: Pure helpers for reviews and grants

**Files:**
- Create: `src/components/comp/reviewFormat.ts`, `src/components/comp/reviewFormat.test.ts`

- [ ] **Step 1: Tests first.**

```ts
import { describe, expect, it } from 'vitest'
import {
  CYCLE_LABELS, KIND_LABELS, VESTING_PRESETS, presetFor, annualPayText, rsuCheckText,
  unvestedCheckText, reviewCheckSummary,
} from './reviewFormat'

describe('vesting presets', () => {
  it('maps cliff/step pairs to the named presets and anything else to custom', () => {
    expect(presetFor('0.0625', '0.0625')).toBe('quarterly_4y')
    expect(presetFor('0.2500', '0.0625')).toBe('cliff_1y')
    expect(presetFor('0.125', '0.1250')).toBe('quarterly_2y')
    expect(presetFor('0.1', '0.05')).toBe('custom')
    expect(VESTING_PRESETS.quarterly_2y).toEqual({ label: '2 years, quarterly', cliff: '0.125', step: '0.125' })
  })
})

describe('labels', () => {
  it('names kinds the way the statements do', () => {
    expect(KIND_LABELS).toEqual({ new_hire: 'New hire', refresh: 'Focal', special: 'Special' })
    expect(CYCLE_LABELS).toEqual({ standard: 'Standard focal', accelerated: 'Accelerated focal', off_cycle: 'Off-cycle' })
  })
})

describe('check sentences — never colour-only', () => {
  it('says matches / differs in words', () => {
    expect(rsuCheckText({ grant_id: 1, label: 'G', expected_shares: 406, shares: 406, status: 'match' }))
      .toBe('406 RSUs — matches')
    expect(rsuCheckText({ grant_id: 1, label: 'G', expected_shares: 406, shares: 400, status: 'differs' }))
      .toBe('Statement math says 406 RSUs; this grant holds 400 — differs by 6')
    expect(annualPayText('270000.00', 'match')).toBe('$270,000 — matches the statement')
    expect(annualPayText('270000.00', 'differs', '271000.00')).toBe('$270,000 — the statement says $271,000')
  })

  it('summarises the unvested check', () => {
    const base = { as_of: '2030-12-20', stated_shares: 455, by_grant: [], undated_grants: [] }
    expect(unvestedCheckText({ ...base, dashboard_shares: 455, difference: 0, status: 'match' }))
      .toBe('455 sh unvested on Dec 20, 2030 — matches')
    expect(unvestedCheckText({ ...base, dashboard_shares: 460, difference: 5, status: 'differs' }))
      .toBe('Dashboard 460 sh vs statement 455 sh on Dec 20, 2030 — differs by 5')
    expect(unvestedCheckText({ ...base, dashboard_shares: 0, difference: -455, status: 'incomplete', undated_grants: ['A', 'B'] }))
      .toBe('Add grant dates to A and B to check this')
  })

  it('rolls every check of a review into one table cell', () => {
    // all match → "✓ Matches"; any differs → "△ " + first difference; incomplete → "Add grant dates"; none → "—"
    expect(reviewCheckSummary(/* a review with every check matching */ matching)).toEqual({ tone: 'ok', text: '✓ Matches' })
  })
})
```

Fill `matching` and the other cases with tiny `CompEventOut` literals via a local factory. Match the date
format to `formatDate` in `src/utils/format.ts`. Use its real output in the expectations; "Dec 20, 2030"
above is a placeholder for whatever `formatDate` produces.

- [ ] **Step 2: Implement** `reviewFormat.ts`:

```ts
import type { CheckStatus, CompEventOut, GrantKind, ReviewCycle, RsuCheckOut, UnvestedCheckOut } from '../../types/api'
import { formatCurrencyWhole, formatDate, formatShares } from '../../utils/format'

export const KIND_LABELS: Record<GrantKind, string> = { new_hire: 'New hire', refresh: 'Focal', special: 'Special' }
export const KINDS: GrantKind[] = ['refresh', 'special', 'new_hire']
export const CYCLE_LABELS: Record<ReviewCycle, string> = {
  standard: 'Standard focal', accelerated: 'Accelerated focal', off_cycle: 'Off-cycle',
}
export const CYCLES: ReviewCycle[] = ['standard', 'accelerated', 'off_cycle']

export type PresetId = 'quarterly_4y' | 'cliff_1y' | 'quarterly_2y' | 'custom'
export const VESTING_PRESETS: Record<Exclude<PresetId, 'custom'>, { label: string; cliff: string; step: string }> = {
  quarterly_4y: { label: '4 years, quarterly', cliff: '0.0625', step: '0.0625' },
  cliff_1y: { label: '1-year cliff, then quarterly', cliff: '0.25', step: '0.0625' },
  quarterly_2y: { label: '2 years, quarterly', cliff: '0.125', step: '0.125' },
}

export function presetFor(cliff: string, step: string): PresetId {
  const c = Number(cliff)
  const s = Number(step)
  for (const [id, preset] of Object.entries(VESTING_PRESETS)) {
    if (Number(preset.cliff) === c && Number(preset.step) === s) return id as PresetId
  }
  return 'custom'
}
// …rsuCheckText, annualPayText, unvestedCheckText, reviewCheckSummary per the tests
```

`Number()` here compares two 4dp strings and is display-only: the comparison is exact for these values.
Write it as a one-line comment.

- [ ] **Step 3: Run** the new test (PASS). **Step 4: Commit:** `feat(comp-ui): review and grant display helpers`.

---

### Task 4: `CompReviewsPanel`: the reviews table (moved out of CompPage)

**Files:**
- Create: `src/components/comp/CompReviewsPanel.tsx`, `src/components/comp/CompReviewsPanel.test.tsx`
- Modify: `src/pages/CompPage.tsx` (remove `EventsPanel` and its helpers ≈ L43–530; mount the new
  panel), `src/pages/CompPage.css`, `src/pages/CompPage.test.tsx`

Behaviour (spec §8.1):

- **Card.** It keeps the "Focal history" card's place in Manage, titled **Comp reviews**.
  - Header button **Record a comp review** (`id="comp-review-add"`) toggles `CompReviewForm` (Task 5)
    in place above the table. While Task 5 is pending, render a placeholder there that the Task 5 commit
    replaces.
- **Table.** One row per review in server order. The server already sorts by effective date; also sort
  client-side by `(base_effective_date ?? focal_year-01-01, id)`, the chart's rule.

  | Column | Kind | Content |
  |---|---|---|
  | **Review** | entered | Label plus a badge for non-standard cycles ("Accelerated" / "Off-cycle"); level as `.sub` text |
  | **Effective** | entered | `formatDate(base_effective_date)` or "—" |
  | **Base** | entered | `current → new` and `formatPct(base_delta_pct)` |
  | **New equity** | computed | `formatCurrencyWhole(equity_delta)`, plus "incl. special" when any linked grant is special (look it up from the page's `schedule.grants` by `grant_ids`) |
  | **Annual pay** | computed | `annualPayText(...)` |
  | **Unvested (stated)** | entered | `formatShares(unvested_rsus × split_factor)` sh · `formatCurrencyWhole(unvested_value)` · `as of …` |
  | **Check** | computed | `reviewCheckSummary(review)` |
  | **Notes** | entered | |
  | actions | — | Edit · Delete |

  The **Entered / Computed / All** segmented control keeps working by column kind, as today.
- **Expansion.** The row expands (the accounts-table `.row-toggle` recipe VestingSchedulePanel's `DayRows`
  uses) to show the linked grants (label · kind · shares · value · award ID or "Award ID missing") and the
  `unvested_check.by_grant` breakdown with its sentence.
- **Edit.** **Edit** opens the review edit form. It holds the review fields of `CompReviewForm` without the
  grants section; reuse `CompReviewForm` with `mode="edit"` if Task 5 lands first. The edit sends the FULL
  row, the existing EventsPanel rule: an explicit null clears.
- **Delete.** Immediate, with Undo, through `useDeleteWithUndo` as today. Toast copy:
  `Deleted the comp review "<label>" — its grants stay`.
- **Follow-ups.** Under the table, `ReviewFollowUps` (Task 6) for the newest review, or for the review just
  saved or edited.

Tests (`CompReviewsPanel.test.tsx`, mocking `../../api/comp`):
- renders two reviews in one focal year, in date order, with the Accelerated badge;
- the Check cell reads "✓ Matches" or "△ …" per `reviewCheckSummary`;
- expanding a row lists its linked grants and the per-grant unvested breakdown;
- Edit pre-fills and PATCHes the full row, sending `null` for cleared fields;
- Delete calls `deleteEvent` and offers Undo.

Migrate the existing EventsPanel tests in `CompPage.test.tsx`, rewriting them for the new fields and
invented numbers. Delete tests that pinned `unvested_price` or `focal_year` uniqueness.

- [ ] Steps: failing tests → implement → `npx vitest run src/components/comp src/pages/CompPage.test.tsx` → type-check → commit `feat(comp-ui): comp reviews table with statement checks`.

---

### Task 5: `CompReviewForm`: the statement-shaped form with live checks

**Files:**
- Create: `src/components/comp/CompReviewForm.tsx`, `src/components/comp/CompReviewForm.test.tsx`
- Modify: `src/components/comp/CompReviewsPanel.tsx` (mount), `src/pages/CompPage.css`

**Layout,** in the statement's reading order:
- Fieldsets with legends.
- A two-column grid of boxes at ≥ 900 px wide and one column below.
- Labels and ids (the guide test reads bold labels; keep these exact):

| Fieldset | Labels (id) |
|---|---|
| **Statement** | **Review name** (`comp-review-label`, placeholder `e.g. FY30 Focal`) · **Type** (`comp-review-cycle`, select of `CYCLES`/`CYCLE_LABELS`) · **Level** (`comp-review-level`, optional) |
| **Base salary** | **Current base** (`comp-review-current-base`) · **New base** (`comp-review-new-base`) · **Effective** (`comp-review-effective`, date) |
| **Equity** | **Grant date** (`comp-review-grant-date`, hint "the equity effective date") · **Conversion price** (`comp-review-price`) · **Share units** (radio: "Today's shares" / "Pre-split", with a **Split factor** box `comp-review-split` shown when pre-split, hint "1 statement share = N shares today") |
| **Grants** | Rows (below), **Add grant** button |
| **Statement totals** | **Annual pay** (`comp-review-annual-pay`) · **Total unvested RSUs** (`comp-review-unvested-rsus`) · **Total unvested value** (`comp-review-unvested-value`) · **As of** (`comp-review-as-of`) |
| — | **Review notes** (`comp-review-notes`) |

- **Grant rows.** One row per grant, with **Remove** on every row but the first. Each row has:
  - **Grant name** (`comp-review-grant-label-<i>`);
  - **Kind** (Focal / Special / New hire);
  - **RSUs** (statement units) and **Target value**;
  - **Vesting**: preset select plus Custom, which reveals **Cliff %** and **Step %**;
  - **First vest**: a date prefilled from the preview's `suggested_first_vest_date` and marked
    `(suggested)` until the user edits it. Once edited, the user's date is sent; otherwise send `null` so
    the server suggests.
  - **Award ID**: optional, hint "add it when it appears at your broker".
- **Defaults.** A new form starts with one Focal grant row on preset `quarterly_4y`. Choosing kind Special
  does NOT change the preset: specials vary, and the hint says "Check the statement's vesting line".

**Live checks** (the "Checks" box, `aria-live="polite"`):
- Build the `ReviewIn` body from the form. Blank boxes become null, and `canonicalAmount` normalises money.
- Debounce 400 ms, then call `previewReview(body, signal)` with an `AbortController`. Abort on every new
  keystroke and when unmounting, so the last response wins.
- Skip the call until Current base is filled.
- A 422 renders its `detail` as one problem line. Network errors render the `errorDetail`.
- Render:
  - per grant: `rsuCheckText`-style lines from `grants[i].expected_shares` / `shares_status`, plus
    "first vest <date> · N vests";
  - annual pay: `annualPayText(review.annual_pay, review.annual_pay_status, stated)`;
  - unvested: `unvestedCheckText(unvested_check)`, with the per-grant breakdown in a `<details>`;
  - `problems[]`.

**Save:**
- **Save review** is a `SaveButton`, disabled while the form is incomplete or `problems.length > 0`.
- It calls `createReview(body)`. On success it:
  - shows a toast `Saved <label> — N grant(s)` with **Undo** (`undoBatch(batchId)`, then reload);
  - closes the form;
  - calls `onSaved(event.id)` so the panel shows that review's follow-ups.
- A 409/422 shows the server's sentence inline and keeps the form.
- **Escape** cancels (`useEscapeCancel`). Leaving with typed text follows the page's existing dirty-form
  rule (`useRecordFeedback`).

**Tests** (mock `previewReview` and `createReview`; use fake timers for the debounce):
- Typing the statement fields sends ONE preview after 400 ms with the exact body: statement units, the
  `split_factor`, `first_vest_date: null` for an untouched suggestion, preset cliff/step strings.
- The suggested first vest shows "(suggested)" and is replaced by the user's date when edited. The next
  body carries it.
- Check sentences render the preview's verdicts in words.
- `problems` disable Save and are listed.
- Save posts the same body, toasts with Undo, and calls `onSaved` with the new id.
- A 422 detail renders inline.
- A stale preview response (resolved after a newer request) is ignored.
- Pre-split: choosing Pre-split with factor 10 sends `split_factor: 10` and the RSUs as typed (statement
  units). The server converts.

- [ ] Steps: tests → implement → run → type-check → commit `feat(comp-ui): record a comp review from its statement, with live checks`.

---

### Task 6: `ReviewFollowUps`: the chips after a save

**Files:**
- Create: `src/components/comp/ReviewFollowUps.tsx`, `src/components/comp/ReviewFollowUps.test.tsx`

Behaviour (spec §8.1):
- `fetchFollowUps(eventId)` on mount and whenever `eventId` changes. Render nothing while loading or on
  error; the error text is in `.hint`.
- Title: `Next steps for <review label>`.
- **Paycheck chip:**
  - `paycheck && !paycheck.exists` → a button **Add paycheck profile** with text
    `<person>: <formatCurrencyWhole(annual_salary)> from <formatDate(effective_date)>`. Click → POST the
    `body` (the logged paycheck create) → toast "Paycheck profile added — review its withholding on
    Paycheck" with Undo and a link to `/paycheck` → refetch.
  - `paycheck.exists` → a static "✓ Paycheck profile added".
- **ESPP chips:** one button per `espp_periods` item, **Update ESPP eligible pay**:
  `<label>: <current> → <suggested>`. Click → PATCH the period with
  `{ semi_annual_base: suggested_base }`, using the existing ESPP period client and the field name its
  update body uses (check `src/api/espp.ts` and the `EsppPeriodUpdate` type). Then toast with Undo and
  refetch.
- **Taxes link:** `tax_year !== null` → a link **Review <year> tax inputs** to the Taxes page's inputs view
  for that year. Find the route and search params the Taxes page accepts (`rg -n "useLocalSections|searchParams" src/pages/TaxesPage.tsx`). Its hint: "Tax inputs stay manual — update salary, pay periods left and the checkpoint".
- All done (no chips, no link) → render nothing.

Tests: each chip renders from a mocked payload; clicking posts the exact body; `exists` renders the
check-mark text; nothing renders for an empty payload; a failed write shows the server sentence.

- [ ] Steps: tests → implement → mount in `CompReviewsPanel` → run → commit `feat(comp-ui): follow-up chips after a comp review`.

---

### Task 7: RSU grants card: kinds, vesting presets, statement facts, badges, seeds

**Files:**
- Modify: `src/components/comp/RsuGrantsPanel.tsx`, `src/pages/CompPage.test.tsx` (the grants tests ≈ L1080–1250)

Changes (spec §8.3):
- Delete `CLIFF_BY_KIND` and its comment. The kind no longer sets the cliff.
- `KIND_LABELS`, `KINDS` and the presets come from `reviewFormat.ts`.
- **New boxes:**

  | Box | Id | Notes |
  |---|---|---|
  | **Vesting** | `comp-grant-vesting` | preset select; Custom reveals **Cliff %** `comp-grant-cliff` and **Step %** `comp-grant-step` |
  | **Grant date** | `comp-grant-date` | |
  | **Target value** | `comp-grant-value` | |
  | **Award ID** | `comp-grant-award` | |
  | **Review** | `comp-grant-review` | select of reviews by label plus "None" |

  The page passes `events` to the panel.
- **Defaults and edits.** New grant: kind Focal, preset `quarterly_4y`. Editing a stored grant derives the
  preset from `presetFor(cliff_pct, step_pct)`.
- **Body.** The create/PATCH body sends `cliff_pct`, `step_pct`, `grant_date`, `grant_value`, `award_id`
  and `comp_event_id`. On PATCH, empty optional boxes send `null`, which clears.
- **Badges** in the label cell:
  - **Pending** when `grant.pending`;
  - **Add award ID** when `award_id === null && !pending && grant_date !== null`, titled "Copy the award ID
    from your broker once the grant appears there";
  - kind badges use the new labels.
- **Columns.** Add a **Granted** column (`formatDate(grant_date)` plus `formatCurrencyWhole(value_at_grant)`)
  and an **Award** column. Keep the table within the `.vest-scroll`/capped-scroll conventions already on the page.
- **Seed chips** read the new `SeedCandidateOut`:
  - text `Add <label> — <shares> sh @ <price>`;
  - prefill: `kind`, `label`, `shares`, `grant_price`, `first_vest_date`, `vest_quantum`, `grant_date`,
    `comp_event_id` and the `quarterly_4y` preset.
- **Copy.** Rewrite the component's doc comment: grants carry their own schedule, kind is descriptive.

Tests (in `CompPage.test.tsx`; invented numbers):
- kind badges read New hire / Focal / Special;
- the create body (full `toEqual`) includes `step_pct` and the new fields;
- choosing "2 years, quarterly" sends `cliff_pct: '0.125', step_pct: '0.125'`;
- Custom reveals the cliff and step boxes;
- editing derives the preset;
- the PATCH clears `award_id` with `null`;
- the Pending and Add award ID badges;
- the seed chip prefills from the new shape.

- [ ] Steps: tests → implement → run → type-check → commit `feat(comp-ui): grants carry their own vesting, statement facts and award IDs`.

---

### Task 8: `VestExceptionsPanel`

**Files:**
- Create: `src/components/comp/VestExceptionsPanel.tsx`, `src/components/comp/VestExceptionsPanel.test.tsx`
- Modify: `src/pages/CompPage.tsx` (mount in Manage under the grants card; reload the schedule after any write)

Behaviour (spec §8.4):
- A card titled **Vest-date exceptions** with an `InfoHint`: "Company vest days are the 3rd Wednesday of
  the month — the 2nd in December. If your broker shows a different real date for one, record it here;
  every grant's vest that day moves with it."
- **Table:** Scheduled · Actual · Note · Delete (immediate, with Undo via `useDeleteWithUndo`).
- **Add form:** **Scheduled date** (`comp-exception-scheduled`), **Actual date** (`comp-exception-actual`),
  **Exception note** (`comp-exception-note`) and **Add exception**.
- A server 422 sentence shows inline. A 409 reads "That vest day already has an exception".
- **Empty state:** "None — every vest follows the company grid (3rd Wednesday; 2nd in December)."
- **Loading.** The panel loads its own list (`fetchVestExceptions`) and calls `onChanged()` after each
  write so the page reloads the vesting schedule.

Tests: lists rows; adds (exact body); 422 inline; delete with Undo; empty state text.

- [ ] Steps: tests → implement → mount → run → commit `feat(comp-ui): vest-date exceptions editor`.

---

### Task 9: Vesting view copy, moved dates and FMV dates

**Files:**
- Modify: `src/components/comp/VestingSchedulePanel.tsx`, `src/charts/fixtures/vestingCalendar.fixture.ts`,
  `src/components/comp/vestingChartOptions.test.ts` (fixture field additions only)

Changes:
- **Card hint:**
  `Every vest from your grants — quarterly on the 3rd Wednesday (2nd in December). Past vests at the prior trading day's close (the taxable value), future vests at ${quoteSource} (hatched, marked est.); the dashed rule is today.`
- **Moved dates.** A day row with `moved_from` shows `<span className="sub"> moved from {formatDate(moved_from)}</span>`
  after the date button.
- **FMV dates.** A past tranche's price cell gets `title={`${formatDate(vest.fmv_date)} close`}` when `fmv_date` is set.
- **Fixtures.** The typed fixtures gain `fmv_date`, `moved_from` and the new grant fields:
  `step_pct: '0.0625'`, `grant_date: null`, `grant_value: null`, `award_id: null`, `comp_event_id: null`,
  `pending: false`, `value_at_grant: '…'`.
- **Explanation paragraph.** "past days at their own close" becomes "past days at the prior trading day's close".

Tests: `CompPage.test.tsx` (or a new `VestingSchedulePanel.test.tsx`) asserts the "moved from" marker and the hint sentence.

- [ ] Steps: tests → implement → run → commit `feat(comp-ui): vesting view explains December dates, moved days and vest-value dates`.

---

### Task 10: Guide, Settings import copy, search keywords

**Files:**
- `src/guide/content/routines.tsx`, `src/guide/content/pages-income.tsx`, `src/guide/content/reference.tsx`,
  `src/guide/content/dataSources.tsx`, `src/guide/guideContent.test.ts`
- `src/pages/SettingsPage.tsx` (≈ L282 and L403/L420)
- `src/components/navItems.ts` (≈ L96)
- `src/components/assistant/samples.ts` (≈ L112–116)

Read `src/guide/content/routines.tsx` first and copy an existing routine's data shape exactly. The content
is data, and the fence tests in `guideContent.test.ts` require:
- every **bold** label to exist in the UI;
- ids unique;
- destinations real.

1. **New routine "After a comp review"** (id `routine-comp-review`), with steps (bold = UI labels):
   1. Open Comp → **Manage** and press **Record a comp review**. Copy the statement top to bottom: **Review name**, **Type**, base salary, **Grant date**, **Conversion price**, each grant's **RSUs**, **Target value** and **Vesting**, then the **Statement totals**.
   2. Read **Checks** — a difference usually means a missing pre-split **Split factor**, a wrong **Vesting** choice or a grant without a **Grant date**.
   3. Press **Save review**, then the follow-ups: **Add paycheck profile** and **Update ESPP eligible pay**.
   4. Open Taxes → Inputs for that year and update salary, pay periods left and the checkpoint — tax inputs stay manual.
   5. When the grants appear at your broker, add each **Award ID** and compare the vest dates. Far-future broker dates are often placeholders (the 15th); if a real date differs from the dashboard's, add it under **Vest-date exceptions**.
2. **`pages-income.tsx` Comp section** (≈ L168–255):
   - Replace the "Record a focal year" task (≈ L200–208) with "Record a comp review", condensed from the
     routine, id `comp-review-add` (the guide test's required id moves from `comp-focal-add`).
   - Rewrite L178/L183. **Kind** is now New hire, **Focal** or **Special**, and it no longer sets the cliff;
     **Vesting** does, and a special grant can vest on any schedule.
   - Delete "One row per focal year — a second row for a year already recorded is refused."
   - Update L191 for the seed chip: "a review whose statement lists focal RSUs but has no linked grant
     offers a chip".
   - Update the drift note at L253: "a review's focal grants disagreeing with its statement raise a
     note — the schedule follows the grants".
   - Update the schedule task: "Dates are the 3rd Wednesday of the month (2nd in December); past vests are
     valued at the prior trading day's close."
   - Add the task "Move a vest date" for the exceptions card.
   - Column names in L240 stay valid. Check every bold label against the new UI.
3. **`reference.tsx` glossary:**
   - Update **Focal year** (≈ L441–443): "The calendar year a review took effect in — reviews may share
     one (an accelerated focal)."
   - Add **Comp review**, **Conversion price**, **Pre-split shares**, **Vest-date exception** and
     **Vest value (FMV)** in the file's existing shape. Keep each to one or two plain sentences.
4. **`dataSources.tsx` L67:** the Focal History sheet note says "Import adds reviews for years you have
   none for — it never overwrites a review you recorded."
5. **`SettingsPage.tsx` import confirm** (≈ L282). Replace the body with:
   `'Sheet values overwrite imported rows — taxes inputs and brackets you edited in the UI for sheet-covered years WILL be reset to the sheet. Comp reviews and paycheck profiles you already have are never overwritten (the report lists any differences). A restore point of your current data is saved first — you can roll back from Settings › Data › Restore.'`
   Mirror the same clause into the InfoHint (≈ L403) and the paragraph (≈ L420). Update
   `SettingsPage.test.tsx` if it pins that text.
6. **`navItems.ts`:** add `review`, `raise`, `promotion`, `statement` and `special grant` to Comp's search
   keywords. Check `CommandPalette.test.tsx` still passes.
7. **`samples.ts`:** "…across focal years…" becomes "…across my comp reviews…".

- [ ] Run `npx vitest run src/guide src/pages/SettingsPage.test.tsx src/components/CommandPalette.test.tsx` → green → commit `docs(guide): after a comp review — routine, tasks and glossary`.

---

### Task 11: Lane gates

- [ ] Full `npx vitest run`: all green, apart from failures already present on `main`. Prove any such
  failure on main and name it.
- [ ] `npx tsc -p tsconfig.app.json --noEmit` is clean. `npx eslint src` is clean.
- [ ] Skim your own diff (`git diff main -- src`): every number in a test or fixture you wrote must be invented.
  The controller also runs a privacy grep before merging.
- [ ] Report:
  - the commits;
  - the vitest counts before and after;
  - every test you deleted, and why;
  - deviations;
  - anything in the API contract you had to assume.

## Self-review notes (controller)

- Spec §8.1 → Tasks 4 and 6; §8.2 → Task 5; §8.3 → Task 7; §8.4 → Task 8; §8.5 → Tasks 2 and 9; §9 → Task 10.
- Contract types come verbatim from the lane 1 plan's "Contract" section and Task 5–7 schemas.
