# Paycheck → Profiles: the list first, the form on demand — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Paycheck page's Profiles card the manage-card pattern of the 2026-12-08 manage tabs redesign (spec §3.1): the rules line, then the history table, then a "+ New profile" slot, then the profile form as a grouped `.form-inset` that is closed until something opens it. Every figure, payload, id, `name`, field order and focus landing stays as it is.

**Architecture:** `ProfilesPanel` (in `src/pages/PaycheckPage.tsx`) owns the form's state. It calls the shared `useFormInset` beside `editingId`, and renders the shared `FormAddSlot` and `FormInsetClose` from foundation commit 0c4321e3, which this lane does not change.
- The existing `<form>` never unmounts. Closed means `hidden={!shown}`, and the grammar's `.form-inset[hidden]` beats the page's own display rules.
- Inside the form come a title row, five titled `fieldset.form-group`s in today's field order, the split disclosure, Notes, and the grammar's foot.
- The page CSS that laid the form out as a grid of upper-case labels goes.
- The history scroller gets a fade on its right edge, under the pinned actions.

**Tech Stack:** React 19, TypeScript 5.9 (strict), Vite, Vitest 3, React Testing Library 16 in jsdom, plain CSS with tokens, and eslint-plugin-react-hooks 7.
- There is no jest-dom. Visibility is the `.hidden` property; focus is `document.activeElement`.

---

## Working rules

- **Repository.** The foundation is on branch `feat/manage-redesign`, head `0c4321e3`, in `C:/Users/edyli/personal-finance-dashboard/.worktrees/manage-redesign`.
  - Work in the lane worktree the controller gives you, branched from `0c4321e3` or later.
  - Every path below is relative to that worktree's root.
- **Line numbers** are from `0c4321e3`. `src/pages/PaycheckPage.tsx`, its test, its CSS and the guide files are byte-identical there to `22be7e4a`.
  - Every edit also quotes the text it anchors on.
  - Once earlier edits have moved lines, trust the quoted text over the number.
- **Commands.** The shell is Git Bash on Windows, and the machine is short of memory.
  - Tests: `npx vitest run <files> --minWorkers=1 --maxWorkers=1`. Never run the whole suite.
  - Types: `npx tsc -p tsconfig.app.json --noEmit`. Never run `tsc -b`.
  - Lint: `npx eslint <files>`.
- **Do not edit the foundation:**
  - `src/components/feedback/useFormInset.ts`;
  - `src/components/feedback/FormAddSlot.tsx`, which also exports `FormInsetClose`;
  - `src/components/feedback/formInset.test.tsx`;
  - the grammar at the end of `src/components/panels.css`, pinned by `src/components/formGrammar.test.ts`.
  If something there seems to need a change, report it to the controller instead.
- **The user's hard rules:**
  - Changes are cosmetic only.
  - No change to stored data, API calls, payloads, handler logic, validation, ids, `name`s, the accessible names of existing controls, list order, the DOM order of the form's fields, or any figure.
  - Every existing focus move still lands, and no path leaves focus on `<body>`.
  - Every sentence of help or rules stays reachable.
- **Fixtures.** Use the test file's own invented rows: `profile2025`, `profile2026`, `PROFILES`, `LEGACY`, and the people "Me" and "Sam". Never copy a figure or a name from production.
- **Commits.** One per task: a conventional message, a short body, and the trailer line `Co-Authored-By: Claude <noreply@anthropic.com>`. Stage only the files the task names.
- **Expected outputs.** Every "Expected" below was observed on a scratch copy of `0c4321e3` carrying exactly this plan's code. The counts are vitest's `Tests` line.

## How the pieces behave (read once)

- **`useFormInset({ formRef, editing, empty, initiallyOpen, busy })`** returns `{ shown, closable, busy, open, close, slotRef, formRef }`.
  - Since `ba97141f`, the optional `busy` holds the inset while a save runs: `FormInsetClose` goes quiet (since `63fc02fc` a BusyButton with `inert={busy}`: `aria-disabled`, the press swallowed, never native `disabled`), and the hook's add-mode Escape does nothing. This lane passes the form's own `saveState.status === 'saving'` (Controller decisions, below).
  - Its state starts as `useState(initiallyOpen || empty)`. An empty list latches it open.
  - `shown = opened || editing || empty`, and `closable = shown && !editing && !empty`.
  - `open()` and `close()` commit through `flushSync`. `close()` then focuses the slot.
  - It binds Escape to `close` while `closable`, through `useEscapeCancel(formRef, …)`.
  - Since `0c4321e3`, a layout effect moves focus to the slot, with `preventScroll`, when the inset goes from shown to hidden while focus is inside the form or already on `<body>`. A page that has already moved focus out of the form is left alone. So the page adds no "keep the form up" logic of its own.
- **`FormAddSlot({ inset, label, draftKept, onOpen })`** renders `div.form-add-row[hidden=shown] > button.button.form-add`, which reads `{label}`, plus " · draft kept" when `draftKept`.
  - A press runs `open()`, then `onOpen`, or `revealEditor(form)` when there is no `onOpen`.
  - The page writes the label out in full (`label="+ New profile"`), so the guide's label fence finds it in the source.
- **`FormInsetClose({ inset, what })`** renders only while `closable`. It shows the word "Close", its accessible name is `Close the ${what} form`, and it calls `close`.
- **The queries:**
  - Role queries skip `hidden` subtrees; label and text queries do not.
  - jsdom focuses an element inside a hidden subtree, which a browser refuses to do. jsdom also ignores `inert`.
  - Hence the rule: a test that types into the form opens it first, and asserts `form.hidden === false`.
- **`vi.clearAllMocks()` keeps `mockResolvedValueOnce` queues.** A test that fails before it consumes its queued values hands them to the tests after it.
  - That is why the red runs below show failures in tests this lane never touches.
  - They pass again, unchanged, once the implementation lands.
- **`ProfilesPanel` remounts** on a person switch, on the two-person load and on an Apply. Its key is `` `${profilesKey}:${seedForPanel?.nonce ?? 0}` `` (PaycheckPage.tsx:1685).
  - Each mount starts the inset afresh: closed, unless the list is empty or the mount carries an Apply seed (`initialForm`).
  - The panel renders only inside `<Feed data={profiles}>` once the list has loaded, so `profiles.length === 0` already means "loaded and empty", which is the hook's `empty`.
- **`useRecordFeedback`** (`src/components/portfolio/useRecordFeedback.ts`):
  - `reveal(selector)` focuses in a microtask, after React's discrete-event flush.
  - `focusRow(id)` focuses the row's `[data-edit]`, or the form's submit when the row is gone.
  - `focusAfterDelete(id)` reads the neighbour at call time and returns a closure that gives the neighbour's `[data-delete]`, or the form's submit when there is none.
- **`useDeleteWithUndo`** evaluates `focusAfter` after `onDeleted` and its commit, and only when the caret is lost (null, `<body>` or disconnected).

## Decisions this plan makes inside the spec

1. **Groups (spec §3.1).**
   - "Pay": Effective date, Annual salary, Pay periods per year.
   - "Contributions": Traditional, Roth and After-tax 401(k) %, and ESPP %.
   - "Withholding & benefits": Withholding %, Dental & vision, HSA, HSA coverage.
   - Then the two existing fieldsets, as groups that keep their legends: "Employer 401(k) match" and "Employer HSA contribution".
   - Then the "Withholding split (optional)" disclosure, then Notes.
   - One `pctBox` helper renders the five percent boxes. Contributions takes `PCT_FIELDS` without `withholding_pct`, and Withholding & benefits takes `withholding_pct`, so `PCT_FIELDS`' order stays the DOM order. A test pins all 21 boxes in order.
   - No other legend or group on the page uses the three new titles (grep of PaycheckPage.tsx and `src/components/paycheck/`).
