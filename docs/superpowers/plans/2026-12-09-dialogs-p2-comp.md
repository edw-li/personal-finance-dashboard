# Dialog surfaces — lane P2 "Comp": Comp → Manage's forms in dialogs (2026-12-09)

**Spec:** `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` §4 rows #1–#3, as amended by §10 (§10 wins:
§10.1 for the foundation's contract, §10.3 for the forms, §10.5 D15/D16). Common brief: the Phase 2 rules (cosmetic
only, never unmount a manage form, re-anchor page-scoped CSS, focus, Escape, D6 backdrop, busy, triggers).

**Base:** `feat/dialogs` at b11fcd17 (the F1 foundation: `Dialog`, `useFormDialog`, the provider's dialog layer,
`blurActiveInside`, the dialog-aware `revealEditor`, `useRecordFeedback`'s held landings, `installRealisticFocus`).

**Files:** `src/components/comp/{RsuGrantsPanel,VestExceptionsPanel,CompReviewsPanel,CompReviewForm,insetFocus}.tsx?`
and their tests, `src/pages/CompPage.css`, `src/pages/compPageCss.test.ts`, `src/pages/CompPage.test.tsx` (the
grants tests live there). `CompPage.tsx` needs no change. Nothing under `src/components/dialog/**`,
`src/components/feedback/**`, the provider, `panels.css` or `src/guide/**`.

## Decisions (lane-level)

1. **Grants (#1) and exceptions (#2) use `useFormDialog`** with the form inside `<Dialog {...dialogProps}>`
   (keepMounted). The form keeps `hidden={!shown}` (C7). `<FormAddSlot>` renders before the `<Dialog>` (the
   controller's note 1: a ref `returnTo` is read at open). Titles are the inset head's words: "New grant" /
   "Edit grant" with the row's label as the subtitle (the head's `.form-inset-mode`), "New exception". The head's
   JSX stays (CSS hides it in a dialog).
2. **`form-inset-raised` leaves both forms** (spec §3.3: the class is deleted once no caller remains; inside
   `.dialog-body` the frame reset already outranks it, so nothing changes on screen). Each form gains its own
   class — `comp-grant-form`, `comp-exception-form` — for the re-anchored foot rule.
3. **Grants pass `focusOnOpen: '#grant-label'`**: the dialog opens with the caret in Label, never on the Kind
   picker (the form's existing rule, its comment at RsuGrantsPanel:574-576). The slot's `onOpen` reveal stays.
4. **Reviews (#3) use two mount-on-open `<Dialog>`s** — `comp:review-create` ("Record a comp review") and
   `comp:review-edit` ("Edit {label}") — size `l`, `closeOnBackdrop={false}`, `busy={saving}`, `returnTo={addRef}`
   (the trigger: the create's "Save focuses the trigger" lands through the provider's hand-back after the close;
   for an edit whose row is gone it is the fallback, where the row's own Edit would be detached). The children
   are never gated on `open` (controller note 3): the create form renders unconditionally inside its Dialog, and
   the edit Dialog renders the last edited review (`lastEdited`, kept by the adjust-state-while-rendering idiom)
   so the exit copy is not empty.
5. **D16 in the reviews panel** needs the open form's element: CompReviewForm takes an optional `formRef` prop
   (its own ref otherwise, so the form alone still works); the panel passes one ref, which only the one open form
   holds. `blurActiveInside(formRef)` runs first in `closeCreate`, `createSaved` and `editSaved`; in
   VestExceptions' submit it runs before the existing focus of Scheduled date.
6. **Escape**: `useEscapeCancel` leaves RsuGrantsPanel (the edit's Escape is now the hook's `onCancelEdit` =
   `cancelEdit`) and both CompReviewForms (the Dialogs' `onClose` = `closeCreate` / `closeEdit`; `busy` holds it
   while saving).
7. **The review form's actions become the sticky foot** (`comp-form-actions dialog-foot`): it is the form's last
   child, and spec §2.1 pins Save and its status on screen in a long form. `.dialog-foot` has no rule outside
   `.dialog-body`.
8. **The review form's own frame and title** step aside inside a dialog, as `.form-inset`'s do:
   `.dialog-body .comp-review-form` drops its border, background, padding, radius and margin;
   `.dialog-body .comp-review-form-title` is hidden (the dialog header carries the same words; the form's
   `aria-labelledby` still names it).
9. **Line height.** `.dialog-body { line-height: 1.5 }` (dialog.css) would change every inherited line height in
   the three forms (button and label boxes grow; the page's is `normal`). The three forms keep the page's:
   `.dialog-body :is(.comp-grant-form, .comp-exception-form, .comp-review-form) { line-height: normal }`.
   Reported for the controller, who may prefer to hoist it into dialog.css for every lane.

## CSS: every rule that reached these forms through a page or card ancestor

Scanned with a script over every stylesheet (selectors whose ancestor part names `.comp-page`, `.card`,
`.page-frame*`, `.local-section*`, `.loading-dim`, `section`, `.comp-reviews`, `main`, `.layout*`,
`.detail-layout-content`), then each match checked against the classes the three forms render.

| Rule (CompPage.css unless named) | Reaches a form? | Action |
|---|---|---|
| `:185 .comp-page .form-inset-foot .button { white-space: nowrap }` | Grant and exception foot buttons | → `.comp-grant-form .form-inset-foot .button, .comp-exception-form .form-inset-foot .button` (same (0,3,0)) |
| `:164 .comp-page .sub { color; font-size }` | The review form's `.sub` (CheckLines) | add `.comp-review-form .sub` to the list |
| `:169 .comp-page .hint { color; font-size; margin; overflow-wrap }` | The review form's `.hint`s (checks box, field notes) | add `.comp-review-form .hint` to the list; `.comp-checks-box .hint { margin: 0 }` (later, same weight) still wins its margin |
| `:8 .comp-page .card`, `:18 .comp-page .drill-hint`, `:26 .comp-page .form-rules` | No: no `.card`, `.drill-hint` or `.form-rules` inside any of the three forms | none; a DOM test pins that the forms hold none of them (so the rules have nothing to reach) |
| `:48-49 .comp-page .data-table …`, `:84 .comp-page .comp-row-actions`, `:89 .comp-page .row-actions .button`, `:94 .comp-page tr.is-editing td`, `:108 .comp-reviews .comp-notes-cell` | No: tables and row actions stay in the page | none |
| `localSections.css:18 .local-section-panel [id] { scroll-margin-top }` | Every id'd field | not carried: it clears the page's sticky scope row for in-page reveals; a dialog body has no sticky row and `revealEditor` keeps its own margins there |
| `panels.css .loading-dim.is-loading` (Feed's reload dim) | The inline form dimmed during a reload | not carried: a dialog over the page is not dimmed by the page's reload (visual only during a reload) |

New rules (dialog only): the review form's frame reset and hidden title (decision 8), the line height (decision 9).
Each change is pinned in `compPageCss.test.ts`'s idiom (`declarationsFor(selector)`).

## Tasks, in order

### Task 1 — `insetFocusAfter`: a delete's fallback inside the form goes to the slot (D10)

- `src/components/comp/insetFocus.ts`: the form's own `hidden` is still read, per C7 (spec §10.1). A closed form is
  hidden, so the caret goes to the slot (an empty list no longer opens the form, D10); a form that shows is inside its
  open dialog, where its submit is the one place the caret can go (a refused Undo pressed on a toast over the dialog,
  a reload that lands with the caret lost), so it stays. Rewrite the doc comment (lines 7-8 described the old
  empty-list inset).
- `insetFocus.test.ts`: the second test keeps the base's assertion (the submit of a form that shows), its reason the
  dialog's; the first and third stay. (First shipped as "any target inside the form → the slot"; the review's P1-1
  restored the check — without it the caret went to the inert slot, then to `<body>`.)

### Task 2 — Grants (#1): `useFormDialog`, size `l`

- `RsuGrantsPanel.tsx`: `useFormInset` → `useFormDialog({ id: 'comp:grant-form', formRef: editorRef, editing:
  editingId !== null, status: saveState.status, title: editingId !== null ? 'Edit grant' : 'New grant', subtitle:
  editingGrant?.label, size: 'l', onCancelEdit: cancelEdit, focusOnOpen: '#grant-label' })`; drop
  `useEscapeCancel`; wrap the form in `<Dialog {...dialog.dialogProps}>` after the slot; class
  `form-inset comp-grant-form`; the row Edits and the seed chips get `aria-haspopup="dialog"`. `prefill`,
  `startEdit`, `submit`, `remove`, `cancelEdit` keep their bodies (`openInset` is the dialog's `open`).
- `CompPage.test.tsx` (the grants tests): render Manage under `DetailPanelProvider`, install realistic focus for
  the file. Update to dialog semantics, same intent:
  - empty list (D10): the form stays closed, the slot is pressed (364 'focuses a newly created grant…', 377-397
    it.each 'focuses the named invalid grant field', 1408 'shows the form as the empty state…' → "an empty list
    shows the slot, not the form").
  - 1029 'puts the caret back on the LABEL after a save' → the save's caret is in Label (held reload), then the
    dialog closes (D15) and the caret lands on the new row's Edit.
  - 1302 'lists the grants first…' → the form is parked out of the page until the slot is pressed; the slot has
    `aria-haspopup="dialog"`.
  - 1315 'opens from the slot…' → the dialog "New grant" opens, the slot stays, the caret is in Label.
  - 1325, 1344 (Close / Escape) → the dialog closes, draft kept, caret on the slot ("· draft kept").
  - 1355 'shows the form for a row's Edit…' → dialog "Edit grant" with subtitle "FY29 new hire"; Cancel, × and
    Escape each end the edit with the caret on the row's Edit.
  - 1372 / 1384 (Edit or a chip during an open dialog) → unreachable under the scrim: the page is inert while
    either dialog is open; a chip with no dialog open opens the add dialog with the seed (890 stays).
  - 1424 'never strands the caret…' → the edit dialog's Cancel with its row gone ends on the slot (provider's
    hand-back) — never on `<body>`.
  - 1442 → the edit's save closes the dialog and the caret is on the row's Edit before the reload lands.
  - 1506 'titles the inset by its mode' → the dialog's title and subtitle carry the head's words (the head JSX
    stays).
  - 1519 → the class is `form-inset comp-grant-form`.
  - 1557 stays; 1574 'lands a delete that empties the list on Add grant…' → on the slot, the form closed (D10).
  - 1622 'holds Close and Escape while a save is in flight' → Close, × and Escape held; the landed save closes the
    dialog (D15).
  - 1655 'leaves Close a plain Close while a delete runs' → the delete starts first (the slot is not under any
    dialog then), then the dialog opens: its Close and × are not held, the submit waits behind the card's busy.
  - New: an AmountInput's typed figure commits into the edit before the dialog closes (D16 through `focusRow`):
    type into Price at grant, press Save (focus stays on the box), the PATCH carries the canonical figure.
  - New: the backdrop does not close the grant dialog (D6).

### Task 3 — Vest exceptions (#2): `useFormDialog`, size `s`, `stayOpenAfterAdd`

- `VestExceptionsPanel.tsx`: `useFormDialog({ id: 'comp:exception-form', formRef, editing: false, status:
  saveState.status, stayOpenAfterAdd: true, title: 'New exception', size: 's' })`; the form inside
  `<Dialog {...dialog.dialogProps}>` after the slot; class `form-inset comp-exception-form`; D16
  `blurActiveInside(formRef)` before `document.getElementById('comp-exception-scheduled')?.focus()`.
- `VestExceptionsPanel.test.tsx`: wrap in `DetailPanelProvider` (+ ToastProvider as today), realistic focus.
  - 231 'lists… closed behind "+ New exception"' → parked, slot `aria-haspopup="dialog"`.
  - 241 'opens from the slot…' → dialog "New exception", caret in Scheduled date, three boxes in one grid.
  - 272 'closes on Close or Escape…' → dialog closes, draft kept, caret on the slot; × too.
  - 289 'stays closed while the list loads, shows as the empty state, and stays open after the first add' →
    stays closed while loading AND when empty (D10); after an add the dialog stays open (D15's exception), the
    boxes empty, caret in Scheduled date.
  - 323 'lands a delete that empties the list on Add exception…' → on the slot (D10).
  - 336 'holds Close and Escape while a save…' → plus ×; after the save the dialog is still open (stay-open).
  - New: a stay-open save does not move the page — the saved row is neither revealed nor flashed while the dialog
    is open; Close lands the reveal and flash, and the caret goes to the slot (M14).
  - New: the backdrop does not close it (D6).

### Task 4 — Comp reviews (#3): two mount-on-open `<Dialog>`s, size `l`

- `CompReviewForm.tsx`: drop both `useEscapeCancel`s; accept `formRef?: RefObject<HTMLFormElement | null>`;
  the create form's actions get `dialog-foot`; nothing else changes.
- `CompReviewsPanel.tsx`: the forms move into two `<Dialog>`s (decision 4); the trigger gains
  `aria-haspopup="dialog"` and keeps `aria-expanded={creating}`; D16 blurs (decision 5); `lastEdited` for the
  edit Dialog's children; the handlers keep their bodies otherwise.
- `CompReviewsPanel.test.tsx`: the Harness renders under `DetailPanelProvider`; realistic focus.
  - 408 'reveals the editor, marks its row, and returns Escape to the row's Edit' → dialog "Edit {label}", the
    caret in the review name, Escape → caret on the row's Edit; × does the same.
  - 463 → the edit's save closes the dialog, the caret on the row's Edit once the list arrives, the row flashes.
  - 619 'opens the form in place; closing keeps what was typed…' → the dialog "Record a comp review", the trigger's
    `aria-expanded` true while open, `aria-haspopup="dialog"`; Cancel, × and Escape keep the draft ("· draft
    kept"), the caret back on the trigger; Discard draft.
  - 646 'saves the review…' → Save closes the dialog, the caret on the trigger (held reload), then on the new row.
  - 692 'lets a money box's blur land in the draft it belongs to' → keeps its assertion under the dialog (D16).
  - New: Escape and × hold while saving; the backdrop never closes either dialog (D6).
  - New: closing with a money box focused commits its figure into the kept draft (D16 in closeCreate).
- `CompReviewForm.test.tsx`: 493 'gives Escape to Cancel' → 'leaves Escape to the dialog around it: the form
  itself binds none' (the panel's tests pin the dialog's Escape).

### Task 5 — CSS re-anchors and pins

- `CompPage.css`: the table above; decision 8 and 9 rules.
- `compPageCss.test.ts`: pin each (the old `.comp-page .form-inset-foot .button` selector is gone; the new ones
  carry `white-space: nowrap`; `.comp-review-form .hint` / `.sub` share their declarations with `.comp-page`'s;
  the frame reset; the hidden title; `line-height: normal`).
- A DOM test (CompPage.test.tsx): none of the three forms holds a `.card`, `.drill-hint` or `.form-rules`.

### Task 6 — Lane verification

- One vitest process, `--maxWorkers=1`: `src/components/comp/**` tests, `src/pages/CompPage.test.tsx`,
  `src/pages/compPageCss.test.ts`, plus any test importing a changed module (grep).
- `npx tsc -p tsconfig.app.json --noEmit`, `npx tsc -p tsconfig.node.json --noEmit`.
- `npx eslint` on every touched file, compared with main.

## Acceptance checks (spec §4, must keep)

| Row | Must keep | Pinned by |
|---|---|---|
| #1 | A seed prefills the form linked to its review, opens the dialog and saves nothing | CompPage 890 (+ dialog assertions) |
| #1 | Escape cancels an edit | CompPage 'shows the form for a row's Edit…' (Escape, ×, Cancel) |
| #1 | The saved row gets focus | CompPage 1442 (edit), 364 / 1029 (add) |
| #1 | Delete uses `insetFocusAfter`, landing on the slot or the neighbouring row | insetFocus.test, CompPage 1557 / 1574, the delete/Undo test 1250 |
| #1 | Custom vesting's Cliff % and Step % boxes | CompPage 973, 1012, 1485 |
| #2 | After a save the form empties and focus returns to Scheduled date | VestExceptions 289 / 105 |
| #2 | The dialog stays open; Close ends it | VestExceptions 289, 272 |
| #2 | A missing date reveals its box | VestExceptions 145 |
| #2 | Undo toast | VestExceptions 105 |
| #3 | One review form at a time | CompReviewsPanel (Edit while the create dialog is closed replaces nothing; inert page while open) |
| #3 | The draft survives closing; the trigger reads "· draft kept"; Discard draft | CompReviewsPanel 619 |
| #3 | Escape, except while saving | CompReviewsPanel (new hold test) |
| #3 | Grant rows add and remove with focus | CompReviewForm 203 (unchanged) + a dialog run in the panel test |
| #3 | The live preview | CompReviewForm live-checks tests (unchanged) |
| #3 | A blocked save focuses `#comp-review-checks` | CompReviewForm 311 |
| #3 | Save focuses the trigger, clears the draft, reveals the row, toast with batch Undo | CompReviewsPanel 646 / 670 |
| #3 | The trigger goes quiet while busy | CompReviewsPanel 588 + the save hold |
| #3 | Opening focuses `#comp-review-label` | CompReviewsPanel 619 / 408 |
| #3 | The trigger keeps `aria-expanded` (true while open), gains `aria-haspopup="dialog"` | CompReviewsPanel 619 |
| all | D6: the backdrop never closes a form dialog | new tests in each file |
| all | D16: a focused money box commits before the dialog's handler ends the edit | CompPage (new), CompReviewsPanel 692 + new |

## Amendments during implementation

- **Decision 9 withdrawn.** The coordinator's F1 round-2 note: dialog content's taller line height is D21, the
  foundation's to fix (page-owned dialog content gets `line-height: normal`). No page copy in CompPage.css.
- **Decision 7 covers both review forms.** The edit form's actions are its last child too, and the form is as long:
  both carry `comp-form-actions dialog-foot`.
- **Task 1 committed after Tasks 2 and 3.** The batch-2 empty-list tests of the grants and exceptions needed the old
  `insetFocusAfter` until both panels had moved to dialogs.
- **Task 1 keeps the form's `hidden` (review P1-1, C7).** 6aa0c157 dropped the check; the review fix restores it: a
  form that shows is inside its open dialog, and its submit is the one place the caret can go. Only the docstring and
  the second test's reason change from the base.
- **Grants D16 test dropped.** The PATCH body is canonicalized at submit (the wire belt), and jsdom fires no blur when
  a focused box is parked, so no page-level test can tell a missing blur. The grants' D16 path is the foundation's
  `focusRow` (it blurs inside the form under a dialog), pinned by `useRecordFeedback`'s own tests.
- **Reviews' D16 test uses ×, not Escape.** AmountInput consumes the first Escape on a changed box (it reverts the
  box), so Escape never closes a dialog from a box with an uncommitted figure. A press on × that leaves the caret in
  the box (Safari does not focus a pressed button) is the path the blur guards.
- **Reviews: an edit whose row is gone** ends on the trigger through the edit dialog's `returnTo` (new test).
