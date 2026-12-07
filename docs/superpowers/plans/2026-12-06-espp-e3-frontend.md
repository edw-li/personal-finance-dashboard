# ESPP E3 — frontend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** Every UI piece of the ESPP policy-conformance design
(`docs/superpowers/specs/2026-12-06-espp-policy-conformance-design.md`, lane **E3 · frontend**), built
against the spec's §14 wire contract with mocked API calls:
- the lot form prefills the **first qualifying day** and may leave it blank; lot and offering **checks** with
  one-click, logged, undoable fixes;
- offerings key on the **first trading day** (close chip on or after the typed date);
- the **price reset watch** (Summary banner, "Add reset offering", modeler line, "Assume a price reset"
  toggle, Overview attention item);
- the modeler's **per-purchase FMV**, recorded and illustrative rows, nullable contribution figures;
- the **1–25%** rate range (slider, Max ESPP, period-vs-paycheck check, paycheck advisory, belts);
- the pace row's practical-cap **basis** copy; the tax what-if's **shares** and **sale date**;
- the two new **calendar** event types; **Purchase cost** copy; the guide and glossary.

**Architecture:**
- **Contract first.** Task 1 types every §14 field (new fields OPTIONAL, so warm snapshots and pre-batch
  payloads stay legal) and adds the clients: `fetchPeriods`, `updateLotLogged`, `updateOfferingLogged`,
  `updatePeriodLogged`, `assumeReset` on `fetchModeler`. E1/E2 build the server side in parallel; this lane
  never touches `backend/`.
- **One invented fixture module** (`src/testing/esppPolicyFixtures.ts`, ticker `ACME`, 2030–2032) feeds
  every new test. Its arithmetic is derived in its comments.
- **Pure rules in one place.** `src/utils/espp.ts` holds the date rule, the half-cent guard, the plan range,
  and the shared sentences. Components only call it.
- **One fix grammar.** `useLoggedFix` (new, `src/components/espp/`) runs a logged PATCH, reloads, and
  toasts with an Undo for the exact batch, for the lot, offering and rate chips alike (the house
  `resetRow` pattern, factored).
- **Server figures verbatim** (global rule 9). The client computes dates for prefills, the half-cent guard,
  and one labelled "about" figure in Max ESPP's reason (see decision 7).

**Tech Stack:** React 19 + TypeScript, Vite, Vitest + Testing Library (jsdom) with MemoryRouter, ECharts
(mocked in page tests), the house toast (`ToastProvider`), decimal helpers in `src/sandbox/decimal.ts`.

## Ground rules

- **The repo is PUBLIC.** Use only the invented figures in this plan (ticker `ACME`, years 2030–2032).
  - Some existing tests hold real-looking figures: the `EsppPage.test.tsx` fixtures,
    `src/testing/esppFixtures.ts`, the PacePanel `ESPP` row, the salary in paycheckScenario's
    practical-cap test, the ticker in several `beforeEach` mocks, and a household name in
    `paycheckScenario.test.ts`.
  - When this plan edits those tests, it edits labels, keys and structure only. **Never copy their
    figures anywhere new**, including commit messages.
- **Where to work.** The worktree `C:\Users\edyli\personal-finance-dashboard\.worktrees\espp-ui`, branch
  `espp-ui`, created from `main` (Task 0).
  - Its `node_modules` is a **junction** made with PowerShell `New-Item -ItemType Junction`. **Never use
    Git Bash `ln -s`**: on this machine it copies the directory.
  - Never `npm install` in the worktree. Before deleting any worktree `node_modules`, check its
    `ReparsePoint` attribute (Task 0 shows how); cleanup is not part of this lane.
- **Commands**, all run from the worktree root:
  - tests: `npx vitest run --no-cache <paths>`;
  - types: `npx tsc -p tsconfig.app.json --noEmit` (**never `tsc -b`**: build info is shared through the
    junction);
  - lint: `npx eslint <paths>`.
- **No dev server is needed.** If you start one anyway, use a wrapper config with a private `cacheDir`
  (the vite dep cache is shared through the junction). Never run vite from the main checkout while this
  worktree exists.
- **Line endings:** LF. Check new files with `git ls-files --eol <paths>` (expect `i/lf`).
- **Scope:** frontend only. The backend (E1, E2) is not in this lane; the production data corrections
  (spec §12) and the browser smoke (§15) belong to the controller.
- **The comp-ui overlap.** Comp lane 3 (branch `comp-ui`) touches the same files. To keep the merge clean:
  - `src/api/espp.ts`: comp adds `apiLogged` / `Logged` imports and `updatePeriodLogged`. Task 1 adds
    them **byte-identically**, or reuses them if `main` already has them (Task 0 checks).
  - `src/api/loggedClients.test.ts`: comp appends rows at the END of `SIBLINGS`. This lane inserts its
    rows MID-table, after `updateRewardCategoryLogged`. A conflict on the `./espp` import line resolves
    as the union, alphabetical.
  - `src/types/api.ts`: comp inserts before `// --- calendar ---`. This lane edits the ESPP region, and
    appends the two calendar types at the END of the `CalendarEventType` union.
  - `src/guide/content/reference.tsx`: comp inserts `term-comp-review` after
    `term-qualifying-date-bargain-element`. This lane leaves that term untouched and inserts its six
    terms BEFORE it.
  - `src/guide/content/pages-income.tsx`: comp's hunks end above the ESPP card. Leave the ESPP card's
    `id`, `title`, `purpose`, `to`, `views` and card `keywords` lines alone; edit from `tasks:` down.
  - Do not touch `src/guide/content/start.tsx`.
- **House patterns: copy, don't invent.**
  - Logged writes: `apiLogged` → `Logged<T> = { data, batchId }`, then a toast with an Undo, then
    `undoBatch(batchId)`, and `toast.error(errorDetail(err))` on failure (`resetRow` in
    `EsppPage.tsx`).
  - Render-time state latch, never an effect (TryItPanel's `arrivedAt`).
  - No `setState` in an effect body, and no ref writes during render.
  - The clock fence: no `new Date()` outside `utils/months.ts` / `utils/productToday.ts`. Read today
    with `useProductToday()`.
- **Commits:** one per task, ending with the `Co-Authored-By` trailer shown. Do not push, merge or rebase.

### Decisions this plan makes where the spec is open

1. **Per-row `subscription_source`** is typed optional. The UI reads only `'assumed_reset'` from it.
2. **The payload-level FMV / price summaries** are read only as a fallback: the source line and the FMV
   column read the per-row `fmv_source`, and fall back to the payload level for a pre-batch payload.
3. **The modeler's reset warning** is composed client-side from `reset_watch` (`resetWatchLine`).
   **E1 must not also put it in `warnings`**, or it shows twice. Flag this at integration.
4. **`suggested_*` fields may echo the stored value.** A chip shows only when the suggestion differs:
   a later date, or a price more than half a cent away.
5. **Lots carry no suggested price** (§14), so a price warning is listed without a chip. Form 3922 is
   the authority; a blank price re-derives on save.
6. **"Use close" fixes the FMV only.** The server re-derives nothing else, and the price warning (if any)
   stays visible.
7. **Max ESPP's reason line** is the chip's title plus a drill-hint shown once the scenario sits on the
   chip's rate. Its "about $N over the cap" is display arithmetic on figures the chip already holds
   (salary × the next rate − the cap). That is a deliberate, labelled exception to rule 9, under the same
   licence as PacePanel's overflow line.
8. **Editing a lot keeps the qualifying date required.** "Blank = derive" is a create-only contract
   (§14 `LotIn`).
9. **A lot PATCH sends `purchase_date` / `qualifying_date` only when they changed**, so a stored early
   date never blocks an unrelated edit (§2).
10. **Rate warnings come from `GET /espp/periods`**, called best-effort: a failure hides the checks and
    nothing else.
11. **The two calendar types are not deadline types.** Their colour comes from the `espp` source; they
    rank right after `espp_purchase`.
12. **The what-if's default sale date** is computed client-side with the spec's rule. An override equal to
    the default is not written to the URL.
13. **The close chip moves the start too** when the first close is on a later day: the chip says so, and
    sets both fields.
14. **Withdrawal / enrollment guidance** lives in task watch lines, because the card watch is capped at 5.
15. **Offering writes reload the lots** (a lot's first qualifying day depends on its offering), and **lot
    writes re-run the model** (a recorded purchase is a model row).
16. **The Overview reset item fires 0–75 days ahead, inclusive.**
17. **A shares override equal to the whole lot is dropped**, and switching the leg's lot drops it.
18. **`updatePeriodLogged`** is reused if comp-ui has merged, else added byte-identically to comp-ui's,
    and pinned either way in `src/api/espp.test.ts`.

## File map

| File | Change | Task |
|---|---|---|
| `src/types/api.ts` | §14 fields (ESPP region, `EsppSaleIn`, `EsppSaleDetailOut`, `PaceItem`) | 1 |
| `src/types/api.ts` | `CalendarEventType` += `espp_withdrawal`, `espp_enrollment` | 16 |
| `src/api/espp.ts` | `fetchPeriods`, three logged PATCHes, `assumeReset` | 1 |
| `src/api/espp.test.ts` (new) | real-transport pins for the new clients | 1 |
| `src/api/loggedClients.test.ts` | two sibling rows | 1 |
| `src/testing/esppPolicyFixtures.ts` (new) | invented ACME fixtures | 1 |
| `src/pages/EsppPage.test.tsx`, `src/pages/EsppPage.charts.test.tsx` | mock lists, `fetchPeriods` default; new tests per task | 1, 3–6, 8–11 |
| `src/utils/espp.ts` + `.test.ts` (new) | date rule, half-cent guard, plan range, sentences | 2, 11 |
| `src/pages/EsppPage.tsx` | lot form, lot/offering/rate checks, reset flow, modeler, toggle, copy | 3–6, 8–11 |
| `src/components/espp/useLoggedFix.ts` (new) | the logged-fix hook | 4 |
| `src/components/espp/ResetWatchBanner.tsx` + `.test.tsx` (new) | the Summary banner | 6 |
| `src/components/espp/espp.css` | `.espp-checks`, `.espp-reset-toggle` | 4, 9 |
| `src/components/espp/LimitChainMeter.tsx` + test | unknown contributions | 7 |
| `src/components/espp/PositionStrip.tsx` + test | Purchase cost | 11 |
| `src/sandbox/decimal.ts` + test | `multiplyDecimals` | 12 |
| `src/components/paycheck/paycheckScenario.ts` + test | 25% track, `maxEsppPlan`, Max ESPP | 12 |
| `src/components/paycheck/TryItPanel.tsx` + test | slider, reason line | 12 |
| `src/components/paycheck/PacePanel.tsx` + test | basis words, hint | 13 |
| `src/pages/PaycheckPage.tsx` + test | advisory, range belt | 14 |
| `src/sandbox/scenarioUrl.ts` + test | `espp:<lot>[:<price>[:<shares>[:<date>]]]` | 15 |
| `src/components/taxes/taxScenario.ts` + test | body fields, `defaultEsppSaleDate` | 15 |
| `src/components/taxes/WhatIfPanel.tsx` + test | shares and date fields, two columns | 15 |
| `src/components/calendar/calendarView.ts` + test, `src/testing/calendarFixtures.ts` | labels, priority, fixture maps | 16 |
| `src/components/overview/attention.ts` + test | `espp-reset` | 17 |
| `src/guide/content/pages-income.tsx`, `src/guide/content/reference.tsx`, `src/guide/esppGuide.test.ts` (new) | guide, glossary | 18 |

## Existing tests that pin today's copy or behaviour (they change in the named task)

| Test | Why it changes | Task |
|---|---|---|
| `EsppPage.test.tsx` "prefills subscription and qualifying date on purchase-date entry" | the old anniversary rule; rewritten with ACME data | 3 |
| `EsppPage.test.tsx` "PATCHes the FULL lot row, and clears BOTH sold fields to un-sell one" | dates now travel only when changed: drop the two date keys from both expected bodies, rename | 3 |
| `EsppPage.test.tsx` "points the lots hint at the plan discount rather than a hardcoded 85%" | the note gains "rounded up to the cent" | 3 |
| `EsppPage.test.tsx` "offers the close-on-date chip and applies it only on click" | chip text becomes "first trading day close" | 5 |
| `EsppPage.test.tsx` "never asks for bars without an employer ticker, and offers no chip" | same text change | 5 |
| `EsppPage.test.tsx` "offers no chip when every bar is AFTER the typed start date" | the rule flips to on-or-after; replaced | 5 |
| `EsppPage.test.tsx` "bounds the contribution in the box's own vocabulary, not the fraction's" | 0–100 becomes the plan range; replaced | 10 |
| `PositionStrip.test.tsx`: the four `'Cost basis'` label pins and one test title | label becomes "Purchase cost" | 11 |
| `paycheckScenario.test.ts`: the `presets[2]` expectation in the cap-chip test, the "still clamps" case, and "sizes Max ESPP from the PRACTICAL cap" | 0.15 track → 0.25 plan, whole-percent floor | 12 |
| `TryItPanel.test.tsx` "the cap chips apply the server's targets…" | `espp_pct%3A0.15` → `0.25` | 12 |
| `PacePanel.test.tsx`: the `'autumn checks count toward next year'` assertion | the hint is rewritten | 13 |
| `PaycheckPage.test.tsx` "bounds a percent in the box's own vocabulary…" | it used ESPP % = 100, now outside the plan range; moved to the 401(k) box | 14 |
| `calendarView.test.ts`: `EVENT_TYPE_LABELS` and `CHIP_PRIORITY` lengths 12 | → 14 | 16 |

Everything else that touches these surfaces stays valid. That includes:
- the lot-write `fetchLots` counts;
- the offering-write test (now also reloads lots);
- the empty-offerings note pins `/No offerings yet/` and `/drive the Purchase model view/`;
- the source-line pins, whose payloads carry no per-row `fmv_source`, so the legacy wording stays;
- `taxScenario.test.ts`'s `espp_sales: [{ lot_id: 3 }]`;
- the PacePanel tick tooltip for a row without `soft_limit_basis`.

---

### Task 0: Preflight (no code)

**Files:** none.

- [ ] **Step 1: Check the base.** From Git Bash:

```bash
git -C C:/Users/edyli/personal-finance-dashboard status --short   # expect no output
git -C C:/Users/edyli/personal-finance-dashboard log --oneline -1 main
git -C C:/Users/edyli/personal-finance-dashboard grep -n "updatePeriodLogged" main -- src/api/espp.ts src/api/loggedClients.test.ts
git -C C:/Users/edyli/personal-finance-dashboard grep -n "term-comp-review" main -- src/guide/content/reference.tsx
```

Write down whether `updatePeriodLogged` is on `main`, as **COMP_MERGED = yes / no**. Task 1 branches on it.

- [ ] **Step 2: Create the worktree and its junction.** From PowerShell:

```powershell
git -C C:\Users\edyli\personal-finance-dashboard worktree add C:\Users\edyli\personal-finance-dashboard\.worktrees\espp-ui -b espp-ui main
New-Item -ItemType Junction -Path C:\Users\edyli\personal-finance-dashboard\.worktrees\espp-ui\node_modules -Target C:\Users\edyli\personal-finance-dashboard\node_modules
(Get-Item C:\Users\edyli\personal-finance-dashboard\.worktrees\espp-ui\node_modules -Force).Attributes
```

Expected: the attributes include `ReparsePoint`. If they do not, delete nothing, and stop.

- [ ] **Step 3: Baseline.** From the worktree root:

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx src/components/espp src/components/paycheck src/pages/PaycheckPage.test.tsx src/components/taxes src/sandbox src/components/calendar src/components/overview/attention.test.ts src/guide src/api/loggedClients.test.ts
npx tsc -p tsconfig.app.json --noEmit
```

Expected: everything green. Record the counts. If anything is red on the base, stop and report it before
writing code.

---

### Task 1: Wire types, API clients, invented fixtures

**Files:**
- Modify: `src/types/api.ts`
- Modify: `src/api/espp.ts`
- Create: `src/api/espp.test.ts`
- Modify: `src/api/loggedClients.test.ts`
- Create: `src/testing/esppPolicyFixtures.ts`
- Modify: `src/pages/EsppPage.test.tsx`, `src/pages/EsppPage.charts.test.tsx` (mock lists and one default)

- [ ] **Step 1: Write the failing tests.**

Create `src/api/espp.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACME_MODELER_2032, ACME_RATE_PERIOD } from '../testing/esppPolicyFixtures'
import { fetchModeler, fetchPeriods, updatePeriod, updatePeriodLogged } from './espp'

// The ESPP clients through the REAL transport (loggedClients.test.ts's posture): only fetch is
// stubbed, so each case pins the request its client builds.
const fetchMock = vi.fn()

/** Every call answers 200 with `body`, naming `batch` in X-Change-Batch when one is given. A fresh
 *  Response per call: a body can be read only once. */
function answer(body: unknown, batch?: string): void {
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: batch === undefined ? {} : { 'X-Change-Batch': batch },
      }),
  )
}

const sent = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: (init as RequestInit | undefined)?.method,
    body: (init as RequestInit | undefined)?.body,
  }))

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

describe('ESPP clients (2026-12-06 spec §14)', () => {
  it('lists the stored periods with a plain GET — the rate checks read it', async () => {
    answer([ACME_RATE_PERIOD])
    await expect(fetchPeriods()).resolves.toEqual([ACME_RATE_PERIOD])
    expect(sent()).toEqual([{ url: '/api/v1/espp/periods', method: undefined, body: undefined }])
  })

  it('asks the modeler for an assumed reset only when ticked', async () => {
    answer(ACME_MODELER_2032)
    await fetchModeler({ year: 2031, assumeReset: true })
    await fetchModeler({ assumeReset: false })
    await fetchModeler()
    expect(sent().map((call) => call.url)).toEqual([
      '/api/v1/espp/modeler?year=2031&assume_reset=true',
      '/api/v1/espp/modeler',
      '/api/v1/espp/modeler',
    ])
  })

  it('updatePeriodLogged sends what updatePeriod sends and names the batch', async () => {
    answer(ACME_RATE_PERIOD, 'b-7')
    await expect(updatePeriodLogged(53, { contribution_pct: '0.070000000' })).resolves.toEqual({
      data: ACME_RATE_PERIOD,
      batchId: 'b-7',
    })
    await updatePeriod(53, { contribution_pct: '0.070000000' })
    const [logged, plain] = sent()
    expect(logged).toEqual({
      url: '/api/v1/espp/periods/53',
      method: 'PATCH',
      body: JSON.stringify({ contribution_pct: '0.070000000' }),
    })
    expect(plain).toEqual(logged)
  })
})
```

In `src/api/loggedClients.test.ts`:

1. Change the `./espp` import to:
   `import { deleteLot, deleteOffering, deletePeriod, updateLot, updateLotLogged, updateOffering, updateOfferingLogged } from './espp'`.
   If COMP_MERGED = yes, the line already names `updatePeriod, updatePeriodLogged`: keep them, as the
   alphabetical union.
2. Insert these two rows into `SIBLINGS`, right after the `updateRewardCategoryLogged` row and before
   `putCalendarOverrideLogged`:

```ts
  [
    'updateLotLogged',
    () => updateLotLogged(31, { qualifying_date: '2032-09-04' }),
    () => updateLot(31, { qualifying_date: '2032-09-04' }),
    'PATCH',
    '/espp/lots/31',
    { qualifying_date: '2032-09-04' },
  ],
  [
    'updateOfferingLogged',
    () => updateOfferingLogged(22, { offering_start: '2030-09-03' }),
    () => updateOffering(22, { offering_start: '2030-09-03' }),
    'PATCH',
    '/espp/offerings/22',
    { offering_start: '2030-09-03' },
  ],
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/api/espp.test.ts src/api/loggedClients.test.ts
```

Expected: FAIL.
- `espp.test.ts` cannot resolve `../testing/esppPolicyFixtures`.
- `loggedClients.test.ts` fails with `updateLotLogged is not a function` (and `updateOfferingLogged`).

- [ ] **Step 3: Implement.**

**3a. `src/types/api.ts`.** Make these edits in place.

`EsppSaleIn` becomes:

```ts
export interface EsppSaleIn {
  lot_id: number
  sale_price?: string
  // 2026-12-06 spec §9: a slice of the lot (default: the whole lot), sold on a given day (default:
  // today in the current year, else Jan 1 of the what-if year — never earlier than today).
  shares?: string
  sale_date?: string
}
```

At the end of `EsppSaleDetailOut`, after `warnings: string[]`, add:

```ts
  // 2026-12-06 spec §9. OPTIONAL: a pre-batch payload has neither, and the legs table dashes them.
  sale_date?: string
  adjusted_basis?: string // price × shares + ordinary income — the basis Form 8949 reports
```

In `EsppLotOut`, after `avg_paid_to_date?: string | null`, add:

```ts
  // --- the policy checks (2026-12-06 spec §2, §4). OPTIONAL like the anatomy above: a warm
  // snapshot from before the batch has none, and the page then lists no checks.
  // The first qualifying day the covering offering implies; null when no offering covers it.
  derived_qualifying_date?: string | null
  // The stored close on purchase_date, 5dp; null when the history does not reach it.
  suggested_fmv?: string | null
  warnings?: string[]
```

`EsppLotCreate` becomes:

```ts
export interface EsppLotCreate {
  purchase_date: string
  // OMITTED on create = the server derives the first qualifying day from the covering offering
  // (2026-12-06 spec §2); a typed date earlier than that is a 422, a later one is kept.
  qualifying_date?: string
  shares: string
  subscription_price: string
  purchase_fmv: string
  // Omitted (or null) means "derive it" — the server prices the plan discount on the lower of
  // subscription_price and purchase_fmv, rounded UP to the cent (2026-12-06 spec §4).
  purchase_price?: string | null
  // The disposition pair must be set (or cleared) together.
  sold_date?: string | null
  sold_price?: string | null
  notes?: string | null
}
```

In `EsppLotsResponse`, after `totals?: EsppLotTotals`, add:

```ts
  // 2026-12-06 spec §5 — the Summary banner's source. OPTIONAL: absent before the batch.
  reset_watch?: EsppResetWatchOut
```

`EsppOfferingOut` becomes:

```ts
export interface EsppOfferingOut {
  id: number
  offering_start: string
  // Numeric(14,5) — render verbatim (kind="plain" column), never formatCurrency's 2dp.
  subscription_price: string
  notes: string | null
  // --- the first-trading-day checks (2026-12-06 spec §3). OPTIONAL: absent before the batch.
  warnings?: string[]
  suggested_start?: string | null // the first trading day, when the stored start was not one
  suggested_price?: string | null // the close on the (suggested) grant date, 5dp
}
```

`EsppPeriodOut` becomes:

```ts
export interface EsppPeriodOut {
  id: number
  label: string
  period_start: string
  period_end: string
  semi_annual_base: string
  additional_payments: string
  contribution_pct: string // 9dp
  // --- the paycheck comparison (2026-12-06 spec §7), set only on a period that has not purchased.
  profile_pct?: string | null // 9dp: the ESPP participant's profile in force at period_start
  rate_warning?: string | null
}
```

Right after `export type EsppPeriodUpdate = Partial<EsppPeriodCreate>`, add:

```ts
// --- the price reset watch (2026-12-06 spec §5) and per-purchase FMV provenance (§6)

export type EsppFmvSource = 'lot' | 'close' | 'override' | 'quote'

// The next purchase's covering subscription price against the latest quote, when the quote is lower.
export interface EsppResetBelow {
  purchase_date: string
  subscription_price: string
  quote: string
  gap_pct: string // (quote − subscription) ÷ subscription, a negative fraction
}

// One past purchase that closed below its subscription price with no offering starting after it.
export interface EsppResetSuggestion {
  after_purchase: string
  offering_start: string // the first trading day on or after the 1st of the next month
  subscription_price: string | null // that day's close; null when the history lacks it
}

export interface EsppResetWatchOut {
  below_subscription: EsppResetBelow | null
  suggested_offerings: EsppResetSuggestion[]
}
```

In `EsppModelerPeriod`, replace the block from `// --- computed chain (espp_calc.run_modeler)` through
`value_25k: string` with:

```ts
  // --- computed chain (espp_calc.run_modeler). The five cash figures are null ONLY on a recorded
  // purchase whose contributions were never stored (contribution_known false, spec §6).
  eligible_earnings: string
  contribution: string | null
  available: string | null
  purchase_price: string
  shares_before_limit: string
  unused_25k: string // remaining limit at the START of this period
  max_shares_25k: string
  over_limit: boolean
  shares: string
  cost: string | null
  carry_forward_out: string | null
  refund: string | null
  value_25k: string
  // --- per purchase since 2026-12-06 spec §6. OPTIONAL: a warm snapshot from before the batch
  // has none, and the table then prints the year's FMV with no provenance.
  purchase_fmv?: string // 5dp
  fmv_source?: EsppFmvSource
  recorded?: boolean // a lot exists on this purchase date: shares and price are the lot's
  contribution_known?: boolean
  illustrative?: boolean // a year with no stored period and no lot repeats the latest stored one
  subscription_source?: 'override' | 'offering' | 'latest_price' | 'assumed_reset'
```

In `EsppModelerTotals`, after `total_refund?: string`, add:

```ts
  // 2026-12-06 spec §6: false when a recorded purchase's contributions are unknown — the
  // contribution and refund totals then sum the known periods only.
  contributions_complete?: boolean
```

In `EsppModelerOut`:
- `price_source: 'params' | 'latest_price'` becomes `price_source: 'params' | 'latest_price' | 'mixed'`.
- `fmv_source: 'override' | 'latest_price'` becomes `fmv_source: 'override' | 'latest_price' | 'mixed'`.
- After `totals: EsppModelerTotals`, add:

```ts
  // 2026-12-06 spec §5. OPTIONAL: absent before the batch.
  assume_reset?: boolean
  reset_watch?: EsppResetWatchOut
```

