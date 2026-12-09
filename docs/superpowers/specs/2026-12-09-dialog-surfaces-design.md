# Dialog surfaces: forms and chart details in centered dialogs (2026-12-09)

Batch 3 of the input pages redesign: batch 1 was 1–2 (`2026-12-08-input-pages-redesign-design.md`); batch 2 was
`2026-12-08-manage-tabs-redesign-design.md`, deployed as 066b4c1d.

## Ask

The user's words (2026-12-09):

> "can we adjust the design language such that whenever a user clicks on a "+ New ..." button to create a new
> entry anywhere on the dashboard, the form shows up as a modal/popup element overlaying the page (and dimming
> the page) instead of appearing in-line to the section of the page? … long forms result in the need to scroll,
> and it bumps elements further down on the page when the form is expanded"

They chose "option A", a centered dialog, and set its scope:

> "Address (1) all instances of a "+ New ..." button, (2) all instances of a button that results in expanding a
> hidden form, such as the "record a comp review" button", and (3) any other instances you find across the
> dashboard where a hidden form is revealed in-line that would be better served as a centered modal popup -
> these could be in elements already ported to this updated design language, or may not be ported over yet."

On chart details:

> "when a user clicks on an element in one of the sankey graphs, a sidebar pops up with just the value. What if
> we open a centered modal that displays the value and also briefly explains what the section represents …"

> "there is already a popup modal option, but I just find it really lacking in content and poor in design and
> space management."

> "no, dock just for the assistant — chart details go centered"

Standing rules:
- **Cosmetic only.** "ensure nothing breaks the dashboard data or logic but rather changes are cosmetic only"
  and "don't compromise on the actual underlying data itself".
- **Parallelize** the implementation.
- **The user defers to my recommendations** and will not review this document. Every decision is therefore
  recorded here as **D1…Dn**, so the final report can list them.

> **Amended.** An independent review (2026-12-09) found gaps that §10 settles. **Where §10 differs from an
> earlier section, §10 wins.** Every lane reads §10 before its own rows.

**Sources.** Two read-only inventories of main at 066b4c1d (2026-12-09):
- every hidden or on-demand form;
- every informational surface (side panel, drawers, popovers, tooltips).

Their facts are restated below with `file:line` citations.

## 1. The surface grammar (D1)

Each surface does one job:

| Surface | Job | Examples |
|---|---|---|
| **Hover tooltip / InfoHint bubble** | Glance: a figure or a sentence while pointing. | ECharts tooltips, ⓘ bubbles. Unchanged. |
| **Anchored popover** | A small menu or quick look tied to one control. | Overview Customize, month actions, chart Export, the reward-condition popover, the calendar chip's event popover, confirm questions. Unchanged. |
| **Centered dialog** (new) | Attention: a form to fill in, or an element to understand. | Every add/edit record form in scope (§4). Every chart selection, metric receipt, holding, assistant evidence and calendar day (§5). |
| **Dock** | Work beside the page. | The AI assistant **only** (D2). |

**D2.** The detail panel's `overlay` and `expanded` ("Reading mode") layouts serve only the assistant. Every
other request renders as a centered dialog. The assistant keeps the dock and its own mode control: dock, the
overlay fallback when the window is too narrow to dock, and reading mode. Nothing about the assistant
changes, apart from what a dialog opened from it does (§3.6).

## 2. The dialog frame (`src/components/dialog/`)

### 2.1 Anatomy

```
.dialog-layer   position: fixed; inset: 0; z-index: 17          (portaled to <body>)
  .dialog-backdrop   inset: 0; background: var(--scrim, #0007)  (dims the page)
  section.dialog.dialog-{s|m|l}   role="dialog" aria-modal="true" aria-labelledby={title id} tabIndex=-1
    header.dialog-header     [Back?] [h2 title / p subtitle] [actions?] [× Close]
    div.dialog-body          the content; the only part that scrolls
```

- **Placement (D3).** Centered horizontally and anchored near the top: `margin-top: max(1rem, 6vh)`. It is not
  centered vertically: a dialog whose content grows (a validation error, a disclosure opening) grows downward
  and never jumps.
- **Height.** `max-height: calc(100dvh - 2 * max(1rem, 6vh))`. The header never scrolls away; the body
  scrolls (`overflow: auto; overscroll-behavior: contain`).
- **Sizes (D4).** Width is `min(W, 100vw - 2rem)`, where W is:

  | Size | W | Grammar columns (11rem) | Used for |
  |---|---|---|---|
  | `s` | 30rem | 2 | one or two fields |
  | `m` | 42rem | 3 | the default: explain dialogs, mid-size forms |
  | `l` | 60rem | 4 | long forms, and records with a chart and tables |

- **Narrow windows (D5).** At `max-width: 640px` the dialog becomes a sheet: `inset: 0`, width `100vw`, height
  `100dvh`, no radius, no top margin.
- **The foot.** Inside `.dialog-body`, a form's `.form-inset-foot` and any element with `.dialog-foot` are
  `position: sticky; bottom: 0`. They take the dialog's surface background and a top hairline, so Save and its
  status are always on screen however long the form.
- **Surfaces and type.** The dialog's surface is `var(--surface)`, with a `1px solid var(--border)` edge,
  radius 12px and `var(--shadow)` ink. The title uses the card-title type; the subtitle uses
  `--text-secondary` and never truncates. Inside a dialog, the batch-1 grammar applies unchanged to a form: groups, the 11rem grid,
  labels over boxes, one box height. A `.form-inset` inside `.dialog-body` loses its own frame (border,
  background, padding, raised shadow), because the dialog is the frame. Its `.form-inset-head` is not rendered:
  the dialog header carries the same title and mode words (§3.3).
- **Motion.** The backdrop fades and the dialog fades in while rising 8px. Both use the app's `--t-fast` and
  the motion grammar's easing, and live in the `prefers-reduced-motion: no-preference` block only. The
  entrance must leave **no lasting transform**: a transformed ancestor would become the containing block of
  the fixed-position bubbles inside. The exit mirrors it, using the provider's existing exit ghost.

### 2.2 Behaviour

