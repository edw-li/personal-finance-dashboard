# Lane P6 — Spending + Portfolio: Budgets, Allocation targets, Set price and holding details in dialogs

Batch 3 ("dialog surfaces"), Phase 2. Spec: `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md`
§4 rows #13–#15, §3.6 (holding details at `l`), amended by §10 (§10 wins). Branch `feat/dialogs-p6-spend-port`
from `feat/dialogs` at b11fcd17 (the F1 foundation: `<Dialog>`, the provider's dialog layer, `useRecordFeedback`'s
landings, `installRealisticFocus`).

## Rules this lane works under

From the common brief and the controller's note to every page lane:

1. **Cosmetic only (spec §7).** No backend change, no new request, no payload change. Every save / delete / undo /
   seed handler keeps its body. Drafts stay where they are held (BudgetPanel's `editors`, TargetForm's `rows`,
   SecuritiesPanel's `price`). Every `id`, every `name`, every existing button's accessible name, the field order
   and the list order stay. Every figure stays.
2. **A ref `returnTo` is read at open:** the trigger renders BEFORE its `<Dialog>` in the JSX.
3. **A page-owned dialog's `onClose` and the page's own Cancel / Close / Save handlers run while the page is STILL
   inert.** Never focus the page synchronously there. Land focus in a layout effect of the commit that closes the
   dialog layer. Every landing is proved with `installRealisticFocus()`.
4. **Never gate `<Dialog>` children on `open`:** the exit animation copies what is on screen in the commit that
   closes it. Each dialog here keeps rendering the content it last showed.
5. **`busy` is the editor's OWN saving flag:** BudgetPanel `saveState.status === 'saving'` (never the seed's
   `busy`), TargetForm's `saving !== null`, SecuritiesPanel's `pricing`.
6. Do not edit `src/components/dialog/**`, `src/components/feedback/**`, `DetailPanelProvider.tsx`, `details.css`,
   `src/charts/**`, `ChartCard.tsx`, `src/guide/**`, `panels.css`, `useRecordFeedback.ts`.

## Decisions this plan makes where the spec is silent

1. **One landing helper, `useAfterDialog()`** — a new file `src/components/portfolio/useAfterDialog.ts`, beside
   `useRecordFeedback` (whose landing it copies, and which the comp panels already import from this folder). It
   returns `afterDialog(land)`: with no dialog open, `land` runs now; with one open, it waits and runs in the
   layout effect of the commit in which the provider reports `dialogOpen` false. That commit comes after the
   `<Dialog>`'s cleanup closed the entry and the provider released the page, and this component's layout effect
   runs before the provider's own (a child's effects first), so the provider's hand-back to `returnTo` finds the
   caret already settled and leaves it (spec §10.1 I1). It is the same rule `useRecordFeedback.focusRow` keeps;
   that hook lands only on a row's `[data-edit]`, and these editors land on a row's toggle, a row's Set price and a
   card's trigger. Without a provider (tests, embeds) nothing is ever "open", so `land` runs at once — the old
   inline behaviour.