In `PaceItem`, right after the `soft_ratio?` line, add:

```ts
  /** ESPP only (2026-12-06 spec §8): what the practical cap assumed — today's quote, when it is
   *  below the subscription price, or the subscription price. */
  soft_limit_basis?: 'quote' | 'subscription' | null
```

**3b. `src/api/espp.ts`.**

- If COMP_MERGED = no, replace the first line with these two lines (byte-identical to comp-ui's):

```ts
import { api, apiDeleteLogged, apiLogged } from './client'
import type { Logged } from './client'
```

- After `updateLot`, add:

```ts
// updateLot plus the change batch it recorded (2026-12-06 spec §2, §4): the lot checks' one-click
// fixes ("Use <date>", "Use close") toast an Undo for exactly that batch.
export function updateLotLogged(id: number, body: EsppLotUpdate): Promise<Logged<EsppLotOut>> {
  return apiLogged<EsppLotOut>(`/espp/lots/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}
```

- After `updateOffering`, add:

```ts
// updateOffering plus its batch (2026-12-06 spec §3): the offering checks' fixes toast an Undo.
export function updateOfferingLogged(
  id: number,
  body: EsppOfferingUpdate,
): Promise<Logged<EsppOfferingOut>> {
  return apiLogged<EsppOfferingOut>(`/espp/offerings/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}
```

- Replace the four-line `// --- periods ---` comment with the following:

```ts
// --- periods ---
// The modeler payload is still the period EDITOR's list (stored rows and derived slot-fillers
// together). The plain list serves one reader: each stored period's paycheck-rate check
// (2026-12-06 spec §7, profile_pct / rate_warning), which the modeler rows do not carry.

export function fetchPeriods(): Promise<EsppPeriodOut[]> {
  return api<EsppPeriodOut[]>('/espp/periods')
}
```

- If COMP_MERGED = no, add after `updatePeriod` (byte-identical to comp-ui's):

```ts
// updatePeriod plus the change batch it recorded (contract C2): the comp review follow-up chip
// moves a period's eligible pay from outside the ESPP page, so its toast needs the batch for an Undo.
export function updatePeriodLogged(id: number, body: EsppPeriodUpdate): Promise<Logged<EsppPeriodOut>> {
  return apiLogged<EsppPeriodOut>(`/espp/periods/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}
```

- Replace the `ModelerParams` comment and interface with:

```ts
// The knobs are OVERRIDES, and blank is the smart default (2026-12-06 spec §6).
// - Leave subscription_price out: every purchase is priced from the offering covering its purchase
//   date, falling back to the ticker's latest quote where none does.
// - Leave purchase_fmv out: each purchase takes its recorded lot's FMV, else its purchase-day close,
//   else — for one still ahead — the latest quote. A typed FMV moves only the purchases still ahead.
// - `year` selects the calendar year by period_end and defaults to the current one. An empty year is
//   a full derived plan, never a 404.
// - `assumeReset` asks for spec §5's what-if: the plan's reset rule, priced.
export interface ModelerParams {
  subscriptionPrice?: string
  purchaseFmv?: string
  carryForward?: string
  year?: number
  assumeReset?: boolean
}
```

- In `fetchModeler`, after the `year` line, add:

```ts
  // Only when ticked: an unticked run's URL stays byte-identical to the pre-batch one.
  if (params.assumeReset) query.set('assume_reset', 'true')
```

**3c. Create `src/testing/esppPolicyFixtures.ts`:**

```ts
// Invented ESPP figures for the 2026-12-06 policy-conformance lane
// (docs/superpowers/specs/2026-12-06-espp-policy-conformance-design.md). The repo is public: every
// figure here is made up, and the comments are the whole derivation.
//
// The plan: employer ticker ACME, a 15% discount on the lower of the subscription price and the
// purchase FMV, rounded UP to the cent.
// Calendar facts used:
// - 2030-09-02 and 2031-09-01 are Labor Day (Mondays);
// - 2031-03-01 is a Saturday;
// - 2031-02-28, 2031-08-29 and 2032-02-27 are Fridays (the last trading days of their months);
// - 2032-03-01 is a Monday.
import type {
  EsppLotOut,
  EsppLotsResponse,
  EsppModelerOut,
  EsppModelerPeriod,
  EsppOfferingOut,
  EsppPeriodOut,
  EsppResetWatchOut,
  PricePoint,
} from '../types/api'

// Offering 1 starts on its first trading day, Tue 2030-09-03, at that day's close.
export const ACME_OFFERING: EsppOfferingOut = {
  id: 21,
  offering_start: '2030-09-03',
  subscription_price: '104.50000',
  notes: null,
  warnings: [],
  suggested_start: null,
  suggested_price: null,
}

// The same offering as a user might have typed it: on the Labor Day holiday, at a price that is no
// close. Both of the server's checks fire.
export const HOLIDAY_OFFERING: EsppOfferingOut = {
  id: 22,
  offering_start: '2030-09-02',
  subscription_price: '104.00000',
  notes: null,
  warnings: [
    "2030-09-02 was not a trading day — the offering's grant date is its first trading day, 2030-09-03",
    'Subscription price is the close on the grant date: 104.50000 on 2030-09-03',
  ],
  suggested_start: '2030-09-03',
  suggested_price: '104.50000',
}

// Fri, (Mon holiday), Tue, Wed.
export const ACME_BARS: PricePoint[] = [
  { d: '2030-08-30', c: '103.20' },
  { d: '2030-09-03', c: '104.50' },
  { d: '2030-09-04', c: '105.10' },
]

// "Today" for the payloads below is 2031-11-14 (quoted_at); the quote is 92.10.

// Feb 2031 purchase: 60 sh, FMV 96.80 < sub 104.50, price = ceil2(0.85 × 96.80) = 82.28.
// cost 60 × 82.28 = 4936.80; market 60 × 92.10 = 5526.00; gain 589.20; gain_pct 9.82 / 82.28.
// First qualifying day: max(2032-09-03, 2032-02-28) + 1 = 2032-09-04, 295 days after 2031-11-14.
// fmv_value 60 × 96.80 = 5808.00; bargain 5808.00 − 4936.80 = 871.20, all discount (sub > FMV);
// appreciation 5526.00 − 5808.00 = −282.00.
export const ACME_FEB_LOT: EsppLotOut = {
  id: 30,
  purchase_date: '2031-02-28',
  qualifying_date: '2032-09-04',
  shares: '60.0000',
  subscription_price: '104.50000',
  purchase_fmv: '96.80000',
  purchase_price: '82.28000',
  sold_date: null,
  sold_price: null,
  notes: null,
  cost_basis: '4936.80',
  market_value: '5526.00',
  gain_amount: '589.20',
  gain_pct: '0.119348',
  qualified: false,
  days_until_qualified: 295,
  is_sold: false,
  fmv_value: '5808.00',
  bargain_element: '871.20',
  lookback_component: '0.00',
  discount_component: '871.20',
  appreciation: '-282.00',
  avg_paid_to_date: '82.28000',
  derived_qualifying_date: '2032-09-04',
  suggested_fmv: '96.80000',
  warnings: [],
}

// Aug 2031 purchase, stored with two mistakes the checks catch:
// - the qualifying date at the bare anniversary, 2032-09-03 (the first qualifying day is 2032-09-04);
// - an FMV of 95.20 where the purchase-day close was 95.60.
// Priced as stored: ceil2(0.85 × 95.20) = 80.92 (exact). cost 40 × 80.92 = 3236.80;
// market 40 × 92.10 = 3684.00; gain 447.20; gain_pct 11.18 / 80.92; 294 days to 2032-09-03.
// fmv_value 3808.00; bargain 571.20; appreciation −124.00; avg paid (4936.80 + 3236.80) / 100.
export const ACME_AUG_LOT: EsppLotOut = {
  id: 31,
  purchase_date: '2031-08-29',
  qualifying_date: '2032-09-03',
  shares: '40.0000',
  subscription_price: '104.50000',
  purchase_fmv: '95.20000',
  purchase_price: '80.92000',
  sold_date: null,
  sold_price: null,
  notes: null,
  cost_basis: '3236.80',
  market_value: '3684.00',
  gain_amount: '447.20',
  gain_pct: '0.138161',
  qualified: false,
  days_until_qualified: 294,
  is_sold: false,
  fmv_value: '3808.00',
  bargain_element: '571.20',
  lookback_component: '0.00',
  discount_component: '571.20',
  appreciation: '-124.00',
  avg_paid_to_date: '81.73600',
  derived_qualifying_date: '2032-09-04',
  suggested_fmv: '95.60000',
  warnings: [
    'Qualifies on 2032-09-04, not 2032-09-03 — the rule is more than 1 and 2 years',
    'Purchase FMV is the close on the purchase date: 95.60000',
  ],
}

// Next purchase Fri 2032-02-27; quote 92.10 < 104.50; gap = −12.40 / 104.50 = −0.118660.
// Both past purchases closed below 104.50 with no offering after them. The next offerings would
// start on the first trading days of March and September 2031: Mon 03-03 (03-01 is a Saturday)
// and Tue 09-02 (09-01 is Labor Day).
export const ACME_WATCH: EsppResetWatchOut = {
  below_subscription: {
    purchase_date: '2032-02-27',
    subscription_price: '104.50000',
    quote: '92.10',
    gap_pct: '-0.118660',
  },
  suggested_offerings: [
    { after_purchase: '2031-02-28', offering_start: '2031-03-03', subscription_price: '97.40000' },
    { after_purchase: '2031-08-29', offering_start: '2031-09-02', subscription_price: '95.10000' },
  ],
}

// Held totals: shares 100; cost 4936.80 + 3236.80 = 8173.60; fmv 5808.00 + 3808.00 = 9616.00;
// market 5526.00 + 3684.00 = 9210.00; gain 1036.40 (÷ 8173.60 = 0.126798); bargain 1442.40;
// appreciation −406.00; avg paid 81.73600.
export const ACME_LOTS: EsppLotsResponse = {
  espp_ticker: 'ACME',
  current_price: '92.10',
  quoted_at: '2031-11-14T21:00:00Z',
  lots: [ACME_FEB_LOT, ACME_AUG_LOT],
  totals: {
    held: {
      lots: 2,
      shares: '100.0000',
      cost_basis: '8173.60',
      fmv_value: '9616.00',
      market_value: '9210.00',
      gain_amount: '1036.40',
      gain_pct: '0.126798',
      bargain_element: '1442.40',
      lookback_component: '0.00',
      discount_component: '1442.40',
      appreciation: '-406.00',
      avg_paid: '81.73600',
    },
    sold: { lots: 0, shares: '0.0000', cost_basis: '0.00', proceeds: '0.00', gain_amount: '0.00' },
  },
  reset_watch: ACME_WATCH,
}

// --- the 2031 modeler year: both purchases recorded as lots

// Recorded, contributions never stored: the cash fields are null. The limit row still counts it:
// value_25k = 60 × 104.50 = 6270.00; max = floor(25000 / 104.50) = 239.
export const ACME_ROW_FEB_2031: EsppModelerPeriod = {
  id: null,
  stored: false,
  label: 'Sep 2030–Feb 2031',
  period_start: '2030-09-01',
  period_end: '2031-02-28',
  semi_annual_base: '0.00',
  additional_payments: '0.00',
  contribution_pct: '0.000000000',
  subscription_price: '104.50000',
  offering_start: '2030-09-03',
  eligible_earnings: '0.00',
  contribution: null,
  available: null,
  purchase_price: '82.28',
  shares_before_limit: '60',
  unused_25k: '25000.00',
  max_shares_25k: '239',
  over_limit: false,
  shares: '60',
  cost: null,
  carry_forward_out: null,
  refund: null,
  value_25k: '6270.00',
  purchase_fmv: '96.80000',
  fmv_source: 'lot',
  recorded: true,
  contribution_known: false,
  illustrative: false,
  subscription_source: 'offering',
}

// Recorded AND stored (period 52): 10% of 32368.00 = 3236.80 buys floor(3236.80 / 80.92) = 40 sh
// for exactly 3236.80. Unused at the start = 25000 − 6270 = 18730.00; max floor(18730 / 104.50) = 179;
// value 40 × 104.50 = 4180.00.
export const ACME_ROW_AUG_2031: EsppModelerPeriod = {
  id: 52,
  stored: true,
  label: 'Mar–Aug 2031',
  period_start: '2031-03-01',
  period_end: '2031-08-29',
  semi_annual_base: '32368.00',
  additional_payments: '0.00',
  contribution_pct: '0.100000000',
  subscription_price: '104.50000',
  offering_start: '2030-09-03',
  eligible_earnings: '32368.00',
  contribution: '3236.80',
  available: '3236.80',
  purchase_price: '80.92',
  shares_before_limit: '40',
  unused_25k: '18730.00',
  max_shares_25k: '179',
  over_limit: false,
  shares: '40',
  cost: '3236.80',
  carry_forward_out: '0.00',
  refund: '0.00',
  value_25k: '4180.00',
  purchase_fmv: '95.20000',
  fmv_source: 'lot',
  recorded: true,
  contribution_known: true,
  illustrative: false,
  subscription_source: 'offering',
}

// Totals: 25k used 6270 + 4180 = 10450.00, left 14550.00; shares 100; FMV 9616.00 (as the lots).
// Known contributions only: 3236.80 out of pocket and contributed, 0.00 refunded.
export const ACME_MODELER_2031: EsppModelerOut = {
  year: 2031,
  espp_ticker: 'ACME',
  price_source: 'latest_price',
  subscription_source: 'offering',
  fmv_source: 'latest_price',
  quoted_at: '2031-11-14T21:00:00Z',
  subscription_price: null,
  purchase_fmv: '92.10',
  carry_forward: '0.00',
  discount_pct: '0.15',
  available_years: [2031, 2032],
  warnings: [],
  periods: [ACME_ROW_FEB_2031, ACME_ROW_AUG_2031],
  totals: {
    total_25k_value: '10450.00',
    out_of_pocket_cost: '3236.80',
    fmv_of_shares: '9616.00',
    remaining_25k: '14550.00',
    total_shares: '100',
    total_contribution: '3236.80',
    total_refund: '0.00',
    contributions_complete: false,
  },
  assume_reset: false,
  reset_watch: ACME_WATCH,
}

// --- the 2032 modeler year: both purchases still ahead, priced at the quote

// Stored period 53 at 10% of 33000.00 = 3300.00. Price = ceil2(0.85 × min(104.50, 92.10)) =
// ceil2(78.285) = 78.29; floor(3300.00 / 78.29) = 42 sh for 3288.18; carry 11.82; value 42 × 104.50 =
// 4389.00.
export const ACME_ROW_FEB_2032: EsppModelerPeriod = {
  id: 53,
  stored: true,
  label: 'Sep 2031–Feb 2032',
  period_start: '2031-09-01',
  period_end: '2032-02-27',
  semi_annual_base: '33000.00',
  additional_payments: '0.00',
  contribution_pct: '0.100000000',
  subscription_price: '104.50000',
  offering_start: '2030-09-03',
  eligible_earnings: '33000.00',
  contribution: '3300.00',
  available: '3300.00',
  purchase_price: '78.29',
  shares_before_limit: '42',
  unused_25k: '25000.00',
  max_shares_25k: '239',
  over_limit: false,
  shares: '42',
  cost: '3288.18',
  carry_forward_out: '11.82',
  refund: '0.00',
  value_25k: '4389.00',
  purchase_fmv: '92.10',
  fmv_source: 'quote',
  recorded: false,
  contribution_known: true,
  illustrative: false,
  subscription_source: 'offering',
}

// Derived slot-filler (no id): 3300.00 + carry 11.82 = 3311.82 available; floor(3311.82 / 78.29) = 42
// for 3288.18; carry 23.64. Unused 25000 − 4389 = 20611.00; max floor(20611 / 104.50) = 197.
export const ACME_ROW_AUG_2032: EsppModelerPeriod = {
  ...ACME_ROW_FEB_2032,
  id: null,
  stored: false,
  label: 'Mar–Aug 2032',
  period_start: '2032-03-01',
  period_end: '2032-08-31',
  available: '3311.82',
  unused_25k: '20611.00',
  max_shares_25k: '197',
  carry_forward_out: '23.64',
}

// Totals: 25k used 4389 × 2 = 8778.00, left 16222.00; 84 sh; cost 3288.18 × 2 = 6576.36;
// FMV 84 × 92.10 = 7736.40; contributed 6600.00.
export const ACME_MODELER_2032: EsppModelerOut = {
  ...ACME_MODELER_2031,
  year: 2032,
  periods: [ACME_ROW_FEB_2032, ACME_ROW_AUG_2032],
  totals: {
    total_25k_value: '8778.00',
    out_of_pocket_cost: '6576.36',
    fmv_of_shares: '7736.40',
    remaining_25k: '16222.00',
    total_shares: '84',
    total_contribution: '6600.00',
    total_refund: '0.00',
    contributions_complete: true,
  },
}

// assume_reset=true: the Feb 2032 FMV (92.10) is below 104.50, so the August purchase prices from an
// assumed offering at 92.10 granted Mon 2032-03-01. Same price (78.29) and shares (42), but the limit
// counts 42 × 92.10 = 3868.20 and max = floor(20611 / 92.10) = 223. Used 4389 + 3868.20 = 8257.20,
// left 16742.80.
export const ACME_MODELER_2032_RESET: EsppModelerOut = {
  ...ACME_MODELER_2032,
  subscription_source: 'mixed',
  assume_reset: true,
  periods: [
    ACME_ROW_FEB_2032,
    {
      ...ACME_ROW_AUG_2032,
      subscription_price: '92.10000',
      offering_start: '2032-03-01',
      subscription_source: 'assumed_reset',
      max_shares_25k: '223',
      value_25k: '3868.20',
    },
  ],
  totals: { ...ACME_MODELER_2032.totals, total_25k_value: '8257.20', remaining_25k: '16742.80' },
}

// Period 53 as GET /espp/periods lists it: stored at 10%, while the paycheck deducts 7%.
export const ACME_RATE_PERIOD: EsppPeriodOut = {
  id: 53,
  label: 'Sep 2031–Feb 2032',
  period_start: '2031-09-01',
  period_end: '2032-02-27',
  semi_annual_base: '33000.00',
  additional_payments: '0.00',
  contribution_pct: '0.100000000',
  profile_pct: '0.070000000',
  rate_warning: 'This period is stored at 10% but your paycheck deducts 7%',
}
```

**3d. Mock lists.**
- In `src/pages/EsppPage.test.tsx`, add four entries to the `vi.mock('../api/espp', …)` factory:
  `fetchPeriods: vi.fn(), updateLotLogged: vi.fn(), updateOfferingLogged: vi.fn(), updatePeriodLogged: vi.fn(),`.
- Add `fetchPeriods` to the `../api/espp` import list.
- In `beforeEach`, after the `fetchModeler` default, add:

```ts
  // Best-effort since 2026-12-06 spec §7 — the rate checks' list; empty means no checks.
  vi.mocked(fetchPeriods).mockResolvedValue([])
```

- In `src/pages/EsppPage.charts.test.tsx`, do the same three things:
  - add the four entries to the compact factory;
  - add `fetchPeriods` to its `../api/espp` import;
  - add `vi.mocked(fetchPeriods).mockResolvedValue([])` to its `beforeEach`.

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/api/espp.test.ts src/api/loggedClients.test.ts src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx src/components/espp
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/types/api.ts src/api/espp.ts src/api/espp.test.ts src/api/loggedClients.test.ts src/testing/esppPolicyFixtures.ts src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx
```

Expected: PASS. The page suites are unchanged in behaviour: the nullable chain fields still type-check,
because every reader goes through `formatCurrency` / `Number`.

- [ ] **Step 5: Commit.**

```bash
git add src/types/api.ts src/api/espp.ts src/api/espp.test.ts src/api/loggedClients.test.ts src/testing/esppPolicyFixtures.ts src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx
git commit -m "feat(espp-ui): wire types, clients and invented fixtures for the policy contract" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 2: `src/utils/espp.ts` — the rules the page applies before the server answers

**Files:**
- Create: `src/utils/espp.ts`, `src/utils/espp.test.ts`

- [ ] **Step 1: Write the failing test.** Create `src/utils/espp.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { ACME_WATCH } from '../testing/esppPolicyFixtures'
import {
  ESPP_RATE_RANGE,
  anniversary,
  differsByMoreThanHalfCent,
  firstQualifyingDay,
  isPlanRate,
  resetWatchLine,
  resetWatchSentence,
} from './espp'

const below = ACME_WATCH.below_subscription!

describe('firstQualifyingDay — rule H, the four cases of spec §2', () => {
  it.each([
    // max(2032-09-03, 2032-08-29) + 1
    ['2031-08-29', '2030-09-03', '2032-09-04'],
    // max(2032-09-03, 2033-02-27) + 1
    ['2032-02-27', '2030-09-03', '2033-02-28'],
    // max(2033-09-02, 2033-02-28) + 1 — the Feb 29 purchase's anniversary is Feb 28
    ['2032-02-29', '2031-09-02', '2033-09-03'],
    // max(2032-03-01, 2033-02-28) + 1
    ['2032-02-29', '2030-03-01', '2033-03-01'],
  ])('purchase %s, grant %s → %s', (purchase, grant, expected) => {
    expect(firstQualifyingDay(purchase, grant)).toBe(expected)
  })
})

describe('anniversary', () => {
  it('lands a Feb 29 on Feb 28 in a non-leap year, and keeps it in a leap year', () => {
    expect(anniversary('2032-02-29', 1)).toBe('2033-02-28')
    expect(anniversary('2032-02-29', 4)).toBe('2036-02-29')
    expect(anniversary('2030-09-03', 2)).toBe('2032-09-03')
  })
})

describe('differsByMoreThanHalfCent — a chip never offers a no-op', () => {
  it('compares 5dp prices exactly, in either direction', () => {
    expect(differsByMoreThanHalfCent('95.60000', '95.20000')).toBe(true)
    expect(differsByMoreThanHalfCent('104.50000', '104.505')).toBe(false) // exactly half a cent
    expect(differsByMoreThanHalfCent('104.50000', '104.49')).toBe(true)
    expect(differsByMoreThanHalfCent('96.80000', '96.80')).toBe(false)
  })
})

describe('isPlanRate — 0, or 1–25 on the human scale (spec §7)', () => {
  it('accepts the plan range and not participating', () => {
    for (const ok of ['0', '1', '25', '12.5']) expect(isPlanRate(ok), ok).toBe(true)
    for (const bad of ['0.5', '25.01', '30']) expect(isPlanRate(bad), bad).toBe(false)
  })

  it('words the refusal as the server does', () => {
    expect(ESPP_RATE_RANGE).toBe('ESPP contributions are 1–25% of eligible pay — or 0 to not participate')
  })
})

describe('the reset-watch sentences (spec §5)', () => {
  it('says what the watch saw and whose rule decides', () => {
    expect(resetWatchSentence('ACME', below)).toBe(
      "ACME $92.10 is below your $104.50 subscription price. If the Feb 27, 2032 purchase closes below it, the plan's reset rule may move you to the next offering — check your plan's price-reset page.",
    )
    expect(resetWatchSentence(null, below).startsWith('The quote $92.10 is below')).toBe(true)
  })

  it('has a shorter form for the Purchase model card', () => {
    expect(resetWatchLine('ACME', below)).toBe(
      'ACME $92.10 is below the $104.50 subscription price — the Feb 27, 2032 purchase may trigger a price reset.',
    )
  })
})
```

- [ ] **Step 2: Run it and see it fail.**

```bash
npx vitest run --no-cache src/utils/espp.test.ts
```

Expected: FAIL. The import `./espp` cannot be resolved.

- [ ] **Step 3: Implement.** Create `src/utils/espp.ts`:

```ts
// ESPP plan rules the page applies BEFORE the server answers (2026-12-06 ESPP policy spec §2, §5,
// §7): date prefills, the half-cent guard on suggestion chips, the plan's rate range, and the
// sentences more than one surface says. Prefills and guards only — the server re-derives and
// re-checks everything it stores, and every displayed figure stays the server's.
import { compareDecimals, subtractDecimals } from '../sandbox/decimal'
import type { EsppResetBelow } from '../types/api'
import { formatCurrency, formatDate } from './format'
import { addDays } from './months'

/** The same month and day `years` later; a Feb 29 lands on Feb 28 in a non-leap year (rule H). */
export function anniversary(iso: string, years: number): string {
  const [y, m, d] = iso.split('-')
  const year = Number(y) + years
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const day = m === '02' && d === '29' && !leap ? '28' : d
  return `${year}-${m}-${day}`
}

/** The first day a sale qualifies (rule H): MORE than 2 years after the grant date and more than
 *  1 year after the purchase — the later anniversary, plus one day. The grant date is the covering
 *  offering's start, its first trading day. */
export function firstQualifyingDay(purchaseDate: string, grantDate: string): string {
  const byGrant = anniversary(grantDate, 2)
  const byPurchase = anniversary(purchaseDate, 1)
  return addDays(byGrant > byPurchase ? byGrant : byPurchase, 1)
}

/** True when two prices differ by MORE than half a cent: the server's own tolerance for a stored
 *  price against a stored close (spec §3, §4), so a suggestion chip never offers a no-op. */
export function differsByMoreThanHalfCent(a: string, b: string): boolean {
  const gap = subtractDecimals(a, b)
  const magnitude = gap.startsWith('-') ? gap.slice(1) : gap
  return compareDecimals(magnitude, '0.005') > 0
}

/** Spec §7's range, in the server's 422 words, so the client belts and the backstop agree. */
export const ESPP_RATE_RANGE = 'ESPP contributions are 1–25% of eligible pay — or 0 to not participate'

/** Spec §7's advisory under the paycheck profile's ESPP box. */
export const ESPP_RATE_ADVISORY =
  'Raise your rate in open enrollment for the next period; outside it you may lower it once per period. A change never moves your subscription price.'

/** A contribution rate on the HUMAN scale ("7" = 7%) inside the plan's range: 0 (not
 *  participating) or 1–25 (spec §7). The caller has already refused anything that is not a number. */
export function isPlanRate(percent: string): boolean {
  const value = percent.trim()
  if (compareDecimals(value, '0') === 0) return true
  return compareDecimals(value, '1') >= 0 && compareDecimals(value, '25') <= 0
}

/** The Summary banner's sentence (spec §5): what the watch saw, and whose rule decides. */
export function resetWatchSentence(ticker: string | null, below: EsppResetBelow): string {
  return `${ticker ?? 'The quote'} ${formatCurrency(below.quote)} is below your ${formatCurrency(
    below.subscription_price,
  )} subscription price. If the ${formatDate(below.purchase_date)} purchase closes below it, the plan's reset rule may move you to the next offering — check your plan's price-reset page.`
}

/** The same warning, shorter, for the Purchase model card (spec §5). */
export function resetWatchLine(ticker: string | null, below: EsppResetBelow): string {
  return `${ticker ?? 'The quote'} ${formatCurrency(below.quote)} is below the ${formatCurrency(
    below.subscription_price,
  )} subscription price — the ${formatDate(below.purchase_date)} purchase may trigger a price reset.`
}
```

- [ ] **Step 4: Run it and see it pass.**

```bash
npx vitest run --no-cache src/utils/espp.test.ts src/utils/months.test.ts
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/utils/espp.ts src/utils/espp.test.ts
```

Expected: PASS. The clock fence stays green: the only date arithmetic is `addDays`, which lives in
`utils/months.ts`.

- [ ] **Step 5: Commit.**

```bash
git add src/utils/espp.ts src/utils/espp.test.ts
git commit -m "feat(espp-ui): first qualifying day, plan range and reset sentences in utils/espp" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 3: Lot form — prefill the first qualifying day; blank on create; dates only when changed

**Files:**
- Modify: `src/pages/EsppPage.tsx` (imports; delete `addYearsIso`; `coverage`; `LotsPanel`)
- Modify: `src/pages/EsppPage.test.tsx`

- [ ] **Step 1: Write the failing tests.** In `src/pages/EsppPage.test.tsx`:

1. Add this import below the existing fixture imports:
   `import { ACME_LOTS, ACME_OFFERING } from '../testing/esppPolicyFixtures'`.
   Later tasks extend this line.
2. Replace the whole test `'prefills subscription and qualifying date on purchase-date entry'` with the
   first test below. Its data is invented, so none of the old figures survive.
3. Append the other four tests in a new block at the end of the file.

```tsx
  it('prefills subscription and the FIRST QUALIFYING DAY on purchase-date entry', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(fetchOfferings).mockResolvedValue([ACME_OFFERING])
    renderPage('/espp?section=lots')
    // The offerings feed is what the prefill reads — wait for its one row to land.
    await screen.findByText('through Sep 3, 2032')

    type('Purchase date', '2031-08-29')

    // The covering offering's price, verbatim at 5dp (kind="plain", no money echo).
    expect(field('Subscription').value).toBe('104.50000')
    // Rule H: the day AFTER the later of grant + 2y (2032-09-03) and purchase + 1y (2032-08-29).
    expect(field('Qualifying date').value).toBe('2032-09-04')

    // Prefill, not authority: an edited box is never re-written by a second date change.
    type('Subscription', '50')
    type('Purchase date', '2032-02-27')
    expect(field('Subscription').value).toBe('50')
    expect(field('Qualifying date').value).toBe('2032-09-04')
  })
```

```tsx
describe('EsppPage — the lot form follows rule H (2026-12-06 spec §2)', () => {
  it('lets a NEW lot leave the qualifying date blank — the POST omits it for the server to derive', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(fetchOfferings).mockResolvedValue([ACME_OFFERING])
    renderPage('/espp?section=lots')
    await screen.findByText('through Sep 3, 2032')

    type('Purchase date', '2031-08-29')
    type('Qualifying date', '') // clear the prefill: blank means "the server derives it"
    type('Shares', '40')
    type('FMV', '95.60')
    fireEvent.click(screen.getByRole('button', { name: 'Add lot' }))

    await waitFor(() => expect(vi.mocked(createLot)).toHaveBeenCalledTimes(1))
    const body = vi.mocked(createLot).mock.calls[0][0]
    expect('qualifying_date' in body).toBe(false)
    expect(body).toEqual({
      purchase_date: '2031-08-29',
      shares: '40',
      subscription_price: '104.50000',
      purchase_fmv: '95.60',
      notes: null,
    })
  })

  it('names only the boxes a new lot really needs when it is incomplete', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp?section=lots')
    fireEvent.click(await screen.findByRole('button', { name: 'Add lot' }))
    expect(await screen.findByText('Purchase date, shares, subscription and FMV are required')).toBeTruthy()
    expect(vi.mocked(createLot)).not.toHaveBeenCalled()
  })

  it('keeps the qualifying date required on an edit, and sends a date only when it changed', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp?section=lots')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit lot from Aug 29, 2031' }))

    type('Qualifying date', '')
    fireEvent.click(screen.getByRole('button', { name: 'Save lot' }))
    expect(
      await screen.findByText('Purchase date, qualifying date, shares, subscription and FMV are required'),
    ).toBeTruthy()
    expect(vi.mocked(updateLot)).not.toHaveBeenCalled()

    type('Qualifying date', '2032-09-04')
    fireEvent.click(screen.getByRole('button', { name: 'Save lot' }))
    await waitFor(() => expect(vi.mocked(updateLot)).toHaveBeenCalledTimes(1))
    // The purchase date did not change, so it stays out of the body.
    expect(vi.mocked(updateLot).mock.calls[0]).toEqual([
      31,
      {
        qualifying_date: '2032-09-04',
        shares: '40.0000',
        subscription_price: '104.50000',
        purchase_fmv: '95.20000',
        purchase_price: '80.92000',
        sold_date: null,
        sold_price: null,
        notes: null,
      },
    ])
  })

  it('says what a blank qualifying date resolves to, under its box', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp?section=lots')
    const note = await screen.findByText(/leave it blank and the server sets the first qualifying day/)
    expect(note.className).toBe('espp-field-note')
    expect(note.textContent).toContain(
      "the day after the later of 2 years from the offering's first trading day and 1 year from the purchase",
    )
    // The note sits outside the label, so the box keeps its own accessible name.
    expect(field('Qualifying date').id).toBe('lot-qualifying-date')
  })
})
```

Change these two existing tests:
- **"points the lots hint at the plan discount rather than a hardcoded 85%".** Its `toContain` substring
  becomes
  `'the lower of subscription price and purchase FMV, less the plan discount, rounded up to the cent (Settings → Plan assumptions)'`.
- **"PATCHes the FULL lot row, and clears BOTH sold fields to un-sell one".**
  - Rename it `'PATCHes the lot row with its dates only when they change, and clears BOTH sold fields to un-sell one'`.
  - In BOTH expected `updateLot` bodies, delete the `purchase_date:` and `qualifying_date:` lines. Change
    no other line or figure.
  - Replace the comment above the first body with:
    `// Every column the form owns travels on every save except the two dates, which travel only when they changed (2026-12-06 spec §2): the server re-checks the qualifying date whenever a body carries either.`

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx
```

Expected: FAIL.
- The prefill test receives `2032-09-03`.
- The blank-date test times out waiting for `createLot`: today's form refuses a blank qualifying date.
- The incomplete-form test finds no such sentence.
- The edit test's body still carries `purchase_date`.
- The note is not found, the 85% test misses the new substring, and the renamed PATCH test still
  receives both dates.

- [ ] **Step 3: Implement** in `src/pages/EsppPage.tsx`.

1. Add `import { anniversary, firstQualifyingDay } from '../utils/espp'` after the `../utils/percent`
   import.
2. Delete `addYearsIso`, and the two comment lines above it.
3. In `OfferingsPanel`'s `coverage`, the last line becomes:
   `return \`through ${formatDate(anniversary(offering.offering_start, 2))}\``.
4. In `LotsPanel`, change `onPurchaseDateChange`.
   - Its header comment becomes:

```ts
  // Prefill-only, untouched-box guard (spec §6.4): typing a purchase date fills the subscription
  // price from the covering offering and the qualifying date with the FIRST QUALIFYING DAY
  // (2026-12-06 spec §2) — the day after the later of offering start + 2y and purchase + 1y.
  // Both editable; edits never clobbered.
```

   - Its qualifying-date block becomes:

```ts
          if (f.qualifying_date === '') {
            next.qualifying_date = firstQualifyingDay(value, covering.offering_start)
          }
```

5. In `submit`, replace the required check and the behind-the-purchase check (from
   `if (!form.purchase_date || !form.qualifying_date …` through the line
   `if (form.qualifying_date < form.purchase_date) {`) with:

```ts
    // A NEW lot may leave the qualifying date blank: the server derives the first qualifying day
    // from the covering offering (2026-12-06 spec §2). An edit keeps the date it has — "blank =
    // derive" is the create contract only.
    const needsQualifying = editingId !== null
    if (!form.purchase_date || (needsQualifying && !form.qualifying_date) || !shares || !subscription || !fmv) {
      // An empty string reaches the API as `""` and 422s as an opaque decimal-parse error
      // (TransactionsPanel's Task 14 review M2 lesson).
      setError(
        needsQualifying
          ? 'Purchase date, qualifying date, shares, subscription and FMV are required'
          : 'Purchase date, shares, subscription and FMV are required',
      )
      feedback.reveal(!form.purchase_date ? '#lot-purchase-date'
        : needsQualifying && !form.qualifying_date ? '#lot-qualifying-date'
          : !shares ? '#lot-shares' : !subscription ? '#lot-subscription' : '#lot-fmv')
      return
    }
    if (form.qualifying_date !== '' && form.qualifying_date < form.purchase_date) {
```

   The body of that `if` (the comment, `setError('qualifying_date must be on or after purchase_date')`,
   `reveal`, `return`) is unchanged.

6. In the edit branch, the start of the body becomes:

```ts
      // The two dates travel only when they CHANGED (2026-12-06 spec §2): the server re-checks the
      // qualifying date whenever a body carries either, so a stored early date must never block an
      // edit to the shares or the notes. Every other column still travels on every save.
      const stored = data.lots.find((lot) => lot.id === editingId)
      const body: EsppLotUpdate = {
        ...(stored?.purchase_date === form.purchase_date ? {} : { purchase_date: form.purchase_date }),
        ...(stored?.qualifying_date === form.qualifying_date ? {} : { qualifying_date: form.qualifying_date }),
        shares,
```

   In the same body, the `purchase_price` comment's last clause becomes `it re-derives the plan-discount
   price, rounded up to the cent, from the merged row (Task 3 ratification).`

7. The create branch's body becomes:

```ts
      const body: EsppLotCreate = {
        purchase_date: form.purchase_date,
        shares,
        subscription_price: subscription,
        purchase_fmv: fmv,
        notes,
      }
      // OMITTED when blank: the server derives the first qualifying day (2026-12-06 spec §2).
      if (form.qualifying_date !== '') body.qualifying_date = form.qualifying_date
```

8. Replace the `<label>Qualifying date …</label>` element with:

```tsx
        {/* A box with its own note (the Purchase price field's shape below): the note lives
            OUTSIDE the label, because a label's text is the box's accessible name. */}
        <div className="espp-field">
          <label>
            Qualifying date
            <input
              id="lot-qualifying-date"
              className="field-input"
              type="date"
              value={form.qualifying_date}
              onChange={(e) => set('qualifying_date')(e.target.value)}
            />
          </label>
          <span className="espp-field-note">
            On a new lot, leave it blank and the server sets the first qualifying day: the day after
            the later of 2 years from the offering&apos;s first trading day and 1 year from the
            purchase.
          </span>
        </div>
```

9. The Purchase price note becomes:

```tsx
          <span className="espp-field-note">
            Leave the purchase price blank and the server derives it from the lower of
            subscription price and purchase FMV, less the plan discount, rounded up to the cent
            (Settings → Plan assumptions).
          </span>
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
```

Expected: PASS. The old "prefills NEITHER box when no offering covers the purchase date" test still
passes: no covering offering means no prefill.

- [ ] **Step 5: Commit.**

```bash
git add src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
git commit -m "feat(espp-ui): lot form prefills the first qualifying day and may leave it blank" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 4: Lot checks with one-click logged fixes; lot writes re-run the model

**Files:**
- Create: `src/components/espp/useLoggedFix.ts`
- Modify: `src/pages/EsppPage.tsx` (imports, `LotsPanel`, the page's lot reload)
- Modify: `src/components/espp/espp.css`
- Modify: `src/pages/EsppPage.test.tsx`

- [ ] **Step 1: Write the failing tests.** In `src/pages/EsppPage.test.tsx`:
- add `updateLotLogged` to the `../api/espp` import;
- extend the fixture import to `ACME_AUG_LOT, ACME_LOTS, ACME_OFFERING`;
- append the following at the end of the file.

```tsx
// The fix chips toast an Undo, so these mounts carry the real toast host.
const renderWithToasts = (entry: string) =>
  render(<ToastProvider><MemoryRouter initialEntries={[entry]}><EsppPage /></MemoryRouter></ToastProvider>)

describe('EsppPage — lot checks with one-click fixes (2026-12-06 spec §2, §4)', () => {
  it("lists each flagged lot in the server's words, with only the fixes that change something", async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp?section=lots')
    const checks = await screen.findByRole('list', { name: 'Lot checks' })
    const items = within(checks).getAllByRole('listitem')
    expect(items).toHaveLength(1) // the Feb lot is clean
    expect(items[0].textContent).toContain(
      'Aug 29, 2031 lot: Qualifies on 2032-09-04, not 2032-09-03 — the rule is more than 1 and 2 years · Purchase FMV is the close on the purchase date: 95.60000',
    )
    expect(
      within(items[0]).getByRole('button', {
        name: 'Use Sep 4, 2032 as the qualifying date of the Aug 29, 2031 lot',
      }).textContent,
    ).toBe('Use Sep 4, 2032')
    expect(
      within(items[0]).getByRole('button', { name: 'Use close 95.60000 as the FMV of the Aug 29, 2031 lot' })
        .textContent,
    ).toBe('Use close')
  })

  it('moves the qualifying date with a logged PATCH, re-runs the model, and undoes that batch', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(updateLotLogged).mockResolvedValue({
      data: { ...ACME_AUG_LOT, qualifying_date: '2032-09-04' },
      batchId: 'lot-fix',
    })
    renderWithToasts('/espp?section=lots')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Use Sep 4, 2032 as the qualifying date of the Aug 29, 2031 lot' }),
    )

    await waitFor(() =>
      expect(vi.mocked(updateLotLogged)).toHaveBeenCalledWith(31, { qualifying_date: '2032-09-04' }),
    )
    expect(await screen.findByText("Set the Aug 29, 2031 lot's qualifying date to Sep 4, 2032")).toBeTruthy()
    // A recorded purchase is a model row (spec §6): the lots AND the model reload before the toast.
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText("Restored the Aug 29, 2031 lot's qualifying date")).toBeTruthy()
    expect(undoBatch).toHaveBeenCalledWith('lot-fix')
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(3)
    expect(vi.mocked(updateLot)).not.toHaveBeenCalled()
  })

  it('takes the purchase-day close as the FMV and sends nothing else', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(updateLotLogged).mockResolvedValue({ data: ACME_AUG_LOT, batchId: 'lot-fix' })
    renderWithToasts('/espp?section=lots')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Use close 95.60000 as the FMV of the Aug 29, 2031 lot' }),
    )
    await waitFor(() =>
      expect(vi.mocked(updateLotLogged)).toHaveBeenCalledWith(31, { purchase_fmv: '95.60000' }),
    )
    expect(await screen.findByText("Set the Aug 29, 2031 lot's FMV to 95.60000")).toBeTruthy()
  })

  it('lists nothing for a payload from before the checks', async () => {
    vi.mocked(fetchLots).mockResolvedValue({
      ...ACME_LOTS,
      lots: ACME_LOTS.lots.map((lot) => ({ ...lot, warnings: undefined })),
    })
    renderPage('/espp?section=lots')
    await screen.findByRole('button', { name: 'Add lot' })
    expect(screen.queryByRole('list', { name: 'Lot checks' })).toBeNull()
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx -t "lot checks"
```

Expected: FAIL. No list named "Lot checks" exists, and the last test passes only by accident (that is
fine).

- [ ] **Step 3: Implement.**

**3a.** Create `src/components/espp/useLoggedFix.ts`:

```ts
import { useRef, useState } from 'react'
import { errorDetail } from '../../api/client'
import type { Logged } from '../../api/client'
import { undoBatch } from '../../api/lifecycle'
import { useToast } from '../ToastProvider'

export interface LoggedFix {
  /** Which chip is working: the key the busy state is drawn on. */
  key: string
  /** The logged write; its batch id is what the toast's Undo reverts. */
  request: () => Promise<Logged<unknown>>
  /** The owning panel's reload, awaited before each toast so the row on screen matches its words. */
  reload: () => Promise<unknown>
  done: string
  undone: string
}

/**
 * One-click fixes for the server's checks (2026-12-06 ESPP policy spec §2–§4, §7).
 * - Every fix is a LOGGED write, so its toast carries an Undo for exactly that batch: the house Undo
 *   grammar (EsppPage's resetRow), in one place for the lot, offering and rate chips.
 * - Single-flight: while one fix runs, a second click is ignored, and `pending` names the chip that
 *   is working so the others can quiet themselves.
 */
export function useLoggedFix(): { pending: string | null; run: (fix: LoggedFix) => void } {
  const toast = useToast()
  const [pending, setPending] = useState<string | null>(null)
  const inFlight = useRef(false)
  const run = (fix: LoggedFix) => {
    if (inFlight.current) return
    inFlight.current = true
    setPending(fix.key)
    void fix
      .request()
      .then(async ({ batchId }) => {
        await fix.reload()
        toast.success(
          fix.done,
          batchId === null
            ? undefined
            : {
                action: {
                  label: 'Undo',
                  onAction: () => {
                    void undoBatch(batchId)
                      .then(async () => {
                        await fix.reload()
                        toast.success(fix.undone)
                      })
                      .catch((err: unknown) => toast.error(errorDetail(err)))
                  },
                },
              },
        )
      })
      .catch((err: unknown) => toast.error(errorDetail(err)))
      .finally(() => {
        inFlight.current = false
        setPending(null)
      })
  }
  return { pending, run }
}
```

**3b.** In `src/pages/EsppPage.tsx`:

- Add `updateLotLogged` to the `../api/espp` import.
- Add `import { useLoggedFix } from '../components/espp/useLoggedFix'` after the `PositionStrip` import.
- Extend the utils import to `import { anniversary, differsByMoreThanHalfCent, firstQualifyingDay } from '../utils/espp'`.
- In `LotsPanel`, after `const deleteWithUndo = useDeleteWithUndo()`, add:

```ts
  // The server's checks (2026-12-06 spec §2, §4): a stored date earlier than the first qualifying
  // day, an FMV that is not the purchase-day close, a price off the rounded plan price. Absent on a
  // pre-batch payload, which simply lists nothing.
  const fix = useLoggedFix()
  const checkedLots = data.lots.filter((lot) => (lot.warnings ?? []).length > 0)
  const quietFix = (key: string) => busy || (fix.pending !== null && fix.pending !== key)
```

- Right before `<form` in `LotsPanel`'s return (after the "A sold lot is measured…" hint), insert:

```tsx
      {/* Above the form: the fixes are for rows already stored, not the row being typed.
          A chip appears only when it would change something (spec decisions 4–6): a later
          date, or a close more than half a cent from the stored FMV. A price warning has no
          chip — lots carry no suggested price, and Form 3922 is the authority. */}
      {checkedLots.length > 0 && (
        <ul className="espp-checks espp-warning" aria-label="Lot checks">
          {checkedLots.map((lot) => {
            const day = formatDate(lot.purchase_date)
            const derived = lot.derived_qualifying_date ?? null
            const close = lot.suggested_fmv ?? null
            const reload = () => Promise.resolve(current.current.onChanged())
            return (
              <li key={lot.id}>
                {`${day} lot: ${(lot.warnings ?? []).join(' · ')} `}
                {derived !== null && derived > lot.qualifying_date && (
                  <BusyButton
                    type="button"
                    className="button"
                    aria-label={`Use ${formatDate(derived)} as the qualifying date of the ${day} lot`}
                    busy={fix.pending === `q${lot.id}`}
                    inert={quietFix(`q${lot.id}`)}
                    onClick={() =>
                      fix.run({
                        key: `q${lot.id}`,
                        request: () => updateLotLogged(lot.id, { qualifying_date: derived }),
                        reload,
                        done: `Set the ${day} lot's qualifying date to ${formatDate(derived)}`,
                        undone: `Restored the ${day} lot's qualifying date`,
                      })
                    }
                  >
                    {`Use ${formatDate(derived)}`}
                  </BusyButton>
                )}
                {close !== null && differsByMoreThanHalfCent(close, lot.purchase_fmv) && (
                  <BusyButton
                    type="button"
                    className="button"
                    aria-label={`Use close ${close} as the FMV of the ${day} lot`}
                    busy={fix.pending === `f${lot.id}`}
                    inert={quietFix(`f${lot.id}`)}
                    onClick={() =>
                      fix.run({
                        key: `f${lot.id}`,
                        request: () => updateLotLogged(lot.id, { purchase_fmv: close }),
                        reload,
                        done: `Set the ${day} lot's FMV to ${close}`,
                        undone: `Restored the ${day} lot's FMV`,
                      })
                    }
                  >
                    Use close
                  </BusyButton>
                )}
              </li>
            )
          })}
        </ul>
      )}
