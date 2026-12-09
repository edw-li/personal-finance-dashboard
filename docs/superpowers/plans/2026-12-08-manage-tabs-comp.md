# Comp → Manage: the list first, the form on demand — implementation plan (lane Comp, batch 2, 2026-12-08)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Comp → Manage reads list-first. The reviews card's paragraph becomes one rules line. RSU grants and vest-date exceptions show their list, then a dashed "+ New …" slot, then their existing `<form>` drawn as an inset that opens on demand (the grant's thirteen boxes in four groups, the exception's three in one grid). Every stored value, payload, handler, validation, id, `name`, accessible name, list order, field order and figure stays exactly as it is.

**Spec:** `docs/superpowers/specs/2026-12-08-manage-tabs-redesign-design.md`: §1–§2 (the shared pattern), §3.2 (this view), §4 (lanes and testing) and §5 (the guide). Its invariants (§0) bind every task.

**Inventory:** `C:/Users/edyli/AppData/Local/Temp/claude/s/882160316104/scratchpad/manage-survey/inventory-comp-manage.md`. It was surveyed on main 3bf1b8fd. Every citation this plan relies on was re-checked against this branch at 22be7e4a; the line numbers below are this branch's. The foundation revision 0c4321e3 changed none of the cited files (only the spec, `FormAddSlot.tsx`, `useFormInset.ts` and `formInset.test.tsx`), and 3143661b changed only the spec and another lane's plan, so the numbers stand.

**Architecture:**
- The foundation (this lane must not change it) provides the pieces below. This plan targets the foundation code as revised in commit 0c4321e3, and the spec as of 3143661b, which fixes every inset's foot order: the submit, Cancel (edit mode), Close (add mode), then the status text (see "Before you start").
  - `useFormInset` (`src/components/feedback/useFormInset.ts`). It also hands focus to the slot (without scrolling) whenever the inset hides with focus inside it, or with focus already dropped to `<body>`. A page that has already moved focus out of the form is left alone. So this lane plans no per-page hold or guard for an edit that ends.
  - `FormAddSlot` with a `label` the page writes out (`label="+ New grant"`), and `FormInsetClose` with a `what` that names it "Close the {what} form". Both are in `src/components/feedback/FormAddSlot.tsx`. `FormInsetClose` renders only while the inset is `closable` and shows the word "Close".
  - the inset grammar at the end of `src/components/panels.css`. A one-group inset has no fieldset and no legend (spec §1.3): its fields sit straight in `.form-fields`, and the inset's title names them.
- Each panel keeps its own state and its own `<form>`, which never unmounts. Closed means `hidden={!shown}`.
- `RsuGrantsPanel`:
  - wires the hook beside its `editingId`;
  - moves its form under the table;
  - opens it from "+ New grant", a row's Edit, a seed chip, or an empty list;
  - groups its 13 boxes in their typing order.
- `VestExceptionsPanel` does the same with its three boxes in one untitled grid.
- `CompReviewsPanel` changes only its rules line and InfoHint.
- A small lane-local helper (`insetFocusAfter`) keeps a delete's caret off a hidden submit button. The hook's guard does not cover this case. A delete picks its destination after the reload, when the inset is already closed and the caret is not inside it, so the guard has nothing to catch; the closed form's submit would be the destination.
- `CompPage.css` loses the old `.comp-form` grid and gains five small page rules. Each one is pinned in a new `compPageCss.test.ts`.

**Tech Stack:** React 19 + TypeScript (strict, `noUnusedLocals`/`noUnusedParameters`), Vitest 3 + React Testing Library on jsdom with **no jest-dom**: visibility is the `hidden` property and focus is `document.activeElement`. Plain CSS with design tokens; ESLint 9 with eslint-plugin-react-hooks 7.

---

## Working rules (every task)

- **Where:** run every command from the root of your lane worktree, branched from `feat/manage-redesign` at 3143661b or later. 0c4321e3 carries the foundation code this plan uses; 3143661b adds the spec's foot order (§1.4). Never `cd` to the main checkout. The shell is Git Bash on Windows.
- **Before you start:** check that the foundation is the revision this plan targets.
  - `git merge-base --is-ancestor 3143661b HEAD && echo ok` must print `ok`.
  - `grep -n "label: string\|export function FormInsetClose" src/components/feedback/FormAddSlot.tsx` must print both lines.
  - `grep -n "wasShown" src/components/feedback/useFormInset.ts` must print the hook's hide-focus guard.
  - If any check fails, stop and ask the controller. T3, T4 and T7 use `label=`, `FormInsetClose` and the hook's guard; T9 relies on the written-out labels.
- **Tests:** run vitest ONLY as `npx vitest run <files> --minWorkers=1 --maxWorkers=1`, naming files. Never run the whole suite. No dev server may run while you test.
- **Types and lint after each task:** `npx tsc -p tsconfig.app.json --noEmit` (never `tsc -b`) and `npx eslint <the files you touched>`. Both must be clean.
- **Do not touch:**
  - the foundation: `useFormInset.ts`, `FormAddSlot.tsx`, `formInset.test.tsx`, `panels.css` and `formGrammar.test.ts`;
  - `src/components/skeletonMetrics.ts` and its pins (see "Skeleton dependency");
  - `src/pages/CompPage.tsx`;
  - `src/components/comp/CompReviewForm.tsx`;
  - any guide step that is not Comp's.
- **Hard rules (the user's):**
  - Changes are cosmetic only. No change to stored data, API calls, payloads, handler logic, validation, ids, `name`s, the accessible names of existing controls, list order, the DOM order of a form's fields, or any figure.
  - Every existing focus move still lands, and no path leaves focus on `<body>`.
  - Every sentence of help or rules stays reachable.
- **Tests that type into a form:** open the inset first, then assert it is open (`form.hidden === false`). Label queries find inputs inside a hidden form; role queries skip them.
- **Fixtures:** invented names and figures only. They are the ones already in the test files. Never copy anything from a screenshot or from production.
- **Commits:**
  - One per task, with the message given in that task and through the heredoc shown. The trailer is `Co-Authored-By: Claude <noreply@anthropic.com>`.
  - Never push, never amend, never skip hooks.
- **Comments:** keep the codebase's dense "why" voice, citing the spec section, on what you add. Keep existing comments you do not replace.
- **No visual checks.** The controller verifies on production data. The risks it should look at are listed under "Layout risks".
- **Tasks are sequential:**
  - T2–T6 share `RsuGrantsPanel.tsx` and `CompPage.test.tsx`.
  - T1, T4, T6 and T8 share `CompPage.css` and `compPageCss.test.ts`.
  - T9 relies on the slot labels that T3 and T7 write out in the source.

---

## File map

| File | Task | What changes |
|---|---|---|
| `src/components/comp/CompReviewsPanel.tsx` | T1 | One-line rules line; the paragraph's other sentences appended to the title's InfoHint (`REVIEWS_HINT`); two comments made true |
| `src/components/comp/CompReviewsPanel.test.tsx` | T1 | + `hintLabel` import; + one test (rules line and hint) |
| `src/pages/CompPage.css` | T1, T4, T6, T8 | T1: `.comp-page .form-rules` margin; review notes wrap. T4: inset foot's button and error rules. T6: the pinned column's shadow cue. T8: the dead `.comp-form` rules go, stale comments fixed |
| `src/pages/compPageCss.test.ts` (new) | T1, T4, T6, T8 | Pins every rule above (no test read CompPage.css before) |
| `src/components/comp/RsuGrantsPanel.tsx` | T2–T6 | T2: rules line + `GRANTS_HINT`. T3: inset wiring, slot (`label="+ New grant"`), seed chip opens it, `FormInsetClose`, form moved under the table. T4: head, four groups, foot. T5: delete fallback. T6: `useScrollEdges` on the table |
| `src/pages/CompPage.test.tsx` | T2–T6 | Helpers; a new describe; 17 existing tests updated (T3) |
| `src/components/comp/insetFocus.ts` (new) | T5 | `insetFocusAfter`, the delete fallback around a closed inset |
| `src/components/comp/insetFocus.test.ts` (new) | T5 | Its unit tests |
| `src/components/comp/VestExceptionsPanel.tsx` | T7 | Slot (`label="+ New exception"`), inset (head, one grid with no fieldset, foot, `FormInsetClose`), delete fallback |
| `src/components/comp/VestExceptionsPanel.test.tsx` | T7 | Helpers; 4 existing tests updated; 6 new |
| `src/guide/content/pages-income.tsx` | T9 | Comp card only: `comp-grant-add`, `comp-grant-seed`, `comp-vest-exception` |
| `src/guide/content/routines.tsx` | T9 | `review-broker-check` step 2 only |
| `src/guide/guideContent.test.ts` | T9 | + one describe, right after the existing comp describe |

---

## Existing tests this lane affects (found with grep, not estimated)

Search commands (run from the worktree root):
```bash
grep -n "fillNewGrant()\|type('\|field('\|'Add grant'\|name: 'RSU grants'\|Add FY30 Focal grant\|Edit the .* grant\|findByLabelText('Label')" src/pages/CompPage.test.tsx
grep -n "type('\|'Add exception'\|getByRole('heading'\|getByRole('table')" src/components/comp/VestExceptionsPanel.test.tsx
grep -rn "Total Pay\|Open a row for its grants\|schedule below\|Grant parameters only\|One row per review" src --include=*.test.*
grep -rln "CompPage.css\|comp-form" src --include=*.test.*
grep -n "comp\|Comp" src/guide/guideContent.test.ts
grep -rn "334\|604\|compEvents\|compGrants" src/components/skeletonMetrics.test.ts src/components/PageSkeleton.test.tsx
```

### Changed: 21 test sources (25 cases)

`src/pages/CompPage.test.tsx`: 17 sources, 21 cases, all in T3.
- **Grants present, the inset starts closed: open it first.**
  - These tests sit in `describe('CompPage — vesting schedule')`, `describe('CompPage — RSU grant writes')` or `describe('CompPage — the two feeds are independent')`. Each beforeEach or test installs `SCHEDULE`, so the list has rows and the inset starts closed.
  - Each test gets `openGrantForm()` (it clicks "+ New grant" and asserts `grantForm().hidden === false`) right before it first types or queries the form by role:

| Line | Test | Exact change |
|---|---|---|
| :762 | names the grants card's form… | body rewritten: `findByText('RSU grants')`, `openGrantForm()`, then `getByRole('form', …)` (see T3 Step 1) |
| :886 | sends the full row on create… | `openGrantForm()` after `await screen.findByText('RSU grants')` (:888) |
| :922 | vests a "2 years, quarterly" grant in eighths… | `openGrantForm()` after :924 |
| :939 | reveals the cliff and step boxes only for a custom vesting… | `openGrantForm()` after :941 |
| :961 | fences a custom percent… | `openGrantForm()` after :963 |
| :976 | points a refused custom vesting at the box that is wrong… | `openGrantForm()` after :978 |
| :992 | puts the caret back on the LABEL after a save… | `openGrantForm()` after :994, then wait for the slot's own reveal to put the caret in Label. Press Add from the button: replace the click at :997 with `const add = …; add.focus(); fireEvent.click(add)`. Without this, the slot's reveal would leave the caret in Label before the save, and the test would pass even if the save's focus-return broke (see T3 Step 1) |
| :1118 | fences a fractional share count… | `openGrantForm()` after :1120 |
| :1130 | fences a price that is not a plain decimal… | `openGrantForm()` after :1132 |
| :1143 | answers a mistyped focal year… | `openGrantForm()` after :1145 |
| :1155 | renders a 409 verbatim and keeps the typed row | `openGrantForm()` after :1160 |
| :1172 | shuts the seed chips and the row Edits while a save is in flight | `openGrantForm()` right before `fillNewGrant()` (:1186) |
| :1286 | keeps the schedule up when a RELOAD of it fails… | `openGrantForm()` after :1291. After :1298, `expect(grantForm().hidden).toBe(false)` (the half-typed grant stays on screen). This is the inventory's vacuous-pass test: it typed through a label query and would have passed into a hidden form. |

- **Empty schedule, the inset is open as the empty state: assert it.**
  - :343 (focuses a newly created grant…) and :354 (`it.each`, 5 cases: Shares, Price at grant, Target value, Grant focal year, Vest rounding).
  - Both run on the file-level default `EMPTY_SCHEDULE`, so the form shows as the empty state.
  - After `await screen.findByLabelText('Label')`, add `expect(grantForm().hidden).toBe(false)`.
- **Strengthened:**
  - :778 (keeps the vest-date exceptions when the schedule fails to load). Its `queryByRole('form', { name: 'RSU grants' })` would now pass for any hidden form, so it becomes `expect(document.getElementById('grant-label')).toBeNull()`. The card, and so the form, is not mounted at all.
  - :861 (prefills the form from a seed chip…). After the chip click, add `expect(grantForm().hidden).toBe(false)` and `await waitFor(() => expect(document.activeElement).toBe(field('Label')))`. This is the §1.6 seed-chip entry point. It passes today, where the form is always open, and would fail if the chip did not open the inset.

`src/components/comp/VestExceptionsPanel.test.tsx`: 4 sources, all in T7. The default list is `[MARCH, DECEMBER]`, so the inset starts closed.

| Line | Test | Exact change |
|---|---|---|
| :80 | adds an exception with the exact body… | `openExceptionForm()` after :86. Press Add from the button: replace the click at :91 with `const add = …; add.focus(); fireEvent.click(add)`, because the slot already put the caret in Scheduled date and :104 must still prove the save's own focus-return. After :104, `expect(exceptionForm().hidden).toBe(false)` (the form stays open after an add) |
| :113 | requires both dates…, caret on the first one missing | `openExceptionForm()` after :115 |
| :125 | shows a refusal in the server's own sentence… | `openExceptionForm()` after :133 |
| :148 | reads a conflict as the vest day already having an exception | `openExceptionForm()` after :151 |

### Affected but unchanged (they keep passing as written)

- **CompPage.test.tsx, row Edit opens the inset itself:**
  - :1007 reads a stored grant's vesting…
  - :1066 opens a stored shape no preset names…
  - :1080 clears the nullable columns…
  - :1104 clears a copied award ID…

  `editing` shows the form. `feedback.reveal` runs in a microtask after React's discrete flush, so the reveal still lands. T3's new Edit test pins the open and close explicitly.
- **CompPage.test.tsx, deletes:**
  - :1202 deletes a grant and restores…: the caret goes to the neighbour row's Delete; no form is involved.
  - :1230 renders through PageFrame…, :1311 reloads BOTH feeds…, :1323 lets only the NEWEST…: no form is involved.
- **CompPage.test.tsx, door and order:**
  - :769 keeps the vest-date exceptions under the grants…: the exceptions empty sentence is still after the grants card.
  - :793 offers a Manage door…: the door only switches the view, and with no grants the inset is open anyway.
- **VestExceptionsPanel.test.tsx:**
  - :56 lists each exception. Its `/Vest-date exceptions/` heading query still finds only the h2: the new h3 "New exception" does not match and is hidden while rows exist.
  - :68 the empty sentence, and no table.
  - :160 deletes at once: the caret goes to DECEMBER's Delete.
  - :181 the load failure.
- **CompReviewsPanel.test.tsx, CompReviewForm.test.tsx, ReviewFollowUps.test.tsx:** the review forms are untouched. `.comp-form-actions [role="alert"]` (CompReviewForm.test.tsx:322, :330, :336) keeps its class.
- **Guide fences and content (`src/guide/guideContent.test.ts`):**
  - the label fence (:162): every new bold label exists in source (T3 and T7 write the slot labels out: `label="+ New grant"`, `label="+ New exception"`);
  - the Where fence (:173): "Comp reviews", "RSU grants" and "Vest-date exceptions" are unchanged;
  - the 160-character rule (:202): every new step is 85–152 characters;
  - the comp block (:290-325): `**Add exception**`, `**Vest-date exceptions**`, `**Award ID**`, `**Vesting**` and both grid sentences all stay.

  T9 re-runs the file.
- **Skeleton pins:** `src/components/skeletonMetrics.test.ts:37` (`[…, 334, 604, …]`) and `src/components/PageSkeleton.test.tsx:112-114` (literal `FEED_SKELETON.compEvents` / `compGrants` in CompPage.tsx). Untouched; see "Skeleton dependency".
- **CSS pins:** no existing test reads `CompPage.css` (grep). `formGrammar.test.ts`, `focusCss.test.ts`, `feedbackCss.test.ts` and `motion.test.ts` are untouched, and the new rules hold no durations.

---

## Task 1: Comp reviews — one rules line, the rest in the InfoHint, notes that wrap

**Files:**
- Modify: `src/components/comp/CompReviewsPanel.tsx` (the imports' end :30; notes column comment :139-140; columnSet comment :272-274; InfoHint :381; paragraph :401-406)
- Modify: `src/components/comp/CompReviewsPanel.test.tsx` (import block; append at the end)
- Modify: `src/pages/CompPage.css` (after `.comp-page .drill-hint` :18-20; after `.comp-notes-cell` :89-93)
- Create: `src/pages/compPageCss.test.ts`

- [ ] **Step 1: Write the failing tests**

In `src/components/comp/CompReviewsPanel.test.tsx`, add this import after `import ToastProvider from '../ToastProvider'`:

```tsx
import { hintLabel } from '../InfoHint'
```

Append at the very end of the file:

```tsx
// The reviews card's rules line (2026-12-08 manage tabs redesign spec §1.5): what a row is, in one
// line. The paragraph's other sentences moved, verbatim, to the END of the title's hint — after its
// own, so the hint's button keeps its four-word name.
const REVIEWS_HINT =
  "One row per review statement: the base move, the new equity, the statement's annual pay and unvested total, and whether each agrees with your grants. Entered shows the statement's figures, Computed the server's checks and deltas, All both. The checks compare the statement's own arithmetic with your grants: RSUs from each grant's value and the conversion price, annual pay from the new base and the focal grant, and the unvested total from the schedule on the statement's date. Open a row for its grants."

describe('CompReviewsPanel — the rules line (2026-12-08 manage tabs redesign spec §1.5)', () => {
  it('says what a row is in one line, and keeps every other sentence in the title’s hint', () => {
    renderPanel()
    const card = document.querySelector('section.comp-reviews') as HTMLElement
    const rules = card.querySelector('p.drill-hint') as HTMLElement
    expect(rules.className).toBe('drill-hint form-rules')
    expect(rules.textContent).toBe("One row per comp review — the employer's Total Pay statement for it.")
    fireEvent.click(within(card).getByRole('button', { name: hintLabel(REVIEWS_HINT) }))
    expect(screen.getByRole('tooltip').textContent).toBe(REVIEWS_HINT)
  })
})
```

Create `src/pages/compPageCss.test.ts`:

```ts
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// CompPage.css read as text (monthlyUpdateCss.test.ts's technique): jsdom computes no layout, so the
// rules are what can be pinned; the panels' tests pin the markup they hang on.

/** Comments first, over the WHOLE file (settingsCss.test.ts's rule): a `}` parked inside a
 *  multi-line comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

const css = stripComments(readFileSync(path.resolve(__dirname, 'CompPage.css'), 'utf8'))

/** Every declaration of `selector` — a rule split across two blocks answers as one. */
function declarationsFor(selector: string): string {
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) =>
    selectors.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).includes(selector),
  )
  if (blocks.length === 0) throw new Error(`no ${selector} rule`)
  return blocks.map((m) => m[2]).join(' ')
}

describe('CompPage.css — Manage (2026-12-08 manage tabs redesign spec §3.2)', () => {
  it('gives a rules line back the room under it that it had as a plain hint', () => {
    expect(declarationsFor('.comp-page .form-rules')).toContain('margin-bottom: 0.5rem;')
  })

  it('wraps a review’s note inside its cell instead of running it under the pinned actions', () => {
    const notes = declarationsFor('.comp-reviews .comp-notes-cell')
    expect(notes).toContain('white-space: normal;')
    expect(notes).toContain('overflow-wrap: break-word;')
    expect(notes).toContain('min-width: 12rem;')
  })
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/components/comp/CompReviewsPanel.test.tsx src/pages/compPageCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 3 tests.
- "says what a row is in one line…": `expected 'drill-hint' to be 'drill-hint form-rules'`.
- "gives a rules line back the room under it…": `Error: no .comp-page .form-rules rule`.
- "wraps a review's note…": `Error: no .comp-reviews .comp-notes-cell rule`.
- Every other test in `CompReviewsPanel.test.tsx` passes.

- [ ] **Step 3: Implement**

In `src/components/comp/CompReviewsPanel.tsx`, insert after the import block (after the line `} from './reviewFormat'`, before `// ── Columns ───…`):