2. **One `<Dialog>` per editor, not one per row** (#13, #15). A first budget moves its category from the
   unbudgeted list into the meter list; a per-row `<Dialog>` would unmount with the old row and close the dialog
   the reader is saving in. One panel-level `<Dialog>`, rendered at the panel's foot, keeps one entry open across
   the move, and with it the caret. The category (security) it shows is a state of its own, set on open and kept
   after close (`dialogFor` / `priceFor`), so the exit copy shows what the reader closed (rule 4).
3. **#13's row flash stays where main has it.** The save's rAF flashes the row under the scrim; a flash moves
   nothing, so §10.3's M14 ("the saved row's reveal waits for the close") has nothing to hold back here — main's
   save never revealed the row; its one page move was focusing the moved editor's box, which now never leaves the
   dialog. The pinned test ("flashes its meter") stays as it is.
4. **#14 keepMounted, the form mounted lazily and kept.** The TargetForm mounts on the first Set/Edit targets and
   then stays mounted, parked in the provider's hidden holder while closed. A **generation key** (`formGeneration`)
   restores main's unmount semantics where main had them: Close editor, ×, Escape and a save mark the next
   Set/Edit targets as fresh, and that press bumps the key in the same commit that opens the dialog, so the reader
   sees a form seeded from the current data (main mounted a fresh form on every open, seeding every slice from
   that moment's data). **Classify** — which closes the dialog layer (`detailPanel.close()`, AllocationPanel
   82-89) — marks nothing: the typed targets wait in the parked form for the next press (§10.3 I10). Bumping at
   OPEN and never at close keeps the exit copy whole (rule 4). The key stays
   `${by}:${scope_key}:${updated_at}` plus `:${formGeneration}` (spec #14 "Keyed by dimension, scope and updated_at").
5. **#14's saving flag moves up** from TargetForm to AllocationTargetEditor, which renders the `<Dialog>` and must
   pass it as `busy`. TargetForm still sets it around its own save; nothing else reads it.
6. **#14's Classify is told apart in the dialog's `onClose`.** The form's Classify button calls a wrapper that
   raises a flag for the duration of the page's `onClassify()`; `onClose` called inside it closes without the
   discard and without the trigger landing (the caret goes where Classify sends it: the classifications card).
   Without a provider `detailPanel?.close()` does nothing and the editor stays open, as on main.
7. **#14's "Close editor" is a BusyButton**, `inert` while the form saves — × and Escape hold then too (the
   provider's busy rule), and the foot's Close goes quiet the house way. On main the trigger-Close could unmount a
   form mid-save.
8. **#14's empty note always shows** under "No active targets…" (main hid it while the inline editor stood in its
   place). The editor is no longer in the card; hiding the note would collapse the card under the scrim.
9. **The page-level Escape handlers go.** BudgetPanel's `useEscapeCancel(panelRef…)` (spec I9 says so), TargetForm's
   `useEscapeCancel(editor…)` and the price form's own `onKeyDown` Escape: the provider's Escape calls each dialog's
   `onClose`, which runs the same close. One path, held while busy.
10. **Escape in an AmountInput that holds a fresh edit** (budget amount, price): AmountInput claims the first
    Escape to revert the box (its documented modal courtesy, propagation stopped), so the dialog closes on the
    second. On main BudgetPanel's native panel listener ran first and closed on the first Escape (and the revert
    still happened); the price form already behaved as the dialog now does. Recorded as a deviation; not changed
    (AmountInput is shared).
11. **The holding dialog** gains `size: 'l'` and nothing else: provider-owned, its × "Close details", the backdrop
    closes it (§3.6).

## Task 1 — `useAfterDialog` and #13 Budgets (`BudgetPanel.tsx`)

Files: `src/components/portfolio/useAfterDialog.ts` (new), `src/components/spending/BudgetPanel.tsx`,
`src/components/spending/BudgetPanel.test.tsx`, `src/components/spending/budgets.css`,
`src/components/spending/budgetsCss.test.ts`.

Tests first (the file installs `installRealisticFocus()` in `beforeEach`; `renderPanel` mounts the card in
`<ConfirmProvider><DetailPanelProvider>` as App.tsx nests them):

- **Opens as a dialog:** Edit Food budget → `dialog` "Budget — Food", class `dialog-m`; it holds the editor (the
  `.budget-editor` with its form and suggestion chips); the amount box takes the caret (selected); the toggle keeps
  its name, `aria-expanded="true"`, gains `aria-haspopup="dialog"`; the row keeps `aria-current`.
- **Escape closes and focuses the toggle:** Escape on the month box → no dialog, caret on "Edit Food budget",
  `aria-expanded="false"`; × ("Close") does the same; a fresh edit in the amount box takes two Escapes (decision 10).
- **Backdrop does not close it** (`closeOnBackdrop={false}`).
- **Busy:** while the PUT is on the wire × is `aria-disabled` and Escape is held; the dialog stays.
- **After Save it stays open and lists the history it wrote:** the history rows render inside the dialog, Saved in
  its form, the caret still inside the dialog.
- **A first budget moves its row; the dialog stays:** a Host re-renders the matrix with Rent budgeted after the
  save; the dialog (same element) stays open with the caret inside it; Escape lands on the row's NEW toggle "Edit
  Rent budget" (the toggle lookup stays in the row, I9).
