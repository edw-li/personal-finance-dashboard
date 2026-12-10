# Dialog polish: lane plans (2026-12-09)

Spec: `docs/superpowers/specs/2026-12-09-dialog-polish-design.md` (read it whole first; § numbers below are its
sections). Base: `feat/dialog-polish` at the commit that adds the spec, the `glide`/`beat` tokens and the request's
`accent` field. Seven lanes, each in its own worktree and branch, integrated by cherry-pick in the order G, C, H, F,
E, P, D.

Line numbers below are as of the base commit; re-read before editing.

## All lanes

- **Cosmetic only (§0).** No file under `src/api/` changes. No request, payload, schema or computation changes.
  A page's save, delete and reload run exactly as before; you change what is seen and when.
- **Motion:**
  - tokens only (`MOTION_MS`, `--t-*`);
  - every animation is gated by `prefers-reduced-motion: no-preference` or reads a token the reduce block zeroes;
  - a JS animation checks `prefersReducedMotion()` (`src/components/useReducedMotion`) and
    `typeof el.animate === 'function'`, and falls back to the instant behaviour;
  - no lasting transform on a `.dialog` (§0).
- **jsdom has no layout, no `animate`, no `inert` behaviour.** Existing tests must keep passing unless the spec
  changes the behaviour they pin; then change the test and name the decision (D-number) in it. New logic gets unit
  tests with stubs for `animate`, `ResizeObserver` and `getBoundingClientRect`.
- **Provider edits:** stay inside the regions your lane names. Put logic in your own new module.
  `DetailPanelProvider.tsx` is edited by five lanes; a small, local diff there is what keeps integration sane.
  Report the line ranges you touched.
- **Commands** (run from your worktree; never `cd` into another worktree):
  - vitest: `npx vitest run <paths> --minWorkers=1 --maxWorkers=1`. Run your new and touched test files, plus
    `src/components/dialog src/components/details src/components/feedback` and the directories of the pages you
    edited. Do not run the whole suite; the controller does.
  - tsc: `npx tsc -p tsconfig.app.json --noEmit && npx tsc -p tsconfig.node.json --noEmit`.
  - eslint on the files you changed: `npx eslint <files>`. 0 errors; do not add warnings.
- **Git:**
  - commit with `Co-Authored-By: Claude <noreply@anthropic.com>`;
  - never `--no-verify`, never bare `git stash`, no pushes;
  - small, meaningful commits (they are cherry-picked one by one).
- **Data in tests and docs:** invented figures and names only.
- **Final report** (your last message):
  1. what you built, against the spec's sections;
  2. the commits (sha, subject);
  3. the files and provider line ranges you touched;
  4. the tests you ran with their counts;
  5. any deviation from the spec with its reason;
  6. anything you could not finish;
  7. what a reviewer should look at first.

## Lane G: frame (`feat/dialog-polish-frame`, `.worktrees/dp-frame`)