```tsx

// The card's title hint: its own two sentences, then the rules paragraph's others, moved here
// verbatim (2026-12-08 manage tabs redesign spec §1.5) — AFTER, so the button's name, read off its
// first four words (hintLabel), stays the same.
const REVIEWS_HINT =
  "One row per review statement: the base move, the new equity, the statement's annual pay and unvested total, and whether each agrees with your grants. Entered shows the statement's figures, Computed the server's checks and deltas, All both. The checks compare the statement's own arithmetic with your grants: RSUs from each grant's value and the conversion price, annual pay from the new base and the focal grant, and the unvested total from the schedule on the statement's date. Open a row for its grants."
```

Replace the notes column's comment (:139-140):

```tsx
  // The cell ellipsises a long note (CompPage.css), so the full text is the hover title —
  // `undefined`, never null, or React would render a literal title="null" on every unnoted row.
```
with
```tsx
  // A long note wraps inside its cell (CompPage.css, 2026-12-08 manage tabs redesign spec §3.2)
  // rather than run under the pinned actions; the hover title still carries it whole —
  // `undefined`, never null, or React would render a literal title="null" on every unnoted row.
```

Replace the columnSet comment (:272-274):

```tsx
  // Which half of the table is showing (2026-09-13 polish spec §7). Entered by default: the
  // statement's columns plus Notes fit a 1440 viewport with no horizontal scroll, so the
  // actions stay in view. A view choice, not a preference — not persisted.
```
with
```tsx
  // Which half of the table is showing (2026-09-13 polish spec §7). Entered by default: the
  // statement's columns plus Notes — which wraps in its cell (CompPage.css) — fit a 1440 viewport
  // with no horizontal scroll, so the actions stay in view. A view choice, not a preference — not
  // persisted.
```

Replace the InfoHint line (:381). The old line is `<InfoHint text="One row per review statement: … All both." />`. The new line is:

```tsx
          <InfoHint text={REVIEWS_HINT} />
```

Replace the paragraph (:401-406):

```tsx
      <p className="drill-hint">
        One row per comp review — the employer&apos;s Total Pay statement for it. The checks compare
        the statement&apos;s own arithmetic with your grants: RSUs from each grant&apos;s value and
        the conversion price, annual pay from the new base and the focal grant, and the unvested
        total from the schedule on the statement&apos;s date. Open a row for its grants.
      </p>
```
with
```tsx
      {/* The rules line (2026-12-08 manage tabs redesign spec §1.5): what a row is. The checks'
          sentences moved to the end of the title's hint (REVIEWS_HINT). */}
      <p className="drill-hint form-rules">One row per comp review — the employer&apos;s Total Pay statement for it.</p>
```

In `src/pages/CompPage.css`, insert after the `.comp-page .drill-hint { max-width: 78ch; }` block:

```css

/* A card's rules line (2026-12-08 manage tabs redesign spec §1.5): .form-rules zeroes the margin of
   the .drill-hint it sits on, so the line takes back the .drill-hint's own room above what it
   governs, and nothing under it moves (Tax inputs' precedent). The 78ch cap above still holds:
   (0,2,0) outranks the grammar's 110ch. */
.comp-page .form-rules {
  margin-bottom: 0.5rem;
}
```

Insert after the `.comp-notes-cell { … }` block:

```css

/* A review's note wraps inside its cell (2026-12-08 manage tabs redesign spec §3.2). Ellipsised on
   one line, a long one ran on under the pinned actions, cut with no ellipsis in sight: max-width on
   a table cell is undefined in CSS 2.1. Wrapping, it is the column that gives way, so the Entered
   set fits the card; the hover title still carries the whole note. */
.comp-reviews .comp-notes-cell {
  white-space: normal;
  overflow-wrap: break-word;
  min-width: 12rem;
}
```

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run src/components/comp/CompReviewsPanel.test.tsx src/pages/compPageCss.test.ts --minWorkers=1 --maxWorkers=1`
Expected: PASS: every test in both files.

- [ ] **Step 5: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`, then `npx eslint src/components/comp/CompReviewsPanel.tsx src/components/comp/CompReviewsPanel.test.tsx src/pages/compPageCss.test.ts`
Expected: no output from either.

- [ ] **Step 6: Commit**

```bash
git add src/components/comp/CompReviewsPanel.tsx src/components/comp/CompReviewsPanel.test.tsx src/pages/CompPage.css src/pages/compPageCss.test.ts
git commit -F - <<'EOF'
feat(comp-reviews): one rules line, the checks' sentences in the title's hint, notes that wrap

The reviews card says what a row is in one line; the rest of its paragraph moves verbatim to the
end of the InfoHint, so the hint keeps its name. A long note wraps in its cell instead of running
under the pinned actions.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Task 2: RSU grants — the rules line, corrected ("the schedule is on Vesting")

**Files:**
- Modify: `src/components/comp/RsuGrantsPanel.tsx` (after `AWARD_ID_HINT` :55; InfoHint :335; paragraph :337-344)
- Modify: `src/pages/CompPage.test.tsx` (hint constants after :295; helpers after :329; a new describe after `describe('CompPage — RSU grant writes')`, which closes at :1222)

- [ ] **Step 1: Write the failing test**

In `src/pages/CompPage.test.tsx`, insert after the `VESTED_THIS_YEAR_HINT` constant (:294-295):

```tsx

// The grants card's title hint, whole (2026-12-08 manage tabs redesign spec §1.5): its own two
// sentences, then the rules paragraph's others — after them, so the button keeps its name.
const GRANTS_HINT =
  "Grant parameters only — the schedule is computed. Dashboard-only: workbook imports never touch grants. Each grant carries its own vesting — the first vest's share, then every later quarter's — and its kind only says what it is. Vest rounding is the broker's per-vest share multiple: 1 for single shares, the split factor for a grant made before a stock split (each vest floors to it; the final vest trues up). A grant linked to a comp review feeds that review's checks."
```

Insert after the `grantRow` helper (:328-329):

```tsx

/** The grants card itself. */
const grantsCard = () => screen.getByText('RSU grants').closest('.card') as HTMLElement
```

Insert a new describe right after the closing `})` of `describe('CompPage — RSU grant writes', …)` (:1222), before the `SCHEDULE_STALE` comment:

```tsx

describe('CompPage — the grants card, the list first (2026-12-08 manage tabs redesign spec §3.2)', () => {
  // Every test here starts and ends with no queued schedule answer. The file's afterEach only CLEARS
  // mocks, which keeps a mockResolvedValueOnce queue: a test that stops before its last load would
  // hand its queued answers to the next test, and a failing run would fail somewhere else too.
  beforeEach(() => {
    vi.mocked(fetchVestingSchedule).mockReset().mockResolvedValue(SCHEDULE)
  })
  afterEach(() => {
    vi.mocked(fetchVestingSchedule).mockReset()
  })

  it('says what a grant is in one line, the schedule on Vesting, and keeps the rest in the title’s hint', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    const rules = grantsCard().querySelector('p.drill-hint') as HTMLElement
    expect(rules.className).toBe('drill-hint form-rules')
    expect(rules.textContent).toBe(
      "Parameters, not tranches: each grant's vests are recomputed from these fields on every read — the schedule is on Vesting.",
    )
    // The stale "below": the schedule is the Vesting view's, not this card's.
    expect(grantsCard().textContent).not.toContain('the schedule below')
    fireEvent.click(within(grantsCard()).getByRole('button', { name: hintLabel(GRANTS_HINT) }))
    expect(screen.getByRole('tooltip').textContent).toBe(GRANTS_HINT)
  })
})
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/pages/CompPage.test.tsx --minWorkers=1 --maxWorkers=1`
Expected: FAIL, 1 test: "says what a grant is in one line…" with `expected 'drill-hint' to be 'drill-hint form-rules'`. All other tests pass.

- [ ] **Step 3: Implement**

In `src/components/comp/RsuGrantsPanel.tsx`, insert after `const AWARD_ID_HINT = 'Copy the award ID from your broker once the grant appears there'`:

```tsx

