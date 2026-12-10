# Dialog polish: placement, motion, closing and feedback (2026-12-09)

Batch 4. Batch 3 (`2026-12-09-dialog-surfaces-design.md`, deployed as 5889efa3) moved every hidden form and every
chart's details into centered dialogs. This batch polishes those dialogs and the motion around them. Decisions
continue that spec's numbering: D27 onward. Where one replaces an earlier decision, it says so (D3, D6, D7, D19).

## Ask

The user's six (2026-12-09):

> 1. popups should be centered vertically on the page/viewport, in addition to horizontally as it is currently.
>    just more visually appealing and symmetric
> 2. we could enable scrolling of the page under the popup even while the popup is active? not sure. otherwise
>    could feel a bit frozen and constraining?
> 3. upon submission of any form, it could be cool to have some kind of satisfying confirmation animation on the
>    popup confirming the changes are applied before auto closing it.
> 4. let's gracefully animate between arrow toggles on the chart pop ups. What are other areas where we can
>    gracefully animate for smoothness and a friendly feel?
> 5. let's have all "x" or "close" buttons somehow indicated with red to be more salient. Maybe something along
>    the lines of a subtle red outline that turns the button red on highlight, or something similar.
> 6. I think it could be a bit confusing if the info dialogues could be closed when clicking outside of the popup
>    but the forms which pop up similar don't share the same mechanic. Can we unify this and somehow have the
>    popup forms also close on outside click? maybe a confirmation bubble or something?

They accepted the recommendations given for each item ("these all look good to me"). Asked for more in the same
spirit, they took eight suggestions: "yes, take 1–8 with the six and proceed":

1. Back (the browser's, or a phone's back gesture) closes the top dialog and stays on the page.
2. The Save button's spinner morphs into the success check.
3. A gentle failure counterpart: the refusal slides in, and the field at fault gets one red pulse. No shake.
4. An "Unsaved changes" cue, and a kept draft shown on its slot ("+ New card · draft kept") with "Discard draft".
5. Scroll shadows on a long dialog's header and foot.
6. "Esc" in the ×'s tooltip, and a finger-sized × on phones.
7. A colour dot in chart dialog titles, in the element's own chart colour.
8. The guide's follow-along panel stays visible and usable above the dim.

Deferred to a later batch: the dialog opening from its trigger, swipe-down dismissal on phones, and highlighting
the figures a save changed. Rejected: a blurred backdrop (it fights item 2 and stutters over charts), shaking on
error, and figures that count up (they show numbers that never existed).

Shipping: "ship when verified just like last time". Once verified, the batch merges, pushes and deploys by batch
3's runbook.

## 0. Ground rules

- **Cosmetic only.** There are no API, schema or computation changes. Every write a form makes today it makes
  unchanged: the same request, at the same moment, with the same payload. Motion and closing rules decide what
  the reader sees and when, never what is saved. A held or animated close never delays or repeats a write.
- **Motion is tokens only** (`src/theme/motion.ts` ↔ `index.css`, pinned by `src/theme/motion.test.ts`). Every new
  duration is a token in `MOTION_MS`, mirrored in `:root`, and zeroed in the `prefers-reduced-motion: reduce`
  block. Every animation is gated by `prefers-reduced-motion: no-preference`, or reads a token that the reduce
  block zeroes. Under reduced motion nothing slides, fades or glides. State changes (a check, a word, a colour)
  still show.
- **No lasting transform on a dialog.** dialog.css's motion note: an animation that leaves a transform behind makes
  the dialog the containing block of the bubbles inside it. Positions move by `margin`/`top`; transforms appear
  only inside animations without a fill mode.
- **Tests and accessibility keep their contracts.** Accessible names, roles, `aria-modal`, the Tab trap and every
  "the caret lands on …" rule from batch 3 stay. Where this batch changes a behaviour, the spec names the old rule
  it replaces.
- **Copies are still.** Several effects below play on a copy of a dialog (`dialog/snapshot.ts`): the exit, the
  success beat, the stacked slide, a step's outgoing content. A copy is inert, `aria-hidden`, stripped of ids,
  and never takes the caret. The live dialog and the page are exactly what they would be without the effect.

### 0.1 New motion tokens

Added once, on the batch branch, before any lane starts (so no two lanes add the same token):

| Token | ms | Used by |
|---|---|---|
| `glide` | 180 | A dialog's height and position changes (§1.4), stacked dialogs (§3.2), rows (§9.1) |
| `beat` | 480 | The success beat's hold, before the exit fade (§6.1) |

`MOTION_MS` gains `glide: 180, beat: 480`; `:root` gains `--t-glide: 180ms; --t-beat: 480ms;`; the reduce block
zeroes both. Stepping reuses `xfade` (180). Entrances keep `fast` (120).

## 1. Where a dialog sits (item 1)

### 1.1 Center on open, then hold the top

Replaces D3 ("top-anchored, so it never jumps as it grows").

- **On open** a dialog is centered vertically in the layer: `top = max(gutter, (H − h) / 2)`, where `H` is the
  layer's content height (§1.3), `h` the dialog's height and `gutter = max(1rem, 6vh)`, as today.
- **While open** the top holds. A dialog that grows grows downward. Only if its bottom would pass `H − gutter`
  does it slide up, by just enough: `top = max(gutter, H − gutter − h)`. A dialog that shrinks keeps its top.
  Why: the header's controls (‹ ›, ×, Back) must not move under the pointer between two clicks. Re-centering
  on every change would move them each time a step changes the content's height.
- **The settle window.** For `MOTION_MS.fast` (the entrance) after a dialog becomes the top one, every size change
  re-centers it instead. A `<Dialog>` without `keepMounted` renders its children one commit after the dialog
  itself, and content that lands with the entrance belongs to the opening. After the window, the hold applies.
  The window is counted from the dialog's first frame: the observer's first delivery, or an animation frame,
  whichever comes first. That later render can be a long synchronous one that runs before anything is drawn.
  An engine with no animation frames counts it from the attach.
- **A window resize** re-centers the dialog on top (no animation).
- **A dialog that returns to the top** (Back from a stacked one) is placed as on open: it is re-mounted.
- Taller than the layer allows: `top = gutter`, the dialog is capped at `H − 2·gutter`, and the body scrolls, as
  today.

The position is a custom property on the section, `--dialog-top: <px>`, written by script, never through React
props, so a provider re-render never resets it. dialog.css reads it:
`margin: var(--dialog-top, max(1rem, 6vh)) auto 0`. Before the script runs (first paint in a test, no script
support) the fallback is today's top anchor. Placement runs in a layout effect, so the first painted frame is
already centered. No transform holds a position (§0).

### 1.2 Phones keep the sheet

At ≤ 640px a dialog stays the full-window sheet (D5). The sheet rule's `margin: 0` already wins over the variable,
and the script skips placement and gliding there: a sheet has nothing to center and a fixed height.

### 1.3 The layer's box

The dialog is placed in the layer's content box, not the viewport. dialog.css:

```css
.dialog-layer { padding: 0 var(--dialog-band-right, 0px) var(--dialog-band-bottom, 0px) 0; }
.dialog { width: min(var(--dialog-w), 100% - 2rem); max-height: calc(100% - 2 * max(1rem, 6vh)); }
```

- `%` replaces `100vw`/`100dvh`. The layer is `position: fixed; inset: 0`, so `100%` is the viewport less the
  scrollbar gutter (`100vw` counted the gutter) and less any band.
- The backdrop stays `position: absolute; inset: 0`. That is the layer's padding box, so the scrim still covers
  the whole window.
- The band variables are 0 unless the guide companion stands beside the dialogs (§8.2), which sets them.
- On the sheet (≤ 640px) the dialog is `position: absolute` with `inset: 0 0 var(--dialog-band-bottom, 0px) 0`, so a
  bottom band leaves the companion visible below the sheet.

### 1.4 Every height change glides

Every change of a dialog's height glides over `--t-glide`. This covers a step to a shorter selection, a
disclosure opening, a refusal appearing and a list row arriving. The dialog's position moves with it, by the hold
rule, over the same beat.

- **What is measured.** The provider wraps the body's content in one element, `<div class="dialog-content">`,
  inside `.dialog-body`. A ResizeObserver watches it. Its height is the content's natural height: it never
  changes because the dialog's own height is animating, so the glide cannot feed back into the observer.
  `.dialog-body :is(…)` and `:has(…)` rules still match (they are descendant selectors). The sticky foot still
  sticks: its containing block is its own form, which spans the content as before.
- **How it glides.** The section's rendered height before the change (`h0`, kept after every settle) and after it
  (`h1`, read in the observer callback, which runs after layout and before paint) give one Web Animation on the
  section: `[{ height: h0 }, { height: h1 }]`, `--t-glide`, `EASE_OUT`, no fill. When it ends the height is
  `auto` again.
- **When the top moves too.** If the hold rule moves the top from `t0` to `t1`, `--dialog-top` is set to `t1` at
  once. A transform animation from `translateY(t0 − t1)` to none, with no fill, makes the move glide (FLIP).
- **A change during a glide.** The running animations are read at their current height and top, cancelled, and
  replaced by new ones from there. A glide never queues.
