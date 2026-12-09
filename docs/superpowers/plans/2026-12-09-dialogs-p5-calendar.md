# Dialog surfaces — lane P5 "Calendar" — implementation plan (2026-12-09)

**Goal:** the Calendar's three on-demand surfaces become centered dialogs on the F1 foundation: the event form
(#11), "Your figure" (#12) and the day drawer (§8 P5, now the day dialog). Cosmetic only: no request, payload,
handler body, id, name or existing accessible name changes.

**Spec:** `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` — §4 rows #11 and #12, §8 P5, and §10
(which wins): §10.3 "#11 (C8)" (no stacking from the day dialog), "#12 (C9, D17)" (the popover stays under
Your figure), §10.1 (controlled `<Dialog>`, `busy`, `initialFocus`, realistic focus). Common brief:
`scratchpad/dialogs/phase2-common.md`; foundation notes: `scratchpad/dialogs/f1-notes.md`, plus the
controller's note (2026-12-09): returnTo triggers render BEFORE their `<Dialog>`; `onClose` / Cancel run while the
page is still inert, so focus lands after the closing commit (rAF or effect), proven with
`installRealisticFocus()`; `<Dialog>` children are never gated on `open`; `busy` is the form's own saving flag.

**Files (this lane only):** `src/pages/CalendarPage.tsx`, `CalendarPage.test.tsx`, `CalendarPage.css`,
`calendarCss.test.ts`; `src/components/calendar/AddEventForm.tsx`, `DayDrawer.tsx` (+ test),
`EventDetails.tsx` (+ test), `CalendarGrid.tsx` (+ test). Not touched: `src/components/dialog/**`,
`src/components/feedback/**`, the provider, `details.css`, `panels.css`, `src/guide/**`, the palette.

## Decisions this plan makes where the spec is silent

1. **The event form dialog keeps the provider id `calendar-add`** (spec §3.6 names it), mount on open, `m`,
   `closeOnBackdrop={false}`, `busy={saving}` (saveState.status === 'saving' — the form's own), `returnTo` the
   header's **Add event** (the landmark the panel used: every other opener — the popover's or the day's Edit,
   the day's Add event on — leaves with the replace). `onClose` is the page's `cancelForm`: ×, Escape (and
   Back, never offered) behave as Cancel, which "returns to whatever opened it" (its rAF lands after the
   closing commit). Today × only cleared the form and the focus went to Add event; Escape already ran
   `cancelForm` through the form's own `useEscapeCancel`. One behaviour for all three is the spec's §3.3 rule.
2. **No-provider fallback stays the inline card** (tests, embeds): `useDetailPanel() === null` renders the
   card above the grid exactly as today, with the form's own `useEscapeCancel`. With a provider the form is in
   the `<Dialog>` only, and Escape is the provider's.
3. **The form keeps its last mode while it closes** (`formMode` state, derived at render from the open form
   with Dialog's own pattern, so the two openers stay as they were — review P2-M4): the Dialog's children are
   never gated on `open` (controller note 3), so the closing render needs a mode — "Save changes" must not flip
   to "Save event" in the exit copy.
4. **Focus on open moves into AddEventForm**: a layout effect `revealEditor(form, '#cal-event-date' |
   '#cal-event-title')` on mount and on `focusTick` (the page's formTick). A mount-on-open Dialog mounts its
   children only once their host is in the dialog body, so this lands without the old `requestAnimationFrame`
   and keeps today's select-all on the edit title. CalendarPage:392-405 (the `formShown` / `activeId` effect)
   is deleted; no `activeId` reader remains (§10.1 I8). The unused `dateRef` / `titleRef` props go.
5. **The form's verbs are the dialog's sticky foot** (`.dialog-foot` on `.cal-form-actions` when hosted in the
   dialog; spec §2.1 "Save and its status are always on screen"). In the flex-wrap form the foot spans its own
   line edge to edge: `flex: 0 0 calc(100% + 2 * var(--dialog-pad-x))`.
6. **`hosted: 'panel' | 'card'` becomes `'dialog' | 'card'`**, and `.cal-form-panel` becomes
   `.cal-form-dialog` (same declarations: the fluid columns the dock used, now in a 42rem dialog).
7. **Your figure** (`calendar-figure:{event.key}`, `s`, title "Your figure — {label}", `closeOnBackdrop={false}`,
   `busy={saving}` — the event's own override in flight, which is the figure's save): the trigger is always
   rendered for a generated event (it used to hide while its form showed) with `aria-haspopup="dialog"`, BEFORE
   the `<Dialog>`, which is its `returnTo`. `initialFocus={FIELDS}` (the Amount you paid box; AmountInput
   selects on focus). `closeFigure` becomes `setFigureOpen(false)`: the focus back on the trigger is the
   provider's return after the closing commit (controller note 2) — in the popover, in the list's expansion,
   and in the day dialog once it is uncovered (I4). `useEscapeCancel`, `flushSync` and `revealEditor` leave
   EventDetails; `saveFigure` keeps its body.
8. **D17, the popover's handlers** read the event's dispatch path (`composedPath()`), not the target's
   ancestors at listener time: by the time the popover's document listener hears an Escape, the provider has
   already closed the figure dialog and its DOM has left the document. A press or an Escape dispatched inside
   `.dialog-layer` is never the popover's.
9. **The day dialog** (`calendar-day`, `m`, title the date, `closeLabel="Close the day"`, info dialog: the
   backdrop closes it). Subtitle "{n} event(s)": the drawer's accessible name was "{date} — {n} events"; the
   dialog's name is its title, so the count moves to the subtitle (§7: every figure still shows). Opening focus
   is the dialog itself (the drawer focused its heading). Its own Escape handler goes (the provider's is the only
   one); `onClose` is the page's `closeDrawer`, whose focusTick returns the caret to the cell after the closing
   commit. Its `returnTo` is the cell too (`dayReturnRef`, set in `openDay` — review P1-M1), for the closes
   that bring no landing of the page's own (a Delete inside it). **Add event on {date}** sits in the dialog's
   sticky foot (`.dialog-foot`).
10. **A row's verb that takes its own row away** (Hide: the event leaves the visible list; Use the estimate: the
    button leaves) dropped the caret on `<body>`; under a modal dialog the page's landing (`focusDay`, the cell)
    is inert. The day dialog takes it back: a layout effect puts the caret on the dialog itself whenever it is
    the live dialog and the caret is lost (`caretLost()`). Parked under Your figure it does nothing.
11. **`aria-haspopup="dialog"`** on every opener: header Add event, the day number, "+N more", Add event on
    {date}, EventDetails' Edit and Your figure.
12. **The day dialog's rows run edge to edge** as they did in the drawer: the rows bleed through the body's side
    padding and take it back as their own; each row draws its hairline above (the foot's hairline closes the
    list), so no double line meets the foot. Dead drawer-shell CSS goes: `.cal-drawer`, `.cal-drawer-title:focus`,
    `.cal-drawer-footer`, and the `assistant.css` import (the drawer rode the assistant's shell).

## Tasks

### Task 1 — EventDetails: Your figure in a dialog (#12)
Files: `EventDetails.tsx`, `EventDetails.test.tsx`.
Tests first (provider + `installRealisticFocus`):
- opens a dialog "Your figure — {label}", class `dialog-s`, the trigger carries `aria-haspopup="dialog"`, the
  caret in **Amount you paid**;
- Cancel, Escape and × each close it and the caret returns to **Your figure**;
- a click outside (pointerdown + click on the backdrop) does not close it (D6);
- **Save figure** stays quiet (`aria-disabled`) and sends nothing until the amount parses;
- a successful save (onOverride → true) closes it, caret on the trigger; a refused one (false) keeps it open;
- `saving` holds it: × `aria-disabled`, Escape leaves it open;
- custom events have no **Your figure**; **Edit** carries `aria-haspopup="dialog"`;
- the existing save / Use the estimate test keeps its payload assertions.
Acceptance (#12): generated only; Use the estimate a one-click write; Escape; Close focuses the trigger;
closes after a successful save; Save inert until the amount parses.

### Task 2 — DayDrawer becomes the day dialog
Files: `DayDrawer.tsx`, `DayDrawer.test.tsx`, `CalendarPage.css`, `calendarCss.test.ts`.
Tests first (provider):
- a dialog named by the date, `dialog-m`, subtitle "3 events", × "Close the day", the dialog itself focused;
  the cash line and the rows as before;
- a row expands to its details; Escape, × and a click outside each call `onClose`; **Add event on {date}**
  (in `.dialog-foot`, `aria-haspopup="dialog"`) calls `onAddOnDay(day)`;
- with realistic focus: a row's verb that removes its row leaves the caret on the day dialog, not `<body>`;
- the zero-estimate badge test unchanged.
CSS (pinned in `calendarCss.test.ts`): `.cal-drawer-rows` bleeds (`margin-inline: calc(-1 *
var(--dialog-pad-x, 0px))`); `.cal-drawer-row` pads by `var(--dialog-pad-x, 0.75rem)` and draws `border-top`;
`.cal-drawer-expansion` keeps its 0.65rem indent past the row's padding, no border; `.cal-drawer-rows >
.empty-note` takes the side padding back; `.cal-drawer-cash` is a plain muted line; no rule names `.cal-drawer`,
`.cal-drawer-title` or `.cal-drawer-footer`.

### Task 3 — AddEventForm and the event form dialog (#11)
Files: `AddEventForm.tsx`, `CalendarPage.tsx`, `CalendarPage.test.tsx`, `CalendarPage.css`, `calendarCss.test.ts`.
Tests first (`renderInShell`: MemoryRouter › ToastProvider › DetailPanelProvider › Routes, as App nests them;
realistic focus):
- header **Add event** (`aria-haspopup="dialog"`) opens "Add event", `dialog-m`, caret in `#cal-event-date`
  (today's date); while it is open the header's SaveStatus is absent though the form's shows "Unsaved changes";
  a click outside is ignored; × closes and the caret lands on **Add event**;
- an edit from the chip popover: "Edit event", caret in `#cal-event-title`; Escape returns the caret to the chip
  (Cancel returns to whatever opened it);
- save (grid) closes it and lands on the saved day's cell, in another month too (`?month=` written); save (list)
  lands on `[data-custom-event-id]`;
- validation keeps it open: a bad amount focuses `#cal-event-amount`, an Until before the date focuses
  `#cal-event-until`, each with its sentence;
- `?add=1&date=` in another month opens "Add event on {date}" and the URL carries only `?month=`;
- saving holds it (× `aria-disabled`, Escape ignored) until the request answers;
- leaving the page (a route change) takes the dialog and the form with it;
- the panel-mock test now pins the request: `{ id: 'calendar-add', title, size: 'm', closeOnBackdrop: false,
  busy: false, controlled: true }`, and `close('calendar-add')` on unmount;
- the real-provider tests ("hosts the form…", "saves from the panel…") stay, renamed to the dialog and with
  realistic focus.
CSS (pinned): `.cal-form-dialog .cal-form-field { flex: 1 1 160px }`, `.cal-form-dialog .cal-form-field
.cal-form-input { width: 100% }`, `.cal-form-dialog .cal-form-note { flex-basis: 100% }`, `.cal-form-dialog
.cal-form-actions { flex: 0 0 calc(100% + 2 * var(--dialog-pad-x, 0px)) }`; no `.cal-form-panel` rule remains.

### Task 4 — The day dialog and Your figure on the page (C8, D17)
Files: `CalendarPage.tsx`, `CalendarGrid.tsx`, `CalendarPage.test.tsx`, `CalendarGrid.test.tsx`.
Tests first (`renderInShell`, realistic focus):
- "+N more" and the day number (`aria-haspopup="dialog"`) open the day dialog named by the date; Escape closes
  it and the caret is on the cell; a click outside closes it too; Enter on the focused cell opens it;
- C8: **Add event on {date}** replaces the day dialog — one dialog, "Add event on {date}", no "Back to …", caret
  in the date box; an event's **Edit** replaces it the same way and its Cancel lands on the event's chip;
- Hide inside the day dialog keeps the caret in the dialog;
- D17: Your figure from the chip popover opens over the still-mounted popover; a press inside the dialog
  leaves the popover open; Escape closes the dialog only and the caret is on the popover's **Your figure**;
  Save figure sends the full override body, closes after success, caret on the trigger, popover still open;
- stack: Your figure from the day dialog shows "Back to {date}"; Escape returns to the day dialog with the
  caret on its **Your figure**; Back does the same.
Code: the popover effect's `onKey` / `onDown` ignore events dispatched inside `.dialog-layer`
(`composedPath()`); CalendarGrid's day number and "+N more" gain `aria-haspopup="dialog"`.

### Task 5 — Verification
- Lane test set in ONE vitest process, `--maxWorkers=1`: `src/pages/CalendarPage.test.tsx`,
  `src/pages/calendarCss.test.ts`, every test under `src/components/calendar/`, plus every test file importing a
  changed module (grep `CalendarPage`, `AddEventForm`, `DayDrawer`, `EventDetails`, `CalendarGrid`).
- `npx tsc -p tsconfig.app.json --noEmit`, `npx tsc -p tsconfig.node.json --noEmit`.
- `npx eslint` on every touched file; compare with main (CalendarGrid's three react-refresh warnings are
  pre-existing).

## Acceptance (§4 rows, as amended by §10.3)

**#11** — triggers: header **Add event**; EventDetails **Edit**; the day's **Add event on {date}**; `?add=1[&date=]`.
Dialog: mount on open, `m`, titles "Add event" / "Add event on {date}" / "Edit event". Must keep: focus after save
on the month and the day or list item; Cancel returns to whatever opened it; validation focuses Amount or Until; on
arrival the month may change in the same URL write; leaving the page closes it; the header SaveStatus hidden while
open; from the day dialog Add event on and Edit REPLACE it (no Back).

**#12** — trigger: a generated event's **Your figure**. Dialog `s`, "Your figure — {label}". Must keep: generated
only; Use the estimate a one-click write; Escape; Close focuses the trigger; closes after a successful save; Save
inert until the amount parses; from the chip popover the popover stays under it and Close focuses the trigger in
the popover; from a day dialog it stacks (Back to the day).

**Day dialog** — `m`, titled with the date, "Close the day", backdrop closes it; keeps the events with their
expanding details, the cash line and **Add event on {date}**; Escape returns focus to the cell; Enter/Space on a
focused day opens it.

## Review round (2026-12-09)

New commits, no rebase. Lane set, both tsc projects and eslint rerun after them.

- **P1-M3** (81a6899b): `eventElement` prefers the live element and falls back to an inert one, so a Delete
  pressed in the day dialog fades the dialog's row, not the grid chip under the scrim; the restore's "is its chip
  on the grid?" check reads as before.
- **P1-M1** (6f2ba3f1): the day dialog's `returnTo` is the day's cell (`dayReturnRef`, focus-only, set in
  `openDay`; DayDrawer's new optional `returnTo` prop), so a Delete inside a day opened by mouse leaves the caret
  on the cell, not on the day number or "+N more".
- **P2-M4** (a7926415, pinned by 4ba49b6f): `formMode` is derived at render; `openAddForm` and `startEdit` are
  the base's byte for byte. The pin: an edit's exit copy says Save changes, not Save event.
- **P2-M1** (5ba013b9): CalendarGrid's `focusTick` comment names the day dialog.
- **P2-M5** (fc79a1ee): the panel-mock test no longer asserts the foundation's `controlled` flag.
- **P2-M7** (4136825c): pins for × on Your figure over the day (both close, caret on the cell), Cancel after
  Add event on {date} (caret on the header's Add event), and Your figure from a list row (a stack of one; Escape
  lands on Your figure in the row).
- **D21** (f9fae84d): `.cal-day-dialog { line-height: 1.5 }`, the dialog body's reading standard, over the
  foundation's inherited `normal`; the forms keep `normal`.

Left as they are: 7c / P1-M2 (Escape after a backdrop click on Your figure over the popover; the foundation adds
`preventDefault` on the backdrop's mousedown) and 7d (the restore's `setDrawerDay` can open the day over another
dialog). 7d also bypasses `openDay`: a day the restore opens takes as its `returnTo` the cell of the last day
opened through `openDay` (none yet: the element focused as it opens). That is the same day in the usual path
(Delete inside day X, then Undo). Only if another day was opened between the delete and its Undo does a second
Delete inside the restored day land on that other day's cell. Its Escape, ×, and backdrop still land on the
restored day's cell, which `landOn` made the active day.
