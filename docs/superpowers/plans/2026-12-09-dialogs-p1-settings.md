# Dialog surfaces — lane P1 "Settings" — implementation plan (2026-12-09)

**Goal:** Settings → Household's four hidden forms open as centered dialogs on the F1 foundation: **+ New account** /
row **Edit** (#6), **+ New category** / row **Edit** (#7), **+ New member** (#8) and each member's **Rename** (#9).
The page, its lists, its handlers and its requests stay exactly as they are; only where the forms show changes.

**Spec:** `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` — §4 rows #6–#9 (as amended by §10.3), §3.2
(`<Dialog>`), §3.3 (`useFormDialog`), §7 (invariants), §10.1. **§10 wins** wherever it differs. The shared brief
(`phase2-common.md`) and the F1 notes (`f1-notes.md`) bind every task.

**Foundation as built (F1, b11fcd17):** `useFormDialog({ id, formRef, editing, status, title, subtitle?, size?,
onCancelEdit?, focusOnOpen? })` → `{ shown, closable, busy, open, close, slotRef, formRef, dialogProps }`, spread onto
`<Dialog keepMounted …>`; the add closes on its save's `'saving'` → `'saved'` (D15) in the render that sees it;
`busy` defaults to `status === 'saving'`; `returnTo` is the slot; the form keeps its own `hidden={!shown}` (C7);
`<Dialog>` without `keepMounted` mounts its children once its host is in `.dialog-body`, so a child's own focus on
mount lands; the provider's `close`/Escape/× call `onClose` and the page decides (I5); the page is `inert` while
any dialog is open; `installRealisticFocus()` refuses `focus()` into `[inert]`/`[hidden]`/detached elements.

## Working rules

- Worktree `C:/Users/edyli/personal-finance-dashboard/.worktrees/dialogs-p1-settings`, branch
  `feat/dialogs-p1-settings` (from `feat/dialogs` at b11fcd17). node_modules is a junction: never delete it.
- Files: `src/components/settings/{AccountsCard,CategoriesCard,HouseholdCard}.tsx` and their tests,
  `src/components/settings/settings.css`, `src/components/settings/settingsCss.test.ts`. Not
  `src/components/dialog/**`, `src/components/feedback/**`, the provider, `panels.css`, `src/guide/**`, nor any
  other page's files.
- Per task: `npx vitest run <files> --minWorkers=1 --maxWorkers=1`. At the end, the lane set in ONE process with
  `--maxWorkers=1`: every test under `src/components/settings/` plus `src/pages/SettingsPage.test.tsx` (it renders
  the three cards) and `src/components/feedback/noNativeConfirm.test.ts` (it scans the settings sources). Never
  the full suite; never two vitest processes; no dev servers.
- Types: `npx tsc -p tsconfig.app.json --noEmit`, `npx tsc -p tsconfig.node.json --noEmit`.
- Lint: `npx eslint <every touched file>`; main's versions of these files lint clean (checked before the first
  change), so the bar is zero errors and zero warnings.
- Invented names and figures only. Small conventional commits (`feat(dialogs-p1-settings): …`), an explanatory
  body naming every test whose assertions changed and why, the trailer `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Test harness change (every card test file)

The app renders every page inside `DetailPanelProvider` (App.tsx:52); the card tests rendered the cards bare, where
`<Dialog>` falls back to an inline wrapper with no Escape, no inertness and no return focus. Each of the three test
files therefore renders its card inside `<DetailPanelProvider>` (a local wrapper with the card's own name, so every
existing `render(<…Card />)` call keeps its text), and installs `installRealisticFocus()` in `beforeEach` / restores
it in `afterEach`, so every focus assertion in the file — old and new — holds under browser focus rules.

## Decisions this plan makes where the spec is silent

1. **Landings wait for the dialog layer, not only this card's dialog.** The Accounts and Categories landing effects
   (reveal, flash, focus the saved row's Edit; AccountsCard:131-140, CategoriesCard:134-143) gain the provider's
   `dialogOpen` as a guard and a dependency: they run once no dialog is open — after the add's or edit's dialog has
   let the page go (§10.1 "Landings wait for the dialog") — and an Undo pressed on a toast over an open dialog lands
   on its row once that dialog closes, never behind the scrim. Outside a provider `dialogOpen` is false: as today.
2. **An edit's Cancel, × and Escape still hand the caret to the row's Edit**, today's `cancelEdit` landing
   (AccountsCard:209, CategoriesCard:200). Under the dialog the page is inert when Cancel runs, so `cancelEdit`
   records the row and a layout effect focuses its Edit once `dialogOpen` is false (F1 notes: "a page landing on
   the row's Edit wins" over the slot). The data lines of `cancelEdit` are unchanged.
3. **The edit's text is no longer pre-selected.** `revealRequested` (Accounts / Categories) existed to reveal the
   inline inset; in a dialog the hook's opening focus puts the caret on the first field (FIELDS) — the same field —
   with the caret at the end of the name rather than the name selected. Every `useFormDialog` lane behaves alike.
4. **The rename box keeps its selection.** `#9`'s existing test pins the name selected on open; the rename form
   takes the caret itself on mount through a stable ref callback calling `revealEditor(form, 'input')` (focus +
   select, revealed inside the dialog body) — the mount-on-open `<Dialog>` mounts it once its host is in the body.