Spec §1, §2, §7.1 (CSS and the non-dialog closes), §7.2 (sizes; the dock's tooltip), §8.1 (render the dot only).

1. **`src/components/dialog/geometry.ts`** (+ `geometry.test.ts`).
   - **Pure math.**
     - `gutterPx(viewportH, rootFontPx) = max(rootFontPx, 0.06 * viewportH)`;
     - `centeredTop(H, h, gutter) = max(gutter, (H - h) / 2)`;
     - `heldTop(top, H, h, gutter)`: keep `top` unless `top + h > H - gutter`, then `max(gutter, H - gutter - h)`.
   - **`attachDialogGeometry({ section, content, body, layer }): () => void`.** Called by the provider in a layout
     effect each time a different dialog reaches the top; the cleanup runs on change and unmount.
     - **Placement.** Sets `--dialog-top` on the section at once (centered). `H` is the layer's content-box
       height: `clientHeight` less its padding.
     - **Settle window.** Re-centers on every content resize for `MOTION_MS.fast` after attach; after that, the
       hold rule.
     - **Resize.** A window `resize` re-centers.
     - **Glide** (§1.4): a ResizeObserver on `content`; the section height `h0`→`h1` with WAAPI; the top's FLIP
       transform; `is-gliding` when the end state does not scroll; cancel-and-restart.
     - **Skips:** on the sheet (`matchMedia('(max-width: 640px)')`), placement and glide are skipped and
       `--dialog-top` is removed. Under reduced motion, or without `animate`, there is no glide; placement still
       runs.
     - **Scroll shadows** (§1.5): writes `data-scroll-more` (`top` / `bottom`) on `body` on scroll, on the content
       observer and on window resize; removes it when neither applies.
2. **`src/components/dialog/wheelThrough.ts`** (+ test): `wheelThrough(event)` per §2.1.
   - Normalize `deltaMode`; skip `ctrlKey`.
   - |delta| < 50 → `window.scrollBy({ left, top, behavior: 'instant' })`.
   - Otherwise accumulate a target and `window.scrollTo({ …, behavior: 'smooth' })`. Reset the target on
     `scrollend`, or after 300ms without a wheel.
   - Reduced motion → instant.
3. **`DetailPanelProvider.tsx`.**
   - **Section render:** keep the key and ref. Wrap `dialog.content` in
     `<div className="dialog-content" ref={contentRef}>` inside `.dialog-body`. Give `.dialog-body` a ref.
     Call `attachDialogGeometry` from a layout effect keyed on the top dialog's id, using the layer element (add
     a ref on `.dialog-layer`).
   - **Backdrop:** `onWheel={wheelThrough}`.
   - **Title:** when `dialog.accent` is set, render
     `<span className="dialog-title-dot" aria-hidden="true" style={{ '--dot': dialog.accent }} />` first inside
     the `h2`.
   - **Dock ×:** add class `detail-panel-close`. Make its title `Close details · Esc`, with
     `aria-keyshortcuts="Escape"`. The aria-label is unchanged.
   - **Focus return** (§2.2): in the dialog layer's focus layout effect, after `target.focus({ preventScroll: true })`,
     call `bringIntoView(target)`. Put it in `geometry.ts` or `dialog/intoView.ts`: when the target's rect is not
     inside `[scroll-padding-top of html, innerHeight]`, call `scrollIntoView({ block: 'nearest', behavior })`
     (smooth unless reduced motion).
   - **Do not touch** the dialog header's ×; lane C owns its markup.
4. **`dialog.css`.**
   - The band padding on `.dialog-layer`.
   - `.dialog`: width and max-height in `%`; `margin: var(--dialog-top, max(1rem, 6vh)) auto 0`.
   - The sheet's `inset: 0 0 var(--dialog-band-bottom, 0px) 0`.
   - `.dialog.is-gliding .dialog-body { overflow: hidden }`.
   - The scroll shadows (§1.5), with a box-shadow transition over `--t-fast`.
   - `.dialog-close`: the red-on-hover/focus look of §7.1. Lane C adds the class to the header's ×; style it here.
   - The phone and coarse-pointer sizes (§7.2) for `.dialog-header .dialog-icon-button`.
   - `.dialog-title-dot`.
   - Update the comments that cite D3 and D7 so they cite D27 and D31.
5. **Other icon closes (§7.1)**, CSS plus class: the dock's (`details.css`), AssistantDrawer's standalone ×
   (`assistant.css`), ToastProvider's `toast-close`, and RewardCondition's `reward-condition-close`.
   - RewardCondition: tooltip `… · Esc` and `aria-keyshortcuts` only if Escape closes it; check its dismiss hook.
   - At rest the look is full ink; quiet buttons are never red.
6. **`scrollLock.ts`:** its comment: the lock stays (D31), and the wheel is handed over in `wheelThrough.ts`.
7. **Tests.**
   - geometry: the math; attach with stubbed RO and `animate` (center, settle, hold, slide-up, resize, sheet skip,
     reduce skip);
   - wheelThrough;
   - the provider: the wrapper exists; the backdrop wheel calls `scrollBy`; the dot renders with `aria-hidden` and
     the heading's name is unchanged; the dock ×'s title;
   - into-view.

## Lane C: closing (`feat/dialog-polish-closing`, `.worktrees/dp-closing`)

Spec §4.1, §4.2, §4.4, §10, and the dialog header ×'s markup (§7.1, §7.2). Not §4.3: lane H owns history.