```

- In the page component, after `reloadLots`, add:

```ts
  // A lot write moves the chain too since 2026-12-06 spec §6: a recorded purchase IS a modeler
  // row (its shares, price and 25k value), so the model re-runs with the current knobs and year.
  const onLotsChanged = () => Promise.all([reloadLots(), runModeler()]).then(() => {})
```

  `runModeler` is declared below `reloadLots`. A `const` arrow function that is only called later is fine.
  If the linter flags use-before-define, move `onLotsChanged` below `selectYear`.

- The `LotsPanel` element's `onChanged={reloadLots}` becomes `onChanged={onLotsChanged}`.

**3c.** Append to `src/components/espp/espp.css`:

```css
/* The server's checks (2026-12-06 ESPP policy spec §2–§5, §7): one item per flagged row — its
   sentence first, then the chip that fixes it. Never colour-only: the sentence says what is wrong. */
.espp-checks {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
  display: grid;
  gap: 6px;
}

.espp-checks .button {
  margin-inline-start: 6px;
}
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx src/components/espp/useLoggedFix.ts
```

Expected: PASS. The older lot-write tests still pass: they pin `fetchLots` counts, which are unchanged,
and no test pins `fetchModeler` at 1 after a lot write.

- [ ] **Step 5: Commit.**

```bash
git add src/components/espp/useLoggedFix.ts src/components/espp/espp.css src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
git commit -m "feat(espp-ui): lot checks with one-click logged fixes; lot writes re-run the model" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 5: Offerings — the first trading day, the server's checks and their fixes

**Files:**
- Modify: `src/pages/EsppPage.tsx` (`OfferingsPanel`, `onOfferingsChanged`, imports)
- Modify: `src/pages/EsppPage.test.tsx`

- [ ] **Step 1: Write the failing tests.** In `src/pages/EsppPage.test.tsx`:
- add `updateOfferingLogged` to the `../api/espp` import;
- extend the fixture import to `ACME_AUG_LOT, ACME_BARS, ACME_LOTS, ACME_OFFERING, HOLIDAY_OFFERING`.

Change the existing tests:
- **"offers the close-on-date chip and applies it only on click".** `findByText(/close on/)` becomes
  `findByText(/first trading day close/)`. Rename it `'offers the first-trading-day close chip and applies it only on click'`.
  Its typed date has a bar on the same day, so the `/Use the/` button still matches.
- **"never asks for bars without an employer ticker, and offers no chip".** `queryByText(/close on/)`
  becomes `queryByText(/first trading day close/)`.
- **Delete "offers no chip when every bar is AFTER the typed start date".** The rule is now on-or-after,
  and the new chip test below covers both sides of the 10-day window.

Append:

