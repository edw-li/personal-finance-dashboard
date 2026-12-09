# Dialog surfaces — lane F1 "Surfaces" — implementation plan (2026-12-09)

**Goal:** the foundation every Phase 2 lane builds on. `DetailPanelProvider` gains a centered, modal dialog
layer beside the assistant's dock; `<Dialog>` lets a page put content it owns into that layer; `useFormDialog`
is the batch-2 inset contract as a dialog; and the three shell callers that read the panel learn the two layers.
No page form moves in this lane.

**Spec:** `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` — §2 (the frame), §3.1 (provider), §3.2
(`<Dialog>`), §3.3 (`useFormDialog`), §8 Phase 1 F1. Invariants §7 bind every task: frontend only, no request or
payload change, every id / name / accessible name / figure unchanged.

**Contract (Phase 0, 3a18542e):** `DetailPanelRequest.surface | size | closeOnBackdrop | busy` (types only) and
`InDialogContext` / `useInDialog` (`src/components/details/inDialog.ts`, default false). This lane gives them
their behaviour.

**Tech:** React 19 + TypeScript strict, Vitest 3 + Testing Library on jsdom **without jest-dom** (assert
`.hidden`, `getAttribute`, `document.activeElement`), plain CSS on the design tokens, ESLint with the React
Compiler rules.

## Working rules

- Worktree `C:/Users/edyli/personal-finance-dashboard/.worktrees/dialogs-f1`, branch `feat/dialogs-f1`.
  node_modules is a junction: never delete it. Absolute paths or `git -C`; never `cd` into the main checkout.
- Tests: `npx vitest run <files> --minWorkers=1 --maxWorkers=1` per task; ONE full run at the end with
  `npx vitest run --maxWorkers=2`. Never two vitest processes at once; no dev servers.
- Types: `npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.node.json --noEmit` (never `tsc -b`).
- Lint: `npx eslint <touched files>` — no new errors or warnings against main.
- Do not edit ChartCard / SelectionDetail / selection.ts / MetricInspector (lane F2) or the sankey builders
  (lane F3). Their TEST files are touched only where this lane's change breaks an assertion, minimally.
- Invented figures and names only. Small conventional commits ending with
  `Co-Authored-By: Claude <noreply@anthropic.com>`.

## Decisions this plan makes where the spec is silent

1. **× closes the dialog layer** (every dialog entry, never the dock), as today's "Close details" closes the whole
   stack. Escape, the backdrop and Back step one level ("back one dialog if two are stacked, else close"). So
   Back and × keep distinct jobs when two dialogs are stacked.
