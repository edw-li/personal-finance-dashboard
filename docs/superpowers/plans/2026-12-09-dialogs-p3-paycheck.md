# Dialog surfaces — lane P3 "Paycheck" — implementation plan (2026-12-09)

**Goal:** Paycheck → Profiles' add/edit profile form moves from the batch-2 inset under the history into a
centered form dialog, size `l`, opened by **+ New profile**, a row's **Edit**, and Try changes' **Save as
profile effective {date}…** (Apply). Spec row §4 #10, as amended by §10. Nothing else on the page changes.

**Spec:** `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` — §3.3 (`useFormDialog`), §4 row #10,
§7 (invariants), §10.1 (C1/D15, C2, C7, I5, I6/D16, I7), §10.3 (CSS through a page ancestor), §10.4.
**Foundation as built:** `src/components/feedback/useFormDialog.ts`, `src/components/dialog/Dialog.tsx`,
`src/components/feedback/FormAddSlot.tsx`, `src/components/feedback/reveal.ts` (`blurActiveInside`),
`src/components/portfolio/useRecordFeedback.ts` (landings wait for the dialog layer),
`src/testing/realisticFocus.ts`. F1's notes: `scratchpad/dialogs/f1-notes.md`.

**Tech:** React 19 + TypeScript strict, Vitest 3 + Testing Library on jsdom without jest-dom (assert `.hidden`,
`getAttribute`, `document.activeElement`, `closest('[hidden]')`), plain CSS, ESLint with the React Compiler rules.

## Working rules

- Worktree `C:/Users/edyli/personal-finance-dashboard/.worktrees/dialogs-p3-paycheck`, branch
  `feat/dialogs-p3-paycheck` (from `feat/dialogs` b11fcd17). node_modules is a junction: never delete it.
- My files: `src/pages/PaycheckPage.tsx`, `src/pages/PaycheckPage.test.tsx`, `src/pages/PaycheckPage.css`,
  `src/pages/paycheckCss.test.ts`, and in `src/components/paycheck/` only `TryItPanel.tsx` +
  `TryItPanel.test.tsx` (the Apply trigger's `aria-haspopup`). Never `paycheckSankeyOptions.ts`, never
  `src/components/dialog/**`, `src/components/feedback/**`, the provider, `panels.css`, `src/guide/**`.
- Tests per file, `npx vitest run <file> --minWorkers=1 --maxWorkers=1` (PaycheckPage.test.tsx alone while
  iterating); the lane's whole set in ONE process at the end; never the full suite; never two vitest processes.
- `npx tsc -p tsconfig.app.json --noEmit`, `npx tsc -p tsconfig.node.json --noEmit`; `npx eslint <touched>`
  compared with main's output for the same files.
- Cosmetic only (§7): no request, payload or handler-body change beyond the spec's named lines; every id, name,
  button name, field order and figure stays. Invented figures only in committed text.

## What the code does today (main = branch base for my files)

- `ProfilesPanel` (PaycheckPage.tsx:509-1240) holds the form state, `editingId`, `error`, the panel's
  single-flight `busy`, and `useRecordFeedback` (`editorRef`, `saveState`, reveal/focusRow/saved/landing).
- `useFormInset({ formRef, editing, empty: profiles.length === 0, initiallyOpen: initialForm !== undefined,
  busy: saveState.status === 'saving' })` (558-566); `FormAddSlot` with `onOpen` revealing the date (1030-1035);
  `<form hidden={!shown} className="paycheck-form form-inset form-inset-raised">` (1039-1237) with
  `.form-inset-head` (title "New profile"/"Edit profile" + mode words), five groups, the split disclosure keyed
  on `editingId ?? 'new'` (1188-1203), Notes, and the foot (submit, Cancel/Close, SaveStatus, FeedBanner).
- Escape during an edit: `useEscapeCancel(editorRef, cancelEdit, editingId !== null && !busy)` (627).
- A seeded (Apply) mount: an effect scrolls `#paycheck-effective-date` into view and focuses it (594-601).
- The page: the batch-2 Apply choreography — `applyPending` + an effect that re-centres the date a frame after
  the tab switch's scroll restore (1257-1281); `onApply` sets it, switches the tab and puts the seed into the
  tab switch's `startTransition` (1774-1790); the panel remounts keyed on the seed's nonce (1818-1828).
- Submit's success path: `if (editingId !== null) feedback.focusRow(editingId) else date.focus()` (815-817),
  then the reseed, `feedback.saved(next, echo.id, true)`, `setEditingId(null)`, `onChanged()`.
- Delete's `focusAfter` hands the caret to the slot when the fallback (the form's submit) is in a hidden form
  (848-852).