- **No scrollbar flash.** While a dialog grows into a size that does not scroll, the body would show a scrollbar
  for the length of the glide. During such a glide the section carries `is-gliding`, which sets the body to
  `overflow: hidden`. A glide that ends in a scrolling body keeps `overflow: auto` throughout: its scrollbar
  belongs to the end state.
- **No glide** inside the settle window (§1.1), on the sheet, under reduced motion, or without `element.animate`
  (jsdom). Then the size simply changes and the hold rule still applies.

### 1.5 Scroll shadows (suggestion 5)

A dialog whose body scrolls shows a soft shadow:

- under the header while content is above the visible part;
- over the foot while content is below it.

When the body ends without a foot (explain dialogs, the day dialog's list), the second shadow is an inset shadow
along the body's bottom edge.

- `.dialog-body` carries `data-scroll-more` with `top` and/or `bottom`, as TableScroll's boxes do. It is re-read on
  scroll, on the content observer of §1.4 and on window resize.
  - **Never during a glide.** A glide's start leaves the attribute as it was, and its end reads it afresh. A
    scroll during a glide waits for the end too. The body is between two sizes then, and what an effect put in
    it for the change may still be there.
  - **A transient box is not content.** A box that an effect puts in the body while it plays (an outgoing copy
    crossfading out of the flow, such as §3.1's step copy) carries `data-glide-ignore`. While one is there, the
    content's own extent says whether more lies below, not the body's `scrollHeight`, which the copy stretches.
    Unmarked, a copy still in the body as the glide ends would leave "more below" over a body that hides
    nothing, until the next scroll.
- dialog.css:
  - the header: `.dialog:has(> .dialog-body[data-scroll-more~="top"]) > .dialog-header`;
  - the foot: `.dialog-body[data-scroll-more~="bottom"] :is(.form-inset-foot, .dialog-foot)`;
  - the bare body's edge: `.dialog-body[data-scroll-more~="bottom"]:not(:has(.form-inset-foot, .dialog-foot))`.
- Shadow colour: `rgb(var(--shadow))`, the dialog's own shadow colour. The shadows fade in and out over
  `--t-fast` (a box-shadow transition).
- Copies keep the attribute (`snapshot.ts` keeps `data-scroll-more`), so an exit shows what the reader saw.

## 2. The page under a dialog (item 2)

### 2.1 A wheel over the dim scrolls the page

Replaces D7's "the page holds still".

- **The lock stays.** `lockDocumentScroll` still sets `overflow: hidden` on the document while a dialog is open.
  - The keyboard cannot scroll the page. Space, the arrows and Page Up/Down act inside the dialog or nowhere.
  - Touch cannot scroll it (phones, tablets). Phones show the sheet, so there is nothing beside it to scroll.
  - A wheel over the dialog itself never spills over: once the body (`overscroll-behavior: contain`) or a
    header with nothing to scroll has nowhere to go, the chain ends at a document that is not user-scrollable.
- **The dim hands its wheel to the page.** A wheel event on `.dialog-backdrop` scrolls the document by script.
  Programmatic scrolling works under `overflow: hidden`. The page stays `inert`: it scrolls but cannot be
  clicked, hovered or focused.
  - **Normalized:** `deltaMode` lines × 16px, pages × the window's height (`deltaX`: × its width).
  - **Skipped:** `ctrlKey` (that is a pinch or browser zoom). During a success beat (§6.1) there is no live
    dialog and no lock: a wheel there scrolls the page natively.
  - **Small deltas** (< 50px, the stream a touchpad sends) scroll at once (`behavior: 'instant'`), while no
    smooth scroll is under way.
  - **Large deltas** (a wheel notch) scroll smoothly toward an accumulated target. Each notch adds to the target
    and calls `scrollTo` again. While the target stands, every delta joins it, small ones too: an instant
    scroll would abort the smooth one and count from wherever it had got to, so a wheel spinning free, or a
    touchpad mixing both sizes, would stop short. The target resets when the scroll ends (`scrollend`, or 300ms
    without a wheel). Under reduced motion every wheel scrolls at once.
  - **Both axes:** `deltaX` scrolls the page sideways, if it can.
- **What does not change:** the page stays dimmed and inert; the dialog keeps the caret and the Tab loop; the
  scrollbar gutter stays reserved (`scrollbar-gutter: stable`), so nothing shifts sideways when the lock lands.

The handler is one small module (`dialog/wheelThrough.ts`), bound as the backdrop's `onWheel`. React binds wheel
listeners as passive, which is right: the handler scrolls the page and never needs `preventDefault`.

### 2.2 Return focus brings its target into view

When a dialog closes, the provider returns the caret to `returnTo` with `preventScroll: true` (unchanged). The page
may have scrolled under the dialog (§2.1), or have been reflowed by the save, so the target can now be off-screen.
This fixes batch 3's §10.8 item "return focus can land on an off-screen trigger".

- If the target's box is not fully inside the visible band, it is brought in with
  `scrollIntoView({ block: 'nearest' })`. The visible band is the viewport less what stands over the page:
  - **at the top,** the larger of `html { scroll-padding-top }` and the bottom of the sticky scope row
    (`.page-frame-scope`) while it is pinned, measured as InfoHint measures it. The scroll padding is only the
    scrim's 32px band (`--scrim-h`), and none under reduced motion. The scope row is opaque and
    `--sticky-inset` tall, on most pages. A target in the row itself is on it, not under it;
  - **at the bottom,** the top of the guide companion where it stands fixed over the target's column: its
    bottom sheet at ≤ 1250px, or its paused card.
- For that one call the target borrows reveal.ts's margins (`revealEditor`) when it states none of its own:
  `scroll-margin-top: calc(var(--sticky-inset, 0px) + 0.75rem)`, and a bottom margin of the covered height plus
  0.75rem. They are handed back at once: the scroll's end is fixed at the call.
- A target inside a dialog is left alone. Its dialog's body is its scroller, and `scrollIntoView` would scroll
  the page under the scrim too (reveal.ts's rule).
- Smooth, or instant under reduced motion.
- `block: 'nearest'` moves the page by the least distance. A target already in view does not move the page.
- A page landing that runs later (a held row, §6.1) still moves the caret and the page as it does today, in two
  parts (review C):
  - the caret moves once, in the commit that closes the dialog layer. A held landing's focus runs in that commit's
    layout effects, ahead of the provider's return, which then finds the caret settled on the page and leaves it
    there. It waits on `dialogOpen`, the live dialog only. That focus never scrolls (`preventScroll`): the page
    would move under the closed dialog's fading copy. The single-add lists (Accounts, Categories) hand the caret
    to the new row's Edit this way;
  - what the reader sees land, the row brought into view and its flash, waits until the closed dialog's exit copy
    has gone too (`dialogShown`, §6.1), so it never plays under the copy's scrim or its beat. A held landing that
    a new dialog opens over before it has played is dropped: it would play under that dialog's scrim.

  This rule only makes sure the first landing is visible.

## 3. Motion inside a dialog (item 4)

### 3.1 Stepping ‹ › in an explain dialog

- **The step.** On ‹ or › (button or arrow key):
  1. A still copy of the outgoing content is laid over the content box (absolute, top-left, its own width).
  2. The new selection commits synchronously (`flushSync`).
  3. Then:
     - the copy fades out (`opacity 1 → 0`) while moving 12px to the side it leaves by;
     - the new content fades in (`opacity 0 → 1`), arriving from 12px on the other side;
     - both run over `--t-xfade`, `EASE_OUT`, no fill.
  4. The dialog's height glides between the two sizes (§1.4).
- **Direction.** › means forward: the new content enters from the right and the old leaves to the left. ‹ is the
  mirror. The direction is known at the call site (the ‹ and › buttons and keys). `step` gains a `direction`
  argument.
- **No queue.** A step during a running step cancels both animations, drops the old copy and starts again from
  what is on screen. Holding an arrow key steps as fast as the key repeats and never builds a backlog.
- **Numbers cross-fade, never count.** A figure is never shown at a value it does not have.
- **What stays put.** The header (title, colour dot §8.1, ‹ ›, ×) is not part of the moving content. Its text
  changes in place.
- **Accessibility.** The figure's `aria-live="polite"` region (`SelectionDetail`) is untouched. The copy is
  `aria-hidden` and inert.
- **No animation** under reduced motion, without `element.animate`, or on the first open (the dialog's own
  entrance covers it).

The helper is `dialog/stepMotion.ts`: `stepWithMotion(host, direction, commit)`. ChartCard's `step` calls it.

### 3.2 Stacked dialogs slide sideways

When a dialog opens over another (a push), or Back returns to the one below (a pop):

- **Push:** the outgoing dialog's copy slides 16px to the left as it fades out; the new top enters from 16px on
  the right, fading in.
- **Pop:** the mirror: the copy leaves to the right, and the dialog below enters from the left.
- **Timing:** both over `--t-glide`, `EASE_OUT`, no fill.
- **The copy** is taken before the commit that changes the top:
  - a push: in `open()`, from the live section;
  - a pop at the reader's word: in `back()`;
  - a pop by its page: the copy `<Dialog>` arms before the commit.

  It is rendered in the live layer, after the backdrop and before the live section, positioned absolutely at the
  outgoing section's rectangle (`top`, `left`, `width`, `height` measured at copy time; `margin: 0`). It is
  removed on `animationend`, or by a timer of `MOTION_MS.glide + 50` (the ghost's rule: a 0ms animation may never
  report its end).
- **The entrance.** The new top's section carries `data-enter="push"` or `data-enter="pop"` for its first render,
  which selects the sideways entrance instead of the default rise. A dialog that opens on an empty layer keeps
  the default entrance.
- **Not here:**
  - a dialog that a page closes after saving, onto the dialog below it (the calendar day's figure), slides back
    without a beat (§6.1);
  - under reduced motion, or without `element.animate`, the swap is instant, as today.

### 3.3 What already moves and stays as it is

- The dialog's entrance (fade, 8px rise, `--t-fast`) and its exit ghost (fade, 8px sink).
- Disclosures (`Disclosure.tsx`, disclosure.css): `::details-content` animates its block size where the browser
  supports `interpolate-size` (Edge, Chrome), and the chevron turns. In a dialog the dialog's own height now
  glides with it (§1.4). Nothing new is built for them.
  - The lane checks the three dialog disclosures by eye, in Edge:
    - Paycheck's "Withholding split (optional)";
    - the explain dialog's "{label}: calculation";
    - the comp review's "By grant".
  - Any of the three that is not a `Disclosure` (or a `<details class="disclosure">`) becomes one. Its content and
    its open/closed state stay the same.

## 4. Closing (item 6, suggestion 1)

### 4.1 A click outside closes form dialogs too

Replaces D6 ("the backdrop closes info dialogs, never forms").

- A press **and** its release on the dim close the top dialog, for every dialog, form or not. They do what Escape
  does: one level back when dialogs are stacked, otherwise close (`stepDialogBack`).
- **Unchanged:**
  - a press that starts in the dialog and ends on the dim does nothing (M13);
  - the mousedown on the dim is cancelled, so the caret stays where it was;
  - a busy dialog ignores the dim (its save is in flight).
- **A press that answers a question is nothing more.** While any confirm bubble is open over the dialog, a press
  outside it answers it (Cancel). Such a press never also counts as a press on the dim or on the header's ‹ or ×.
  The bubble can be "Discard your changes?", or one the dialog's content asked: "Delete 2025…", or the "Discard
  unsaved changes for {year}?" that Create year and Change to {status} ask. The layer reads whether anything asks
  (`useConfirmAsking`) as the press begins. An anchored popover open in the dialog (`usePopoverDismiss`: a card's
  reward condition) is the same: a press outside it closes it, as Escape does, and nothing more (`popoverOpen()`,
  read as the press begins). Only a popover whose trigger is inside the dialog layer counts: one the page left
  open under the dim never turns a press on the dim into an answer. A keyboard's click on the ‹ or × (detail 0)
  is always the reader's word.
  - A press on the ‹ or × that answers a question moves no caret: its mousedown's default is cancelled, so the
    caret stays where the answer put it (on Keep editing while the question stays, or back in the field being
    typed in). A press that only closes a popover keeps the default: the popover moves no caret as it closes, and
    the caret would otherwise fall out of the dialog.
- The question in §4.2 decides whether a form with unsaved input closes or asks first.
- `useFormDialog` stops passing `closeOnBackdrop: false`. So do the page dialogs that pass it today:
  - EventDetails, the comp review dialogs, AllocationTargetEditor, the set-price dialog;
  - HouseholdCard's rename and member dialogs, BudgetPanel;
  - FilingStatusMenu, TaxYearMenu, the Calendar's add dialog.

  The prop itself stays, for a future dialog that must never close this way. No dialog uses it after this batch.

### 4.2 "Discard your changes?" (D34–D36)

- **What a close would lose is the page's word.** `<Dialog>` gains `unsaved?: boolean`, and the provider's request
  gains the same field. It is true when closing now would throw away input the reader typed: the dialog will not
  keep it. It is never inferred from DOM events. It must agree with the foot's "Unsaved changes" (SaveStatus
  `dirty`), and with "draft kept", which is the other half of the same idea.

  | Dialog | `unsaved` |
  |---|---|
  | `useFormDialog` add (8 manage forms) | false: the draft is kept (D9, "draft kept") |
  | `useFormDialog` edit | the form's `dirty`. The hook takes an optional `dirty`; the default is `status === 'dirty' \|\| status === 'error'` |
  | Comp review: create | false (its draft is kept, "· draft kept") |
  | Comp review: edit | the edit form's own dirty, reported up from `EditReviewForm` |
  | Calendar: add event | the form's dirty: its fields are re-seeded on every open, so closing loses them |
  | EventDetails (a figure) | the typed figure or note differs from what the dialog opened with: both are re-seeded on every open, and what it opened with is kept at the open, not read off the live event (an Undo can change the event under the open dialog) |
  | Set price | the typed price is not empty |
  | Allocation targets | the rows differ from the rows the form opened with: the saved targets plus the zero rows seeded for the slices they leave out (seeded rows are no change). A successful save resets that to the rows it sent |
  | Household: rename | the typed name differs from the current name |
  | Budget editor | false (its editors are kept per category) |
  | New tax year | false (the year is kept by TaxesPage) |
  | Filing status | false (a choice, not typed input: closing is how one declines it) |
  | Day dialog, explain, inspector, evidence | false (nothing to lose) |

- **The question.** When the reader closes a dialog that is `unsaved` (and not busy) by ×, Escape, the dim (§4.1)
  or Back (§4.3), the provider asks with the app's confirm bubble:
  `confirm({ anchor: <the dialog's ×>, title: 'Discard your changes?', confirmLabel: 'Discard', cancelLabel: 'Keep editing', tone: 'danger' })`.
  - **Discard:** the close proceeds exactly as it would have without the question. The page's `onClose` runs
    (an edit's cancel resets the form).
  - **Keep editing:** nothing closes. The caret goes back to the field being typed in, with `preventScroll`, after
    confirm's own return to the anchor. That field is the last place the caret stood in the top dialog's body:
    by the time the question opens, a press on the × or the ‹ has moved the caret onto that button (a browser
    focuses a button on mousedown), and a keyboard reader reaches either by Tab. Only when nothing in the body
    ever took the caret does it go back to where it was when the question opened.
  - **Escape** while the bubble is open answers Keep editing (confirm's own Escape). A press outside the bubble
    answers Keep editing too. That press is never also a press on the dim: a press that dismisses the question
    does not close the dialog.
  - **One question at a time.** A close asked while the question is open does nothing more.
  - **×** puts the whole layer away. It asks once if any dialog it would dismiss is `unsaved`.
- **No question:**
  - the form's own Cancel or Close buttons: they are explicit, and Close keeps a draft;
  - a page closing its dialog after a save;
  - a dialog that keeps its draft;
  - a close while busy (it does nothing, as today);
  - the dock opening over a dialog ("Explain selection" from an explain dialog, which is never unsaved).
- **Without a ConfirmProvider** (a test that renders the provider bare), `useConfirm` throws when asked. Every
  test that closes an unsaved dialog therefore renders a ConfirmProvider and answers the question.

### 4.3 Back closes the top dialog (suggestion 1)

The browser's Back, or a phone's back gesture, while a dialog is open puts away the top dialog and stays on the
page. It is the reader's word, as Escape is:

- it steps one level when dialogs are stacked;
- it asks when the dialog is unsaved;
- it does nothing while busy.

This fixes batch 3's §10.8 item: Back after Paycheck's Apply or "Add a profile", or after Cards' header
"+ Add card", left the dialog open over the previous tab.

**How (D36).** `BrowserRouter` has no blocker (`useBlocker` needs a data router), so the provider gives an open
dialog layer one history entry of its own, the **dialog entry**:

1. **Arm.** When the layer goes from no dialogs to some, the provider pushes one entry with the same URL:
   `history.pushState({ ...history.state, idx: base + 1, dialogEntry: mark }, '', location.href)`. The mark is a
   token drawn once per page load, so the provider recognises only its own page load's dialog entries (step 8).
   `usr` and `key` are copied, so the router reads the same location from it. React Router does not hear
   `pushState`, and its own later push or replace reads `idx` from `history.state`, so it carries on numbering
   from the dialog entry. One entry per layer: a dialog stacked on another arms nothing new. If the layer empties
   and fills again within the same task (a quick close and reopen, StrictMode's rehearsal), the armed entry is
   kept. A layer that fills while the entry it last left is right ahead takes that entry back instead (step 3).
   - **A push needs a fresh activation.** Chromium's [history manipulation
     intervention](https://chromium.googlesource.com/chromium/src/+/main/docs/history_manipulation_intervention.md)
     makes the browser's Back button skip an entry that a page adds without a user activation, and every
     same-document entry shares that state. After a back or forward, earlier activations stop counting for a new
     entry until a new one arrives. So the provider pushes only after a click, a press or a key other than Escape
     (`click`, `mousedown`, `touchend`, `keydown`) since the last Back or Forward, on a page that has been
     activated (`navigator.userActivation.hasBeenActive`). Only the reader's own input counts: a script's
     synthetic event (`isTrusted` false) activates nothing. A dialog that opens on a cold load, or after a Back
     with no new press, gets no entry, and Back then acts as it did before D36. Where `navigator.userActivation`
     does not exist (jsdom, older engines), the push goes ahead.
2. **A pop on the dialog entry is the provider's alone.** `dialog/dialogHistory.ts` adds one `popstate` listener
   on `window` as the module loads, before any router mounts: the provider's module loads with the app, and the
   router listens from its first commit. On `window`, Chromium runs an event's listeners in the order they were
   added, whatever their capture flag (verified in Edge 158), and React 19 renders the router's popstate
   transition synchronously, inside the router's own listener. A listener added after the router's (the app
   mounts the provider behind the sign-in splash, after the router has listened) would hear each pop only once
   the router had rendered it and the tracked `idx` (step 7) had moved: too late to swallow it, and misread. So
   the provider's `attach()` and its detach add and remove no listener: they point the module's listener at the
   provider's dialog history, or away from it. The listener is a capture listener as well, so an engine that
   runs capture listeners first at the target agrees.
   - Every pop it handles, it ends with `stopImmediatePropagation()`, so the router never sees it and the page
     never re-renders for it.
   - Every other `popstate` listener on `window` is added after it and hears no swallowed pop either. §6.1's
     beat skip is one: it hears every Back and Forward, and none of the provider's own steps, which are not
     navigations (the step back over the entry a save's close left, above all).
   - A hot update of the module reloads the page (Vite's `hot.decline()` does nothing): run again, the module
     would listen after the router.
3. **The reader leaves the dialog entry.** A pop from the armed entry to the one just before it (the `idx`
   tracked before the pop was the armed one, the new `idx` is one less):
   - The provider swallows it.
   - It carries the URL down (step 5).
   - It closes the top dialog as Escape would, with the question (§4.2). While a question is already open (ours,
     or one the dialog's content asked: "Delete 2025…"), it closes nothing and asks nothing: the question stays,
     and the entry is taken back as below.
   - On the next task, if a dialog is still open (stacked dialogs, a question left unanswered, Keep editing, or a
     busy dialog), it takes the entry back by **stepping forward** onto the entry just left, never by a second
     push. It calls `history.forward()`, swallows that pop too, and writes the router's latest URL and state into
     the entry, with the mark, if they changed. Each Back therefore steps one level, and a dialog that declined to
     close still has its entry. A second push here would come with no activation since the Back, and Chromium
     would then let the next Back skip every entry of the app (step 1). A traversal adds no entry, and the
     intervention leaves `history.back()` and `history.forward()` alone.
   - The entry just left stays the one to step forward onto for as long as the reader stays on the entry right
     below it: a dialog that opens there later takes it back the same way, as does one that opens while the step
     back of step 4 is in flight.
4. **The layer empties another way** (×, Escape, the dim, a save, a page's own close). On the next task:
   - If the layer is still empty and the current entry is still the armed one (its `idx`), the provider steps back
     over it (`history.back()`). It swallows that pop and carries the URL down. It reads the entry's URL and state
     as it steps, and again at each router commit until the pop lands, so a replace made meanwhile is carried down
     too. Nothing is pushed while that step is in flight, nor afterwards while the reader stays on the entry below:
     a dialog that opens then steps forward onto the entry, once the pop has landed (step 3).
   - If the current entry is no longer the armed one, nothing happens. A router push from inside the dialog (a
     source link) moved on, and stepping back would undo that navigation. The dialog entry stays behind it, stale
     (step 6).
5. **Carrying the URL down.** While the dialog was open the router may have replaced the dialog entry: Spending's
   ‹ › writes `?month=` with `replace`, and the Calendar's `?add=1` arrival strips its params. A replace drops
   `dialogEntry` but keeps `idx`. Before a swallowed pop lands on the base entry, the provider compares the URL
   and the router's location `key`. A replace that changes only the router's state (the guide's task selection)
   keeps the URL and changes the `key`, so either difference counts. On a difference it `replaceState`s the base
   entry with the dialog entry's latest URL and the router's whole state (`usr`, `key`, `masked`), the base's
   `idx` kept and without `dialogEntry`. The address bar then always matches the router's location, and a REPLACE
   made while a dialog was open stays a replace in history: no extra entry.
6. **Stale dialog entries.** One a router push left behind (step 4), or one Forward reaches after a dialog
   closed, is skipped in the direction of travel. When a pop lands on an entry that carries this page load's mark
   while no dialog entry is armed, the provider swallows it and first writes the router's location into it, with
   the mark: the entry of the router's last commit, or the one a swallowed pop left the reader on. A stale entry
   keeps the URL it was left with, and the page's entry may have been replaced since (a month step after ×). Then
   it steps on: `history.go(1)` when the new `idx` is above the one tracked before the pop, `history.go(-1)`
   otherwise, an unknown one included.
   - **Forward at the end.** A one-step Forward onto a stale entry with nothing ahead of it
     (`navigation.canGoForward === false`, the Navigation API) steps back instead: `history.back()`, swallowed and
     carried down as in step 4. The reader stays on the page, no Back is wasted on the stale entry, and the entry
     stays ahead for the next dialog to step onto (step 3).
   - Where the Navigation API is missing, `history.go(1)` goes nowhere: the reader stays on the stale entry, whose
     address is the router's location, and the next Back lands on the same page, one wasted press.
   - A jump of more than one onto it always skips forward: the entry below it is not the one the reader left.
   - **The entry a closed layer left ahead** (by ×, Back, or any close of step 4) is known by its `idx` and the
     router `key` it was left with, mark or no mark, for as long as the reader stays on the entry right below it.
     A replace made in its dialog (a ‹ › month step) took its mark; a Forward onto it is still skipped as above,
     never shown as a copy of the page. The key keeps out an entry the router pushed at that `idx` since: the
     router commits a location in a transition, and a route still loading leaves the tracked `idx` behind, so a
     Back pressed meanwhile can land there from what still reads as the entry below.
7. **Tracking `idx`.** The `idx` before a pop is tracked by a tiny child of the provider: a `useLocation()` layout
   effect writes `history.state?.idx` to a ref on every router location change. The provider updates the same
   ref itself when it pushes, swallows or replaces. The child re-renders on navigation; the provider does not.
   - **The app opts in.** `App.tsx` renders its provider, the `BrowserRouter`'s, as
     `<DetailPanelProvider backClosesDialogs>`, and only then does the provider render the child. A provider that
     a page test renders under a `MemoryRouter` has not opted in, and pushes nothing.
   - **The router-key latch.** The child also turns the feature on: the provider arms only once the child has
     seen the router's location `key` equal to the current entry's `key`, which holds under a `BrowserRouter`. It
     stays as a second guard: under a `MemoryRouter` that finds another `BrowserRouter`'s keyed entry in
     `history.state`, or with no router, an opted-in provider pushes nothing. Alone it would not do: a
     `BrowserRouter`'s first entry (`{ idx: 0 }`, no key) reads as the key `"default"`, as a `MemoryRouter`'s
     first location does.
8. **What is not handled.**
   - A page loaded (reloaded) on a dialog entry. Its base is then another document, and stepping onto it would
     reload the page. The entry carries the previous page load's mark, which this load does not recognise, so the
     provider leaves it alone: Back from it lands on the same URL, one wasted press.
   - A multi-step jump back through the browser's history menu. The provider handles only one-step pops off
     its armed entry. Larger jumps go to the router. A router pop that lands below the armed entry disarms it: the
     entry is left ahead of the reader, where the router's next push discards it, and a later entry at its `idx`
     never passes for it. A dialog closes if its page unmounts, and otherwise stays open without an entry until
     the layer changes.
   - Races of a few milliseconds. No reader's action fits in them:
     - one of the provider's own steps in flight: a router push then, or a router replace whose commit lands
       after the step forward;
     - a Back within the render of a replace made in a dialog (the router writes the entry at once and commits its
       location a render later): the entry below takes the URL from before the replace, while the router shows
       the new one;
     - Backs on stacked dialogs closer together than the step forward: two at once (0 ms apart) land on the
       previous page with the lower dialog still open; 5 ms apart, the second Back is absorbed; from about 30 ms
       apart, each Back closes one dialog.
   - A replace made in a dialog, then a source link out of it. The replace took the dialog entry's mark, so the
     entry the push leaves behind is a plain one: Back from the new page lands on it (the page as the reader left
     it, the month stepped to), and the next Back on the page as it was before the dialog opened. Each Back shows
     a page the reader saw. Marking the entry again would skip it, and land the first Back on the month before.
   - The entry a closed layer left ahead, unmarked by a replace, once the reader has moved off the entry below it
     (a Back, then two Forwards): the router shows it, a copy of the page.
   - Another site's page right after a stale entry: the reader followed a link to it with a dialog open, came
     back from the back/forward cache, and closed the dialog. The Navigation API counts only this origin's
     entries, so the stale entry reads as the end of history: Forward onto it from the page steps back again
     (step 6), and the other site's page is reached through the history menu.

The logic lives in `dialog/dialogHistory.ts`: `createDialogHistory() → { arm(), release(), noteLocation(key),
attach({ onBack, hasDialogs, topBusy }) }`, where `attach` returns its detach. The module adds its listeners as it
loads: `popstate` (step 2), and the reader's input (step 1), which is the document's. `attach` points the
`popstate` listener at the provider's history, and its detach points it away. The provider makes the history in
its first render (a `<Dialog>` open on mount arms before the provider's effects run) and attaches it from a layout
effect, so StrictMode's rehearsal detaches and attaches again. Between a detach and the next attach, `arm()` pushes
nothing (no entry that nothing would release); the attach catches up. It calls `arm()` and `release()` from `applyLayers`
(where the layer's emptiness is already decided) and `onBack` — its `readerStepBack`, which asks first (§4.2) — from
the handler of step 3, and renders the child of
step 7 (`dialog/DialogHistoryTracker.tsx`) when `backClosesDialogs` is set.

### 4.4 Busy, unchanged

While the top dialog is busy:

- × and Back (header) stay quiet;
- Escape is claimed and ignored;
- the dim does nothing;
- a browser Back is swallowed and re-armed (§4.3 step 3).

Only a dialog's own save holds its question. When the × would put several dialogs away, a busy one among them
keeps no other unsaved one from asking.

## 5. Drafts and the "Unsaved changes" cue (suggestion 4)

- **The slot already says "· draft kept".** `FormAddSlot` takes `draftKept`, and all eight manage add slots pass
  it: Rsu grants, Vest exceptions, Cards, card categories, Accounts, Settings categories, Household members and
  Paycheck profiles. The comp review trigger does the same. Nothing to build here.
- **"Discard draft".** Every one of the eight add forms gets the comp review's "Discard draft" (CompReviewForm.tsx
  `discard`):
  - **Where and when:** a quiet `.button` in the form's foot, after Close. It shows only in add mode, and only
    while the form holds something its slot would call a draft: the same condition the page passes to
    `draftKept`, evaluated while the dialog is open.
  - **What it does:** it resets the form to the page's own empty form, clears its error and its save state's
    error, and puts the caret in the first field (`revealEditor`). This is the reset the page already runs after a
    successful add. The dialog stays open.
  - **No confirm,** as in the comp review: it is an explicit button.
  - **While a save is in flight:** quiet (`inert={busy}`).
- **"Unsaved changes" is already said.** SaveStatus says "Unsaved changes" while a form is dirty, in every form
  dialog that has a SaveStatus. Three form dialogs that can lose input have none: EventDetails, the set-price
  dialog and the allocation targets editor. Each gets a `save-status save-status-dirty` span reading
  "Unsaved changes", beside its Save, shown while its `unsaved` (§4.2) is true. It uses the same markup and look
  as SaveStatus's dirty line.

## 6. What a save says (item 3, suggestions 2 and 3)

### 6.1 The success beat (D37, D38)

When a save succeeds and its page closes the dialog, the dialog says so for a moment before it goes:

1. the Save button fills with `--positive`;
2. its spinner gives way to a check that draws itself;
3. its label reads "Saved" (or the button's own success word);
4. after the `beat` hold the dialog fades out, as every dialog exit does;
5. the page's own landing plays: the caret is on the saved row's Edit from the moment the dialog closes, and the
   row's reveal and flash play once the dialog's copy has gone (§2.2).

- **When it plays.** Only when a page sets its `<Dialog>`'s `open` to false in the commit right after one where
  the dialog was busy. In that commit the page's save resolved and the page let the dialog go. `ExitCopy`, which
  already copies the dialog before that commit's DOM changes (I-1), sees `previous.open && !open` and
  `previous.busy`, and arms the copy with `beat: true`. This is exactly the `useFormDialog` close (`saving` →
  `saved` and `opened` false in one render) and every page that ends a save with `setSaving(false)` and its close
  in one continuation.
- **When it never plays:**
  - a close by the reader (×, Escape, the dim, Back, the question's Discard);
  - a page's close in a later commit, such as Cancel after a refusal;
  - a dialog unmounting (a navigation);
  - a refusal: a dialog that fails stays open;
  - a close that leaves another dialog open (the day dialog's figure, §3.2);
  - provider-owned dialogs, which do not save.

  The lane audits all nineteen dialogs' close paths (batch 3's table). A page that closed its dialog while busy on
  a failed request, or before its request resolved (an optimistic close), would show a "Saved" the server never
  confirmed. If one does, it passes `beat={false}`. The audit result is written into the lane's report.

  A page whose own way out stays live while its save runs (a Cancel or a Keep that is not held) passes `beat` for
  the save's own close only, so a press on it mid-save plays no beat (review A): `beat={closedBySave}` on the
  calendar's event form, `beat={!saving}` on Your figure and on Filing status. The calendar counts its form's
  openings, so `closedBySave` holds only for the form whose save it was: a save that lands after its form was
  cancelled and another opened closes that one without a beat.
- **The copy is the stage (D38).** The beat plays on the exit copy, which is the exit ghost (`snapshot.ts`), never
  on the live dialog. The page, its state and every timing it has today are untouched: the dialog entry is gone
  at once, the page is live at once, and the provider returns the caret at once (§2.2). Only what the reader sees
  lingers.
  - The beat's copy is the dialog as its save began (review B). `ExitCopy` copies the dialog in the commit its
    `busy` turns true. A page that empties or reseeds its form while the save runs (the `useFormDialog` add's
    reset, the tax year box moving on to the next year) still shows the form as the reader submitted it. The copy
    keeps its fields' values (`snapshot.ts`), and takes the live dialog's `--dialog-top` (`placeLike`) when the
    close arms it. A save that ends without a close drops it. A close that plays no beat copies the dialog as it
    closes, as before.
  - In the copy, the beat's button is the first `.busy-button[aria-busy="true"]` inside `.dialog-body`. That is the
    button whose save ran: the copy was taken as it began, so its spinner is there.
  - With no such button, the exit is the plain fade.
- **The morph (suggestion 2).** On the copy's button:
  - the spinner stops turning and shrinks and fades out (`--t-fast`);
  - a check (an inline SVG path) draws in its place by `stroke-dashoffset` (`--t-glide`);
  - the background crossfades to `--positive` and the text to white (`--t-fast`);
  - the label's text becomes the button's `data-success-label` (default "Saved").

  The button keeps its width: the copy's inline min/max width from BusyButton's lock is kept.
- **Hold, then fade.** After `MOTION_MS.beat` the copy takes `is-leaving` and fades out as today (`--t-fast`).
  - Its backdrop fades with it.
  - The fallback timer becomes `beat + fast + 50` for a beat copy.
- **`dialogShown` covers the copy; `dialogOpen` does not (review C).** The provider API has two flags.
  - `dialogOpen` is true while a dialog is open, and only then. What moves the caret waits for it
    (`useAfterDialog`, the held landings' focus), so the caret lands once, in the commit that closes the layer
    (§2.2). The command palette's Ctrl+K reads it too, so it opens over a fading copy.
  - `dialogShown` is true while a dialog is open **or its exit copy is still on screen**. Only what the reader sees
    waits for it: a held row's reveal and flash (`useRecordFeedback`, `useAfterDialogShown`, the four inline
    copies, the price dialog's flash). So the row's flash plays after the dialog has gone, visible rather than
    under the scrim. Every exit holds them for its fade (`--t-fast`, 120ms); a beat holds them for about 0.6s.
- **Skipping the beat.** During the beat the copy's layer takes pointer events (`.is-leaving` is otherwise
  `pointer-events: none`):
  - a press anywhere ends the beat and starts the fade; the press does not reach the page under it;
  - Escape ends it too: the provider's keydown claims it with `preventDefault`, so it does not also close the
    dock, or the Calendar's popover under the copy, whose listener skips a claimed key (review nit 2);
  - a navigation to another page ends it: a Back or Forward (`popstate`), or a router push or replace that
    changes the path (a companion link, the palette), which fires no `popstate`. A search change on the same page
    (a ‹ › month step) does not. The router commits a location in a transition, after the close that armed the
    beat: a save that navigated away (none does) would see its beat cut short as the new page commits.
- **Reduced motion.** Nothing moves:
  - the copy is still shown for the hold, with the check drawn, the fill green and the word;
  - then it is removed without a fade.

  The exit ghost itself is otherwise gated off under reduced motion, as today. Only a beat copy is shown then.
- **Words.**
  - `BusyButton` gains `successLabel?: string`, rendered as `data-success-label`. Default "Saved".
  - TaxYearMenu's Create passes "Created", and its Delete passes "Deleted". Any other dialog button whose action
    is not a save is found by the audit above and named.
- **Accessibility.**
  - The copy is `aria-hidden`.
  - Screen readers already hear the save: SaveStatus's live "Saved" and the toast or landing a page announces.
  - Nothing new is announced, so nothing is announced twice.

### 6.2 Forms that stay open (D39)

Vest exceptions (`stayOpenAfterAdd`) and the budget editor stay open after a save. Their Save button itself shows
the beat, then returns to its resting look:

- `SaveButton` derives `success` when its state goes `saving` → `saved`. It holds it for `MOTION_MS.beat`, then lets
  go: the state's own `saved` lasts 2.5s, and the button reverts sooner.
- `BusyButton` takes `success?: boolean` and renders the same look as the copy's button: class `is-success`, the
  check SVG and the success label.
- While `success`, the button is quiet (`aria-disabled`), as SaveButton already is when `saved`.
- The SaveStatus beside it says "Saved ✓" as today.

### 6.3 A refusal (D40; suggestion 3)

- **The refusal slides in.** A dialog's refusal appears with one short entrance: fade in, rising 4px, over
  `--t-fast`. This covers the `.error-banner`, the `.save-status-error` and the `[role="alert"]` refusals in a
  form's foot or above it. It plays when the element mounts. The foot grows, and the dialog glides with it (§1.4).
  A second refusal that replaces the text of a mounted banner does not replay it.
- **The field at fault pulses once.** Many refusals already put the caret in the field they are about:
  - RsuGrantsPanel's `feedback.reveal('#grant-…')`;
  - CompReviewForm's `revealEditor(form, '#' + problem.field)`;
  - AddEventForm's `revealEditor`;
  - the others the lane finds.

  Those calls change to a new helper, `refuseField(form, selector)` in `reveal.ts`. It does what `revealEditor`
  does and marks the field `data-refused` for `MOTION_MS.flash`. feedback.css draws one red ring that swells and
  fades (`box-shadow: 0 0 0 0 → 3px → 0` in `--negative`). A refusal that names no field moves nothing, as today.
- **No shake, no colour change of the whole form, no new words.** Refusals keep their text.
- **Reduced motion:** the caret still lands, and there is no ring.

## 7. The close buttons (item 5, suggestion 6)

### 7.1 The look (D41)

Icon-only closes, which are the × buttons:

- **At rest:** neutral, but at full ink. `color: var(--text)`, the existing hairline border.
- **On hover, and on keyboard focus (`:focus-visible`):** filled red. Background and border `var(--negative)`,
  the × white. The focus ring (2px accent outline) still draws around it.
- **Pressed:** a slightly darker red (`filter: brightness(0.9)`).
- **Quiet** (busy, `aria-disabled`): the house quiet look, and never red.
- **Contrast:** white on `--negative` is 3.8:1 in dark and 5.1:1 in light. Both meet the 3:1 bar for a
  non-text glyph.

Why red only on hover or focus: a red outline at rest is `.danger-button`'s look, the app's "yes, delete". A
close is not a destructive act. The Windows title bar's × is the convention followed here.

Which buttons:

| Button | Where | Gets the look |
|---|---|---|
| The dialog header's × | DetailPanelProvider | yes (`dialog-close`) |
| The dock's × | DetailPanelProvider | yes (`detail-panel-close`) |
| The standalone assistant's × | AssistantDrawer | yes |
| A toast's × | ToastProvider | yes |
| The reward-condition popover's × | RewardCondition | yes |
| The dialog's Back ‹, the explain ‹ › | DetailPanelProvider, ChartCard | no (they navigate) |
| A bracket row's × | BracketsEditor | no (it removes a row) |
| A sandbox pin chip's × | SandboxPanel | no (it unpins) |
| Text "Close", "Close ×", "Close editor", "Close expanded chart", "✕ Back to matrix" | various | no: text buttons stay neutral |

### 7.2 Tooltip and phone size (suggestion 6)

- **The tooltip names Escape.** Where Escape does the same as the × (the dialog header's ×, the dock's ×, the
  reward-condition popover's ×):
  - the `title` becomes `"{name} · Esc"`, for example "Close · Esc" or "Close details · Esc";
  - the button gains `aria-keyshortcuts="Escape"`.

  The accessible name (`aria-label`) is unchanged.

  This holds only while Escape does what the × does. While a dialog sits below the top one, Escape steps
  back to it (§4.3), but the dialog header's × still puts the whole layer away. Then the × names no key:
  its `title` is the bare name ("Close details") and it has no `aria-keyshortcuts`. Once the dialog below
  is on top again, both come back. The dock's × follows the same rule: it names Escape only while one level
  is open. With evidence stacked over the conversation, Escape steps back one level while the × closes the
  whole dock, so the × keeps its plain title then.
- **Finger-sized on phones.** At ≤ 640px, and on `(pointer: coarse)`, the dialog header's icon buttons (×, Back,
  ‹ ›) grow from 28px to 40px, with their glyphs at 18px. The dock's × follows on `(pointer: coarse)`.

## 8. Orientation (suggestions 7 and 8)

### 8.1 The colour dot (D42)

An explain dialog's title opens with a small dot in the colour the chart draws the element in.

- **The data.** `ChartSelection` gains `color?: string`. It is a plain CSS colour and carries no meaning: it is
  never computed with, never exported (CSV, image), never put in a URL, and never sent to the assistant.
  `explainSelection` drops it, as it drops `explain`.
- **Where it comes from.** It is the colour ECharts drew, never the option's colour: the option holds the dark
  theme's hex, and EChart swaps it under the light theme.
  - **A click on a generic card:** the card's own selection is the element clicked, so it takes the click params'
    `color`. The params' `borderColor` is used instead when that colour is not a plain colour, is transparent (net
    worth's loss bars are `color: 'transparent'` with the hue in `borderColor`), or is the chart's surface colour —
    a hollow marker (ESPP's sold lots are filled with the surface and drawn by their border). The surface is the
    `surface` token of either theme: EChart swaps the dark one for the light one, so a hollow fill is drawn in the
    surface of whichever theme is on.
  - **‹ ›, Show details:** for a pin the card placed itself, the same params ECharts gives a click, read from the
    chart instance at the pin's `seriesIndex` and `dataIndex`. This is wrapped against a model that is not ready
    yet (the instance can be mid-rebuild after a theme change): any failure means no dot.
  - **A page's adapter, or a selection the page sets** (an aside row, a deep link such as `?month=`): a dot only
    when the selection carries `color` itself. There is no read-back: `ChartSelection` holds no series or data
    index to read at. And the page decides what its selection is: a month opened from one segment of a stacked
    chart is not that segment's colour.
    - The adapters whose selection IS the element clicked take its colour from the click
      (`withColorOf(selection, params)`, charts/selection.ts): the Allocation donut's slice and the holdings heat
      treemap's tile.
    - Their aside rows and Table rows have no click to read, so they carry none.
  - **Accepted:** `#rgb`, `#rrggbb`, `#rrggbbaa` (alpha trimmed, as tooltip.ts's `swatch` does), `rgb(…)`,
    `rgba(…)` and `hsl(…)`.
  - **Rejected:** gradients, patterns, `transparent` and anything else. These mean no dot.
- **No dot:**
  - a sankey link (its colour exists only while ECharts draws it);
  - a Table-twin row (no series or point);
  - a page adapter's or a page-set selection that carries no `color` (above);
  - the metric inspector and the evidence dialogs.
- **Rendering.** `DetailPanelRequest` gains `accent?: string`. The provider renders it inside the title as
  `<span class="dialog-title-dot" aria-hidden="true" style="--dot: …">` before the text:
  - an 8px circle, vertically centred on the title's first line;
  - a 1px ring in `var(--border)` that keeps a light colour visible on the light surface.

  The accessible name is unchanged. Copies keep it (inline style survives `snapshot.ts`).
- **Theme switch with the dialog open:** the dot keeps the colour of the theme it was opened in, until the next
  selection.

### 8.2 The guide's follow-along panel stays live above the dim (D43, replaces D19)

When the reader follows a Guide task, its instructions panel (`GuideCompanion`) stays visible, undimmed, scrollable
and clickable while a dialog is open. The reader can read step 3 while filling in the dialog that step 2 opened.

- **Not inert.** Today `inert` goes on `.detail-layout-content`, the whole app, companion included. A descendant
  cannot undo an ancestor's `inert`.
  - **The change:** when a live companion is registered, `applyLayers` puts `inert` on its siblings along the path
    from the companion up to `.detail-layout-content`, and not on the path itself. This is the "inert others"
    pattern: in practice the sidebar, `<main>`, the palette root and the assistant launcher, as the companion's
    siblings in `.layout`.
  - The provider records exactly which elements it made inert and removes exactly those.
  - With no live companion, `inert` goes on `.detail-layout-content`, as today.
- **Registration.** A small context from the provider, `useDialogCompanion(ref)` (`dialog/companion.ts`). The
  companion registers its `<aside>` in a layout effect and unregisters on unmount. Registering or unregistering
  re-applies the layers. Only the unpaused companion registers: a paused one (the dock open) stays a page element
  under the dim.
- **Above the dim.** While a dialog is open, the live companion has `z-index: 18`. That is above the dialog layer
  (17), below the reward popover (19), the palette (20), confirms (25) and toasts (30). No ancestor of the
  companion creates a stacking context (`.layout` and `.detail-layout-content` have none), so its z-index competes
  in the root context with the layer's. The lane confirms this in Edge.
- **The dialog keeps clear of it.** While a live companion is shown, guideCompanion.css sets the band variables
  of §1.3 on `.dialog-layer`:
  - above 1250px: `--dialog-band-right: 370px` (the companion's column);
  - at ≤ 1250px: `--dialog-band-bottom: 37dvh` (its bottom sheet).

  The dialog then centers in the rest of the window, the scrim still covers everything, and the companion stands
  over the scrim in its band. On the sheet (≤ 640px) the sheet ends above the companion.
- **Keyboard.**
  - **Tab:** the dialog's Tab loop is unchanged. The trap already leaves alone a caret that rests in a live
    surface outside the dialog. After a click in the companion, Tab moves through the companion and then into
    the dialog (the page between them is inert).
  - **Escape:** the companion's own Escape handler closes the guide session when the caret is in the companion,
    as today. It stops propagation, so the dialog stays.
  - **Screen readers:** a screen reader may treat the companion as outside the modal (`aria-modal`). Its
    instructions were readable before the dialog opened, and the Guide page has them all.
- **Links in the companion** can be followed while a dialog is open. This is the one new way to leave a page with a
  dialog open.
  - **They close the dialogs first,** at the reader's word, exactly as the dialog's × does (the provider's
    `closeDialogsForReader`). The task link ("Open {destination} →"), "Back to this task in the Guide →" and "Open
    the Guide" all ask "Discard your changes?" when a dialog would lose typed input (§4.2). Once the layer has
    closed, the link is followed as its `<Link>` follows it, so an address already shown is replaced, not pushed
    again. Keep editing follows nothing, and a busy dialog holds the link, as it holds its ×. A click that opens a
    new tab or window is the link's own. Why: followed at once, a link to another page took an edit's typed input
    away with the page, and one to another section of the same page left the form open over a hidden section, with
    no visible element for its caret to return to.
  - An add form's draft goes with the page, as with any navigation: an add asks nothing (§4.2, "draft kept").
- **Batch 3's test** "keeps its task in view under a dialog — dimmed with it (D19)" is replaced by one that pins
  the new behaviour:
  - the companion is not inert while a dialog is open;
  - `<main>` is inert;
  - the companion's z-index class is set.

## 9. Motion on the page (item 4)

### 9.1 Rows grow in and collapse out (D46)

A manage list's row arrives by growing into place and leaves by collapsing, and the rows below glide instead of
jumping. Undo grows a deleted row back.

- **`rowMotion.ts`** (`src/components/feedback/`):
  - `collapseOut(row)`: the row's content is clipped from the bottom up (`clip-path: inset(0 0 0 0)` →
    `inset(0 0 100% 0)`) while its following siblings move up by the row's height (`translate`). Both run over
    `--t-glide`, `EASE_OUT`, with `fill: 'forwards'` (holding until the row really leaves).
  - The row leaves the DOM when the list reloads, any time later. A MutationObserver on the row's parent sees it.
    In that microtask, after React's commit and before paint, it cancels the siblings' animations: their natural
    position is now where they were drawn, so nothing jumps.
  - If the request fails, the row stays: `restore` reverses both animations.
  - `growIn(row)`: the mirror. The row is revealed top-down (`inset(0 0 100% 0)` → `inset(0)`) while its
    following siblings come down from `translate(0, -height)`. There is no fill.
  - `armGrowIn(selector)`: a page calls it as it saves an add. It returns at once. It watches the document for the
    row to appear:
    - with no dialog layer on screen, it runs `growIn` in the microtask the row appears in;
    - while a dialog or its exit copy is still on screen, the new row was inserted under the dim. It is held
      collapsed (the same clip and sibling offset, `fill: 'forwards'`, paused) until no `.dialog-layer` remains,
      then released into `growIn`. That moment is the same as the held landing's (§6.1), so the row unrolls as its
      flash starts.
  - Gives up after 5s with no row, and disconnects its observer.
- **Callers.**
  - `useDeleteWithUndo`: `data-leaving` plus `collapseOut`. On a refused delete: restore. On Undo:
    `armGrowIn` for the restored row, then the existing reveal, flash and focus.
  - `useRecordFeedback.saved(…)`: `armGrowIn` when the saved id is not among the rows it recorded (an add).
  - The four inline landings (CardsPanel, CategoriesPanel, AccountsCard, CategoriesCard): `armGrowIn` on an add.
  - The Espp page's own `data-leaving` path: `collapseOut` the same way.
- **The tables have to allow it.**
  - A collapsed border is painted by the table, not the row, so a moved row leaves its hairline behind
    (reorder.css's note).
  - Every manage table that moves rows uses `border-collapse: separate; border-spacing: 0` with one bottom border
    per cell. That is the look `table.reorder-table` and `.table-scroll > table` already have at rest.
  - That means `.comp-scroll .data-table` (grants, exceptions, reviews) and `.paycheck-scroll .data-table`
    (profiles).
  - The lane compares each one before and after in screenshots at 1440px, in both themes. The resting look must
    not change.
- **Rows that come in twos.** The comp reviews list can show a review's `tr.comp-review-detail` under it. A
  review row that leaves takes its open detail row with it (both clip; the siblings below move up by both
  heights). One that arrives arrives closed.
- **Never during a drag.** `useReorder` writes its own transforms on reorder rows. Row motion runs only for
  adds, deletes and restores, never during a drag. A row animation still running when a drag starts is cancelled
  first.
- **Reduced motion, or no `element.animate`:** rows appear and vanish at once, as today.

### 9.2 Section tabs come from the side (D47)

A section switch (`LocalSectionPanel`) already fades the arriving view in over `--t-xfade`, rising 6px (`translate`,
`fill: 'backwards'`). It now arrives from the side of the tab that was chosen:

- 12px from the right when the new tab is to the right of the old one;
- 12px from the left otherwise;
- with the same fade and duration.

The arrival render still does not animate. A Back between sections (POP) uses the same rule: the direction comes
from the two sections' order in the tab list.

## 10. Guide copy

The guide says what the dialogs now do. reference.tsx, "Back out" (`keys-escape`):

- "A click outside closes a dialog that shows details, but never a form." becomes "A click outside closes a dialog
  too. A form you changed asks before it throws your changes away."
- Add: "Back closes the dialog on top and stays on the page."
- "Closing a form opened from a + New button keeps what you typed; the button then says draft kept." stays. Then
  add: "Discard draft, in the form, throws a kept draft away."

The `guideContent.test.ts` fences and every other guide line that mentions closing a form are checked and kept true
(grep "outside", "draft", "Escape").

## 11. Invariants and tests

- **Writes:** no request changes. The lanes' diffs touch no `src/api/` file and no payload builder.
- **jsdom:** no `element.animate`, no layout, no `inert`. Every new effect must:
  - fall back to the instant behaviour there, so existing tests keep passing unchanged unless this spec changes
    the behaviour they pin;
  - have unit tests that stub `animate`, `ResizeObserver` and `getBoundingClientRect` for its own logic.
- **Tests that change on purpose** (each names the decision):
  - forms closing from the dim (D33);
  - the question on an unsaved close (D35);
  - Back (D36);
  - the companion (D43);
  - the × title (D41).
- **New unit tests:**
  - geometry: center, hold, slide-up, settle window, resize;
  - wheelThrough: normalization, ctrl skip, smooth target;
  - dialogHistory: arm, consume, carry-down, stale skip, re-arm, busy;
  - the question: Discard, Keep editing, Escape, a press on the dim;
  - successBeat: the copy's button found, the label, the hold and skip, reduce;
  - SaveButton success;
  - `refuseField`;
  - stepMotion: direction, no queue;
  - the colour capture and accept-list;
  - companion inert-others: set, restore, re-register;
  - rowMotion: collapse, cancel on removal, restore, grow-in held until the layer goes;
  - the section direction.
- **Motion tokens:** `motion.test.ts` pins `glide` and `beat` in all three places.
- **Gates** (the controller, after integration):
  - the full vitest suite (`--maxWorkers=2`);
  - `tsc -p tsconfig.app.json --noEmit` and `-p tsconfig.node.json --noEmit`;
  - eslint at the baseline, 0 errors and 26 warnings;
  - `npm run build`;
  - the leak scan.

## 12. Lanes, verification and shipping

### 12.1 Lanes

Six lanes, each in its own worktree from `feat/dialog-polish` (after the tokens commit), each with an Opus
implementer. Four of them touch `DetailPanelProvider.tsx`. Each keeps its logic in its own new module and its
provider edits to the regions named below, so integration by cherry-pick stays a matter of adjacent hunks.

| Lane | Branch suffix | Scope | Provider regions |
|---|---|---|---|
| G: frame | `-frame` | §1 (placement, band box, glide, shadows); §2 (wheel through, return into view); §7 (× look, tooltip, phone size, every icon close); §8.1's title dot rendering (`accent` → `.dialog-title-dot`) | the section render (`--dialog-top`, `.dialog-content` wrapper, body ref), the backdrop's `onWheel`, the header × and dock × render, the title render, the focus-return effect |
| C: closing | `-closing` | §4.1, §4.2, §4.3, §4.4; `unsaved` on `<Dialog>`, the request and `useFormDialog`; `closeOnBackdrop` call sites; §10 guide copy | `closeFromBackdrop`, `close`/`stepDialogBack`/the Escape branch (the question), `applyLayers` (arm/release), the popstate wiring and the `idx` tracker |
| F: copies | `-copies` | §6.1, §6.2, §6.3; §3.2 stacked slide; `BusyButton`/`SaveButton` success; `refuseField` and its call sites | `armExitCopy`/`beginDialogExit`/the ghost state and render, `dialogOpen`, `open()`/`back()`/`close(id)` copies for the slide, `data-enter`, the Escape branch's beat skip |
| E: explain & guide | `-explain` | §3.1 stepping; §8.1 colour capture (ChartCard, selection, EChart params, explainSelection); §8.2 companion | `applyLayers` (inert others), the companion context provider |
| P: page motion | `-rows` | §9.1, §9.2, §3.3 disclosure check | none |
| D: drafts | `-drafts` | §5 (Discard draft ×8, the three cues) | none |

Shared files and who owns them:

| File | Owner | Other lanes |
|---|---|---|
| `dialog.css` | G | F appends a block for copies, the beat and the stacked slide; E appends `.dialog-title-dot` only if G has not (G owns it) |
| `feedback.css` | F | P appends its `data-leaving` changes |
| `Dialog.tsx` | C (`unsaved`) | F (ExitCopy's `busy`, `beat`) |
| `useFormDialog.ts` | C | — |
| Page files | — | several lanes touch the same page in different regions: D (feet), C (`<Dialog>` props), P (landings), F (refusal reveals) |

### 12.2 Verification before the merge

- **Per lane:** its own tests, plus the directories it touched, with `--maxWorkers=1`. tsc. eslint on its files.
- **Per lane review:** an Opus reviewer reads the lane's diff against this spec, before integration.
- **Integration:**
  - cherry-pick in the order G, C, F, E, P, D onto `feat/dialog-polish`;
  - the full gates after the last pick, and after any conflict resolution;
  - a final whole-branch review.
- **In Edge, on production data, read-only.** Batch 3's harness: the token, the tunnel, vite 5301 (main) and 5302
  (branch) with a GET-only proxy, and scripts that abort any non-GET. Main against branch, before the merge, for:
  - centering, hold and glide (an explain dialog stepped through a short and a tall selection; a form whose
    refusal grows it);
  - the wheel over the dim, at 1440 and 1920; the phone sheet at 390;
  - the outside click: untouched, add (draft kept), an edit with changes (the question, both answers, Escape, a
    press on the dim while it asks);
  - Back: plain; stacked; unsaved; after Paycheck's Apply (the §10.8 case); a URL written while open (Spending's
    ‹ ›), checking the address bar after;
  - the success beat on a manage add and an edit. The save's request is answered in the browser
    (`route.fulfill` with the shape the server returns), so it never leaves the machine;
  - the refusal entrance and the field's pulse: a client-side refusal, plus a save answered in the browser with
    a 422;
  - the × look in both themes; the colour dot on a pie, a bar, a line and a loss bar; none on a sankey link;
  - the guide companion over a dialog at 1440 and 1100;
  - delete and Undo row motion (local dev database only);
  - section tab direction; reduced motion (Edge's emulation): every effect instant and every state still shown.
- **What production cannot test.** Saves, deletes and Undo are writes, and production is read-only. A save's
  success beat is checked with its request answered in the browser. A row's grow-in, a delete's collapse and
  Undo need the list to really change, so they are checked against the local backend and its dev database:
  - the controller's own throwaway records, created and deleted there;
  - never production;
  - no figure from that database is reported as the user's.

  The real-data pass covers everything that only reads.

### 12.3 Shipping

Authorized: "ship when verified just like last time". Batch 3's runbook, unchanged:

1. pre-dump plus `backup_db.sh`;
2. `merge --no-ff`, the leak scan and the build, then push;
3. the host rebuild in the background, its checks (RestartCount, alembic head, `no-cache`, the bundle hash, health,
   memory);
4. the post-dump diff (only `backup_status`/`backup_runs` and the `\restrict` tokens may differ);
5. the deployed smoke through the tunnel.

No migration: alembic stays at `f12026120701`.

## 13. Decisions

- **D27.** Center on open, then hold the top: growth goes downward and slides up only to stay on screen; a resize
  re-centers. Replaces D3.
- **D28.** The settle window: for `MOTION_MS.fast` after a dialog reaches the top, size changes re-center it, so
  content a `<Dialog>` renders a commit late still centers.
- **D29.** Dialogs are placed in the layer's content box, sized in `%`. Band variables keep a side or bottom band
  free (for the guide companion); the scrim still covers the window.
- **D30.** Every height change glides (`--t-glide`), measured on a `.dialog-content` wrapper so the glide never
  feeds its own observer. Position moves by `--dialog-top` plus a transform FLIP with no fill.
- **D31.** The page under a dialog: the lock stays (keyboard and touch cannot scroll it). A wheel over the dim
  scrolls the page by script. Replaces D7's "the page holds still"; the gutter rule stands.
- **D32.** Return focus brings its target into view (`block: 'nearest'`).
- **D33.** A press and release on the dim close any dialog one level, forms included. Busy ignores it. Replaces
  D6.
- **D34.** What a close would lose is the page's word (`unsaved`), never inferred from DOM events, and agrees with
  "Unsaved changes" and "draft kept".
- **D35.** The reader's closes (×, Escape, the dim, Back) of an unsaved dialog ask "Discard your changes?"
  (Discard / Keep editing), anchored on the ×. The form's own Cancel and Close never ask. Keep editing returns
  the caret to the field being typed in: the last place it stood in the dialog's body (§4.2).
- **D36.** Back closes the top dialog. The open layer owns one history entry with the page's URL, marked with a
  token per page load. Pops on it are the provider's and are never seen by the router: `dialogHistory.ts` adds its
  one `popstate` listener as it loads, before the router's (Chromium runs `window`'s listeners in the order they
  were added, whatever their phase), and ends them with `stopImmediatePropagation`. The entry is consumed when the
  layer empties, the URL and the router's state are carried down on every swallowed pop (a state-only replace
  included), and stale entries are skipped in the direction of travel, with the router's location written into
  them first; a Forward onto one at the end of history steps back to the page. A layer still open after a
  swallowed pop steps forward onto its entry and never pushes a second one. A push needs the reader's click or
  keypress since the last Back or Forward, on an activated page: otherwise Chromium's history manipulation
  intervention would let Back skip the app. A dialog that opens on a cold load, or after a Back with no new
  press, has no entry. The app opts in (`backClosesDialogs` on its provider), and no entry exists outside a
  `BrowserRouter` (the router-key latch). A Back while a question is open closes nothing. The entry a closed
  layer left ahead is skipped on Forward by its `idx` and router key even when a replace took its mark; the
  entry is never marked again at the replace, which would cost a source link's Back the month the reader
  stepped to.
- **D37.** The success beat plays only when a page closes its dialog in the commit after it was busy: the save
  resolved and the page let it go. The reader's closes, later closes, unmounts, refusals and returns to a dialog
  below never beat.
- **D38.** The beat plays on the exit copy, so the page's logic and timing are untouched. `dialogShown` covers the
  copy, so a held row's reveal and flash play after it; the caret, on `dialogOpen`, lands once as the dialog
  closes. A press, Escape or a navigation to another page cuts it short (a same-page search change does not).
  Under reduced motion the still copy shows the word for the hold.
- **D39.** Forms that stay open show the beat on their Save button (`SaveButton` `success`), for `beat`.
- **D40.** A refusal slides in. The field a page already points the caret at pulses once (`refuseField`). No
  shake, no new words.
- **D41.** Icon-only closes: full ink at rest, red fill with a white × on hover and keyboard focus, never red while
  quiet. Text closes stay neutral. Their tooltips name Escape where it does the same. On phones and coarse
  pointers they are 40px.
- **D42.** The colour dot is the colour ECharts drew, from the click's params or the same params read back. Only
  plain colours are accepted, otherwise there is no dot; a fill in the chart's surface colour (a hollow marker)
  gives way to its border. A page's adapter or a page-set selection gets a dot only when it carries `color` (the
  Allocation slice and the heat treemap tile take it from the click); nothing reads it back for them. It never
  reaches the assistant, an export or a URL.
- **D43.** The guide companion stays live above the dim: `inert` goes on its siblings, it stands at z 18, and the
  dialogs center in the rest of the window. Replaces D19.
- **D44.** Stepping cross-fades a copy of the outgoing content against the incoming, 12px in the direction of
  travel, with no queue. Numbers never count.
- **D45.** Stacked dialogs slide: push from the right, pop from the left, with a copy of the outgoing dialog.
- **D46.** Rows grow in and collapse out, and the rows below glide. A row added under a dialog is held collapsed
  until the dim lifts. Tables that move rows use separate borders with zero spacing (the same look at rest).
- **D47.** A section switch arrives from the side of the chosen tab.
- **D48.** New tokens: `glide` 180ms, `beat` 480ms.