2. **The title row.** It is `h3.form-inset-title`, one level under the card's `h2.eyebrow`, reading "New profile" or "Edit profile".
   - The mode words: in add mode, "starts as a copy of the latest profile" when there is a profile to copy (`latest`). On an Apply mount, "starts from the changes you tried", until the form is next refilled from a row (an Edit, its end, or a save's reseed). In edit mode, "effective <date>" of the stored row (for example "effective Jan 1, 2025").
   - The mode words are left out when there is no profile to copy (and no Apply seed), or when the edited row is not in the list.
3. **Notes under a box.** The ESPP advisory and the HSA count's caveat stay outside their labels, so the boxes' accessible names do not change.
   - Shape: `div.form-field > label.form-field + span.form-field-note`.
   - They are the grammar's `.form-field-note` now, instead of `.paycheck-field-note` inside `.paycheck-count-field`.
4. **The policy sentences.** `matchWords`, `employerHsaWords` and `WITHHOLDING_SPLIT_HINT` keep `paycheck-match-words` and gain `form-field-note`.
   - Each sits under its group's grid. The split's hint stays inside the disclosure, after its two boxes.
5. **The split disclosure.** Its props do not change (`key`, `summary`, `className`, `defaultOpen`).
   - Its body becomes a `.form-fields` grid.
   - Inside this inset its summary reads in sentence case, like the group titles. This is a page rule over `disclosure.css`'s eyebrow look.
6. **Notes.** It becomes `label.form-field.paycheck-notes`, outside every grid, so it runs the inset's full width.
   - The grammar sets its input in the UI font, so the page's `.span-2 .field-input` override goes.
7. **The foot.** It is `div.paycheck-form-actions.form-inset-foot`.
   - Its order, decided for all lanes: the submit; Cancel (in edit mode); `FormInsetClose` (in add mode); then `SaveStatus` and `FeedBanner`.
   - The page keeps `.paycheck-form-actions .button { white-space: nowrap }`, and `.paycheck-form-actions .error-banner { flex-basis: 100%; margin: 0 }`, so a failed save's message takes its own line under the buttons.
8. **The rules line.** It is the two existing sentences, plus `form-rules` (spec §1.5: "they already fit").
   - The rule `.paycheck-page .drill-hint` (0,2,0) would outrank `.form-rules` (0,1,0) and keep 78ch, so it becomes `.paycheck-page .drill-hint:not(.form-rules)`.
   - `.form-rules { margin: 0 }` drops `.drill-hint`'s 0.5rem bottom margin, so `.paycheck-page .form-rules { margin-bottom: 0.5rem }` gives the table its gap back.
9. **The form's place.** It sits under the slot. `.paycheck-form { margin-top: 0.6rem }` replaces the old grid rule, and its `margin-bottom: 0.9rem` goes with it.
10. **The fade.** panels.css masks a scroller's hidden edge only on the sides no pinned column holds, and Paycheck pins both sides. So the pinned cells draw a 1.75rem gradient into their own surface, while `data-scroll-more` contains `right`.
    - `useScrollEdges` already sets `data-scroll-more`.
    - The surface is `--surface`, or `--surface-2` on the row being edited.
    - The gradient stops clear of the column's 1px hairline.
11. **The delete fallback (Task 2).** It wraps the existing `feedback.focusAfterDelete` closure, which is still read at call time. When that closure's target lies inside the closed form, the slot takes the caret instead.
12. **The slot's `onOpen`** is `feedback.reveal('#paycheck-effective-date')`: the same helper and the same box an Edit uses (spec §1.2).

## Focus paths, before and after

| Path | Today | After this lane |
|---|---|---|
| "+ New profile" (new) | — | `open()` (flushSync), then `feedback.reveal('#paycheck-effective-date')`: the date (Task 1) |
| Edit | `feedback.reveal` → the date | Unchanged. `editing` shows the inset before the reveal's microtask runs |
| Cancel or Escape on an edit | `focusRow` → the row's Edit | Unchanged. The inset closes, unless it was open for adding before the Edit |
| Cancel when the row being edited has left the list | `focusRow` falls back to the form's submit | The submit hides with the inset, and the hook moves the caret to the slot (foundation). Test: Task 1 |
| Saving an edit | `focusRow` → the row's Edit; after the reload, the saved row's Edit | Unchanged, and the form closes. If a browser refuses the Edit while it is `inert` (busy), the caret stays on Save, and the hook moves it to the slot. Test: Task 1 |
| Saving an add | the date, then the new row's Edit after the reload | Unchanged. The inset stays open (opened, or latched by an empty list) |
| Close or Escape in add mode (new) | — | `close()` → the slot, which reads "+ New profile · draft kept" when the form is dirty (Task 1) |
| Delete with a neighbour | the neighbour's Delete | Unchanged |
| Delete with no neighbour, rows still there after the reload | the form's submit | The slot (Task 2), because the closed form hides the submit |
| Delete of the last row | the form's submit | Unchanged. The emptied list shows the form before the focus runs (Task 1 test) |
| Apply mount | the seeded-mount effect focuses the date | Unchanged. `initiallyOpen` shows the form on its first render (Task 1 test) |
| Validation error | `focusNamedError` → the named box | Unchanged. The submit lives inside the open form |

## File map

| File | Task | What changes |
|---|---|---|
| `src/pages/PaycheckPage.tsx` | 1 | Imports `FormAddSlot`, `FormInsetClose` and `useFormInset`. Adds `useFormInset` beside `editingId`. Moves the history block above the form. Adds the slot. Gives the form `hidden={!shown}` and the inset classes. Puts `FormInsetClose` after Cancel |
| | 2 | `remove`'s `focusAfter` hands the caret to the slot when its fallback lies in the closed form |
| | 3 | Adds `pctBox` and `mode`. Gives the rules line `form-rules`. Rewrites the form's insides: title row, five groups, split, Notes, foot (submit, Cancel, Close, status) |
| | 4 | The "twelve columns" comment becomes "fifteen" |
| `src/pages/PaycheckPage.css` | 3 | Scopes the hint rule off the rules line. Adds the rules-line margin. Removes the form's grid, label, select, match, split, count, note and actions-layout rules. Adds four more spacing rules and the split summary's sentence case |
| | 4 | Adds the right-edge fade on the pinned cells. Corrects the column-count comment |
| `src/pages/PaycheckPage.test.tsx` | 1 | Adds helpers. 43 existing tests open the form first. Adds the new describe (11 tests) |
| | 2 | Adds one test |
| | 3 | Changes the ESPP note's pin. Adds five tests |
| `src/pages/paycheckCss.test.ts` (new) | 3 | Four pins |
| | 4 | Two more pins |
| `src/guide/content/pages-income.tsx` | 5 | The five Paycheck steps only (lines 22, 24, 36, 85, 96). The Comp and ESPP steps belong to another lane |
| `src/guide/content/reference.tsx` | 5 | The sandboxes card's Paycheck sentence (lines 234–236) |
| `src/guide/guideContent.test.ts` | 5 | One describe (3 tests) |

Left alone:
- the foundation files above;
- `src/components/portfolio/useRecordFeedback.ts` and `src/components/feedback/useDeleteWithUndo.ts`;
- `TryItPanel`;
- the Comp and ESPP guide steps;
- the stale `.paycheck-count-field` mentions in `EsppPage.css:76` and `EsppPage.tsx:504` (see Open questions).

---

### Task 1: The history first, "+ New profile", and the form as an inset on demand

**Files:**
- Modify: `src/pages/PaycheckPage.tsx`:
  - the imports after :5;
  - the hook after :546;
  - move :1018–1137 above :834;
  - the form's opening tag at :834–839;
  - the actions at :1007–1016.
- Test: `src/pages/PaycheckPage.test.tsx`:
  - the helpers after :304;
  - the 43 existing tests in Step 1;
  - a new describe between :1371 and :1373.

- [ ] **Step 1: Open the form first in the 43 existing tests that use it**

Do this step first: Step 2's helpers sit above all of these tests and would shift their line numbers.

A closed form stays in the DOM, so label queries still find its boxes, but role queries and real users do not. Each test below either types into the form, presses or finds **Add profile** by role, or reads boxes and notes that must be on screen.
- Apply the edits from the bottom of the file upward, so the line numbers (at `0c4321e3`) stay true.
- "Anchor" is the line inside that test that the edit attaches to.
- `openNewProfile` and `profileForm` come from Step 2.

| # | Test line | Describe (`PaycheckPage — …`) | Test | Anchor (line: text) | Edit | Why it needs the open form |
|---|---|---|---|---|---|---|
| 1 | 325 | (top level) | focuses a newly created profile after its list reloads | 328: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 2 | 364 | (top level) | keeps profile validation beside Save and focuses its named field | 366: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 3 | 577 | the waterfall | points at the form when there are no profiles at all | 589: `expect(field('Annual salary').value).toBe('')` | before it, insert `expect(profileForm().hidden).toBe(false)` | reads its boxes or notes (would pass on a hidden form) |
| 4 | 640 | the profile form | prefills the new-profile form from the latest profile, percents in percent form | 642: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 5 | 668 | the profile form | posts the full profile with every percent shifted, never divided | 670: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 6 | 800 | the profile form | requires the three NOT NULL columns before spending a request | 802: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | presses or finds **Add profile** by role |
| 7 | 812 | the profile form | answers a zero pay-period count in the server’s own sentence | 814: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 8 | 827 | the profile form | bounds a percent in the box’s own vocabulary, not the stored fraction’s | 829: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 9 | 848 | the profile form | holds the ESPP box to the plan's 1–25%, in the server's words (2026-12-06 spec §7) | 850: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 10 | 886 | the profile form | lets a new profile carry the rate in force on its date, as a raise copies it | 889: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 11 | 899 | the profile form | holds a CHANGED rate to the range on an edit and on a new profile | 902: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 12 | 921 | the profile form | says when an ESPP rate can change, under the box and outside its label | 923: `const box = await screen.findByLabelText('ESPP %')` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 13 | 933 | the profile form | refuses exponent notation in a percent box, client-side | 935: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 14 | 954 | the profile form | canonicalizes a grouped salary at the wire boundary, with no blur | 956: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 15 | 973 | the profile form | refuses an =-expression in a percent box, which the box itself will not evaluate | 975: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 16 | 990 | the profile form | reseeds the form from the row that is newest AFTER the save | 1007: `await waitFor(() => expect(field('Annual salary').value).toBe('$162,000.00'))` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 17 | 1016 | the profile form | puts the caret back on the effective date after a save | 1018: `await screen.findByLabelText('Effective date')` | replace the whole test (lines 1016–1031) with the version below the table; it inserts `await openNewProfile()` here | types into it; presses or finds **Add profile** by role |
| 18 | 1032 | the profile form | renders a 409 verbatim and keeps the typed row | 1037: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 19 | 1049 | the profile form | renders a 422 verbatim | 1054: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 20 | 1063 | the profile form | carries the HSA coverage tier on a save and shows it in the history | 1065: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 21 | 1087 | the profile form | carries the match policy forward into the next profile, in the box’s own words | 1089: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 22 | 1098 | the profile form | says a household with no policy has no match, rather than printing zeros | 1103: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 23 | 1107 | the profile form | reads a band box the way SUBMIT will, and never prints a $NaN | 1109: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it |
| 24 | 1127 | the profile form | posts the match rates as fractions and the bands as money | 1129: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 25 | 1142 | the profile form | carries the employer HSA policy forward into the next profile | 1144: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 26 | 1155 | the profile form | prints the per-head clause only when it is worth something | 1157: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it |
| 27 | 1170 | the profile form | drops the per-head clause under self-only coverage, whatever the count says | 1175: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it |
| 28 | 1194 | the profile form | says a household with no employer HSA deposit has none, rather than printing zeros | 1199: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 29 | 1203 | the profile form | posts the employer HSA deposit as money and the covered count as a whole number | 1205: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 30 | 1225 | the profile form | leaves an unentered withholding split blank and posts it as null, never a zero rate | 1227: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 31 | 1246 | the profile form | carries an entered withholding split forward and posts it as fractions | 1251: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 32 | 1280 | the profile form | refuses a withholding split outside 0–100 | 1282: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 33 | 1291 | the profile form | refuses a covered count that is not a whole number in range | 1293: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 34 | 1311 | the profile form | bounds a match rate at a full doubling, in the box’s vocabulary | 1313: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 35 | 1328 | the profile form | folds the optional withholding split behind a disclosure, after the employer policies | 1330: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 36 | 1349 | the profile form | opens the split disclosure when the row it seeds from stores a split | 1355: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 37 | 1385 | loading | says the table may be behind when a RELOAD fails, and keeps the rows | 1390: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it |
| 38 | 1407 | loading | keeps a row chosen DURING a save when the save lands | 1415: `await screen.findByLabelText('Effective date')` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 39 | 1714 | two earners (2026-08-27 spec §5) | seeds the carry-forward form from the PRIMARY’s latest row even when the household lands late | 1731: `await waitFor(() => expect(field('Annual salary').value).toBe('$188,930.00'))` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 40 | 1781 | two earners (2026-08-27 spec §5) | filters the history to the chip’s person and reseeds the form from THEIR latest row | 1797: `await waitFor(() => expect(field('Annual salary').value).toBe('$120,000.00'))` | after it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |
| 41 | 1801 | two earners (2026-08-27 spec §5) | carries the picked person on a create, and nothing at all on the primary’s | 1804: `await screen.findByRole('group', { name: 'Whose' })` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
|  | ″ | ″ | ″ (second edit) | 1814: `await waitFor(() => expect(field('Annual salary').value).toBe('$120,000.00'))` | after it, insert `await openNewProfile()` |  |
| 42 | 1885 | two earners (2026-08-27 spec §5) | refreshes the household tile after a profile write | 1890: `vi.mocked(fetchBreakdown).mockClear()` | after it, insert `await openNewProfile()` | types into it; presses or finds **Add profile** by role |
| 43 | 1901 | two earners (2026-08-27 spec §5) | renders byte-identically for a one-person household | 1925: `expect(field('Annual salary').value).toBe('$188,930.00')` | before it, insert `await openNewProfile()` | reads its boxes or notes (would pass on a hidden form) |

Three of these need more than the line in the table:
- **#3, line 577** (`points at the form when there are no profiles at all`) gets an assertion only. An empty history's form is its empty state, shown with no slot, so there is nothing to press. The test now proves the form is shown before it reads the empty boxes.
- **#41, line 1801** (`carries the picked person on a create…`) opens the form twice. Switching to Sam remounts the panel, and a remount starts the inset closed.
- **#17, line 1016** (`puts the caret back on the effective date after a save`) is rewritten whole. The slot's own reveal already leaves the caret on the date, so the old test would pass however the save handled focus. A real click on Add profile moves the caret first.

  Replace lines 1016–1031 with:

```tsx
  it('puts the caret back on the effective date after a save', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByLabelText('Effective date')
    await openNewProfile()

    type('Effective date', '2026-07-01')
    // The slot's reveal left the caret on the date; a real click on Add moves it there first,
    // so the caret coming BACK to the date below is the save's doing, not the slot's.
    const add = screen.getByRole('button', { name: 'Add profile' })
    add.focus()
    fireEvent.click(add)

    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    // The reseed and the focus are ONE ritual (spec §5.1): the carry-forward form refills
    // from the newest row, and the caret lands on the one box a new profile never inherits
    // — so the next comp change is typed, not clicked into. Without it the caret strands on
    // the Add button, which is where the last entry session ended, not where the next starts.
    await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
    expect(field('Effective date').value).toBe('')
    // After an add the form stays open, as it always has (2026-12-08 manage tabs redesign spec §1.2).
    expect(profileForm().hidden).toBe(false)
  })
```

Everything else in these tests stays as it is.

- [ ] **Step 2: Add the test helpers**

In `src/pages/PaycheckPage.test.tsx`, find the `type` helper at lines 303–304. Step 1's edits all lie at line 328 or later, so these two lines have not moved:

```ts
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } })
```

Leave a blank line under it, then insert:

```ts
// The profile form opens on demand under the history (2026-12-08 manage tabs redesign spec §3.1).
// Closed is the `hidden` attribute: role queries skip it, but label queries still find its boxes —
// so a test that types into the form opens it first and proves it is open.
const profileForm = () => document.querySelector<HTMLFormElement>('form.paycheck-form')!
const newProfileSlot = () => screen.getByRole('button', { name: /^\+ New profile/ })
async function openNewProfile() {
  fireEvent.click(newProfileSlot())
  expect(profileForm().hidden).toBe(false)
  // The slot's reveal is a microtask (useRecordFeedback.reveal): let it land the caret on the date.
  await act(async () => {})
}
```

`act`, `fireEvent` and `screen` are already imported (line 3).

- [ ] **Step 3: Add the new describe**

Insert it after the closing `})` of `describe('PaycheckPage — the profile form', …)`, right after the `pins the identity column and the row actions of the history scroller (spec §7)` test. That line is 1371 at `0c4321e3`, and 1425 once Steps 1–2 are in. It goes before `describe('PaycheckPage — loading', () => {`, with a blank line on each side:

```tsx
// The list first, the form on demand (2026-12-08 manage tabs redesign spec §1.2, §3.1): the history,
// then "+ New profile", then the form drawn as an inset that the slot, an Edit, an empty history or
// an Apply shows. Closed is the `hidden` attribute on the form; the slot's row hides while it shows.
describe('PaycheckPage — the new-profile inset (2026-12-08 manage tabs redesign spec §3.1)', () => {
  const slotRow = () => screen.getByRole('button', { name: /^\+ New profile/, hidden: true }).parentElement!

  it('lists the history first, then "+ New profile", with the form closed under it', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    expect(profileForm().hidden).toBe(true)
    expect(slotRow().hidden).toBe(false)
    expect(newProfileSlot().textContent).toBe('+ New profile')
    // Closed, the form's own buttons are out of the accessibility tree.
    expect(screen.queryByRole('button', { name: 'Add profile' })).toBeNull()
    expectInDocumentOrder(
      screen.getByText(/One row per comp change, newest first\./),
      document.querySelector('.paycheck-scroll')!,
      newProfileSlot(),
      profileForm(),
    )
  })

  it('opens from "+ New profile" with the caret on the effective date, the box an Edit focuses', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    fireEvent.click(newProfileSlot())
    expect(profileForm().hidden).toBe(false)
    expect(slotRow().hidden).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
    expect(screen.getByRole('button', { name: 'Add profile' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close the new profile form' })).toBeTruthy()
  })

  it('closes on Close with the draft kept, the caret on the slot that now says so', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    type('Notes', 'Half-typed raise')
    fireEvent.click(screen.getByRole('button', { name: 'Close the new profile form' }))
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ New profile · draft kept' }))
    await openNewProfile()
    expect(field('Notes').value).toBe('Half-typed raise')
  })

  it('closes on Escape in add mode, the way Close does', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    fireEvent.keyDown(field('Effective date'), { key: 'Escape' })
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
  })

  it('holds Close and Escape while the new profile saves, so its status is never put away unseen', async () => {
    // A create held open: the save is in flight until the test lets it land. The echo is a copy of
    // profile2026 under a new id and the typed date (use the file's own create mock and types).
    let land: (echo: typeof profile2026) => void = () => {}
    vi.mocked(createProfile).mockImplementationOnce(() => new Promise((resolve) => { land = resolve }))
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    type('Effective date', '2026-07-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    // Quiet the house way while the save runs (63fc02fc: BusyButton's aria-disabled, never native
    // `disabled`): a press is swallowed and Escape does nothing.
    const close = () => screen.getByRole('button', { name: 'Close the new profile form' })
    expect(close().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(close())
    expect(profileForm().hidden).toBe(false)
    fireEvent.keyDown(field('Effective date'), { key: 'Escape' })
    expect(profileForm().hidden).toBe(false)
    await act(async () => { land({ ...profile2026, id: 99, effective_date: '2026-07-01' }) })
    await waitFor(() => expect(close().getAttribute('aria-disabled')).toBeNull())
    fireEvent.keyDown(field('Effective date'), { key: 'Escape' })
    expect(profileForm().hidden).toBe(true)
  })

  it('shows the form for an Edit, with no Close, and hides it again when the edit is cancelled', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    const edit = await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2025' })
    fireEvent.click(edit)
    expect(profileForm().hidden).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
    expect(screen.queryByRole('button', { name: 'Close the new profile form' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the profile edit' }))
    expect(profileForm().hidden).toBe(true)
    expect(slotRow().hidden).toBe(false)
    expect(document.activeElement).toBe(edit)
  })

  it('goes back to add mode, still open, when an Edit began with the form open for adding', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    const edit = screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2025' })
    fireEvent.click(edit)
    await waitFor(() => expect(document.activeElement).toBe(field('Effective date')))
    // The edit's own Escape-cancel, not the inset's Close: the caret goes back to the row.
    fireEvent.keyDown(field('Effective date'), { key: 'Escape' })
    expect(document.activeElement).toBe(edit)
    expect(profileForm().hidden).toBe(false)
    expect(screen.getByRole('button', { name: 'Add profile' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close the new profile form' })).toBeTruthy()
  })

  // Focus never falls with the inset (spec §1.2): a save ends the edit and closes the form, and the
  // caret is never on <body> — not before the reload lands, not after it.
  it('never leaves the caret on <body> when an edit is saved: the form closes, the row’s Edit keeps it', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' }))
    type('Notes', 'A note edited in place')
    const save = screen.getByRole('button', { name: 'Save profile' })
    save.focus()
    fireEvent.click(save)
    await waitFor(() => expect(profileForm().hidden).toBe(true))
    expect(document.activeElement).not.toBe(document.body)
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })),
    )
    expect(profileForm().hidden).toBe(true)
  })

  it('hands the caret to the slot on Cancel when the row being edited has left the list', async () => {
    // The reload after deleting the 2025 row answers without the 2026 row too (gone elsewhere), so
    // Cancel's own fallback is the form's Add profile — which the closing inset hides. The slot takes
    // the caret instead (useFormInset), never <body>.
    const other = { ...profile2025, id: 9, effective_date: '2024-01-01', notes: null }
    vi.mocked(fetchProfiles).mockResolvedValueOnce(PROFILES).mockResolvedValueOnce([other])
    render(<ToastProvider><MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter></ToastProvider>)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete the profile effective Jan 1, 2025' }))
    await screen.findByText('Deleted the profile effective Jan 1, 2025')
    expect(screen.queryByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })).toBeNull()
    const cancel = screen.getByRole('button', { name: 'Cancel the profile edit' })
    // Cancel is quiet while the delete is in flight (BusyButton swallows the click).
    await waitFor(() => expect(cancel.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(cancel)
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
  })

  it('shows the form as an empty history’s empty state, with no slot and no Close, and keeps it open after the first add', async () => {
    vi.mocked(fetchProfiles).mockResolvedValueOnce([]).mockResolvedValueOnce([profile2026])
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('no paycheck profiles', 404))
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByLabelText('Effective date')
    expect(profileForm().hidden).toBe(false)
    expect(screen.queryByRole('button', { name: /^\+ New profile/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close the new profile form' })).toBeNull()
    type('Effective date', '2026-01-01')
    type('Annual salary', '150000')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    // The first row ends the empty state but not the form under the caret: it stays open, and
    // now offers Close.
    expect(profileForm().hidden).toBe(false)
    expect(screen.getByRole('button', { name: 'Close the new profile form' })).toBeTruthy()
  })

  it('mounts open on an Apply from Try changes, the date focused and Close offered', async () => {
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(profile2026))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')
    await screen.findByText('Payroll savings')
    fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
    await screen.findAllByLabelText('Traditional 401(k) %')
    expect(profileForm().hidden).toBe(false)
    expect(slotRow().hidden).toBe(true)
    expect(document.activeElement).toBe(document.getElementById('paycheck-effective-date'))
    expect(screen.getByRole('button', { name: 'Close the new profile form' })).toBeTruthy()
  })

  it('opens the form, the caret on Add profile, when the last row is deleted', async () => {
    vi.mocked(fetchProfiles).mockResolvedValueOnce([profile2026]).mockResolvedValueOnce([])
    render(<ToastProvider><MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter></ToastProvider>)
    const remove = await screen.findByRole('button', { name: 'Delete the profile effective Jan 1, 2026' })
    expect(profileForm().hidden).toBe(true)
    remove.focus()
    fireEvent.click(remove)
    await screen.findByText('Deleted the profile effective Jan 1, 2026')
    // The empty history is the form's empty state: shown before the caret moves, so it lands.
    expect(profileForm().hidden).toBe(false)
    expect(slotRow().hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add profile' }))
  })
})
```

Everything it uses already exists in the file: `ToastProvider` (line 2), `ApiError` (6), `expectInDocumentOrder` (15), `previewOf` (141), `renderPage` (283), `field`, `type`, and the mocks of `fetchProfiles`, `fetchBreakdown`, `previewPaycheck` and `updateProfile`.

What each new test covers:
- the order: rules line → table → slot → form;
- the slot opens the form with the caret on the date;
- Close and Escape close it, keeping the draft;
- an Edit shows the form and Cancel hides it again;
- an Edit that began with the form open for adding goes back to add mode, still open;
- an edit's save never leaves the caret on `<body>`;
- Cancel after the edited row has left the list hands the caret to the slot;
- an empty history is the form's empty state, which latches open;
- an Apply mounts the form open with the date focused;
- deleting the last row opens the form, with the caret on Add profile.

- [ ] **Step 4: Run the tests and watch them fail**

Run: `npx vitest run src/pages/PaycheckPage.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: FAIL, `Tests  59 failed | 49 passed (108)`:
- **45 × `Unable to find an accessible element with the role "button" and name `/^\+ New profile/``.** These are the 41 existing tests from Step 1 that now call `openNewProfile()` (all of them except #3, which passes, and #37, below), and the new tests "opens from…", "closes on Close…", "closes on Escape…" and "goes back to add mode…".
- **5 × `AssertionError: expected false to be true`:** "lists the history first…", "shows the form for an Edit…", "never leaves the caret on <body>…", "hands the caret to the slot on Cancel…" and "opens the form, the caret on Add profile…".
- **1 × `Unable to find an accessible element with the role "button" and name "Close the new profile form"`:** "shows the form as an empty history's empty state…".
- **1 × `Unable to find an element with the role "button" and name `/^\+ New profile/``:** "mounts open on an Apply…".
- **7 knock-on failures.** "opens the form, the caret on Add profile…" fails before its delete, which leaves `fetchProfiles`'s queued `[]` for whatever runs next. The seven are:
  - "offers a retry when the profiles load fails…": `Unable to find an element with the text: Couldn't load the profiles — the server had a problem (HTTP 503)`;
  - #37 "says the table may be behind when a RELOAD fails…" and "lets only the NEWEST of two overlapping breakdowns land": `Unable to find a label with the text of: Effective date`;
  - the four tests in "the flow card": `expected '$2,984.91' to be '$3,384.16'`, `expected '$3,384.16' to be '-$120.00'`, and missing "Net pay" / "Where each check goes".
  These seven need no change and pass once Step 5 lands.

- [ ] **Step 5: Implement**

**5a. The imports.** In `src/pages/PaycheckPage.tsx`, after line 5 (`import { useDeleteWithUndo } from '../components/feedback/useDeleteWithUndo'`), add:

```ts
import { FormAddSlot, FormInsetClose } from '../components/feedback/FormAddSlot'
import { useFormInset } from '../components/feedback/useFormInset'
```

**5b. The hook.** It goes in `ProfilesPanel`, after line 546 (`const deleteWithUndo = useDeleteWithUndo()`), which is after `useRecordFeedback` has given `editorRef`:

```tsx
  // The list first, the form on demand (2026-12-08 manage tabs redesign spec §1.2, §3.1): the form
  // sits under the history as an inset that "+ New profile" opens; an Edit shows it for as long as
  // it lasts. The panel mounts only once the list has loaded (the page's Feed), so an empty
  // `profiles` here is a person with no profile yet — the form is the empty state, shown. An Apply
  // mount (a keyed remount carrying `initialForm`) opens it, so the seeded-mount focus below lands.
  const inset = useFormInset({
    formRef: editorRef,
    editing: editingId !== null,
    empty: profiles.length === 0,
    initiallyOpen: initialForm !== undefined,
    // The form's OWN save, not the panel's single-flight `busy` (which a delete also sets): while it
    // runs, Close and Escape hold, so "Saved ✓" or a failed save's error is never put away unseen.
    busy: saveState.status === 'saving',
  })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown } = inset
```

**5c. The history above the form.**
- Cut lines 1018–1137. They run from `{/* The scroller renders before its first row: useScrollEdges reads the ref ONCE, at` down to the `)}` that closes the `Show the current profile` button, and hold the `.paycheck-scroll` div with its table, then the current-profile button.
- Paste them, unchanged, straight after the rules paragraph's `</p>` (line 833), so they come before `{/* A save that failed, not a feed that is behind…`.
- Then the section's children read: heading → rules paragraph → scroller → "Show the current profile" → form → `</section>`.

**5d. The slot**, between the pasted block and the form's comment (`{/* A save that failed, not a feed that is behind: the bare alert, with no stale cue`):

```tsx
      {/* "+ New profile" (2026-12-08 manage tabs redesign spec §1.1, §3.1): the slot under the
          history, standing in for the form while it is closed. While the form holds an unsaved
          add draft it reads "+ New profile · draft kept". A press opens the form, then reveals the
          date — the box an Edit focuses too (spec §1.2). */}
      <FormAddSlot
        inset={inset}
        label="+ New profile"
        draftKept={feedback.dirty && editingId === null}
        onOpen={() => feedback.reveal('#paycheck-effective-date')}
      />
```

**5e. The form's tag.** Replace the form's comment and the start of its tag:

```tsx
      {/* A save that failed, not a feed that is behind: the bare alert, with no stale cue
          and nothing to retry — the form itself is the retry. */}
      <form
        ref={editorRef}
        onChangeCapture={() => { setError(null); saveState.clearError() }}
        className="paycheck-form"
```

with:

```tsx
      {/* A save that failed, not a feed that is behind: the bare alert, with no stale cue
          and nothing to retry — the form itself is the retry. Closed is `hidden` (spec §1.2): the
          form never unmounts, so its draft, its refs and its listeners stay where they are. */}
      <form
        ref={editorRef}
        hidden={!shown}
        onChangeCapture={() => { setError(null); saveState.clearError() }}
        className="paycheck-form form-inset form-inset-raised"
```

The `onSubmit` that follows is unchanged.

**5f. Close.** Inside `<div className="paycheck-form-actions">`, after the Cancel block (`{editingId !== null && ( <BusyButton … aria-label="Cancel the profile edit" …>Cancel</BusyButton> )}`) and before that div's `</div>`, add:

```tsx
          {/* Add mode with a history to go back to (spec §1.2): hides the form, keeps the draft and
              hands the caret to the slot; named "Close the new profile form". Escape does the same
              (useFormInset). */}
          <FormInsetClose inset={inset} what="new profile" />
```

Task 3 moves `SaveStatus` and `FeedBanner` after it, into the decided foot order.

Check the order:

```bash
grep -n 'One row per comp change\|<div className="paycheck-scroll" ref={scrollRef}>\|          Show the current profile$\|<FormAddSlot\|^      <form$\|^      </form>$\|^    </section>$' src/pages/PaycheckPage.tsx
```

Expected, among the page's other matches:

```
846:        One row per comp change, newest first. A new profile starts as a copy of the current
852:      <div className="paycheck-scroll" ref={scrollRef}>
966:          Show the current profile
973:      <FormAddSlot
982:      <form
1168:      </form>
1169:    </section>
```

- [ ] **Step 6: Run the tests and watch them pass**

Run: `npx vitest run src/pages/PaycheckPage.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: PASS, `Tests  108 passed (108)`.

- [ ] **Step 7: Type-check and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`. Expected: no output, exit 0.

Run: `npx eslint src/pages/PaycheckPage.tsx src/pages/PaycheckPage.test.tsx`. Expected: no output, exit 0.
- The hooks lint reads every member of an object that carries a ref as a ref. That is why `inset` goes whole to `FormAddSlot` and `FormInsetClose`, and `shown` is destructured first.

- [ ] **Step 8: Run the neighbours**

Run: `npx vitest run src/components/feedback/formInset.test.tsx src/components/formGrammar.test.ts src/guide/guideContent.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS, with no failures.
- The guide's label fence still passes: Task 1 only adds text to the source.

- [ ] **Step 9: Commit**

```bash
git add src/pages/PaycheckPage.tsx src/pages/PaycheckPage.test.tsx
git commit -F - <<'EOF'
feat(paycheck-profiles): the history first, "+ New profile", the form on demand as an inset

Profiles lists its history, then a "+ New profile" slot, with the profile form closed under it
(useFormInset). The slot, an Edit, an empty history or an Apply shows it; Close and Escape hide
it with the draft kept. Tests that type into the form open it first and prove it is open.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 2: A delete never hands the caret to the closed form

The case: a delete whose row has no neighbour at the moment you press it, with rows still there after the reload (added elsewhere).
- `useRecordFeedback.focusAfterDelete` falls back to the form's submit.
- With the inset closed, that submit is hidden: a browser refuses to focus it, and the caret ends on `<body>`.
- The hook's own fallback does not fire here, because the inset was already hidden and never changes from shown to hidden.
- Spec §1.2: "on the slot (`inset.slotRef.current`) while the list still has rows".

**Files:**
- Modify: `src/pages/PaycheckPage.tsx`: the `inset` destructuring (≈ line 561 after Task 1) and `remove` (≈ lines 818–835 after Task 1; 803–820 at `0c4321e3`).
- Test: `src/pages/PaycheckPage.test.tsx`: one test in the new describe.

- [ ] **Step 1: Write the failing test**

In `describe('PaycheckPage — the new-profile inset …')`, insert it immediately before `it('opens the form, the caret on Add profile, when the last row is deleted', …)`, with a blank line on each side:

```tsx
  // Focus never falls to <body> (spec §1.2): a delete's last fallback is the form's submit, which a
  // closed inset hides — so while the history still has rows, the slot takes the caret instead.
  it('hands the caret to the slot when a delete’s fallback would land in the closed form', async () => {
    // A one-row history that reloads with a row added elsewhere: the delete has no neighbour to
    // hand the caret to, so its fallback is the form's submit — hidden here.
    vi.mocked(fetchProfiles).mockResolvedValueOnce([profile2026]).mockResolvedValueOnce([profile2025])
    render(<ToastProvider><MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter></ToastProvider>)
    const remove = await screen.findByRole('button', { name: 'Delete the profile effective Jan 1, 2026' })
    remove.focus()
    fireEvent.click(remove)
    await screen.findByText('Deleted the profile effective Jan 1, 2026')
    expect(profileForm().hidden).toBe(true)
    expect(document.activeElement).toBe(newProfileSlot())
  })
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/pages/PaycheckPage.test.tsx --minWorkers=1 --maxWorkers=1 -t "new-profile inset"`

Expected: FAIL, `Tests  1 failed | 11 passed | 97 skipped (109)`. The failure is "hands the caret to the slot when a delete’s fallback would land in the closed form": `AssertionError: expected <button type="submit" …(3)>…(1)</button> to be <button type="button" …(1)></button>`. jsdom focused the hidden form's Add profile, where a browser would have dropped the caret to `<body>`.

- [ ] **Step 3: Implement**

**3a.** Widen the destructuring under the hook:

```ts
  const { shown } = inset
```

becomes

```ts
  const { shown, slotRef } = inset
```

**3b.** Replace `remove`, which is today:

```ts
  const remove = (profile: PaycheckProfileOut) => {
    if (busy) return
    setBusy(true)
    void deleteWithUndo({
      name: `the profile effective ${formatDate(profile.effective_date)}`,
      row: feedback.row(profile.id),
      request: () => deleteProfile(profile.id),
      onDeleted: () => {
        if (current.current.editingId === profile.id) {
          stopEditing(latestOf(current.current.profiles.filter((p) => p.id !== profile.id)))
        }
        return current.current.onChanged(profile.id)
      },
      onRestored: () => current.current.onChanged(),
      restoredRow: () => feedback.row(profile.id),
      focusAfter: feedback.focusAfterDelete(profile.id),
    }).finally(() => setBusy(false))
  }
```

with:

```ts
  const remove = (profile: PaycheckProfileOut) => {
    if (busy) return
    setBusy(true)
    // The neighbour is read NOW, before the row goes (useRecordFeedback.focusAfterDelete).
    const fallback = feedback.focusAfterDelete(profile.id)
    void deleteWithUndo({
      name: `the profile effective ${formatDate(profile.effective_date)}`,
      row: feedback.row(profile.id),
      request: () => deleteProfile(profile.id),
      onDeleted: () => {
        if (current.current.editingId === profile.id) {
          stopEditing(latestOf(current.current.profiles.filter((p) => p.id !== profile.id)))
        }
        return current.current.onChanged(profile.id)
      },
      onRestored: () => current.current.onChanged(),
      restoredRow: () => feedback.row(profile.id),
      // The last fallback is the form's submit. A closed inset hides it, so while the history still
      // has rows the slot takes the caret instead (spec §1.2). An emptied history shows the form —
      // committed before this runs — so the submit is on screen and keeps it.
      focusAfter: () => {
        const target = fallback()
        const form = editorRef.current
        return form !== null && form.hidden && target !== null && form.contains(target) ? slotRef.current : target
      },
    }).finally(() => setBusy(false))
  }
```

What does and does not change:
- `focusAfterDelete` is still called once, at the moment of the press (it reads the neighbour then).
- The request, `onDeleted`, `onRestored` and `restoredRow` are unchanged.
- Only the element handed back can change, and only when the old one lies inside the hidden form.

- [ ] **Step 4: Run the whole file and watch it pass**

Run: `npx vitest run src/pages/PaycheckPage.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: PASS, `Tests  109 passed (109)`.

- [ ] **Step 5: Type-check and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`. Expected: exit 0, no output.

Run: `npx eslint src/pages/PaycheckPage.tsx src/pages/PaycheckPage.test.tsx`. Expected: exit 0, no output.

- [ ] **Step 6: Commit**

```bash
git add src/pages/PaycheckPage.tsx src/pages/PaycheckPage.test.tsx
git commit -F - <<'EOF'
fix(paycheck-profiles): a delete never hands the caret to the closed form

A delete with no neighbour falls back to the form's submit, which the closed inset hides. While the
history still has rows the slot takes the caret instead; an emptied history shows the form first,
so its submit keeps it.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 3: The inset's title row, grouped fields and foot; the page's form rules give way to the grammar

**Files:**
- Modify: `src/pages/PaycheckPage.tsx`:
  - `pctBox` and `mode` before `ProfilesPanel`'s `return (` (line 846 after Task 2);
  - the rules paragraph;
  - the whole form block (lines 988–1177 after Task 2).
- Modify: `src/pages/PaycheckPage.css`: lines 18–20, and lines 125–247.
- Create: `src/pages/paycheckCss.test.ts`.
- Test: `src/pages/PaycheckPage.test.tsx`: the ESPP note's pin (lines 927–928 at `0c4321e3`), and five tests.

- [ ] **Step 1: Change the ESPP note's pin**

In `it('says when an ESPP rate can change, under the box and outside its label', …)`, replace:

```ts
    expect(note.className).toBe('paycheck-field-note')
    expect(note.closest('.paycheck-count-field')).toBe(box.closest('.paycheck-count-field'))
```

with:

```ts
    // Under its box, in the grammar's note (2026-12-08 manage tabs redesign spec §1.3): the box's
    // field and its note share one grid cell, so the note never lifts a neighbour's box.
    expect(note.className).toBe('form-field-note')
    expect(box.closest('div.form-field')).not.toBeNull()
    expect(note.closest('div.form-field')).toBe(box.closest('div.form-field'))
```

Keep the test's last assertion, `expect(note.closest('label')).toBeNull()`. The box's accessible name stays "ESPP %".

- [ ] **Step 2: Add five tests at the end of the new describe**

Add them after `it('opens the form, the caret on Add profile, when the last row is deleted', …)`, before the describe's closing `})`, with a blank line before them:

```tsx
  // The inset's insides (spec §1.1, §1.3, §3.1): a title row, the fields in titled groups that
  // follow their own order, the split, Notes, then the foot.
  it('keeps every box in today’s DOM order', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    const order = [...profileForm().querySelectorAll('input, select')].map((box) => box.id || box.getAttribute('name'))
    expect(order).toEqual([
      'paycheck-effective-date', 'paycheck-annual_salary', 'pay_periods_per_year',
      'paycheck-trad_401k_pct', 'paycheck-roth_401k_pct', 'paycheck-after_tax_401k_pct', 'paycheck-espp_pct',
      'paycheck-withholding_pct', 'paycheck-dental_vision_per_check', 'paycheck-hsa_per_check', 'hsa_coverage',
      'paycheck-match_rate_1', 'paycheck-match_band_1', 'paycheck-match_rate_2', 'paycheck-match_band_2',
      'paycheck-hsa_employer_annual', 'paycheck-hsa_employer_per_dependent', 'hsa_dependents',
      'paycheck-fed_withholding_pct', 'paycheck-state_withholding_pct', 'notes',
    ])
  })

  it('draws a title row, five titled groups, the split, Notes and the foot, in that order', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    const form = profileForm()
    expect(form.className).toBe('paycheck-form form-inset form-inset-raised')
    const head = form.querySelector('.form-inset-head')!
    expect(head.querySelector('h3.form-inset-title')?.textContent).toBe('New profile')
    expect(head.querySelector('.form-inset-mode')?.textContent).toBe('starts as a copy of the latest profile')
    const legends = [...form.querySelectorAll('fieldset.form-group > legend.form-group-title')].map((legend) => legend.textContent)
    expect(legends).toEqual(['Pay', 'Contributions', 'Withholding & benefits', 'Employer 401(k) match', 'Employer HSA contribution'])
    const groupOf = (label: string) => field(label).closest('fieldset.form-group')?.querySelector('legend')?.textContent
    expect(['Effective date', 'Annual salary', 'Pay periods per year'].map(groupOf)).toEqual(['Pay', 'Pay', 'Pay'])
    expect(['Traditional 401(k) %', 'ESPP %'].map(groupOf)).toEqual(['Contributions', 'Contributions'])
    expect(['Withholding %', 'Dental & vision', 'HSA', 'HSA coverage'].map(groupOf)).toEqual(Array(4).fill('Withholding & benefits'))
    expect(groupOf('Second match band')).toBe('Employer 401(k) match')
    expect(groupOf('Additional individuals covered')).toBe('Employer HSA contribution')
    // Every box sits in the grammar's grid, its label over it in sentence case.
    for (const label of ['Effective date', 'Pay periods per year', 'ESPP %', 'HSA coverage', 'First match band', 'Federal withholding %']) {
      expect(field(label).closest('label')?.className, label).toBe('form-field')
      expect(field(label).closest('.form-fields'), label).not.toBeNull()
    }
    // The count's caveat sits under its own box, as the ESPP advisory does.
    expect(screen.getByText('Counts only with family coverage.').closest('div.form-field')).toBe(
      field('Additional individuals covered').closest('div.form-field'),
    )
    const details = screen.getByText('Withholding split (optional)').closest('details')!
    const notes = field('Notes').closest('label')!
    expect(notes.className).toBe('form-field paycheck-notes')
    const foot = form.querySelector('.form-inset-foot')!
    expect(foot.className).toBe('paycheck-form-actions form-inset-foot')
    expectInDocumentOrder(head, screen.getByText('Employer HSA contribution'), details, notes, foot)
    expect(foot.contains(screen.getByRole('button', { name: 'Add profile' }))).toBe(true)
    expect(foot.contains(screen.getByRole('button', { name: 'Close the new profile form' }))).toBe(true)
    // The card's rules line: the two sentences it already had.
    expect(screen.getByText(/One row per comp change, newest first./).className).toBe('drill-hint form-rules')
  })

  it('lines up the foot: the submit, then Cancel or Close, then the status words', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2026' })
    await openNewProfile()
    type('Notes', 'A note not saved yet')
    const foot = profileForm().querySelector('.form-inset-foot')!
    expectInDocumentOrder(
      screen.getByRole('button', { name: 'Add profile' }),
      screen.getByRole('button', { name: 'Close the new profile form' }),
      screen.getByText('Unsaved changes'),
    )
    expect(foot.contains(screen.getByText('Unsaved changes'))).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Edit the profile effective Jan 1, 2025' }))
    type('Notes', 'An edited note')
    expectInDocumentOrder(
      screen.getByRole('button', { name: 'Save profile' }),
      screen.getByRole('button', { name: 'Cancel the profile edit' }),
      screen.getByText('Unsaved changes'),
    )
  })

  it('titles an Edit with the row it changes', async () => {
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the profile effective Jan 1, 2025' }))
    const head = profileForm().querySelector('.form-inset-head')!
    expect(head.querySelector('.form-inset-title')?.textContent).toBe('Edit profile')
    expect(head.querySelector('.form-inset-mode')?.textContent).toBe('effective Jan 1, 2025')
  })

  it('says an Apply’s form starts from the changes tried, until a save refills it from a row', async () => {
    vi.mocked(previewPaycheck).mockResolvedValue(previewOf(profile2026))
    renderPage('/paycheck?whatif=trad_401k_pct%3A0.2')
    await screen.findByText('Payroll savings')
    fireEvent.click(screen.getByRole('button', { name: /^Save as profile effective / }))
    await screen.findAllByLabelText('Traditional 401(k) %')
    const mode = () => profileForm().querySelector('.form-inset-mode')?.textContent
    expect(mode()).toBe('starts from the changes you tried')
    type('Effective date', '2026-07-01')
    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
    await waitFor(() => expect(vi.mocked(createProfile)).toHaveBeenCalledTimes(1))
    // The save's reseed refills the form from the newest row: a copy again, and the words say so.
    await waitFor(() => expect(mode()).toBe('starts as a copy of the latest profile'))
  })

  it('names no source for a new profile when there is none to copy', async () => {
    vi.mocked(fetchProfiles).mockResolvedValue([])
    vi.mocked(fetchBreakdown).mockRejectedValue(new ApiError('no paycheck profiles', 404))
    render(<MemoryRouter initialEntries={['/paycheck?section=profiles']}><PaycheckPage /></MemoryRouter>)
    await screen.findByLabelText('Effective date')
    expect(profileForm().querySelector('.form-inset-title')?.textContent).toBe('New profile')
    expect(profileForm().querySelector('.form-inset-mode')).toBeNull()
  })