// The card's title hint: its own two sentences, then the rules paragraph's others, moved here
// verbatim (2026-12-08 manage tabs redesign spec §1.5) — AFTER, so the button's name, read off its
// first four words (hintLabel), stays the same.
const GRANTS_HINT =
  "Grant parameters only — the schedule is computed. Dashboard-only: workbook imports never touch grants. Each grant carries its own vesting — the first vest's share, then every later quarter's — and its kind only says what it is. Vest rounding is the broker's per-vest share multiple: 1 for single shares, the split factor for a grant made before a stock split (each vest floors to it; the final vest trues up). A grant linked to a comp review feeds that review's checks."
```

Replace `<InfoHint text="Grant parameters only — the schedule is computed. Dashboard-only: workbook imports never touch grants." />` with:

```tsx
        <InfoHint text={GRANTS_HINT} />
```

Replace the paragraph (:337-344):

```tsx
      <p className="drill-hint">
        Parameters, not tranches: the schedule below is recomputed on every read from these
        fields. Each grant carries its own vesting — the first vest&apos;s share, then every later
        quarter&apos;s — and its kind only says what it is. Vest rounding is the broker&apos;s
        per-vest share multiple: 1 for single shares, the split factor for a grant made before a
        stock split (each vest floors to it; the final vest trues up). A grant linked to a comp
        review feeds that review&apos;s checks.
      </p>
```
with
```tsx
      {/* The rules line (2026-12-08 manage tabs redesign spec §1.5), corrected: the schedule is the
          Vesting view's now, not "below". The paragraph's other sentences moved to the end of the
          title's hint (GRANTS_HINT). */}
      <p className="drill-hint form-rules">
        Parameters, not tranches: each grant&apos;s vests are recomputed from these fields on every
        read — the schedule is on Vesting.
      </p>
```

- [ ] **Step 4: Run it to see it pass**

Run: `npx vitest run src/pages/CompPage.test.tsx --minWorkers=1 --maxWorkers=1`
Expected: PASS: every test in the file.

- [ ] **Step 5: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`, then `npx eslint src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.test.tsx`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.test.tsx
git commit -F - <<'EOF'
feat(comp-grants): one rules line that sends the schedule to Vesting, the rest in the title's hint

The grants paragraph said "the schedule below", which has lived on Vesting for a while. Its first
sentence becomes the corrected rules line; the other three move verbatim to the end of the InfoHint.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Task 3: RSU grants — the form on demand under the table

The form gets `hidden={!shown}` and moves under the table, after a "+ New grant" slot. A seed chip opens it first, and add mode gets the foundation's `FormInsetClose` ("Close the new grant form"). The form's own markup (boxes, groups, foot) changes in T4. This task changes only where the form sits and when it shows.

An edit that ends needs no code here. Save and Cancel both call `focusRow` before they clear `editingId`, so the caret is already on the row's Edit when the form hides. When that row has gone from the list, `focusRow` falls back to the form's own submit; the hook's guard then hands the caret to the slot as the form hides. Two new tests pin both paths.

**Files:**
- Modify: `src/components/comp/RsuGrantsPanel.tsx`
- Modify: `src/pages/CompPage.test.tsx` (helpers; the new describe; the 17 tests listed under "Changed")

- [ ] **Step 1: Write the failing tests and update the existing ones**

In `src/pages/CompPage.test.tsx`, insert after the `grantsCard` helper added in T2:

```tsx
/** The grant form and its "+ New grant" slot. Role queries skip a hidden subtree, so the form is
 *  found through its Label box and the slot with `hidden: true`; open is `form.hidden === false`. */
const grantForm = () => document.getElementById('grant-label')?.closest('form') as HTMLFormElement
const grantSlot = () =>
  within(grantsCard()).getByRole('button', { name: /^\+ New grant/, hidden: true }) as HTMLButtonElement

/** Open the grant inset from its slot, and say it is open: a label query finds a box in a hidden
 *  form, so a test that types must not take the typing as proof (2026-12-08 spec §4). */
function openGrantForm() {
  fireEvent.click(grantSlot())
  expect(grantForm().hidden).toBe(false)
}
```

Append these tests inside the describe added in T2 (`'CompPage — the grants card, the list first …'`), after its first test:

```tsx

  it('lists the grants first, with the form closed behind "+ New grant"', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    expect(grantForm().hidden).toBe(true)
    expect(grantSlot().textContent).toBe('+ New grant')
    expect(grantSlot().parentElement!.hidden).toBe(false)
    // Under the table, the form after it — the inset stands in the slot's place.
    expectInDocumentOrder(grantsTable(), grantSlot(), grantForm())
    // Out of the accessibility tree while closed: its submit is not offered.
    expect(screen.queryByRole('button', { name: 'Add grant' })).toBeNull()
  })

  it('opens from the slot with the caret in Label, never on the Kind picker', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(grantSlot())
    expect(grantForm().hidden).toBe(false)
    expect(grantSlot().parentElement!.hidden).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
  })

  it('closes on Close, keeping the draft, with the caret on the slot that now says so', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    openGrantForm()
    // The slot's reveal lands first, as it does before anyone can type.
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
    type('Label', 'FY33 Focal grant')
    // Its name says which form it shuts; its face says only "Close".
    const close = within(grantsCard()).getByRole('button', { name: 'Close the new grant form' })
    expect(close.textContent).toBe('Close')
    fireEvent.click(close)
    expect(grantForm().hidden).toBe(true)
    expect(document.activeElement).toBe(grantSlot())
    expect(grantSlot().textContent).toBe('+ New grant · draft kept')
    openGrantForm()
    expect(field('Label').value).toBe('FY33 Focal grant')
  })

  it('closes on Escape in add mode, the way Close does', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    openGrantForm()
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
    fireEvent.keyDown(field('Label'), { key: 'Escape' })
    expect(grantForm().hidden).toBe(true)
    expect(document.activeElement).toBe(grantSlot())
  })

  it('shows the form for a row’s Edit, and hides it again when the edit is cancelled', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')
    expect(grantForm().hidden).toBe(true)

    const edit = screen.getByRole('button', { name: 'Edit the FY29 new hire grant' })
    fireEvent.click(edit)
    expect(grantForm().hidden).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
    // An edit has its own Cancel, never add mode's Close.
    expect(within(grantForm()).queryByRole('button', { name: 'Close the new grant form' })).toBeNull()
    fireEvent.click(within(grantForm()).getByRole('button', { name: 'Cancel the grant edit' }))
    expect(grantForm().hidden).toBe(true)
    expect(document.activeElement).toBe(edit)
    expect(grantSlot().parentElement!.hidden).toBe(false)
  })

  it('keeps the form open in add mode when an Edit ends that began with it open', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    openGrantForm()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY29 new hire grant' }))
    fireEvent.click(within(grantForm()).getByRole('button', { name: 'Cancel the grant edit' }))
    expect(grantForm().hidden).toBe(false)
    expect(within(grantForm()).getByRole('button', { name: 'Add grant' })).toBeTruthy()
    expect(within(grantForm()).getByRole('button', { name: 'Close the new grant form' })).toBeTruthy()
  })

  it('shows the form as the empty state, with no Close, and keeps it open once the first grant lands', async () => {
    vi.mocked(fetchVestingSchedule).mockResolvedValueOnce(EMPTY_SCHEDULE).mockResolvedValueOnce(SCHEDULE)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('No grants yet.')

    expect(grantForm().hidden).toBe(false)
    expect(grantSlot().parentElement!.hidden).toBe(true)
    expect(within(grantsCard()).queryByRole('button', { name: 'Close the new grant form' })).toBeNull()
    fillNewGrant()
    fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))
    await screen.findByRole('button', { name: 'Edit the FY29 new hire grant' })
    // Latched open: the first add does not close the form under the caret.
    expect(grantForm().hidden).toBe(false)
    expect(within(grantsCard()).getByRole('button', { name: 'Close the new grant form' })).toBeTruthy()
  })

  it('never strands the caret in a form that hides: an edit whose row went away ends on the slot', async () => {
    // Another tab deleted the grant under the open edit; a review write here reloads the schedule
    // without it, so Cancel's focusRow falls back to the form's own submit just before it hides.
    // The hook hands that caret to the slot (spec §1.2: focus never falls with the inset).
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce(SCHEDULE)
      .mockResolvedValueOnce({ ...SCHEDULE, grants: [GRANT_NEW_HIRE] })
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY31 Focal grant' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete the FY32 Focal review' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit the FY31 Focal grant' })).toBeNull())
    fireEvent.click(within(grantForm()).getByRole('button', { name: 'Cancel the grant edit' }))
    expect(grantForm().hidden).toBe(true)
    expect(document.activeElement).toBe(grantSlot())
  })

  it('never drops the caret to <body> when an edit’s save hides the form: the row’s Edit holds it', async () => {
    // The reload is held, so the moment between the edit ending and the list landing can be read.
    const reload = deferred<VestingScheduleOut>()
    vi.mocked(fetchVestingSchedule).mockResolvedValueOnce(SCHEDULE).mockReturnValueOnce(reload.promise)
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    const edit = screen.getByRole('button', { name: 'Edit the FY29 new hire grant' })
    fireEvent.click(edit)
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
    type('Grant notes', 'statement checked')
    // The query must retry, as the edit tests above say: the button's text flips Add → Save.
    const save = await within(grantForm()).findByRole('button', { name: 'Save grant' })
    save.focus()
    fireEvent.click(save)

    // The save ends the edit before its reload lands, so the form hides first. The save's focusRow
    // has already put the caret on the row's Edit, so the hook's guard leaves it there.
    await waitFor(() => expect(grantForm().hidden).toBe(true))
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement).toBe(edit)
    reload.resolve({ ...SCHEDULE, grants: [{ ...GRANT_NEW_HIRE, notes: 'statement checked' }, GRANT_FOCAL] })
    // The reload's own reveal still lands on the saved row: it flashes, and the caret stays on its Edit.
    await waitFor(() => expect(grantRow('FY29 new hire grant').hasAttribute('data-flash')).toBe(true))
    expect(document.activeElement).toBe(edit)
  })
```

Update the existing tests exactly as the "Changed" table says:

:343 and :354. In each, right after `await screen.findByLabelText('Label')`, add:
```tsx
    // No grant yet: the form is the card's empty state, so it shows without a click.
    expect(grantForm().hidden).toBe(false)
```

:762. Replace the whole test with:
```tsx
  it('names the grants card’s form, so its boxes are told apart from the statement form’s', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()
    const form = screen.getByRole('form', { name: 'RSU grants' })
    expect(form).toBe(grantForm())
    expect(within(form).getByLabelText('Label')).toBeTruthy()
    expect(within(form).getByRole('button', { name: 'Add grant' })).toBeTruthy()
  })
```

:778. Replace the line `expect(screen.queryByRole('form', { name: 'RSU grants' })).toBeNull()` with:
```tsx
    // Not merely hidden: the card, and so its form, is not mounted at all.
    expect(document.getElementById('grant-label')).toBeNull()
```

:861. Right after `fireEvent.click(screen.getByRole('button', { name: 'Add FY30 Focal grant — 3,600 sh @ $6.25' }))`, add:
```tsx
    // The chip opens the closed form first (spec §1.6), and the caret lands where Edit's does.
    expect(grantForm().hidden).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
```

:886, :922, :939, :961, :976, :1118, :1130, :1143, :1155. Right after each test's `await screen.findByText('RSU grants')`, add:
```tsx
    openGrantForm()
```

:992. Right after `await screen.findByText('RSU grants')` (:994), add:
```tsx
    openGrantForm()
    // The slot's own reveal puts the caret in Label. It is moved to Add grant below, so the caret
    // the save hands back to Label is the save's — as it was when the form was always open.
    await waitFor(() => expect(document.activeElement).toBe(field('Label')))
```
and replace its `fireEvent.click(screen.getByRole('button', { name: 'Add grant' }))` (:997) with:
```tsx
    const add = screen.getByRole('button', { name: 'Add grant' })
    add.focus()
    fireEvent.click(add)
```

:1172. Right before its `fillNewGrant()` (:1186), add:
```tsx
    openGrantForm()
```

:1286. Right after `await screen.findByText('RSU grants')` (:1291), add `openGrantForm()`. Right after `expect(field('Label').value).toBe('half-typed grant')` (:1298), add:
```tsx
    // …and still on screen: the inset stays open through the failed reload.
    expect(grantForm().hidden).toBe(false)
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/pages/CompPage.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: FAIL.
- **The 9 new tests** fail.
  - Four fail on their first `hidden` check with `expected false to be true`, because today the form never hides:
    - "lists the grants first…";
    - "shows the form for a row's Edit…";
    - "never strands the caret…";
    - "never drops the caret to <body>…" (inside its `waitFor`, after the 1 s timeout).
  - The other five throw `Unable to find an accessible element with the role "button" and name "/^\+ New grant/"`.
- **The tests that call `openGrantForm()`** (:762, :886, :922, :939, :961, :976, :992, :1118, :1130, :1143, :1155, :1172, :1286) fail with the same `Unable to find …` error.
- **No other test fails.** The file's afterEach only clears mocks, so a test that stops early keeps its queued answers.
  - :1172 leaves its slow `createRsuGrant` answer queued, but nothing later in this run creates a grant.
  - :1286 leaves its reload's rejection queued. :1311 takes it on its first schedule load and still passes, because it only counts the loads.
  - The new describe resets the schedule mock before and after each of its tests, so its early stops leak nothing.
- **Pass today and must still pass after Step 3:**
  - :343 and :354 (the empty state shows the form);
  - :778 (no card, so no form);
  - :861 (the form is always open today; this test guards that the chip opens the inset).

- [ ] **Step 3: Implement**

In `src/components/comp/RsuGrantsPanel.tsx`:

1. Imports. Insert after `import { useDeleteWithUndo } from '../feedback/useDeleteWithUndo'`:

```tsx
import { FormAddSlot, FormInsetClose } from '../feedback/FormAddSlot'
import { useFormInset } from '../feedback/useFormInset'
```

2. The flag, beside `editingId`. Insert right after `useEscapeCancel(editorRef, cancelEdit, editingId !== null && !busy)`:

```tsx
  // The list first, the form on demand (2026-12-08 manage tabs redesign spec §1.2, §3.2): the form
  // shows while it is opened for adding, a row is in edit, or there is no grant at all — the
  // schedule feed has landed whenever this card renders, so an empty list is a loaded one. In add
  // mode Escape closes it (the hook's own binding); an edit keeps the Escape-cancel above. An edit
  // that ends with the caret still in the form (its row gone, so focusRow fell back to the submit)
  // hands it to the slot as the form hides: the hook's guard, not code here.
  const inset = useFormInset({ formRef: editorRef, editing: editingId !== null, empty: grants.length === 0 })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown, open: openInset } = inset