5. **Rename's return target is the button pressed.** The Rename button stays in its row now (it no longer swaps out
   for the form), so the dialog's `returnTo` is a ref set from the click (`event.currentTarget`), and the existing
   `focusPerson` landing (HouseholdCard:73-79, its else-branch) still lands on that member's Rename in the commit
   that closes the dialog. Both agree; neither depends on the click having focused the button (Safari's does not).
6. **Titles.** #6 "New account" / "Edit account", subtitle "lands at the end of its group" / the row's stored name
   (the inset head's words). #7 "New category" / "Edit category", subtitle "lands at the end of the list" / the
   row's stored name. #8 "New member" (the slot's words; the member inset had no head, so no subtitle). #9
   "Rename {name}" (the member's stored name).
7. **Dialog ids:** `settings:account-form`, `settings:category-form`, `settings:member-form`,
   `settings:rename-member`.
8. **Triggers:** the slots get `aria-haspopup="dialog"` from FormAddSlot; the row **Edit** buttons (Accounts,
   Categories) and each **Rename** get `aria-haspopup="dialog"` by hand. None had `aria-expanded`.
9. **The rename form keeps its own markup** (`.household-rename`, its `.settings-card-actions` row, its status
   under it). No `.dialog-foot`: a one-field form needs no sticky foot, and the controls inside keep main's styles.

## CSS that reached these forms through a page or card ancestor

A survey of every stylesheet for selectors whose subject can match an element inside the four forms and whose
left-hand compounds name an ancestor that stays in the page (`.settings-page`, `.page`, `.page-frame-body`, `.card`,
`.span-*`, `#accounts`, `#categories`, `#household`, `.household-person`, `.household-people`, `li`, `section`, `main`,
`.detail-layout-content`) found exactly two rules on the Settings page, plus none in container queries
(`@container page` styles only `.kpi-row` and `.form-columns`). `.card` / `.page` set no inherited type.

| Rule | Reaches inside a dialog form? | Action |
|---|---|---|
| `SettingsPage.css:16` `.settings-page .field-input { text-align: left }` | **The rename box** (`.household-rename input.field-input`): inline it computes `left`; portaled it would fall back to `.field-input`'s `right`. The three inset forms' boxes are outranked inline by the grammar's own `.form-inset input.field-input:not([inputmode])` (0,3,1) and `.form-inset select.field-input` (0,2,1) → `start`, which still applies inside the dialog (the form IS the `.form-inset`) — no change for them. | Re-anchor in `settings.css` (the components' sheet — a portaled form must not depend on the page sheet): `.household-rename .field-input { text-align: left; }` (0,2,0, beats `.field-input`). Pin it, and pin that the page rule still says `text-align: left;`, in `settingsCss.test.ts`. |
| `settings.css:645` `.settings-page .form-rules { margin-bottom: 0.6rem }` | **No.** The three rules lines (AccountsCard:554, CategoriesCard:388, PortfolioAccountsCard:80) stand above their lists, in the page; none is inside a form. | Unchanged (a dialog-scoped copy would match nothing of this lane and could reach other lanes' dialogs). Pinned in the card tests: neither dialog form holds a `.form-rules`. |

Everything else these forms wear is keyed on the form's own classes (`.form-inset`, `.form-fields`, `.form-field`,
`.form-inset-foot`, `.household-add .form-fields`, `.form-field.accounts-check`, `.household-rename`,
`.settings-card-actions`, `.field-input`, `.button`, `.save-status`) and travels with it.

## Tasks

### Task 1 — Household: **+ New member** opens a dialog (#8, D10)

Files: `HouseholdCard.tsx`, `HouseholdCard.test.tsx`.

Implementation: `useFormInset` → `useFormDialog({ id: 'settings:member-form', formRef: memberFormRef, editing: false,
status: addState.status, title: 'New member', size: 's' })`; `<Dialog {...dialogProps}>` around the member form,
which keeps its classes and `hidden={!memberShown}`; the `empty` auto-open is gone (D10). Submit stays **Add member**;
NOT `stayOpenAfterAdd`.

Tests (write first, see them fail, then implement):
- The slot stands under the list, always visible, `aria-haspopup="dialog"`; it opens a dialog named "New member",
  size `s`, the same form in its body, the box holding the caret; Close and Escape put it away with the caret on the
  slot and "· draft kept"; the draft comes back (updates "offers + New member under the list …").
- An empty household shows the slot, no dialog, the form parked; pressing the slot opens it (updates "opens the
  member inset as an empty household's state" — D10).
- An add's save closes the dialog (one add per press), the box cleared, the caret on the slot (updates "stays open
  after an add …" — D15; the guide says "For each person, press + New member …").
- While the add is on the wire, Close, × and Escape hold and the box is read-only; once saved, the dialog has closed
  (updates "holds Close and Escape …": its second half followed the inset staying open).
- The marriage date stays a visible row under the slot, the member form no longer inside the card (updates "keeps
  the marriage date a visible row …": the form is portaled).
- A refused add keeps the dialog open with the server's sentence; a blank add shows its alert in the dialog.

Acceptance (#8): trigger **+ New member** → dialog "New member", `s`, keepMounted; submit "Add member"; one add per
press; Close / × / Escape → slot; busy = the add's own save.

### Task 2 — Household: **Rename** opens a dialog (#9)

Files: `HouseholdCard.tsx`, `HouseholdCard.test.tsx`.

Implementation: the member row never swaps out; **Rename** (`aria-haspopup="dialog"`) records itself as the return
target and sets `editingId` as today. One `<Dialog id="settings:rename-member" open={renaming !== undefined}
title={`Rename ${name}`} size="s" closeOnBackdrop={false} busy={renameBusy} returnTo={renameFrom}
onClose={cancelRename}>` (mount on open) holds today's form: the box `aria-label="New name for {name}"`, **Save
name**, **Cancel**, the status. `useEscapeCancel(renameRef, …)` goes (the provider's Escape → `onClose` →
`cancelRename`, held while busy). The layout effect's first branch (`revealEditor(renameRef.current, 'input')`) is
replaced by the form's ref callback (decision 4); its second branch (`focusPerson`) stays.

Tests:
- Rename opens a dialog named "Rename Me", size `s`; the box holds the caret with the name selected; the member row
  is still in the list (updates "selects an inline rename and Escape restores its Rename button …": Escape now
  closes the dialog — the caret back on **Rename Me**, the error gone).
- Save name sends the trimmed name, re-reads the household, closes the dialog, and hands the caret to THAT member's
  Rename (the same node), with two members on the list (updates "renames a member through the inline editor").
- ×, Escape and Cancel each return the caret to that member's Rename (the second member, to prove "that").
- A blank name is refused with "Enter a name." in the dialog, which stays open; the backdrop never closes it.
- While the rename is on the wire: ×, Escape and Cancel hold, the box is read-only.
- StrictMode: one dialog, the caret in the box.

Acceptance (#9): trigger **Rename** → `<Dialog>` mount-on-open, `s`, "Rename {name}", `closeOnBackdrop={false}`,
`busy` = the rename's save; same submit name ("Save name") and validation ("Enter a name."); Close (× / Escape /
Cancel) and Save return focus to that member's Rename.

### Task 3 — the rename box's alignment travels with it (CSS)

Files: `settings.css`, `settingsCss.test.ts`.

`.household-rename .field-input { text-align: left; }` next to `.household-rename`, its comment naming
`SettingsPage.css`'s page rule it mirrors. Pin: `declarationsFor(settings, '.household-rename .field-input')`
contains `text-align: left;`, and SettingsPage.css's `.settings-page .field-input` still says `text-align: left;`
(read-only in the test; the two stay in step).

### Task 4 — Spending categories: **+ New category** / row **Edit** open a dialog (#7)

Files: `CategoriesCard.tsx`, `CategoriesCard.test.tsx`.

Implementation: `useFormInset` → `useFormDialog({ id: 'settings:category-form', formRef, editing: editingId !==
null, status: saveState.status, title, subtitle, size: 's', onCancelEdit: cancelEdit })`; `<Dialog {...dialogProps}>`
around the unchanged form; `useEscapeCancel` and `revealRequested` (+ its layout effect) go; the landing effect gains
`dialogOpen` (decision 1); `cancelEdit` defers its focus line (decision 2); the row **Edit** gets
`aria-haspopup="dialog"`; `focusAfter` keeps its body (neighbour's Delete, else the slot — the form is hidden
whenever no dialog is open), its comment updated for D10.

Tests (updated to the dialog semantics with the same intent; each listed in the commit body):
- "reveals the editor and returns Escape to its row": Edit → dialog "Edit category" (subtitle "Groceries"), the box
  holding the caret at the end of the name, the row `aria-current`; Escape → closed, the caret on the row's Edit.
- "opens the add form from the slot … Close hands the caret back": the dialog "New category" (`s`, subtitle "lands
  at the end of the list"), the slot still shown, the form in the dialog body with today's grammar, no
  `.form-rules` inside; Close → caret on the slot, "· draft kept".
- "Escape folds the add form away like Close" → Escape closes the dialog, draft kept, caret on the slot.
- "an Edit opens … its Escape folds it back to the row" → as above, plus no Close in an edit; × does the same.
- "an Edit begun with the add form open …" → unreachable now (the list is inert under the add dialog): replaced by
  "while a dialog is open the list under it is inert — no row's Edit or Delete can be reached" (intent: an edit and
  an add never share the form at once).
- "shows the inset as the empty list's state" → D10: the slot under the empty note, no dialog, form parked.
- "stays open after an add …" → D15: the add's save closes the dialog; the new row is revealed, flashed and its
  Edit takes the caret (realistic focus: only a landing after the close can take it).
- "deleting the last category opens the inset …" → D10: the caret goes to the slot; no dialog opens.
- "after an edit's save, focus waits on the slot …" → same story in dialog terms.
- "holds Close and Escape while an add is on the wire" → plus ×; once saved the dialog has closed and the caret is
  on the new row's Edit.
- "holds an edit's Cancel and Escape while its save is on the wire" → plus ×; the rest as today in dialog terms.
- "deleting the row under edit …" → unreachable under the scrim (spec §10.3's reasoning for #4/#5): replaced by the
  inert-list test above (its never-`<body>` intent stays pinned by the neighbour / slot delete tests).
- "a refused edit stays in its form …" → the dialog stays open with the sentence in its foot; Escape → the row.
- "a delete on the wire leaves the add form's Close alone" → reordered to what a reader can do: Delete first, then
  the slot; Close and × are not held by the card's request, and Close puts the dialog away.
- New: an Undo pressed on a toast while the add dialog is open lands on its row only once the dialog has closed.

Acceptance (#7): triggers **+ New category**, row **Edit** → `useFormDialog`, `s`, keepMounted; after a save the row
is revealed, flashed and focused after the close; Delete's focus-after → the neighbour's Delete or the slot (D10);
busy = the form's own save.

### Task 5 — Accounts: **+ New account** / row **Edit** open a dialog (#6)

Files: `AccountsCard.tsx`, `AccountsCard.test.tsx`.

Implementation: as Task 4 with `id: 'settings:account-form'`, `size: 'm'`, subtitle "lands at the end of its group"
/ the row's stored name. `submit()`'s three reveals (`revealEditor(formRef.current, 'input' | 'select[name=
"parent_account_id"]' | 'input[type="checkbox"]')`) are unchanged — revealEditor is dialog-aware.

Tests: the Task 4 list in Accounts terms, plus:
- "refuses a component with no parent …" / "refuses a parent link with no component flag …": the reveal lands on
  the parent select / the checkbox INSIDE the open dialog (realistic focus), and the dialog stays open.
- "reveals the account editor, saves back to the row and cancels with Escape": the re-click of an open row's Edit is
  unreachable under the scrim and goes; Escape → the row's Edit; the save flashes the row and focuses its Edit after
  the dialog closes.
- New: an Undo (Retire → Undo) pressed while the add dialog is open lands only once it has closed.

Acceptance (#6): triggers **+ New account**, row **Edit** → `useFormDialog`, `m`, subtitle "lands at the end of its
group", keepMounted; after a save the row is revealed, flashed and its Edit focused AFTER the dialog closes (pinned
under realistic focus); submit's reveals land on the parent select or the checkbox inside the dialog; Delete's
focus-after → the neighbour's Delete or the slot; busy = the form's own save.

### Task 6 — verification

The lane set in one vitest process (`--maxWorkers=1`), both tsc projects, eslint on every touched file (zero
errors and warnings, as main), and a final read of the diff against the §7 invariants: no request or payload
change, every id / name / button name / field order / list order unchanged, every handler's body unchanged except
the two focus lines decisions 2 and 4 move.
