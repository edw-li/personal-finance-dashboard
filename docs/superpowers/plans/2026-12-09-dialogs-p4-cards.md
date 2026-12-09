# Dialog surfaces — lane P4 "Credit cards" — implementation plan (2026-12-09)

**Goal:** Credit cards → Manage's two on-demand forms move from the batch-2 inset into centered dialogs, on the
foundation lane F1 built. The card roster's add/edit form (**+ New card**, a row's **Edit**, the header's
**+ Add card**) becomes a large dialog; Categories & weights' add/edit form (**+ New category**, a row's **Edit**)
a medium one. Nothing else on the page changes: no request, no payload, no handler body beyond what the spec
names, every id / name / accessible name / field order / list order / figure as on main.

**Spec:** `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` — §4 rows #4 and #5 as amended by §10.3
(the acceptance list), §3.3 (`useFormDialog`), §7 (invariants), §10.1 (foundation amendments: D15, D16, C7, I5,
I6, I7). §10 wins wherever it differs from an earlier section.

**Foundation as built (the truth where it differs from the spec's sketch):** `src/components/dialog/Dialog.tsx`,
`src/components/feedback/useFormDialog.ts`, `src/components/feedback/FormAddSlot.tsx`,
`src/components/details/DetailPanelProvider.tsx`, `src/components/feedback/reveal.ts` (`revealEditor`,
`blurActiveInside`, `FIELDS`), `src/components/portfolio/useRecordFeedback.ts` (the landing-hold idiom),
`src/testing/realisticFocus.ts`, and the F1 notes (with the controller's correction: for page-owned dialogs the
provider calls `onClose` / `onCancelEdit` while the page is STILL inert).

**Tech:** React 19 + TypeScript strict, Vitest 3 + Testing Library on jsdom **without jest-dom** (assert `.hidden`,
`getAttribute`, `document.activeElement`, `closest('[hidden]')`), plain CSS on the design tokens, ESLint with the
React Compiler rules.

## Working rules

- Worktree `C:/Users/edyli/personal-finance-dashboard/.worktrees/dialogs-p4-cards`, branch `feat/dialogs-p4-cards`
  (from `feat/dialogs` at b11fcd17). node_modules is a junction: never delete it. Absolute paths or `git -C`.
- Files this lane may touch: `src/components/creditcards/{CardsPanel,CategoriesPanel}.tsx`, their tests,
  `src/pages/CreditCardsPage.{tsx,test.tsx,css}`, `src/components/creditcards/*.css` (+ `manageCss.test.ts`).
  Never: `src/components/dialog/**`, `src/components/feedback/**`, the provider, `details.css`, `src/charts/**`,
  ChartCard, `src/guide/**`, `panels.css`; nor the card detail's always-visible forms (credits, credit-line
  limits) or Rewards' **Edit multipliers** (out of scope, spec §4 "Not in scope").
- Tests per file: `npx vitest run <files> --minWorkers=1 --maxWorkers=1`. At the end, the lane's whole set in ONE
  process with `--maxWorkers=1`. Never the full suite, never two vitest processes, no dev servers, no browsers.