```

`closable` and `close` are not taken: `FormInsetClose` reads them from `inset` itself, and `noUnusedLocals` would refuse an unused name.

3. The seed chip opens the form. In `prefill`, insert as the first statement of the function body, above the existing `// Any open edit is dropped first:` comment:

```tsx
    // The chip fills the form, so the form comes on screen first (spec §1.6) — committed before
    // the reveal below looks for Label.
    openInset()
```

4. Move the form under the table:
   - Cut the block that starts with the comment `{/* Named, so its boxes ("Kind", "First vest", "Award ID"…) are told apart from the` (:371) and ends with `</form>` (:559).
   - Paste it right after the table block's closing `)}` (the line after `</div>` that closes `.comp-scroll`, old :672), immediately before `</section>`.
   - Then insert the slot between the table block and the pasted comment:

```tsx
      {/* The slot under the list (2026-12-08 manage tabs redesign spec §3.2); the form after it
          stands in its place while open. Its reveal is Edit's own: the caret lands in Label, never
          on the Kind picker above it. "· draft kept" only for an add draft — an edit's boxes are
          the row's, and an edit never leaves the slot showing. */}
      <FormAddSlot
        inset={inset}
        label="+ New grant"
        draftKept={editingId === null && feedback.dirty}
        onOpen={() => feedback.reveal('#grant-label')}
      />
```

5. Replace the `<form` opening tag:

```tsx
      <form
        ref={editorRef}
        aria-labelledby="rsu-grants-title"
        onChangeCapture={() => { setError(null); saveState.clearError() }}
        className="comp-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
```
with
```tsx
      <form
        ref={editorRef}
        aria-labelledby="rsu-grants-title"
        onChangeCapture={() => { setError(null); saveState.clearError() }}
        className="comp-form form-inset form-inset-raised"
        hidden={!shown}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
```

T4 drops `comp-form`. Until then, the grammar's `.form-inset[hidden] { display: none !important }` beats its `display: grid`.

6. Close, in add mode only. Inside `<div className="comp-form-actions">`, after the `{editingId !== null && ( <BusyButton …>Cancel</BusyButton> )}` block, add the code below. Close joins the buttons beside Cancel. T4 then moves the two status elements after both, into every inset's foot order (spec §1.4).

```tsx
          {/* Add mode's Close (spec §1.2): renders only while the inset is closable, and is named
              for the form it shuts — "Close the new grant form". */}
          <FormInsetClose inset={inset} what="new grant" />
```

The resulting tail of the component's JSX, from the table block to the end, reads:

```tsx
      {grants.length === 0 ? (
        <p className="empty-note">No grants yet.</p>
      ) : (
        <div className="comp-scroll">
          {/* …the table, unchanged… */}
        </div>
      )}
      {/* The slot under the list … */}
      <FormAddSlot inset={inset} label="+ New grant" … />
      {/* Named, so its boxes … */}
      <form … hidden={!shown}>
        {/* …the boxes, unchanged… */}
        <div className="comp-form-actions">
          {/* SaveButton, SaveStatus, FeedBanner, Cancel (editing) — unchanged */}
          <FormInsetClose inset={inset} what="new grant" />
        </div>
      </form>
    </section>
```

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run src/pages/CompPage.test.tsx --minWorkers=1 --maxWorkers=1`
Expected: PASS: every test in the file.

- [ ] **Step 5: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`, then `npx eslint src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.test.tsx`
Expected: no output.

If `react-hooks/refs` flags a read of `shown`, check that it comes from the destructuring line, not from an `inset.` member read. The foundation's `FormAddSlot` passes lint with the same shape. Passing `inset` whole as a prop is fine.

- [ ] **Step 6: Commit**

```bash
git add src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.test.tsx
git commit -F - <<'EOF'
feat(comp-grants): the grant form opens on demand under the table

"+ New grant" under the list opens the form, with the caret in Label; Close and Escape put it away
with the draft kept; a row's Edit, a seed chip and an empty list open it as before. An edit that
ends never leaves the caret in the hidden form. Every test that types into the form now opens it
first and says it is open.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Task 4: RSU grants — the inset's title row, four groups in typing order, its foot

**Files:**
- Modify: `src/components/comp/RsuGrantsPanel.tsx` (the `<form>` element)
- Modify: `src/pages/CompPage.css` (after `.comp-form-actions .error-banner`)
- Modify: `src/pages/CompPage.test.tsx` (the new describe)
- Modify: `src/pages/compPageCss.test.ts`

- [ ] **Step 1: Write the failing tests**

Append inside `describe('CompPage — the grants card, the list first …')`:

```tsx

  it('keeps every box, its id and its place in the typing order', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    // The Kind picker and Grant notes carry no id: their label names them.
    const boxes = [...grantForm().querySelectorAll('input, select')].map(
      (box) => box.id || box.closest('label')!.firstChild!.textContent,
    )
    expect(boxes).toEqual([
      'Kind', 'grant-label', 'comp-grant-review', 'grant-focal-year', 'comp-grant-date', 'grant-shares',
      'grant-price', 'comp-grant-value', 'comp-grant-vesting', 'grant-first-vest', 'grant-vest-quantum',
      'comp-grant-award', 'Grant notes',
    ])
  })

  it('groups the boxes in their typing order: Grant, Terms, Vesting, Records', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    const labelsIn = (group: Element) =>
      [...group.querySelectorAll('label.form-field')].map((label) => label.firstChild?.textContent)
    const groups = () => [...grantForm().querySelectorAll('fieldset.form-group')]
    expect(groups().map((group) => [group.querySelector(':scope > legend.form-group-title')?.textContent, labelsIn(group)])).toEqual([
      ['Grant', ['Kind', 'Label', 'Review', 'Grant focal year']],
      ['Terms', ['Grant date', 'Shares', 'Price at grant', 'Target value']],
      ['Vesting', ['Vesting', 'First vest', 'Vest rounding']],
      ['Records', ['Award ID', 'Grant notes']],
    ])
    // Custom's two boxes join the Vesting group, right after its picker — where they always sat.
    type('Vesting', 'custom')
    expect(labelsIn(groups()[2])).toEqual(['Vesting', 'Cliff %', 'Step %', 'First vest', 'Vest rounding'])
    // Grant notes takes the grid's full width.
    expect(field('Grant notes').closest('label')!.className).toBe('form-field form-field-wide')
  })

  it('titles the inset by its mode: New grant, or Edit grant with the row’s label', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    const head = () => grantForm().querySelector(':scope > .form-inset-head') as HTMLElement
    expect(head().querySelector('h3.form-inset-title')?.textContent).toBe('New grant')
    expect(head().querySelector('.form-inset-mode')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY29 new hire grant' }))
    expect(head().querySelector('h3.form-inset-title')?.textContent).toBe('Edit grant')
    expect(head().querySelector('.form-inset-mode')?.textContent).toBe('FY29 new hire')
  })

  it('keeps the save, then Close, then the status text and any refusal in the add inset’s foot', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')
    openGrantForm()

    const foot = grantForm().querySelector(':scope > .form-inset-foot') as HTMLElement
    const add = within(foot).getByRole('button', { name: 'Add grant' })
    // Still inside the <form>: native Enter-to-submit depends on it.
    expect(add.getAttribute('type')).toBe('submit')
    const close = within(foot).getByRole('button', { name: 'Close the new grant form' })
    // The page's old grid is gone from the form: the grammar draws it now.
    expect(grantForm().className).toBe('form-inset form-inset-raised')
    expect(grantForm().querySelector('.comp-form-actions, .span-2')).toBeNull()
    fillNewGrant()
    type('Shares', '240.6')
    fireEvent.click(add)
    const refusal = (await within(foot).findByText('Shares must be a whole number')).closest('.error-banner') as HTMLElement
    expect(refusal).toBeTruthy()
    // Every inset's order (spec §1.4): the submit, Close in add mode, then the status text.
    expectInDocumentOrder(add, close, within(foot).getByText('Unsaved changes'), refusal)
  })

  it('puts Cancel beside the save in edit mode, the status text after it', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    fireEvent.click(screen.getByRole('button', { name: 'Edit the FY29 new hire grant' }))
    const foot = grantForm().querySelector(':scope > .form-inset-foot') as HTMLElement
    // The query must retry, as the edit tests above say: the button's text flips Add → Save.
    const save = await within(foot).findByRole('button', { name: 'Save grant' })
    type('Grant notes', 'statement checked')
    expectInDocumentOrder(
      save,
      within(foot).getByRole('button', { name: 'Cancel the grant edit' }),
      within(foot).getByText('Unsaved changes'),
    )
  })
```

Append to `src/pages/compPageCss.test.ts`, inside the existing describe:

```ts

  it('lets an inset foot’s refusal take a line of its own, its buttons never breaking their words', () => {
    expect(declarationsFor('.comp-page .form-inset-foot .button')).toContain('white-space: nowrap;')
    const banner = declarationsFor('.comp-page .form-inset-foot .error-banner')
    expect(banner).toContain('flex-basis: 100%;')
    expect(banner).toContain('margin: 0;')
  })
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 5 tests.
- "groups the boxes…": `expected [] to deeply equal [ [ 'Grant', … ] ]`.
- "titles the inset…": `TypeError: Cannot read properties of null (reading 'querySelector')`, since there is no head yet.
- "keeps the save, then Close…" and "puts Cancel beside the save…": both fail on the missing foot (`within` is handed null).
- the CSS pin: `Error: no .comp-page .form-inset-foot .button rule`.
- "keeps every box, its id and its place…" PASSES already. It guards the restructure: it must still pass after Step 3.

- [ ] **Step 3: Implement**

In `src/components/comp/RsuGrantsPanel.tsx`, insert right after the `unnamedLink` constant (:112-113):

```tsx

  // The row in edit, for the inset's title row (spec §1.1): "Edit grant" and the row's own label.
  const editingGrant = editingId === null ? undefined : grants.find((grant) => grant.id === editingId)
```

Replace the whole `<form …>…</form>` element, with the comment above it, with the code below. Every box, `id`, attribute and handler is the same, and the boxes keep their order. Only the wrappers and the foot's order change:
- labels carry `.form-field`;
- boxes are grouped in `fieldset.form-group`;
- Grant notes drops `span-2` for `form-field-wide`;
- the actions div becomes `.form-inset-foot`;
- the foot takes every inset's order (spec §1.4): the submit, Cancel in edit mode, Close in add mode, then `SaveStatus` and `FeedBanner`. Only the two status elements move, from between the submit and Cancel to after the buttons. Neither takes focus, so the tab order (submit, then Cancel or Close) is today's;
- a `.form-inset-head` is added.

