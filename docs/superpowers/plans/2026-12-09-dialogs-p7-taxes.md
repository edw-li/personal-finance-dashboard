# Dialog surfaces — lane P7 "Taxes" — implementation plan (2026-12-09)

**Goal:** the two anchored popovers on the Taxes page become centered dialogs: **New tax year…** (spec §4 #16) and
the filing status's **Change…** (spec §4 #17). Both are mount-on-open `<Dialog>`s from the F1 foundation. Nothing
else on the page moves: the Inputs grid and the Tax tables stay page-as-form (spec D12).

**Spec:** `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` — §4 rows #16–#17 as amended by §10
(§10 wins), §2 (the frame), §3.2 (`<Dialog>`), §7 (invariants), §10.1 (foundation as amended).
**Brief:** the shared Phase 2 brief and the F1 notes (scratchpad `dialogs/phase2-common.md`, `dialogs/f1-notes.md`),
plus the controller's note to every page lane (below, "Controller rules").

**Tech:** React 19 + TypeScript strict, Vitest 3 + Testing Library on jsdom **without jest-dom**, plain CSS on the
design tokens, ESLint with the React Compiler rules (eslint-plugin-react-hooks 7).

## Working rules

- Worktree `C:/Users/edyli/personal-finance-dashboard/.worktrees/dialogs-p7-taxes`, branch `feat/dialogs-p7-taxes`
  from `feat/dialogs` at b11fcd17. node_modules is a junction: never delete it. Absolute paths or `git -C`.
- My files: `src/components/taxes/{TaxYearMenu,FilingStatusMenu}.tsx` and their tests, `src/components/taxes/taxes.css`
  and `taxesCss.test.ts`, `src/pages/TaxesPage.test.tsx` (and `TaxesPage.tsx` / `TaxesPage.css` only if needed —
  the plan below needs neither). Not the chart builders, not the Inputs or Tax tables grids, not the foundation
  (`src/components/dialog/**`, `src/components/feedback/**`, the provider), not `panels.css`, not the guide.
- Tests per file with `npx vitest run <files> --minWorkers=1 --maxWorkers=1`; the lane's whole set once at the end in
  ONE process. Never the full suite. Types with `tsc -p tsconfig.app.json --noEmit` and `tsc -p tsconfig.node.json
  --noEmit`. Lint the touched files against main (main is clean on all of them today).
- Invented figures and names only (years 2023–2027, Alex and Sam, as the files already use).
- Small conventional commits, `feat(dialogs-p7-taxes): …` / `test(dialogs-p7-taxes): …`, with the trailer
  `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Controller rules (note to every page lane, 2026-12-09)

1. A ref `returnTo` is read at open: the trigger renders BEFORE its `<Dialog>` in the JSX. (Both menus already
   render the trigger first; the `<Dialog>` replaces the popover that came after it.)
2. A page-owned dialog's `onClose`, and the page's own Create / Keep / Change handlers, run while the page is STILL
   inert. Never focus the page synchronously there: land focus in an effect after the commit that closes the
   dialog. Every focus landing is proved with `installRealisticFocus()`.
3. Never gate the `<Dialog>` children on `open`: the dialog mounts mount-on-open children itself, and gating would
   empty the exit animation's copy.
4. `busy` is the form's OWN saving flag: `creating` (#16), `saving` = the page's `statusSaving` (#17).
5. The **Delete {year}…** confirm stays anchored and keeps claiming its own Escape first (window capture), so one
   Escape closes the confirm and not the dialog.

## Decisions this plan makes where the spec is silent

1. **Focus return, twice over.** Each menu passes `returnTo={triggerRef}`: any close returns the caret to its trigger.
   The menu also lands the caret on the trigger itself in a layout effect of the commit that sets `open` false. In
   that commit the `<Dialog>`'s cleanup has already closed the entry, and the provider has released the page. The
   synchronous `triggerRef.current?.focus()` lines after `close()` go: they ran while the page was inert (rule 2).
   The menu's own landing also covers a render without the provider (tests, embeds).
2. **Opening focus through `initialFocus`.** The year box (`inputRef`) and the year's own status radio (`checkedRef`)
   become the dialogs' `initialFocus`. The menus' `useEffect(() => { if (open) ref.focus() }, [open])` cannot land:
   a mount-on-open dialog's children mount a render after `open` turns true, so the ref is still null then.
3. **A content wrapper per dialog** — `div.tax-year-dialog` and `div.filing-status-dialog` — is the anchor the
   re-anchored CSS hangs on: FeedBanner's `.error-banner` carries no class of its own. Inside the provider the
   wrapper is the dialog body's only child. FilingStatusMenu's `surfaceRef` (used by the stranded-caret fix) moves
   to this wrapper as `contentRef`.
4. **#16's foot.** The delete door's row (`div.tax-year-delete`) also carries `.dialog-foot`, as the spec row says. The
   frame's foot rule (two classes) supplies the hairline and the padding. `.tax-year-delete` keeps its own
   `margin-top` and keeps its hairline and padding as the fallback outside a dialog.
5. **#17's foot.** The actions row (`div.filing-status-actions`: **Change to {status}** / **Keep {label}**) carries
   `.dialog-foot`, so the change and its way out stay on screen in the 390px sheet, as every form dialog's Save does
   (§2.1 "The foot"). The spec row does not say; this follows the frame's grammar.
6. **The popover plumbing goes.** `usePopoverDismiss` (outside pointerdown + Escape), the `.popover-surface`
   surface with its own `role="dialog"` / `aria-label`, the anchoring `position: relative` wrappers and the surface
   positioning rules. The provider owns Escape, the trap and the layer now. Every handler body that creates,
   deletes or changes the status is kept; the stale-read guard (`seqRef += 1` in FilingStatusMenu's `close`) is kept.
7. **The trigger's toggle stays** (`open ? close() : setOpen(true)` / `openDialog()`). With the provider the page is
   inert while open, so only the open half is reachable; without one (tests) it behaves as before.
8. **Page tests opt in to the dialog layer.** `renderPage(entry, { withDialogs: true })` wraps the page in
   `DetailPanelProvider`, inside `ConfirmProvider`, as App.tsx nests them. It is opt-in: an experiment wrapping every
   render broke one unrelated chart test ("pins a year beside the unchanged trend…"), where a chart selection opens
   a dialog under the provider. The 23 tests that query these dialogs by role, or close one with Escape, take it.
   The rest keep today's render: there the mount-on-open content renders inline (the `<Dialog>`'s no-provider path)
   and their create/delete assertions are unchanged.
9. **Retry keeps the caret in the dialog** (added during Task 4). The status read's FeedBanner Retry leaves with its
   banner, which used to drop the caret on `<body>`. Inside a dialog that breaks the brief's rule that no path
   leaves focus on `<body>`. Retry now focuses the checked radio first, then reads again (the read itself is
   unchanged). Pinned by the component test "…a failed read's Retry reads again, the caret kept in the dialog".
10. **A refused change is said in the dialog** (the controller's decision D22, after the lane report). The page's
    `yearError` banner beside the year sits under the dialog's scrim, in the inert page. A refusal that leaves the
    dialog open was therefore neither visible in context nor announced. FilingStatusMenu now takes
    `yearError?: string | null` (named `error` in the first D22 commit, renamed in the review round), and the page
    passes `yearError={yearError}`. That one call-site line is the only page change: every handler body is
    byte-identical, and there is no new page state.
    - The dialog repeats the sentence in a FeedBanner (role=alert), placed like the New tax year dialog's
      refused-year banner: the last thing above the foot.
    - It shows the sentence only as the answer to a **Change to {status}** pressed in this opening. The press
      records the sentence that stood then, and only a sentence other than that one, or one arriving after the page
      cleared it, is shown. A sentence from before the press therefore never shows, even after a press the page
      never saved (a declined discard question).
    - The record is cleared on every open and close.
    - The choice stays selected and the caret does not move. The page's own banner is kept.
    - Accepted limitation (review round): after a press, any later page sentence shows as the answer, including
      one that is not about the change — a totals-refresh failure from an earlier save landing late, or a reload
      failure after a toast's Undo pressed over the dialog.

## CSS: rules that reached the content through an ancestor that stays in the page

Main's ancestors of the popover content: `.page.taxes-page` › `.page-frame-header` › `.page-frame-actions` ›
`.tax-year-menu` (#16), and `.page-frame-scope` › `.page-frame-scope-row` › `.scope-bar.tax-scope-bar` ›
`.scope-bar-group.filing-status-menu` (#17), each with `.popover-surface` as the surface. None of them sets an
inherited text property (colour, font, line-height). The rules that matched content elements through them:

| Rule on main | Matched | → In the dialog |
|---|---|---|
| `.tax-year-menu .error-banner { margin-top: 0.6rem }` | the create FeedBanner | `.tax-year-dialog .error-banner { margin-top: 0.6rem }` |
| `.filing-status-popover .drill-hint { margin: 0.6rem 0 0 }` | "Reading what each status means…" | `.filing-status-dialog .drill-hint { margin: 0.6rem 0 0 }` |
| `.filing-status-popover .error-banner { margin-top: 0.6rem }` | the status-options FeedBanner | `.filing-status-dialog .error-banner { margin-top: 0.6rem }` |
| shell.css `.scope-bar-group .eyebrow { margin: 0 }` and `.page-frame-scope .eyebrow { margin: 0 }`, both (0,2,0) | the `legend.eyebrow` "How {year} is filed": they beat taxes.css's `.filing-status-options legend { margin-bottom: 0.4rem }` (0,1,1), so inline the legend's margin is 0 | `.filing-status-options legend { margin: 0; padding: 0 }` — the margin the legend has always had; the 0.4rem never applied |

Dropped, because nothing else uses them (grep of every `.tsx`/`.ts`/`.css`): `.tax-year-menu { position: relative }`,
`.tax-year-menu .popover-surface { top; right; min-width }`, `.filing-status-menu { position: relative }`,
`.filing-status-popover { top; left; min-width; max-width }`. `.popover-surface` itself is panels.css's and shared
(Overview Customize, month actions, the confirm): untouched.

Not re-anchored, on purpose: the frame's own differences — the dialog's padding and width (s 30rem / m 42rem against
the popover's 22rem / 31–36rem) and the sticky feet. The line height is not a difference any more. This plan first
recorded `.dialog-body { line-height: 1.5 }` against the page's `normal`, which made every `.button` a few pixels
taller through `button { font: inherit }`. The controller's decision D21 superseded that in the foundation:
`.dialog-host { line-height: normal }` gives page-owned dialog content the page's own line height again. Nothing in
this lane overrides it.

## Tasks

### Task 1 — this plan (commit `docs(dialogs-p7-taxes): …`)

### Task 2 — page tests opt in to the dialog layer (no behaviour change; green on today's popovers)

Files: `src/pages/TaxesPage.test.tsx`.
- `renderPage(entry, { withDialogs })`: `<ConfirmProvider><DetailPanelProvider><TaxesPage/></DetailPanelProvider>
  </ConfirmProvider>` when asked.
- The 23 tests that query these dialogs by role or close one with Escape pass `{ withDialogs: true }`: 667, 1772,
  2100, 2121, 2148, 2179, 2198, 2220, 2231, 2254, 2267, 2283, 2297, 2317, 2333, 2373, 2682, 2714, 2981, 3015, 3116,
  3649, 3710 (line numbers at b11fcd17).
- Check: TaxesPage.test.tsx 164/164 on today's popovers.

### Task 3 — #16 New tax year as a dialog (TDD)

Files: `TaxYearMenu.tsx`, `TaxYearMenu.test.tsx`, `taxes.css`, `taxesCss.test.ts`, `TaxesPage.test.tsx`.

Tests first, in `<ConfirmProvider><DetailPanelProvider>` with `installRealisticFocus()`:
- the trigger: `aria-haspopup="dialog"`, `aria-expanded` false → true while open → false after it closes;
- opens the provider's dialog named "New tax year", `.dialog-s`; no `.popover-surface`; the year box
  `#new-tax-year` takes the caret; its bounds (`min` / `max`), the copy hint, `novalidate`, and the order
  box → Create year → hint;
- a click on the backdrop leaves it open (D6);
- Escape and × close it, and the caret lands on the trigger;
- Create: `onCreate` gets the Create button; resolved true → closed, caret on the trigger; resolved false → stays
  open with `createError` in a FeedBanner inside the dialog;
- busy (`creating`): × is `aria-disabled`, Escape is claimed and nothing closes, Create shows its spinner and is
  never natively disabled;
- **Delete {year}…** sits in the dialog's foot (`.dialog-body .dialog-foot`), after the form; "Delete year…"
  (quiet) with no year selected;
- the confirm: Cancel keeps the dialog and returns the caret to Delete; ONE Escape (dispatched where the caret is)
  closes the confirm and not the dialog; a second Escape closes the dialog onto the trigger; an accepted delete
  runs `onDelete` once, closes the dialog and lands on the trigger; a selection change while the question is open
  deletes nothing (kept).

CSS pins first (taxesCss.test.ts): `.tax-year-dialog .error-banner { margin-top: 0.6rem; }` present;
`.tax-year-menu .error-banner`, `.tax-year-menu .popover-surface` and `.tax-year-menu {` gone.

Implementation: `<Dialog id="taxes:new-tax-year" open title="New tax year" size="s" closeOnBackdrop={false}
busy={creating} returnTo={triggerRef} initialFocus={inputRef} onClose={close}>` around
`div.tax-year-dialog` › form, FeedBanner, `div.tax-year-delete.dialog-foot`. Drop `usePopoverDismiss`, `surfaceRef`,
the focus-on-open effect and the synchronous trigger focus; add the closing layout effect (decision 1).

Page tests: `openYearManagement()` detects an open dialog by `#new-tax-year`, not `.tax-year-menu .popover-surface`;
"creates a year from the New tax year popover…" asserts the dialog's size class (`dialog-s`) where it asserted
`popover-surface`; a new page test with `installRealisticFocus()`: Create closes the dialog and the caret lands on
**New tax year…** (the page's `createYear` with its reloads behind it).

### Task 4 — #17 Filing status as a dialog (TDD)

Files: `FilingStatusMenu.tsx`, `FilingStatusMenu.test.tsx`, `taxes.css`, `taxesCss.test.ts`, `TaxesPage.test.tsx`.

Tests first, every mount in `<DetailPanelProvider>` with `installRealisticFocus()`:
- the trigger: plain text with the Change… door (unchanged), `aria-haspopup="dialog"`, `aria-expanded` false →
  true while open → false after;
- opens the provider's dialog named "Filing status for 2024", `.dialog-m`; the caret on the checked radio (the
  year's own status); no request until opened (kept);
- a click on the backdrop leaves it open;
- Keep, Escape and × close it without sending anything, and the caret lands on Change…;
- "Change to {status}" hands the choice to the page; resolved (or void) → closed, caret on Change…; resolved false
  → stays open;
- busy (`saving`): the change button shows its spinner, `aria-disabled`, never natively disabled; × quiet, Escape
  held;
- the actions row is the dialog's foot (`.dialog-body .dialog-foot`), after the polite live region;
- every existing test keeps its intent: radios, reasons, the live region of consequences, the warning line, the
  loading text and Retry, the stranded-caret fix.

CSS pins first: `.filing-status-dialog .drill-hint { margin: 0.6rem 0 0; }`, `.filing-status-dialog .error-banner {
margin-top: 0.6rem; }`, `.filing-status-options legend { margin: 0; padding: 0; }`; `.filing-status-popover` and
`.filing-status-menu {` gone.

Implementation: `<Dialog id="taxes:filing-status" open title={`Filing status for ${year}`} size="m"
closeOnBackdrop={false} busy={saving} returnTo={triggerRef} initialFocus={checkedRef} onClose={close}>` around
`div.filing-status-dialog` (ref `contentRef`) › fieldset, loading line, FeedBanner, live region,
`div.filing-status-actions.dialog-foot`. Drop `usePopoverDismiss`, the focus-on-open effect and the synchronous
trigger focus; add the closing layout effect.

Page test: a new test with `installRealisticFocus()`: a status change through the dialog closes it and the caret
lands on **Change…**, with the PATCH and the year's reload behind it.

### Task 5 — verification

- The lane's set in ONE process: `src/components/taxes/**` tests (every test file in the folder) plus
  `src/pages/TaxesPage.test.tsx` and `src/pages/TaxesPage.sandboxLink.test.tsx` (the importers of the two
  components are TaxesPage and these tests only).
- `tsc` app and node; `eslint` on every touched file, compared with main.

## Acceptance (spec §4 rows, as amended)

**#16 New tax year** — trigger **New tax year…** in the title row → `<Dialog>` mount on open, size `s`, title
"New tax year", `closeOnBackdrop={false}`, `busy={creating}`.
- The year box takes the caret. The bounds (`min` / `max`, and createYear's own sentence) and the copy hint.
  `FeedBanner`. Create closes and returns focus to the trigger. **Delete {year}…** in the dialog's foot with its
  anchored confirm, wording unchanged. The trigger keeps `aria-haspopup="dialog"` and `aria-expanded`.

**#17 Filing status** — trigger **Change…** in the scope row → `<Dialog>` mount on open, size `m`, title "Filing
status for {year}", `closeOnBackdrop={false}`, `busy={saving}`.
- The radios, the reasons, the live region of consequences, "Change to {status}" / "Keep {label}", the warning
  line, the loading text and Retry, the BusyButton rules. Focus lands on the checked radio. `aria-haspopup` /
  `aria-expanded` stay.

**§7** — no request, payload or handler body changes; ids (`new-tax-year`), names (the radio group's `useId` name)
and every button's accessible name unchanged; field and option order unchanged; no focus path left on `<body>`.

## For the guide lane

Nothing to change: pages-income:672 already says "press the delete entry at the foot of the dialog, then confirm",
and the Change… lines name only the buttons, which keep their names. Facts: both open from the same triggers; Escape
and × close either one; a click outside closes neither (D6); **Keep {label}** closes the status dialog without a
change; after Create, a delete, a change, Keep, Escape or ×, the caret is back on the trigger.