1. **`unsaved`.**
   - `DetailPanelRequest.unsaved?: boolean`, with a doc comment citing D34.
   - `<Dialog unsaved>`, passed through `openPanel` and `updatePanel`.
   - `useFormDialog`:
     - drop `closeOnBackdrop: false`;
     - add option `dirty?: boolean`;
     - `unsaved = editing && (dirty ?? (status === 'dirty' || status === 'error'))`, into `dialogProps`;
     - update the hook's docs, which cite D6.
2. **Call sites (§4.1, §4.2's table).** Remove every `closeOnBackdrop={false}` and set `unsaved` as the table
   says:
   - EventDetails;
   - CompReviewsPanel (create: none; edit: `EditReviewForm` reports its dirty up, through a callback prop);
   - AllocationTargetEditor;
   - SecuritiesPanel (set price);
   - HouseholdCard (rename);
   - BudgetPanel; FilingStatusMenu; TaxYearMenu;
   - CalendarPage (add: the form's dirty, from AddEventForm or the page's state).

   Where a page computes a dirty that `useSaveState` also reads, pass that same boolean to `useFormDialog`'s
   `dirty`. Search with `grep -rn "closeOnBackdrop" src`.
3. **The question** (`src/components/dialog/discard.ts` + test, plus the provider).
   - **The provider:**
     - `const confirm = useConfirm()`;
     - a ref to the dialog header's × (`closeRef`);
     - a `questionOpen` ref;
     - `readerClose()` for the ×: put away the whole layer;
     - `readerStepBack()` for Escape, the dim, and later Back: `stepDialogBack`.
   - **Each of them:** if any dialog it would dismiss is `unsaved`, and none is busy, and no question is open, ask
     with `confirm({ anchor: closeRef.current, title: 'Discard your changes?', confirmLabel: 'Discard', cancelLabel: 'Keep editing', tone: 'danger' })`.
     - Remember `document.activeElement` first. On `false`, refocus it (`preventScroll`) if it is still connected
       and inside the dialog layer. On `true`, proceed.
     - Keep `close()`, `back()` and `stepDialogBack()` as they are, for programmatic callers (no question).
   - **A press that dismisses the question must not close the dialog** (§4.2): the backdrop's click handler
     ignores the click that ends a press that began while the question was open. Track it on pointerdown,
     alongside `backdropPress`.
   - **`closeFromBackdrop`:** still requires press and release on the dim and not busy. It honours
     `closeOnBackdrop === false` if a future dialog passes it. It calls `readerStepBack()`.
   - **The Escape branch:** `readerStepBack()` instead of `stepDialogBack()`, still claiming the key.
4. **The dialog header's ×** (in `DetailPanelProvider.tsx`):
   - `className="dialog-icon-button dialog-close"`;
   - `title={`${closeLabel} · Esc`}`, `aria-keyshortcuts="Escape"`;
   - `ref={closeRef}`;
   - `onClick={readerClose}`;
   - the aria-label is unchanged.
5. **Guide copy (§10):** `src/guide/content/reference.tsx` (`keys-escape`) and any other guide line the change
   makes untrue (grep "outside", "never a form", "draft", "Discard draft"); `guideContent.test.ts`.
6. **Tests.**
   - **Update** every test that pins D6 (a form ignores the backdrop): those forms now close, or ask, from the dim.
   - **New tests:**
     - an untouched form closes from the dim;
     - an add form closes and keeps its draft;
     - an unsaved edit asks: Discard closes and resets; Keep editing keeps it and the caret goes back to the field;
     - Escape answers Keep editing;
     - a press on the dim while the question is open does not close;
     - busy ignores everything;
     - × asks once for the layer;
     - the × markup (class, title, `aria-keyshortcuts`, name unchanged).

   Tests that render the provider bare and close an unsaved dialog need a `ConfirmProvider`.

## Lane H: history (`feat/dialog-polish-history`, `.worktrees/dp-history`)

Spec §4.3 and §4.4's Back line.

1. **`src/components/dialog/dialogHistory.ts`** (+ test): `createDialogHistory({ onBack, hasDialogs, topBusy })`
   returns `{ arm(), release(), dispose(), noteIdx(idx) }`.
   - **Enabled only on React Router's own entries.** Arm only when `window.history.state?.idx` is a number:
     BrowserRouter writes it; MemoryRouter, or no router, means the feature is off. Tests with MemoryRouter are
     then unaffected.
   - **Arm** (step 1): if already armed, do nothing. Otherwise push
     `{ ...history.state, idx: base + 1, dialogEntry: true }` with `location.href`, and remember `armedIdx`.
   - **Release** (step 4): schedule a task. In it, if `hasDialogs()` is false and `history.state?.idx === armedIdx`,
     set `consuming` and call `history.back()`. If `idx !== armedIdx`, clear `armed` without stepping (the entry
     is now stale). If `hasDialogs()` is true again, keep the arm.
   - **The `popstate` listener** (capture, on `window`), steps 2–6, in order:
     1. **Consuming:** swallow; carry the URL down (step 5); clear.
     2. **Leaving the armed entry** (`prevIdx === armedIdx` and `newIdx === armedIdx - 1`): swallow; carry the URL
        down; disarm; `onBack()`; then on the next task, if `hasDialogs()`, `arm()` again. If `topBusy()`, do not
        call `onBack` (only re-arm).
     3. **A stale stamped entry** (`history.state?.dialogEntry === true` and nothing armed): swallow; call
        `history.go(newIdx < prevIdx ? -1 : 1)`.
     4. **Otherwise:** leave it to the router.

     Every swallow is `stopImmediatePropagation()` and updates the tracked `idx` itself.
   - **Carrying down.** By the time `popstate` fires, `location.href` and `history.state` are already the base
     entry's. So the module keeps a snapshot of the dialog entry, `{ href, state }`:
     - taken in `arm()`, right after the push;
     - refreshed by the tracker (step 7) after every router location change while the armed entry is current
       (`history.state?.idx === armedIdx`), which catches every router replace on it.

     On a swallowed pop onto the base: if `snapshot.href !== location.href`, `replaceState` the base with
     `snapshot.href` and `{ usr: snapshot.state.usr, key: snapshot.state.key, idx: <base idx> }` (no
     `dialogEntry`).
2. **The tracker** (step 7): a tiny component the provider renders, only when `useInRouterContext()` is true.
   It calls `useLocation()`, and in a layout effect calls `history.noteIdx(window.history.state?.idx)` plus a
   snapshot of `history.state` and `location.href` while the armed entry is current.
3. **The provider.**
   - Create the history object once (lazy ref); dispose on unmount.
   - `applyLayers` calls `arm()` when a dialog is up and `release()` when none is (both idempotent).
   - `onBack` calls `stepDialogBack()`. At integration, the controller switches it to lane C's
     `readerStepBack()`, which asks the question.
   - `hasDialogs` reads `stackRef`. `topBusy` reads the top dialog's `busy`.
   - Render the tracker.
4. **Tests** (jsdom implements `pushState`, `replaceState` and an async `history.back()` with `popstate`; use a
   real BrowserRouter):
   - arm on open;
   - × consumes, and the router sees nothing;
   - Back closes the top dialog and the URL is unchanged;
   - stacked: Back steps one level;
   - busy: Back re-arms and nothing closes;
   - a router replace while open (`setSearchParams` with `replace`), then close: the address matches the router
     and `history.length` behaves;
   - a router push from inside a dialog, then Back from the new page: the stale entry is skipped;
   - MemoryRouter: inert.

   Use `waitFor` for the async popstate.

## Lane F: copies and feedback (`feat/dialog-polish-copies`, `.worktrees/dp-copies`)

Spec §6.1, §6.2, §6.3, §3.2.

1. **The beat flag.**
   - `dialogHolder.ts`'s `DialogExitContext` type becomes `(options?: { beat?: boolean }) => void`.
   - `Dialog.tsx`: `ExitCopy` takes `busy`; in `getSnapshotBeforeUpdate`, when `prev.open && !open`, it calls
     `onClosing(prev.busy && props.beat !== false)`.
   - `<Dialog beat?: boolean>` (default true): the opt-out for the audit. `copyForExit(beat)` →
     `armExit?.({ beat })`.
2. **The provider.**
   - `armExitCopy({ beat })` keeps `{ copy, beat }`. Under reduced motion, arm a copy only when `beat`. Still never
     without `animate` (jsdom).
   - `beginDialogExit` passes `beat` to the ghost.
   - **Ghost render** for a beat copy:
     - `successBeat.stage(copy)` finds the button and applies the success DOM;
     - remove the `is-leaving` that `snapshotDialog` added;
     - the layer gets `is-beating` (pointer events on);
     - after `MOTION_MS.beat`, add `is-leaving` (the fade).
     - A press on the layer (pointerdown) or Escape skips to the fade.
     - Under reduced motion, unmount after `beat` without a fade.
     - The fallback timer is `beat + fast + 50`, re-armed to `fast + 50` on a skip.
     - A `popstate` ends it.
   - **`dialogOpen = dialog !== undefined || dialogGhost !== null`.** Update the API's doc comment.
   - **The keydown listener:** with no dialogs but a beating ghost, Escape skips it (`preventDefault`) and
     returns.
3. **`src/components/dialog/successBeat.ts`** (+ test): `stage(copy): HTMLElement | null`.
   - The first `.dialog-body .busy-button[aria-busy="true"]`.
   - Add `is-success is-morphing`.
   - Insert the check SVG: the same markup BusyButton renders, `<path pathLength="1">`.
   - Set the label to `data-success-label`, or "Saved".
   - Return the button, or null.
4. **The stacked slide (§3.2).**
   - **Push:** in `open()`, before committing a new top over an existing one, `snapshotDialog(dialogRef.current)`
     plus its rect becomes `stackCopy { node, rect, leave: 'push' }`, and `enter[id] = 'push'`.
   - **Pop:** in `settle()`, when the top changes and dialogs remain, use the armed copy (`exitCopy.current`, from
     a page's close) or a fresh snapshot (provider-owned) → `leave: 'pop'`, and the new top's enter is `'pop'`.
     If the leaving copy was a beat copy, drop the beat (§3.2: no beat onto a dialog below).
   - **Render:** append the node inside the live `.dialog-layer`, before the section, absolutely at the rect
     (`margin: 0`); `data-leave`; removed on `animationend` or after `glide + 50`. The section gets
     `data-enter={enter[dialog.id]}` for its first render.
   - **Gates:** reduce and no-`animate` mean no copy.
   - **CSS:** append a block to `dialog.css` (lane G owns the file; keep your block separate and at its end): the
     beat look for the ghost, `is-beating` pointer events, the push/pop keyframes over `--t-glide`.
5. **BusyButton and SaveButton (§6.2).**
   - `BusyButton`:
     - `success?: boolean`, `successLabel?: string`;
     - always render `data-success-label` (default "Saved");
     - when `success`: class `is-success`, the check SVG, the label, quiet.
   - `SaveButton`: a `beat?: boolean` prop (opt-in). With it, a `saving` → `saved` transition sets `success` for
     `MOTION_MS.beat`. VestExceptionsPanel's and BudgetPanel's Save pass `beat`. Update their tests if they query
     the button by name in that window.
6. **`feedback.css`:**
   - `.busy-button.is-success`: `--positive` fill, white text;
   - the check draw (`stroke-dasharray: 1; stroke-dashoffset: 1 → 0`, `--t-glide`);
   - `.is-morphing .busy-spinner` out (`--t-fast`);
   - the refusal entrance for `.dialog-body :is(.error-banner, .save-status-error, [role="alert"])`;
   - `[data-refused]`'s ring;
   - all of it gated.
7. **`refuseField(form, selector)`** in `reveal.ts`: `revealEditor`, plus `data-refused` for `MOTION_MS.flash`.
   Switch the refusal call sites to it:
   - RsuGrantsPanel's validation `feedback.reveal(...)` calls (lines ~226–248; check which are refusals);
   - CompReviewForm's `revealEditor(form, '#' + problem.field)` (~320, ~700);
   - AddEventForm (~64, if it is a refusal);
   - every other refusal that focuses a field (grep `revealEditor(`, `.reveal(`, `focus()` in error paths of the
     19 dialogs).

   Do not pulse opening focus.
8. **The audit (§6.1).** For each of the nineteen dialogs (batch 3 spec's table, or the list in
   `docs/superpowers/specs/2026-12-09-dialog-surfaces-design.md` §4), write down:
   - whether it can close while busy on a failure or before its request resolves;
   - its success word.

   Set `beat={false}` where needed. Set TaxYearMenu Create `successLabel="Created"` and Delete
   `successLabel="Deleted"`. Put the table in your report.
9. **Tests.**
   - ExitCopy beat detection (open→closed with `prev.busy`; a later close; an unmount);
   - `successBeat.stage`;
   - the ghost timeline with a stubbed `animate` and fake timers (hold, fade, skip by press and Escape,
     reduce);
   - `dialogOpen` during the ghost;
   - the stacked copy (push and pop) rendering and removal;
   - BusyButton success; SaveButton `beat`;
   - `refuseField`.

## Lane E: explain and guide (`feat/dialog-polish-explain`, `.worktrees/dp-explain`)

Spec §3.1, §8.1 (capture and `accent`; lane G renders the dot), §8.2.

1. **`src/components/dialog/stepMotion.ts`** (+ test): `stepWithMotion(host, direction, commit)` per §3.1.
   - A WeakMap per host holds the running copy and animations.
   - The copy: `cloneNode(true)` of the host's children in a `div.step-copy` (`aria-hidden`, `inert`,
     `position: absolute; inset-block-start: 0; inset-inline-start: 0; width: <host width>px;
     pointer-events: none`). The host's parent gets `position: relative` through a class.
   - `flushSync(commit)`, then the animations.
2. **ChartCard.**
   - `step(target, direction)`. The ‹ and › buttons pass -1 and 1; the arrow keys too.
   - It calls `stepWithMotion(detailHost, direction, () => inspect(...))`.
   - The panel content element gets the `explain-stage` class (position: relative). Add a CSS rule next to
     ChartCard's styles.
3. **Colour.**
   - `EChartEventParams` gets `color?` and `borderColor?` (unknown).
   - `src/charts/selection.ts`: `plainColor(value): string | undefined` (the accept-list of §8.1, alpha trimmed),
     and `colorOf(params)`: `color`, else `borderColor` when `color` is transparent or not plain.
   - Set `color` on the selection in ChartCard's click path, and in the keyboard paths through the instance
     (`getVisual` first; the guarded params read for transparent fills; any throw means no colour).
   - `ChartSelection.color?: string` (`src/types/metrics.ts`).
   - The request builder sets `accent: selection.color`.
   - `explainSelection.ts` drops `color`.
   - Sankey links and table rows get none.
4. **The companion (§8.2).** `src/components/dialog/companion.ts` (+ test):
   - `DialogCompanionContext`;
   - `useDialogCompanion(ref, active)`;
   - `inertOthers(root, keep: Set<HTMLElement>)`, returning the list it set, to restore.
   - **The provider:**
     - wrap children in the context provider (a register function that adds or removes, then
       `applyLayers(stackRef.current)`);
     - in `applyLayers`: when `dialogUp` and companions are registered, call `inertOthers(contentRef.current,
       companions)` instead of `toggleAttribute('inert')` on the content; restore exactly what was set when the
       layer empties or the set changes.
   - **GuideCompanion:** a ref on the `<aside>`; `useDialogCompanion(ref, !suspended)`.
   - **guideCompanion.css:** z-index 18 while a dialog layer exists (`body:has(.dialog-layer)`), and the band
     variables on `.dialog-layer` (370px right above 1250px; `37dvh` bottom at ≤ 1250px), both only for an unpaused
     companion.
   - **Replace** GuideCompanion.test.tsx's D19 test with D43's.
5. **Tests.**
   - stepMotion: direction, no queue (a second step cancels the first), reduce and no-`animate` run the commit
     only;
   - `plainColor` and `colorOf` cases (hex, 8-digit, rgb, rgba, hsl, gradient object, `transparent`, loss bar
     `borderColor`);
   - ChartCard sets `accent` from a click;
   - `explainSelection` without `color`;
   - companion inert-others: set, restore, re-register, no companion.

## Lane P: page motion (`feat/dialog-polish-rows`, `.worktrees/dp-rows`)

Spec §9.1, §9.2, §3.3 (the disclosure check).

1. **`src/components/feedback/rowMotion.ts`** (+ test): `collapseOut(row) → { restore(), done }`,
   `growIn(row)`, `armGrowIn(selector, { timeoutMs = 5000 })`, per §9.1. Following siblings are
   `row.nextElementSibling…`.
   - **Removal:** a MutationObserver on `row.parentElement` (`childList`) cancels the siblings' animations in the
     microtask after the row leaves.
   - **The hold under a dialog:** `document.querySelector('.dialog-layer')` decides. While held, a
     MutationObserver on `document.body` (`childList`) waits for the last `.dialog-layer` to go.
   - A pair row (`tr.comp-review-detail` right after a review row) travels with it.
2. **Callers.**
   - `useDeleteWithUndo`: collapse alongside `data-leaving`; restore on failure; `armGrowIn` on Undo.
   - `useRecordFeedback.saved`: `armGrowIn` on an add.
   - CardsPanel, CategoriesPanel, AccountsCard, CategoriesCard: `armGrowIn` on an add (their landing code).
   - EsppPage's `data-leaving` path: `collapseOut`.
   - Keep `feedback.css`'s `data-leaving` fade. Do not double it: the clip replaces the `:not(tr)` collapse's
     height animation where `rowMotion` runs.
3. **Tables:** `.comp-scroll .data-table` and `.paycheck-scroll .data-table` get `border-collapse: separate;
   border-spacing: 0` with the same bottom borders on every cell.
   - The resting look must not change.
   - Check header borders, last rows, `row-actions` cells and the `data-scroll-more` masks.
4. **`LocalSections.tsx` (§9.2):** the direction from the old and new sections' index in the tab list;
   `translate: '±12px 0'`. The arrival render stays unanimated.
5. **Disclosures (§3.3):** confirm in code that the three dialog disclosures render `Disclosure`. If one does not,
   change it to one. The eye check happens in the controller's Edge pass.
6. **Never during a drag:** `rowMotion` cancels a row's running animations if `useReorder` starts a drag. A
   `data-dragging` attribute or the reorder hook's own start callback can say so. Keep the change in `useReorder`
   minimal, if any.
7. **Tests:**
   - rowMotion with a stubbed `animate` and `MutationObserver` flushing (collapse, removal cancels, restore,
     grow-in, held while a `.dialog-layer` exists and released when it goes, timeout);
   - useDeleteWithUndo calls;
   - the LocalSections direction.

## Lane D: drafts (`feat/dialog-polish-drafts`, `.worktrees/dp-drafts`)

Spec §5.

1. **"Discard draft"** in the foot of the eight `useFormDialog` add forms: RsuGrantsPanel, VestExceptionsPanel,
   CardsPanel, CategoriesPanel (credit cards), AccountsCard, CategoriesCard (settings), HouseholdCard (member),
   PaycheckPage (profile).
   - A `BusyButton` `.button`, after Close.
   - Shown when `inset.closable` (add mode) and the page's `draftKept` condition is true.
   - `inert={busy}`.
   - onClick: the page's own empty-form reset (the one its successful add runs), clear the form's error and
     `saveState.clearError()`, then `revealEditor(formRef.current, <first field>)`.
   - Accessible name: "Discard draft" plus visually hidden " — new {thing}" where a page holds more than one
     form. Follow BracketForm's pattern.
2. **"Unsaved changes"** in EventDetails, the set-price dialog (SecuritiesPanel) and AllocationTargetEditor:
   - a `<span className="save-status save-status-dirty">Unsaved changes</span>` beside Save;
   - shown while the dialog would lose typed input, computed from its own state as spec §4.2's table says;
   - export the boolean from where it is computed. Lane C passes the same value to `unsaved`. Name it plainly
     (`unsaved` or `dirty`) so the integration reads it.
3. **Tests** for each form: the button appears only with a draft, resets, keeps the dialog open, and puts the
   caret in the first field. The cue appears and disappears.