```tsx
      {/* Named, so its boxes ("Kind", "First vest", "Award ID"…) are told apart from the
          statement form's same-named ones in this section. Drawn as the card's inset (2026-12-08
          manage tabs redesign spec §1.1, §1.3): a title row, the boxes in four groups that follow
          their typing order and only add the breaks, then the foot. */}
      <form
        ref={editorRef}
        aria-labelledby="rsu-grants-title"
        onChangeCapture={() => { setError(null); saveState.clearError() }}
        className="form-inset form-inset-raised"
        hidden={!shown}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="form-inset-head">
          <h3 className="form-inset-title">{editingId !== null ? 'Edit grant' : 'New grant'}</h3>
          {editingGrant !== undefined && <span className="form-inset-mode">{editingGrant.label}</span>}
        </div>
        <fieldset className="form-group">
          <legend className="form-group-title">Grant</legend>
          <div className="form-fields">
            <label className="form-field">
              Kind
              {/* dedicated handler: kind is a union, the string setter cannot write it */}
              <select
                className="field-input"
                value={form.kind}
                onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as GrantKind }))}
              >
                {KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {KIND_LABELS[kind]}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              Label
              <input
                // The form's first TYPED entry field (the Kind select above it is deliberately
                // skipped), so the save-success path can hand the caret back to it by id —
                // spec §5.1's focus-return.
                id="grant-label"
                className="field-input comp-text"
                value={form.label}
                onChange={(e) => set('label')(e.target.value)}
              />
            </label>
            <label className="form-field">
              Review
              <select
                id="comp-grant-review"
                className="field-input"
                value={form.comp_event_id}
                onChange={(e) => set('comp_event_id')(e.target.value)}
              >
                <option value="">None</option>
                {reviews.map((review) => (
                  <option key={review.id} value={String(review.id)}>
                    {review.label}
                  </option>
                ))}
                {unnamedLink && <option value={form.comp_event_id}>The linked review</option>}
              </select>
            </label>
            <label className="form-field">
              Grant focal year
              <input
                id="grant-focal-year"
                className="field-input"
                inputMode="numeric"
                value={form.focal_year}
                onChange={(e) => set('focal_year')(e.target.value)}
              />
            </label>
          </div>
        </fieldset>
        <fieldset className="form-group">
          <legend className="form-group-title">Terms</legend>
          <div className="form-fields">
            <label className="form-field">
              Grant date
              <input
                id="comp-grant-date"
                className="field-input"
                type="date"
                value={form.grant_date}
                onChange={(e) => set('grant_date')(e.target.value)}
              />
            </label>
            <label className="form-field">
              Shares
              <input
                id="grant-shares"
                className="field-input"
                inputMode="numeric"
                value={form.shares}
                onChange={(e) => set('shares')(e.target.value)}
              />
            </label>
            <label className="form-field">
              Price at grant
              {/* Select-all on focus, canonical on blur. kind="plain" by the app-wide scale rule —
                  grant_price is a Numeric(14,4), so a "$50.13" money echo over a stored 50.1250
                  would be a lie, and plain also refuses the 2dp "=" evaluator this column has no
                  use for. Shares, the focal year and the vest rounding are WHOLE-number boxes and
                  stay plain inputs with their own integer gates. */}
              <AmountInput id="grant-price" kind="plain" value={form.grant_price} onValueChange={set('grant_price')} />
            </label>
            <label className="form-field">
              Target value
              {/* The statement's own dollar figure for the grant (Numeric(14,2)); blank, the server
                  values the grant at shares × price. */}
              <AmountInput id="comp-grant-value" value={form.grant_value} onValueChange={set('grant_value')} />
            </label>
          </div>
        </fieldset>
        <fieldset className="form-group">
          <legend className="form-group-title">Vesting</legend>
          <div className="form-fields">
            <label className="form-field">
              Vesting
              <select
                id="comp-grant-vesting"
                className="field-input"
                value={form.preset}
                onChange={(e) => setForm((f) => ({ ...f, ...withPreset(f, e.target.value as PresetId) }))}
              >
                {PRESET_OPTIONS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </label>
            {form.preset === 'custom' && (
              <>
                <label className="form-field">
                  Cliff %
                  <AmountInput id="comp-grant-cliff" kind="percent" value={form.cliff} onValueChange={set('cliff')} />
                </label>
                <label className="form-field">
                  Step %
                  <AmountInput id="comp-grant-step" kind="percent" value={form.step} onValueChange={set('step')} />
                </label>
              </>
            )}
            <label className="form-field">
              First vest
              <input
                id="grant-first-vest"
                className="field-input"
                type="date"
                value={form.first_vest_date}
                onChange={(e) => set('first_vest_date')(e.target.value)}
              />
            </label>
            <label className="form-field">
              Vest rounding
              {/* Shares-per-vest rounding (spec §1): each vest floors the cumulative entitlement to
                  a multiple of this, and the final vest trues up. 1 for single shares; a grant made
                  before a stock split vests in whole pre-split shares — the split factor. */}
              <input
                id="grant-vest-quantum"
                className="field-input"
                inputMode="numeric"
                value={form.vest_quantum}
                onChange={(e) => set('vest_quantum')(e.target.value)}
              />
            </label>
          </div>
        </fieldset>
        <fieldset className="form-group">
          <legend className="form-group-title">Records</legend>
          <div className="form-fields">
            <label className="form-field">
              Award ID
              <input
                id="comp-grant-award"
                className="field-input comp-text"
                // The column's own width (String(40)); blank is null, and the server trims.
                maxLength={40}
                value={form.award_id}
                onChange={(e) => set('award_id')(e.target.value)}
              />
            </label>
            <label className="form-field form-field-wide">
              Grant notes
              <input
                className="field-input"
                value={form.notes}
                onChange={(e) => set('notes')(e.target.value)}
              />
            </label>
          </div>
        </fieldset>
        {/* Every inset's foot order (spec §1.4): the submit, Cancel in edit mode, Close in add
            mode, then the status text and any refusal. Each element is today's, unchanged. */}
        <div className="form-inset-foot">
          <SaveButton type="submit" className="button button-primary" state={saveState} inert={busy && saveState.status !== 'saving'}>
            {editingId !== null ? 'Save grant' : 'Add grant'}
          </SaveButton>
          {editingId !== null && (
            <BusyButton
              type="button"
              className="button"
              aria-label="Cancel the grant edit"
              onClick={cancelEdit}
              inert={busy}
            >
              Cancel
            </BusyButton>
          )}
          {/* Add mode's Close (spec §1.2): renders only while the inset is closable, and is named
              for the form it shuts — "Close the new grant form". */}
          <FormInsetClose inset={inset} what="new grant" />
          <SaveStatus state={saveState} />
          <FeedBanner error={error} />
        </div>
      </form>
```

In `src/pages/CompPage.css`, insert after the line `.comp-form-actions .error-banner { flex-basis: 100%; margin: 0; }`:

```css

/* The grant and exception insets' foot (2026-12-08 manage tabs redesign spec §1.4): what
   .comp-form-actions gave their forms — and still gives the review form — a refusal on a line of
   its own, here under the buttons and the status text that precede it, and buttons that never
   break their words. The grammar's foot sets neither. */
.comp-page .form-inset-foot .button {
  white-space: nowrap;
}

.comp-page .form-inset-foot .error-banner {
  flex-basis: 100%;
  margin: 0;
}
```

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts --minWorkers=1 --maxWorkers=1`
Expected: PASS: every test in both files, including "keeps every box, its id and its place…".

- [ ] **Step 5: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`, then `npx eslint src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.css src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts
git commit -F - <<'EOF'
feat(comp-grants): the grant inset's title row, its four groups in typing order, and its foot

New grant / Edit grant with the row's label; Grant, Terms, Vesting and Records group the thirteen
boxes without moving one; the foot reads the save, Cancel or Close, then the status text, in every
inset's order. The page's grid and uppercase labels no longer reach the form.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Task 5: RSU grants — a delete never leaves the caret on the closed grant form

`useRecordFeedback.focusAfterDelete` falls back to the form's submit when the neighbour it chose is gone. While the inset is closed that submit is hidden, so the slot takes the caret instead (spec §1.2).
- When the delete empties the list, the empty list shows the inset. The submit is on screen again, and today's destination stands.
- `useDeleteWithUndo` evaluates `focusAfter` only after the reload commits, so the wrapper sees the form as it is then.
- The hook's own guard does not cover this. It acts only when the inset goes from shown to hidden, and a delete from a closed inset never makes that change: the inset stays closed, or the emptied list opens it. An edit that ends with the caret inside the form is the guard's job, pinned in T3.
- Deleting the row in edit is covered too. Its `onDeleted` ends the edit while the caret is still on the row's Delete, outside the form, so the guard leaves it alone. Once the reload removes the row, this wrapper picks the destination.

**Files:**
- Create: `src/components/comp/insetFocus.ts`
- Create: `src/components/comp/insetFocus.test.ts`
- Modify: `src/components/comp/RsuGrantsPanel.tsx`
- Modify: `src/pages/CompPage.test.tsx` (the new describe)

- [ ] **Step 1: Write the failing tests**

Create `src/components/comp/insetFocus.test.ts`:

```ts
import { afterEach, describe, expect, it } from 'vitest'
import { insetFocusAfter } from './insetFocus'

afterEach(() => {
  document.body.innerHTML = ''
})

/** A list's neighbour Delete, the "+ New …" slot, and the inset form with its submit. */
function setup(closed: boolean) {
  document.body.innerHTML = `
    <button id="neighbour" type="button">Delete</button>
    <div class="form-add-row"><button id="slot" type="button">+ New thing</button></div>
    <form id="form"${closed ? ' hidden' : ''}><button id="submit" type="submit">Add thing</button></form>`
  const byId = (id: string) => document.getElementById(id) as HTMLElement
  return { formRef: { current: byId('form') }, slotRef: { current: byId('slot') }, byId }
}

describe('insetFocusAfter (2026-12-08 manage tabs redesign spec §1.2)', () => {
  it('hands the slot the caret when the fallback is the submit of a closed inset', () => {
    const { formRef, slotRef, byId } = setup(true)
    expect(insetFocusAfter(() => byId('submit'), formRef, slotRef)()).toBe(byId('slot'))
  })

  it('keeps the submit of an open inset — the empty list a delete leaves shows it', () => {
    const { formRef, slotRef, byId } = setup(false)
    expect(insetFocusAfter(() => byId('submit'), formRef, slotRef)()).toBe(byId('submit'))
  })

  it('keeps a destination outside the form, and a null', () => {
    const { formRef, slotRef, byId } = setup(true)
    expect(insetFocusAfter(() => byId('neighbour'), formRef, slotRef)()).toBe(byId('neighbour'))
    expect(insetFocusAfter(() => null, formRef, slotRef)()).toBeNull()
  })
})
```

Append inside `describe('CompPage — the grants card, the list first …')` in `src/pages/CompPage.test.tsx`:

```tsx

  it('hands the caret to the slot when a delete’s last fallback is the closed form', async () => {
    // The neighbour the delete aimed for is gone after the reload too (another tab's work), so the
    // record feedback falls back to the form's submit — hidden while the inset is closed.
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce(SCHEDULE)
      .mockResolvedValueOnce({ ...SCHEDULE, grants: [GRANT_SPECIAL] })
    render(<ToastProvider><MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter></ToastProvider>)
    const remove = await screen.findByRole('button', { name: 'Delete the FY31 Focal grant' })
    remove.focus()
    fireEvent.click(remove)

    await screen.findByText('Deleted the FY31 Focal grant')
    expect(grantForm().hidden).toBe(true)
    expect(document.activeElement).toBe(grantSlot())
    expect(document.activeElement?.closest('[hidden]')).toBeNull()
  })

  it('lands a delete that empties the list on Add grant, the form open as the empty state', async () => {
    vi.mocked(fetchVestingSchedule)
      .mockResolvedValueOnce({ ...SCHEDULE, grants: [GRANT_FOCAL] })
      .mockResolvedValueOnce(EMPTY_SCHEDULE)
    render(<ToastProvider><MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter></ToastProvider>)
    const remove = await screen.findByRole('button', { name: 'Delete the FY31 Focal grant' })
    expect(grantForm().hidden).toBe(true)
    remove.focus()
    fireEvent.click(remove)

    await screen.findByText('Deleted the FY31 Focal grant')
    expect(grantForm().hidden).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add grant' }))
  })
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/components/comp/insetFocus.test.ts src/pages/CompPage.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: FAIL.
- `insetFocus.test.ts` fails to import: `Failed to resolve import "./insetFocus"`.
- "hands the caret to the slot when a delete's last fallback…": `document.activeElement` is the closed form's submit ("Add grant"), not the slot. jsdom focuses a hidden button and never blurs it; a browser would refuse the focus and leave the caret on `<body>`, which is the bug.
- "lands a delete that empties the list on Add grant…" PASSES already. It pins the emptied-list path the wrapper must not change.

- [ ] **Step 3: Implement**

Create `src/components/comp/insetFocus.ts`:

```ts
import type { RefObject } from 'react'

/**
 * A delete's caret destination once its form is an inset (2026-12-08 manage tabs redesign spec
 * §1.2). useRecordFeedback's last fallback is the form's submit button; while the inset is closed
 * that button is hidden and cannot take the caret, so the "+ New …" slot — shown exactly then —
 * stands in. A list the delete emptied shows the inset (useFormInset's `empty`), so there the
 * submit stays the destination it is today. Evaluated when useDeleteWithUndo asks — after the
 * reload has committed — like `next` itself.
 */
export function insetFocusAfter(
  next: () => HTMLElement | null,
  formRef: RefObject<HTMLElement | null>,
  slotRef: RefObject<HTMLElement | null>,
): () => HTMLElement | null {
  return () => {
    const target = next()
    const form = formRef.current
    return target !== null && form !== null && form.hidden && form.contains(target) ? slotRef.current : target
  }
}
```

In `src/components/comp/RsuGrantsPanel.tsx`:

1. Insert after `import type { PresetId } from './reviewFormat'`:

```tsx
import { insetFocusAfter } from './insetFocus'
```

2. Replace the destructuring line from T3:

```tsx
  const { shown, open: openInset } = inset
```
with
```tsx
  const { shown, open: openInset, slotRef } = inset
```

3. In `remove`, replace `focusAfter: feedback.focusAfterDelete(grant.id),` with:

```tsx
      focusAfter: insetFocusAfter(feedback.focusAfterDelete(grant.id), editorRef, slotRef),
```

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run src/components/comp/insetFocus.test.ts src/pages/CompPage.test.tsx --minWorkers=1 --maxWorkers=1`
Expected: PASS: every test in both files.

- [ ] **Step 5: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`, then `npx eslint src/components/comp/insetFocus.ts src/components/comp/insetFocus.test.ts src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.test.tsx`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/components/comp/insetFocus.ts src/components/comp/insetFocus.test.ts src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.test.tsx
git commit -F - <<'EOF'
feat(comp-grants): a delete never leaves the caret on the closed grant form

A delete whose fallback is the closed form's submit lands on "+ New grant" instead; one that empties
the list still lands on Add grant, now shown as the empty state.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Task 6: RSU grants — the table says when columns run on under its pinned actions

The grants scroller gets the reviews table's `useScrollEdges`. panels.css suppresses its right-hand mask on any table with `.row-actions`, by design: a mask would fade the pinned buttons. So the cue is a shadow cast by the pinned column while `data-scroll-more` holds "right". The rule targets `.comp-scroll`, so the reviews table (already hooked) shows the same cue when its All set overflows. Once scrolled away from its start, the grants table also takes panels.css's existing left-hand fade, with no new rule: it pins no `.col-identity` column (the reviews table does, so its left side stays unmasked).

**Files:**
- Modify: `src/components/comp/RsuGrantsPanel.tsx`
- Modify: `src/pages/CompPage.css` (after `.comp-scroll .data-table`)
- Modify: `src/pages/CompPage.test.tsx` (the new describe)
- Modify: `src/pages/compPageCss.test.ts`

- [ ] **Step 1: Write the failing tests**

Append inside `describe('CompPage — the grants card, the list first …')`:

```tsx

  it('says when the grants table runs on under its pinned actions', async () => {
    render(<MemoryRouter initialEntries={['/comp?section=manage']}><CompPage /></MemoryRouter>)
    await screen.findByText('RSU grants')

    const scroller = grantsTable().parentElement as HTMLElement
    expect(scroller.className).toBe('comp-scroll')
    // jsdom lays nothing out: the box is faked as own properties, then announced by a scroll
    // (useScrollEdges.test.ts's box()).
    Object.defineProperty(scroller, 'scrollWidth', { value: 1400, configurable: true })
    Object.defineProperty(scroller, 'clientWidth', { value: 1100, configurable: true })
    scroller.dispatchEvent(new Event('scroll'))
    expect(scroller.getAttribute('data-scroll-more')).toBe('right')
  })
```