## CSS audit (done before planning; repeatable with the scratchpad tool)

A match-diff of every selector in every stylesheet under `src/` against each element of the open form (states:
add with a draft, edit, a refused add), and against the form's ancestors for inherited properties:
`scratchpad/p3/matchdiff.cjs` over DOM dumps from a throwaway probe test (never committed).

| Rule | Reaches the form inline? | Decision |
|---|---|---|
| `PaycheckPage.css:11` `.paycheck-page .card` | No — nothing in the form is a `.card`; it styles the Profiles card, which stays on the page. | Stays page-scoped. Pinned. |
| `PaycheckPage.css:24` `.paycheck-page .drill-hint:not(.form-rules)` | No — no `.drill-hint` inside the form. | Stays. Pinned. |
| `PaycheckPage.css:154` `.paycheck-page .form-rules` | No — the rules line is the card's, above the history; it stays in the card. | Stays. Pinned (and the rules line pinned outside the dialog). |
| `PaycheckPage.css:158-170` `.paycheck-page .row-actions …`, `tr.is-editing td` | No — table only. | Stays. |
| `PaycheckPage.css:190-212` `.paycheck-form …`, `.paycheck-form-actions .button` | Yes, through the form's OWN class. | Travel with the form into the dialog. Pinned: anchored on the form, and they match in the dialog. |
| `localSections.css:18` `.local-section-panel [id] { scroll-margin-top }` (not my file) | Yes — 17 id'd boxes, through the tab panel. | Not re-anchored: it clears the PAGE's sticky scope row for an in-page scroll; in the dialog the body is the scroller and `revealInDialogBody` does its own arithmetic. Reported. |
| `panels.css:1793` `.form-add-row + .form-inset { margin-top }` | Yes (sibling of the slot row). | Gone in the dialog by design: the dialog body's padding is the frame. |
| `panels.css` `.form-inset`, `.form-inset-raised` frame; `.form-inset-head` | Yes. | Neutralised / hidden by `dialog.css` (`.dialog-body .form-inset`, `.dialog-body .form-inset-head`). `form-inset-raised` is dropped from the form's classes (dead in a dialog; lets integration delete the rule). |
| `panels.css:575` `.loading-dim.is-loading { opacity: var(--busy-dim) }`, the Profiles Feed's reload dim (`shell/Feed.tsx`) | Yes, through an ancestor: inline the form sat inside the Feed's `.loading-dim`, so a profiles reload (after a save or a delete) dimmed it with the table. Opacity composites a subtree rather than being inherited, so the match-diff did not list it (review M3). | No longer reaches the form, because the dialog sits outside that subtree: a reload dims the table behind the scrim, not the form. Intended. |
| Inherited: inline the form inherits only `:root` font-family and `body` color (line-height `normal`); in the dialog `.dialog-body` sets `line-height: 1.5`. | — | Frame-level (dialog.css, F1's file): every `button` in the foot (`button { font: inherit }`, `.button` sets no line-height), every label, legend and policy sentence gets 1.5 instead of normal. Not patched in this lane (a lane-local override would make Paycheck's form differ from the other six lanes' in the same frame). Reported to the controller with the numbers. |

So no PaycheckPage.css rule needs a new selector. The lane pins the reach instead (Task 6).

## Tasks

### Task 1 — this plan (docs commit)

### Task 2 — the tests mount the page as the app does (test-only commit, no behaviour change)

Files: `src/pages/PaycheckPage.test.tsx`.
- `renderPage(entry)` becomes the app's shape (App.tsx): `ToastProvider` > `MemoryRouter` >
  `DetailPanelProvider` > page + `LocationProbe`. Every test that reaches the Profiles tab (the 68
  `render(<MemoryRouter …section=profiles…>)` calls, the five `ToastProvider` variants, and the summary-rendered
  test that opens the form) goes through it. Summary-only tests stay as they are.
- `installRealisticFocus()` for the whole file (beforeEach / afterEach): `focus()` refuses detached, `[inert]`
  and `[hidden]` targets, as a browser does (spec I7).
- Run the file: every test still passes against today's inline inset (proves the harness is faithful before the
  behaviour moves). Any failure is investigated, not papered over.

### Task 3 — RED: the dialog's semantics (tests first)

Files: `src/pages/PaycheckPage.test.tsx`. New and updated tests, each failing against the inline inset:
1. **+ New profile opens a dialog**: `role=dialog` named "New profile", class `dialog-l`, subtitle "starts as a
   copy of the latest profile"; the SAME form element (never unmounted: identity before/after) inside
   `.dialog-body`; caret on `#paycheck-effective-date`; the slot still visible (`.form-add-row` not hidden) with
   `aria-haspopup="dialog"`; Close named "Close the new profile form" in the foot.