```tsx
describe('EsppPage — offerings key on the first trading day (2026-12-06 spec §3)', () => {
  it('says what an offering start is, in the card and in its hint', async () => {
    renderPage('/espp?section=lots')
    await screen.findByRole('heading', { name: /Subscription offerings/ })
    const card = offeringsCard()
    expect(card.textContent).toContain(
      "Offering start = the offering's first trading day (not the enrollment window). Each purchase is priced from the offering covering its purchase date.",
    )
    expect(card.textContent).not.toContain('on or before')
    fireEvent.click(within(card).getByRole('button', { name: /^About Each offering fixes your/ }))
    expect(screen.getByRole('tooltip').textContent).toContain('at the close of its first trading day')
  })

  it('offers the first close ON OR AFTER the typed start, up to 10 days on, and can move the start', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    vi.mocked(fetchPriceHistory).mockResolvedValue({ ticker: 'ACME', points: ACME_BARS })
    renderPage('/espp?section=lots')
    await screen.findByRole('heading', { name: /Subscription offerings/ })
    await waitFor(() => expect(vi.mocked(fetchPriceHistory)).toHaveBeenCalledTimes(1))
    const card = offeringsCard()
    const start = within(card).getByLabelText('Offering start') as HTMLInputElement
    const price = within(card).getByLabelText('Subscription price') as HTMLInputElement

    // Labor Day: the grant date is the next session, Tuesday.
    fireEvent.change(start, { target: { value: '2030-09-02' } })
    expect((await within(card).findByText(/first trading day close/)).textContent).toContain(
      'first trading day close, Sep 3, 2030: 104.50',
    )
    expect(price.value).toBe('') // never auto-applied
    fireEvent.click(
      within(card).getByRole('button', {
        name: 'Use Sep 3, 2030 as the offering start and its close as the subscription price',
      }),
    )
    expect(start.value).toBe('2030-09-03')
    expect(price.value).toBe('104.50')
    // On the day itself, the chip only copies the price.
    expect(within(card).getByRole('button', { name: 'Use the Sep 3, 2030 close as the subscription price' })).toBeTruthy()

    // Nothing on or after within 10 days (the next bar is 20 days on; none after the 4th): no chip.
    for (const day of ['2030-08-10', '2030-09-20']) {
      fireEvent.change(start, { target: { value: day } })
      expect(within(card).queryByText(/first trading day close/)).toBeNull()
    }
  })

  it('lists an offering the server flags, and moves its start with one logged, undoable click', async () => {
    vi.mocked(fetchOfferings).mockResolvedValue([HOLIDAY_OFFERING])
    vi.mocked(updateOfferingLogged).mockResolvedValue({ data: ACME_OFFERING, batchId: 'offering-fix' })
    renderWithToasts('/espp?section=lots')
    const checks = await screen.findByRole('list', { name: 'Offering checks' })
    expect(checks.textContent).toContain(
      "Sep 2, 2030 offering: 2030-09-02 was not a trading day — the offering's grant date is its first trading day, 2030-09-03 · Subscription price is the close on the grant date: 104.50000 on 2030-09-03",
    )
    fireEvent.click(
      within(checks).getByRole('button', { name: 'Use Sep 3, 2030 as the start of the Sep 2, 2030 offering' }),
    )
    await waitFor(() =>
      expect(vi.mocked(updateOfferingLogged)).toHaveBeenCalledWith(22, { offering_start: '2030-09-03' }),
    )
    expect(await screen.findByText('Moved the Sep 2, 2030 offering to Sep 3, 2030')).toBeTruthy()
    // The chain re-prices AND the lots re-check: a lot's first qualifying day hangs off its offering.
    expect(vi.mocked(fetchOfferings)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchLots)).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText("Restored the Sep 2, 2030 offering's start")).toBeTruthy()
    expect(undoBatch).toHaveBeenCalledWith('offering-fix')
  })

  it('sets the subscription price to the grant-date close with the other chip', async () => {
    vi.mocked(fetchOfferings).mockResolvedValue([HOLIDAY_OFFERING])
    vi.mocked(updateOfferingLogged).mockResolvedValue({ data: ACME_OFFERING, batchId: 'offering-fix' })
    renderWithToasts('/espp?section=lots')
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Use 104.50000 as the subscription price of the Sep 2, 2030 offering',
      }),
    )
    await waitFor(() =>
      expect(vi.mocked(updateOfferingLogged)).toHaveBeenCalledWith(22, { subscription_price: '104.50000' }),
    )
    expect(await screen.findByText("Set the Sep 2, 2030 offering's subscription price to 104.50000")).toBeTruthy()
  })

  it('lists a warning without a chip when the suggestion only echoes the stored value', async () => {
    vi.mocked(fetchOfferings).mockResolvedValue([
      { ...ACME_OFFERING, warnings: ['An advisory'], suggested_start: '2030-09-03', suggested_price: '104.50' },
    ])
    renderPage('/espp?section=lots')
    const checks = await screen.findByRole('list', { name: 'Offering checks' })
    expect(checks.textContent).toContain('Sep 3, 2030 offering: An advisory')
    expect(within(checks).queryByRole('button')).toBeNull()
  })

  it('points an empty book at offerings by their first trading day', async () => {
    vi.mocked(fetchOfferings).mockResolvedValue([])
    renderPage('/espp?section=lots')
    expect(
      await screen.findByText(/add each offering's first trading day and its close to drive the/),
    ).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx -t "offering"
```

Expected: FAIL.
- The copy test finds the old drill-hint.
- The chip test finds no "first trading day close": today's chip looks backwards and says "close on".
- No "Offering checks" list exists, and the empty note is the old sentence.
- The two renamed or edited chip tests fail on the new text.

- [ ] **Step 3: Implement** in `src/pages/EsppPage.tsx`.

1. Imports:
   - add `updateOfferingLogged` to the `../api/espp` import;
   - add `import { addDays } from '../utils/months'` after the `../utils/format` import.
2. Replace `OfferingsPanel`'s doc comment with:

```ts
/**
 * The offerings: one row per offering, keyed on its FIRST TRADING DAY — the grant date whose close
 * is the subscription price (2026-12-06 spec §3). Each purchase is priced from the offering
 * covering its purchase date. Coverage is display-only client math — "→ the next offering" or
 * "through start + 24 mo" (approximate for an off-cycle hire-month enrollment, which ends at its
 * 4th purchase; spec "Plan mechanics").
 */
```

3. After `const deleteWithUndo = useDeleteWithUndo()` in `OfferingsPanel`, add:

```ts
  // The server's first-trading-day checks (2026-12-06 spec §3); absent on a pre-batch payload.
  const fix = useLoggedFix()
  const checkedOfferings = offerings.filter((offering) => (offering.warnings ?? []).length > 0)
  const quietFix = (key: string) => busy || (fix.pending !== null && fix.pending !== key)
```

4. Replace the `closeBar` comment and IIFE with:

```ts
  // The first stored close ON OR AFTER the typed start, at most 10 days on (2026-12-06 spec §3):
  // the grant date is the offering's first trading day, so a start typed on a weekend or a
  // holiday is offered the next session. Never auto-applied (house suggestion posture).
  const closeBar = (() => {
    if (!form.offering_start) return null
    const last = addDays(form.offering_start, 10)
    return bars.find((bar) => bar.d >= form.offering_start && bar.d <= last) ?? null
  })()
```

5. Replace the heading's InfoHint and the drill-hint paragraph under it with:

```tsx
        <InfoHint text="Each offering fixes your subscription price at the close of its first trading day, for up to two years (four purchases). Each purchase is priced from the offering covering its purchase date; a reset is just a new row." />
      </h2>
      <p className="drill-hint">
        Offering start = the offering&apos;s first trading day (not the enrollment window). Each
        purchase is priced from the offering covering its purchase date.
      </p>
      {/* The stored rows' checks sit above the form, like the lots' (spec decisions 4, 13). */}
      {checkedOfferings.length > 0 && (
        <ul className="espp-checks espp-warning" aria-label="Offering checks">
          {checkedOfferings.map((offering) => {
            const start = formatDate(offering.offering_start)
            const day = offering.suggested_start ?? null
            const price = offering.suggested_price ?? null
            const reload = () => Promise.resolve(current.current.onChanged())
            return (
              <li key={offering.id}>
                {`${start} offering: ${(offering.warnings ?? []).join(' · ')} `}
                {day !== null && day !== offering.offering_start && (
                  <BusyButton
                    type="button"
                    className="button"
                    aria-label={`Use ${formatDate(day)} as the start of the ${start} offering`}
                    busy={fix.pending === `s${offering.id}`}
                    inert={quietFix(`s${offering.id}`)}
                    onClick={() =>
                      fix.run({
                        key: `s${offering.id}`,
                        request: () => updateOfferingLogged(offering.id, { offering_start: day }),
                        reload,
                        done: `Moved the ${start} offering to ${formatDate(day)}`,
                        undone: `Restored the ${start} offering's start`,
                      })
                    }
                  >
                    {`Use ${formatDate(day)}`}
                  </BusyButton>
                )}
                {price !== null && differsByMoreThanHalfCent(price, offering.subscription_price) && (
                  <BusyButton
                    type="button"
                    className="button"
                    aria-label={`Use ${price} as the subscription price of the ${start} offering`}
                    busy={fix.pending === `p${offering.id}`}
                    inert={quietFix(`p${offering.id}`)}
                    onClick={() =>
                      fix.run({
                        key: `p${offering.id}`,
                        request: () => updateOfferingLogged(offering.id, { subscription_price: price }),
                        reload,
                        done: `Set the ${start} offering's subscription price to ${price}`,
                        undone: `Restored the ${start} offering's subscription price`,
                      })
                    }
                  >
                    {`Use ${price}`}
                  </BusyButton>
                )}
              </li>
            )
          })}
        </ul>
      )}
```

   The `</h2>` shown is the existing closing tag: replace from the old `<InfoHint` line through the end of the
   old drill-hint `</p>`.

6. Replace the `{closeBar !== null && (…)}` chip block with:

```tsx
      {closeBar !== null && (
        <p className="drill-hint" role="status">
          {`first trading day close, ${formatDate(closeBar.d)}: ${closeBar.c} `}
          {closeBar.d === form.offering_start ? (
            <button
              type="button"
              className="button"
              aria-label={`Use the ${formatDate(closeBar.d)} close as the subscription price`}
              onClick={() => set('subscription_price')(closeBar.c)}
            >
              Use
            </button>
          ) : (
            // The typed day was not a trading day: the chip names the day it would move the
            // start to, and sets both boxes (spec decision 13).
            <button
              type="button"
              className="button"
              aria-label={`Use ${formatDate(closeBar.d)} as the offering start and its close as the subscription price`}
              onClick={() =>
                setForm((f) => ({ ...f, offering_start: closeBar.d, subscription_price: closeBar.c }))
              }
            >
              {`Use ${formatDate(closeBar.d)}`}
            </button>
          )}
        </p>
      )}
```

7. Replace the empty note's text, keeping its button:

```tsx
        <p className="empty-note">
          No offerings yet — add each offering&apos;s first trading day and its close to drive the
          Purchase model view.{' '}
```

8. In the page component, replace `onOfferingsChanged` and its comment with:

```ts
  // An offering write re-prices the chain AND re-checks the lots: a lot's first qualifying day
  // derives from the offering covering it (2026-12-06 spec §2), so its warning can appear or go.
  // The lots reload quietly (no busy flip): the table is not changing shape, only its checks.
  const onOfferingsChanged = () => {
    setOfferingsBusy(true)
    setOfferingsError(null)
    return Promise.all([loadOfferings(), runModeler(), loadLots()]).then(() => {})
  }
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
```

Expected: PASS. This includes the older "posts a canonical price…" test (fetchOfferings 2, fetchModeler
2) and the empty-note pins.

- [ ] **Step 5: Commit.**

```bash
git add src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
git commit -m "feat(espp-ui): offerings key on the first trading day, with checks and fixes" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 6: The price reset watch — Summary banner, "Add reset offering", the modeler line

**Files:**
- Create: `src/components/espp/ResetWatchBanner.tsx`, `src/components/espp/ResetWatchBanner.test.tsx`
- Modify: `src/pages/EsppPage.tsx` (imports, `OfferingsPanel` seed, page state and Summary view, `ModelerCard` line)
- Modify: `src/pages/EsppPage.test.tsx`

- [ ] **Step 1: Write the failing tests.**

Create `src/components/espp/ResetWatchBanner.test.tsx`:

```tsx
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACME_WATCH } from '../../testing/esppPolicyFixtures'
import ResetWatchBanner from './ResetWatchBanner'

afterEach(cleanup)

describe('ResetWatchBanner (2026-12-06 spec §5)', () => {
  it('names the next purchase at risk and offers one reset offering per past purchase', () => {
    const onAdd = vi.fn()
    render(<ResetWatchBanner ticker="ACME" watch={ACME_WATCH} onAdd={onAdd} />)
    const card = screen.getByRole('region', { name: 'Price reset watch' })
    expect(within(card).getByText(/is below your \$104\.50 subscription price/).textContent).toBe(
      "ACME $92.10 is below your $104.50 subscription price. If the Feb 27, 2032 purchase closes below it, the plan's reset rule may move you to the next offering — check your plan's price-reset page.",
    )
    expect(within(card).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'The Feb 28, 2031 purchase closed below its subscription price. If your plan reset you, the next offering starts Mar 3, 2031 at $97.40. Add reset offering',
      'The Aug 29, 2031 purchase closed below its subscription price. If your plan reset you, the next offering starts Sep 2, 2031 at $95.10. Add reset offering',
    ])
    fireEvent.click(within(card).getByRole('button', { name: 'Add reset offering starting Sep 2, 2031' }))
    expect(onAdd).toHaveBeenCalledWith(ACME_WATCH.suggested_offerings[1])
  })

  it('drops the price clause when the history has no close for the suggested day', () => {
    render(
      <ResetWatchBanner
        ticker="ACME"
        watch={{
          below_subscription: null,
          suggested_offerings: [{ ...ACME_WATCH.suggested_offerings[0], subscription_price: null }],
        }}
        onAdd={vi.fn()}
      />,
    )
    expect(screen.getByRole('listitem').textContent).toBe(
      'The Feb 28, 2031 purchase closed below its subscription price. If your plan reset you, the next offering starts Mar 3, 2031. Add reset offering',
    )
  })

  it('renders nothing when there is nothing to watch', () => {
    const { container } = render(
      <ResetWatchBanner ticker="ACME" watch={{ below_subscription: null, suggested_offerings: [] }} onAdd={vi.fn()} />,
    )
    expect(container.innerHTML).toBe('')
  })

  it("says in its hint that the rule is the plan's, and that the card never writes", () => {
    render(<ResetWatchBanner ticker="ACME" watch={ACME_WATCH} onAdd={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^About Your plan's reset rule/ }))
    expect(screen.getByRole('tooltip').textContent).toContain('it never changes your offerings')
  })
})
```

In `src/pages/EsppPage.test.tsx`:
- add `ACME_MODELER_2032` to the fixture import;
- append:

```tsx
describe('EsppPage — the price reset watch (2026-12-06 spec §5)', () => {
  it('shows the watch on Summary and opens the offering form seeded from a suggestion', async () => {
    vi.mocked(fetchLots).mockResolvedValue(ACME_LOTS)
    renderPage('/espp')
    const banner = await screen.findByRole('region', { name: 'Price reset watch' })
    fireEvent.click(within(banner).getByRole('button', { name: 'Add reset offering starting Sep 2, 2031' }))

    // The Lots view, its offering form holding the suggestion — unsaved until the user adds it.
    await screen.findByRole('heading', { name: /Subscription offerings/ })
    const card = offeringsCard()
    expect((within(card).getByLabelText('Offering start') as HTMLInputElement).value).toBe('2031-09-02')
    expect((within(card).getByLabelText('Subscription price') as HTMLInputElement).value).toBe('95.10000')
    expect((within(card).getByLabelText('Offering notes') as HTMLInputElement).value).toBe(
      'Reset after the Aug 29, 2031 purchase',
    )
    await waitFor(() => expect(document.activeElement?.id).toBe('offering-start'))
    expect(vi.mocked(createOffering)).not.toHaveBeenCalled()
  })

  it('stays off Summary for a payload with nothing to watch', async () => {
    renderPage('/espp')
    // The strip's labels land with the lots payload, in the same commit the banner would.
    await screen.findAllByText('Market value')
    expect(screen.queryByRole('region', { name: 'Price reset watch' })).toBeNull()
  })

  it('warns on the Purchase model card in the shorter words', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    const line = await screen.findByText(
      'ACME $92.10 is below the $104.50 subscription price — the Feb 27, 2032 purchase may trigger a price reset.',
    )
    expect(line.className).toBe('drill-hint espp-warning')
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/components/espp/ResetWatchBanner.test.tsx src/pages/EsppPage.test.tsx -t "reset"
```

Expected: FAIL.
- `./ResetWatchBanner` cannot be resolved.
- The page has no "Price reset watch" region and no reset line. The "stays off Summary" case passes
  already; that is fine.

- [ ] **Step 3: Implement.**

**3a.** Create `src/components/espp/ResetWatchBanner.tsx`:

```tsx
import type { EsppResetSuggestion, EsppResetWatchOut } from '../../types/api'
import { resetWatchSentence } from '../../utils/espp'
import { formatCurrency, formatDate } from '../../utils/format'
import InfoHint from '../InfoHint'

/**
 * The price reset watch (2026-12-06 ESPP policy spec §5). It shows:
 * - the next purchase at risk, when the quote sits below its subscription price;
 * - one "Add reset offering" per past purchase that closed below its subscription price with no
 *   offering after it.
 *
 * It WATCHES and SUGGESTS: the reset rule is the plan's, and its documents only link to it. So
 * nothing here writes — a suggestion opens the offerings form seeded, for the user to check and
 * add.
 */
export default function ResetWatchBanner({
  ticker,
  watch,
  onAdd,
}: {
  ticker: string | null
  watch: EsppResetWatchOut
  onAdd: (suggestion: EsppResetSuggestion) => void
}) {
  const below = watch.below_subscription
  if (below === null && watch.suggested_offerings.length === 0) return null
  return (
    <section className="card espp-reset-watch" aria-label="Price reset watch">
      <h2 className="eyebrow">
        Price reset watch
        <InfoHint text="Your plan's reset rule decides whether a purchase below the subscription price moves you to a new offering — the plan documents only link to it. This card watches the quote and suggests; it never changes your offerings." />
      </h2>
      {below !== null && <p className="drill-hint espp-warning">{resetWatchSentence(ticker, below)}</p>}
      {watch.suggested_offerings.length > 0 && (
        <ul className="espp-checks">
          {watch.suggested_offerings.map((suggestion) => (
            <li key={suggestion.after_purchase}>
              {`The ${formatDate(suggestion.after_purchase)} purchase closed below its subscription price. If your plan reset you, the next offering starts ${formatDate(suggestion.offering_start)}${
                suggestion.subscription_price === null ? '' : ` at ${formatCurrency(suggestion.subscription_price)}`
              }. `}
              <button
                type="button"
                className="button"
                aria-label={`Add reset offering starting ${formatDate(suggestion.offering_start)}`}
                onClick={() => onAdd(suggestion)}
              >
                Add reset offering
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
```

**3b.** In `src/pages/EsppPage.tsx`:

1. Imports:
   - `import { nextFrame } from '../components/reorder/reorderDom'` becomes
     `import { cancelFrame, nextFrame } from '../components/reorder/reorderDom'`.
   - Add `import { useLocalSectionVisible } from '../components/shell/localSectionContext'` after the
     `LocalSections` import.
   - Add `import ResetWatchBanner from '../components/espp/ResetWatchBanner'` after the `PositionStrip`
     import.
   - Extend the utils import with `resetWatchLine`.
   - Add `EsppResetSuggestion` to the type import from `../types/api`.

2. `OfferingsPanel` takes a seed. This is the house's Apply seed (PaycheckPage → `ProfilesPanel`): a keyed
   remount with an initial form, and a mount effect that only touches the DOM.
   - In the destructuring, after `goTo,`, add `initialForm,`.
   - In the props type, after `goTo: (section: EsppSection) => void`, add:

```ts
  /** "Add reset offering" from the Summary banner (2026-12-06 spec §5): the form opens on these
   *  values through a keyed remount (the page's `offeringSeed`). Unsaved until Add offering. */
  initialForm?: OfferingFormState
```

   - `useState<OfferingFormState>(EMPTY_OFFERING)` becomes
     `useState<OfferingFormState>(() => initialForm ?? EMPTY_OFFERING)`.
   - `useRecordFeedback(form, offerings, 'data-offering-id')` becomes
     `useRecordFeedback(form, offerings, 'data-offering-id', EMPTY_OFFERING)`. The clean seed stays the
     empty form, so a seeded form reads as unsaved (`ProfilesPanel` passes its own clean seed the same way).
   - After the `useEscapeCancel(…)` line, add:

```ts
  // A seeded mount reveals the form and focuses its first box once its view is showing — DOM
  // calls only, no state (ProfilesPanel's seeded mount). `visible` is the wait: the seed and the
  // view switch can land in different commits, and a hidden box takes no focus. Two frames: the
  // switch's own scroll restore (useLocalSections) runs on the first, and the reveal must land
  // after it. The ref is written in the frame callback, so a StrictMode re-run still reveals.
  const visible = useLocalSectionVisible()
  const revealedSeed = useRef(false)
  useEffect(() => {
    if (initialForm === undefined || !visible || revealedSeed.current) return
    let inner = 0
    const outer = nextFrame(() => {
      inner = nextFrame(() => {
        revealedSeed.current = true
        revealEditor(editorRef.current, '#offering-start')
      })
    })
    return () => {
      cancelFrame(outer)
      cancelFrame(inner)
    }
  }, [initialForm, visible, editorRef])
```

3. In the page component, after `selectLot`'s cleanup `useEffect`, add:

```ts
  // "Add reset offering" (2026-12-06 spec §5) seeds the offerings form through a keyed remount —
  // PaycheckPage's Apply seed. An explicit click, so replacing a half-typed offering is the
  // asked-for outcome; the form's own Add offering stays the only write.
  const [offeringSeed, setOfferingSeed] = useState<{ form: OfferingFormState; nonce: number } | null>(null)
  const addResetOffering = (suggestion: EsppResetSuggestion) => {
    setOfferingSeed((current) => ({
      form: {
        offering_start: suggestion.offering_start,
        subscription_price: suggestion.subscription_price ?? '',
        notes: `Reset after the ${formatDate(suggestion.after_purchase)} purchase`,
      },
      nonce: (current?.nonce ?? 0) + 1,
    }))
    views.setSection('lots')
  }
  const resetWatch = lots?.reset_watch ?? null
```

4. In the Summary `LocalSectionPanel`, before `{lots !== null && (`, add:

```tsx
          {lots !== null && resetWatch !== null && (
            <ResetWatchBanner ticker={lots.espp_ticker} watch={resetWatch} onAdd={addResetOffering} />
          )}
```

5. On the `OfferingsPanel` element, add `key={offeringSeed?.nonce ?? 0}` before `offerings={rows}`, and
   `initialForm={offeringSeed?.form}` after `goTo={…}`.

6. In `ModelerCard`, after the `discountWords` const, add:

```ts
  // The reset watch, in the card's shorter words (spec §5). Composed HERE from reset_watch, so the
  // server must not also send it in `warnings` (spec decision 3).
  const resetBelow = data?.reset_watch?.below_subscription ?? null
```

   After the `data.warnings.map(…)` block, add:

```tsx
          {resetBelow !== null && (
            <p className="drill-hint espp-warning">{resetWatchLine(data.espp_ticker, resetBelow)}</p>
          )}
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/components/espp src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/espp/ResetWatchBanner.tsx src/components/espp/ResetWatchBanner.test.tsx src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
```

Expected: PASS.
- The older offering tests still pass. The panel mounts under key 0 with no seed, so it behaves exactly as
  before.
- Lint raises nothing. The effect sets no state, and the ref is written only in a frame callback.

- [ ] **Step 5: Commit.**