```

"keeps every box in today’s DOM order" is a guard: it passes before and after this task, and pins the 21 boxes' ids and `name`s in today's order.

- [ ] **Step 3: Create the CSS pins**

Create `src/pages/paycheckCss.test.ts`. It uses the technique of `src/pages/monthlyUpdateCss.test.ts`: the sheet read as text, comments stripped first, and blocks split into selectors and body.

```ts
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// PaycheckPage.css read as text (monthlyUpdateCss.test.ts's technique): jsdom applies no stylesheet,
// so the rules are what can be pinned. PaycheckPage.test.tsx pins the markup they style.

/** Comments first, over the WHOLE file (settingsCss.test.ts's rule): a `}` parked inside a
 *  multi-line comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

const raw = readFileSync(path.resolve(__dirname, 'PaycheckPage.css'), 'utf8')
const blocks = [...stripComments(raw).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: selectors.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
  body,
}))

/** Every declaration of `selector` — a rule split across two blocks answers as one. */
function declarationsFor(selector: string): string {
  const found = blocks.filter((block) => block.selectors.includes(selector))
  if (found.length === 0) throw new Error(`no ${selector} rule`)
  return found.map((block) => block.body).join(' ')
}

describe('PaycheckPage.css — the profile form as an inset (2026-12-08 manage tabs redesign spec §1.3, §3.1)', () => {
  it('leaves the form’s layout to the grammar: no grid, no bottom alignment, no capitals', () => {
    // The form sits under the history, where the slot stood.
    expect(declarationsFor('.paycheck-form').trim()).toBe('margin-top: 0.6rem;')
    for (const block of blocks.filter((b) => b.selectors.some((s) => s.includes('.paycheck-form')))) {
      const name = block.selectors.join(', ')
      expect(block.body, name).not.toContain('display: grid')
      expect(block.body, name).not.toContain('align-items: end')
      expect(block.body, name).not.toContain('uppercase')
      expect(block.body, name).not.toContain('grid-column')
    }
  })

  it('drops the rules the grammar now makes', () => {
    for (const gone of [
      '.paycheck-form label', '.paycheck-form .span-2', '.paycheck-form .span-2 .field-input',
      '.paycheck-form select.field-input', '.paycheck-form .paycheck-match', '.paycheck-form .paycheck-match legend',
      '.paycheck-form .paycheck-split-grid', '.paycheck-match-words', '.paycheck-form .paycheck-count-field',
      '.paycheck-form .paycheck-field-note', '.paycheck-form-actions',
    ]) {
      expect(() => declarationsFor(gone), gone).toThrow()
    }
    // The foot is the grammar's .form-inset-foot; the page keeps its buttons on one line and its
    // error banner on a line of its own.
    expect(declarationsFor('.paycheck-form-actions .button')).toContain('white-space: nowrap;')
    const banner = declarationsFor('.paycheck-form-actions .error-banner')
    expect(banner).toContain('flex-basis: 100%;')
    expect(banner).toContain('margin: 0;')
  })

  it('spaces the split, the policy sentences and Notes inside the inset', () => {
    expect(declarationsFor('.paycheck-form .paycheck-split')).toContain('margin-top: 0.85rem;')
    expect(declarationsFor('.paycheck-form .paycheck-notes')).toContain('margin-top: 0.85rem;')
    expect(declarationsFor('.paycheck-form .paycheck-match-words')).toContain('margin-top: 0.45rem;')
    // The split's summary reads in sentence case, like the group titles above it.
    const summary = declarationsFor('.paycheck-form .paycheck-split > summary')
    expect(summary).toContain('letter-spacing: normal;')
    expect(summary).toContain('text-transform: none;')
  })

  it('gives the rules line the grammar’s measure; the page’s other hints keep theirs', () => {
    expect(() => declarationsFor('.paycheck-page .drill-hint')).toThrow()
    expect(declarationsFor('.paycheck-page .drill-hint:not(.form-rules)')).toContain('max-width: 78ch;')
    expect(declarationsFor('.paycheck-page .form-rules')).toContain('margin-bottom: 0.5rem;')
  })
})
```

- [ ] **Step 4: Run both files and watch them fail**

Run: `npx vitest run src/pages/PaycheckPage.test.tsx src/pages/paycheckCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, `Tests  9 failed | 109 passed (118)`.