2. **`close()` with no id closes the top layer**: the dialog layer when a dialog is open, else the dock. A source
   link in an evidence dialog over the assistant closes the dialog and keeps the conversation (audit F1's rule).
3. **Focus return is conditional for dialogs**: after the dialog layer empties, focus goes to `returnTo` only if
   the caret is lost (on `<body>`, detached, or in a hidden / inert subtree). A page that already moved focus wins.
   The dock keeps today's unconditional return.
4. **Early release.** The provider removes `inert` (page and dock) and the scroll lock in the same call that empties
   the dialog layer — before any `onClose` runs — so a page's synchronous focus move after a provider close lands.
   `inert` is therefore set imperatively (and re-asserted after every commit), never as a React prop.
5. **Back** after a stacked dialog closes: focus the closed dialog's `returnTo` if it is inside the dialog now on
   top (page-owned content keeps its elements), else that dialog itself.
6. **The dialog exit ghost is a DOM snapshot** of the closing dialog (ids and names stripped, canvas pixels, field
   values and scroll positions carried), not a re-render of the request's content: page-owned content parks or
   unmounts at once, so a re-render would be empty or would steal the parked host. The dock's ghost is unchanged.
7. **`<Dialog open>` is controlled.** A provider close runs `onClose`; if the page keeps `open` true, the dialog
   opens again (the page's state is the truth).
8. **`<Dialog>` parks via its host mount's ref cleanup**: the host always lives either in a live dialog body or in
   the provider's hidden holder, so a stacked-under or closed `keepMounted` form is never detached.
9. **The API object is memoized**: `<Dialog>` calls `update` on prop changes, and an unmemoized context value
   would re-render every consumer on each provider render.
10. **The palette's open bus** (the sidebar row) is guarded too, not only the shortcut: the palette lives in the
    inert page while a dialog is open. The shortcut still claims ^K (preventDefault) and does nothing else.
11. **The assistant's launcher and `aria-expanded`** read `dockId === 'assistant'`: an evidence dialog over the dock
    no longer makes the launcher reappear behind the scrim.
12. **`revealEditor` is dialog-aware**: a form inside `.dialog-body` reveals its focused field inside the dialog
    body only and never calls `scrollIntoView` (the page behind the scrim must not move — §8 "no layout shift").
13. Spec token `--text-secondary` does not exist: the subtitle uses `--muted`, the app's secondary ink. The sheet
    (≤ 640px) is `inset: 0` inside the fixed layer rather than `100vw × 100dvh`, so it never runs under the
    reserved scrollbar gutter (`html { scrollbar-gutter: stable }`).

## Binding decisions from the independent review (2026-12-09; spec §10.1 — these win over the list above)

- **Decision 2 is replaced by I3:** `close()` with no id closes the dialog layer only, top first, each `onClose`
  running; the dock stays. Re-opening an existing id runs `onClose` for every entry it removes above it.
- **Decision 3 is refined by I1:** per entry — when a dialog entry leaves (close, Back, Escape, backdrop, a dock
  opening), the caret goes to that entry's `returnTo` after the commit that removes it, unless it already rests on
  a connected element outside the dialog layer that is not `<body>` and not inside `[inert]` / `[hidden]`. Works
  with the dock open beneath.
- **Decision 4 is binding (early release):** the provider's close removes `inert` from the page and the dock
  synchronously; every re-assertion reads the live stack (`stackRef`), never rendered state.
- **Decision 7 is replaced by I5:** page-owned entries (`controlled: true`, every `<Dialog>`) are only asked —
  ×, Escape, the backdrop, Back and a dock opening call `onClose` and leave the entry; it goes when the page sets
  `open` false, so a declined cancel never flickers. Provider-owned entries are removed, then `onClose` runs.
- **C1 / D15:** `FormDialogOptions` gains `status: SaveStatusKind` and `stayOpenAfterAdd?`; an add going
  'saving' → 'saved' closes the dialog (unless `stayOpenAfterAdd`), an edit ending closes it, 'error' keeps it.
- **C2:** `<Dialog initialFocus>` (selector or ref); the provider focuses the section only if the caret is not
  already in the layer; a mount-on-open `<Dialog>` renders its children once the host is in the body.
- **C6:** `<Dialog>` and the provider wrap their content in `InDialogContext.Provider value={true}`.
- **C7:** inside `<Dialog keepMounted>` the form KEEPS `hidden={!shown}` (six focus fallbacks read it).
- **C10:** the scroll lock is `overflow: hidden` on the root only, no padding (the gutter is already stable).
- **I4:** the exit plays on a static inert clone; a covered page-owned host stays in the document throughout.
- **I6 / D16:** `blurActiveInside(root)` in `src/components/feedback/reveal.ts`.
- **I7:** an opt-in realistic-focus test helper, `src/testing/realisticFocus.ts`, never global.
- **I8:** AssistantDrawer reads `dockId === 'assistant'`; GuideCompanion reads `dockId !== null` and its Return
  closes the dock by id.
- **I11 / M4:** InfoHint measures its flip against `.dialog-body` inside a dialog; its Escape is claimed.
- **M1:** `closeLabel?` on the request; the provider's × stays "Close details", `<Dialog>`'s defaults to "Close".
- **M8:** the Tab loop uses the real tabbable order (`tabbablesIn`). **M9:** `.dialog-body .form-inset-head` is
  hidden by CSS. **M13:** the backdrop closes only when both the pointerdown and the click land on it.
- **Decision 3 of the review:** `useRecordFeedback` holds a pending reveal, flash or focus while a dialog is open
  and runs it once the dialog layer has closed.

## Task 1 — the lane plan (this file)

- File: `docs/superpowers/plans/2026-12-09-dialogs-f1-surfaces.md`.
- Commit: `docs(dialogs): lane F1 plan — the provider's dialog layer, Dialog, useFormDialog`.

## Task 2 — the dialog frame CSS

- Files: `src/components/dialog/dialog.css` (new), `src/components/dialog/dialogCss.test.ts` (new, text pins in
  surfaceCss.test.ts's idiom).
- Pins (write first, watch them fail):
  - `.dialog-layer` fixed, `inset: 0`, `z-index: 17`; `.dialog-backdrop` `var(--scrim, #0007)`.
  - `.dialog` surface / 1px border / 12px radius / `rgb(var(--shadow))`; `width: min(var(--dialog-w), calc(100vw - 2rem))`;
    `margin: max(1rem, 6vh) auto 0`; `max-height: calc(100dvh - 2 * max(1rem, 6vh))`; flex column; `position: relative`.
  - `.dialog-s` 30rem, `.dialog-m` 42rem, `.dialog-l` 60rem.
  - `.dialog-body` `overflow: auto; overscroll-behavior: contain; min-height: 0`.
  - title = the card-title type (`.form-card-title`'s .92rem / 600 / 1.4); subtitle `--muted`, wraps (no ellipsis).
  - `.dialog-body :is(.form-inset-foot, .dialog-foot)` sticky `bottom: 0`, `--surface`, top hairline.
  - `.dialog-body .form-inset` loses border, background, padding, radius, shadow.
  - `@media (max-width: 640px)`: the sheet (`inset: 0`, no margin, no radius, `max-height: none`).
  - Motion only inside `prefers-reduced-motion: no-preference`; the entrance animation has NO fill mode (no
    lasting transform); the exit (`.is-leaving`) mirrors it; tokens only (`--t-fast`, `--ease-out`).
- Acceptance: pins green; motion.test.ts' literal-duration sweep green.
- Commit: `feat(dialogs): the dialog frame — layer 17, three sizes, top-anchored, sticky foot, the 640px sheet`.

## Task 3 — the provider's dialog layer

- Files: `src/components/details/DetailPanelProvider.tsx`, `src/components/details/DetailPanelProvider.test.tsx`,
  `src/components/dialog/dialogHolder.ts` (new: the holder context), `src/components/dialog/scrollLock.ts` (new),
  `src/components/dialog/snapshot.ts` (new: the exit ghost's copy).
- Existing tests: the dock-only tests (modes, resizer, width storage, `--dock-width`, overlay inert/trap, the
  non-modal request, the ghost, holdPosition) open their requests with `surface: 'dock'` — their intent is the
  dock's, unchanged. The stacking test ("Back returns to the selection; Escape pops one level") stays on the
  default surface: it now pins the dialog stack.
- New tests (fail first):
  1. A default request renders `section.dialog.dialog-m` (role dialog, `aria-modal="true"`, labelled by its h2,
     `tabIndex -1`) in `.dialog-layer` under `<body>`; subtitle shown; `size` s / l; `actions` in the header; × named
     "Close"; the body is `.dialog-body`; `useInDialog()` true inside the body, false in the page; no page margin,
     `--dock-width` stays 0px, no mode control, no resizer.
  2. While open: `.detail-layout-content` and the dock layer carry `inert`; both released on close.
  3. Scroll lock: `<html>` `overflow: hidden` while open, and nothing else (C10: no padding; `scrollbar-gutter:
     stable` already reserves the gutter); the inline overflow restored on close.
  4. Escape: back one dialog if two are stacked, else close; ignored while the top entry is `busy` (claimed, nothing
     closes); ignored when already `defaultPrevented`, or while an IME composes (review I-4).
  5. Backdrop click closes (one level); not with `closeOnBackdrop: false`; not while busy.
  6. × closes every dialog (each `onClose` runs) but leaves the dock; quiet while busy (`aria-disabled`, never
     `disabled`, the press swallowed). Back reads "Back to {title}", quiet while busy.
  7. Focus: the dialog focuses itself on open, unless focus is already inside; on close focus returns to the
     trigger; a page that moved focus during `onClose` keeps it (early release); Back focuses the closed dialog's
     `returnTo` when it is inside the dialog now on top.
  8. Tab is trapped in the dialog, wraps both ways; a caret held by a live surface outside (a confirm question) is
     left alone.
  9. Two layers: opening a `surface: 'dock'` entry closes every dialog first (their `onClose` runs); `activeId` is
     the top dialog, else the dock; `dialogOpen` / `dockId`; a dialog over the dock: Escape closes the dialog first,
     then the dock; `close()` with no id closes the dialog layer only.
  10. holdPosition: only for dock entries; a dialog never holds.
  11. Exit ghost (Web Animations stubbed): a still copy, inert and aria-hidden, without ids or names, keeps the last
      content; removed on animationend or the fallback timer; replaced when a dialog opens during the beat; none
      under reduced motion.
- Acceptance: all provider tests green (old dock intents + new dialog ones).
- Commits: `test(dialogs): …` then `feat(dialogs): …` in two or three steps (layer + modality, keyboard + focus,
  ghost).

## Task 4 — `<Dialog>`

- Files: `src/components/dialog/Dialog.tsx` (new), `src/components/dialog/Dialog.test.tsx` (new).
- Props: `id, open, title, subtitle?, size?, keepMounted?, busy?, closeOnBackdrop?, returnTo? (element or ref),
  onClose?, actions?, children?`.
- Tests (fail first):
  1. `open` true → a provider dialog titled / sized from the props, its children inside `.dialog-body`, in the
     page's React tree (the page's context reaches them) and `useInDialog()` true.
  2. `keepMounted` closed → the children stay rendered in the provider's hidden holder: `getElementById` resolves,
     `closest('[hidden]') !== null`, and the very same DOM node comes back on the next open (state and typed values
     kept).
  3. Without `keepMounted` → nothing rendered while closed.
  4. `onClose` runs for ×, Escape and backdrop — not when the page sets `open` false.
  5. Prop changes while open (title, busy) reach the header (`provider.update`).
  6. `returnTo` as an element and as a ref; default = the focused element at open.
  7. Outside a provider: children inline while open (hidden wrapper while closed with `keepMounted`).
  8. Two stacked `<Dialog>`s: Back returns to the first with its state; the first's content parks while covered.
  9. Unmounting while open closes the entry; a page that keeps `open` true after a provider close opens again.
- Commit: `feat(dialogs): Dialog — page-owned content in the dialog layer, parked in a hidden holder while closed`.

## Task 5 — `useFormDialog`, `FormAddSlot`, `FormInsetClose`

- Files: `src/components/feedback/useFormDialog.ts` (new), `src/components/feedback/FormAddSlot.tsx`,
  `src/components/feedback/formDialog.test.tsx` (new). `useFormInset` and `formInset.test.tsx` untouched (must stay
  green).
- Interface exactly as the spec's §3.3 (`FormDialogOptions`, `FormDialog` with `dialogProps` for
  `<Dialog keepMounted …>`).
- Tests (fail first), a manage card in miniature with a real provider:
  1. Starts closed, even over an empty list (D10); the slot is always visible (never hidden), `aria-haspopup="dialog"`.
  2. The slot opens the dialog (title from the options, `size`), committed before it returns; the first field (or
     `focusOnOpen`) takes the caret.
  3. Close (foot) puts it away with the draft kept, focus on the slot, which reads "· draft kept"; reopening shows
     the draft in the same form node.
  4. Escape and × in add mode = Close.
  5. An edit shows the dialog in edit mode (no Close in the foot); Escape / × run `onCancelEdit`, and the dialog
     closes when `editing` turns false.
  6. `busy` holds Close (aria-disabled, focus kept), × and Escape; released after.
  7. The backdrop never closes a form.
  8. `initiallyOpen` mounts open and puts the caret in `focusOnOpen` (the dialog's `initialFocus`, C2).
  11. D15: an add's 'saving' → 'saved' closes the dialog (not 'dirty' → 'saved', not 'error'); `stayOpenAfterAdd`
      keeps it; a page's landing in a layout effect of that commit finds the page live and keeps the caret.
  9. The form never unmounts: one node, `closest('[hidden]')` while closed.
  10. `FormAddSlot` / `FormInsetClose` with a `FormInset` behave exactly as before (formInset.test.tsx green).
- Commit: `feat(dialogs): useFormDialog — the inset contract as a dialog; FormAddSlot and FormInsetClose take either`.

## Task 6 — `revealEditor` inside a dialog

- Files: `src/components/feedback/reveal.ts`, `src/components/feedback/reveal.test.tsx`.
- Tests: a form in `.dialog-body` → the field is focused and selected, the body scrolls to show it (mocked rects),
  `scrollIntoView` is never called; a form outside a dialog behaves as before.
- Commit: `feat(dialogs): revealEditor reveals a dialog's field inside the dialog body, never the page`.

## Task 7 — the shell's callers

- Files: `src/guide/GuideCompanion.tsx` (+ a test in `src/guide/GuideCompanion.test.tsx`, new),
  `src/components/CommandPalette.tsx` (+ `CommandPalette.test.tsx`), `src/components/assistant/AssistantDrawer.tsx`
  (+ `AssistantExperience.test.tsx` adapted).
- GuideCompanion folds only while the DOCK is open (`dockId`), never for a dialog.
- CommandPalette: ^K and the open bus do nothing while a dialog is open (^K still claimed).
- AssistantDrawer opens `surface: 'dock'` (`modal: false` kept); `visible` and the launcher read `dockId`.
  AssistantEvidence keeps the default surface: its dialog stands over the page and the dock, and its close returns
  focus to the evidence link.
- Commit(s): `feat(dialogs): the guide companion folds for the dock only; the palette waits out a dialog`, and
  `feat(dialogs): the assistant opens as the dock; its evidence opens as a dialog over it`.

## Task 8 — full suite, type checks, lint

- `npx vitest run --maxWorkers=2` once; fix what this lane broke (expected: ChartCard.test.tsx's `.detail-panel` /
  "Close details" / holdPosition assertions for chart selections, now dialogs; MetricInspector.test.tsx's subtitle
  selector; AssistantExperience.test.tsx's evidence-over-assistant flows; App.test.tsx if the stack semantics show).
  Each adaptation keeps the test's intent and says what changed in its commit message.
- `npx tsc -p tsconfig.app.json --noEmit`, `npx tsc -p tsconfig.node.json --noEmit`.
- `npx eslint` on every touched file, compared against main's output for the same files.

## Notes for Phase 2 (carried into the final report)

- Spread `dialogProps` onto `<Dialog {...dialog.dialogProps}>` (it already carries `keepMounted`). KEEP the form's
  `hidden={!dialog.shown}` exactly as batch 2 renders it (review decision C7). The `.form-inset-head` may stay in
  the JSX: CSS hides it inside a dialog (M9), and the dialog header carries the title and mode words.
- The page is inert while a dialog is open. A page-owned dialog (every `<Dialog>`, every `useFormDialog` form)
  stays open, and the page stays inert, until the page itself sets `open` (or `editing`) false: its `onClose`,
  `onCancelEdit` and the form's own Cancel and submit handlers all run UNDER the scrim (review I-3). Never focus a
  page element synchronously in `onClose` / `onCancelEdit` / Cancel / submit: it does not land, and the caret ends
  on the slot. Land focus in a layout or passive effect of the commit that ends the edit, or later, or call
  `useRecordFeedback`'s `focusRow`, which holds it until the dialog layer has closed. `useFormDialog`'s own
  `close()` commits with flushSync and then focuses the slot itself. Only provider-owned entries (a request without
  `controlled`, such as a chart's explain dialog) leave, and release the page, before their `onClose` runs.
  formDialog.test.tsx pins both sides: a Cancel's focus lands from an effect, and a synchronous one does not.
- Page-scoped selectors (`.comp-page …`) do not reach a dialog: its content is portaled to `<body>`.
- Edits: the page's Edit handler still commits `editing` and may reveal its field (`revealEditor` is
  dialog-aware); the dialog's own opening focus (`focusOnOpen`, default the first field) lands the caret anyway, and
  selects a text field's text as `revealEditor` does (round 2, B; both use `focusEditorField`): the first keystroke
  replaces an Edit's loaded name or a kept draft, as on main.
- A page may reset its form (a save's success, a Cancel) in the very commit that closes its dialog: the exit copy is
  taken before that commit touches the DOM, so the fade shows what the reader saw, typed values included (round 2, A).
- What a `<Dialog>` renders keeps the page's line-height, `normal` (D21, `.dialog-host`): a form reads as it did
  inline. The body's 1.5 is for the provider's own content (explain, the inspector). A lane's own line-height rule
  on anything inside still wins.
- In a body that ends in a foot, what the browser scrolls into view (Tab, an anchor) stops clear of the pinned
  foot: a scroll margin of the foot's height (`--dialog-foot-h`) on the content, never a scroll padding on the body
  (round 3). It is a `:where()` default, so a lane's own scroll margin inside wins.
- A press on the backdrop never moves the caret (round 3), and a dialog's subtitle is its accessible description:
  pass a subtitle that reads well as one (the calendar day's "{n} events").
- Pass `onCancelEdit` for every edit a reader may abandon: without it the dialog's × goes quiet (aria-disabled) and
  Escape holds during an edit (review M-2), so only the page's own Save or Cancel ends it.
- A ref `returnTo` (useFormDialog's slot included) is read as the dialog closes (review I-2): the slot may render
  before or after the `<Dialog>`.
- Known limit (review M-5, note only): opening the assistant's dock asks every dialog to close, so an Explain
  pressed in a receipt or explain dialog stacked over an edit's dialog would run that edit's `onCancelEdit`. Likely
  unreachable: it needs a receipt or chart dialog opened from inside a form dialog, and the page's own launchers
  are inert under any dialog.