```bash
git add src/components/espp/ResetWatchBanner.tsx src/components/espp/ResetWatchBanner.test.tsx src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
git commit -m "feat(espp-ui): price reset watch banner, reset offering prefill and model line" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 7: The chain meter — recorded purchases with unknown contributions

**Files:**
- Modify: `src/components/espp/LimitChainMeter.tsx`
- Modify: `src/components/espp/LimitChainMeter.test.tsx`

- [ ] **Step 1: Write the failing test.** In `LimitChainMeter.test.tsx`:
- add
  `import { ACME_MODELER_2031, ACME_ROW_AUG_2031, ACME_ROW_FEB_2031 } from '../../testing/esppPolicyFixtures'`;
- append:

```tsx
describe('LimitChainMeter — recorded purchases with unknown contributions (2026-12-06 spec §6)', () => {
  it('counts the recorded purchase on the limit row only, and says its contributions are missing', () => {
    render(<LimitChainMeter data={ACME_MODELER_2031} />)
    const [limit, cash] = screen.getAllByRole('meter')
    expect(widths(limit)).toEqual(['25.08%', '16.72%']) // 6270 and 4180 of 25,000
    expect(widths(cash)).toEqual(['12.95%']) // the known purchase only: 3236.80 of 25,000
    expect(screen.getByText('$10,450.00 used · $14,550.00 left')).toBeTruthy()
    expect(
      screen.getByText('$3,236.80 contributed · Sep 2030–Feb 2031 contributions not recorded'),
    ).toBeTruthy()
  })

  it('reports a cap reached on a recorded purchase without inventing its refund', () => {
    render(
      <LimitChainMeter
        data={{ ...ACME_MODELER_2031, periods: [{ ...ACME_ROW_FEB_2031, over_limit: true }, ACME_ROW_AUG_2031] }}
      />,
    )
    expect(screen.getByText('Cap reached in Sep 2030–Feb 2031.')).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run it and see it fail.**

```bash
npx vitest run --no-cache src/components/espp/LimitChainMeter.test.tsx
```

Expected: FAIL.
- The cash widths are `['0%', '12.95%']`: a 0-wide segment is drawn for the null cost.
- The figures line lacks the "not recorded" clause.
- The advisory reads `… — — refunded.`

- [ ] **Step 3: Implement** in `src/components/espp/LimitChainMeter.tsx`.

1. After the `if (carryOut > 0 && last !== null) cashClauses.push(…)` statement, add:

```ts
  // A recorded purchase whose contributions were never stored (2026-12-06 spec §6) counts on the
  // limit row — its shares are real — but has no cash to draw, and the figures say so by name.
  const unrecorded = periods.filter((p) => p.contribution_known === false)
  if (totals.contributions_complete === false && unrecorded.length > 0)
    cashClauses.push(`${unrecorded.map((p) => p.label).join(', ')} contributions not recorded`)
```

2. In `cashParts`, replace the `...periods.map((p, i) => ({ key: \`cash-${i}\`, … }))` entry with:

```ts
    // No cost, no cash segment — never a 0-wide part whose tooltip is all dashes. The index still
    // picks the tone, so each period keeps one colour across the two rows.
    ...periods.flatMap((p, i) =>
      p.cost === null
        ? []
        : [{ key: `cash-${i}`, className: `chain-seg ${tone(i)}`, width: pct(Number(p.cost), scale), lines: cashLines(p) }],
    ),
```

3. The capped advisory becomes:

```tsx
      {capped.map((p) => (
        <p key={p.label} className="drill-hint espp-warning">
          {p.refund === null
            ? `Cap reached in ${p.label}.`
            : `Cap reached in ${p.label} — ${formatCurrency(p.refund)} refunded.`}
        </p>
      ))}
```

- [ ] **Step 4: Run it and see it pass.**

```bash
npx vitest run --no-cache src/components/espp/LimitChainMeter.test.tsx src/pages/EsppPage.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/espp/LimitChainMeter.tsx src/components/espp/LimitChainMeter.test.tsx
```

Expected: PASS. The older meter tests are unchanged: their periods all carry a cost.

- [ ] **Step 5: Commit.**

```bash
git add src/components/espp/LimitChainMeter.tsx src/components/espp/LimitChainMeter.test.tsx
git commit -m "feat(espp-ui): chain meter skips unknown contributions and says so" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 8: The purchase model per purchase — FMV column, provenance badges, notes, copy

**Files:**
- Modify: `src/pages/EsppPage.tsx` (`sourceLine`, new helpers, `ModelerCard`)
- Modify: `src/pages/EsppPage.test.tsx`

- [ ] **Step 1: Write the failing tests.** In `src/pages/EsppPage.test.tsx`:
- extend the fixture import with `ACME_MODELER_2031, ACME_ROW_AUG_2031, ACME_ROW_FEB_2031`;
- append:

```tsx
describe('EsppPage — the purchase model per purchase (2026-12-06 spec §6, §11)', () => {
  it('shows recorded purchases as they happened, with the gaps said out loud', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2031)
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Sep 2030–Feb 2031 semi-annual base')
    const feb = rowFor('Sep 2030–Feb 2031')
    const aug = rowFor('Mar–Aug 2031')
    // Contribution, available, cost, refund and carry out are unknown for the February purchase.
    expect(within(feb).getAllByText('—')).toHaveLength(5)
    // ONE provenance badge: "recorded" wins over "derived" on the unstored February row.
    expect(within(feb).getByText('recorded')).toBeTruthy()
    expect(within(feb).queryByText('derived')).toBeNull()
    expect(within(aug).getByText('recorded')).toBeTruthy()
    // The FMV column: the row's own FMV, verbatim at 5dp, and where it came from.
    expect(feb.textContent).toContain('96.80000')
    expect(within(feb).getByText('recorded lot')).toBeTruthy()
    expect(aug.textContent).toContain('95.20000')
    const card = modelerCard()
    expect(card.textContent).toContain(
      "— marks a recorded purchase whose contributions were never stored: its shares, price and 25k value come from the lot. Type the period's base and rate, then save, to fill in the rest.",
    )
    expect(card.textContent).toContain(
      'Out of pocket and Refunded count only the periods whose contributions are known.',
    )
    expect(within(card).getByText('subscription from your offerings · FMV from recorded purchases')).toBeTruthy()
  })

  it('names each FMV source in row order when the purchases mix them', async () => {
    vi.mocked(fetchModeler).mockResolvedValue({
      ...ACME_MODELER_2031,
      periods: [ACME_ROW_FEB_2031, { ...ACME_ROW_AUG_2031, purchase_fmv: '95.60000', fmv_source: 'close' }],
    })
    renderPage('/espp?section=purchase')
    expect(
      await screen.findByText(
        'subscription from your offerings · FMV from recorded purchases, then purchase-day closes',
      ),
    ).toBeTruthy()
    expect(within(rowFor('Mar–Aug 2031')).getByText('purchase-day close')).toBeTruthy()
  })

  it('dates the quote for purchases still ahead, and keeps "derived" for a slot-filler', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    expect(
      await screen.findByText('subscription from your offerings · FMV from the latest quote (as of Nov 14, 2031)'),
    ).toBeTruthy()
    expect(within(rowFor('Sep 2031–Feb 2032')).getByText('latest quote')).toBeTruthy()
    expect(within(rowFor('Mar–Aug 2032')).getByText('derived')).toBeTruthy()
  })

  it('marks an empty year illustrative and says what it repeats', async () => {
    vi.mocked(fetchModeler).mockResolvedValue({
      ...ACME_MODELER_2032,
      periods: ACME_MODELER_2032.periods.map((row) => ({ ...row, id: null, stored: false, illustrative: true })),
    })
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Sep 2031–Feb 2032 semi-annual base')
    expect(within(rowFor('Sep 2031–Feb 2032')).getByText('illustrative')).toBeTruthy()
    expect(within(rowFor('Sep 2031–Feb 2032')).queryByText('derived')).toBeNull()
    expect(modelerCard().textContent).toContain(
      'Illustrative rows: nothing is stored or recorded for these purchases yet, so they repeat your latest stored period.',
    )
  })

  it('explains Additional, the per-purchase FMV, the carry default and the pricing rule', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Sep 2031–Feb 2032 semi-annual base')
    const card = modelerCard()
    fireEvent.click(within(card).getByRole('button', { name: /^About Eligible variable cash in/ }))
    expect(screen.getByRole('tooltip').textContent).toContain(
      'Eligible variable cash in this period — overtime, commissions, performance bonuses. Not a signing bonus or stock income.',
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(within(card).getByLabelText('Carry-forward').getAttribute('placeholder')).toBe("last year's carry")
    // Unchanged on purpose: the knob moves only the purchases still ahead, and for those blank IS
    // the latest quote.
    expect(within(card).getByLabelText('Purchase FMV').getAttribute('placeholder')).toBe('latest quote')
    expect(card.textContent).toContain('a typed FMV only the purchases still ahead')
    fireEvent.click(within(card).getByRole('button', { name: /^About What each period buys/ }))
    expect(screen.getByRole('tooltip').textContent).toContain(
      'priced at the subscription price of the offering covering its purchase date and a 15% discount on the lower of it and the FMV',
    )
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx -t "per purchase"
```

Expected: FAIL.
- There is no FMV column or "recorded" badge, and "derived" shows on the February row.
- The notes, the new source wording, the Additional hint and the carry placeholder are all missing.

- [ ] **Step 3: Implement** in `src/pages/EsppPage.tsx`.

1. Add `EsppFmvSource` to the type import from `../types/api`.
2. Above `sourceLine`, add:

```ts
// Where each purchase's FMV came from (2026-12-06 spec §6): the FMV column's sub-line…
const FMV_ROW_WORDS: Record<EsppFmvSource, string> = {
  lot: 'recorded lot',
  close: 'purchase-day close',
  override: 'your FMV',
  quote: 'latest quote',
}
// …and the provenance line's clauses ("quote" is dated there, so it is spelled at the call).
const FMV_LINE_WORDS: Record<Exclude<EsppFmvSource, 'quote'>, string> = {
  lot: 'recorded purchases',
  close: 'purchase-day closes',
  override: 'your FMV',
}

// ONE provenance badge per row (2026-12-06 spec §6). A recorded purchase is the strongest claim,
// an illustrative repeat the weakest; "derived" stays for a slot-filler in a year with stored
// periods. A pre-batch row carries neither flag and keeps today's badge.
function provenanceBadge(row: EsppModelerPeriod): string | null {
  if (row.recorded === true) return 'recorded'
  if (row.illustrative === true) return 'illustrative'
  return row.stored ? null : 'derived'
}
```

3. In `sourceLine`, replace the `const fmv = …` statement and its `return` with:

```ts
  // Per purchase since 2026-12-06 spec §6: each row's source, in row order. A pre-batch payload
  // carries no row sources and keeps the year-level wording.
  const asOf = data.quoted_at ? ` (as of ${formatDate(data.quoted_at)})` : ''
  const sources = [
    ...new Set(data.periods.flatMap((row) => (row.fmv_source === undefined ? [] : [row.fmv_source]))),
  ]
  const fmv =
    sources.length > 0
      ? `FMV from ${sources
          .map((source) => (source === 'quote' ? `the latest quote${asOf}` : FMV_LINE_WORDS[source]))
          .join(', then ')}`
      : data.fmv_source === 'override'
        ? 'custom FMV'
        : `FMV from the latest quote${asOf}`
  return `${sub} · ${fmv}`
```

4. In the heading `InfoHint`, change only the middle clause. The template becomes:
   ``text={`What each period buys: your entered base and contribution % chained against the $25k IRS limit, priced at the subscription price of the offering covering its purchase date and ${discountWords} on the lower of it and the FMV.`}``

5. Replace the knobs drill-hint paragraph with:

```tsx
      <p className="drill-hint">
        Leave the knobs blank and the model prices each purchase from the offering covering its
        purchase date, and takes its FMV from the recorded lot, the purchase-day close or — for
        purchases still ahead — the latest quote. A typed subscription price overrides the whole
        year; a typed FMV only the purchases still ahead. Base, additional and contribution % are
        saved per period. Hover or focus a meter bar below for each period&apos;s figures.
      </p>
```

6. The Carry-forward knob's `placeholder="0"` becomes `placeholder="last year's carry"`. Carry into a year
   defaults to the previous year's last carry when it is known (spec §6). The Purchase FMV placeholder
   stays `"latest quote"`: the knob moves only the purchases still ahead, and for those blank is the quote.

7. After the closing `</div>` of the `kpi-row`, add:

```tsx
          {data.totals.contributions_complete === false && (
            <p className="drill-hint">
              Out of pocket and Refunded count only the periods whose contributions are known.
            </p>
          )}
```

8. In the table head:
   - `<th className="num">Additional</th>` becomes:

```tsx
                  <th className="num">
                    Additional
                    <InfoHint text="Eligible variable cash in this period — overtime, commissions, performance bonuses. Not a signing bonus or stock income." />
                  </th>
```

   - After `<th className="num">Subscription</th>`, add `<th className="num">FMV</th>`.

9. In each row:
   - `{!row.stored && <span className="badge">derived</span>}` becomes
     `{provenanceBadge(row) !== null && <span className="badge">{provenanceBadge(row)}</span>}`.
   - After the subscription `<td>`, add:

```tsx
                    <td className="num">
                      {/* 5dp — verbatim, like the subscription beside it. Per purchase since
                          2026-12-06 spec §6; a pre-batch row has only the year's FMV, and no
                          provenance to print. */}
                      {row.purchase_fmv ?? data.purchase_fmv}
                      {row.fmv_source !== undefined && (
                        <span className="drill-hint espp-period-dates">{FMV_ROW_WORDS[row.fmv_source]}</span>
                      )}
                    </td>
```

10. After the table's wrapping `</div>` (the `espp-scroll` one, still inside the `data !== null`
    fragment), add:

```tsx
          {data.periods.some((row) => row.contribution_known === false) && (
            <p className="drill-hint">
              — marks a recorded purchase whose contributions were never stored: its shares, price
              and 25k value come from the lot. Type the period&apos;s base and rate, then save, to
              fill in the rest.
            </p>
          )}
          {data.periods.some((row) => row.illustrative === true) && (
            <p className="drill-hint">
              Illustrative rows: nothing is stored or recorded for these purchases yet, so they
              repeat your latest stored period.
            </p>
          )}
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx src/components/espp
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
```

Expected: PASS.
- The older source-line pins (custom price, mixed, offerings) keep their wording: their rows carry no
  `fmv_source`.
- The older heading-hint pin still matches: it checks `/^About What each period/` and the discount clause.
- No existing test reads modeler cells by position; the one `columnheader` lookup is by name ("Period").

- [ ] **Step 5: Commit.**

```bash
git add src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
git commit -m "feat(espp-ui): modeler rows show per-purchase FMV, recorded and illustrative rows" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 9: "Assume a price reset" on the purchase model

**Files:**
- Modify: `src/pages/EsppPage.tsx` (page state and `runModeler`, `ModelerCard` props, toggle, `sourceLine`, the subscription sub-line)
- Modify: `src/components/espp/espp.css`
- Modify: `src/pages/EsppPage.test.tsx`

- [ ] **Step 1: Write the failing tests.** In `src/pages/EsppPage.test.tsx`:
- extend the fixture import with `ACME_MODELER_2032_RESET`;
- append:

```tsx
describe('EsppPage — assume a price reset (2026-12-06 spec §5)', () => {
  it('re-runs the model with the reset assumed, shows the assumed offering, and drops it when unticked', async () => {
    // Both queued answers are consumed here — the mount, then the tick; the untick takes the default.
    vi.mocked(fetchModeler)
      .mockResolvedValueOnce(ACME_MODELER_2032)
      .mockResolvedValueOnce(ACME_MODELER_2032_RESET)
      .mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    const toggle = (await screen.findByRole('checkbox', { name: 'Assume a price reset' })) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(modelerCard().textContent).toContain("Whether a reset happens is your plan's rule")

    fireEvent.click(toggle)
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    expect(vi.mocked(fetchModeler).mock.calls[1][0]).toEqual({
      subscriptionPrice: '',
      purchaseFmv: '',
      carryForward: '',
      assumeReset: true,
    })
    expect(await screen.findByText('assumed reset · Mar 1, 2032')).toBeTruthy()
    expect(
      screen.getByText(
        'subscription from your offerings, then an assumed reset · FMV from the latest quote (as of Nov 14, 2031)',
      ),
    ).toBeTruthy()
    expect(screen.getByText('$8,257.20 used · $16,742.80 left')).toBeTruthy()

    fireEvent.click(toggle)
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(3))
    expect(vi.mocked(fetchModeler).mock.calls[2][0]).not.toHaveProperty('assumeReset')
    await waitFor(() => expect(screen.queryByText('assumed reset · Mar 1, 2032')).toBeNull())
  })

  it('keeps the assumption when a year chip re-runs the model', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Assume a price reset' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: '2031' }))
    await waitFor(() => expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(3))
    expect(vi.mocked(fetchModeler).mock.calls[2][0]).toEqual({
      subscriptionPrice: '',
      purchaseFmv: '',
      carryForward: '',
      year: 2031,
      assumeReset: true,
    })
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx -t "assume a price reset"
```

Expected: FAIL. No checkbox named "Assume a price reset" exists.

- [ ] **Step 3: Implement.**

**3a.** In `src/pages/EsppPage.tsx`, the page component:

1. After `const [year, setYear] = useState<number | null>(null)`, add:

```ts
  // The "Assume a price reset" what-if (2026-12-06 spec §5): run-time state like the knobs and the
  // year — off on arrival, never saved.
  const [assumeReset, setAssumeReset] = useState(false)
```

2. Replace `runModeler` with:

```ts
  const runModeler = (yearOverride?: number | null, resetOverride?: boolean) => {
    const target = yearOverride !== undefined ? yearOverride : year
    // The toggle's value travels with ITS run, like the year chip's: setAssumeReset only lands on
    // the next render. Omitted when off, so an unticked run asks exactly what it asked before.
    const reset = resetOverride ?? assumeReset
    setModelerBusy(true)
    setModelerError(null)
    return loadModeler({
      subscriptionPrice: canonicalAmount(knobs.subscription.trim(), { expressions: false }),
      purchaseFmv: canonicalAmount(knobs.fmv.trim(), { expressions: false }),
      carryForward: canonicalAmount(knobs.carry.trim()),
      year: target ?? undefined,
      ...(reset ? { assumeReset: true } : {}),
    })
  }

  const toggleAssumeReset = (value: boolean) => {
    setAssumeReset(value)
    runModeler(undefined, value)
  }
```

3. On the `ModelerCard` element, add `assumeReset={assumeReset}` and
   `onAssumeResetChange={toggleAssumeReset}` after `onDirtyChange={setModelerDirty}`.

**3b.** In `ModelerCard`:

1. Destructure `assumeReset, onAssumeResetChange,` after `onDirtyChange,`. In the props type, after
   `onDirtyChange?: …`, add:

```ts
  /** "Assume a price reset" (2026-12-06 spec §5) — the page's run-time state, like the year. */
  assumeReset: boolean
  onAssumeResetChange: (value: boolean) => void
```

2. Right after the knobs `</form>`, add:

```tsx
      {/* A what-if, not a setting (2026-12-06 spec §5): off by default, never saved, and its note
          says whose rule a reset is. */}
      <label className="espp-reset-toggle">
        <input
          type="checkbox"
          checked={assumeReset}
          onChange={(e) => onAssumeResetChange(e.target.checked)}
        />
        Assume a price reset
      </label>
      <p className="drill-hint">
        When a future purchase&apos;s FMV falls below its subscription price, price the later
        purchases of the year from a new offering at that FMV. Whether a reset happens is your
        plan&apos;s rule — the plan documents only link to it.
      </p>
```

3. In the subscription cell, the sub-line's expression becomes:

```tsx
                        {row.subscription_source === 'assumed_reset' && row.offering_start !== null
                          ? `assumed reset · ${formatDate(row.offering_start)}`
                          : row.offering_start !== null
                            ? `${formatDate(row.offering_start)} offering`
                            : data.subscription_source === 'override'
                              ? 'override'
                              : 'latest quote'}
```

**3c.** In `sourceLine`, wrap the existing `sub` chain so an assumed reset is named first:

```ts
  // An assumed reset (2026-12-06 spec §5) leads: it is the one subscription source the user
  // switched on. Otherwise the year-level summary, as before.
  const sub = data.periods.some((row) => row.subscription_source === 'assumed_reset')
    ? 'subscription from your offerings, then an assumed reset'
    : data.subscription_source === 'override'
      ? 'custom subscription price'
      : data.subscription_source === 'offering'
        ? 'subscription from your offerings'
        : data.subscription_source === 'mixed'
          ? 'subscription mixed — offerings where they cover, latest quote elsewhere'
          : `subscription from the latest ${data.espp_ticker ?? 'ESPP ticker'} quote`
```

**3d.** Append to `src/components/espp/espp.css`:

```css
/* "Assume a price reset" (2026-12-06 ESPP policy spec §5): the box and its words on one line,
   under the knobs. */
.espp-reset-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
```

Expected: PASS. The older knob and year-chip tests still pin their exact params: an unticked run spreads
nothing.

- [ ] **Step 5: Commit.**

```bash
git add src/pages/EsppPage.tsx src/components/espp/espp.css src/pages/EsppPage.test.tsx
git commit -m "feat(espp-ui): assume-a-price-reset toggle on the purchase model" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 10: Rate checks against the paycheck, and the plan-range belt

**Files:**
- Modify: `src/pages/EsppPage.tsx` (imports, page `periods` load, `ModelerCard` rate checks and belt)
- Modify: `src/pages/EsppPage.test.tsx`

- [ ] **Step 1: Write the failing tests.** In `src/pages/EsppPage.test.tsx`:
- add `updatePeriodLogged` to the `../api/espp` import;
- extend the fixture import with `ACME_RATE_PERIOD`.

Replace the existing test `it('bounds the contribution in the box’s own vocabulary, not the fraction’s', …)`,
the whole `it(…)` block, with:

```tsx
  it("holds the contribution to the plan's 1–25%, in the box's own vocabulary", async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    renderPage('/espp?section=purchase')
    const pct = await screen.findByLabelText('Sep 2031–Feb 2032 contribution percent')
    const range = 'Sep 2031–Feb 2032: ESPP contributions are 1–25% of eligible pay — or 0 to not participate'

    // 30 is past the plan's top; 0.5 is half a percent on this box's scale, under its floor.
    for (const typed of ['30', '0.5']) {
      fireEvent.change(pct, { target: { value: typed } })
      const save = screen.getByRole('button', { name: 'Save & recalculate' })
      save.focus()
      fireEvent.click(save)
      expect(await screen.findByText(range)).toBeTruthy()
      await waitFor(() => expect(document.activeElement).toBe(pct))
    }
    expect(vi.mocked(updatePeriod)).not.toHaveBeenCalled()

    // The plan's top is a legal election.
    fireEvent.change(pct, { target: { value: '25' } })
    expect(screen.queryByText(range)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save & recalculate' }))
    await waitFor(() => expect(vi.mocked(updatePeriod)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updatePeriod)).toHaveBeenCalledWith(53, expect.objectContaining({ contribution_pct: '0.25' }))
  })
```

Then append:

```tsx
describe('EsppPage — rate checks (2026-12-06 spec §7)', () => {
  it("offers the paycheck's rate for a period stored at another, as one logged, undoable PATCH", async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    vi.mocked(fetchPeriods).mockResolvedValue([ACME_RATE_PERIOD])
    vi.mocked(updatePeriodLogged).mockResolvedValue({
      data: { ...ACME_RATE_PERIOD, contribution_pct: '0.070000000', rate_warning: null },
      batchId: 'rate-fix',
    })
    renderWithToasts('/espp?section=purchase')
    const checks = await screen.findByRole('list', { name: 'Rate checks' })
    expect(checks.textContent).toContain(
      'Sep 2031–Feb 2032: This period is stored at 10% but your paycheck deducts 7%',
    )
    const chip = within(checks).getByRole('button', { name: 'Use 7% for Sep 2031–Feb 2032' })
    expect(chip.textContent).toBe('Use 7%')
    // The chip goes quiet while the model runs; the mount's run must land before the click counts.
    await screen.findByLabelText('Sep 2031–Feb 2032 semi-annual base')
    await waitFor(() => expect(chip.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(chip)

    await waitFor(() =>
      expect(vi.mocked(updatePeriodLogged)).toHaveBeenCalledWith(53, { contribution_pct: '0.070000000' }),
    )
    expect(await screen.findByText('Set Sep 2031–Feb 2032 to 7%')).toBeTruthy()
    // The chain re-runs and the checks re-read, both before the toast.
    expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchPeriods)).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText("Restored Sep 2031–Feb 2032's rate")).toBeTruthy()
    expect(undoBatch).toHaveBeenCalledWith('rate-fix')
    expect(vi.mocked(fetchModeler)).toHaveBeenCalledTimes(3)
  })

  it('hides the checks, and nothing else, when the periods list fails', async () => {
    vi.mocked(fetchModeler).mockResolvedValue(ACME_MODELER_2032)
    vi.mocked(fetchPeriods).mockRejectedValue(new ApiError('the server had a problem', 503))
    renderPage('/espp?section=purchase')
    await screen.findByLabelText('Sep 2031–Feb 2032 semi-annual base')
    await waitFor(() => expect(vi.mocked(fetchPeriods)).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('list', { name: 'Rate checks' })).toBeNull()
    expect(screen.queryByText(/couldn.t load|could not load/i)).toBeNull()
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx -t "rate checks|contribution to the plan"
```

Expected: FAIL.
- The page never calls `fetchPeriods`, so there is no "Rate checks" list.
- The belt still says "contribution % must be between 0 and 100", and lets 30 and 0.5 through.

- [ ] **Step 3: Implement** in `src/pages/EsppPage.tsx`.

1. Imports:
   - add `fetchPeriods` (after `fetchOfferings`) and `updatePeriodLogged` (after `updatePeriod`) to the
     `../api/espp` import;
   - add `EsppPeriodOut` to the type import from `../types/api`;
   - extend the utils import with `ESPP_RATE_RANGE, isPlanRate`.

2. In the page component, after `loadModeler`, add:

```ts
  // Each stored period's paycheck-rate check (2026-12-06 spec §7) — best-effort, like the bars: a
  // failure hides the checks and nothing else, so it has no banner, busy flag or snapshot.
  const [periods, setPeriods] = useState<EsppPeriodOut[]>([])
  const periodsSeq = useRef(0)
  const loadPeriods = () => {
    const seq = ++periodsSeq.current
    return fetchPeriods()
      .then((data) => {
        if (seq === periodsSeq.current) setPeriods(data)
      })
      .catch(() => {
        if (seq === periodsSeq.current) setPeriods([])
      })
  }
```

3. In the mount effect, add `loadPeriods()` after the `loadModeler(…)` call.

4. On the `ModelerCard` element:
   - add `periods={periods}`;
   - `onRowsSaved={() => runModeler()}` becomes
     `onRowsSaved={() => Promise.all([runModeler(), loadPeriods()]).then(() => {})}`. A period write moves
     the chain and its rate check.

5. In `ModelerCard`:
   - Destructure `periods,` after `onAssumeResetChange,`. In the props type, add:

```ts
  /** The stored periods with their paycheck-rate checks (2026-12-06 spec §7); [] hides them. */
  periods: EsppPeriodOut[]
```

   - After `const current = useLatest({ onRowsSaved, onRun })`, add:

```ts
  // A period not yet purchased whose stored rate differs from the paycheck's (2026-12-06 spec §7).
  // The paycheck's rate is one logged, undoable PATCH away; the election itself stays the user's.
  const fix = useLoggedFix()
  const rateChecks = periods.flatMap((period) =>
    period.rate_warning && period.profile_pct
      ? [{ period, warning: period.rate_warning, pct: period.profile_pct }]
      : [],
  )
```

   - After the dirty-status `{dirtyRows.length > 0 && (…)}` block, add:

```tsx
      {/* Outside the data gate: a check is about a stored period, not the chain on screen. */}
      {rateChecks.length > 0 && (
        <ul className="espp-checks espp-warning" aria-label="Rate checks">
          {rateChecks.map(({ period, warning, pct }) => {
            const rate = `${Number(shiftPoint(pct, 2))}%`
            const key = `r${period.id}`
            return (
              <li key={period.id}>
                {`${period.label}: ${warning} `}
                <BusyButton
                  type="button"
                  className="button"
                  aria-label={`Use ${rate} for ${period.label}`}
                  busy={fix.pending === key}
                  inert={working || (fix.pending !== null && fix.pending !== key)}
                  onClick={() =>
                    fix.run({
                      key,
                      request: () => updatePeriodLogged(period.id, { contribution_pct: pct }),
                      reload: () => Promise.resolve(current.current.onRowsSaved()),
                      done: `Set ${period.label} to ${rate}`,
                      undone: `Restored ${period.label}'s rate`,
                    })
                  }
                >
                  {`Use ${rate}`}
                </BusyButton>
              </li>
            )
          })}
        </ul>
      )}
```

   - In `saveAndRecalculate`, replace the `const pctNumber = Number(pct)` statement and the
     `if (pctNumber < 0 || pctNumber > 100) { … }` block (its comment included) with:

```ts
      // The plan's range (2026-12-06 spec §7), on the box's own scale ("7" = 7%) and in the
      // server's 422 words, so the belt and the backstop say one sentence: 0 sits a period out,
      // else 1–25. A 0.5 typed for half a percent is refused here, not shifted into 0.005.
      if (!isPlanRate(pct)) {
        setError(`${row.label}: ${ESPP_RATE_RANGE}`)
        focusPeriodField(row.label, 'pct')
        return
      }
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
```

Expected: PASS.
- The "focuses the invalid period cell" cases are unchanged: text that is not a number is refused before
  the range is checked.
- The older period saves type rates inside 1–25, so they still write.

- [ ] **Step 5: Commit.**

```bash
git add src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
git commit -m "feat(espp-ui): period rate checks against the paycheck and the plan-range belt" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 11: "Purchase cost", with the 1099-B note

**Files:**
- Modify: `src/utils/espp.ts`, `src/utils/espp.test.ts`
- Modify: `src/components/espp/PositionStrip.tsx`, `src/components/espp/PositionStrip.test.tsx`
- Modify: `src/pages/EsppPage.tsx` (the lots table header)
- Modify: `src/pages/EsppPage.test.tsx`

- [ ] **Step 1: Write the failing tests.**

In `src/utils/espp.test.ts`, add `PURCHASE_COST_HINT` to the `./espp` import and append:

```ts
describe('PURCHASE_COST_HINT (spec §11)', () => {
  it('says what the column is, and what the tax basis adds', () => {
    expect(PURCHASE_COST_HINT).toBe(
      "What the 1099-B reports as basis. Your tax basis adds the sale's ordinary income — Form 8949 adjusts it; Form 3922 records the purchase.",
    )
  })
})
```

In `src/components/espp/PositionStrip.test.tsx`:
- Replace the string `'Cost basis'` with `'Purchase cost'` at its four uses: the two
  `getByText('Cost basis')` lookups, the label list in the failed-lots test, and the `delta('Cost basis')`
  call. Do the same in the test title "puts the quote under Market value and the average cost under Cost
  basis". The figures in those tests stay exactly as they are.
- The testing-library import gains `fireEvent, within`. Add
  `import { ACME_LOTS, ACME_MODELER_2031 } from '../../testing/esppPolicyFixtures'`.
- Append:

```tsx
describe('PositionStrip — purchase cost (2026-12-06 spec §11)', () => {
  it('names the held cost Purchase cost, and says what it is not', () => {
    render(
      <PositionStrip lots={ACME_LOTS} lotsBusy={false} modeler={ACME_MODELER_2031} modelerBusy={false} modelerDirty={false} />,
    )
    expect(screen.queryByText('Cost basis')).toBeNull()
    const tile = screen.getByText('Purchase cost').closest('.stat-tile') as HTMLElement
    expect(tile.textContent).toContain('$8,173.60')
    fireEvent.click(within(tile).getByRole('button', { name: /^About What the 1099-B reports/ }))
    expect(screen.getByRole('tooltip').textContent).toContain('Form 8949 adjusts it')
  })
})
```

In `src/pages/EsppPage.test.tsx`, append:

```tsx
describe('EsppPage — purchase cost (2026-12-06 spec §11)', () => {
  it('heads the lots column Purchase cost, with the 1099-B note', async () => {
    renderPage('/espp?section=lots')
    const header = await screen.findByRole('columnheader', { name: /^Purchase cost/ })
    fireEvent.click(within(header).getByRole('button', { name: /^About What the 1099-B reports/ }))
    expect(screen.getByRole('tooltip').textContent).toBe(
      "What the 1099-B reports as basis. Your tax basis adds the sale's ordinary income — Form 8949 adjusts it; Form 3922 records the purchase.",
    )
    expect(screen.queryByRole('columnheader', { name: 'Cost basis' })).toBeNull()
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/utils/espp.test.ts src/components/espp/PositionStrip.test.tsx src/pages/EsppPage.test.tsx
```

Expected: FAIL. `PURCHASE_COST_HINT` is not exported, and no tile or header reads "Purchase cost".

- [ ] **Step 3: Implement.**

1. In `src/utils/espp.ts`, after `ESPP_RATE_ADVISORY`, add:

```ts
/** "Purchase cost", not "cost basis" (spec §11): the lots table and the position strip show the
 *  price paid — the 1099-B's basis, which is not the tax basis. */
export const PURCHASE_COST_HINT =
  "What the 1099-B reports as basis. Your tax basis adds the sale's ordinary income — Form 8949 adjusts it; Form 3922 records the purchase."
```

2. In `src/components/espp/PositionStrip.tsx`:
   - add `import { PURCHASE_COST_HINT } from '../../utils/espp'` after the format import;
   - in both the failed-lots tile and the live tile, `label="Cost basis"` becomes `label="Purchase cost"`,
     and `hint="What those lots cost you, after the plan discount."` becomes `hint={PURCHASE_COST_HINT}`;
   - in both Unrealized gain hints, `Market value less cost basis;` becomes
     `Market value less purchase cost;`. The rest of each sentence stays.

3. In `src/pages/EsppPage.tsx`:
   - extend the utils import with `PURCHASE_COST_HINT`;
   - in the lots table head, `<th className="num">Cost basis</th>` becomes:

```tsx
                <th className="num">
                  Purchase cost
                  <InfoHint text={PURCHASE_COST_HINT} />
                </th>
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/utils/espp.test.ts src/components/espp src/pages/EsppPage.test.tsx src/pages/EsppPage.charts.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/utils/espp.ts src/components/espp/PositionStrip.tsx src/components/espp/PositionStrip.test.tsx src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
```

Expected: PASS. The page test that checks the held cost value still passes: only the label moved.

- [ ] **Step 5: Commit.**

```bash
git add src/utils/espp.ts src/utils/espp.test.ts src/components/espp/PositionStrip.tsx src/components/espp/PositionStrip.test.tsx src/pages/EsppPage.tsx src/pages/EsppPage.test.tsx
git commit -m "feat(espp-ui): purchase cost replaces cost basis, with the 1099-B note" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 12: The ESPP slider spans the plan's 1–25%; Max ESPP floors to a whole percent

**Files:**
- Modify: `src/sandbox/decimal.ts`, `src/sandbox/decimal.test.ts`
- Modify: `src/components/paycheck/paycheckScenario.ts`, `src/components/paycheck/paycheckScenario.test.ts`
- Modify: `src/components/paycheck/TryItPanel.tsx`, `src/components/paycheck/TryItPanel.test.tsx`

- [ ] **Step 1: Write the failing tests.**

In `src/sandbox/decimal.test.ts`, add `multiplyDecimals` to the `./decimal` import. Inside
`describe('decimal helpers', …)`, after the `'divides to a floored fixed number of places'` test, add:

```ts
  it('multiplies exactly, the two scales adding', () => {
    expect(multiplyDecimals('150000.00', '0.15')).toBe('22500')
    expect(multiplyDecimals('0.1', '0.2')).toBe('0.02') // never 0.020000000000000004
    expect(multiplyDecimals('-1.5', '2')).toBe('-3')
    expect(multiplyDecimals('104.5', '0')).toBe('0')
    expect(multiplyDecimals('100000', '0.22')).toBe('22000')
  })
```

In `src/components/paycheck/paycheckScenario.test.ts`:
1. Add `maxEsppPlan` to the `./paycheckScenario` import list.
2. In `'applies the server’s cap targets, and disables the chips with no datum behind them'`, replace the
   two comment lines above `presets[2].apply()` and the expectation after it with:

```ts
    // Max ESPP still divides the cap by the salary — that row is measured over a purchase window,
    // not a calendar year of paydays — but floors to a whole percent inside the plan's 1–25%.
    presets[2].apply()
    expect(apply).toHaveBeenLastCalledWith({ espp_pct: '0.25' })
```

3. In `'refuses a target past the end of the track it moves, and names the figure'`, the comment
   `// The ESPP chip still clamps rather than refusing: its ceiling IS the §423 15 %.` becomes
   `// The ESPP chip still stops rather than refusing: its track ends at the plan's 25%.`, and the
   expectation after the `paycheckPresets(…)[2].apply()` line becomes
   `expect(apply).toHaveBeenLastCalledWith({ espp_pct: '0.25' })`. The `ctx({…})` arguments stay as they are.
4. Replace the whole `it('sizes Max ESPP from the PRACTICAL cap when the row carries one', …)` block. The
   old one is built on a real-looking salary, and its figures must not be copied anywhere. Use:

```ts
  it('sizes Max ESPP from the PRACTICAL cap when the row carries one', () => {
    const apply = vi.fn()
    // 21,250 is the most contribution dollars the §423 cap buys at the plan discount. Sizing
    // from the statutory 25,000 would build a scenario the very strip beside it grades
    // "over" — a chip that walks straight into the warning it exists to avoid.
    const presets = paycheckPresets(
      ctx({
        salary: '150000.00',
        coverage: 'none',
        esppPct: '0.05',
        limitFor: (key: string) => (key === LIMIT_ESPP_423 ? '25000.00' : null),
        softLimitFor: (key: string) => (key === LIMIT_ESPP_423 ? '21250.00' : null),
      }),
      apply,
    )
    expect(presets[2].title).toBe(
      'Max ESPP stops at 14% — 15% would put about $1,250 over the cap, refunded after the purchase.',
    )
    presets[2].apply()
    // 21250 / 150000 = 0.1416…, floored to a whole 14 % — the §423 figure would have been 16 %.
    expect(apply).toHaveBeenLastCalledWith({ espp_pct: '0.14' })
  })

  it('disables Max ESPP when not even 1% of the salary fits the cap', () => {
    const apply = vi.fn()
    // 800 / 100,000 = 0.008: under the plan's 1% floor, so there is no election to offer.
    const presets = paycheckPresets(ctx({ limitFor: () => '800.00' }), apply)
    expect(presets[2].disabled).toBe(true)
    expect(presets[2].title).toBe('Less than 1% of salary fits the cap')
    presets[2].apply()
    expect(apply).not.toHaveBeenCalled()
  })
```

5. Append at the end of the file:

```ts
describe('maxEsppPlan (2026-12-06 spec §7)', () => {
  it('floors the cap ÷ salary to a whole percent and names what the next one would cost', () => {
    // 21250 / 150000 = 0.1416… → 14 %; 15 % would contribute 22,500, which is 1,250 over.
    expect(maxEsppPlan('150000', '21250')).toEqual({
      pct: '0.14',
      reason: 'Max ESPP stops at 14% — 15% would put about $1,250 over the cap, refunded after the purchase.',
    })
  })

  it("stops at the plan's 25%", () => {
    expect(maxEsppPlan('100000.00', '25000.00')).toEqual({
      pct: '0.25',
      reason: "Max ESPP sets 25%, the plan's maximum.",
    })
  })

  it('has no election when not even 1% fits, or there is no salary', () => {
    expect(maxEsppPlan('100000', '800')).toBeNull()
    expect(maxEsppPlan('0', '21250')).toBeNull()
  })
})
```

In `src/components/paycheck/TryItPanel.test.tsx`:
1. In `'the cap chips apply the server’s targets; a missing limit or an unwalked payload disables one'`:
   - `expect(url()).toContain('whatif=espp_pct%3A0.15')` becomes `expect(url()).toContain('whatif=espp_pct%3A0.25')`.
     The fixture's §423 row has no practical cap: 25,000 ÷ 100,000 is the plan's 25% exactly.
   - `expect(url()).not.toContain('0.15')` becomes `expect(url()).not.toContain('espp_pct%3A0.25')`.
2. Append at the end of the file:

```tsx
describe('TryItPanel — the plan range (2026-12-06 spec §7)', () => {
  it("runs the ESPP slider to the plan's 25%, a whole percent a step", async () => {
    mount()
    fireEvent.click(toggle())
    const slider = await screen.findByRole('slider', { name: 'ESPP slider' })
    expect(slider.getAttribute('max')).toBe('0.25')
    expect(slider.getAttribute('step')).toBe('0.01')
    fireEvent.click(screen.getByRole('button', { name: 'About Plan range: 1–25% of…' }))
    expect(screen.getByRole('tooltip').textContent).toBe('Plan range: 1–25% of eligible pay')
  })

  it('says why Max ESPP stopped short of the next whole percent', async () => {
    // A practical cap on the check's own pace row and on the preview's: 11,000 of 21,250 is 0.5176.
    const soft = (rows: PaceItem[]): PaceItem[] =>
      rows.map((row) =>
        row.key === 'limit_espp_423' ? { ...row, soft_limit: '21250.00', soft_ratio: '0.5176' } : row,
      )
    vi.mocked(previewPaycheck).mockImplementation(async () => {
      const out = previewOut()
      return { ...out, pace: { baseline: soft(out.pace.baseline), scenario: soft(out.pace.scenario) } }
    })
    render(
      <MemoryRouter initialEntries={['/paycheck']}>
        <TryItPanel profileId={null} personId={null} breakdown={{ ...breakdown, pace: soft(pace()) }} onApply={vi.fn()} />
        <Url />
      </MemoryRouter>,
    )
    fireEvent.click(toggle())
    await waitFor(() => expect(previewPaycheck).toHaveBeenCalledTimes(1))
    // 21,250 / 100,000 = 0.2125 → 21 %; 22 % of 100,000 is 22,000, which is 750 over the cap.
    const reason = 'Max ESPP stops at 21% — 22% would put about $750 over the cap, refunded after the purchase.'
    const chip = screen.getByRole('button', { name: 'Max ESPP' }) as HTMLButtonElement
    expect(chip.title).toBe(reason)
    // On the card only once the scenario sits on the chip's rate.
    expect(screen.queryByText(reason)).toBeNull()
    fireEvent.click(chip)
    expect(url()).toBe('/paycheck?whatif=espp_pct%3A0.21')
    expect(await screen.findByText(reason)).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/sandbox/decimal.test.ts src/components/paycheck/paycheckScenario.test.ts src/components/paycheck/TryItPanel.test.tsx
```

Expected: FAIL.
- `multiplyDecimals` and `maxEsppPlan` are not exported.
- Max ESPP still writes `0.15`, and the slider still stops at `0.15` in steps of `0.005`.

- [ ] **Step 3: Implement.**

**3a.** In `src/sandbox/decimal.ts`, after `subtractDecimals`, add:

```ts
/** a × b, exact: the scales add ("0.1" × "0.2" = "0.02", never 0.020000000000000004). */
export function multiplyDecimals(a: string, b: string): string {
  const pa = decimalsIn(a)
  const pb = decimalsIn(b)
  return unscaled(scaled(a, pa) * scaled(b, pb), pa + pb)
}
```

**3b.** In `src/components/paycheck/paycheckScenario.ts`:

1. The decimal import becomes
   `import { compareDecimals, divideDecimals, multiplyDecimals, subtractDecimals } from '../../sandbox/decimal'`,
   and the format import becomes `import { formatCurrency, formatCurrencyWhole, formatPct } from '../../utils/format'`.
2. Replace `// The §423 ceiling on the ESPP slider (spec §9): 15 % of salary.` and
   `export const ESPP_MAX_PCT = '0.15'` with:

```ts
// The plan's contribution range (2026-12-06 ESPP policy spec §7): 0, or 1–25 % of eligible pay.
// 15 % is the plan's maximum DISCOUNT, never a ceiling on the rate.
export const ESPP_MAX_PCT = '0.25'
export const ESPP_MIN_PCT = '0.01'
```

3. In the `KNOB_MAX` doc comment, `ESPP the §423 15 %` becomes `ESPP the plan's 25 %`.
4. After `esppPlanReason`, add:

```ts
/** Max ESPP's election (2026-12-06 spec §7): the cap ÷ salary floored to a WHOLE percent inside
 *  the plan's 1–25%. The reason names what the next whole percent would cost: the contribution
 *  dollars over the cap, which the plan refunds after the purchase. That "about" figure is display
 *  arithmetic on the chip's own two inputs (the lane's decision 7), never a figure the server sent.
 *  null when there is no salary, or not even 1% fits. */
export function maxEsppPlan(salary: string, cap: string): { pct: string; reason: string } | null {
  if (compareDecimals(salary, '0') <= 0) return null
  const ratio = divideDecimals(cap, salary, 2)
  if (ratio === null) return null
  if (compareDecimals(ratio, ESPP_MAX_PCT) >= 0) {
    return { pct: ESPP_MAX_PCT, reason: "Max ESPP sets 25%, the plan's maximum." }
  }
  if (compareDecimals(ratio, ESPP_MIN_PCT) < 0) return null
  const next = subtractDecimals(ratio, '-0.01') // one whole percent up
  const over = subtractDecimals(multiplyDecimals(salary, next), cap)
  return {
    pct: ratio,
    reason: `Max ESPP stops at ${Number(shiftPoint(ratio, 2))}% — ${Number(shiftPoint(next, 2))}% would put about ${formatCurrencyWhole(over)} over the cap, refunded after the purchase.`,
  }
}
```

5. In `paycheckPresets`:
   - Delete the `// Two ceilings, both real: …` comment and the `clamp` and `fraction` consts under it. Max
     ESPP was their only caller.
   - Right after `const softEspp = ctx.softLimitFor(LIMIT_ESPP_423)`, add:

```ts
  // The PRACTICAL cap where the row has one: the §423 limit buys fewer contribution dollars
  // than itself at a plan discount, so sizing from 25,000 would build the very scenario the
  // pace strip beside this chip grades "over". The statutory figure is the fallback, for a row
  // (or a warm pre-batch snapshot) that carries no practical cap.
  const esppCap = softEspp ?? espp
  const esppPlan = esppCap === null ? null : maxEsppPlan(ctx.salary, esppCap)
```

   - Replace the `maxespp` preset object with:

```ts
    {
      id: 'maxespp',
      label: 'Max ESPP',
      disabled: planRefusal !== undefined || espp === null || esppPlan === null,
      title:
        planRefusal ??
        (espp === null
          ? `Enter this year's ESPP §423 limit ${LIMITS_HINT} (the ESPP pace row appears once ESPP is above 0%)`
          : esppPlan === null
            ? 'Less than 1% of salary fits the cap'
            : esppPlan.reason),
      apply: () => {
        if (planRefusal !== undefined || esppPlan === null) return
        // A whole percent inside the plan's 1–25% (2026-12-06 spec §7), so the chip always lands
        // on the slider's own track.
        apply({ espp_pct: esppPlan.pct })
      },
    },
```

**3c.** In `src/components/paycheck/TryItPanel.tsx`:

1. In the `./paycheckScenario` import list, add `LIMIT_ESPP_423,` after `LIMIT_401K_ELECTIVE,` and
   `maxEsppPlan,` after `labelForPaycheck,`.
2. After `const esppParticipants = breakdown.espp_participants ?? []`, add:

```ts
  // Max ESPP's whole-percent election (2026-12-06 spec §7), off the same cap and salary the chip
  // sizes from, so the line under the chips and the chip's title can never disagree.
  const esppCap = softLimitFor(LIMIT_ESPP_423) ?? limitFor(LIMIT_ESPP_423)
  const esppPlan =
    esppParticipant && esppCap !== null
      ? maxEsppPlan(scenario.annual_salary ?? profile.annual_salary, esppCap)
      : null
  const atEsppPlan =
    esppPlan !== null &&
    scenario.espp_pct !== undefined &&
    compareDecimals(scenario.espp_pct, esppPlan.pct) === 0
```

3. In the `presets` slot, after the `{!esppParticipant && …}` line, add:

```tsx
          {/* Why Max ESPP stopped where it did, said on the card once the scenario sits on its
              rate (2026-12-06 spec §7) — a hover-only reason is invisible to most readers. */}
          {esppPlan !== null && atEsppPlan && <p className="drill-hint">{esppPlan.reason}</p>}
```

4. In the ESPP `SliderBox`, `hint="Capped at 15% — the §423 ceiling."` becomes
   `hint="Plan range: 1–25% of eligible pay"`, and `step="0.005"` becomes `step="0.01"`.

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/sandbox src/components/paycheck src/pages/PaycheckPage.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/sandbox/decimal.ts src/sandbox/decimal.test.ts src/components/paycheck/paycheckScenario.ts src/components/paycheck/paycheckScenario.test.ts src/components/paycheck/TryItPanel.tsx src/components/paycheck/TryItPanel.test.tsx
```

Expected: PASS.
- The sandbox conformance walk stays green: the panel's new imports are pure.
- The codec's own fence is unchanged: the URL still takes any percentage the server's [0, 1] takes. Only the
  track and the chip moved.

- [ ] **Step 5: Commit.**

```bash
git add src/sandbox/decimal.ts src/sandbox/decimal.test.ts src/components/paycheck/paycheckScenario.ts src/components/paycheck/paycheckScenario.test.ts src/components/paycheck/TryItPanel.tsx src/components/paycheck/TryItPanel.test.tsx
git commit -m "feat(espp-ui): ESPP slider spans the plan's 1-25% and Max ESPP floors to a whole percent" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 13: The pace row names its practical-cap basis and the purchase year

**Files:**
- Modify: `src/components/paycheck/PacePanel.tsx`
- Modify: `src/components/paycheck/PacePanel.test.tsx`

- [ ] **Step 1: Write the failing tests.** In `src/components/paycheck/PacePanel.test.tsx`:

1. In `'sends the reader to the profile for the employer money, and to the ESPP page for the chained figures'`,
   replace `expect(text).toContain('autumn checks count toward next year')` with:

```ts
  expect(text).toContain("so from September it grades next year's")
  expect(text).toContain("at today's price when it is below your subscription price")
```

2. Append at the end of the file:

```tsx
// Invented (the repo is public): a plan with a $100.00 subscription price and an $80.00 quote —
// 25,000 × ceil2(0.85 × 80.00) ÷ 100.00 = 17,000.00 of contributions buys the whole §423 cap.
const ACME_PACE: PaceItem = {
  key: 'limit_espp_423',
  label: 'ESPP §423 annual',
  annualized: '15000.00',
  limit: '25000.00',
  ratio: '0.6000',
  tone: 'ok',
  soft_limit: '17000.00',
  soft_ratio: '0.8824',
  soft_limit_basis: 'quote',
}

it('says the practical cap is priced at today’s quote when that is below the subscription price', () => {
  renderPanel([ACME_PACE])
  const meter = screen.getByRole('meter')
  expect(meter.getAttribute('aria-valuetext')).toBe(
    "$15,000.00 of $17,000.00 practical cap at today's price; §423 cap $25,000.00",
  )
  fireEvent.mouseOver(meter.querySelector('.pace-soft-tick') as HTMLElement)
  expect(tipText()).toBe("Practical cap $17,000.00 at today's price, of the $25,000.00 §423 cap")
})

it('says the practical cap holds while the price stays above the subscription price', () => {
  // 25,000 × 0.85 = 21,250 when the subscription price is the lower of the two; 15,000 ÷ 21,250 = 0.7059.
  renderPanel([{ ...ACME_PACE, soft_limit: '21250.00', soft_ratio: '0.7059', soft_limit_basis: 'subscription' }])
  expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toBe(
    '$15,000.00 of $21,250.00 practical cap while the price stays above your subscription price; §423 cap $25,000.00',
  )
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/components/paycheck/PacePanel.test.tsx
```

Expected: FAIL. The hint still says "autumn checks count toward next year", and neither basis phrase is
printed.

- [ ] **Step 3: Implement** in `src/components/paycheck/PacePanel.tsx`.

1. Above `function PaceRow`, add:

```ts
// What the ESPP row's practical cap assumed (2026-12-06 spec §8): today's quote when it is below
// the subscription price, else the subscription price itself. A pre-batch row names neither, and
// its copy stays exactly as it was.
const BASIS_WORDS: Record<'quote' | 'subscription', string> = {
  quote: "at today's price",
  subscription: 'while the price stays above your subscription price',
}
```

2. In `PaceRow`, after `const softRatio = item.soft_ratio ?? null`, add:

```ts
  const basis = item.soft_limit_basis == null ? '' : ` ${BASIS_WORDS[item.soft_limit_basis]}`
```

3. In `valueText`, the practical-cap branch becomes:
   ``? `${formatCurrency(item.annualized)} of ${formatCurrency(softLimit)} practical cap${basis}; §423 cap ${formatCurrency(item.limit)}` ``

4. In `capLine`, the practical-cap branch becomes:
   ``? `Practical cap ${formatCurrency(softLimit)}${basis === '' ? '' : `${basis},`} of the ${formatCurrency(item.limit)} §423 cap` ``

5. In the panel's `InfoHint` text, replace the two ESPP sentences ("The ESPP row grades the purchases that fall
   in this calendar year, so autumn checks count toward next year. Its cap is the most contribution dollars the
   §423 limit can buy at your plan discount; the exact chained figures live on the ESPP page.") with:
   "The ESPP row grades one purchase year — the February and August purchases your checks fund — so from
   September it grades next year's. Its practical cap is the most contribution dollars the §423 limit can buy at
   your plan discount, at today's price when it is below your subscription price; the exact chained figures live
   on the ESPP page."

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/components/paycheck
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/paycheck/PacePanel.tsx src/components/paycheck/PacePanel.test.tsx
```

Expected: PASS. The older tick and focus pins read rows without `soft_limit_basis`, so their copy is
unchanged.

- [ ] **Step 5: Commit.**

```bash
git add src/components/paycheck/PacePanel.tsx src/components/paycheck/PacePanel.test.tsx
git commit -m "feat(espp-ui): pace row names its practical-cap basis and the purchase year" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 14: The paycheck ESPP box — the rate advisory and the plan-range belt

**Files:**
- Modify: `src/pages/PaycheckPage.tsx`
- Modify: `src/pages/PaycheckPage.test.tsx`

- [ ] **Step 1: Write the failing tests.** In `src/pages/PaycheckPage.test.tsx`, inside
`describe('PaycheckPage — the profile form', …)`, replace the whole
`it('bounds a percent in the box’s own vocabulary, not the stored fraction’s', …)` block. Its ESPP 100% is now
outside the plan, so the 0–100 rule moves to the 401(k) box. Use:

```tsx
  it('bounds a percent in the box’s own vocabulary, not the stored fraction’s', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByLabelText('Effective date')

    type('Effective date', '2026-07-01')
    type('Traditional 401(k) %', '110')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))

    // NOT the server's "trad_401k_pct must be between 0 and 1": this box holds 13 for 13%, so the
    // stored fraction's sentence would call a perfectly good 13 out of range and wave a 0.5 (half a
    // percent) through.
    expect(await screen.findByText('Traditional 401(k) % must be between 0 and 100')).toBeTruthy()
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()

    // The guard is a range, not a suspicion: the whole 100 is a legal deferral.
    type('Traditional 401(k) %', '100')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createProfile).mock.calls[0][0].trad_401k_pct).toBe('1')
  })

  it("holds the ESPP box to the plan's 1–25%, in the server's words (2026-12-06 spec §7)", async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByLabelText('Effective date')
    type('Effective date', '2026-07-01')

    // 30 is past the plan's top; 0.5 is half a percent, under its floor.
    for (const typed of ['30', '0.5']) {
      type('ESPP %', typed)
      fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
      expect(
        await screen.findByText('ESPP contributions are 1–25% of eligible pay — or 0 to not participate'),
      ).toBeTruthy()
    }
    expect(vi.mocked(createProfile)).not.toHaveBeenCalled()

    type('ESPP %', '25')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createProfile).mock.calls[0][0].espp_pct).toBe('0.25')
  })

  it('says when an ESPP rate can change, under the box and outside its label', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    const box = await screen.findByLabelText('ESPP %')
    const note = screen.getByText(
      'Raise your rate in open enrollment for the next period; outside it you may lower it once per period. A change never moves your subscription price.',
    )
    expect(note.className).toBe('paycheck-field-note')
    expect(note.closest('.paycheck-count-field')).toBe(box.closest('.paycheck-count-field'))
    // Outside the label: a label's text is the box's accessible name.
    expect(note.closest('label')).toBeNull()
  })
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/pages/PaycheckPage.test.tsx -t "profile form"
```

Expected: FAIL.
- ESPP 30 and 0.5 pass today's 0–100 rule, so `createProfile` is called.
- There is no advisory note.
- The moved 401(k) case passes already; that is fine.

- [ ] **Step 3: Implement** in `src/pages/PaycheckPage.tsx`.

1. After the `../utils/percent` import, add `import { ESPP_RATE_ADVISORY, ESPP_RATE_RANGE, isPlanRate } from '../utils/espp'`.
2. In `submit`'s `PCT_FIELDS` loop, right after the `if (value < 0 || value > 100) { … }` block (inside the
   loop), add:

```ts
      // The ESPP plan's own range (2026-12-06 spec §7), in the server's 422 words: 0, or 1–25 on
      // this box's scale. Blank is a real zero here, and zero is "not participating".
      if (field === 'espp_pct' && !isPlanRate(canonicalAmount(text || '0', { expressions: false }))) {
        fail(field, ESPP_RATE_RANGE)
        return
      }