In `PaycheckPage.test.tsx` (5):
- "says when an ESPP rate can change…": `expected 'paycheck-field-note' to be 'form-field-note'`;
- "draws a title row, five titled groups…": `TypeError: Cannot read properties of null (reading 'querySelector')`;
- "lines up the foot…": `Error: expected "Close" to precede "Unsaved changes" in the document`;
- "titles an Edit with the row it changes": `TypeError: Cannot read properties of null (reading 'querySelector')`;
- "names no source for a new profile…": `expected undefined to be 'New profile'`.

In `paycheckCss.test.ts` (4):
- "leaves the form’s layout to the grammar…": `expected 'display: grid;\n  grid-template-colum…' to be 'margin-top: 0.6rem;'`;
- "drops the rules the grammar now makes": `.paycheck-form label: expected [Function] to throw an error`;
- "spaces the split, the policy sentences and Notes…": `expected '\n  grid-column: 1 / -1;\n' to contain 'margin-top: 0.85rem;'`;
- "gives the rules line the grammar’s measure…": `expected [Function] to throw an error`.

- [ ] **Step 5: Implement the markup**

**5a. `pctBox` and the mode words.** In `ProfilesPanel`, insert immediately before its `return (` (line 846 after Task 2, the one followed by `<section className="card">` and `Profile history`), with a blank line between:

```tsx
  // One render for the five percent boxes, which now sit in two groups (Contributions, then
  // Withholding & benefits): PCT_FIELDS' order stays the boxes' DOM order either way.
  const pctBox = ({ field, label }: { field: PctField; label: string }) =>
    field === 'espp_pct' ? (
      // The advisory sits OUTSIDE the label, under its box (the HSA count field's shape): a label's
      // text is its box's accessible name, and a sentence swallowed into it would rename the box.
      <div className="form-field" key={field}>
        <label className="form-field">
          {label}
          <AmountInput kind="percent" id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
        </label>
        {/* 2026-12-06 spec §7: when a rate can change, and what it never moves. */}
        <span className="form-field-note">{ESPP_RATE_ADVISORY}</span>
      </div>
    ) : (
      <label className="form-field" key={field}>
        {label}
        {/* State stays HUMAN-scale ("13" = 13%); the shift to the stored fraction
            happens at the wire, in submit's `pct`. */}
        <AmountInput kind="percent" id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
      </label>
    )

  // The inset's mode words (2026-12-08 manage tabs redesign spec §3.1): the row an edit changes, by
  // its stored date; or what a new profile starts from — the scenario an Apply brought, until the
  // form is next refilled from a row, else a copy of the newest-dated row (`latest`), and only when
  // there is one to copy.
  const edited = editingId === null ? undefined : profiles.find((p) => p.id === editingId)
  const mode = editingId !== null
    ? (edited === undefined ? null : `effective ${formatDate(edited.effective_date)}`)
    : fromApply
      ? 'starts from the changes you tried'
      : (latest === undefined ? null : 'starts as a copy of the latest profile')
```

`PctField`, `AmountInput`, `ESPP_RATE_ADVISORY`, `formatDate`, `latest` and `set` already exist in the file or the component.

**5a′. The Apply flag.** `fromApply` is display state only: it never reaches a payload. Declare it straight under `const [form, setForm] = useState<ProfileFormState>(() => initialForm ?? newProfileForm(latest))`:

```tsx
  // An Apply mount's form holds the scenario tried, not a copy of a row: the inset's mode words say
  // so until the form is next refilled from a row (an Edit, its end, or a save's reseed).
  const [fromApply, setFromApply] = useState(initialForm !== undefined)
```

Then clear it at each of the three places that refill the form from a row, on the line after their `setForm(next)`:
- `startEdit`: `setFromApply(false)`;
- `stopEditing`: `setFromApply(false)`;
- the save's `.then` in `submit`, after `setForm(next)`: `setFromApply(false)`.

The person switch and an Apply remount the panel, so a fresh mount takes its own `initialForm`.

**5b. The rules line.** Replace:

```tsx
      {/* Two sentences (2026-09-13 polish spec §14; audit C7): the percent/fraction rule the
          intro used to repeat lives in the heading's hint, once. */}
      <p className="drill-hint">
        One row per comp change, newest first. A new profile starts as a copy of the current
        one — change what moved and give it the date it takes effect on.
      </p>
```

with:

```tsx
      {/* Two sentences (2026-09-13 polish spec §14; audit C7): the percent/fraction rule the
          intro used to repeat lives in the heading's hint, once. They are the card's rules line
          (2026-12-08 manage tabs redesign spec §1.5) as they stand: they already fit. */}
      <p className="drill-hint form-rules">
        One row per comp change, newest first. A new profile starts as a copy of the current
        one — change what moved and give it the date it takes effect on.
      </p>
```

The sentences are unchanged, word for word.

**5c. The form.** Replace the whole form block: from `{/* A save that failed, not a feed that is behind: the bare alert, with no stale cue` (line 988 after Task 2) through its `</form>` (line 1177). Use:

```tsx
      {/* A save that failed, not a feed that is behind: the bare alert, with no stale cue
          and nothing to retry — the form itself is the retry. Closed is `hidden` (spec §1.2): the
          form never unmounts, so its draft, its refs and its listeners stay where they are. */}
      <form
        ref={editorRef}
        hidden={!shown}
        onChangeCapture={() => { setError(null); saveState.clearError() }}
        className="paycheck-form form-inset form-inset-raised"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {/* The inset's title row (spec §1.1, §3.1): what the form does, then in muted words the row
            it edits or what a new one starts from. An h3, one level under the card's own h2. */}
        <div className="form-inset-head">
          <h3 className="form-inset-title">{editingId !== null ? 'Edit profile' : 'New profile'}</h3>
          {mode !== null && <span className="form-inset-mode">{mode}</span>}
        </div>
        {/* Titled groups in the fields' own order (spec §1.3, §3.1): they add boundaries and never
            reorder — the DOM order of the boxes is exactly the one the form always had. */}
        <fieldset className="form-group">
          <legend className="form-group-title">Pay</legend>
          <div className="form-fields">
            <label className="form-field">
              Effective date
              <input
                // The form's first entry field, so the save-success path can hand the caret
                // back to it by id (spec §5.1's focus-return).
                id="paycheck-effective-date"
                className="field-input"
                type="date"
                name="effective_date" value={form.effective_date}
                onChange={(e) => set('effective_date')(e.target.value)}
              />
            </label>
            {/* The figure boxes are AmountInputs: select-all on focus, canonical on blur, a
                formatted echo while blurred (the percents echo "13%", the money boxes
                "$188,930.00"). No data-entry-scope on this form — it is one profile, so Enter
                stays the browser's own implicit submit. */}
            <label className="form-field">
              Annual salary
              <AmountInput id="paycheck-annual_salary" value={form.annual_salary} onValueChange={set('annual_salary')} />
            </label>
            <label className="form-field">
              Pay periods per year
              <input
                className="field-input"
                inputMode="numeric"
                name="pay_periods_per_year" value={form.pay_periods_per_year}
                onChange={(e) => set('pay_periods_per_year')(e.target.value)}
              />
            </label>
          </div>
        </fieldset>
        <fieldset className="form-group">
          <legend className="form-group-title">Contributions</legend>
          <div className="form-fields">
            {PCT_FIELDS.filter(({ field }) => field !== 'withholding_pct').map(pctBox)}
          </div>
        </fieldset>
        <fieldset className="form-group">
          <legend className="form-group-title">Withholding &amp; benefits</legend>
          <div className="form-fields">
            {PCT_FIELDS.filter(({ field }) => field === 'withholding_pct').map(pctBox)}
            <label className="form-field">
              Dental &amp; vision
              <AmountInput
                id="paycheck-dental_vision_per_check" value={form.dental_vision_per_check}
                onValueChange={set('dental_vision_per_check')}
              />
            </label>
            <label className="form-field">
              HSA
              <AmountInput id="paycheck-hsa_per_check" value={form.hsa_per_check} onValueChange={set('hsa_per_check')} />
            </label>
            <label className="form-field">
              HSA coverage
              {/* A tier, not a figure: the three stored values are the whole domain, so this is
                  a select and there is nothing to validate at submit. */}
              <select
                className="field-input"
                name="hsa_coverage" value={form.hsa_coverage}
                onChange={(e) => setCoverage(e.target.value)}
              >
                {HSA_COVERAGES.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </fieldset>
        {/* One group around four boxes, because the match is a POLICY, not four unrelated
            columns — and the sentence under them reads it back in the order it applies. */}
        <fieldset className="form-group">
          <legend className="form-group-title">Employer 401(k) match</legend>
          <div className="form-fields">
            {MATCH_FIELDS.map(({ field, label, rate }) => (
              <label className="form-field" key={field}>
                {label}
                <AmountInput
                  kind={rate ? 'percent' : 'money'}
                  id={`paycheck-${field}`} value={form[field]}
                  onValueChange={set(field)}
                />
              </label>
            ))}
          </div>
          <p className="form-field-note paycheck-match-words">{matchWords(form)}</p>
        </fieldset>
        {/* The match's twin, and the same shape around it: the employer's HSA deposit is a
            POLICY, not three unrelated columns, and the sentence reads it back in the order
            it applies. */}
        <fieldset className="form-group">
          <legend className="form-group-title">Employer HSA contribution</legend>
          <div className="form-fields">
            {EMPLOYER_HSA_FIELDS.map(({ field, label, money }) =>
              money ? (
                <label className="form-field" key={field}>
                  {label}
                  <AmountInput id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
                </label>
              ) : (
                // The note sits OUTSIDE the label, under its box: a label's text is its accessible
                // name, and a caveat swallowed into it would rename the box.
                <div className="form-field" key={field}>
                  <label className="form-field">
                    {label}
                    {/* A count gets a plain box: a currency mask would print "$2.00" people. */}
                    <input
                      className="field-input"
                      inputMode="numeric"
                      name={field} value={form[field]}
                      onChange={(e) => set(field)(e.target.value)}
                    />
                  </label>
                  {/* Self-only coverage covers nobody else, so the per-head amount is only ever
                      earned under family coverage (spec §2.5). */}
                  <span className="form-field-note">Counts only with family coverage.</span>
                </div>
              ),
            )}
          </div>
          <p className="form-field-note paycheck-match-words">{employerHsaWords(form)}</p>
        </fieldset>
        {/* The all-in rate's optional split, LAST and behind a disclosure (2026-09-13 polish
            spec §11; audit W8): it is blank for most rows until a paystub says otherwise, and
            sitting between the pay figures and the deductions it split the primary fields.
            Keyed on the row being edited, so a stored split opens it and a new row without one
            starts shut; defaultOpen is read once per key, which is exactly that. */}
        <Disclosure
          key={editingId ?? 'new'}
          summary="Withholding split (optional)"
          className="paycheck-split"
          defaultOpen={form.fed_withholding_pct !== '' || form.state_withholding_pct !== ''}
        >
          <div className="form-fields">
            {OPTIONAL_PCT_FIELDS.map(({ field, label }) => (
              <label className="form-field" key={field}>
                {label}
                <AmountInput kind="percent" id={`paycheck-${field}`} value={form[field]} onValueChange={set(field)} />
              </label>
            ))}
          </div>
          <p className="form-field-note paycheck-match-words">{WITHHOLDING_SPLIT_HINT}</p>
        </Disclosure>
        {/* Free text across the inset's full width (spec §3.1); the grammar draws it in the UI font. */}
        <label className="form-field paycheck-notes">
          Notes
          <input
            className="field-input"
            name="notes" value={form.notes}
            onChange={(e) => set('notes')(e.target.value)}
          />
        </label>
        <div className="paycheck-form-actions form-inset-foot">
          <SaveButton type="submit" className="button button-primary" state={saveState} inert={busy && saveState.status !== 'saving'}>
            {editingId !== null ? 'Save profile' : 'Add profile'}
          </SaveButton>
          {editingId !== null && (
            <BusyButton
              type="button"
              className="button"
              aria-label="Cancel the profile edit"
               onClick={cancelEdit} inert={busy}
            >
              Cancel
            </BusyButton>
          )}
          {/* Add mode with a history to go back to (spec §1.2): hides the form, keeps the draft and
              hands the caret to the slot; named "Close the new profile form". Escape does the same
              (useFormInset). */}
          <FormInsetClose inset={inset} what="new profile" />
          {/* Every inset's foot reads the same way (spec §1.4): its buttons first — the submit, then
              Cancel or Close — then the status words, then a failed save's message on a line of its
              own (.error-banner, PaycheckPage.css). */}
          <SaveStatus state={saveState} />
          <FeedBanner error={error} />
        </div>
      </form>
```