Append inside the describe in `src/pages/compPageCss.test.ts`:

```ts

  it('casts the pinned actions’ shadow over the columns still to come', () => {
    for (const selector of [
      '.comp-scroll[data-scroll-more~="right"] .data-table td.row-actions',
      '.comp-scroll[data-scroll-more~="right"] .data-table:has(td.row-actions) th:last-child',
    ]) {
      expect(declarationsFor(selector), selector).toContain(
        'box-shadow: -1px 0 0 var(--border), -8px 0 10px -6px rgb(var(--shadow));',
      )
    }
  })
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 2 tests.
- "says when the grants table runs on…": `expected null to be 'right'`.
- the CSS pin: `Error: no .comp-scroll[data-scroll-more~="right"] .data-table td.row-actions rule`.

- [ ] **Step 3: Implement**

In `src/components/comp/RsuGrantsPanel.tsx`:

1. Replace `import { useState } from 'react'` with `import { useRef, useState } from 'react'`. Insert after `import InfoHint from '../InfoHint'`:

```tsx
import { useScrollEdges } from '../useScrollEdges'
```

2. Insert right after the destructuring line (`const { shown, open: openInset, slotRef } = inset`, from T5):

```tsx
  // The table's edge cue (data-scroll-more) — the reviews table's hook: thirteen nowrap columns
  // run on under the pinned actions at any card width (spec §3.2). Kept above the conditional
  // scroller, so `active` arms it when the first grant lands.
  const scrollRef = useRef<HTMLDivElement>(null)
  useScrollEdges(scrollRef, grants.length > 0)
```

3. Replace `<div className="comp-scroll">` (the grants table's wrapper) with:

```tsx
        <div className="comp-scroll" ref={scrollRef}>
```

In `src/pages/CompPage.css`, insert after the `.comp-scroll .data-table { white-space: nowrap; }` block:

```css

/* The cue that columns run on under the pinned actions (2026-12-08 manage tabs redesign spec §3.2).
   panels.css leaves a scroller with a pinned column unmasked on that side — a mask would fade the
   buttons too — so while useScrollEdges says more lies to the right, the pinned column casts a
   shadow over the columns still to come. Its hairline stays first. (0,4,1) and (0,5,2) outrank
   panels.css's sticky rules. */
.comp-scroll[data-scroll-more~="right"] .data-table td.row-actions,
.comp-scroll[data-scroll-more~="right"] .data-table:has(td.row-actions) th:last-child {
  box-shadow: -1px 0 0 var(--border), -8px 0 10px -6px rgb(var(--shadow));
}
```

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts --minWorkers=1 --maxWorkers=1`
Expected: PASS: every test in both files.

- [ ] **Step 5: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`, then `npx eslint src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/components/comp/RsuGrantsPanel.tsx src/pages/CompPage.css src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts
git commit -F - <<'EOF'
feat(comp-grants): the grants table says when columns run on under its pinned actions

The grants scroller takes the reviews table's useScrollEdges; while more lies to the right, the
pinned actions column casts a shadow over it, since panels.css keeps a mask off pinned buttons.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Task 7: Vest-date exceptions — "+ New exception" and an inset with one ungrouped grid

**Files:**
- Modify: `src/components/comp/VestExceptionsPanel.tsx`
- Modify: `src/components/comp/VestExceptionsPanel.test.tsx`

- [ ] **Step 1: Write the failing tests and update the existing ones**

In `src/components/comp/VestExceptionsPanel.test.tsx`:
- Change the testing-library import to `import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'`.
- Add `import { expectInDocumentOrder } from '../../testing/domOrder'` after `import ToastProvider from '../ToastProvider'`.
- Insert after the `table` helper (:40):

```tsx
/** The exception form and its "+ New exception" slot. Role queries skip a hidden subtree, so the
 *  form is found through its first box and the slot with `hidden: true`; open is `form.hidden === false`. */
const exceptionForm = () => document.getElementById('comp-exception-scheduled')?.closest('form') as HTMLFormElement
const exceptionSlot = () => screen.getByRole('button', { name: /^\+ New exception/, hidden: true }) as HTMLButtonElement

/** Open the inset from its slot and say it is open: a label query finds a box in a hidden form. */
function openExceptionForm() {
  fireEvent.click(exceptionSlot())
  expect(exceptionForm().hidden).toBe(false)
}
```

Update the four existing tests:
- :80: after `await screen.findByText('moved for a holiday')` (:86), add `openExceptionForm()`. Replace its `fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))` (:91) with:
  ```tsx
      // Pressed from the button: the slot already put the caret in Scheduled date, and :104 must
      // still prove that the save hands it back there.
      const add = screen.getByRole('button', { name: 'Add exception' })
      add.focus()
      fireEvent.click(add)
  ```
  After `expect(document.activeElement).toBe(field('Scheduled date'))` (:104), add:
  ```tsx
      // The form stays open for the next one, as it always did.
      expect(exceptionForm().hidden).toBe(false)
  ```
- :113: after `await screen.findByText('moved for a holiday')` (:115), add `openExceptionForm()`.
- :125: after `await screen.findByText('moved for a holiday')` (:133), add `openExceptionForm()`.
- :148: after `await screen.findByText('moved for a holiday')` (:151), add `openExceptionForm()`.

Append at the end of the file:

```tsx

describe('VestExceptionsPanel — the form as an inset (2026-12-08 manage tabs redesign spec §3.2)', () => {
  it('lists the exceptions first, with the form closed behind "+ New exception"', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

    expect(exceptionForm().hidden).toBe(true)
    expect(exceptionSlot().textContent).toBe('+ New exception')
    expectInDocumentOrder(table(), exceptionSlot(), exceptionForm())
    expect(screen.queryByRole('button', { name: 'Add exception' })).toBeNull()
  })

  it('opens from the slot with the caret in Scheduled date, its three boxes in one grid the title names', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')
    openExceptionForm()

    expect(document.activeElement).toBe(field('Scheduled date'))
    expect(exceptionSlot().parentElement!.hidden).toBe(true)
    expect(exceptionForm().className).toBe('form-inset form-inset-raised')
    expect(exceptionForm().querySelector(':scope > .form-inset-head > h3.form-inset-title')?.textContent).toBe('New exception')
    // One group (spec §1.3): no fieldset and no legend. The boxes sit straight in the grid, and the
    // inset's title names them.
    expect(exceptionForm().querySelector('fieldset, legend')).toBeNull()
    const grid = exceptionForm().querySelector(':scope > .form-fields') as HTMLElement
    expect([...grid.querySelectorAll(':scope > label.form-field')].map((label) => label.firstChild?.textContent)).toEqual([
      'Scheduled date', 'Actual date', 'Exception note',
    ])
    expect([...exceptionForm().querySelectorAll('input')].map((box) => box.id)).toEqual([
      'comp-exception-scheduled', 'comp-exception-actual', 'comp-exception-note',
    ])
    expect(field('Exception note').closest('label')!.className).toBe('form-field form-field-wide')
    const foot = exceptionForm().querySelector(':scope > .form-inset-foot') as HTMLElement
    const add = within(foot).getByRole('button', { name: 'Add exception' })
    expect(add.getAttribute('type')).toBe('submit')
    // Its name says which form it shuts; its face says only "Close".
    const close = within(foot).getByRole('button', { name: 'Close the new exception form' })
    expect(close.textContent).toBe('Close')
    // Every inset's order (spec §1.4): the submit, Close in add mode, then the status text.
    type('Scheduled date', '2031-06-18')
    expectInDocumentOrder(add, close, within(foot).getByText('Unsaved changes'))
  })

  it('closes on Close or Escape, keeping the draft, with the caret on the slot', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

    openExceptionForm()
    type('Scheduled date', '2031-06-18')
    fireEvent.click(screen.getByRole('button', { name: 'Close the new exception form' }))
    expect(exceptionForm().hidden).toBe(true)
    expect(document.activeElement).toBe(exceptionSlot())
    expect(exceptionSlot().textContent).toBe('+ New exception · draft kept')
    openExceptionForm()
    expect(field('Scheduled date').value).toBe('2031-06-18')
    fireEvent.keyDown(field('Scheduled date'), { key: 'Escape' })
    expect(exceptionForm().hidden).toBe(true)
    expect(document.activeElement).toBe(exceptionSlot())
  })

  it('stays closed while the list loads, shows as the empty state, and stays open after the first add', async () => {
    let answer!: (rows: VestDateExceptionOut[]) => void
    vi.mocked(fetchVestExceptions)
      .mockReturnValueOnce(new Promise<VestDateExceptionOut[]>((resolve) => { answer = resolve }))
      .mockResolvedValueOnce([JUNE])
    renderPanel()
    expect(exceptionForm().hidden).toBe(true)

    await act(async () => answer([]))
    expect(exceptionForm().hidden).toBe(false)
    expect(screen.queryByRole('button', { name: 'Close the new exception form' })).toBeNull()
    type('Scheduled date', '2031-06-18')
    type('Actual date', '2031-06-17')
    fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
    await screen.findByText('broker moved it')
    // Latched open: the first add does not close the form under the caret.
    expect(exceptionForm().hidden).toBe(false)
    expect(document.activeElement).toBe(field('Scheduled date'))
    expect(screen.getByRole('button', { name: 'Close the new exception form' })).toBeTruthy()
  })

  it('hands the caret to the slot when a delete’s last fallback is the closed form', async () => {
    // The neighbour the delete aimed for is gone after the reload too (another tab's work).
    vi.mocked(fetchVestExceptions).mockResolvedValueOnce([MARCH, DECEMBER]).mockResolvedValueOnce([JUNE])
    renderPanel()
    const remove = await screen.findByRole('button', { name: 'Delete the exception for Mar 19, 2031' })
    remove.focus()
    fireEvent.click(remove)

    await screen.findByText('Deleted the exception for Mar 19, 2031')
    expect(exceptionForm().hidden).toBe(true)
    expect(document.activeElement).toBe(exceptionSlot())
  })

  it('lands a delete that empties the list on Add exception, the form open as the empty state', async () => {
    vi.mocked(fetchVestExceptions).mockResolvedValueOnce([MARCH]).mockResolvedValueOnce([])
    renderPanel()
    const remove = await screen.findByRole('button', { name: 'Delete the exception for Mar 19, 2031' })
    expect(exceptionForm().hidden).toBe(true)
    remove.focus()
    fireEvent.click(remove)

    await screen.findByText('Deleted the exception for Mar 19, 2031')
    expect(exceptionForm().hidden).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add exception' }))
  })
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/components/comp/VestExceptionsPanel.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: FAIL.
- **Updated tests:** :80, :113, :125 and :148 throw `Unable to find an accessible element with the role "button" and name "/^\+ New exception/"`.
- **New tests:**
  - "lists the exceptions first…": `expected false to be true`;
  - "opens from the slot…" and "closes on Close or Escape…": the same `Unable to find …`;
  - "stays closed while the list loads…": `expected false to be true`;
  - "hands the caret to the slot…" and "lands a delete that empties the list…": `expected false to be true` at their first `hidden` assertion.
- **Pass:** :56, :68, :160 and :181.

- [ ] **Step 3: Implement**

In `src/components/comp/VestExceptionsPanel.tsx`:

1. Imports. Insert after `import BusyButton from '../feedback/BusyButton'`:

```tsx
import { FormAddSlot, FormInsetClose } from '../feedback/FormAddSlot'
```

Insert after `import { useDeleteWithUndo } from '../feedback/useDeleteWithUndo'`:

```tsx
import { useFormInset } from '../feedback/useFormInset'
```

Insert after `import { formatDate } from '../../utils/format'`:

```tsx
import { insetFocusAfter } from './insetFocus'
```

`BusyButton` stays imported: the row Delete uses it.

2. The flag. Insert right after `const seqRef = useRef(0)`:

```tsx
  // The list first, the form on demand (2026-12-08 manage tabs redesign spec §1.2, §3.2): the form
  // shows while it is opened for adding, or once the LOADED list is empty — its empty state. This
  // card adds and deletes only, so there is never an edit to show it; in add mode Escape closes it.
  const inset = useFormInset({ formRef, editing: false, empty: list !== null && list.length === 0 })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown, slotRef } = inset
```

`closable` and `close` are not taken: `FormInsetClose` reads them from `inset` itself, and `noUnusedLocals` would refuse an unused name.

3. In `remove`, replace `focusAfter: feedback.focusAfterDelete(exception.id),` with:

```tsx
      focusAfter: insetFocusAfter(feedback.focusAfterDelete(exception.id), formRef, slotRef),
```

4. Replace the whole `<form …>…</form>` element (:200-250) with the code below. Ids, attributes, handlers and box order are unchanged. The label classes, the grid, the head and the foot are new, and `span-2` gives way to `form-field-wide`. There is no fieldset: one group has no legend (spec §1.3), and the title names the boxes. The foot takes every inset's order (spec §1.4): the submit, Close, then `SaveStatus` and `FeedBanner`, which keep their own order.

```tsx
      {/* The slot under the list (2026-12-08 manage tabs redesign spec §3.2); the form after it
          stands in its place while open, its first box taking the caret (the slot's own reveal). */}
      <FormAddSlot inset={inset} label="+ New exception" draftKept={feedback.dirty} />
      <form
        ref={formRef}
        className="form-inset form-inset-raised"
        hidden={!shown}
        onChangeCapture={() => {
          setError(null)
          saveState.clearError()
        }}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {/* Drawn as the card's inset (spec §1.1, §1.3): a title row, then the three boxes straight
            in the grid — one group needs no legend, the title names them — then the foot. */}
        <div className="form-inset-head">
          <h3 className="form-inset-title">New exception</h3>
        </div>
        <div className="form-fields">
          <label className="form-field">
            Scheduled date
            <input
              id="comp-exception-scheduled"
              className="field-input"
              type="date"
              value={form.scheduled_date}
              onChange={(e) => set('scheduled_date')(e.target.value)}
            />
          </label>
          <label className="form-field">
            Actual date
            <input
              id="comp-exception-actual"
              className="field-input"
              type="date"
              value={form.actual_date}
              onChange={(e) => set('actual_date')(e.target.value)}
            />
          </label>
          <label className="form-field form-field-wide">
            Exception note
            <input
              id="comp-exception-note"
              className="field-input"
              // The column's own width (the router's max_length).
              maxLength={200}
              value={form.note}
              onChange={(e) => set('note')(e.target.value)}
            />
          </label>
        </div>
        {/* Every inset's foot order (spec §1.4): the submit, Close in add mode, then the status
            text and any refusal. Each element is today's, unchanged. */}
        <div className="form-inset-foot">
          <SaveButton type="submit" className="button button-primary" state={saveState} inert={busy && saveState.status !== 'saving'}>
            Add exception
          </SaveButton>
          {/* Add mode's Close (spec §1.2): renders only while the inset is closable, and is named
              for the form it shuts — "Close the new exception form". */}
          <FormInsetClose inset={inset} what="new exception" />
          <SaveStatus state={saveState} />
          <FeedBanner error={error} />
        </div>
      </form>