2. **Close / Escape / ×** in add mode: the dialog goes, the form is parked (`closest('.dialog-holder')`, hidden),
   the draft is kept and the slot reads "+ New profile · draft kept" and holds the caret; reopening shows the draft.
3. **Edit** opens "Edit profile" with subtitle "effective Jan 1, 2025", no Close; Cancel, Escape and × each end
   the edit (through `onCancelEdit`): the dialog goes and the caret lands on that row's Edit. The row's Edit
   carries `aria-haspopup="dialog"`.
4. **Busy hold**: while the add's save is in flight, Close (aria-disabled), × and Escape all hold; the backdrop
   never closes it.
5. **D15**: an add's successful save closes the dialog; the saved row is revealed, flashed and its Edit focused
   once the list reloads (existing "focuses a newly created profile…" test, now under the dialog); with no
   reload change the caret goes to the slot, never `<body>`; the next "+ New profile" shows the reseeded form
   with an empty date (the old "puts the caret back on the effective date after a save" restated).
6. **A refused save** keeps the dialog open with its banner in the foot (`.form-inset-foot .error-banner`) and
   the caret on the named field.
7. **An edit's save** closes the dialog and the caret is never on `<body>`: the row's Edit takes it.
8. **D10**: a person with no profile: no dialog by itself; the form parked; the slot stands under the empty
   history; pressing it opens "New profile" with no subtitle, salary blank, 24 periods, Close offered. The
   first add closes the dialog and lands on the new row.
9. **Delete focus**: the last row deleted → the form stays closed and the caret goes to the slot (was: the form
   opened and Add profile took it); the neighbour case and the "fallback in the closed form" case unchanged.
10. **Field order** ("keeps every box in today’s DOM order", PaycheckPage.tsx:856-860) and the groups/foot order
    test run against the form in the dialog.
11. **Disclosure keyed on editingId**: an Edit of a row with a stored split opens the disclosure; Cancel, then
    + New profile from a newest row with none starts it shut (and the reverse).
12. **D16**: a save blurs the box holding the caret itself (`blur` with `relatedTarget` null) before the caret is
    handed on — add (caret left in Annual salary) and edit — and the next profile's form is the reseed, never the
    text left in that box.
13. **Apply**: Save as profile effective {date}… → the Profiles tab is selected, then the dialog "New profile"
    opens with subtitle "starts from the changes you tried", the caret on the date, Close offered, the seed in
    the boxes; nothing scrolls the date into view (`scrollIntoView` never called on it); the seed rides the tab
    switch's transition: when the date takes the caret the Profiles tab panel is already showing (the existing
    "lands the caret on the date in a Profiles tab visited before…" test, re-read for a portaled form).
14. Tests whose scenario is unreachable under the scrim are restated with the same intent (commit body says so):
    "goes back to add mode, still open, when an Edit began with the form open for adding" → an edit's end
    closes the dialog and the next + New profile is a fresh copy; "says a copy again once an Edit begun after an
    Apply ends" → close the Apply dialog first, then Edit, Cancel, reopen; the two-earner Apply tests close the
    dialog before pressing a chip (the chips are under the scrim) and assert no dialog follows the switch;
    "hands the caret to the slot on Cancel when the row being edited has left the list" → the row leaves through
    the Undo toast's reload (toasts stand over the dialog), and Cancel's caret goes to the slot.

### Task 4 — GREEN: ProfilesPanel into `useFormDialog` + `<Dialog keepMounted>`

Files: `src/pages/PaycheckPage.tsx`.
- `useFormInset(…)` → `useFormDialog({ id: 'paycheck:profile-form', formRef: editorRef, editing: editingId !==
  null, initiallyOpen: initialForm !== undefined, status: saveState.status, title: editingId !== null ? 'Edit
  profile' : 'New profile', subtitle: mode ?? undefined, size: 'l', onCancelEdit: cancelEdit, focusOnOpen:
  '#paycheck-effective-date' })`. `busy` stays the default (`status === 'saving'`: the form's own save, as
  batch 2 had it). `mode`/`edited` move above the hook.
- `<Dialog {...dialogProps}>` around the unchanged `<form hidden={!shown} …>` (C7). The form's classes lose
  `form-inset-raised` only.