What stays exactly as it was:
- every control: its `id`, `name`, `value`, `onChange`/`onValueChange`, `kind` and `inputMode`;
- every label's text;
- the `Disclosure`'s props;
- `SaveButton`, `SaveStatus`, `FeedBanner`, the Cancel `BusyButton`, and every source comment that explains a control.

What changes:
- the elements around the controls;
- the classes;
- the order inside the foot: the submit, Cancel, Close, then `SaveStatus` and `FeedBanner`.

- [ ] **Step 6: Implement the CSS**

**6a.** In `src/pages/PaycheckPage.css`, replace lines 18–20:

```css
.paycheck-page .drill-hint {
  max-width: 78ch;
}
```

with:

```css
/* The page's hints keep a reading measure. The Profiles card's rules line takes the grammar's own
   (.form-rules, panels.css; 2026-12-08 manage tabs redesign spec §1.1), which this rule's two
   classes would otherwise outrank. */
.paycheck-page .drill-hint:not(.form-rules) {
  max-width: 78ch;
}
```

**6b.**
- Keep the Profiles header and the two scroller rules (lines 114–123) unchanged:
  - `/* ── Profiles ── … */`;
  - `/* Twelve columns, nine of them numeric: … */`;
  - `.paycheck-scroll`;
  - `.paycheck-scroll .data-table`.
- Then replace everything from `.paycheck-form {` (line 125) to the end of the file (line 247). That span holds:
  - the form's grid;
  - `.paycheck-form label`;
  - `.span-2` and its field-input;
  - `.paycheck-form-actions`;
  - the unchanged row-actions, is-editing, notes-cell and current rules;
  - `select.field-input`;
  - `.paycheck-match` and its legend;
  - `.paycheck-split` and `.paycheck-split-grid`;
  - the bare `.paycheck-match-words`;
  - `.paycheck-count-field`;
  - `.paycheck-field-note`;
  - the actions' grid-column rule, `.button` and `.error-banner`.

Replace it with:

```css
/* The card's rules line (.form-rules zeroes .drill-hint's margin): the history follows it at the
   hint's own distance. */
.paycheck-page .form-rules {
  margin-bottom: 0.5rem;
}

/* The profile form is a .form-inset under the history (2026-12-08 manage tabs redesign spec §3.1):
   the grammar lays out its title row, its groups and their grids, the labels over their boxes, the
   notes under them, one box height and the foot. What stays here is where it sits, and the spacing
   of the three things in it that are not groups. */
.paycheck-form {
  margin-top: 0.6rem;
}

.paycheck-page .row-actions {
  display: flex;
  gap: 0.4rem;
}

.paycheck-page .row-actions .button {
  padding: 0.3rem 0.6rem;
  font-size: 0.78rem;
}

.paycheck-page tr.is-editing td {
  background: var(--surface-2);
}

.paycheck-notes-cell {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.paycheck-current {
  margin-top: 0.6rem;
}

/* Each policy's sentence reads its boxes back under their grid (the match, the employer's HSA
   deposit, the split's paystub hint): a .form-field-note set a step clear of the boxes. */
.paycheck-form .paycheck-match-words {
  margin-top: 0.45rem;
}

/* The optional split behind a disclosure (2026-09-13 polish spec §11), after the five groups and
   spaced like one. Its summary reads in sentence case, as the group titles above it do. */
.paycheck-form .paycheck-split {
  margin-top: 0.85rem;
}

.paycheck-form .paycheck-split > summary {
  letter-spacing: normal;
  text-transform: none;
}

/* Notes, the inset's full width under the split. */
.paycheck-form .paycheck-notes {
  margin-top: 0.85rem;
}

/* Save feedback belongs to the form's foot (.form-inset-foot): the buttons keep one line each, and
   a validation error takes a line of its own. */
.paycheck-form-actions .button { white-space: nowrap; }
.paycheck-form-actions .error-banner { flex-basis: 100%; margin: 0; }
```

What each removal hands over to the grammar (spec §1.3, §1.4):
- **Removed, now the grammar's job:**
  - the form's grid becomes `.form-fields`;
  - the upper-case, letter-spaced 0.72rem labels become `.form-field`'s sentence case;
  - the left-aligned UI-font select and Notes box become `.form-inset` `select.field-input` and `input.field-input:not([inputmode])`;
  - the bordered `.paycheck-match` fieldsets become `.form-group`;
  - `.paycheck-count-field` and `.paycheck-field-note` become `div.form-field` and `.form-field-note`;
  - `.paycheck-form-actions`' flex row becomes `.form-inset-foot`.
- **Kept, because it serves the history:** `.row-actions`, `tr.is-editing td`, `.paycheck-notes-cell` and `.paycheck-current`.
- **Kept, because it is the page's own:** the foot's `.button` nowrap and `.error-banner` line.
- **New:** five spacings (`.paycheck-page .form-rules`, `.paycheck-form`, `.paycheck-form .paycheck-match-words`, `.paycheck-form .paycheck-split`, `.paycheck-form .paycheck-notes`) and the split summary's sentence case (`.paycheck-form .paycheck-split > summary`).

- [ ] **Step 7: Run both files and watch them pass**

Run: `npx vitest run src/pages/PaycheckPage.test.tsx src/pages/paycheckCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS, `Tests  118 passed (118)`.

- [ ] **Step 8: Type-check, lint and run the neighbours**

Run: `npx tsc -p tsconfig.app.json --noEmit`. Expected: exit 0, no output.

Run: `npx eslint src/pages/PaycheckPage.tsx src/pages/PaycheckPage.test.tsx src/pages/paycheckCss.test.ts`. Expected: exit 0, no output.

Run: `npx vitest run src/components/formGrammar.test.ts src/components/surfaceGrammar.test.ts src/components/feedback/feedbackCss.test.ts src/components/tableScrollCss.test.ts src/components/feedback/formInset.test.tsx --minWorkers=1 --maxWorkers=1`. Expected: PASS.
- `formGrammar.test.ts` checks that `.form-rules` comes after every bare `.drill-hint` rule in panels.css. This task only scopes a page rule (`.paycheck-page .drill-hint:not(.form-rules)`), which that check ignores.

- [ ] **Step 9: Commit**

```bash
git add src/pages/PaycheckPage.tsx src/pages/PaycheckPage.css src/pages/PaycheckPage.test.tsx src/pages/paycheckCss.test.ts
git commit -F - <<'EOF'
feat(paycheck-profiles): the inset's title row, grouped fields and foot; the page's form rules give way to the grammar

The profile form reads "New profile" or "Edit profile" with its mode words, then Pay, Contributions,
Withholding & benefits and the two employer policies as titled groups in the fields' own order,
the split, Notes, and a foot of submit, Cancel or Close, then the status. The page's grid, upper-case
labels and field overrides go; the rules line takes the grammar's measure.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 4: The history fades under its pinned actions; fifteen columns, counted right

Spec §3.1: the table "gets the scroll-edge fade the page's `useScrollEdges` already drives, so the columns under the pinned actions show they continue", and "the stale 'twelve columns' comment becomes fifteen".
- The columns: Effective, then 11 numeric (Salary, Periods, Traditional, Roth, After-tax, ESPP, Withholding, Withholding (fed), Withholding (state), Dental & vision, HSA), then HSA coverage, Notes and the actions. That is 15 columns, 11 of them numeric.
- `.paycheck-scroll` stays mounted from the first render. Task 1 moved it whole, so its unconditional `<div className="paycheck-scroll" ref={scrollRef}>` is untouched.

**Files:**
- Modify: `src/pages/PaycheckPage.css`: the comment at line 119 after Task 3 (116 at `0c4321e3`), and a new block after `.paycheck-scroll .data-table { … }` (lines 124–126 after Task 3).
- Modify: `src/pages/PaycheckPage.tsx`: the comment at line 997 after Task 3.
- Test: `src/pages/paycheckCss.test.ts`: a second describe.

- [ ] **Step 1: Write the failing pins**

Append to the end of `src/pages/paycheckCss.test.ts`, after a blank line:

```ts

describe('PaycheckPage.css — the history’s right edge (2026-12-08 manage tabs redesign spec §3.1)', () => {
  // panels.css masks a scroller's hidden edge, but not the side a pinned column holds: the history's
  // actions are pinned right, so nothing said the columns under them run on. useScrollEdges already
  // flags the scroller (data-scroll-more); the pinned cells now fade the columns that pass under them.
  it('fades the columns that run on under the pinned actions while more lie to the right', () => {
    const fade = declarationsFor('.paycheck-scroll[data-scroll-more~="right"] td.row-actions::before')
    expect(declarationsFor('.paycheck-scroll[data-scroll-more~="right"] th:last-child::before')).toBe(fade)
    expect(fade).toContain("content: '';")
    expect(fade).toContain('position: absolute;')
    expect(fade).toContain('top: 0;')
    expect(fade).toContain('bottom: 0;')
    // Clear of the pinned column's 1px hairline (panels.css's box-shadow), which stays drawn.
    expect(fade).toContain('right: calc(100% + 1px);')
    expect(fade).toContain('width: 1.75rem;')
    expect(fade).toContain('background: linear-gradient(to right, transparent, var(--surface));')
    expect(fade).toContain('pointer-events: none;')
    // The row in edit paints --surface-2, its pinned cell too, so its fade ends there.
    expect(declarationsFor('.paycheck-scroll[data-scroll-more~="right"] tr.is-editing td.row-actions::before')).toContain(
      'background: linear-gradient(to right, transparent, var(--surface-2));',
    )
  })

  it('counts the history’s columns as they are', () => {
    expect(raw).toContain('Fifteen columns, eleven of them numeric')
    expect(raw).not.toContain('Twelve columns')
    expect(readFileSync(path.resolve(__dirname, 'PaycheckPage.tsx'), 'utf8')).not.toMatch(/twelve columns/i)
  })
})
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run src/pages/paycheckCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, `Tests  2 failed | 4 passed (6)`:
- "fades the columns that run on…": `Error: no .paycheck-scroll[data-scroll-more~="right"] td.row-actions::before rule`;
- "counts the history’s columns as they are": `AssertionError: expected '/* Page-scoped rules ONLY (EsppPage.c…' to contain 'Fifteen columns, eleven of them numer…'`.

- [ ] **Step 3: Implement the CSS**

In `src/pages/PaycheckPage.css`, replace the comment line:

```css
/* Twelve columns, nine of them numeric: scroll the table, never the page. */
```

with:

```css
/* Fifteen columns, eleven of them numeric: scroll the table, never the page. */
```

Then, after the block

```css
.paycheck-scroll .data-table {
  white-space: nowrap;
}
```

and before `/* The card's rules line (.form-rules zeroes .drill-hint's margin): …`, insert (with a blank line on each side):

```css
/* The cue that the columns run on under the pinned actions (2026-12-08 manage tabs redesign spec
   §3.1). panels.css masks a scroller's hidden edge, but not a side a pinned column holds — the
   pinned cells would cover the fade — so here the pinned cells draw it: a strip fading into their
   own surface over the columns sliding under them, while useScrollEdges says more lie to the right.
   It stops clear of the column's 1px hairline (panels.css's box-shadow), which stays drawn. */
.paycheck-scroll[data-scroll-more~="right"] td.row-actions::before,
.paycheck-scroll[data-scroll-more~="right"] th:last-child::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  right: calc(100% + 1px);
  width: 1.75rem;
  background: linear-gradient(to right, transparent, var(--surface));
  pointer-events: none;
}