- **Validation in the dialog:** the two amount errors and the month error render inside the dialog and focus their
  box (lookups against the dialog's content root, I9).
- **Delete in the dialog:** a history row's Delete removes it; the caret goes to the editor's amount box (368's
  focusAfter against the content root).
- **Drafts per category, one at a time:** type in Food, close, open Rent (Food's editor is not in the document),
  close, reopen Food → its typed amount is back.
- Updated with the same intent: "the editor shows suggestion chips … and opening another row closes the first"
  closes Food's dialog before opening Rent's (the page is inert under a dialog; jsdom would let the click through);
  the two tests that open an editor through a bare `render` mount the provider too.

Implementation:

- `useAfterDialog.ts`: the hook (decision 1).
- BudgetPanel: `dialogFor` state (decision 2); `editorRef` on `.budget-editor`; `closeEditor` = the dialog's
  `onClose`: state as before, then `afterDialog(() => toggle of the row.focus())` (the row lookup `entryFor` stays
  under `panelRef`); `useEscapeCancel` and its import go; the toggle's open sets `dialogFor` inside its `flushSync`
  and reveals `editorRef.current` (483); save's three `revealEditor` calls (323, 329, 334) and the rAF's input
  fallback (350) read `editorRef.current`, the rAF's row flash (348) stays a row lookup; removeRow's `focusAfter`
  (368) reads `editorRef.current`; `onRestored` sets `dialogFor` with `openEditor`; the two
  `{openEditor === category.id && editorBlock(…)}` lines go; one `<Dialog id="spending:budget-editor"
  open={openEditor !== null} title={`Budget — ${name}`} size="m" closeOnBackdrop={false}
  busy={saveState.status === 'saving'} onClose={closeEditor}>` at the panel's foot renders
  `editorBlock(dialogCategory, its budget)`; the toggle gains `aria-haspopup="dialog"`.

CSS (budgets.css): no rule reached the editor's controls through a page, card or row ancestor (the only ancestor
rules that matched the editor itself are `.budget-entry > *` — `grid-column`, meaningless outside the grid — and
`.local-section-panel [id]`'s scroll margins, which a dialog's reveal does not use). The editor's own frame would
draw a box inside the dialog's frame; it goes there, as `.dialog-body .form-inset` drops an inset's:

| Rule | → In the dialog |
|---|---|
| `.budget-editor { margin; padding; border; border-radius }` | `.dialog-body .budget-editor { margin: 0; padding: 0; border: 0; border-radius: 0; }` (new, two classes) |

Pinned in `budgetsCss.test.ts`.

Commits: `feat(dialogs-p6-spend-port): …` with its tests; `style(…)` / CSS with its pin if separate.

## Task 2 — #15 Set price (`SecuritiesPanel.tsx`)

Files: `src/components/portfolio/SecuritiesPanel.tsx`, `src/components/portfolio/SecuritiesPanel.test.tsx`,
`src/components/portfolio/portfolio.css`, `src/components/portfolio/portfolioCss.test.ts` (new).

Tests first (provider-mounted, realistic focus):

- **Opens a small dialog:** Set price → `dialog` "Set price — HOUSE", `dialog-s`; the Price box takes the caret; the
  form carries `price-form` and its input `price-mini`; Set price has `aria-haspopup="dialog"`; the actions cell no
  longer holds a form.
- **Escape, ×, Cancel:** each closes it and the caret lands on the row's Set price.
- **The inline error:** an empty Save says "Price is required" inside the still-open dialog and focuses the box.
- **Save closes and flashes the row:** PUT called with the canonical price; the dialog closes; the row has
  `data-flash`; the caret is on the row's Set price.
- **Busy:** while the PUT is on the wire × is `aria-disabled`, Escape is held, the dialog stays.
- Existing price tests ("canonicalizes…", "never evaluates an =-expression…", "focuses the manual price…", "focuses
  the missing … manual price") keep their assertions; those that open the form mount the provider.

Implementation: `priceFor` state (decision 2) and `priceForm` ref; `closePrice` = state as before, then
`afterDialog(() => the row's [data-price].focus())`; Set price sets `priceFor`, reveals `priceForm.current` in its
microtask; the empty-price reveal reads `priceForm.current`; the form leaves the actions cell for one
`<Dialog id="portfolio:set-price" open={pricingId !== null} title={`Set price — ${ticker}`} size="s"
closeOnBackdrop={false} busy={pricing} onClose={closePrice}>` after the table, `className="price-form"`, its own
Escape `onKeyDown` gone (decision 9); `aria-haspopup="dialog"` on Set price.

CSS (portfolio.css). Inline, the form sat in `.port-table td.row-actions` inside `.table-scroll`:

| Rule on main | Matched | → In the dialog |
|---|---|---|
| `.row-actions .price-mini { width: 12ch }` | the Price box | `.price-form .price-mini { width: 12ch }` (replaces it: the box is only ever in this form) |
| `.row-actions button { margin-right: 6px }` | Save price, Cancel | `.row-actions button, .price-form button` |
| `.form-actions button, .row-actions button { border … padding }` and its `:hover`, `:disabled`, `:focus-visible` | Save price, Cancel | `.price-form button` joins each list |
| `.port-table { font-size: 13px }` (inherited) | the label, the box, the buttons' inherited size | `.price-form { font-size: 13px }` |
| `.port-table td { white-space: nowrap; text-align: left }` (inherited) | the form's line | not carried: left is the default, and the 30rem dialog fits the line; at the narrow sheet it may wrap rather than overflow |
| `.table-scroll :is(a, button, .button):focus-visible { outline-offset: -2px }` | Save price, Cancel | not carried: the ring was inset only so the scroll box would not clip it; in the dialog it draws outside, 2px, as `.row-actions button:focus-visible` states |

Pinned in a new `portfolioCss.test.ts` (comments out, whitespace flattened).

## Task 3 — #14 Allocation targets (`AllocationTargetEditor.tsx`)

Files: `src/components/portfolio/AllocationTargetEditor.tsx`, `src/components/portfolio/allocationExperience.test.tsx`,
`src/components/portfolio/allocation.css`, `src/components/portfolio/allocationCss.test.ts`; AllocationPanel.tsx only
if needed (not expected: its `classify` already closes the dialog layer first).

Tests first (provider-mounted, realistic focus):

- **Opens as a dialog; the trigger keeps its label:** Set targets → `dialog` "Allocation targets — Asset class",
  `dialog-m`; the trigger still reads "Set targets" (never "Close editor"), `aria-haspopup="dialog"`; the first
  target cell's box takes the caret.
- **Close editor in the foot, ×, Escape:** each closes it and lands on the trigger; Close editor sits in the form's
  `.form-actions.dialog-foot` after Save draft and Activate targets; closed, the form is parked
  (`.dialog-holder`); the next Set targets shows a fresh form (the typed value gone, as main's unmount did).
- **Classify keeps the typed targets:** with an `onClassify` that does what AllocationPanel's does
  (`detailPanel.close()` first), Classify closes the dialog; Set targets again shows the typed value.
- **Save focuses the trigger and closes:** Save draft → the dialog closes, caret on the trigger, `onChanged` called,
  the toast offers Undo.
- **Undo toast:** a refused Undo after the close focuses the trigger (existing test, provider-mounted).
- **Keyed by dimension, scope and updated_at:** a re-render with a new `updated_at` while open re-seeds the form.
- **Busy:** while a save is on the wire ×, Escape and Close editor hold.
- Updated with the same intent: "focuses the first editable target and returns Escape to the trigger" — closed,
  the editor is parked, not unmounted, so it asserts the dialog is gone and the box is parked; the other existing
  tests mount the provider and read inside the dialog.

Implementation: decisions 4–8; `TargetForm` takes `saving`/`setSaving`, `formRef` (its root) and the Classify
wrapper; its mount-time reveal and `useEscapeCancel` go (the open reveals the first target cell after `flushSync`;
Escape is the dialog's); `<Dialog id="portfolio:allocation-targets" open={editing} title="Allocation targets —
{dimension label}" size="m" keepMounted closeOnBackdrop={false} busy={saving !== null} returnTo={trigger}
onClose={…}>` after the trigger row and hints.

CSS (allocation.css): no rule reached the form's controls through the card or page (`.form-actions button` and
`.port-table` are unscoped and follow it). The form's own panel would draw a second box inside the dialog:

| Rule | → In the dialog |
|---|---|
| `.allocation-target-form { background; border; border-radius; padding; margin }` | `.dialog-body .allocation-target-form { margin: 0; padding: 0; border: 0; border-radius: 0; background: none; }` (new) |
| `.form-actions` (Save draft, Activate targets, + Close editor) | gains `.dialog-foot`: dialog.css pins it to the body's foot |

Pinned in `allocationCss.test.ts`.

## Task 4 — Holding details at `l` (`PortfolioPage.tsx`)

Files: `src/pages/PortfolioPage.tsx` (the `portfolio-holding` request only), `src/pages/PortfolioPage.test.tsx`.

Test first: `/portfolio?ticker=voo` mounted in `DetailPanelProvider` opens `dialog` "VOO" with class `dialog-l`,
subtitle "Holding details", × "Close details"; Escape closes it and the section's heading reads "Holdings" again.

Implementation: `size: 'l'` in the request.

## Task 5 — Verification

- The lane's tests in ONE vitest process, `--maxWorkers=1`: `src/components/spending`, `src/components/portfolio`,
  `src/pages/PortfolioPage.test.tsx`, `src/pages/SpendingPage.test.tsx` (it mounts BudgetPanel), plus any other
  test importing a changed module.
- `npx tsc -p tsconfig.app.json --noEmit`, `npx tsc -p tsconfig.node.json --noEmit`.
- `npx eslint` on every touched file; no new errors or warnings against main.
- The CSS reach script (main inline vs branch dialog markup) re-run with the new classes: nothing LOST on the
  controls.

## Acceptance (spec §4 rows, §10.3)

- #13: Set budget / Edit budget open "Budget — {category}" (`m`, backdrop ignored, busy = the editor's save);
  suggestion chips; dated history with Delete; one editor at a time; typed drafts kept per category; Escape closes
  and focuses the row's toggle; after Save it stays open and lists the history it wrote; the toggle keeps
  `aria-expanded` and has `aria-haspopup="dialog"`.
- #14: Set targets / Edit targets open "Allocation targets — {dimension}" (`m`, keepMounted, backdrop ignored, busy =
  the form's save); the trigger keeps its label; Close editor in the foot and ×; the first target cell revealed on
  open; Escape; the Undo toast; Save focuses the trigger and closes; keyed by dimension, scope and updated_at;
  Classify keeps the typed targets.
- #15: Set price opens "Set price — {ticker}" (`s`, backdrop ignored, busy = the price save); Escape; the inline
  error; Save closes and flashes the row; the caret returns to the row's Set price.
- Holding details open at `l`.
- No sync focus while the page is inert; every landing proved under `installRealisticFocus()`.

## As built (where it differs from the tasks above, and the controller's round-2 facts)

- **D16 in every close.** BudgetPanel's `closeEditor`, SecuritiesPanel's `closePrice` and the targets editor's
  close and save paths call `blurActiveInside(<the editor's root>)` before their landing, as the common brief asks
  of every handler that ended an edit by focusing the page. Budgets came first without it and got its own fix
  commit with a test (a typed "=400+25" closed with × reaches the draft as 425.00).
- **#14 keeps a guarded mount reveal.** The open reveals the first target cell after `flushSync` (decision 4's
  form still sits in the hidden holder when its own effect runs at that mount). The mount effect stays for a
  form re-seeded while the dialog is open (a new `updated_at`), skipped when the form is inside `[hidden]`.
- **#14's trigger is also `returnTo`** (rendered first, so the ref is read at open): the fallback if a landing
  finds nothing, e.g. Classify from a page without a classifications card. The trigger landing itself is
  `useAfterDialog`, and Classify (its flag) lands nowhere, leaving the caret where the page sends it.
- **Round-2 facts.** This lane uses `<Dialog>` only, so M-2 (`onCancelEdit` for `useFormDialog`) has nothing to
  reach here. Nothing works around the foundation's three open items: the opening caret comes from
  `revealEditor`, main's own call, retargeted to the dialog; the closing dialogs keep their content through
  `dialogFor` / `priceFor` / the generation key, never by gating on `open`; the dialogs' taller line-height (D21)
  is left to the foundation.