- Remove `useEscapeCancel(editorRef, cancelEdit, …)`: the provider's Escape is the only one, and an edit's
  Escape runs `cancelEdit` through `onCancelEdit` (whose own `if (busy) return` still declines while busy).
- Remove the seeded-mount effect (594-601): `focusOnOpen` lands the caret, and a `scrollIntoView` in a dialog
  would scroll the page behind the scrim.
- Remove the slot's `onOpen` reveal: the dialog's opening focus does it.
- Submit: `blurActiveInside(editorRef)` on the line before `if (editingId !== null) feedback.focusRow(…)` (D16).
  Nothing else in the handler changes.
- Row Edit buttons gain `aria-haspopup="dialog"`.
- Comments updated (the inset → the dialog; the empty state; the delete fallback's emptied-history sentence).

### Task 5 — delete the Apply reveal/scroll choreography and its tests

Files: `src/pages/PaycheckPage.tsx`, `src/pages/PaycheckPage.test.tsx`.
- Delete `applyPending`, the effect at 1257-1281 (and the now-unused `useLocation`, `framePartSelector`
  imports), and `applyPending.current = true` in `onApply`. Keep `views.setSection('profiles')` and the
  `startTransition` seed exactly; its comment says why it still matters (the dialog opens over the tab it
  belongs to, and Close returns the caret to a slot that is showing).
- Delete the two tests that pinned the choreography ("brings the date back into view after the tab’s scroll
  restore…", "brings the date out from under the stuck row…") and their `modelScroll`/`frame` helpers.

### Task 6 — CSS: the stylesheet's reach into the dialog, pinned

Files: `src/pages/PaycheckPage.css` (comments only), `src/pages/paycheckCss.test.ts`, `PaycheckPage.test.tsx`.
- paycheckCss.test.ts: the three page-scoped rules keep their selectors and declarations; every rule that styles
  the profile form is anchored on the form's own class (`.paycheck-form`, `.paycheck-form-actions`), with no
  page, card or tab-panel ancestor.
- PaycheckPage.test.tsx: with the form in the dialog, every `.paycheck-form…` selector of PaycheckPage.css
  matches an element of the form, and no `.paycheck-page…` selector matches any element of the form — in the
  dialog and in the inline fallback (`<Dialog>` outside a provider, where the form sits in the card as it did on
  main), so nothing the page stylesheet drew on the form was lost by the portal. The rules line stays in the card.
- Re-run the match-diff tool on the dialog dumps: no lost rule apart from the four listed above.

### Task 7 — Try changes' Apply is a dialog trigger

Files: `src/components/paycheck/TryItPanel.tsx`, `TryItPanel.test.tsx`: the Apply button gains
`aria-haspopup="dialog"` (the brief's trigger rule); its name is unchanged.

### Task 8 — verification

- The lane's set in one process: `src/pages/PaycheckPage.test.tsx`, `src/pages/paycheckCss.test.ts`,
  `src/components/paycheck/*.test.ts(x)`, plus every test file importing a module I changed (grep).
- tsc app + node; eslint on every touched file vs main.
- Final report: every must-keep with its pinning test, the CSS findings, deviations, guide facts.

## Acceptance (§4 row #10 as amended)

| Must keep | Pinned by |
|---|---|
| New form prefilled from the newest profile (542) | "prefills the new-profile form from the latest profile…" (in the dialog) |
| Apply: seed rides the tab switch's `startTransition` (1781-1789) | "lands the caret on the date in a Profiles tab visited before, the tab showing as it lands" |
| Apply: panel remounts with the dialog open (`initiallyOpen`) | Apply dialog test (Task 3.13) |
| Apply: caret on `#paycheck-effective-date` (`focusOnOpen`) | Apply dialog test; "Apply from Try it pre-fills…" |
| Apply's mode words become the subtitle (545, 882-891) | "says an Apply’s form starts from the changes tried…" (dialog subtitle) |
| Disclosure open state keyed on editingId (1189-1192) | Task 3.11 |
| Field order test (856-860) | "keeps every box in today’s DOM order" |
| After a delete, focus goes to the slot (845-852) | "hands the caret to the slot when a delete’s fallback…"; Task 3.9 |
| Escape during an edit cancels it (`onCancelEdit`) | "reveals the profile effective date and returns Escape to its row" + Task 3.3 |
| Delete the Apply reveal code (1257-1281) and its tests | Task 5 (+ no `scrollIntoView` on the date, Task 3.13) |
| D16 blur before the focus-out line | Task 3.12 |
| D10 empty list | Task 3.8 |
| D15 add closes, saved row revealed/flashed/focused | Task 3.5 |
| CSS re-anchoring / reach | Task 6 |