| Concern | Rule |
|---|---|
| **Modality** | While any dialog is open, the page (`.detail-layout-content`) **and the dock layer** are `inert`. `aria-modal="true"`. Tab is trapped in the dialog (the provider's existing trap). |
| **Opening focus** | A form dialog focuses its first field, or the field the page names (§3.3). Any other dialog focuses itself (`tabIndex=-1`), as the panel does today. |
| **Return focus** | On close, focus returns to `returnTo` (the trigger, or a landmark the request names), as `DetailPanelProvider` does today (DPP:250-258). A page that moves focus on afterwards (a saved row's Edit) still wins. |
| **Escape** | Goes back one dialog if two are stacked, otherwise closes the top dialog. Never while that entry is `busy`. An event that a control inside already handled (`defaultPrevented`) is left alone, so a native select or a confirm question closes first. |
| **× Close** | In the header, named "Close". Quiet while `busy`, the house way: `aria-disabled`, the press swallowed, never natively disabled. |
| **Backdrop click** | Closes info dialogs. **Ignored by form dialogs (D6).** A stray click must not put a form away mid-entry, even though the draft would be kept. |
| **Scroll lock (D7)** | While any dialog is open, the document scroller is `overflow: hidden`. Its `padding-inline-end` grows by the measured scrollbar width, so nothing behind the scrim moves sideways. It is restored on close. |
| **Stacking** | Dialogs stack: Back in the header ("Back to {previous title}") returns to the one below. Only the top dialog renders; the one below keeps its state (its content is page-owned, §3.2). |
| **Command palette** | Its shortcut does nothing while a dialog is open (D8). The palette lives inside the page subtree, which is inert then. |
| **Layers** | Dock 16, **dialogs 17**, reward-condition popover 19, palette 20, confirm questions 25, toasts 30. These are unchanged except the new 17. A confirm asked from inside a dialog therefore stands over it, and an Undo toast stays clickable over a dialog: the ToastProvider and ConfirmProvider sit outside `DetailPanelProvider` (App.tsx:40-80), so neither is inert. |

## 3. Foundation: one provider, two layers

### 3.1 `DetailPanelProvider` gains a dialog layer

`src/components/details/DetailPanelProvider.tsx` keeps its name and its API (`open`, `update`, `close`, `back`,
`setMode`, `activeId`, `mode`), so every caller keeps working. Requests gain:

```ts
export interface DetailPanelRequest {
  // … every existing field …
  /** 'dialog' (the default) renders centered and modal; 'dock' is the assistant's surface (D2). */
  surface?: 'dialog' | 'dock'
  /** Dialog width (§2.1). Default 'm'. */
  size?: 's' | 'm' | 'l'
  /** Default true. Form dialogs pass false (D6). */
  closeOnBackdrop?: boolean
  /** The entry's own work is in flight: Escape, × and the backdrop hold (§2.2). */
  busy?: boolean
}
```

- **One stack, two layers.** The stack stays one array. The dock shows the top-most `surface: 'dock'` entry;
  the dialog layer shows the top-most dialog entry.
- **Back and Escape.** `back()` and Escape act on the dialog entries when any is open, otherwise on the dock
  entry.
- **`activeId`.** It names the top dialog entry if one is open, otherwise the dock entry. A new
  `dialogOpen: boolean` and `dockId: string | null` join the API for the callers below.
- **Opening the dock closes every dialog entry first.** "Explain selection" and "Explain this number" are
  pressed inside a dialog; they close it, and the assistant opens beside the page (each closed entry's
  `onClose` runs).
- **The mode control, resizer, `--dock-width` and `holdPosition`** apply to the dock entry only. A dialog never
  narrows the page.
- **`GuideCompanion`** (GuideCompanion:31, 40) folds its instructions only while the **dock** is open, never for
  a dialog.
- **The assistant** opens with `surface: 'dock'` (AssistantDrawer:676-687). `AssistantEvidence` keeps the default
  and opens as a dialog over the page and the dock. Its close returns focus to the evidence link in the
  assistant.
- **`useInDialog(): boolean`** is true inside a dialog's body. A `ChartCard` rendered there shows its selection
  inline under the chart, as it already does when expanded or without a panel (ChartCard:193, 200, 326). It
  never stacks a second dialog for its own selection. This also fixes the holding panel's price chart, which
  today pushes an entry that unmounts the panel holding it (inventory note 4).

### 3.2 `<Dialog>`: page-owned content in the dialog layer

The Calendar's portal idiom (CalendarPage:145-163, 821) becomes a shared component. A page renders its own
content, it stays in the page's React tree with its state, refs and context, and its DOM shows in the dialog
body:

```tsx
<Dialog
  id="cards:card-form"          // the provider entry id
  open={shown}
  title="New card" subtitle="…" size="l"
  keepMounted                   // children stay rendered while closed, parked in a hidden holder
  busy={busy}
  closeOnBackdrop={false}
  returnTo={slotRef}            // element or ref; default: the focused element at open
  onClose={() => …}             // the provider closed it (×, Escape, backdrop, Back), not the page
  actions={…}                   // optional header controls
>
  <form …>…</form>
</Dialog>
```

- **The portal target.** `Dialog` owns a stable host `<div>` and `createPortal`s its children into it. While
  open, the provider's entry content mounts that host in `.dialog-body`. While closed:
  - with `keepMounted`, the host is parked in a `hidden` holder that the provider renders under `<body>`. The
    form stays in the document (ids resolve, `closest('[hidden]')` is true) and never unmounts. This is the
    batch-2 contract: "the form never unmounts";
  - without `keepMounted`, the children are not rendered at all.
- **`open` becoming true** calls `provider.open({ id, title, subtitle, size, content: <host mount>, returnTo,
  onClose, closeOnBackdrop, busy, actions })`. Becoming false calls `provider.close(id)`, after which the
  provider returns focus. Prop changes while open go through `provider.update`.
- **`onClose`** runs only when the provider closed the entry itself (×, Escape, backdrop, Back, or a dock
  opening). It does not run when the page set `open` to false.

### 3.3 `useFormDialog`: the batch-2 inset contract, as a dialog

`src/components/feedback/useFormDialog.ts` replaces `useFormInset` for every manage form. `useFormInset`,
`.form-inset-raised` and the `.form-add-row + .form-inset` rule are deleted once no caller remains.

```ts
export interface FormDialogOptions {
  id: string
  formRef: RefObject<HTMLFormElement | null>
  editing: boolean               // a row is in edit: the dialog shows, in edit mode
  initiallyOpen?: boolean        // Paycheck's Apply mount
  busy?: boolean                 // the form's OWN save in flight (saveState.status === 'saving')
  title: string                  // the page's current words: "New card" / "Edit card"
  subtitle?: string              // the mode words the inset head showed
  size?: 's' | 'm' | 'l'
  onCancelEdit?: () => void      // × / Escape during an edit = the page's Cancel
  focusOnOpen?: string           // '#card-name'; default: the form's first field
}
export interface FormDialog {
  shown: boolean                 // opened for adding, or a row in edit
  closable: boolean              // add mode: the foot offers Close
  busy: boolean
  open: () => void               // open for adding, committed (flushSync) before it returns
  close: () => void              // put away; the draft stays; focus returns to the slot
  slotRef: RefObject<HTMLButtonElement | null>
  formRef: RefObject<HTMLFormElement | null>
  dialogProps: DialogProps       // spread onto <Dialog keepMounted …>
}
```

**What stays exactly as batch 2 built it:**
- `FormAddSlot` under the list (D9). It reads "+ New ‹thing›", or "+ New ‹thing› · draft kept" while a draft
  waits.
- `FormInsetClose` in the foot in add mode. Its name stays "Close the {what} form".
- The form's ids and names.
- Every button name.
- The field order.
- The busy hold: Close, ×, Escape quiet.
- The never-unmount rule (`keepMounted`).
- The saved row's reveal, flash and focus (`useRecordFeedback`).

**What changes:**
- **The empty list (D10).** It no longer opens the form by itself. The slot stands under the empty state, and
  the user presses it. The guide's "with none yet, the form is already open" changes with it (§6).
- **The slot.** It is always visible; it no longer hides while its form shows. Focus returns to it on Close.
- **Close and Escape in add mode.** They put the dialog away with the draft kept, then focus the slot.
- **× and Escape in an edit.** They run `onCancelEdit`: the page's existing Cancel, which ends the edit. The
  hook sees `editing` turn false and closes the dialog.
- **Save.** The page's handlers are unchanged. An add's save ends in the page's usual state, and the hook
  closes the dialog once the page reports it done. The cases:
  - Add, where the page resets the form after the save: the dialog closes on success, and the reveal lands on
    the saved row.
  - Edit: the page clears `editingId`, and the dialog closes.
  - A refusal keeps the dialog open with its banner in the foot (`.form-inset-foot .error-banner`, batch 2).
  Pages whose add flow keeps the form open on purpose keep doing so; see Vest exceptions in §4.
- **Reveal and scroll choreography.** The batch-2 code that waited for a section's scroll restore to reveal an
  inline form is deleted: the Paycheck Apply reveal (PaycheckPage:1257-1281) and the Credit cards "+ Add card"
  rAF (CreditCardsPage:75-92). A dialog does not depend on scroll. The **entry points** still land: the tab
  switch, then the dialog, then the named field.
- **Escape during an add.** `useEscapeCancel(formRef, close, …)` inside the hook goes away. The provider's
  Escape is the only Escape. Pages remove their own form-level Escape-cancel when they move to the hook, and
  that Escape keeps its behaviour through `onCancelEdit`.

### 3.4 The explain dialog (charts) (D11)

`SelectionDetail` becomes the explain layout, and `ChartCard`'s `inspect()` opens it with `size: 'm'`. Its body,
top to bottom; each part shows only when it has content:

1. **The figure.** The selection's first value, large, formatted by its unit. Its label is underneath, in
   secondary ink.
2. **The share.** One line, for example "23.5% of Gross pay" or "41.2% of this flow's source". This comes from
   `selection.explain.share`.
3. **About.** `selection.explain.about`, one or two plain sentences on what the element is. When the text
   describes the chart rather than the element, it is headed "About this chart" (`aboutScope: 'chart'`, the
   chart's own hint).
4. **Values.** The rest of `selection.values` and the Scope row, as today's receipt list, every value formatted
   (§3.5).
5. **Flows** (sankey nodes). Two small tables, "Comes from" and "Goes to". Each lists the connected node, the
   amount, and the share of this node's total, largest first. A link shows "From {source}" and "To {target}"
   rows instead.
6. **Notes.** `selection.explain.notes` as a short list, for example Money flow's estimate note.
7. **Calculation.** The existing evidence disclosures, unchanged.
8. **Actions.** The source link, **Explain selection** and **Clear selection**, unchanged.

**Previous and next.** The header carries **‹ ›** controls, named "Previous: {label}" and "Next: {label}"
after the adjacent element. They step through the chart's elements:
- sankey nodes in data order, or links in link order;
- for the generic adapter, the selected series' data points (`dataIndex ± 1`, skipping null values).

The controls are quiet (`aria-disabled`) at either end. ArrowLeft and ArrowRight do the same while focus is on
the dialog itself, not in a field. Each step re-runs the chart's own `inspect` for the neighbour, so the pin
under the chart ("Pinned: {label}") follows it. Custom adapters (B1b's 11 charts) may offer a step function;
without one they show no ‹ ›.

**Data rule (cosmetic only).** Every figure in an explain dialog comes from the chart's own option data, the
same series and links it draws:
- a share is the element's value divided by its whole (the sankey's first-depth total, the source node's
  outflow, or a pie's sum);
- flows are the chart's links.

No request is made, and nothing is recomputed from other data. A share shows one decimal. No figure may
differ from what the tooltip shows for the same element.

### 3.5 Selections carry units and explanations (contract)

`src/types/metrics.ts`:

```ts
export interface SelectionFlow { label: string; value: number; share: number | null }
export interface SelectionExplain {
  about?: string
  aboutScope?: 'element' | 'chart'
  share?: { value: number; of: string }          // 0..1
  flows?: { incoming: SelectionFlow[]; outgoing: SelectionFlow[] }
  notes?: string[]
}
// SelectionBase gains: explain?: SelectionExplain
```

- **`ChartCard` gains `selectionUnit?: string`**, which uses `formatEvidenceValue`'s units: `'USD'`, `'percent'`,
  `'ratio'`, `'count'`. The generic adapter (`selectionFromOption`) puts it on every value it builds.
- **Every chart is formatted.** Each of the 19 generic-adapter cards and the three sankeys passes the unit its
  tooltip already formats with, so no selection prints a raw number again. The cards:
  - OverviewPage:714, PortfolioPage:791, HoldingDetailPanel:261, DividendsPanel:485;
  - SpendingPage:845, the nested donut at SpendingPage:655, NetWorthPage:840, NetWorthPage:870;
  - ProjectionTrendPanel:38, CompositionPanel:183, MarginalPanel:88, SummaryPanel:367, WhatIfPanel:654;
  - CompPage:177, VestingSchedulePanel:250, EsppPriceCard:84;
  - CreditCardsPage:519, CreditCardsPage:536, CardDetail:481.

  A chart whose series mix units (a count beside dollars, a share beside dollars) passes a per-series map:
  `selectionUnit={{ Shares: 'count', default: 'USD' }}`.
- **Helper series are skipped.** A series that does not react to the mouse (`silent: true`, the waterfall's
  invisible "placeholder", waterfall.ts:68-76) never becomes a value row (inventory note 4).
- **Pies.** A pie slice gets `explain.share` against the pie's sum. `explain.about` is the chart's hint, with
  `aboutScope: 'chart'`.
- **Sankeys.** A sankey node gets `explain.share` against the total of the depth-0 nodes, and `explain.flows`
  from the links. A link gets `share` against its source's outflow.
- **Explanation text comes from the chart's builder.** A sankey node datum may carry `kind`, `description` and
  `notes`, and a link may carry `description`. The adapter copies them into `explain`. Each builder writes them
  once, next to the code that computes the node. Where a tooltip already explains a node, the tooltip reads
  the same field: one source, never two copies (§5.1).

### 3.6 What opens where after the foundation

| Today (side panel) | After |
|---|---|
| A chart selection (33 cards, B1) | Explain dialog `m` |
| KPI "About this number" (MetricInspector, B2) | Dialog `m`, with the receipt laid out like an explain dialog (figure, definition, rows, components) |
| Holding details (`portfolio-holding`, B2) | Dialog `l` (§4, Portfolio) |
| Assistant evidence (`assistant-metric:*`) | Dialog `m` over the page and the dock |
| Calendar's event form (`calendar-add`) | Form dialog `m` (§4, Calendar) |
| The assistant | The dock, unchanged (D2) |

## 4. Forms in scope

Every row in the table below moves into a dialog. The inventory's must-keep facts are each lane's acceptance
list.

| # | Page → place · trigger(s) | Today | Dialog | Must keep (beyond §3.3) |
|---|---|---|---|---|
| 1 | Comp → Manage · **+ New grant**; row **Edit**; seed chips "Add {label} — {shares} sh @ {price}" | INSET (RsuGrantsPanel:528-754) | `useFormDialog`, `l`; title "New grant" / "Edit grant" | A seed prefills the form linked to its review, opens the dialog and saves nothing (184-213, pages-income:214). Escape cancels an edit (112). The saved row gets focus (337-338). Delete uses `insetFocusAfter` (363), which now lands on the slot or the neighbouring row. Custom vesting's Cliff % and Step % boxes. |
| 2 | Comp → Manage · **+ New exception** | INSET, add only (VestExceptionsPanel:222-286) | `useFormDialog`, `s`; title "New exception" | After a save the form empties and focus returns to Scheduled date for the next entry (126-130). **The dialog stays open** for that next entry; Close ends it. A missing date reveals its box (112). Undo toast (90-104, 131). |
| 3 | Comp → Manage · **Record a comp review**; row **Edit** | Toggle mounts the form above the table (CompReviewsPanel:393-431; CompReviewForm) | `<Dialog>` (mount on open), `l`; title "Record a comp review" / "Edit {label}" | Only one review form open at a time. The draft lives in the panel and survives closing, and the trigger reads "· draft kept" (259-264, 406). **Discard draft**. Escape, except while saving. Grant rows add and remove with focus (640-657). The live preview. A blocked save focuses `#comp-review-checks`. Save focuses the trigger, clears the draft, reveals the row and shows a toast with batch Undo (322-353). The trigger goes quiet while busy. Opening focuses `#comp-review-label`. The trigger keeps `aria-expanded`, now true while the dialog is open. |
| 4 | Credit cards → Manage · **+ New card**; row **Edit**; header **+ Add card** | INSET (CardsPanel:614-776) | `useFormDialog`, `l` | The header button switches to Manage, then opens the dialog and focuses `#card-name`. With an edit open it only focuses the edit's name (133-134). A save flashes the row (311-328). Deleting the card being edited ends the edit and closes the dialog (371-393; previously it reopened the add form, now the slot shows). |
| 5 | Credit cards → Manage · **+ New category**; row **Edit** | INSET (CategoriesPanel:575-670) | `useFormDialog`, `m` | The saved row flashes. Deleting the category being edited ends the edit (305-310). |
| 6 | Settings → Household · **+ New account**; row **Edit** | INSET (AccountsCard:603-709) | `useFormDialog`, `m`; subtitle "lands at the end of its group" | After a save the row is revealed, flashed and its Edit focused (131-140). Submit reveals the parent select or the checkbox (608-610, 220-258). Delete's focus-after (308-313). `busy` is the form's own save. |
| 7 | Settings → Household · **+ New category**; row **Edit** | INSET (CategoriesCard:415-451) | `useFormDialog`, `s` | After a save: reveal, flash and focus the row (134-143). Delete's focus-after (285-290). |
| 8 | Settings → Household · **+ New member** | INSET, add only (HouseholdCard:140-150) | `useFormDialog`, `s` | Submit is "Add member". |
| 9 | Settings → Household · **Rename** (per member) | In-place form (HouseholdCard:122-136) | `<Dialog>` (mount on open), `s`; title "Rename {name}" | Same submit name and validation. Close and Save return focus to that member's Rename. |
| 10 | Paycheck → Profiles · **+ New profile**; row **Edit**; Try changes **Save as profile effective {date}…** | INSET (PaycheckPage:1030-1237); Apply = keyed remount with `initiallyOpen` (1774-1827) | `useFormDialog`, `l` | The new form is prefilled from the newest profile (542). Apply: the seed rides the tab switch's `startTransition` (1781-1789), the Profiles panel remounts with the dialog open (`initiallyOpen`), and focus lands on `#paycheck-effective-date`. Apply's mode words become the subtitle (545, 882-891). The disclosure's open state is keyed on editingId (1189-1192). The field order test (856-860). After a delete, focus goes to the slot (845-852). Delete the Apply reveal code (1257-1281) and its tests. |
| 11 | Calendar · header **Add event**; EventDetails **Edit**; the day's **Add event on {date}**; `?add=1[&date=]` (palette **Add custom event**, guide) | The side panel's `calendar-add`, a portaled host (CalendarPage:145-163, 410-435, 821) | `<Dialog>` (mount on open, as today), `m`; titles unchanged ("Add event", "Add event on {date}", "Edit event") | Focus after save lands on the month and the day or list item (514-528). Cancel returns to whatever opened it (530-538). Validation focuses Amount or Until (491-500). On arrival, the viewed month may change in the same URL write (444-447). Leaving the page closes it (435). The header SaveStatus stays hidden while it is open (656). From the day dialog it **stacks** (Back to the day); after a save the stack pops back to the day, which shows the new event. |
| 12 | Calendar · a generated event's **Your figure** | Mounted under EventDetails' buttons (EventDetails:161-226) | `<Dialog>`, `s`; title "Your figure — {event label}" | Generated events only. **Use the estimate** stays a one-click write in EventDetails. Escape. Close focuses the trigger. It closes after a successful save. Save stays inert until the amount parses (219). From the chip popover, the popover closes first, then the dialog opens; afterwards focus returns to the chip. From a day dialog it stacks. |
| 13 | Spending → Budgets · **Set budget** / **Edit budget** (per row) | Mounted under its row (BudgetPanel:379-488) | `<Dialog>`, `m`; title "Budget — {category}" | Suggestion chips. The dated history with Delete. One editor at a time. Typed drafts kept per category (118-122). Escape closes and focuses the toggle (135-142). **After Save it stays open and lists the history it wrote** (318-350, pages-tracking:521). |
| 14 | Portfolio → Allocation · **Set targets** / **Edit targets** | Mounted above the drift table; the button turns into **Close editor** (AllocationTargetEditor:35-152) | `<Dialog>`, `m`; title "Allocation targets — {dimension}" | The trigger keeps its label ("Set targets" / "Edit targets"). "Close editor" leaves the trigger; the dialog has Close in its foot and ×. On mount the first target cell is revealed (65-68). Escape (90). Undo toast (107-112). Save focuses the trigger and closes (43). Keyed by dimension, scope and updated_at (42). |
| 15 | Portfolio → Manage → Securities · **Set price** (manual-priced rows) | Mounted in the row's actions cell (SecuritiesPanel:328-368) | `<Dialog>`, `s`; title "Set price — {ticker}" | Escape (343-345). The inline error. Save closes and flashes the row (186-188). |
| 16 | Taxes header · **New tax year…** | Anchored popover with the form and **Delete {year}…** (TaxYearMenu:74-155) | `<Dialog>`, `s`; title "New tax year" | The year box takes the caret. The bounds hint. `FeedBanner`. Create closes and returns focus to the trigger. **Delete {year}…** stays in the dialog's foot with its anchored confirm (unchanged wording). The trigger keeps `aria-haspopup="dialog"` and `aria-expanded`. |
| 17 | Taxes · **Change…** (filing status) | Anchored popover (FilingStatusMenu:176-284) | `<Dialog>`, `m`; title "Filing status for {year}" | The radios, the reasons, the live region of consequences, "Change to {status}" / "Keep {label}", the warning line, loading text and retry, the BusyButton rules. Focus lands on the checked radio. `aria-haspopup`/`aria-expanded` stay. |

### Not in scope, and why (D12)

| Surface | Why it stays |
|---|---|
| Taxes → Inputs boxes; Tax tables bracket rows and **Add a table for {person}**; Monthly update steps; Credit cards → Rewards **Edit multipliers**; Portfolio classification grid; selects that save on change | The page itself is the form (grid editing). A dialog would separate the boxes from the table they belong to. |
| What-if, Try changes, Projection assumptions, **Pin this scenario** | Sandboxes: open by default, save nothing; their point is the live page beside them. |
| **Always-visible** record forms: Portfolio dividends, transactions, securities; ESPP lots and offerings; card detail credits and credit-line limits; Settings singletons; Calendar feed link | Not hidden, so outside the ask. Porting them to "list first, + New … → dialog" is the natural next batch; it is named in the final report, not done here. |
| Calendar chip popover (the event quick look), the reward-condition popover, Overview Customize, month actions, chart Export, confirm questions | Anchored popovers (§1). A quick look or a menu belongs next to its control. A confirmation stays next to the row it deletes. |
| The expanded chart (native `<dialog>`), the command palette | Already centered full-window surfaces. |
| Comp follow-up chips, the card-category seed, **Use the estimate** | One-click writes; no form. |

## 5. Explain content

### 5.1 Sankeys

Each builder tags every node with a `kind` and a `description`: one or two sentences, true to how the builder
computes that node. Builders:
- `paycheckSankeyOptions.ts` for "Where each check goes";
- `moneyFlowOptions.ts` for Overview's "Money flow";
- `spendingSankeyOptions.ts` for "Where {period} went".

**Copy rules (D13):**
- Plain words.
- No figure in the sentence: the dialog shows the figures.
- Say what the element is and where its money goes or comes from.
- Name the page where it is entered when one exists ("entered on Paycheck → Profiles").
- Never claim more than the code computes.

Reuse existing text **verbatim** where it exists:
- Money flow's tooltip explanations (moneyFlowOptions:137-176, 416-446) become those nodes' `description` and
  `notes`, read by both the tooltip and the dialog;
- the chart hints and footers (PaycheckPage:277-282, SpendingPage:766-769, MoneyFlowCard:66).

Dynamic names (a category, an account, a person) are interpolated into a kind's template. Links take their
target's description, prefixed with "Part of {source} that goes to {target}."

**The paycheck sankey's node classes.** "Gray is the check itself — gross, taxable, post-tax — and the net pay".
Each deduction, tax and contribution kind the builder emits gets its own description.

### 5.2 The other charts

- **Generic-adapter charts:** formatted values (§3.5), "About this chart" from the card's hint, ‹ › stepping,
  and share for pies.
- **Custom-adapter charts:** they already show formatted rows and links. They gain the layout, and the chart
  hint as "About this chart" when they carry no element text of their own.

### 5.3 The metric receipt

MetricInspector keeps every part it shows today:
- the large value, the definition, Scope, Data status, Period, Months included and As of;
- Components, Included months, Excluded months and Data notes;
- the source link and **Explain this number**.

In a dialog `m` it uses the explain layout: the figure block first, then the definition as About, then the
rows. Nothing is added or removed.

## 6. Guide copy (D14)

Placement wording changes from "under the list" to "opens in a dialog" where a step describes it.
- **Pinned wording.** These steps change, and the tests that pin them change with them:
  - pages-income:36 (guideContent.test:298);
  - pages-tracking:594 (cardsGuide.test:19);
  - pages-tracking:633 (cardsGuide.test:35): "with none yet, the form is already open" becomes "press **+ New
    category**";
  - reference:234-235 (guideContent.test:312);
  - settingsGuide.test:21-44;
  - guideContent.test:361-364.
- **Unpinned wording.** These steps are checked and corrected: pages-income:194, 252 and 398, pages-tracking:521
  and routines:438.
- **The label fence.** It still holds (guideContent.test:148-180): every bold label stays a literal in the source.

## 7. Invariants

Nothing below may change, and every lane's review checks it.
- **Storage and the API.** Frontend only: no backend file changes, no new requests. Every write sends today's
  payload.
- **Handlers, state and drafts.** Every submit, save, delete, undo, reorder and seed handler is unchanged.
  Drafts stay in the component that holds them.
- **Ids and names.** Every element id, every `name`, and every existing button's accessible name stays. New
  controls (×, ‹ ›, Back) take new names.
- **Order.** Field order and list order are unchanged.
- **Figures.** Every figure still shows, with the same value. Values formerly printed raw are now formatted:
  the same number, displayed with its unit.
- **Focus.** Every focus landing listed in §4 still lands, and no path leaves focus on `<body>`.
- **Help text.** Every sentence stays reachable. Placement words change only as §6 says.

## 8. Lanes and verification

**Branch.** Integration is `feat/dialogs` in `.worktrees/dialogs`. Each lane gets its own worktree and branch,
with a PowerShell junction for node_modules. Implementers use opus. Each lane follows TDD. Its vitest runs at
`--maxWorkers=1`, and type checks use `tsc -p … --noEmit`.

**Phase 0 (controller).** This spec, plus a contract commit:
- the types in §3.1 and §3.5;
- `useInDialog` returning false;
- empty `src/components/dialog/` exports.

**Phase 1** (parallel, from the contract):
- **F1 Surfaces.** The provider (§3.1), `Dialog` (§3.2), `useFormDialog` + `FormAddSlot` + `FormInsetClose`
  (§3.3), the frame CSS (§2), scroll lock, the palette guard, GuideCompanion, the assistant's
  `surface: 'dock'`, and the provider's and inset hook's tests.
- **F2 Explain.** `SelectionDetail` becomes the explain layout (§3.4), with ‹ › stepping in ChartCard, the
  inline selection inside dialogs, `selectionUnit` on all 22 cards (§3.5), the skipped helper series, and
  MetricInspector's layout (§5.3).
- **F3 Sankey copy.** `kind`, `description` and `notes` in the three builders (§5.1), each tooltip reading the
  same fields, and the tests that pin the text to the builder's semantics.

**Phase 2** (parallel, from Phase 1 merged), forms by page, each with its guide copy and tests:
- **P1 Settings:** #6–9.
- **P2 Comp:** #1–3.
- **P3 Paycheck:** #10.
- **P4 Credit cards:** #4–5.
- **P5 Calendar:** #11–12, plus the day drawer becomes the day dialog `m`, titled with the date. It keeps the
  events with their expanding details, the cash line, and **Add event on {date}**.
- **P6 Spending and Portfolio:** #13–15, plus holding details at size `l`.
- **P7 Taxes:** #16–17.

**Reviews.** Each lane gets a spec review, then a quality review (code-reviewer, opus), then fixes. After that
it is cherry-picked onto `feat/dialogs` (`+` commits only, no `-x`). A final whole-branch review comes last.

**Verification before merge** (controller, prod data read-only, through the tunnel):
- **Two dev servers.** Main on 5301 and the branch on 5302, both behind the GET-only proxy.
- **Every form in §4:**
  - open it from each trigger;
  - the dialog is centered at its size;
  - its controls (tag, id, name, label, value, in order) equal main's inline form;
  - focus lands where §4 says;
  - Escape, × and Close behave as §3.3 says;
  - focus returns.
  - **No layout shift:** the page's scroll position and an anchor element's box are identical before open,
    while open and after close.
- **Every sankey, and one chart of each other kind per page:**
  - click an element, and the dialog's figure equals the tooltip's;
  - flows equal the chart's links, and shares sum to 100% ± 0.1;
  - ‹ › step;
  - "Show details" reopens;
  - Escape closes, and focus returns.
- **Screenshots** of each dialog at 1440, 1024 and 390 (sheet), in dark and light, for a visual pass.
- **Gates:** full vitest; tsc app and node; eslint with no new warnings against main; build; leak scan.
- **Deploy:** the batch-2 runbook (pre/post dumps, backup_db.sh, merge --no-ff, push, host rebuild, checks), then a
  deployed smoke against the branch dev server.

## 9. Decisions (for the final report)

- **D1.** Three surfaces: glance (tooltip/bubble), attention (centered dialog), beside (dock).
- **D2.** The dock serves the assistant only. Its overlay/reading modes stay for it alone.
- **D3.** Dialogs are top-anchored, not vertically centered, so they never jump as they grow.
- **D4.** There are three sizes: `s` 30rem, `m` 42rem, `l` 60rem.
- **D5.** At ≤ 640px a dialog becomes a full-screen sheet.
- **D6.** The backdrop closes info dialogs, never forms.
- **D7.** The page scroll is locked under a dialog without a sideways shift.
- **D8.** The palette shortcut is ignored while a dialog is open.
- **D9.** The "+ New …" slot stays under its list, always visible.
- **D10.** An empty list no longer auto-opens its form.
- **D11.** Chart details become an explain dialog with figure, share, about, flows, notes, actions and ‹ ›.
  Every figure comes from the chart's own data.
- **D12.** The exclusions are listed in §4.
- **D13.** Sankey copy lives in the builders, written once, shared with tooltips.
- **D14.** Guide wording says "opens in a dialog".

## 10. Amendments after the independent review (2026-12-09)

An opus reviewer read this spec against the code before Phase 2. Its findings are settled here; the tags
(C = critical, I = important, M = minor) are the review's. jsdom has no `inert` and no layout, so `focus()` on a
detached, hidden or inert element "succeeds" in vitest; several findings were invisible to TDD until 10.1's shim.

### 10.1 Foundation (lane F1)

- **Saving closes an add (C1, D15).** `FormDialogOptions` gains `status: SaveStatusKind` (the form's own
  `saveState.status`) and `stayOpenAfterAdd?: boolean`. The hook closes the dialog in a layout effect when
  `status` goes `'saving'` → `'saved'` in add mode (unless `stayOpenAfterAdd`), or when `editing` goes true →
  false. `'error'` keeps it open with its banner. **D15:** an add's successful save closes its dialog. Batch 2
  kept the inset open (manage-tabs spec, "After an add"); in a modal, closing plus the saved row's reveal, flash
  and focus is the confirmation. Vest exceptions (#2) passes `stayOpenAfterAdd`.
- **Early release.** The provider's close removes `inert` from the page and the dock synchronously, before React
  re-renders; any re-assertion of `inert` reads the live stack, never stale rendered state.
- **Landings wait for the dialog.** `useRecordFeedback` holds a pending reveal, flash or focus while a dialog is
  open and runs it once the dialog layer has closed. A page's own post-save landing (AccountsCard:131-140, the
  Cards/Categories `requestAnimationFrame`s) runs after the hook's close: as a passive effect or frame, or
  declared after the `useFormDialog` call.
- **Opening focus (C2).** `<Dialog>` gains `initialFocus?: string | RefObject<HTMLElement | null>`. The provider
  focuses the dialog section on open only if focus is not already in the dialog layer. `<Dialog>` applies
  `initialFocus` once its host is attached in `.dialog-body`, unless focus is already on a field there. A
  mount-on-open `<Dialog>` renders its children only once its host is attached, so a child's own mount-time
  focus lands (#3, #9, #14, #16, #17). `useFormDialog` passes `focusOnOpen` through (default: the first field),
  which also covers `initiallyOpen` (#10's `#paycheck-effective-date`).
- **`useInDialog` follows the React tree (C6).** `<Dialog>` wraps its portaled children, the provider wraps
  provider-owned content, and ChartCard wraps the selection it portals (F2), each in
  `<InDialogContext.Provider value={true}>`.
- **Forms keep their own `hidden` (C7).** Inside `<Dialog keepMounted>` the form keeps `hidden={!shown}` exactly
  as batch 2 renders it: six focus fallbacks read the form's own `hidden` (insetFocus.ts:19, CardsPanel:129,
  CategoriesPanel:126, AccountsCard:312, CategoriesCard:289, PaycheckPage:851).
- **Scroll lock (C10, D7 restated).** `overflow: hidden` on the root only. `html { scrollbar-gutter: stable }`
  (index.css:147) keeps the gutter reserved, so no padding is added; padding would double the gutter.
- **Return focus per entry (I1).** When a dialog entry leaves the stack (close, Back, Escape, backdrop, a dock
  opening), focus goes to that entry's `returnTo` after the commit that removes it, unless focus is already on a
  connected element outside the dialog layer that is not `<body>` and not inside `[inert]` or `[hidden]`. This
  holds with the dock open beneath (assistant evidence returns to its link).
- **`close()` and re-open (I3).** `close()` with no id closes the dialog layer only, top first, each `onClose`
  running; the dock stays. Re-opening an existing id runs `onClose` for every entry it removes above it.
- **Ghost and covered dialogs (I4).** The exit plays on a static inert clone of the leaving dialog's DOM. A
  covered dialog's page-owned host stays in the document throughout and is back in `.dialog-body` in the commit
  that uncovers it.
- **Controlled `<Dialog>` (I5).** For page-owned entries, ×, Escape, the backdrop, Back and a dock opening call
  `onClose` and do not remove the entry; it leaves when the page sets `open` false, so a vetoed cancel keeps it
  open without a flicker. Every §4 `<Dialog>` row passes its page's saving flag as `busy`.
- **Ending an edit by focusing out (I6, D16).** AmountInput commits on blur. Handlers that focus a page element
  to end an edit (CompReviewsPanel:314-364, Paycheck's submit, VestExceptions' submit, CardsPanel:148-156) stop
  working while the page is inert. A helper `blurActiveInside(root)` in `src/components/feedback/` blurs the
  focused element inside the form; those handlers call it first. **D16.**
- **A realistic-focus test helper (I7).** Opt-in, in `src/testing/`: `focus()` leaves focus unchanged for an
  element that is disconnected, inside `[inert]` or inside `[hidden]`. Provider, `Dialog`, `useFormDialog`,
  `useRecordFeedback` and every Phase 2 focus test use it. Not global: unrelated suites keep jsdom's behaviour.
- **`activeId` readers (I8).** AssistantDrawer:215/959 read `dockId === 'assistant'`; GuideCompanion:31 reads
  `dockId !== null` and its Return closes the dock by id; CalendarPage:396 is P5's.
- **InfoHint (I11, M4).** Inside a dialog it measures its flip against `.dialog-body`; its Escape calls
  `preventDefault` when it unpins, so the dialog does not close with it. (§2.1's "fixed-position bubbles" was
  wrong: bubbles and popovers are absolute. The no-lasting-transform rule stays.)
- **Names (M1).** `DetailPanelRequest` gains `closeLabel?: string`. The provider's × keeps its existing name
  "Close details" (§7); `<Dialog>` defaults to "Close"; the day dialog passes "Close the day".
- **The trap (I2, M8).** It acts only when focus is in the dialog layer, on `<body>` or in the inert page; a
  confirm or toast holding the caret is left alone. It uses a real tabbable order (`summary` included; radios:
  the checked one, else the first of its group).
- **`.form-inset-head`** is hidden by CSS inside `.dialog-body` (M9), so page JSX stays as on main.
- **Backdrop (M13).** Both the pointerdown and the click must land on the backdrop.
- **Escape and native pickers (M5).** A browser does not send Escape to the page while a native picker is open;
  `defaultPrevented` covers controls that handle Escape themselves (confirm, InfoHint).

### 10.2 Explain (lanes F2, F3)

- **Units reproduce the tooltip (C3).** `selectionUnit?: SelectionUnit | Record<string, SelectionUnit>`, with
  `SelectionUnit = { unit: 'USD' | 'ratio' | 'percent' | 'count'; precision?: number }` describing the series
  data. Tooltip 'percent' over a 0–1 fraction → `{ unit: 'ratio', precision: 1 }`; 0–100 data shown as
  `formatPct(v / 100)` → `{ unit: 'percent', precision: 1 }`; 'shares' → `{ unit: 'count' }`; money →
  `{ unit: 'USD' }`. Each of the 22 cards has a test that the dialog string equals its tooltip's string.
- **The figure is the clicked series (C4).** Never `values[0]`. Where a builder draws a transformed value, the
  datum also carries the tooltip's figure as `explainValue` (signed, same unit) and the adapter prefers it: the
  movers chart (drawn as magnitudes), the tax waterfall (drawn as magnitudes) and the bracket ladder (drawn as
  spans; its diamonds are tuples). A loss never reads as a gain.
- **Sankey shares come from the builders (C5).** Node data carries `share?: { value; of }` (F3) and the adapter
  copies it; it never computes a depth-0 total. Paycheck: of "Gross". Spending: of the sum of its source nodes,
  `of` naming them. Money flow: the left side and middle of "Gross income"; the spending fan and Saved of their
  own funding (they cover matched months only, moneyFlowOptions:7-10); the estimate and unmatched terminals carry
  none. A link's share is its value over its source node's drawn value; a flow row's share is the link over the
  node's own drawn value.
- **Pies (I12).** `share.value` is ECharts' own `percent / 100`; `of` comes from a ChartCard `shareOf` prop worded
  as the tooltip words it ("of tax", "of the month").
- **Inside a dialog (I17, I11).** A ChartCard has no Expand (a native top-layer dialog fights the trap) and no
  Export (its absolute popover would be clipped).
- **Stepping (M10).** No ‹ › on inline selections; clamped to the dataZoom window; the figure block is a polite
  live region.
- **Return focus for a click (M16).** An explain dialog opened by a mouse click returns focus to ChartCard's
  "Show details" control (ChartCard:323), not `<body>`.
- **Notes with figures (I13).** Money flow's existing tooltip text with figures (per-jurisdiction taxes, the
  estimate's "× N") moves verbatim into `notes`. D13's "no figure" rule applies to new `description` copy only.
- **Ownership (I15).** F1: the provider, `details.css`, `src/components/dialog/**`, `src/components/feedback/**`,
  InfoHint, `useRecordFeedback`. F2: ChartCard, SelectionDetail, `selection.ts`, MetricInspector, `explain.css`,
  `metricReceipt.ts`, the generic builders' `explainValue`, and the ChartCard usages in page files. F3: the three
  sankey builders and `sankey.ts`.

### 10.3 Forms (Phase 2)

- **#4, #5 (M3, I16, M15).** Drop "deleting the card/category being edited": the row's Delete is unreachable
  under the scrim. After a delete empties the list, focus goes to the slot (D10); CardsPanel's `onDeleted`
  (379-384) no longer calls `open()`. The header **+ Add card** keeps the effect's wait for the switch to Manage
  and drops only the scroll wait (CreditCardsPage:74-92). Close returns focus to the slot (D9).
- **#11 (C8).** From the day dialog, **Add event on {date}** and **Edit** *replace* the day dialog, as today's
  handlers do (CalendarPage:388, 477): the event dialog opens alone, with no Back. Save lands as today (514-528);
  Cancel returns as today (530-538). No stacking.
- **#12 (C9, D17).** From the chip popover, the popover stays mounted under the "Your figure" dialog: its
  outside-mousedown and Escape handlers ignore events whose target is inside `.dialog-layer`. Close focuses the
  trigger in the popover. From the day dialog the figure dialog stacks (Back to the day). **D17.**
- **#13 (I9).** BudgetPanel's editor lookups (134, 323, 329, 334, 346-350, 368, 483) resolve against the
  dialog's content root; the toggle lookup (140) stays in the row; `closeEditor` becomes the dialog's `onClose`,
  replacing `useEscapeCancel(panelRef…)` (142).
- **#14 (I10, M2).** `keepMounted`, so Classify (which closes the dialog layer, AllocationPanel:82-89) keeps the
  typed targets. The trigger keeps "Set targets" / "Edit targets"; the dialog's foot button carries the existing
  name **Close editor** (§7). **D18.**
- **Stay-open saves (M14).** A stay-open dialog (#2, #13) does not move the page behind the scrim: the saved
  row's reveal waits for the close (10.1, landings).
- **CSS that reached the form through a page ancestor.** A dialog's content is portaled to `<body>`, so rules
  scoped by a page or card ancestor (`.settings-page .field-input`, `.credit-cards-page input.field-input…`,
  `.comp-page .form-inset-foot .button`, `.X-page .form-rules`, `.card …`) no longer reach it. Each lane
  re-anchors them so the form looks as it did inline, pinned in the CSS-test idiom; the controller compares
  computed styles, main inline against branch dialog.
- **The guide (I14, D14).** One guide lane (G) rewrites every placement sentence after the page lanes, so no two
  lanes edit the guide files. Its list is §6 plus pages-planning:238-239 (the drawer and its Escape),
  pages-tracking:74, 76, 331, 496 ("a panel opens"), reference:104 ("Escape closes … a day drawer"),
  pages-income:671 ("confirm inside the popover") and routines:438.
- **GuideCompanion under a dialog (I18, D19).** It sits in the page subtree, so it is dimmed and inert under a
  dialog. Accepted for this batch; named as a follow-up.

### 10.4 Lanes and verification (§8 amended)

- **Phase 2 starts from F1 merged**, not from all of Phase 1: page lanes do not touch F2/F3 files.
- **Page lanes do not edit** `src/components/dialog/**`, `src/components/feedback/**`, the provider,
  `src/charts/**`, ChartCard, `panels.css` or `src/guide/**`. The dead inset rules (`.form-inset-raised`,
  `.form-add-row + .form-inset`) and `useFormInset` are deleted at integration once no caller remains.
- **Verification adds:** the computed styles of every control (font, colour, box height, padding, border,
  background), main inline against branch dialog; shares sum to 100% ± 0.1 per flows table (M12); the 390px
  sheet with the on-screen keyboard's sticky foot (M7).

### 10.5 Decisions added

- **D15.** An add's successful save closes its dialog; Vest exceptions stays open for the next entry.
- **D16.** Handlers that end an edit by focusing the page first blur the field inside the dialog.
- **D17.** "Your figure" from the chip popover opens over the still-open popover, which ignores the dialog's
  events.
- **D18.** Allocation targets: the trigger keeps its label; "Close editor" moves to the dialog's foot.
- **D19.** GuideCompanion is dimmed under dialogs for now (follow-up).
- **D20.** "Explain selection" hands the assistant the selection without its `explain` block, so the assistant's
  context and saved findings keep today's shape. Values keep `unit`/`precision`, and the movers, the tax waterfall
  and the bracket ladder send the signed figure their tooltips show; the assistant used to receive a loss as a gain.
  Amended after the final review: the captured values follow the dialog's list, so they change with it.
  - The clicked series comes first. On a small-multiples chart, series on the other grids are left out.
  - The bracket ladder's diamond sends its money figure. Main sent the bracket's name as the value.
  - A sankey node's row carries the node's own name. Main used the series name, or "Value".
  - An event marker sends the date and label of its own category. Main used its data index, which pointed at the
    wrong week.

  The same context is what "Save finding" stores in `AssistantFinding.context`. No backend figure moves:
  `captured_month` parses ISO months only, and these axes carry display labels ("Aug 2026"), on main as on the
  branch.
- **D21.** Whatever a `<Dialog>` renders keeps the page's line-height (`.dialog-host { line-height: normal }`), so a
  form looks in its dialog as it did inline (`button { font: inherit }` had made every dialog button taller). The
  body's 1.5 stays for provider-owned reading content (explain, the metric receipt, calendar details); the old
  panel used 1.55.
- **D22.** A refused filing-status change is said inside the status dialog, in the page's own words, only after a
  "Change to …" pressed in this opening and only once the sentence differs from the one standing at the press (or
  the page has cleared it). The page's banner stays; under the scrim it is inert, so only the dialog's is
  announced. The page handler is unchanged. Accepted limit: after a press, any later page sentence (a totals
  refresh, an Undo's reload) reads as the answer.
- **D23.** A closed explain dialog never reopens by itself. A selection the page sets (a `?month=` on arrival) opens
  its dialog once per selection id and scope; a refetch that rebuilds the same selection, or a new chart title,
  leaves a closed dialog closed. Every reader act (a click, Show details, a table row, a step) still opens it.
- **D24.** Paycheck: with no profiles yet, the Summary's "Add a profile" opens the New profile dialog over Profiles
  (main showed the form there); "Choose a profile" stays a tab switch. A draft left in an earlier "+ New profile" on
  that person is not kept through this path (the panel remounts, as Apply's does).
- **D25.** A dialog's opening focus selects a text field's text, as `revealEditor` did for every inline form on
  main. The New tax year box, which main only focused, now opens with its suggested year selected.
- **D26.** Forms that now open in a dialog drop `form-inset-raised`: `.dialog-body .form-inset` already overrides both
  of its properties, so the class did nothing there. Every main usage was such a form, so the `.form-inset-raised`
  rule, `useFormInset` and the `.form-add-row + .form-inset` gap are deleted with their last callers.

### 10.6 As built (Phase 1 round 2, Phase 2)

- **Page-owned dialogs stay up until their page closes them.** `onClose`, `onCancelEdit` and a form's own
  Cancel/submit handlers all run while the page is still inert, so a page element focused synchronously there
  does not take the caret. Landings run from an effect of the commit that ends the edit, or through
  `useRecordFeedback`'s `focusRow`, which holds them until the dialog layer closes. Provider-owned entries (an
  explain dialog) release the page before their `onClose`.
- **Foundation details.** In an edit with no `onCancelEdit`, × and Escape are quiet. `returnTo` may be a getter,
  read as the entry leaves. An Escape that ends an IME composition closes nothing. Re-opening a lower dialog asks
  the page-owned entries above it to close and keeps any that decline. A pinned InfoHint under a dialog yields
  Escape. The exit copy is taken before the closing commit changes the DOM, so a form the page resets as it closes
  fades out as typed.
- **React-tree events.** A dialog's content is portaled, so its React events still bubble to the `<Dialog>`'s React
  ancestors. Each dialog sits where its form sat on main; CalendarGrid's key handler ignores keys whose target is
  outside the grid (the figure dialog's amount box).
- **D3 holds:** dialogs are centered across and anchored near the top, so a growing dialog never jumps.

### 10.7 As built (Phase 1 round 3, Phase 2 review rounds)

- **The backdrop press.** A press on the backdrop cancels its `mousedown`, so the caret stays where it was. A form
  that ignores the backdrop (D6) keeps its field focused, and the next Escape starts inside the dialog. Cancelling
  `pointerdown` instead would suppress the `mousedown`, which is the one event every browser lets cancel the focus
  change. The press tracking and the click are unchanged.
- **The subtitle describes the dialog.** `aria-describedby` points at the subtitle when there is one. The exit copy
  strips every id and id reference. The day dialog's title is the date, and its subtitle the event count.
- **The pinned foot's band.** In a body that ends in a foot, Tab stops scroll clear of the foot: everything carries
  `scroll-margin-bottom: calc(var(--dialog-foot-h) + 4px)`, wrapped in `:where()` so a lane's own margin wins.
  This is not `scroll-padding-bottom`, for the reason tableScroll.css records from Edge: scroll padding counts the
  box's own pinned controls as out of view, so focusing the foot's Save would scroll the form by half its height.
  The band covers one button row; a foot that wraps or shows a banner is taller.
- **Explain dialogs (D23 as built).** The page-set selection effect is keyed by scope plus selection id. A new id
  opens the dialog. The same id again, from a refetch or a re-render, leaves a closed dialog closed and updates an
  open one. A reader's act (a click, Show details, a Table row, ‹ ›) always opens it. One consequence: Allocation's
  side list re-picking the same slice after a close needs Show details to reopen it.
- **A page's own Clear selection closes its explain dialog.** Main's dock stayed open and empty, but a modal would
  block the page. The close is asked for before the commit changes the DOM, so the fade-out shows the content.
- **Qualifiers reach the dialog as notes, in the tooltip's own words:**
  - Net worth trend's provisional snapshot;
  - Recent spending's and Spending's bars "Month to date (in progress)", "Spending partly entered (due by …)" and
    "Not entered";
  - the tax trend's "Estimate (in progress)".
- **Keyboard containers.** A container that handles keys and has a portaled dialog in its React tree ignores keys
  whose target is outside its own DOM (CalendarGrid). D17's page-level document listeners decide where an event came
  from by `composedPath()`, not by the target's ancestors as they stand when the listener runs.
- **Landings held under the scrim.** A page landing made while a dialog is open waits until the dialog layer closes:
  `useRecordFeedback`'s `focusRow`, Cards' and Categories' row landings, and Portfolio's `useAfterDialog` for
  Budgets, Set price and Targets. One known limit: a landing queued by a toast's Undo pressed over a different dialog
  can take that dialog's return focus (follow-up).
- **Escape in an edited figure box** reverts the box first; the next Escape ends the edit (§2.2). This also fixes a
  latent main bug on Paycheck: the page's native Escape listener ran before AmountInput's revert, so a reverted box
  wrote the row's value into the next new-profile form.
- **Line height.** Calendar's day dialog reads at 1.5 (`.cal-day-dialog`). Its forms stay at the foundation's
  `normal` (D21).
- **Paycheck's form head.** The one exception to §10.1's "page JSX stays as on main": Paycheck's profile form no
  longer renders `.form-inset-head`. The other lanes kept theirs. Nothing changes in the app, because the head is
  hidden inside `.dialog-body`. Only the inline fallback, used when there is no dialog provider, loses the form's
  title.

### 10.8 Open after this batch

- Always-visible record forms are the next batch (D12). GuideCompanion stays dimmed under dialogs (D19).
- One owner for page landings across dialogs:
  - held landings that a toast Undo queues over another dialog;
  - `useDeleteWithUndo`'s refused Undo focus;
  - Taxes' year-chip landing.
- After a page-initiated section switch (Paycheck's Apply and "Add a profile", Cards' header "+ Add card"),
  browser Back leaves the dialog open over the previous tab.
- Return focus can land on an off-screen trigger (`preventScroll`).
- An add's reseed can show inside its dialog for one reload round trip (Paycheck).
- A grant labelled "Shares" reads as a share count in the explain dialog. Its tooltip shows dollars. Why:
  `selectionUnits`' vesting entry keys the Table twin's columns and the series names in one map
  (`{ Shares: COUNT }`), and the vesting series are named after the grants. Fix: give the columns their own map.
- The explain list prints another series with no value at that point as "Unavailable", where the tooltip drops it.
  Example: Portfolio → Performance, the Live ping. Main listed the first week's numbers there. Fix: skip null rows
  in the list (and so in D20's captured values).
- Portfolio's holding heading suffix (the ticker) and its "Clear selection" exist only while the holding dialog is
  open, so they sit inert under its scrim. Fix: drop them; the dialog's title names the holding.