```

3. Replace the `{PCT_FIELDS.map(({ field, label }) => ( <label key={field}> … </label> ))}` block with:

```tsx
        {PCT_FIELDS.map(({ field, label }) =>
          field === 'espp_pct' ? (
            // The advisory sits OUTSIDE the label (the HSA count field's shape): a label's text is
            // its box's accessible name, and a sentence swallowed into it would rename the box.
            <div className="paycheck-count-field" key={field}>
              <label>
                {label}
                <AmountInput kind="percent" id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
              </label>
              {/* 2026-12-06 spec §7: when a rate can change, and what it never moves. */}
              <span className="paycheck-field-note">{ESPP_RATE_ADVISORY}</span>
            </div>
          ) : (
            <label key={field}>
              {label}
              {/* State stays HUMAN-scale ("13" = 13%); the shift to the stored fraction
                  happens at the wire, in submit's `pct`. */}
              <AmountInput kind="percent" id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
            </label>
          ),
        )}
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/pages/PaycheckPage.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/pages/PaycheckPage.tsx src/pages/PaycheckPage.test.tsx
```

Expected: PASS.
- Every stored profile in the fixtures holds 0%, 11% or 15% ESPP, inside the range, so the older saves still
  write.
- `.paycheck-count-field` is already styled under `.paycheck-form`.

- [ ] **Step 5: Commit.**

```bash
git add src/pages/PaycheckPage.tsx src/pages/PaycheckPage.test.tsx
git commit -m "feat(espp-ui): paycheck ESPP box gets the rate advisory and the plan range" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 15: What-if ESPP legs take shares and a sale date