/* The row in edit paints --surface-2, its pinned cell too (below). */
.paycheck-scroll[data-scroll-more~="right"] tr.is-editing td.row-actions::before {
  background: linear-gradient(to right, transparent, var(--surface-2));
}
```

Why it works:
- panels.css:390–397 pins `.data-table td.row-actions` and `.data-table:has(td.row-actions) th:last-child` with `position: sticky; right: 0`, so they are the containing block of the absolutely placed `::before`.
- They paint `--surface` and draw their 1px left hairline as `box-shadow: -1px 0 0 var(--border)`.
- panels.css:421–423 masks a scroller's right edge only `:not(:has(.row-actions))`, because a mask would dissolve the pinned buttons too. This strip lies outside the pinned column, over the cells that scroll, so the buttons stay whole.
- `right: calc(100% + 1px)` starts the strip just left of that hairline. It fades from transparent into the cell's own surface over the columns sliding under it.
- `pointer-events: none` keeps the strip from ever stealing a click.

- [ ] **Step 4: Correct the TSX comment**

In `src/pages/PaycheckPage.tsx`, the comment above the "Show the current profile" button:

```tsx
      {/* A SIBLING of the scroller, not a child of it: twelve columns overflow the strip,
```

becomes

```tsx
      {/* A SIBLING of the scroller, not a child of it: fifteen columns overflow the strip,
```

The comment's other two lines are unchanged.

- [ ] **Step 5: Run both files and watch them pass**

Run: `npx vitest run src/pages/PaycheckPage.test.tsx src/pages/paycheckCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS, `Tests  120 passed (120)`.

- [ ] **Step 6: Type-check, lint and run the scroll neighbours**

Run: `npx tsc -p tsconfig.app.json --noEmit`. Expected: exit 0, no output.

Run: `npx eslint src/pages/PaycheckPage.tsx src/pages/paycheckCss.test.ts`. Expected: exit 0, no output.

Run: `npx vitest run src/components/tableScrollCss.test.ts src/components/surfaceGrammar.test.ts --minWorkers=1 --maxWorkers=1`. Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/pages/PaycheckPage.css src/pages/PaycheckPage.tsx src/pages/paycheckCss.test.ts
git commit -F - <<'EOF'
fix(paycheck-profiles): the history fades under its pinned actions; fifteen columns, counted right

panels.css masks a scroller's hidden edge only where no column is pinned, and Profiles pins both
sides. The pinned actions now draw a fade over the columns that run on under them while
useScrollEdges says more lie to the right. The stale "twelve columns" comments become fifteen.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

### Task 5: The guide's Paycheck lines

Spec §3.1 and §5:
- The guide's "The form opens pre-filled…" and "Profiles opens with the form filled and focused" become true sentences about "+ New profile".
- Steps that type into the form gain the slot first, using the guide's verb "Press".
- The label fence holds: every bold label exists in the source.

This lane owns only the Paycheck steps in `pages-income.tsx` (the Comp and ESPP steps in the same file belong to the Comp lane), and the Paycheck sentence in `reference.tsx`.

**Files:**
- Modify: `src/guide/content/pages-income.tsx`: lines 22, 24, 36, 85 and 96.
- Modify: `src/guide/content/reference.tsx`: lines 234–236.
- Test: `src/guide/guideContent.test.ts`: a new describe before line 287.

- [ ] **Step 1: Write the failing test**

In `src/guide/guideContent.test.ts`, insert this after the closing `})` of `describe('guide content — the Projection card claims no direction it cannot know', …)` (line 285) and its blank line. It goes before the comment `// After a comp review (2026-12-06 comp review spec §9): …` (line 287):

```ts
// Paycheck → Profiles lists the history first and opens its form from "+ New profile" (2026-12-08
// manage tabs redesign spec §3.1, §5): the steps that typed straight into an always-open form start
// at the slot now, and Apply opens the New profile form filled in.
describe('guide content — Paycheck → Profiles opens its form from + New profile (2026-12-08 spec §3.1)', () => {
  afterEach(cleanup)

  it('the add, carry-forward and split steps start at the slot', () => {
    expect(taskText('paycheck-profile-add')).toContain('Press **+ New profile**, then fill **Effective date**')
    // The two policies are groups in the form, not things to open.
    expect(taskText('paycheck-profile-add')).toContain('Fill **Employer 401(k) match** and **Employer HSA contribution**')
    expect(taskText('paycheck-profile-add')).not.toContain('Open **Employer 401(k) match**')
    expect(taskText('paycheck-profile-carry-forward')).toContain('Press **+ New profile** — the form opens under the history')
    expect(taskText('paycheck-profile-carry-forward')).not.toContain('The form opens pre-filled')
    expect(taskText('paycheck-withholding-split')).toContain('Press **+ New profile** (or a row’s **Edit**), open the disclosure')
  })

  it('Apply opens the New profile form, filled in, with the date focused', () => {
    expect(taskText('paycheck-apply-scenario')).toContain('Profiles opens its **New profile** form, filled in, with the date focused')
    expect(taskText('paycheck-apply-scenario')).not.toContain('with the form filled and focused')
  })

  it('the sandboxes card says which form Apply opens', () => {
    const card = allCards.find(({ card }) => card.id === 'ref-sandboxes')?.card
    expect(card).toBeDefined()
    const text = render(createElement(MemoryRouter, null, card?.body)).container.textContent ?? ''
    expect(text).toContain('Paycheck opens its New profile form already filled in, and you press its own Add profile')
  })
})

```

`afterEach`, `cleanup`, `render`, `createElement`, `MemoryRouter`, `allCards` and `taskText` are already imported or defined in the file (lines 3–6, 76, 83).

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/guide/guideContent.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, `Tests  3 failed | 25 passed (28)`:
- "the add, carry-forward and split steps start at the slot": `expected 'Fill **Effective date**, **Annual sal…' to contain 'Press **+ New profile**, then fill **…'`;
- "Apply opens the New profile form, filled in, with the date focused": `expected 'Press **Save as profile effective <da…' to contain 'Profiles opens its **New profile** fo…'`;
- "the sandboxes card says which form Apply opens": `expected 'The three sandboxesPaycheck → Try cha…' to contain 'Paycheck opens its New profile form a…'`.

- [ ] **Step 3: Rewrite the five Paycheck steps**

In `src/guide/content/pages-income.tsx`:

Line 22 (task `paycheck-profile-add`):

```tsx
          'Fill **Effective date**, **Annual salary** and **Pay periods per year** — the form refuses to save without all three.',
```

becomes

```tsx
          'Press **+ New profile**, then fill **Effective date**, **Annual salary** and **Pay periods per year** — the form refuses to save without all three.',
```

Line 24 (same task). The two policies are always-visible groups now, not things to open, and "Fill" is the verb that task's first step already uses:

```tsx
          'Open **Employer 401(k) match** and **Employer HSA contribution** for the employer side.',
```

becomes

```tsx
          'Fill **Employer 401(k) match** and **Employer HSA contribution** for the employer side.',
```

Line 36 (task `paycheck-profile-carry-forward`):

```tsx
          'The form opens pre-filled from the newest profile, with an empty date and no note.',
```

becomes

```tsx
          'Press **+ New profile** — the form opens under the history, pre-filled from the newest profile, with an empty date and no note.',
```

Line 85 (task `paycheck-apply-scenario`):

```tsx
          'Press **Save as profile effective <date>…** — Profiles opens with the form filled and focused.',
```

becomes

```tsx
          'Press **Save as profile effective <date>…** — Profiles opens its **New profile** form, filled in, with the date focused.',
```

Line 96 (task `paycheck-withholding-split`):

```tsx
          'Open the disclosure and type **Federal withholding %** and **State withholding %** from a paystub.',
```

becomes

```tsx
          'Press **+ New profile** (or a row’s **Edit**), open the disclosure and type **Federal withholding %** and **State withholding %** from a paystub.',
```

The longest new step is 147 characters; the limit is 160 (guideContent.test.ts:202).

The label fence (guideContent.test.ts:162) finds each new bold label in the source:
- `+ New profile` in `label="+ New profile"` (Task 1);
- `New profile` in the same string, and in the title `'New profile'` (Task 3);
- `Edit`, `Employer 401(k) match`, `Employer HSA contribution`, `Federal withholding %` and `State withholding %`, which already exist.

- [ ] **Step 4: Rewrite the sandboxes sentence**

In `src/guide/content/reference.tsx`, the "The doors out" paragraph of card `ref-sandboxes` (lines 233–237):

```tsx
          <p>
            Nothing in a sandbox writes. The doors out are explicit and few: Paycheck fills in the profile
            form and you press its own <b className="guide-label">Add profile</b>; Taxes writes input
            overrides after showing you before and after; Projection has no apply at all.
          </p>
```

becomes

```tsx
          <p>
            Nothing in a sandbox writes. The doors out are explicit and few: Paycheck opens its{' '}
            <b className="guide-label">New profile</b> form already filled in, and you press its own{' '}
            <b className="guide-label">Add profile</b>; Taxes writes input overrides after showing you
            before and after; Projection has no apply at all.
          </p>
```

- [ ] **Step 5: Run the guide's tests and the Apply panel's**

Run: `npx vitest run src/guide src/components/paycheck/TryItPanel.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: PASS, `Test Files  12 passed (12)` and `Tests  102 passed (102)`. This includes the label fence, the 160-character limit, the link fence and the new describe.

- [ ] **Step 6: Lint**

Run: `npx eslint src/guide/content/pages-income.tsx src/guide/content/reference.tsx src/guide/guideContent.test.ts`. Expected: exit 0, no output.

- [ ] **Step 7: Commit**

```bash
git add src/guide/content/pages-income.tsx src/guide/content/reference.tsx src/guide/guideContent.test.ts
git commit -F - <<'EOF'
docs(guide): Paycheck → Profiles opens its form from "+ New profile"

The add, carry-forward and withholding-split steps start by pressing "+ New profile"; the employer
policies are groups to fill, not things to open; Apply opens the New profile form filled in with
the date focused, and the sandboxes card says so.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
```

---

## Every existing test this lane affects

All of them were found with grep, not estimated.

**`src/pages/PaycheckPage.test.tsx`.** These are the tests that touch the form. The search was over each test's body:

```bash
grep -n "findByLabelText('Effective date')\|field(\|type(\|'Add profile'\|'Save profile'\|Cancel the profile edit\|paycheck-form\|findAllByLabelText\|getByLabelText\|No employer match\|Withholding split (optional)\|Counts only with family\|activeElement" src/pages/PaycheckPage.test.tsx
```

The file has 97 tests at `0c4321e3`. 58 of them match.
- **43 change**, every one in Task 1 Step 1's table, with the exact edit and the reason for each.
  - 30 type into the form; one more (L800) only presses Add profile by role; 12 only read the form's boxes or notes.
  - #12 (L921, "says when an ESPP rate can change…") changes again in Task 3 Step 1: its class pin follows the grammar.
  - #17 (L1016) is rewritten whole in Task 1 Step 1.
- **15 touch the form and stay as written:**
  - L336 "reveals the profile effective date and returns Escape to its row". An Edit: `editing` shows the inset, and its reveal and its Escape-cancel run as before.
  - L346 "restores the original profile id and focuses it after its reload". Delete and Undo: the caret goes to the restored row's Edit.
  - L531 "refetches the breakdown for the profile whose row is chosen" and L1437 "lets only the NEWEST of two overlapping breakdowns land". These use `findByLabelText('Effective date')` only to wait for the list, and label queries still find a closed form's boxes. They never type.
  - L710 "PATCHes the FULL profile shape, never a delta", L750 "treats a blanked optional money box as a real zero" and L873 "keeps a stored rate outside the plan's range editable while it goes back unchanged". Edits: the inset shows for them, and Save profile is found by role.
  - L771 "deletes a profile instantly without a native confirm" and L783 "falls back to the server default when the profile on screen is deleted". Deletes with a neighbour: unchanged landings.
  - L1264 "shows the stored withholding split in the history table" and L1362 "pins the identity column and the row actions of the history scroller (spec §7)". Table cells and classes only.
  - L1505 "names the sankey for assistive tech…". Its label query is the chart's.
  - L1632 "Apply from Try it pre-fills the profile form and leaves it ready to save", L1649 "never hands one person’s applied scenario to another person’s form" and L1676 "drops an applied seed when the household lands and re-scopes the profile list". The Apply tests stay as written (spec §3.1). The Apply mount opens the form (`initiallyOpen`). The two remount tests read the remounted, closed form's values by label to prove the seed was dropped. They type nothing.
- **39 do not touch the form.** They cover the waterfall, the Summary row, the flow card, pace, the snapshot cache, shell scope and person switching.
- **Red runs only:** the seven knock-on failures listed in Task 1 Step 4. Each needs no change.

**Other test files.** The search for any test that pins the moved or removed markup or CSS:

```bash
grep -rln "paycheck-form\|paycheck-match\|paycheck-split\|paycheck-count-field\|paycheck-field-note\|paycheck-notes\|paycheck-current\|PaycheckPage.css" src --include=*.test.ts --include=*.test.tsx
```

It finds only `src/pages/PaycheckPage.test.tsx`. No CSS pin of the page existed before, and `src/pages/paycheckCss.test.ts` is new (Tasks 3–4).

**The guide's tests (`src/guide/guideContent.test.ts`):**
- The label fence, "every **Label** in a step or a watch line is text that exists somewhere in the UI" (line 162), is affected by Task 5's new labels. It passes because Task 1 puts `label="+ New profile"` in the source.
- The Where-path fence (line 173) is not affected: the `where` strings do not change.
- The 160-character limit (line 202) is affected; the longest new step is 147 characters.
- The content tests are the new describe (Task 5). No existing content test quotes the five old sentences.

**Other neighbours:**
- `src/components/paycheck/TryItPanel.test.tsx:267` presses "Save as profile effective…" on the panel alone. It is unaffected, and runs in Task 5 Step 5.
- On the scratch copy with the final code, these neighbours pass unchanged (10 files, 106 tests):
  - `src/components/feedback/formInset.test.tsx`
  - `src/components/formGrammar.test.ts`
  - `src/components/surfaceGrammar.test.ts`
  - `src/components/feedback/feedbackCss.test.ts`
  - `src/components/tableScrollCss.test.ts`
  - `src/components/tileRowCss.test.ts`
  - `src/components/tileRowFence.test.ts`
  - `src/components/PageSkeleton.test.tsx`
  - `src/components/skeletonMetrics.test.ts`
  - `src/components/feedback/noNativeConfirm.test.ts`

**The count:** 43 existing tests change, all in `src/pages/PaycheckPage.test.tsx`.

## Layout risks

These are for the controller's screenshots at 1440, 1280 and 1024, dark and light. The implementer does not check them.

1. **Grid tracks.** `.form-fields` is `repeat(auto-fill, minmax(11rem, 1fr))` inside a raised inset (padding 0.85rem 1rem) inside the card. The estimate is about 5 tracks at 1440, 4 at 1280 and 3 at 1024.
   - Pay (3 boxes), the employer HSA group (3) and the split (2) leave empty tracks on the right at 1440.
   - Contributions, Withholding & benefits and the match (4 each) wrap to a second row at 1024.
2. **Long labels wrap at the narrowest track (176px at 0.78rem).** "Per additional covered individual" (33 characters) and "Additional individuals covered" (30) probably take two lines.
   - Their boxes then sit lower than "Employer HSA per year"'s. The grid aligns to the start, so only their own boxes move.
   - `.form-field-wide` is the spec's remedy if the screenshots call for it.
3. **The ESPP advisory** (151 characters) runs about 5–6 lines under the ESPP box at a 176–204px track, which makes the Contributions row tall. The boxes beside it stay put (`align-items: start`).
   - `.form-field-wide` on that one field would put the box and its note on a full-width row of their own instead.
4. **The fade sits on `td.row-actions`, which `.paycheck-page .row-actions` sets to `display: flex`.** That is pre-existing, and the cell stays sticky.
   - The strip spans the cell's own box. That is the row's height while the actions cell is the row's tallest cell, as it is today: the table is `nowrap`, and Notes ellipsize.
   - A taller cell elsewhere in a row would show a shorter strip.
5. **The saved-row flash.** `useRecordFeedback`'s wash animates cell backgrounds. The strip's gradient ends in the static `--surface`, or `--surface-2` on the row being edited. So for the wash's duration a ~1.75rem seam may show where the strip meets the washed cells.
6. **Very narrow scrollers.** When the scroller is narrower than the identity column plus 1.75rem plus the actions column, the sticky identity column (z-index 1) paints over the strip. This happens only at extreme widths.
7. **Two button rows under the table.** When a row is pinned, "Show the current profile" and the slot stack as two rows (each 0.6rem apart). The slot is dashed; the current-profile button is a plain `.button`.
8. **An empty history.** The scroller is a zero-height `overflow-x: auto` box, a block formatting context, so margins do not collapse through it. The rules line's 0.5rem and the form's 0.6rem make about 1.1rem between the rules line and the form.
9. **Notes runs the inset's full width**, under the split. At 1440 that is a very long single-line box, which matches the spec ("spanning the full width").
10. **The foot.** Submit, Cancel or Close, then the status words, all sit on one line. A failed save's banner takes the next line (`flex-basis: 100%`). In edit mode that line is Save profile, Cancel, then "Unsaved changes" or "Saved ✓".
11. **Escape.** In add mode, Escape on the date box or the HSA coverage select closes the inset at once, keeping the draft. An AmountInput claims its own first Escape to revert its cell. This follows the spec and is noted for the screenshots' interaction pass.
12. **Pre-existing, unchanged.**
    - `portfolio.css:79,85` styles every `.row-actions button` app-wide, and the Profiles row buttons pick that up.
    - `.paycheck-scroll`'s `overflow-x: auto` clips the table when printed.

## Self-review

### 1. Spec coverage

| Spec | Where in this plan |
|---|---|
| §3.1 order: rules line → table → "+ New profile" → inset | Task 1 5c–5d. Test "lists the history first…" |
| §3.1 title "New profile" + "starts as a copy of the latest profile" (or, on an Apply mount, "starts from the changes you tried") / "Edit profile" + the row's date | Task 3 5a, 5a′, 5c. Tests "draws a title row…", "titles an Edit…", "says an Apply’s form…", "names no source…" |
| §3.1 groups in today's DOM order; ESPP note under its box; two fieldsets as groups; split; Notes full width | Task 3 5a, 5c, 6b. Tests "keeps every box in today’s DOM order", "draws a title row…", the ESPP pin |
| §3.1 open rule in ProfilesPanel: open on an Apply mount or with no rows | Task 1 5b. Tests "mounts open on an Apply…", "shows the form as an empty history’s empty state…" |
| §3.1 the table's fade; `.paycheck-scroll` mounted from the first render; "twelve" → fifteen | Task 4 (pins). Task 1 moves the scroller whole |
| §3.1 the 7 form-only fields stay reachable through Edit | An Edit shows the inset. Test "shows the form for an Edit…" |
| §3.1 ~30 tests click "+ New profile" first | Task 1 Step 1 (43, each listed) |
| §3.1 Apply and Edit tests stay as written | Apply tests untouched; pure Edit tests untouched; L899 and L990 change (Open question 1) |
| §3.1 the guide's two sentences | Task 5 Step 3 (lines 36 and 85) |
| §1.1 rules line `.form-rules` | Task 3 5b, 6a. Pin "gives the rules line the grammar’s measure…" |
| §1.1 slot "+ New profile" (written out), "· draft kept" | Task 1 5d. Test "closes on Close with the draft kept…" |
| §1.1 inset `.form-inset.form-inset-raised`: title row, groups, foot with `FormInsetClose` | Tasks 1 and 3 |
| §1.2 hidden, never unmounted | Task 1 5e |
| §1.2 slot `onOpen` focuses the box an Edit focuses, through the same helper | Task 1 5d. Test "opens from…" |
| §1.2 an Edit shows the inset; when it ends, it falls back to the add-mode state | Tests "shows the form for an Edit…", "goes back to add mode, still open…" |
| §1.2 after an add: stays open, caret to the first field | Rewritten L1016 test. Test "shows the form as an empty history’s…" (stays open after the first add) |
| §1.2 Close is `FormInsetClose`, queried by its full name | Task 1 5f. Every Close query uses "Close the new profile form" |
| §1.2 focus never falls with the inset (foundation); no per-page hold; a test that an edit's save never leaves `<body>` | Tests "never leaves the caret on <body> when an edit is saved…", "hands the caret to the slot on Cancel…" |
| §1.2 Escape in add mode | Test "closes on Escape in add mode…" |
| §1.2 delete while closed → slot; emptied list → the form shown first | Task 2. Test "opens the form, the caret on Add profile…" (Open question 2) |
| §1.2 the flag beside `editingId`; `empty` only once loaded; `initiallyOpen` on Apply | Task 1 5b (the panel mounts only inside a loaded `Feed`) |
| §1.2 hooks lint: `inset` whole; destructure `shown` | Task 1 5b, 5d, 5f |
| §1.3 `.form-group`, `.form-group-title`, `.form-fields`, `.form-field`, `.form-field-note`; unique titles; existing legends kept | Task 3 5c. Grep in Decision 1 |
| §1.3 one-group insets have no fieldset | Not applicable: five groups |
| §1.3 sentence-case labels; remove the page's upper-casing | Task 3 6b. Pin "drops the rules the grammar now makes" (`.paycheck-form label`) |
| §1.3 controls: one height; figures keep `inputmode`; dates, words and selects in the UI font; page overrides removed | Task 3 6b removes `select.field-input` and `.span-2 .field-input`. Pay periods and the count keep `inputMode="numeric"` |
| §1.4 foot: existing submit, Cancel and status, plus Close; submit inside the form; no `.form-actions` | Task 3 5c, in the coordinator's order. Test "lines up the foot…" |
| §1.5 Paycheck's rules line is the existing two sentences | Task 3 5b |
| §1.6 Paycheck Apply: `initiallyOpen`; the on-mount focus unchanged | Task 1 5b. Test "mounts open on an Apply…" |
| §1.6 links that only reach the card (the Summary empty card's "Add a profile") | Unchanged. It shows Profiles, where an empty history's form is already open. Grep: `paycheck-effective-date` is focused only at :576 (Apply), :587 (Edit) and :793 (add save) |
| §4 TDD: slot opens and closes; Edit opens and closes; empty opens; entry points land; focus never `<body>` | Task 1's eleven tests and Task 2's |
| §4 CSS pins | `src/pages/paycheckCss.test.ts` (Tasks 3–4) |
| §5 guide: "Press **+ New profile**, then …"; the fence holds | Task 5 |

Spec §1.2's emptied-list fallback ("the first field") is kept as Paycheck's existing submit. See Open question 2.

### 2. Placeholder scan

- No "TBD", "TODO", "similar to" or "add error handling".
- Every code step carries its code, and every run carries its command and the result observed on the scratch copy.
- The "≈ line" references give the anchor text beside them, because earlier tasks shift lines.

### 3. Type consistency

- **Test helpers.** `profileForm`, `newProfileSlot` and `openNewProfile` are defined in Task 1 Step 2 and used in Tasks 1–3. `slotRow` is defined at the top of the new describe and used by its tests in Tasks 1–2.
- **`useFormInset`'s `FormInset` at `0c4321e3`.** `inset` and `shown` come in Task 1; `slotRef` joins the destructuring in Task 2. `FormAddSlot` takes `{ inset, label, draftKept, onOpen }` and `FormInsetClose` takes `{ inset, what }`.
- **Task 3.** `pctBox` takes `{ field: PctField; label: string }`, the element type of `PCT_FIELDS`. `mode` is `string | null`.
- **Task 2.** `focusAfter`'s closure returns `slotRef.current` (`HTMLButtonElement | null`) or the original target. `tsc` passes after each task.
- **Test names** referred to across tasks are spelled identically. For example, "opens the form, the caret on Add profile, when the last row is deleted" is in Task 1, Task 2's insertion point and Task 3's.

## Open questions

1. **Spec §3.1 says the Edit tests stay as written.** Two tests that mix an Edit with the add form change anyway.
   - L899, "holds a CHANGED rate to the range on an edit and on a new profile": its first half adds a new profile, so it opens the slot first. Its Edit half is untouched.
   - L990, "reseeds the form from the row that is newest AFTER the save": after an edit's save the form now closes, because the Edit began with it closed. The test then finds Add profile by role, so it opens the slot after the reseed check.
   - Their assertions are otherwise unchanged. The pure Edit tests (L336, L710, L750, L873) and the Apply tests (L1632, L1649, L1676) stay as written.
2. **Spec conflict: where a delete lands once the list is empty.** Spec §1.2 says "the form's first field". Paycheck's existing fallback (`useRecordFeedback.focusAfterDelete`) is the form's submit, Add profile, which is today's landing.
   - The emptied list shows the form before the focus runs, so the plan keeps Add profile (test "opens the form, the caret on Add profile, when the last row is deleted").
   - Moving it to the date would change an existing focus landing, and `useRecordFeedback`, which Comp shares. Decide whether to keep it (as planned) or move it.
3. **Cancel on an edit whose row has left the list** (deleted elsewhere, then reloaded).
   - Today the caret lands on Add profile, `focusRow`'s fallback.
   - Now that submit hides with the inset, and the hook moves the caret to the slot (test "hands the caret to the slot on Cancel…"). This follows the foundation and the coordinator's "no per-page hold".
   - It is a changed landing in an edge case, never `<body>`.
4. **Close and the hook's Escape are not gated by `busy`; the edit's Cancel is.** Closing mid-save hides "Saved ✓" or the error inside the closed foot, and a failed save's `focusNamedError` then aims at a hidden box, so the caret stays on the slot. A fix would be a hook option (for example `closable && !busy`), which is foundation territory, so it is not planned.
5. **The mode words.** "starts as a copy of the current one" uses the rules line's own words (spec §3.1), but:
   - "current" is the newest-dated row (`latestOf`), which can be future-dated while the breakdown shows the profile in force today;
   - on an Apply mount the form holds the scenario, not a copy;
   - they are left out for an empty history.
   Keep them (as planned), or show different words on an Apply mount. The latter is a small cosmetic change: `initialForm !== undefined` in `mode`.
6. **Two checks only a browser can make** (jsdom focuses hidden elements and ignores `inert`):
   - After an Edit pressed with the inset closed, the caret should land on the date. This relies on React committing `editingId` before `useRecordFeedback.reveal`'s microtask, which spec §1.2 says it does.
   - After an edit's save, the row's Edit button is `inert` while busy. If the browser refuses it, the caret should wait on the slot (the hook) until the reload's focus on the saved row lands, and never fall to `<body>`.
7. **The split disclosure's summary** is set in sentence case inside the inset (a page rule over `disclosure.css`'s eyebrow look), so it reads like the group titles. If the controller prefers the shared Disclosure look, drop that one rule and its pin.
8. **The guide's "Open **Employer 401(k) match** and **Employer HSA contribution** for the employer side." becomes "Fill …".** They are always-open groups now. Spec §3.1 names only the two sentences about the form opening, so this is a third change, inside the lane's own Paycheck steps.
9. **`reference.tsx`'s "Paycheck fills in the profile form" was still true.** It is rewritten to name the New profile form, because the dispatch assigned the line. It could be left alone.
10. **Merge risk.** The Comp and Settings lanes also add describes to `guideContent.test.ts`. This lane inserts at line 287, after the Projection describe, so expect adjacent hunks and an easy merge.
11. **The Profiles skeleton** (PaycheckPage.tsx:1668, `height: 240`) is not re-measured. The loaded card is now shorter with the form closed, and taller for an empty history. Spec §4 re-measures the skeletons it names; Paycheck's could join the controller's re-measure.
12. **No left-edge fade.** The identity column is pinned as well, and the spec asks only for "the columns under the pinned actions".
13. **Stale comments outside this lane.** `src/pages/EsppPage.css:76` and `src/pages/EsppPage.tsx:504` cite "PaycheckPage.css's .paycheck-count-field shape", which Task 3 removes. They belong to the ESPP page: a comment-only fix for its owner.
14. **A pre-existing path to `<body>`, unchanged.** If the household lands after an Apply mount, the panel remounts and drops the seed, and the focused date unmounts with it. The hook cannot help, because the inset unmounts rather than hides. This lane neither causes nor fixes it.

## Controller decisions (2026-12-08)

These settle the open questions above. Where one changes this plan, the plan text above already says so.

1. **Accepted.** Open L899 and L990 as described.
2. **Keep Add profile** as the fallback once the list is empty (today's landing, shared with Comp through `useRecordFeedback`). The spec's "first field" yields to the existing landing here.
3. **Accepted.** The slot takes the caret on that Cancel edge case.
4. **Fixed in the foundation** (`ba97141f`, your base): pass `busy: saveState.status === 'saving'` (the code in Task 1 5b), with the test "holds Close and Escape while the new profile saves…" (Task 1 Step 3). Task 1 Step 4's red run therefore has one more failing test than its "Expected" line says: this one, failing on `/^\+ New profile/` like its neighbours.
5. **Changed.** Add mode reads "starts as a copy of the latest profile". An Apply mount reads "starts from the changes you tried" until the form is next refilled from a row (Task 3 5a and 5a′, test "says an Apply’s form starts from the changes tried…"). Task 3's red run gains that test. The rules line's own sentences stay word for word.
6. **The controller's** real-browser checks.
7. **Keep** the sentence-case summary.
8–10. **Accepted** as planned.
11. **Leave the skeleton height alone.** The controller re-measures it on production data.
12. **Accepted.**
13. **Leave the ESPP comments.** The controller fixes them, comment-only, at integration.
14. **Unchanged.** It goes in the final report as a pre-existing path.

Base: the lane branches from `ba97141f`, which adds only the `busy` option to `0c4321e3`'s foundation and touches no Paycheck file. Every other "Expected" holds.