```

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run src/components/comp/VestExceptionsPanel.test.tsx src/pages/CompPage.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: PASS: every test in both files. CompPage's exceptions list is empty, so its form shows as the empty state there, as before.

- [ ] **Step 5: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`, then `npx eslint src/components/comp/VestExceptionsPanel.tsx src/components/comp/VestExceptionsPanel.test.tsx`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/components/comp/VestExceptionsPanel.tsx src/components/comp/VestExceptionsPanel.test.tsx
git commit -F - <<'EOF'
feat(comp-exceptions): the exception form opens on demand under the list, its boxes in one grid

The empty sentence or the list, then "+ New exception", then the form as an inset: titled New
exception, its three boxes straight in the grid (one group needs no legend), the save and Close in
its foot. An empty list shows it open; a delete never leaves the caret on its hidden submit.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Task 8: CompPage.css — the old grid form goes

After T4 and T7, no element carries `comp-form`. A grep for `className="comp-form"` over `src/` finds nothing; the only `comp-form` strings left are comments and `.comp-form-actions`. Its rules are dead. `.comp-form-actions` stays, because the review form uses it.

**Files:**
- Modify: `src/pages/CompPage.css`
- Modify: `src/pages/compPageCss.test.ts`

- [ ] **Step 1: Write the failing test**

Append inside the describe in `src/pages/compPageCss.test.ts`:

```ts

  it('drops the grid form the grant and exception insets replaced, keeping the review form’s rules', () => {
    for (const selector of [
      '.comp-form',
      '.comp-form label',
      '.comp-form .span-2',
      '.comp-form .span-2 .field-input',
      '.comp-form select.field-input',
      '.comp-form .comp-text',
    ]) {
      expect(() => declarationsFor(selector), selector).toThrow()
    }
    // The review form keeps its actions row and its word boxes.
    expect(declarationsFor('.comp-form-actions')).toContain('flex-wrap: wrap;')
    expect(declarationsFor('.comp-review-form .comp-text')).toContain('font-family: inherit;')
  })
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/pages/compPageCss.test.ts --minWorkers=1 --maxWorkers=1`
Expected: FAIL, 1 test: "drops the grid form…" with `expected [Function] to throw an error`, labelled `.comp-form`.

- [ ] **Step 3: Implement**

In `src/pages/CompPage.css`:

1. Delete these five rules and their comments. They sit between `/* ── Form ── … */` and `.comp-form-actions {`. Keep the `/* ── Form ── */` heading and everything from `.comp-form-actions {` on.

```css
.comp-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 0.6rem;
  align-items: end;
  margin-bottom: 0.9rem;
}

.comp-form label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--muted);
}

.comp-form .span-2 {
  grid-column: span 2;
}

/* Free text, not a number: the monospaced right-aligned .field-input is for the figures. */
.comp-form .span-2 .field-input {
  text-align: left;
  font-family: inherit;
}

/* Same reasoning for the grant-kind picker: a list of words wears the form's box, not the
   right-aligned monospace the figures do. */
.comp-form select.field-input {
  text-align: left;
  font-family: inherit;
}

```

2. Replace

```css
.comp-review-form .comp-text,
.comp-form .comp-text {
```
with
```css
.comp-review-form .comp-text {
```

3. Two stale comments. Replace

```css
/* Sixteen columns, thirteen of them numeric: scroll the table, never the page. */
```
with
```css
/* Manage's wide tables — the reviews' column sets, the grants' thirteen columns: scroll the table,
   never the page. */
```

and in the review form's header comment, replace `Labels are the form's small caps, like .comp-form's. */` with `Labels are the form's small caps. */`.

- [ ] **Step 4: Run it to see it pass**

Run: `npx vitest run src/pages/compPageCss.test.ts src/pages/CompPage.test.tsx src/components/comp/CompReviewForm.test.tsx --minWorkers=1 --maxWorkers=1`
Expected: PASS: every test in the three files.

- [ ] **Step 5: Lint**

Run: `npx eslint src/pages/compPageCss.test.ts`
Expected: no output. tsc is unaffected by CSS, but run `npx tsc -p tsconfig.app.json --noEmit` anyway; expect no output.

- [ ] **Step 6: Commit**

```bash
git add src/pages/CompPage.css src/pages/compPageCss.test.ts
git commit -F - <<'EOF'
refactor(comp-page): drop the grid form rules the grant and exception insets replaced

No element carries .comp-form any more: its grid, its uppercase labels and its word-box resets go.
The review form's .comp-form-actions and .comp-text rules stay.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Task 9: The guide — Comp's grant and exception steps start at their slots

The guide's label fence (`guideContent.test.ts:162`) needs every bold label to be a literal substring of the non-test sources. The slots' words are written out where they are used: `label="+ New grant"` in RsuGrantsPanel.tsx (T3) and `label="+ New exception"` in VestExceptionsPanel.tsx (T7). Those are the literals the fence finds. T3's and T7's tests pin the rendered names. The steps use the guide's own verb, "Press".

**Files:**
- Modify: `src/guide/content/pages-income.tsx` (Comp card only: `comp-grant-add` :193-199, `comp-grant-seed` :213, `comp-vest-exception` :251-252)
- Modify: `src/guide/content/routines.tsx` (`review-broker-check` step 2, :438)
- Modify: `src/guide/guideContent.test.ts` (+ one describe after the comp describe, which closes at :325)

- [ ] **Step 1: Write the failing test**

In `src/guide/guideContent.test.ts`, insert right after the closing `})` of `describe('guide content — after a comp review (2026-12-06 spec §9)', …)` (:325), before the `// The input pages redesign (2026-12-08 spec §5)` comment (:327). Placing it here keeps this lane's insert apart from the other lanes' in the shared file.

```ts

// Comp → Manage, the list first (2026-12-08 manage tabs redesign spec §3.2, §5): the grant and
// exception forms open from their "+ New …" slots under their lists, and a seed chip opens the grant
// form itself — no step may still send the reader to a form that is always open.
describe('guide content — Comp → Manage, the list first (2026-12-08 manage tabs spec §3.2)', () => {
  it('opens the grant and exception forms from their slots', () => {
    expect(taskText('comp-grant-add')).toContain('Press **+ New grant**')
    expect(taskText('comp-grant-seed')).toContain('the grant form opens filled in')
    expect(taskText('comp-vest-exception')).toContain('press **+ New exception**')
    expect(taskText('review-broker-check')).toContain('**+ New exception**')
  })
})
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run src/guide/guideContent.test.ts --minWorkers=1 --maxWorkers=1`
Expected: FAIL, 1 test: "opens the grant and exception forms from their slots" with `expected '…' to contain 'Press **+ New grant**'`.

- [ ] **Step 3: Implement**

In `src/guide/content/pages-income.tsx`, Comp card only.

`comp-grant-add`: insert a first step above the Kind step:

```ts
        steps: [
          'Pick the **Kind** — **New hire**, **Focal** or **Special**. It says what the grant is, and sets nothing.',
```
becomes
```ts
        steps: [
          'Press **+ New grant** under the table — with no grants yet, the form is already open.',
          'Pick the **Kind** — **New hire**, **Focal** or **Special**. It says what the grant is, and sets nothing.',
```

`comp-grant-seed`, step 2:

```ts
          'Press it — the form fills, linked to the review, and nothing is saved. Check the boxes, then press **Add grant**.',
```
becomes
```ts
          'Press it — the grant form opens filled in, linked to the review, and nothing is saved. Check the boxes, then press **Add grant**.',
```

`comp-vest-exception`, steps 1 and 2 (step 3 and the watch lines are unchanged):

```ts
          'When your broker shows a real vest date that differs from the dashboard’s, fill **Scheduled date** and **Actual date**.',
          'Add an **Exception note** if it helps, then press **Add exception** — every grant’s vest that day moves.',
```
becomes
```ts
          'When your broker shows a real vest date that differs from the dashboard’s, press **+ New exception** — with none recorded yet, the form is already open.',
          'Fill **Scheduled date** and **Actual date**, add an **Exception note** if it helps, then press **Add exception** — every grant’s vest that day moves.',
```

In `src/guide/content/routines.tsx`, `review-broker-check`, step 2:

```ts
          'If a real date differs from the dashboard’s, add it under **Vest-date exceptions**.',
```
becomes
```ts
          'If a real date differs from the dashboard’s, add it under **Vest-date exceptions** — press **+ New exception** when its form is closed.',
```

The apostrophes are the typographic `’` the guide files already use. The new steps measure 85, 129, 152, 149 and 135 characters, all ≤ 160. `comp-grant-edit-delete` and `comp-award-id` stay as they are: a row's Edit still opens the form, as they say.

- [ ] **Step 4: Run it to see it pass**

Run: `npx vitest run src/guide/guideContent.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS: every test in the file, including:
- the label fence: `+ New grant` and `+ New exception` are in source;
- the Where fence;
- the 160-character rule;
- the comp pins: `**Add exception**`, `**Vest-date exceptions**`, `**Award ID**` and the grid sentences remain.

- [ ] **Step 5: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`, then `npx eslint src/guide/content/pages-income.tsx src/guide/content/routines.tsx src/guide/guideContent.test.ts`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/guide/content/pages-income.tsx src/guide/content/routines.tsx src/guide/guideContent.test.ts
git commit -F - <<'EOF'
docs(guide): Comp's grant and exception steps start at "+ New grant" and "+ New exception"

Adding a grant or a vest-date exception now begins at the slot under its list (the form is already
open while the list is empty); a seed chip opens the grant form filled in.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Lane verification (after T9)

- [ ] **Run every file this lane touched, and the pins around it:**

```bash
npx vitest run src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts src/components/comp/CompReviewsPanel.test.tsx src/components/comp/CompReviewForm.test.tsx src/components/comp/ReviewFollowUps.test.tsx src/components/comp/VestExceptionsPanel.test.tsx src/components/comp/insetFocus.test.ts src/guide/guideContent.test.ts src/components/formGrammar.test.ts src/components/feedback/formInset.test.tsx src/components/skeletonMetrics.test.ts src/components/PageSkeleton.test.tsx src/theme/motion.test.ts src/focusCss.test.ts src/components/feedback/feedbackCss.test.ts --minWorkers=1 --maxWorkers=1
```
Expected: PASS: every test.

- [ ] **Types and lint over the lane:**

```bash
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/comp/CompReviewsPanel.tsx src/components/comp/CompReviewsPanel.test.tsx src/components/comp/RsuGrantsPanel.tsx src/components/comp/VestExceptionsPanel.tsx src/components/comp/VestExceptionsPanel.test.tsx src/components/comp/insetFocus.ts src/components/comp/insetFocus.test.ts src/pages/CompPage.test.tsx src/pages/compPageCss.test.ts src/guide/content/pages-income.tsx src/guide/content/routines.tsx src/guide/guideContent.test.ts
```
Expected: no output from either.

- [ ] **Confirm nothing outside the lane moved:**
  - `git diff --stat $(git merge-base HEAD feat/manage-redesign) -- src/components/feedback src/components/panels.css src/components/formGrammar.test.ts src/components/skeletonMetrics.ts src/components/skeletonMetrics.test.ts src/components/PageSkeleton.test.tsx src/pages/CompPage.tsx src/components/comp/CompReviewForm.tsx` prints nothing.
  - `git grep -n 'className="comp-form"' -- src` prints nothing.
  - `git grep -n 'thing=' -- src/components/comp` prints nothing: the slots take `label`, not the old `thing`.

---

## Skeleton dependency (for the controller; the lane does not touch it)

Both Manage placeholders now overstate their cards:
- **`FEED_SKELETON.compEvents` = 334** (`src/components/skeletonMetrics.ts:78-83`) counts "a four-line hint 64". The reviews rules line is one line now, so the card is about 46px shorter.
- **`FEED_SKELETON.compGrants` = 604** (`:84-87`) counts "the hint, the two-row add form, Add grant". With grants listed, the form is closed: the card loses the form and gains a one- or two-line rules line plus the slot row. It is several hundred pixels shorter.

Both numbers and their pins (`skeletonMetrics.test.ts:37`, `PageSkeleton.test.tsx:112-114`) stay as they are; the controller re-measures them on production data (spec §3.2). The `FORM_ROW` comment at `skeletonMetrics.ts:10` ("one .comp-form cell") names a rule T8 deletes. It is left for the controller, with the numbers.

---

## Layout risks (for the controller's screenshots at 1440 / 1280 / 1024, dark and light)

1. **Grants rules line:** about 120 characters under the page's 78ch cap (`.comp-page .drill-hint` outranks the grammar's 110ch), so it runs two lines. The spec allows two.
2. **Long InfoHint bubbles.** The reviews hint grows to 505 characters and the grants hint to 469. In the 280px bubble that is roughly 12–14 lines, while `InfoHint` places its bubble on a 5-line estimate (`BUBBLE_EST_H_PX` 96). Near the viewport's top or bottom it may open the wrong way, run off-screen or sit under the sticky scope row.
3. **Inset grid.** At 1440 the card's content box (about 1110px) less the raised inset's padding gives about 1076px, which fits 5 columns of 11rem (6 would need about 1128px).
   - Grant and Terms (4 boxes each) leave one empty track.
   - Vesting holds 3 boxes, or 5 with Custom, exactly one row.
   - Records puts Award ID alone, then Grant notes full width.
   - At 1280 expect 4 columns: Custom's Vesting group wraps. At 1024 expect 3.
   - Check that "Grant focal year", "Price at grant" and "Vest rounding" stay on one line at 11rem.