- Types: `npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.node.json --noEmit` (never `tsc -b`).
- Lint: `npx eslint <every touched file>` — no new errors or warnings against main (main today: 0 errors; one
  warning, CategoriesPanel's `SEED_CATEGORIES` export, react-refresh/only-export-components).
- Invented figures and names only (the test file's existing fixtures). Small conventional commits
  (`feat(dialogs-p4-cards): …`, `test(dialogs-p4-cards): …`) with an explanatory body and
  `Co-Authored-By: Claude <noreply@anthropic.com>`. Never `--no-verify`, never amend, never a bare `git stash`.

## Acceptance (spec §4 #4, #5 as amended by §10.3; §3.3; §7)

**#4 Credit cards → Manage · + New card; row Edit; header + Add card → `useFormDialog`, size `l`.**
- A1. **+ New card** (the slot under the roster) opens the dialog titled "New card"; a row's **Edit** opens it
  titled "Edit card", subtitled with the card's name (the inset head's mode words). The slot stays in place and
  reads "+ New card · draft kept" while an add draft waits.
- A2. The header **+ Add card** switches to Manage, THEN opens the dialog and focuses `#card-name`. The effect's
  wait for the switch to Manage stays; only the frame that waited for LocalSections' scroll restore goes.
- A3. With an edit open, the header's handle only focuses the edit's name (`openAdd` keeps its guard). Under the
  dialog the header is inert, so this is reached only through the handle; both facts are pinned.
- A4. A save flashes the saved row (submit's `requestAnimationFrame(() => focusRow(saved.id, true))`), reveals it
  and focuses its Edit — after the dialog has closed (D15; §10.1 "landings wait for the dialog").
- A5. Close (foot), × and Escape in add mode put the dialog away with the draft kept and return focus to the slot
  (D9). × and Escape in an edit run the page's Cancel (`onCancelEdit`), which ends the edit on its row's Edit.
- A6. "Deleting the card being edited" is dropped (§10.3): the row's Delete is under the scrim. After a delete
  empties the list, focus goes to the slot; `onDeleted` no longer calls `open()`; an empty roster no longer opens
  the form by itself (D10).
- A7. D16: `blurActiveInside(formRef)` runs before `resetForm`'s existing focus-out line.

**#5 Credit cards → Manage · + New category; row Edit → `useFormDialog`, size `m`.**
- B1. "New category" / "Edit category" (subtitle: the category's name), the slot under the list, draft kept.
- B2. The saved row flashes (and is revealed, its Edit focused) after the dialog closes (D15).
- B3. After a delete empties the list, focus goes to the slot (D10); the empty list no longer opens the form; the
  guide (lane G, already written) says "Press **+ New category** under the list — the form opens in a dialog".
- B4. The seed ("Start with the spreadsheet's categories") still says when it fails (see decision 6).

**§3.3 / §7 for both.** `keepMounted` (the form never unmounts; it keeps `hidden={!shown}`, C7); ids, names, button
names, field order, list order unchanged; FormAddSlot / FormInsetClose keep their names ("Close the new card
form"); busy = the form's OWN save (`saveState.status === 'saving'`, the hook's default): Close, × and Escape hold
while it runs; a refused save keeps the dialog open with its banner in the foot; outside clicks never close a form
(D6, the hook passes `closeOnBackdrop: false`); triggers carry `aria-haspopup="dialog"`; no path leaves the caret
on `<body>`.

## Decisions this plan makes where the spec is silent

1. **The hook call moves below `editedCard`.** `useFormDialog` needs the dialog's subtitle (`editedCard?.name`,
   computed from the reorder layers), so the call sits after it, and `useImperativeHandle` (which needs `open`)
   follows it. `formFallback` keeps its place and finds the slot inside the panel (`panelRef` → `.form-add`), not
   through the hook's `slotRef`: the React Compiler lint (react-hooks/immutability) refuses a closure that reads a
   binding declared further down, and the hook cannot move up — it needs `editedCard` (its subtitle) and
   `cancelEdit` (its `onCancelEdit`), and `cancelEdit` lands through `formFallback`.
2. **`focusRow` holds while a dialog is open** (useRecordFeedback's idiom, spec §10.1 "landings wait for the
   dialog"). Its body becomes `landOnRow(id, flash)`; `focusRow` asks the provider's `dialogOpen` (via
   `useLatest`) and, while a dialog is up, blurs the caret inside the form (D16's reason) and holds `{ id, flash }`;
   a layout effect on `dialogOpen` lands the held row in the commit that closes the dialog layer — before the
   provider's own hand-back to the slot, which then finds the caret settled and leaves it (I1). Why: the page is
   inert while the dialog is open and the provider runs `onCancelEdit` (Cancel, ×, Escape) before the close, so
   cancelEdit's `focusRow(id)` would otherwise land nowhere and the caret would fall back to the slot instead of
   the row's Edit (batch 2's landing). It also makes the D15 order a guarantee: the submit's frame normally runs
   after the close commit, and when it does not, the landing waits for it. Every handler body stays as it is;
   outside a provider (`useDetailPanel()` is null) nothing holds.
3. **D16 in both panels.** `blurActiveInside(formRef)` is the first line of CardsPanel's `resetForm` (the spec's
   D16 item) and, for the twin, CategoriesPanel's `resetForm` too: the same idiom (an AmountInput's blur commit
   belongs to the old draft), so the two panels stay alike. Reported as applied to the twin.
4. **`onDeleted` in both panels drops `open()`** (§10.3 names CardsPanel's; CategoriesPanel's carries the same
   inset-only call). The guard stays: a delete of the row in edit (reachable only under the scrim, so never by
   hand) still ends the edit, and with it the dialog.
5. **`.form-inset-raised` leaves both forms' class lists.** Inside `.dialog-body` the dialog's frame rule
   (`.dialog-body .form-inset`, two classes) already resets every declaration `.form-inset-raised` makes (padding,
   background), so nothing draws differently; removing it lets the controller delete the dead rule (§3.3, §10.4).
   The forms read `roster-form form-inset` / `categories-form form-inset`. The inset head stays in the JSX (CSS
   hides it inside a dialog, M9); its words become the dialog's title and subtitle.
6. **The seed's failure shows under the empty note while the form is put away.** On main the empty list opened
   the form, so a failed seed's sentence (`setError(message(err, 'Seeding failed'))`) showed in the form's foot.
   Under D10 the form is parked, so that sentence would be hidden: CategoriesPanel renders the same
   `<FeedBanner error={error} />` under the empty note while the list is empty and the dialog is closed,
   whatever draft waits put away. The seed handler is unchanged. A validation sentence never stands there
   (review M1): it is said in the open dialog — the panel notes where each new sentence was said, in the render
   that brings it — and comes only with a changed draft (submit refuses a clean one, and typing clears it), so
   the note leaves out exactly a sentence said in the dialog about a draft still changed; Close puts that one
   away with its draft, out of sight.
7. **The header effect defers its open to a microtask.** `openAdd` opens with `flushSync`, which React refuses
   inside an effect, so the effect queues a microtask (with a cancelled flag, as the frame had
   `cancelAnimationFrame`). No frame and no scroll wait: the dialog does not depend on the page's scroll.
8. **`aria-haspopup="dialog"`** on every trigger: the slots (FormAddSlot sets it), the rows' **Edit** buttons, and
   the header's **+ Add card**.
9. **The slot keeps its `onOpen`** (`revealEditor(formRef.current, '#card-name')` / `'#reward-category-name'`):
   FormAddSlot still runs a page's `onOpen` in dialog mode, and it keeps the name box's text selected on open, as
   on main. `focusOnOpen` names the same box for the dialog's own opening focus.
10. **Paths the scrim closes** keep their code and lose their inline tests: an Edit pressed under an open add, a
    Delete pressed on the row in edit, the header pressed during an edit, a scope chip pressed during an edit.
    Each old test is replaced by one that pins why it cannot happen (the control sits inside the inert page) and,
    where the behaviour is still reachable another way, by a test of that way (the handle's guard; a scope or a
    list that changes under an open dialog, by a re-render — a Back/Forward step or a toast's Undo does that).

## Tasks

### Task 0 — this plan (first commit)

`docs/superpowers/plans/2026-12-09-dialogs-p4-cards.md`.

### Task 1 — the page tests render under the dialog provider, as the app does

**Files:** `src/pages/CreditCardsPage.test.tsx`.

`renderPage` and `renderManage` wrap the page in `DetailPanelProvider`, nested as `App.tsx` nests it (the
ToastProvider outside the provider, so a toast stands over a dialog; the router outside both). A dry run on the
inset code: all 147 tests pass unchanged — a harness-only commit, so later diffs show only the dialog semantics.

**Acceptance:** the file passes, 147/147, on the unchanged inset implementation.

### Task 2 — the card roster's form in a dialog (#4)

**Files:** `src/components/creditcards/CardsPanel.tsx`, `src/pages/CreditCardsPage.test.tsx`.

**Implementation.**
- `useFormInset` → `useFormDialog({ id: 'cards:card-form', formRef, editing: editingId !== null, status:
  saveState.status, title: editingId !== null ? 'Edit card' : 'New card', subtitle: editedCard?.name, size: 'l',
  onCancelEdit: cancelEdit, focusOnOpen: '#card-name' })`; taken apart as `{ shown, open, slotRef, dialogProps }`.
- `<FormAddSlot inset={dialog} …>` stays BEFORE `<Dialog {...dialogProps}>`, which wraps the unchanged form (its
  `hidden={!shown}` kept, children never gated on `open`); `<FormInsetClose inset={dialog} what="new card" />`.
- Remove `useEscapeCancel` (the provider's Escape, through `onCancelEdit`, is the only one).
- Decision 2's hold in `focusRow`; decision 3's `blurActiveInside(formRef)` first in `resetForm`; decision 4 in
  `onDeleted`; decision 5's class list; `aria-haspopup="dialog"` on the rows' Edit.
- `CardsPanelHandle` / comments say "dialog" where they said "inset".

**Tests (written first, seen failing, then green), realistic focus installed for the roster describes:**
- Updated to dialog semantics, same intent:
  - "puts the roster first and a "+ New card" slot under it; the form waits closed in the dialog holder" (was:
    the form under the slot; now parked, `form-inset-raised` gone, the slot a dialog trigger).
  - "opens from the slot as the large "New card" dialog, the caret in Card name, the slot staying in place" (was:
    the slot hides while the inset shows).
  - "groups the nine fields in the order they are typed…" (helper renamed `openInset` → `openDialog`).
  - "keeps the submit, Cancel and the status in the foot…" (the Edit after the add's failed submit now comes after
    Close — an Edit cannot be pressed under the open add).
  - "closes on Close with the draft kept, the caret back on the slot that now says so — the same form, parked"
    (+ the form element survives the close: keepMounted).
  - "closes on Escape / on the dialog's × while adding, the way Close does" (Escape is the provider's now; the × is
    new).
  - "holds Close, × and Escape while the add is out; once it lands the dialog closes and the saved row takes the
    caret, flashed (D15)" (was: stays open reading "Saved ✓").
  - "holds the edit's own Cancel, × and Escape while its save is out, and ends the edit once the save lands".
  - "keeps a refused edit open with the refusal in its foot, and lets the edit's own Cancel end it on that row".
  - "lets a refused edit's Escape end it on that row" (was "binds … again": the form-level listener and its
    passive-effect re-bind are gone, the provider's Escape is always bound).
  - "opens an Edit as the "Edit card" dialog naming the card; its Cancel and its × end the edit on that row"
    (title + subtitle, `aria-haspopup` on Edit).
  - "never leaves the caret on <body> when an edit is saved: the slot holds it until the saved row's Edit takes it".
  - "offers the slot under an empty roster's note — the form waits for it (D10) — and the first card's save closes
    the dialog on its row (D15)" (was: the empty roster's form is open, no slot, stays open after the first card).
  - "points a scope that holds no cards at the slot below".
  - "hands the caret to the slot when the last card goes: an empty roster waits for + New card (D10)" (was: the
    empty roster opens the inset with the caret in Card name).
  - "hands the caret to the slot when a deleted card leaves no row in scope to take it".
  - "hands the caret to the slot when an edit ends on a row the scope hides under the open dialog" (was: a scope
    chip pressed during the edit — under the scrim now; the scope changes by a re-render of the roster instead,
    as a Back/Forward step changes it).
  - "hands the caret to the slot when a saved edit moves its card out of the scope".
  - The payload and scope tests that open the form (full-replace PATCH, add POST with defaults, owner default,
    person_id on create, the owner-chip partitions, the scoped roster, the edit after a reorder): comments say
    "dialog"; the two that pressed a scope chip with the form open close it first.
- Replaced (the scrim closes the path; decision 10):
  - "stays open in add mode when the edit began with the inset open for adding" and "keeps the inset open in add
    mode when the card in edit is deleted" → "covers the rows while it is open: their Edit and Delete sit in the
    inert page, so no edit starts under an add and no card is deleted mid-edit (spec §10.3)".
- New:
  - "ignores a click outside the dialog: a form never closes from its backdrop (D6)".
  - "keeps a refused add open with the refusal in its foot (D15)".
  - "lands an add on its saved row even when the save's frame comes before the dialog has closed" (a synchronous
    `requestAnimationFrame` stub: the frame runs inside the save, while the page is still inert; the landing waits
    and lands after the close — the D15 proof under realistic focus).
  - "calls blur on the field holding the caret before an edit's reset, and the reset still wins (D16)" (a `blur`
    spy: the Annual fee box is blurred by resetForm's `blurActiveInside`; the reset's focus then moves the caret
    to Card name, inside the live dialog, and a jsdom focus move calls no `blur()`).

**Acceptance:** A1, A4, A5, A6, A7 and §3.3/§7 above, each pinned by a test named in the report.

### Task 3 — the header's + Add card opens the dialog (#4)

**Files:** `src/pages/CreditCardsPage.tsx`, `src/pages/CreditCardsPage.test.tsx`.

**Implementation.** The `addPending` effect keeps its condition (`addPending.current && views.section ===
'manage'`) and deps (`location.key`, `views.section`); its `requestAnimationFrame` becomes `queueMicrotask` with a
cancelled flag (decision 7). The header button gains `aria-haspopup="dialog"`; its name and onClick stay.

**Tests:**
- Updated: "switches to Manage, then opens the "New card" dialog with the caret in Card name; Manage's own depth
  is restored under it" (was: lands only after the view's scroll restore). Frames run as they do; a `scrollTo`
  spy records where the caret stands at the moment LocalSections restores Manage's depth: in Card name already,
  under the open dialog — no frame waited for (spec §10.3).
- New (review): "waits for the switch when Manage was visited before and stays mounted: the Manage tab is
  selected as the caret lands in Card name". A Manage visited earlier stays mounted, its roster's handle attached
  before the press; a focus listener on Card name records the Manage tab's `aria-selected` each time the caret
  arrives: exactly `["true"]` (the wait for the switch — a press that opened before switching records
  `["false"]`, and the first-visit test above cannot tell).
- Updated: "opens the dialog when Manage is already the view, and hands the caret to the "+ New card" slot when
  it closes (D9)"; "opens the dialog from a card detail, dropping ?card="; "spends the press once it has opened
  the dialog: a later navigation on Manage opens nothing".
- Updated: "retains an unfinished card draft across tasks and Add card opens management" (was: the inset stayed
  open across a tab switch; the tabs are under the scrim now: Close keeps the draft, and the slot brings it back).
  Its describe runs under realistic focus (review), so the caret it finds in Card name is in the live dialog.
- Updated: "renders through PageFrame with the add action in the title row" (+ `aria-haspopup="dialog"`).
- Replaced: "only puts the caret back in the edit's name box while an edit is open" → (a) "keeps the roster
  handle's word: an openAdd during an edit only puts the caret back in the edit's name box" (CardsPanel with a
  ref, driven through `openAdd`; its guard is defensive — useFormDialog closes the dialog when the edit ends,
  `opened` included, so the test passes with or without it) and (b) "sits under the scrim while an edit's dialog
  is open, so it never presses into an edit" (the header is inert).

**Acceptance:** A2, A3.

### Task 4 — Categories & weights' form in a dialog (#5)

**Files:** `src/components/creditcards/CategoriesPanel.tsx`, `src/pages/CreditCardsPage.test.tsx`.

**Implementation.** As Task 2 with `id: 'cards:category-form'`, titles "New category" / "Edit category", subtitle
`editedCategory?.name`, size `m`, `focusOnOpen: '#reward-category-name'`; `useEscapeCancel` removed; the hold,
D16 (decision 3), `onDeleted` without `open()`, the class list, `aria-haspopup` on Edit; decision 6's banner
under the empty note.

**Tests (realistic focus):** the Categories describes updated as the roster's (slot + parked form; the "New
category" dialog of size m with the four fields and the foot in order — Close before the Edit; Close / Escape / ×
keep the draft; the add's hold and D15 close on the flashed row; the edit's hold; the refused edit's Cancel and
Escape; "Edit category" naming the row with no Close; the edit save's slot-then-row caret; the last category's
delete hands the caret to the slot (D10); an edit that ends on a row gone from the list — by a re-render, the Hide
under the scrim now); replaced: "keeps the inset open in add mode when the category in edit is deleted" → the
inert rows; updated: "offers the slot under the seed note — the form waits for it (D10) — and a failed seed says
so under the note" (was: the form open under the seed note, the failure in its foot); new: the add's frame before
the close, the refused add, D16 ("calls blur on the field holding the caret before an edit's reset, and the reset
still wins"), and from the review "keeps a refused add's sentence with its draft when Close puts it away over an
empty list: nothing stands under the note (review M1)" and "says a failed seed under the note even while an add's
draft waits put away" (decision 6). Also "a new category names no position" (comment),
and Polish L7's two editors (`it.each` over both panels: the named invalid field in the dialog; Escape ends the
edit on the row's Edit, the dialog gone).

**Acceptance:** B1–B4 and §3.3/§7.

### Task 5 — the CSS that reached the forms through the page

**Files:** `src/pages/CreditCardsPage.css`, `src/components/creditcards/manageCss.test.ts`.

A probe (temporary, never committed) matched every rule in `src/**/*.css` against every element of both forms,
inline under the page as main renders them and in the dialog layer's real chain (`.dialog-layer > .dialog.dialog-l
/-m > .dialog-body > .dialog-mount > .dialog-host > form`), in add, dirty, edit and refused states.

| Rule lost in the dialog | What it does | Action |
|---|---|---|
| `.credit-cards-page input.field-input:not([inputmode]):not([type])` | word boxes read as words: `text-align: left; font-family: inherit` (Card name, Authorized users, Card notes, Category name) | **Re-anchored**: the selector list gains `.roster-form input.field-input:not([inputmode]):not([type])` and `.categories-form input.field-input:not([inputmode]):not([type])` |
| `.credit-cards-page select.field-input` | pickers read as words (Rewards currency, Owner, Linked liability account, Spending category, Pin to card) | **Re-anchored**: `+ .roster-form select.field-input`, `.categories-form select.field-input` |
| `.local-section-panel [id] { scroll-margin-top }` | keeps a page-scrolled id target clear of the sticky scope row | Not re-anchored: page-scroll geometry. Inside a dialog the body is the one scroller and `revealEditor` keeps its own margin there (`revealInDialogBody`). |
| `.form-add-row + .form-inset { margin-top: 0.6rem }` | the inset's gap under its slot | Not re-anchored: the frame is the dialog's (its body padding); the controller deletes the rule at integration. |

Specificity: each new selector weighs the same as its page twin ((0,4,1) and (0,2,1)), so it outranks
`.field-input`'s monospace (panels.css) as the page rule does; on the page both match with the same declarations,
so nothing else on the page changes. The pin: `manageCss.test.ts` holds the whole rule as one folded line (its
existing idiom), and roster.css / categories.css still carry no `roster-form` / `categories-form` selector.

**Foundation concern (reported, not overridden here):** `.dialog-body { line-height: 1.5 }` is inherited by every
form in every dialog, where the page left `normal`. Controls that inherit line-height (`button { font: inherit }`
— the foot's Save, Cancel, Close — and the labels' text) stand a few pixels taller than inline; inputs and selects
do not (their UA `line-height` is not inherited). Every lane sees the same; one fix belongs in `dialog.css`.

### Task 6 — verification

- The CSS probe again on the branch (temporary copy in `src/pages/`, removed after): no page-scoped rule lost
  except the two rows marked "not re-anchored".
- The lane's test set in ONE vitest process, `--minWorkers=1 --maxWorkers=1`: every test file under
  `src/components/creditcards/` and `src/pages/CreditCardsPage.test.tsx`, plus every test file importing a module
  this lane changed (grep `CardsPanel`, `CategoriesPanel`, `CreditCardsPage`), plus `src/guide/cardsGuide.test.ts`
  (the guide's pinned cards wording, unchanged).
- `npx tsc -p tsconfig.app.json --noEmit`, `npx tsc -p tsconfig.node.json --noEmit`.
- `npx eslint` on every touched file, compared with main's versions.

## For the guide lane (facts, not copy)

- **+ Add card** (title row) switches to Manage, then the "New card" dialog opens with the caret in Card name.
- **+ New card** under the roster and **+ New category** under the list open their dialogs; a row's **Edit** opens
  "Edit card" / "Edit category" naming the row.
- In add mode **Close** (foot), the dialog's × and Escape put the dialog away, the draft kept: the slot reads
  "+ New card · draft kept" and takes the caret. In an edit, × and Escape are the edit's **Cancel**: the edit ends
  and the row's **Edit** takes the caret.
- **Add card** / **Add category** close the dialog once saved; the new row flashes and its Edit takes the caret.
  A refusal keeps the dialog open with the sentence in its foot.
- An empty list does not open its form: press the slot. A failed **Start with the spreadsheet's categories** says
  so under the "No categories yet." note.
- A click outside never closes these forms.