**Files:**
- Modify: `src/sandbox/scenarioUrl.ts`, `src/sandbox/scenarioUrl.test.ts`
- Modify: `src/components/taxes/taxScenario.ts`, `src/components/taxes/taxScenario.test.ts`
- Modify: `src/components/taxes/WhatIfPanel.tsx`, `src/components/taxes/WhatIfPanel.test.tsx`

- [ ] **Step 1: Write the failing tests.**

In `src/sandbox/scenarioUrl.test.ts`, inside `describe('sale / espp / retire / override / knob round trips', …)`,
after `it('espp: lot id and optional price', …)`, add:

```ts
  it('espp: shares and a sale date ride after the price, by position (2026-12-06 spec §9)', () => {
    expect(parseEspp(['3', '', '12.5'])).toEqual({ lot_id: 3, shares: '12.5' })
    expect(parseEspp(['3', '150', '12.5', '2031-06-02'])).toEqual({
      lot_id: 3,
      sale_price: '150',
      shares: '12.5',
      sale_date: '2031-06-02',
    })
    expect(parseEspp(['3', '', '', '2031-06-02'])).toEqual({ lot_id: 3, sale_date: '2031-06-02' })
    expect(parseEspp(['3', '', '0'])).toBeNull() // selling nothing is not a sale
    expect(parseEspp(['3', '', '.5'])).toBeNull() // the wire spelling only
    expect(parseEspp(['3', '', '', '2031-13-01'])).toBeNull()
    expect(parseEspp(['3', '', '', '06/02/2031'])).toBeNull()
    expect(parseEspp(['3', '', '', '', ''])).toBeNull() // five fields
    // Positional: an empty placeholder keeps a later field in its slot; trailing empties drop, so a
    // lot-only leg is still `espp:3`, byte for byte.
    expect(formatEspp({ lot_id: 3, shares: '12.5' })).toBe('espp:3::12.5')
    expect(formatEspp({ lot_id: 3, sale_price: '150', shares: '12.5', sale_date: '2031-06-02' })).toBe(
      'espp:3:150:12.5:2031-06-02',
    )
    expect(formatEspp({ lot_id: 3, sale_date: '2031-06-02' })).toBe('espp:3:::2031-06-02')
  })
```

In `src/components/taxes/taxScenario.test.ts`:
- add `defaultEsppSaleDate` to the `./taxScenario` import list;
- inside `describe('tax scenario codec', …)`, after
  `it('copies the scenario into the what-if body, omitting overrides when there are none', …)`, add:

```ts
  it('copies an ESPP leg’s shares and sale date into the body (2026-12-06 spec §9)', () => {
    expect(toWhatIfBody(2031, decodeTax(['espp:3::12.5:2031-06-02'])).espp_sales).toEqual([
      { lot_id: 3, shares: '12.5', sale_date: '2031-06-02' },
    ])
  })
```

- append at the end of the file:

```ts
describe('defaultEsppSaleDate (2026-12-06 spec §9)', () => {
  it('is today in the current year, Jan 1 of a later one, and never earlier than today', () => {
    expect(defaultEsppSaleDate(2031, '2031-03-10')).toBe('2031-03-10')
    expect(defaultEsppSaleDate(2030, '2031-03-10')).toBe('2031-03-10')
    expect(defaultEsppSaleDate(2032, '2031-03-10')).toBe('2032-01-01')
  })
})
```

In `src/components/taxes/WhatIfPanel.test.tsx`:
- add `import { setServerToday } from '../../utils/productToday'` below the `./WhatIfPanel` import;
- append at the end of the file:

```tsx
describe('WhatIfPanel — an ESPP leg sells a slice on a day (2026-12-06 spec §9)', () => {
  // "Today" is in 2031 and so is the what-if year, so the default day is today. The file's lot 3
  // (invented): 30 shares bought Feb 28, 2026 at $85.00 from a $100.00 subscription price.
  const arrive = async (entry = '/taxes?whatif=espp%3A3%3A150.00000') => {
    setServerToday('2031-03-10')
    mount(entry, { year: 2031 })
    await formReady()
  }

  it('prefills the whole lot and the default day, writes only what moved, and drops it again', async () => {
    await arrive()
    const shares = field('ESPP sale 1 shares')
    const day = field('ESPP sale 1 date')
    expect(shares.value).toBe('30')
    expect(shares.placeholder).toBe('whole lot')
    expect(day.value).toBe('2031-03-10')

    fireEvent.change(shares, { target: { value: '12.5' } })
    fireEvent.blur(shares)
    fireEvent.change(day, { target: { value: '2031-06-02' } })
    await waitFor(() => expect(url()).toBe('/taxes?whatif=espp%3A3%3A150.00000%3A12.5%3A2031-06-02'))
    await waitFor(() =>
      expect(lastBody()?.espp_sales).toEqual([
        { lot_id: 3, sale_price: '150.00000', shares: '12.5', sale_date: '2031-06-02' },
      ]),
    )

    // Back on the defaults — the lot's own count, the default day — the leg is what it was.
    fireEvent.change(shares, { target: { value: '30' } })
    fireEvent.blur(shares)
    fireEvent.change(day, { target: { value: '2031-03-10' } })
    await waitFor(() => expect(url()).toBe('/taxes?whatif=espp%3A3%3A150.00000'))
  })

  it("refuses more shares than the lot holds, in the oversell 422's shape", async () => {
    await arrive()
    const before = url()
    fireEvent.change(field('ESPP sale 1 shares'), { target: { value: '31' } })
    fireEvent.blur(field('ESPP sale 1 shares'))
    expect(screen.getByRole('alert').textContent).toContain(
      'Lot Feb 28, 2026: selling 31 shares — only 30 in the lot',
    )
    expect(url()).toBe(before)
  })

  it('drops a typed share count when the leg moves to another lot', async () => {
    vi.mocked(fetchLots).mockResolvedValue({
      ...lotsFixture(),
      lots: [lot(3, '2026-02-28', false), lot(5, '2025-08-29', false)],
    })
    await arrive('/taxes?whatif=espp%3A3%3A150.00000%3A12.5')
    fireEvent.change(screen.getByLabelText('ESPP lot'), { target: { value: '5' } })
    await waitFor(() => expect(url()).toBe('/taxes?whatif=espp%3A5%3A150.00000'))
  })

  it('names the sale day and the adjusted basis on each ESPP leg', async () => {
    // 12.5 sh × $150.00 = $1,875.00. Qualifying (more than 2 years after the grant, 1 after the
    // purchase), so the ordinary income is the lesser of the gain, 1,875.00 − 12.5 × 85.00 = 812.50,
    // and the grant-date discount, 12.5 × 15 % × 100.00 = 187.50. Adjusted basis 1,062.50 + 187.50 =
    // 1,250.00; capital gain 1,875.00 − 1,250.00 = 625.00.
    vi.mocked(runWhatIf).mockResolvedValue(
      resultFixture({
        espp_sale_details: [
          {
            lot_id: 3,
            purchase_date: '2026-02-28',
            shares: '12.5000',
            sale_price: '150.00000',
            proceeds: '1875.00',
            ordinary_income: '187.50',
            capital_gain: '625.00',
            term: 'long',
            disposition: 'qualifying',
            warnings: [],
            sale_date: '2031-06-02',
            adjusted_basis: '1250.00',
          },
        ],
      }),
    )
    await arrive('/taxes?whatif=espp%3A3%3A150.00000%3A12.5%3A2031-06-02')
    const section = (await screen.findByRole('heading', { name: 'ESPP legs' })).closest('.tax-section') as HTMLElement
    expect(within(section).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Lot',
      'Sale date',
      'Shares',
      'Sale price',
      'Proceeds',
      'Ordinary income',
      'Adjusted basis',
      'Capital gain',
      'Term',
      'Disposition',
    ])
    expect(within(section).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      'Feb 28, 2026',
      'Jun 2, 2031',
      '12.5',
      '$150.00',
      '$1,875.00',
      '$187.50',
      '$1,250.00',
      '$625.00',
      'long',
      'qualifying',
    ])
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/sandbox/scenarioUrl.test.ts src/components/taxes/taxScenario.test.ts src/components/taxes/WhatIfPanel.test.tsx
```

Expected: FAIL.
- `parseEspp` refuses more than two fields.
- `defaultEsppSaleDate` is not exported.
- The leg has no shares or date box, and the legs table has neither new column.

- [ ] **Step 3: Implement.**

**3a.** In `src/sandbox/scenarioUrl.ts`:

1. After `MONTH_TOKEN`, add:

```ts
/** `YYYY-MM-DD` with a plausible month and day; the server judges the rest. */
export const DAY_TOKEN = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/
```

2. Replace the `EsppEntry` doc comment, the interface, `parseEspp` and `formatEspp` with:

```ts
/** `espp:<lot_id>[:<price>[:<shares>[:<sale_date>]]]` — an ESPP lot sale (2026-12-06 spec §9).
 *  An empty field is the API's omit case: the ESPP quote, the whole lot, the default day.
 *  Mirrors EsppSaleIn. */
export interface EsppEntry {
  lot_id: number
  sale_price?: string
  shares?: string
  sale_date?: string
}

export function parseEspp(fields: string[]): EsppEntry | null {
  if (fields.length < 1 || fields.length > 4) return null
  const [id, price = '', shares = '', date = ''] = fields
  if (!isPositiveInt(id)) return null
  if (price !== '' && (!isWireDecimal(price) || Number(price) <= 0)) return null
  if (shares !== '' && (!isWireDecimal(shares) || Number(shares) <= 0)) return null
  if (date !== '' && !DAY_TOKEN.test(date)) return null
  const espp: EsppEntry = { lot_id: Number(id) }
  if (price !== '') espp.sale_price = price
  if (shares !== '') espp.shares = shares
  if (date !== '') espp.sale_date = date
  return espp
}

export function formatEspp(espp: EsppEntry): string {
  // Positional: a later field keeps the earlier ones as empty placeholders, and trailing empties
  // drop — so a leg on its defaults is spelled exactly as it was before the batch.
  const fields = [String(espp.lot_id), espp.sale_price ?? '', espp.shares ?? '', espp.sale_date ?? '']
  while (fields.length > 1 && fields[fields.length - 1] === '') fields.pop()
  return formatEntry('espp', ...fields)
}
```

**3b.** In `src/components/taxes/taxScenario.ts`:

1. In `toWhatIfBody`, the `espp_sales` map becomes:

```ts
  const espp_sales: EsppSaleIn[] = scenario.espp.map((e) => ({
    lot_id: e.lot_id,
    ...(e.sale_price === undefined ? {} : { sale_price: e.sale_price }),
    // 2026-12-06 spec §9: omitted = the whole lot, sold on the server's default day.
    ...(e.shares === undefined ? {} : { shares: e.shares }),
    ...(e.sale_date === undefined ? {} : { sale_date: e.sale_date }),
  }))
```

2. After `toWhatIfBody`, add:

```ts
/** The what-if's default ESPP sale day — the server's own rule (2026-12-06 spec §9): today when
 *  the what-if year is the current one, else Jan 1 of that year, but never earlier than today.
 *  The panel shows it in each leg's date box and leaves it out of the URL. */
export function defaultEsppSaleDate(year: number, today: string): string {
  const jan1 = `${year}-01-01`
  return jan1 > today ? jan1 : today
}
```

**3c.** In `src/components/taxes/WhatIfPanel.tsx`:

1. Imports:
   - after the `../../sandbox/DeltaChip` import, add `import { compareDecimals, trimZeros } from '../../sandbox/decimal'`;
   - after the `../../utils/format` import, add `import { useProductToday } from '../../utils/productToday'`;
   - add `defaultEsppSaleDate,` after `decodeTax,` in the `./taxScenario` import list.
2. Replace the comment above `esppLegFor` with:

```ts
// A new leg sells the whole lot on the default day (2026-12-06 spec §9). Both are omitted, so
// the URL stays `espp:<lot>:<price>`; the price is prefilled from the quote the lots table
// itself was priced at.
```

3. After `const unsoldLots = …`, add:

```ts
  // The default ESPP sale day (2026-12-06 spec §9). Each leg's date box shows it, and it is
  // never written to the URL: the server picks the same day when the field is omitted.
  const today = useProductToday()
  const saleDay = defaultEsppSaleDate(year, today)
```

4. Replace `setEspp` (the `const setEspp = …` statement) with:

```ts
  // Switching the lot drops a typed share count (the lane's decision 17): it belonged to the old
  // lot, and keeping it is an oversell one click from happening. The price and the day stay.
  const setEsppLot = (index: number, lotId: number) =>
    patch(
      (s) => ({
        ...s,
        espp: s.espp.map((leg, i) => {
          if (i !== index) return leg
          const next: EsppEntry = { ...leg, lot_id: lotId }
          delete next.shares
          return next
        }),
      }),
      true,
    )
  // One optional field of one ESPP leg: a value writes it, undefined deletes it — the omit case,
  // which the server reads as its default (spec §9: the whole lot, the default day).
  const setEsppField = (index: number, key: 'shares' | 'sale_date', value: string | undefined, immediate: boolean) =>
    patch(
      (s) => ({
        ...s,
        espp: s.espp.map((leg, i) => {
          if (i !== index) return leg
          const next: EsppEntry = { ...leg }
          if (value === undefined) delete next[key]
          else next[key] = value
          return next
        }),
      }),
      immediate,
    )
```

5. The ESPP lot `<select>`'s `onChange` becomes `onChange={(e) => setEsppLot(index, Number(e.target.value))}`.
6. In the ESPP leg, between the price `DraftInput` and the `Remove` button, add:

```tsx
                    <DraftInput
                      ariaLabel={`ESPP sale ${index + 1} shares`}
                      placeholder="whole lot"
                      // The lot's own count until one is typed: the default, shown (spec §9).
                      value={leg.shares ?? (lot === undefined ? '' : trimZeros(lot.shares))}
                      validate={(text) => {
                        const shares = text.trim()
                        if (shares === '') return null // blank is the whole lot
                        const name = lot === undefined ? String(leg.lot_id) : formatDate(lot.purchase_date)
                        // The codec's fence (parseEspp), never a looser Number() test.
                        if (!isWireDecimal(shares) || !(Number(shares) > 0))
                          return `Lot ${name}: shares must be a number greater than 0, or blank for the whole lot — like 12.5`
                        // The server's oversell refusal, in this box's words.
                        if (lot !== undefined && compareDecimals(shares, lot.shares) > 0)
                          return `Lot ${name}: selling ${shares} shares — only ${formatShares(lot.shares)} in the lot`
                        return null
                      }}
                      onCommit={(text, immediate) => {
                        const shares = text.trim()
                        // Blank, or the lot's own count, is the default and leaves the URL (decision 17).
                        const whole = shares === '' || (lot !== undefined && compareDecimals(shares, lot.shares) === 0)
                        setEsppField(index, 'shares', whole ? undefined : shares, immediate)
                      }}
                      onInvalid={setFormError}
                    />
                    <input
                      type="date"
                      className="field-input"
                      aria-label={`ESPP sale ${index + 1} date`}
                      // The default day until another is picked (spec §9). Picking the default
                      // again, or clearing the box, leaves the URL (decision 12).
                      value={leg.sale_date ?? saleDay}
                      onChange={(e) => {
                        const picked = e.target.value
                        setEsppField(index, 'sale_date', picked === '' || picked === saleDay ? undefined : picked, true)
                      }}
                    />
```

7. In the `ESPP legs` table:
   - after `<th>Lot</th>`, add `<th>Sale date</th>`;
   - after `<th className="num">Ordinary income</th>`, add `<th className="num">Adjusted basis</th>`;
   - after the `<td>{formatDate(detail.purchase_date)}</td>` cell, add `<td>{formatDate(detail.sale_date)}</td>`;
   - after the `formatCurrency(detail.ordinary_income)` cell, add
     `<td className="num">{formatCurrency(detail.adjusted_basis)}</td>`.

   A pre-batch payload has neither field, and both cells print "—".

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/sandbox src/components/taxes src/pages/TaxesPage.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/sandbox/scenarioUrl.ts src/sandbox/scenarioUrl.test.ts src/components/taxes/taxScenario.ts src/components/taxes/taxScenario.test.ts src/components/taxes/WhatIfPanel.tsx src/components/taxes/WhatIfPanel.test.tsx
```

Expected: PASS.
- The parity fixture and the older ESPP-leg tests are unchanged: a leg on its defaults is still
  `espp:<lot>[:<price>]`, and its body still carries only `lot_id` and `sale_price`.
- The sandbox conformance walk stays green: `useProductToday` and the decimal helpers are not API modules.

- [ ] **Step 5: Commit.**

```bash
git add src/sandbox/scenarioUrl.ts src/sandbox/scenarioUrl.test.ts src/components/taxes/taxScenario.ts src/components/taxes/taxScenario.test.ts src/components/taxes/WhatIfPanel.tsx src/components/taxes/WhatIfPanel.test.tsx
git commit -m "feat(espp-ui): what-if ESPP legs take shares and a sale date" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 16: The calendar learns the withdrawal deadline and open enrollment

**Files:**
- Modify: `src/types/api.ts` (`CalendarEventType`)
- Modify: `src/components/calendar/calendarView.ts`, `src/components/calendar/calendarView.test.ts`
- Modify: `src/testing/calendarFixtures.ts`

- [ ] **Step 1: Write the failing tests.** In `src/components/calendar/calendarView.test.ts`:
1. Add `isDeadline,` after `hrefLabel,` in the `./calendarView` import list.
2. `expect(Object.keys(EVENT_TYPE_LABELS)).toHaveLength(12)` becomes `.toHaveLength(14)`, and
   `expect(CHIP_PRIORITY).toHaveLength(12)` becomes `.toHaveLength(14)`.
3. Append at the end of the file:

```ts
describe('the ESPP withdrawal deadline and open enrollment (2026-12-06 spec §10)', () => {
  it('labels both, ranks them right after the purchase, and keeps them off the deadline list', () => {
    expect(EVENT_TYPE_LABELS.espp_withdrawal).toBe('ESPP withdrawal deadline')
    expect(EVENT_TYPE_LABELS.espp_enrollment).toBe('ESPP open enrollment')
    const at = CHIP_PRIORITY.indexOf('espp_purchase')
    expect(CHIP_PRIORITY.slice(at, at + 4)).toEqual(['espp_purchase', 'espp_withdrawal', 'espp_enrollment', 'payday'])
    expect(DEADLINE_TYPES).toEqual(['tax_deadline', 'update_due', 'card_fee'])
  })

  it('sorts a crowded day by that rank, with the ESPP source and link', () => {
    // Invented: a purchase on Fri 2032-02-27 puts its withdrawal deadline ten days earlier, on
    // 2032-02-17. The enrollment event shares the day only to exercise the order.
    const payday = calendarEvent({ date: '2032-02-17', type: 'payday', label: 'Payday', amount: '5000.00', direction: 'in' })
    const enrollment = calendarEvent({ date: '2032-02-17', type: 'espp_enrollment', label: 'ESPP open enrollment (about)', basis: 'estimated' })
    const withdrawal = calendarEvent({ date: '2032-02-17', type: 'espp_withdrawal', label: 'ESPP withdrawal deadline (about)', basis: 'estimated' })
    expect(sortForCell([payday, enrollment, withdrawal]).map((e) => e.type)).toEqual([
      'espp_withdrawal',
      'espp_enrollment',
      'payday',
    ])
    expect(withdrawal.source).toBe('espp')
    expect(withdrawal.href).toBe('/espp')
    expect(isDeadline(withdrawal)).toBe(false)
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/components/calendar/calendarView.test.ts
```

Expected: FAIL. The labels and priorities hold 12 types, and `calendarEvent` has no source or href for the new
ones.

- [ ] **Step 3: Implement.**

1. In `src/types/api.ts`, append to the END of the `CalendarEventType` union (after `| 'card_anniversary'`):

```ts
  // 2026-12-06 ESPP policy spec §10: derived, "about" dates — ten days before each purchase, and the
  // 14th of the month before each period starts.
  | 'espp_withdrawal'
  | 'espp_enrollment'
```

2. In `src/components/calendar/calendarView.ts`:
   - add to `EVENT_TYPE_LABELS`, after `card_anniversary: 'Card anniversary',`:

```ts
  espp_withdrawal: 'ESPP withdrawal deadline',
  espp_enrollment: 'ESPP open enrollment',
```

   - in `CHIP_PRIORITY`, insert `'espp_withdrawal',` and `'espp_enrollment',` right after `'espp_purchase',`;
   - leave `DEADLINE_TYPES` alone. Both are about-dates the plan sets, not tasks to mark done (decision 11),
     and their colour comes from the `espp` source.

3. In `src/testing/calendarFixtures.ts`, add to the end of each map:
   - `TYPE_SOURCE`: `espp_withdrawal: 'espp',` and `espp_enrollment: 'espp',`;
   - `DEFAULT_REF`: `espp_withdrawal: 'withdrawal',` and `espp_enrollment: 'enrollment',`;
   - `DEFAULT_HREF`: `espp_withdrawal: '/espp',` and `espp_enrollment: '/espp',`.

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/components/calendar src/pages/CalendarPage.test.tsx
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/types/api.ts src/components/calendar/calendarView.ts src/components/calendar/calendarView.test.ts src/testing/calendarFixtures.ts
```

Expected: PASS. Nothing else switches over the event type exhaustively: `CashflowStrip`'s map is `Partial`.

- [ ] **Step 5: Commit.**

```bash
git add src/types/api.ts src/components/calendar/calendarView.ts src/components/calendar/calendarView.test.ts src/testing/calendarFixtures.ts
git commit -m "feat(espp-ui): calendar learns the withdrawal deadline and open enrollment" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 17: Overview flags a possible ESPP price reset