4. **The pinned actions' shadow** is drawn on a `display: flex` `td` (Open question 9), so its box may stop short of a tall row's full height: a grant row with badges and a warning line, or a review with a wrapped note. The shadow and the opaque background could then leave gaps where scrolled content shows through. Also, `--shadow` is `20 30 50 / 0.14` in the light theme, which may be too faint to read as a cue.
5. **Review notes:** `min-width` and `max-width` on a `td` are undefined in CSS 2.1. If Edge ignores `min-width: 12rem`, the All set can squeeze Notes to its longest word. A long note now makes its row taller, which the 334 placeholder does not know.
6. **Exceptions card:**
   - With no rows, the centred empty sentence (1.5rem block padding) sits above an open raised inset.
   - With rows, the two date boxes take one track each and the note runs full width below, leaving a wide empty band right of the dates.
   - The h3 "New exception" adds a title row the old form lacked. With no legend, the boxes' labels sit 0.75rem under the title (`.form-inset-head`'s margin). Check that the title reads as their caption and not as a stray heading.
7. **Foot order and wrapping (spec §1.4):** the buttons come first, then the status text, then any refusal, which takes a full line under them (`flex-basis: 100%`).
   - Cancel no longer drops under a refusal, as it does today.
   - The status text ("Unsaved changes", "Saved ✓", a save's failure sentence) now sits after Cancel or Close rather than right beside the submit. Check that it still reads as the save's.
8. **Head row:** long mode words (the edited grant's label) wrap under "Edit grant" (`flex-wrap`).
9. **Feed placeholders** (334 / 604) overstate both cards until re-measured, so the Manage crossfade jumps when the feeds land.
10. **Opening the inset under a long grants table** scrolls the page to the form (`revealEditor`, nearest). It is not a defect, but it is a new motion where the form used to be above the table.
11. **Fonts in the insets (intended, by the grammar):** Grant date, First vest and both exception dates now take the UI font, start-aligned (`.form-inset input.field-input:not([inputmode])`). Today they wear the figures' right-aligned monospace; this is spec line 30's "date boxes take the figures' … monospace" fix. Label, Award ID, both note boxes and the three pickers already read in the UI font, now through the grammar instead of the deleted `.comp-form` rules. Shares, focal year, vest rounding and the AmountInputs keep the monospace. All boxes are one height (2.2rem). Check that a date box's picker icon still fits at 11rem.

---

## Self-review against the spec

**Spec coverage:**

- **§1.1, a manage card top to bottom:**
  - Card head unchanged: the InfoHint is only appended, so its name is the same. T1, T2.
  - Rules line on `.drill-hint.form-rules`, with the page's margin restored: T1, T2.
  - List unchanged in content and order: no list code touched.
  - "+ New grant" / "+ New exception" slot under the list, with "· draft kept", its words written out as `label=` so the guide's fence finds them: T3, T7.
  - The inset in the slot's place, `.form-inset.form-inset-raised`, with head, groups and foot: T3, T4, T7.
- **§1.2, `useFormInset`:**
  - Wiring: `editing` (grants: `editingId !== null`; exceptions: `false`, as it has no edit mode). `empty` holds only once loaded: grants render only after the feed lands; exceptions use `list !== null && list.length === 0`. `initiallyOpen` is not used, since neither view mounts open.
  - Slot `onOpen` focus target: grants → `#grant-label` through Edit's own `feedback.reveal`. Exceptions → the default `revealEditor`, whose first field is `#comp-exception-scheduled`. T3, T7.
  - Edit shows the inset and ends back in add-mode state: T3.
  - Empty list latches open: T3, T7.
  - Close is the foundation's `FormInsetClose`, which renders only while `closable`. The tests query it by its full name, "Close the new grant form" or "Close the new exception form", and check that its face reads "Close": T3, T4, T7.
  - Escape in add mode: T3, T7.
  - Focus never falls with the inset. The hook's guard covers an edit that ends; this lane adds no page code for it. T3 pins both edit-ending paths: an edit whose row went away ends on the slot, and an edit's save keeps the caret on the row's Edit, never `<body>`, until the saved row flashes.
  - Delete fallback, closed inset → slot; emptied list → today's submit, now on screen: T5, T7. See Open question 2.
  - The hooks lint: each panel destructures the inset before render-time reads and passes `inset` whole to `FormAddSlot` and `FormInsetClose`: T3, T7.
- **§0's problem statement (line 30) for this view:**
  - "a 13-field form always open above its 13-column table": T3;
  - "labels at uneven heights, and date boxes in the figures' right-aligned monospace": T4 and T7 give every label `.form-field` (label over box, tops aligned) and leave `.comp-form`. The grammar's one-height and UI-font rules then apply, and T8 deletes the old bottom-aligned grid.
- **§1.3, grouped fields:**
  - Four groups in DOM order (Grant / Terms / Vesting / Records), with Cliff % and Step % inside Vesting, and Grant notes wide: T4.
  - Exceptions have one group, so no fieldset or legend (spec §1.3). The three boxes sit straight in `.form-fields`, and the title "New exception" names them: T7.
  - Legends are unique on the page. The review form's are Statement, Base salary, Equity, Grants, Statement totals, Share units and Grant n.
  - The page's uppercase-label and control rules no longer reach the insets (T4, T7: the class is dropped) and are deleted (T8).
- **§1.4, the foot:** today's submit, status and Cancel move otherwise unchanged. The submit stays inside the `<form>` and keeps its quiet style, and `FormInsetClose` joins in add mode. The order is every inset's: the submit, Cancel (edit), Close (add), then the status text; T4 and T7 pin it with `expectInDocumentOrder`. No `.form-actions`. T4, T7.
- **§1.5, the rules lines:**
  - Grants: the spec's exact text. Reviews: the spec's exact text.
  - Every other sentence goes verbatim to the end of each InfoHint, so the names are unchanged and every sentence stays reachable.
  - No test pinned either paragraph (grep). T1, T2.
- **§1.6, entry points:** the seed chips open the grant inset first (T3; pinned by :861). The review form's "Add grant to this review" and its failed-check fixes focus the review form's own grant rows, never the grant card (Open question 1). The Vesting door only switches the view, and with no grants the inset is open anyway.
- **§3.2, this view:**
  - Reviews rules line only: T1.
  - Grants order and groups: T3, T4.
  - Scroll-edge cue: T6.
  - "Add grant to this review" and seed chips: T3 and Open question 1.
  - Exceptions: T7.
  - Fixes, the stale "schedule below": T2.
  - Fixes, review notes wrap: T1.
  - Skeleton: noted for the controller.
- **§4, TDD per lane:**
  - slot opens and closes (T3, T7);
  - Edit opens, then closes (T3);
  - empty list opens (T3, T7);
  - entry points land (T3: :861);
  - focus never reaches `<body>` (T3's two edit-ending tests, T5, T7);
  - every typing test opens and asserts open (T3, T7);
  - CSS pins (T1, T4, T6, T8).
- **§5, the guide:** the steps gain their slots, the fence holds, and only Comp's steps change. T9.

**Placeholder scan:** every code step shows its code. T3's form move is a cut-and-paste of a named, bounded block plus exact edits, and T4 then gives the whole form. No step says "similar to", and none uses TBD or TODO.

**Type consistency:**
- `insetFocusAfter(next, formRef, slotRef)`: one signature, defined in T5, used the same way in T5 and T7. `editorRef`/`formRef` are `RefObject<HTMLFormElement | null>` and `slotRef` is `RefObject<HTMLButtonElement | null>`, both assignable to its `RefObject<HTMLElement | null>` parameters.
- Destructured names are consistent across tasks. In RsuGrantsPanel, T3 takes `shown` and `openInset` and T5 adds `slotRef`; T6 inserts after that line. In VestExceptionsPanel, T7 takes `shown` and `slotRef`. Neither panel takes `closable` or `close`, because `FormInsetClose` reads them from `inset`.
- Foundation props: `FormAddSlot` takes `inset`, `label`, `draftKept` and `onOpen`; `FormInsetClose` takes `inset` and `what`. Both match `FormAddSlot.tsx` at 0c4321e3.
- Test helpers: `grantsCard`, `grantForm`, `grantSlot` and `openGrantForm` (T2, T3) are used unchanged in T4–T6. `exceptionForm`, `exceptionSlot` and `openExceptionForm` belong to T7.
- `GRANTS_HINT` and `REVIEWS_HINT` exist in both source and test as separate literals. This is the house rule that tests pin words.

**Hard rules:**
- **Data, API calls, payloads, handlers, validation and figures:** untouched. The code changes are JSX wrappers and classes, the `hidden` attribute, the hook's wiring, one `openInset()` call at the top of `prefill` (spec §1.6), and the `focusAfter` wrapper. The wrapper changes a focus destination only where the old one was a hidden button.
- **Ids, `name`s and the fields' DOM order:** unchanged. T4's "keeps every box, its id and its place…" and T7's id-order check guard them.
- **The foot's order:** only `SaveStatus` and `FeedBanner` move, after the buttons (spec §1.4). They are status text, not fields, and take no focus, so the tab order (submit, then Cancel or Close) is today's. Their live regions announce wherever they sit.
- **Accessible names of existing controls:** unchanged. Both InfoHints keep their names, because the moved sentences are appended after the four words the name is read from. The slot and Close are new controls.
- **Focus:** every existing move still lands (the reveal and save-return tests, including :992, :343 and the exceptions :80). No path leaves focus on `<body>`: T3's two edit-ending tests, T5 and T7.
- **Help and rules:** every sentence of both paragraphs stays reachable, in the rules line or the hint. T1 and T2 pin the hint text whole.

---

## Open questions

The foundation revision 0c4321e3 settled three questions an earlier draft of this plan raised, and 3143661b fixed the foot's order (planned in T4 and T7). The plan now follows both:
- the guide fence could not see a composed "+ New {thing}": the slot's `label` is now written out;
- a bare "Close" could not say which form it shuts: `FormInsetClose` names it;
- an ended edit could strand the caret in a hidden form: the hook's guard now catches it, so the page-level layout effect this plan once had is gone.

1. **Spec conflict (§1.6, §3.2): "Add grant to this review" and the failed-check fixes.** Both live inside the comp review create form (`CompReviewForm.tsx`):
   - "Add grant to this review" is `addRow` → `revealEditor(form, '#comp-review-grant-label-N')` (:648, button at :725-731).
   - The check fixes are `revealEditor(form, '#' + problem.field)` (:314, :688), with fields such as `comp-review-grant-label-0`, plus `#comp-review-checks` (:709).

   They focus the review form's own grant rows, which are on screen while that form is open. Nothing outside `RsuGrantsPanel` focuses an RSU-grant-card field (grep for `grant-label`, `grant-shares`, `comp-grant-` and the rest). Opening the grant inset from them would add a second open form and change no landing. The plan leaves them exactly as they are. The seed chips, the only real entry into the grant form, open it first.
2. **Spec conflict (§1.2): deleting the last row.** The spec says the caret should land "on the form's first field once the list is empty". Today's fallback (`useRecordFeedback.focusAfterDelete`) lands on the form's submit. The empty list now shows the inset, so the submit is visible, and the plan keeps that destination. If the first field is wanted, it is a one-line change in `insetFocusAfter`.
3. **Hoisting `insetFocusAfter` into the foundation.** The helper (`src/components/comp/insetFocus.ts`) is lane-local but generic. Paycheck, Cards and Settings delete through the same `focusAfterDelete` fallback to a submit that a closed inset hides. The 0c4321e3 guard does not cover it: such a delete never takes the inset from shown to hidden. After the lanes merge, the controller may want the wrapper in `useFormInset`, for example as an `inset.focusAfter(next)`.
4. **The hook's guard in a real browser.** T3's "never strands the caret…" test pins the guard in jsdom, where a hidden button keeps focus. In a browser, the guard depends on its layout effect running before the browser's focus fix-up drops the hidden submit's focus. If the fix-up runs first, focus is already on `<body>`, which the guard also accepts. Either way the slot takes the caret. The controller's keyboard check: Edit a grant, delete that grant in another tab, reload by recording or deleting a review here, then press Cancel. The caret should be on "+ New grant".
5. **Grammar gaps.** The plan works around them with page rules that other lanes will likely need too:
   - `.form-inset-foot` sets no rule for an `.error-banner` (a full line, margin 0) or for `white-space: nowrap` on its buttons. Comp mirrors `.comp-form-actions` with `.comp-page .form-inset-foot …` (T4).
   - panels.css masks are suppressed on any table with `.row-actions`, so `useScrollEdges` alone draws no cue on such a table. Comp adds a shadow on the pinned column under `.comp-scroll[data-scroll-more~="right"]` (T6). Paycheck's "scroll-edge fade" has the same problem.
6. **Hash URLs to form ids.** `/comp#grant-label` and the like no longer land while the inset is closed: LocalSections skips a target inside `[hidden]` and its observer ignores attribute changes. No in-app link carries such a hash (grep), and §1.6 accepts "one click short".
7. **The exceptions form stays unnamed**, as today. Naming it after its new "New exception" title would add a `form` landmark, an accessibility change no rule asks for. Say if it is wanted.
8. **The seed-chip paragraph and chips** stay where they are, between the rules line and the table, verbatim. The spec's order (rules → table → slot → inset) does not place them.
9. **Comp's `td.row-actions` is `display: flex`** (`.comp-page .row-actions`, CompPage.css:75-78). It is the same quirk the Cards spec fixes with an inner div (56081b94). It is not among Comp's listed fixes, so it is untouched. See Layout risks 4.
10. **Stale `.comp-form` mentions outside this lane:** `skeletonMetrics.ts:10` (the controller's re-measure), `creditcards/roster.css:28` (the Cards lane) and `panels.css:1674` (the foundation). All are comments only.
11. **Shared files.**
    - `guideContent.test.ts`: all four lanes add pins. This lane's block sits right after the comp describe.
    - `pages-income.tsx`: the Paycheck lane edits the same file. This lane touches only the `page-comp` card's tasks.
    - `routines.tsx`: one Comp step only.

    Expect trivial merges.