**Files:**
- Modify: `src/components/overview/attention.ts`
- Modify: `src/components/overview/attention.test.ts`

- [ ] **Step 1: Write the failing tests.** In `src/components/overview/attention.test.ts`:
- add `import { ACME_LOTS } from '../../testing/esppPolicyFixtures'` after the `../../utils/productToday` import;
- after `describe('attentionItems — ESPP qualifying window', …)`, add:

```ts
describe('attentionItems — ESPP price reset watch (2026-12-06 spec §5)', () => {
  // ACME's next purchase is Fri 2032-02-27, and the quote sits below its subscription price.
  // Found by key: the 2026 baseline around it has its own opinions about a 2031 "today".
  const reset = (today: string, lots: EsppLotsResponse = ACME_LOTS) =>
    attentionItems(inputs({ lots }), today).find((item) => item.key === 'espp-reset')

  it('flags the purchase when it is within 75 days', () => {
    // Dec 20 → Feb 27: 11 + 31 + 27 = 69 days.
    expect(reset('2031-12-20')).toEqual({
      key: 'espp-reset',
      text: 'Your ESPP may reset after the Feb 27, 2032 purchase',
      to: '/espp',
    })
  })

  it('counts both ends of the window — 75 days ahead and the purchase day itself', () => {
    expect(reset('2031-12-14')).toBeDefined() // 17 + 31 + 27 = 75
    expect(reset('2032-02-27')).toBeDefined() // 0
    expect(reset('2031-12-13')).toBeUndefined() // 76
    expect(reset('2032-02-28')).toBeUndefined() // the purchase has passed
  })

  it('stays quiet when the quote is not below, and on a payload from before the watch', () => {
    expect(reset('2031-12-20', { ...ACME_LOTS, reset_watch: { below_subscription: null, suggested_offerings: [] } })).toBeUndefined()
    expect(reset('2031-12-20', { ...ACME_LOTS, reset_watch: undefined })).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run them and see them fail.**

```bash
npx vitest run --no-cache src/components/overview/attention.test.ts -t "reset watch"
```

Expected: FAIL. There is no `espp-reset` item.

- [ ] **Step 3: Implement** in `src/components/overview/attention.ts`.

1. Add `import { daysBetween } from '../../utils/months'` after the `../../utils/format` import.
2. After `const ESPP_WINDOW_DAYS = 30`, add:

```ts
// The price reset watch's Overview line (2026-12-06 spec §5): from 75 days before the next
// purchase through the purchase day itself.
const ESPP_RESET_WINDOW_DAYS = 75
```

3. Right after the `if (qualifying.length > 0) { … }` block, add:

```ts
  // ESPP — the server's reset watch: the quote sits below the next purchase's subscription price.
  // Whether a reset follows is the plan's rule, so the line says "may".
  const below = data.lots?.reset_watch?.below_subscription ?? null
  if (below !== null) {
    const days = daysBetween(todayIso, below.purchase_date)
    if (days >= 0 && days <= ESPP_RESET_WINDOW_DAYS) {
      items.push({
        key: 'espp-reset',
        text: `Your ESPP may reset after the ${formatDate(below.purchase_date)} purchase`,
        to: '/espp',
      })
    }
  }
```

- [ ] **Step 4: Run them and see them pass.**

```bash
npx vitest run --no-cache src/components/overview
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/overview/attention.ts src/components/overview/attention.test.ts
```

Expected: PASS. The ordering test is unchanged: its lots carry no `reset_watch`.

- [ ] **Step 5: Commit.**

```bash
git add src/components/overview/attention.ts src/components/overview/attention.test.ts
git commit -m "feat(espp-ui): overview flags a possible ESPP price reset" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 18: The guide and the glossary learn the ESPP policy rules

**Files:**
- Modify: `src/guide/content/pages-income.tsx` (the ESPP card, from `tasks:` down)
- Modify: `src/guide/content/reference.tsx` (six glossary terms)
- Create: `src/guide/esppGuide.test.ts`

The guide's own fences (`src/guide/guideContent.test.ts`) keep holding the new copy to the UI:
- every `**Label**` must exist in a non-guide source;
- every `where` segment must be a page, a view or UI text;
- steps are at most 160 characters;
- a page card shows 3–8 tasks and at most 5 card-level watch lines.

The new copy uses labels that Tasks 4, 6, 9 and 11 put in the source: **Use close**, **Price reset watch**,
**Add reset offering**, **Assume a price reset** and **Purchase cost**. The longest new step is 152
characters. The card ends at 8 visible tasks and 5 card watch lines, both at their caps. That is why
the withdrawal and enrollment guidance goes in a task watch line (decision 14).

- [ ] **Step 1: Write the failing test.** Create `src/guide/esppGuide.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import type { GuideCard } from './types'

// The ESPP policy rules in the guide's words (2026-12-06 spec §11): the first qualifying day, the
// first trading day, the price reset watch, the 1–25% range, the withdrawal deadline, and the
// purchase cost against the tax basis. guideContent.test.ts already holds every label and link to
// the UI; this pins the words, the new task's place and the glossary terms.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const espp = cards.find((card) => card.id === 'page-espp')
const glossary = cards.find((card) => card.id === 'ref-glossary')

/** Every line the ESPP card can show: task titles, steps and watch lines, visible and folded,
 *  and the card's own watch lines. */
const esppText = (): string =>
  [
    ...[...(espp?.tasks ?? []), ...(espp?.more ?? [])].flatMap((task) => [task.title, ...task.steps, ...(task.watch ?? [])]),
    ...(espp?.watch ?? []),
  ].join('\n')

describe('the ESPP guide card (2026-12-06 spec §11)', () => {
  it('names the policy rules', () => {
    const text = esppText()
    for (const phrase of [
      'first qualifying day',
      'first trading day',
      '**Add reset offering**',
      '**Assume a price reset**',
      '1–25%',
      '10 days before a purchase',
      '**Purchase cost**',
      'Form 8949',
    ]) {
      expect(text, phrase).toContain(phrase)
    }
  })

  it('no longer keys an offering on the enrollment date or a close before it', () => {
    const text = esppText()
    expect(text).not.toContain('the enrollment date')
    expect(text).not.toContain('on or before it')
  })

  it('adds the reset watch before the plan settings — eight visible tasks, the cap', () => {
    expect(espp?.tasks.map((task) => task.id)).toEqual([
      'espp-offering-add',
      'espp-close-chip',
      'espp-lot-add',
      'espp-lot-sold',
      'espp-model-sale',
      'espp-purchase-model',
      'espp-reset-watch',
      'espp-plan-settings',
    ])
  })
})

describe('the glossary’s ESPP policy terms (2026-12-06 spec §11)', () => {
  it('puts the six terms right before the qualifying date', () => {
    const titles = (glossary?.definitions ?? []).map((definition) => definition.title)
    const at = titles.indexOf('Qualifying date · bargain element')
    expect(at).toBeGreaterThanOrEqual(6)
    expect(titles.slice(at - 6, at)).toEqual([
      'First qualifying day',
      'Grant date (ESPP)',
      'Price reset',
      'Open enrollment',
      'Form 3922',
      'Form 8949 adjustment',
    ])
  })
})
```

- [ ] **Step 2: Run it and see it fail.**

```bash
npx vitest run --no-cache src/guide/esppGuide.test.ts
```

Expected: FAIL, all four tests.
- The card says neither "first qualifying day" nor "first trading day".
- The offering step still says "the enrollment date", and the chip step says "on or before it".
- The card has 7 visible tasks and no `espp-reset-watch`.
- The six titles before the qualifying term are older terms.

- [ ] **Step 3: Implement.**

**3a.** In `src/guide/content/pages-income.tsx`, inside the ESPP card (`id: 'page-espp'`), replace
everything from its `    tasks: [` line through the closing `    ],` of its card-level `watch` array
(the line just above the card's closing `  },`, before `id: 'page-taxes'`) with the block below.
- The `id`, `title`, `purpose`, `to`, `views` and card `keywords` lines above it stay as they are (the
  comp-ui overlap rule).
- `espp-lot-sold`, `espp-plan-settings`, `espp-reset-period` and `espp-read-charts` are copied unchanged.

```tsx
    tasks: [
      {
        id: 'espp-offering-add',
        title: 'Add an offering — a new subscription period',
        where: 'ESPP → Lots → Subscription offerings',
        steps: [
          'Type **Offering start** — the offering’s first trading day, not the enrollment window — and the **Subscription price**, that day’s close.',
          'Press **Add offering**; **Offering notes** are optional.',
          'Each purchase is priced from the offering covering its purchase date. A reset is another row; every purchase after it re-prices.',
        ],
        to: '/espp?section=lots',
        keywords: ['offering', 'subscription period', 'enrollment', 'new espp period', 'reset', 'first trading day', 'grant date'],
      },
      {
        id: 'espp-close-chip',
        title: 'Use the first trading day’s close',
        where: 'ESPP → Lots → Subscription offerings',
        steps: [
          'Type the start date first — a chip then offers the first stored close on or after it, up to 10 days on.',
          'Press **Use** to copy the close into **Subscription price**. When the typed day had no trading, the chip names the next session and moves the start too.',
        ],
        to: '/espp?section=lots',
        watch: ['The chip needs an employer ticker whose stored prices reach that date.'],
        keywords: ['close price', 'subscription price', 'first trading day'],
      },
      {
        id: 'espp-lot-add',
        title: 'Add a purchase lot',
        where: 'ESPP → Lots',
        steps: [
          'Type the **Purchase date** — the offering covering it fills **Subscription** and, in **Qualifying date**, the first qualifying day.',
          'Type **Shares** and **FMV**, the purchase-day close; leave **Purchase price** blank to derive it at the plan discount, rounded up to the cent.',
          'Press **Add lot**. On a new lot you may leave **Qualifying date** blank — the first qualifying day is then set when the lot is added.',
        ],
        to: '/espp?section=lots',
        watch: [
          'A purchase date no offering covers pre-fills neither box — type the subscription price and the qualifying date yourself.',
          'A typed qualifying date earlier than the first qualifying day is refused; a later one, from your broker’s record, is kept.',
          'A stored lot that breaks a rule is listed above the form with its fix — **Use close** or a date chip. Check a price warning against your Form 3922.',
        ],
        keywords: ['lot', 'purchase', 'espp buy', 'shares bought', 'first qualifying day', 'form 3922'],
      },
      {
        id: 'espp-lot-sold',
        title: 'Mark a lot sold',
        where: 'ESPP → Lots',
        steps: [
          'Press **Edit** on the lot, type **Sold date** and **Sold price**, then press **Save lot**.',
          'To un-sell it, empty both boxes and save again.',
          'A sold row is then measured at its sale price; every other row at the live quote.',
        ],
        to: '/espp?section=lots',
        watch: ['A sold lot loses its Model sale link and can no longer be picked as a what-if leg.'],
        keywords: ['sell espp', 'sold lot', 'disposition', 'sale'],
      },
      {
        id: 'espp-model-sale',
        title: 'Model selling a lot',
        where: 'ESPP → Lots',
        steps: [
          'Press **Model sale** on an unsold row.',
          'Taxes opens in **What-if** with the whole lot as one leg, sold today — or on Jan 1 of a later what-if year.',
          'Type fewer shares or another sale date in the leg to model a slice or a later day; nothing is written, on either page.',
        ],
        to: '/espp?section=lots',
        watch: ['Only the what-if sells part of a lot: a lot is recorded as sold whole.'],
        keywords: ['tax on espp sale', 'model sale', 'sale date', 'partial sale'],
      },
      {
        id: 'espp-purchase-model',
        title: 'Model the year’s purchases and the $25k limit',
        where: 'ESPP → Purchase model',
        steps: [
          'Press the year chip you want to model.',
          'Leave **Subscription price**, **Purchase FMV** and **Carry-forward** blank: each purchase takes its offering’s price and its own FMV.',
          'A typed **Subscription price** overrides the whole year; a typed **Purchase FMV** moves only the purchases still ahead.',
          'Edit **Base**, **Additional** and **Contrib %** — 1–25%, or 0 to sit a period out — then press **Save & recalculate**.',
          'Tick **Assume a price reset**: after a purchase whose FMV is below its subscription price, the year’s later purchases price from a new offering.',
          'The meter draws one bar per period against $25,000; every figure under it is the server’s.',
        ],
        to: '/espp?section=purchase',
        watch: [
          'An edited cell does not reach the chain until you save — the card counts the periods still pending.',
          'A period whose stored rate differs from your paycheck’s is listed with a fix that sets it to the paycheck’s rate.',
          'Raise a rate in open enrollment, about the 14th–28th of the month before a period; withdraw at least 10 days before a purchase. The calendar marks both.',
        ],
        keywords: ['25k', 'limit', 'purchase model', 'contribution percent', 'assume a reset', 'open enrollment', 'withdraw'],
      },
      {
        id: 'espp-reset-watch',
        title: 'Act on the price reset watch',
        where: 'ESPP → Summary → Price reset watch',
        steps: [
          'When the quote sits below your subscription price, **Price reset watch** names the next purchase at risk.',
          'For a past purchase that closed below its subscription price, press **Add reset offering** — the offering form opens filled in.',
          'Check the start and the price, then press **Add offering**; nothing is saved until you do.',
        ],
        to: '/espp',
        watch: ['Overview flags it in the 75 days before the purchase. Whether a reset happens is your plan’s rule — the page only suggests.'],
        keywords: ['price reset', 'reset', 'below subscription', 'new offering', 'reset offering'],
      },
      {
        id: 'espp-plan-settings',
        title: 'Set the plan discount and ticker',
        where: 'Settings → Planning → Plan assumptions',
        steps: ['Type the **ESPP ticker** and **ESPP discount (%)** — without both, lots can be neither priced nor derived.'],
        to: '/settings?section=planning#plan-assumptions',
        keywords: ['espp discount', 'employer ticker'],
      },
    ],
    more: [
      {
        id: 'espp-offering-edit',
        title: 'Edit or delete an offering',
        where: 'ESPP → Lots → Subscription offerings',
        steps: ['Press **Edit** or **Delete** on a row — every purchase it covers re-prices. A flagged row is listed above the form with its fix.'],
        to: '/espp?section=lots',
      },
      {
        id: 'espp-reset-period',
        title: 'Reset a stored period',
        where: 'ESPP → Purchase model',
        steps: ['Press **Reset** on a stored row to drop your figures and return it to derived values.'],
        to: '/espp?section=purchase',
      },
      {
        id: 'espp-read-charts',
        title: 'Change what the Summary charts show',
        where: 'ESPP → Summary → Lot anatomy',
        steps: [
          'Toggle **Dollars** or **Per share** on **Lot anatomy** — the same split, a different scale.',
          'Pick a **History window** chip on the price chart; a window longer than the stored history is shut.',
        ],
        to: '/espp',
      },
    ],
    watch: [
      'A capped purchase refunds the leftover cash and carries nothing into the next period.',
      'With no employer ticker in Settings → Planning → Plan assumptions, nothing on this page has a market value.',
      'Deleting an offering or lot removes it immediately; use Undo in the toast or Settings → Data → Activity to restore it.',
      'A lot qualifies on its first qualifying day: the day after the later of two anniversaries — 2 years from the offering’s first trading day, 1 year from the purchase.',
      '**Purchase cost** is what the 1099-B reports as basis; your tax basis adds the sale’s ordinary income — Form 8949 adjusts it.',
    ],
```

**3b.** In `src/guide/content/reference.tsx`, in the `ref-glossary` card's `definitions`, insert these six
objects right BEFORE the object whose `"id"` is `"term-qualifying-date-bargain-element"`.
- Leave that term and everything after it untouched: comp-ui inserts `term-comp-review` after it.
- The quoted keys match the file's existing style.

```tsx
      {
        "id": "term-first-qualifying-day",
        "title": "First qualifying day",
        "text": "The first day selling an ESPP lot is a qualifying disposition: the day after the later of 2 years from the offering’s first trading day and 1 year from the purchase."
      },
      {
        "id": "term-grant-date-espp",
        "title": "Grant date (ESPP)",
        "text": "An offering’s first trading day. Its close is the subscription price, and the 2-year half of the qualifying rule counts from it."
      },
      {
        "id": "term-price-reset",
        "title": "Price reset",
        "text": "Some plans move you to a new, lower-priced offering when a purchase closes below your subscription price. Whether yours does is the plan’s rule — the ESPP page watches and suggests, and never applies one."
      },
      {
        "id": "term-open-enrollment",
        "title": "Open enrollment",
        "text": "About the 14th–28th of the month before a purchase period: the time to raise your rate. Outside it you may lower the rate once per period, or withdraw up to 10 days before a purchase."
      },
      {
        "id": "term-form-3922",
        "title": "Form 3922",
        "text": "The plan’s record of an ESPP purchase — grant and purchase dates, both fair market values, the price paid and the shares. It is the authority for a lot’s figures."
      },
      {
        "id": "term-form-8949-adjustment",
        "title": "Form 8949 adjustment",
        "text": "The 1099-B reports an ESPP sale’s basis as the purchase cost. Your tax basis adds the sale’s ordinary income, so Form 8949 adjusts the basis up and the gain down."
      },
```

- [ ] **Step 4: Run it and see it pass.**

```bash
npx vitest run --no-cache src/guide src/pages/GuidePage.test.tsx src/components/paletteRegistry.test.ts
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/guide/content/pages-income.tsx src/guide/content/reference.tsx src/guide/esppGuide.test.ts
```

Expected: PASS, including every fence in `guideContent.test.ts`:
- the label fence: the five new labels exist (Tasks 4, 6, 9 and 11);
- the where fence: `ESPP → Summary → Price reset watch`, where Summary is an ESPP view and the last
  segment is the banner's title;
- the shape fence: 8 visible tasks, 5 card watch lines, the longest step 152 characters;
- the id fence: the seven new ids are unique and kebab-case.

The required-coverage list (`espp-offering-add`, `espp-lot-add`, `espp-lot-sold`) keeps its ids. Search
and the palette index the new task and terms with no pinned result moving.

- [ ] **Step 5: Commit.**

```bash
git add src/guide/content/pages-income.tsx src/guide/content/reference.tsx src/guide/esppGuide.test.ts
git commit -m "docs(espp-ui): guide and glossary for the ESPP policy rules" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

### Task 19: Gates and hand-off (no code)

**Files:** none.

- [ ] **Step 1: The whole frontend suite.** From the worktree root:

```bash
npx vitest run --no-cache
```

Expected: green. Compare against the Task 0 baseline:
- the touched files' counts went up by this lane's new tests;
- nothing outside them changed.

A failure outside the touched files means a shared helper moved (`decimal.ts`, `types/api.ts`,
`calendarFixtures.ts`). Fix it in the task that moved it, as a new commit, and re-run.

- [ ] **Step 2: Types and lint.**

```bash
npx tsc -p tsconfig.app.json --noEmit
npx eslint src
```

Expected: both clean.
- Do not run `npm run build`: it runs `tsc -b`, and the build info is shared through the junction.
- The controller builds on `main` after the merge.

- [ ] **Step 3: Line endings of the new files.**

```bash
git ls-files --eol src/api/espp.test.ts src/testing/esppPolicyFixtures.ts src/utils/espp.ts src/utils/espp.test.ts src/components/espp/useLoggedFix.ts src/components/espp/ResetWatchBanner.tsx src/components/espp/ResetWatchBanner.test.tsx src/guide/esppGuide.test.ts
```

Expected: every line starts `i/lf`.

- [ ] **Step 4: The branch is whole.**

```bash
git status --short
git log --oneline main..espp-ui
```

Expected:
- no output from `git status`;
- 18 commits, one per Task 1–18, each with the `Co-Authored-By` trailer.

Do not push, merge or rebase.

- [ ] **Step 5: Hand-off notes for the controller.** Put these in the lane's final report:
1. **E1 and the reset sentence.** `ModelerOut.warnings` must not also carry the reset-watch line. The
   card composes it from `reset_watch` (decision 3); if E1 sends both, the card shows it twice.
2. **COMP_MERGED** (Task 0). If comp-ui lands on `main` after this branch was cut:
   - `src/api/espp.ts` and `src/api/loggedClients.test.ts` resolve as the union, with one
     `updatePeriodLogged` and the `./espp` import list alphabetical;
   - `src/types/api.ts` and `reference.tsx` should merge cleanly, because this lane's hunks sit apart
     from comp's.
3. **The contract this lane reads** is §14, all fields optional on the client. After E1 and E2 merge, run
   `npx vitest run --no-cache` and `npx tsc -p tsconfig.app.json --noEmit` on the merged tree.
4. **The calendar fixtures' `ref` values** (`'withdrawal'`, `'enrollment'`) are invented; nothing in the UI
   reads them. The UI reads E2's events by `type`, plus `source: 'espp'` and `href: '/espp'`. If E2 picks
   another href, the chip still renders; only the link target differs.
5. **Not in this lane:**
   - the §15 browser smoke (ESPP, Paycheck, Taxes what-if and Calendar, both themes, zero console
     errors) and the scratchpad replay;
   - the §12 production corrections;
   - the `withholding_calc.py` comment (E2).

---

## Self-review

**Every E3 item maps to a task.** E3 is "every UI piece above, built against the contract in §14" (spec §13).

| Spec | UI piece | Task |
|---|---|---|
| §2 | `firstQualifyingDay` with the four cases and the Feb 29 case (§15) | 2 |
| §2 | lot form: prefill the first qualifying day, blank on create, dates sent only when changed, the field note | 3 |
| §2, §4 | lot checks: the qualifying-date and "Use close" fixes, logged and undoable; the price warning listed without a chip | 4 |
| §3 | offering start = first trading day; close chip on or after, up to 10 days; offering checks and fixes; drill-hint copy | 5 |
| §3, §11 | guide copy drops "the enrollment date" and "on or before" | 18 |
| §4 | default purchase price "rounded up to the cent" in the lots hint | 3 |
| §5 | Summary banner, "Add reset offering" seed, modeler line | 6 |
| §5 | "Assume a price reset" toggle (`assume_reset`, `assumed_reset` rows) | 9 |
| §5 | Overview item, 0–75 days | 17 |
| §6 | per-purchase FMV and provenance, recorded / illustrative rows, nullable cash figures, carry placeholder, `contributions_complete` note | 8 |
| §6 | chain meter with unknown contributions | 7 |
| §7 | period vs paycheck: checks with "Use N%"; the modeler's plan-range belt | 10 |
| §7 | slider 1–25%, step 0.01, plan-range hint; Max ESPP floors to a whole percent, with its reason | 12 |
| §7 | paycheck advisory and plan-range belt | 14 |
| §8 | pace row: practical-cap basis and purchase year | 13 |
| §9 | what-if shares and sale date per leg, their defaults, the two detail columns | 15 |
| §10 | calendar labels and priorities for the two new types | 16 |
| §11 | "Purchase cost" and its hint (lots table, position strip) | 11 |
| §11 | the Additional column hint | 8 |
| §11 | guide card and six glossary terms | 18 |

Out of lane, and named in Task 19:
- E1 and E2 (all of `backend/`, including the `withholding_calc.py` comment);
- the §12 production corrections;
- the §15 replay and browser smoke.

**The §14 contract is covered.** Task 1 types every field (new fields optional). Each field has a reader:

| §14 field | Typed | Read |
|---|---|---|
| `LotOut.derived_qualifying_date`, `suggested_fmv`, `warnings` | 1 | 4 |
| `LotIn.qualifying_date` optional | 1 | 3 |
| `OfferingOut.warnings`, `suggested_start`, `suggested_price` | 1 | 5 |
| `PeriodOut.profile_pct`, `rate_warning` (via `fetchPeriods`) | 1 | 10 |
| `ResetWatchOut` on `LotsOut` / `ModelerOut` | 1 | 6, 17 / 6 |
| `ModelerPeriodOut.purchase_fmv`, `fmv_source` | 1 | 8 |
| `recorded`, `contribution_known`, `illustrative` | 1 | 7, 8 |
| nullable `contribution`, `available`, `cost`, `carry_forward_out`, `refund` | 1 | 7, 8 |
| per-row `subscription_source` += `"assumed_reset"` | 1 | 9 |
| `ModelerTotalsOut.contributions_complete` | 1 | 7, 8 |
| `ModelerOut.fmv_source` / `price_source` += `"mixed"` | 1 | 8 (fallback, decision 2) |
| query param `assume_reset` (client option `assumeReset`) | 1 | 9: the toggle sends it |
| `ModelerOut.assume_reset` (the echo) | 1 | not read: the box shows the page's own state |
| `EsppSaleIn.shares`, `sale_date` | 1 | 15 |
| ESPP detail `shares`, `sale_date`, `adjusted_basis` | 1 | 15 |
| `PaceItemOut.soft_limit_basis` | 1 | 13 |
| calendar types `espp_withdrawal`, `espp_enrollment` | 16 | 16 |

The nullable cash figures render through `formatCurrency`, which prints "—" for null. Task 7 keeps them out
of the meter's arithmetic.

Two fields are typed but not displayed:
- `below_subscription.gap_pct`: the banner names the quote and the subscription price instead;
- the `assume_reset` echo.

**Plan hygiene.**
- **No placeholders.** Every step carries its code or its exact command. Unchanged guide tasks are copied
  in full, not elided.
- **Existing tests that change** are named in the table above the tasks and again in their task.
- **Invented figures only.** The ticker is ACME, the years are 2030–2032, and every expected value is
  derived by hand in a comment. Edits to tests that hold real-looking figures are described by test name
  and structure, and nothing is copied out of them.
