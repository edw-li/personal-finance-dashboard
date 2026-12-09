# Manage tabs redesign — batch 2 of the input pages redesign (2026-12-08)

**Ask.** The user asked for batch 2 to follow batch 1 through the same cycle. Batch 1 is the input
pages redesign (`2026-12-08-input-pages-redesign-design.md`): the form grammar, Taxes → Inputs and
the Monthly update. The user's message (2026-12-08):
> "when completed and verified, you are free to push and deploy, then repeat with the second batch of
> changes, which as i understand are some of the "manage" tabs, is that right?"

Batch 1's spec §6 named the scope: Paycheck → Profiles, Comp → Manage, Credit cards → Manage and
Settings → Household. The idea, for each view:
- the list first;
- the form opens on demand, as an inset with grouped fields;
- one rules line.

The user defers design decisions. Their standing rules are:
- "don't compromise on the actual underlying data itself";
- "ensure nothing breaks the dashboard data or logic but rather changes are cosmetic only";
- "parallelize the implementation as much as you can".

**Sources.** The facts below come from four read-only inventories of production's code (main at
3bf1b8fd, plus batch 1's grammar). They sit in the session scratchpad,
`manage-survey/inventory-{paycheck-profiles,comp-manage,cards-manage,settings-household}.md`, with
file:line citations, beside 1440 px production screenshots. Each lane's plan cites its inventory.

## 0. What makes these views busy

| View | Today |
|---|---|
| **Paycheck → Profiles** | A 20-field add form (two fieldsets, a disclosure) is always open ABOVE the history table. The ESPP box and the "Additional individuals covered" box sit above their rows: their notes sit inside bottom-aligned grid cells. The table's 15 columns run under the pinned actions column, with no cue that more exist. |
| **Comp → Manage** | Comp reviews already open their form on demand ("Record a comp review"). The RSU grants card has a 5-line rules paragraph that is stale ("the schedule below" now lives on Vesting), and a 13-field form always open above its 13-column table. Vest-date exceptions has its form under an empty state. Labels sit at uneven heights, and date boxes take the figures' right-aligned monospace. |
| **Credit cards → Manage** | A 9-field card form and a 4-field category form, each always open above its list. The categories' action cells sit 4–5 px high (`display:flex` on the `td`). The weight caption wraps to two lines. Control heights vary from 31 to 37 px within one row. The list caps cut a row in half with no fade. |
| **Settings → Household** | Categories and Accounts each have an add form above the table, and long order/kind paragraphs (with bullets) below it. In Household, the member and marriage-date forms sit under the list, stretched so "Save marriage date" falls to the card's foot. |

**Invariants. Nothing below may change any of these:**
- **Storage and the API.** What is stored, sent and read is unchanged; the batch is frontend only.
- **Handlers and state.**
  - Unchanged: the submit, save, delete, retire, archive, hide, reorder, undo and kind handlers, with
    the same validation and the same payloads.
  - Drafts stay in the component that holds them today.
- **Ids and names.**
  - Every element id (`#card-name`, `#paycheck-effective-date`, …), every `name`, and every
    control's accessible name stay as they are.
  - Every existing button keeps its exact name: "Add profile", "Save profile", "Add grant", "Add
    exception", "Add card", "Add category", "Add member", "Add account", "Record a comp review", …
- **Order.**
  - Every list keeps its order: the server's order, and drag-to-reorder.
  - The fields keep the order they are typed in. Grouping may NOT reorder fields: the DOM order of
    the form's controls stays exactly today's.
  - A form's first input stays its first input; focus fallbacks and validation focus depend on it.
- **Figures.** Every figure on screen. A figure may move; none may disappear or change.
- **Focus.** Every focus move that exists today still lands: reveal on Edit, focus after save, focus
  after delete, validation focus, Escape to cancel, and the entry points of §1.6. No path may leave
  focus on `<body>`.
- **Help text.** Every sentence of rules and help stays reachable: visible, in the card's InfoHint,
  or in a `title`. A sentence may move; none may be dropped. Stale words are corrected (§3.2).

## 1. The pattern: the list first, the form on demand

### 1.1 A manage card, top to bottom
1. **The card head:** its title and InfoHint, unchanged.
2. **The rules line** (`.form-rules` on the existing `.drill-hint`): ONE line, or two at most. It
   says what the list is, and the one rule a user must know before typing. The rest of a long
   paragraph moves verbatim into the title's InfoHint.
3. **The list**, unchanged in content and order.
4. **The add slot:** a dashed `FormAddSlot` under the list, reading **"+ New ‹thing›"**. The page
   writes the words out in full (`label="+ New card"`), so the guide's label fence finds them in
   the source:
   - "+ New profile", "+ New grant", "+ New exception", "+ New card", "+ New category" (both the
     cards' and Settings' categories), "+ New account", "+ New member".
   - The word "New" keeps the slot distinct from every existing button name. Tests query "Add grant"
     and the others by exact name, and "Add a profile" is the Summary empty card's button.
   - While its form holds an unsaved add draft, the slot reads "+ New card · draft kept". This follows
     "Record a comp review · draft kept".
5. **The inset**, shown in the slot's place while open: the existing `<form>` drawn as
   `.form-inset.form-inset-raised`. Inside it, in order:
   - a title row (`.form-inset-head`: the title, then the mode's words);
   - the grouped fields (§1.3);
   - the foot (`.form-inset-foot`): today's buttons and status text ("Saved ✓", "Unsaved changes",
     errors), plus `FormInsetClose` in add mode. It shows the word **Close**, and its accessible name
     says which form it shuts ("Close the new card form"), because a page can hold several insets.

Comp reviews keep their "Record a comp review" button and form as they are. They are the precedent;
only their rules paragraph becomes a rules line (§3.2).

### 1.2 Open and closed: `useFormInset`
The shared hook `src/components/feedback/useFormInset.ts` owns the behaviour, so all eight insets
behave alike. It is tested in `formInset.test.tsx` and committed before the lanes start.

```ts
const inset = useFormInset({
  formRef,                       // the <form> the page already holds a ref to
  editing: editingId !== null,   // a row is in edit
  empty: loaded && rows.length === 0, // the list has LOADED and holds no rows; false while loading
  initiallyOpen,                 // optional: mount open (Paycheck's Apply mount)
  busy: saveState.status === 'saving', // optional: the form's own save is in flight; Close and Escape hold
})
// inset.shown     the inset shows: opened for adding, a row in edit, or an empty list
// inset.closable  add mode with a list to go back to (shown && !editing && !empty)
// inset.busy      the `busy` passed in: Close goes quiet, Escape does nothing
// inset.open()    open for adding, committed (flushSync) before it returns
// inset.close()   hide (the draft stays), focus the slot
// inset.slotRef   the slot's button

<FormAddSlot inset={inset} label="+ New card" draftKept={addDraftDirty} onOpen={reveal} />
<form ref={formRef} className="… form-inset form-inset-raised" hidden={!inset.shown}>
  …
  <div className="form-inset-foot">… <FormInsetClose inset={inset} what="new card" /></div>
</form>
```

- **The form never unmounts.** Closed means `hidden={!inset.shown}` on the `<form>`. The grammar's
  `.form-inset[hidden] { display: none !important; }` beats every page rule that sets a `display` on
  a form (`.comp-form`, `.paycheck-form` …). All form state, refs and listeners stay where they live
  today.
- **What shows it:**
  - The slot. `FormAddSlot` calls `inset.open()`, then the page's `onOpen` (its own reveal). Without
    an `onOpen`, it calls `revealEditor(form)`: the first field takes focus and the form scrolls into
    view. A page whose Edit focuses a particular field passes an `onOpen` that focuses the same one,
    through the same helper: `#paycheck-effective-date`, `#grant-label` (Kind, a picker, comes first),
    `#card-name`, `#reward-category-name`.
  - An Edit. `editing` shows the inset for as long as the edit lasts. Every page already commits its
    `editingId` before its reveal runs: Cards and Settings in a `flushSync` or a layout effect;
    Paycheck and Comp through `useRecordFeedback.reveal`, whose microtask runs after React's
    discrete-event flush. So the form is on screen when the existing reveal looks for it.
  - An entry point that focuses a field today (§1.6). It calls `inset.open()` first.
  - An empty list. With no rows the form is the view's empty state, so it shows. This covers a new
    book (Settings) and a person with no profile (Paycheck). The hook latches it open, so the first
    add does not close the form under the caret.
  - `initiallyOpen` (Paycheck's Apply mount).
- **After an add:** the inset stays open, exactly as the form behaves today. The caret returns to the
  first field, "Saved ✓" shows in the foot, and the new row's Edit button takes focus where it does
  today.
- **After an edit ends** (save, Cancel or Escape):
  - The existing code already moves focus to the row's Edit button.
  - The inset falls back to its add-mode state: closed, unless it was open for adding before the Edit
    began. Then it stays open in add mode. This needs no code: `shown` is `opened || editing || empty`.
  - The add draft that an Edit replaces is not restored; that is today's behaviour, kept.
- **Close** is `FormInsetClose`, which renders only while `inset.closable`. It hides the inset, keeps
  the draft, and returns focus to the slot. Tests find it by its full name ("Close the new card
  form").
- **Focus never falls with the inset.** When the inset hides with focus inside it, or with focus
  already dropped to `<body>` (a focused edit-only button unmounted with the edit), the hook moves
  focus to the slot without scrolling. This covers an edit's save, which ends the edit before its
  reload lands and the page focuses the saved row. The page's own later move still lands, and a page
  that has already moved focus out of the form is left alone. No per-page hold is needed.
- **Escape in add mode** closes the inset the same way. The hook binds this itself through
  `useEscapeCancel`, and only while `closable`, so the edit's own Escape-cancel never runs alongside
  it. An AmountInput's first Escape still only reverts its cell (it claims the key).
- **A save in flight holds the inset.** Each page passes its form's OWN save flag as `busy`:
  `saveState.status === 'saving'`, or the form's equivalent. Never a card-wide request count that
  deletes, Undo and reorders also raise: those put no status in the form's foot. While it is true,
  Close goes quiet the house way (BusyButton: `aria-disabled`, the press swallowed, never native
  `disabled`, which would drop a caret left on it to `<body>`), and Escape does nothing. So the save's
  status line, or a failed save's error, is never put away inside a closed form before it is read. The
  flag is the page's existing one; nothing new is tracked.
- **An edit's own Cancel and Escape hold while its save runs.** Paycheck and Comp already do this.
  Settings (Categories, Accounts) and Credit cards (roster, categories) do not yet: an edit's
  Cancel or Escape mid-save would end the edit, the inset would hide, and a failed save's error would
  land in the closed form. So in those four, the edit's Cancel becomes a quiet BusyButton
  (`inert={saveState.status === 'saving'}`), and its Escape-cancel binds only while no save runs
  (`editingId !== null && saveState.status !== 'saving'`). Once the save answers, the edit ends on
  success as it always has, or stays with its error, and Cancel works again.
- **Deleting a row while the inset is closed** must not leave focus on `<body>`. Each page's own
  fallback chain runs as today: a neighbour row's control (its Edit or its Delete, per page), else
  the form's first input or its submit (per page). Where the last fallback can now meet a hidden
  form, it lands instead:
  - on the slot (`inset.slotRef.current`) while the list still has rows;
  - on the form's first field once the list is empty, because the empty list shows the inset. Commit
    that state before the focus.
- **Where the flag lives:** in the component that owns the form's state, beside `editingId`.
  - Paycheck's ProfilesPanel remounts on a person switch, on the two-person load and on Apply. It
    passes `initiallyOpen` on an Apply mount, and `empty` from its rows.
- **The hooks lint** (eslint-plugin-react-hooks 7) reads every member of an object that carries a ref
  as a ref. Pass `inset` whole to `FormAddSlot`. If a page's own `inset.shown` reads are flagged,
  destructure them first: `const { shown, closable, close } = inset`.

### 1.3 Grouped fields
- **Groups and the grid.** Inside the inset, fields sit in `fieldset.form-group`s. Each has a
  `legend.form-group-title`: small, muted, sentence case. The grid inside a group is `.form-fields`,
  and each label-and-control is `.form-field`.
- **Groups follow the DOM order of the fields** and only add boundaries.
  - Existing fieldsets ARE groups: "Employer 401(k) match", "Employer HSA contribution", and the comp
    review's five.
  - They keep their legends' text, which must stay unique on the page. No new group title may repeat
    one.
- **Labels inside an inset are sentence case:** 0.78rem, muted, above their control, as on the Tax
  tables' deductions & credits sub-card.
  - Remove the page CSS that upper-cases or small-caps form labels (`.comp-form label` and the
    others), or scope it away from the inset. A page rule that outranks `.form-field` would otherwise
    win.
- **An inset with one group** has no fieldset and no legend: its fields sit straight in a
  `.form-fields` grid, and the inset's title names them.
- **A field's note** (`.form-field-note`) sits under its control.
  - The grid aligns its fields to the start, so a note never lifts a neighbour's box.
  - Labels fit one line at the grid's narrowest column (11rem). A longer label wraps, and only its
    own box moves down. A field whose label or note needs the room may take `.form-field-wide`.
- **Controls.**
  - The grammar gives every control in an inset except a textarea one height: 2.2rem, the tallest
    any of them draws on its own.
  - Figures keep `.field-input`'s right-aligned monospace. Every figure box carries an `inputmode`
    (AmountInput's `decimal`, a count's `numeric`).
  - Dates, words, selects and textareas read in the UI font, aligned to the start. The grammar
    applies this to `input.field-input:not([inputmode])`, `select.field-input` and
    `textarea.field-input` inside `.form-inset`.
  - A page rule that styles these controls differently is removed or scoped away, unless the
    inventory shows it serves something else.

### 1.4 The foot
- `.form-inset-foot` holds the existing submit, Cancel and status elements, moved and otherwise
  unchanged, plus Close in add mode. Their order in every inset: the submit, Cancel (edit mode),
  Close (add mode), then the status text.
- The submit's look is unchanged, including its quiet style while the form is clean.
- The submit stays inside the `<form>`: native Enter-to-submit depends on it.
- The grammar adds no `.form-actions`, because portfolio.css owns that name.

### 1.5 Rules lines and help
| Card | Rules line | The rest |
|---|---|---|
| Paycheck "Profile history" | The existing two sentences (they already fit). | — |
| Comp "RSU grants" | "Parameters, not tranches: each grant's vests are recomputed from these fields on every read — the schedule is on Vesting." | Corrected, to the InfoHint. |
| Comp "Comp reviews" | "One row per comp review — the employer's Total Pay statement for it." | To the InfoHint. |
| Settings "Spending categories" | "The Monthly update lists categories in this order — a pasted column fills them in this order too. Changing a kind recomputes all history." Above the table. | The three kind definitions, to the InfoHint and to each kind button's `title`. |
| Settings "Accounts" | Its order sentence, moved above the table. | — |
| Settings "Portfolio accounts" | Its footnote, moved above the table. | — |
| Credit cards | No paragraph today; nothing to add. | — |

Each pinned sentence keeps its exact text where tests pin it, and the pins move with it.

Because long paragraphs now live in ⓘ hints, InfoHint estimates a bubble's height from its text's
length before it opens (c4b57cfa), so a long hint near the top of the window opens below its button
rather than under the sticky row. The estimate is InfoHint's own, so this placement applies to every
hint in the app. It changes where a bubble opens, never what it says.

### 1.6 Entry points that must keep landing
- **Credit cards header "+ Add card":** it switches to Manage, opens the roster inset, then focuses
  `#card-name`. Its focus runs after the section switch and its scroll restore; today's one-frame
  delay is not enough once the form sits below the list. While an edit is open it opens nothing new:
  it reveals the edit's name box, focused and selected, as that card's Edit press does.
- **Paycheck Apply** (from Try changes): it mounts the panel with the inset open (`initiallyOpen`).
  The existing on-mount focus of the date runs unchanged. The form now sits below the history, and
  the section's scroll restore runs after that focus, so one frame after the restore brings the
  date back into view when it is off-screen (the "+ Add card" ordering). The seed rides the tab
  switch's transition, so the mount never focuses inside a hidden tab.
- **Comp:** the seed chips, a review's "Add grant to this review" and the failed-check fixes that
  focus a grant field all open the grant inset first.
- **Links that only reach a card** land as today, one click short of the form. That is acceptable,
  and the guide says "**+ New account**" where it says to add one. These are Settings' `#accounts`,
  `#categories` and the others, Summary/Vesting → Manage, and the Summary empty card's "Add a
  profile".

## 2. Grammar additions (panels.css, after batch 1's grammar; committed with the hook)

| Class | What it is |
|---|---|
| `.form-inset[hidden]` | `display: none !important`. It outranks a page's `display` on the form. |
| `.form-inset-raised` | An inset placed straight in a `.card`. It uses `--surface-2` (the card's fill is `--surface`) and a card's padding. It comes after `.form-inset` so both win. |
| `.form-inset-head`, `.form-inset-mode` | The title row: the title (batch 1's `.form-inset-title`, on a heading one level under the card's own), then the mode in muted words. |
| `.form-group`, `.form-group-title` | A `fieldset` reset (no border, padding 0, `min-width: 0`), 0.85rem between groups. Its legend: 0.72rem, 600, muted, 0.35rem below. |
| `.form-fields` | `display: grid; grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr)); gap: 0.6rem 0.9rem; align-items: start`. |
| `.form-field`, `.form-field-wide`, `.form-field-note` | A label stacked over its control (gap 0.3rem, 0.78rem, muted). A field spanning the grid. A note under its control (0.74rem, muted, line-height 1.35). |
| `.form-inset .field-input…` | One height (2.2rem) for every control but a textarea. The UI font, start-aligned, for dates, words, pickers and textareas. |
| `.form-inset-foot` | `display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.75rem; margin-top: 0.9rem`. |
| `.form-inset-foot .error-banner` | `flex-basis: 100%; margin: 0`. A refused save's banner takes a line of its own under the buttons and status words. With its usual 0.75rem margin it stood the row 63px tall (added 2026-12-09 from the Cards review). |
| `.form-add-row` | The slot's row under a list: `margin-top: 0.6rem`. |
| `.form-add-row + .form-inset` | `margin-top: 0.6rem`. The inset takes the slot's place, so it takes the slot row's gap under the list; the row stays its sibling, hidden (added 2026-12-09 from the final review: Comp's two insets had sat flush on their tables, the other pages each carrying a copy). |

Each is pinned in `formGrammar.test.ts`.

## 3. The views

The lanes' plans carry the details: every test to update, every pin, and code. These sections fix
the decisions.

### 3.1 Paycheck → Profiles
- **Order:** rules line → history table → "+ New profile" → the inset. Its title is "New profile"
  with "starts as a copy of the latest profile" ("current" would misname a future-dated newest row),
  or "starts from the changes you tried" on an Apply mount until the form is next refilled from a
  row; or "Edit profile" with the row's date. The rules line's own sentences stay word for word.
- **Groups, in today's DOM order:**
  - "Pay": Effective date, Annual salary, Pay periods per year;
  - "Contributions": Traditional 401(k) %, Roth 401(k) %, After-tax 401(k) %, ESPP % (its note under
    it);
  - "Withholding & benefits": Withholding %, Dental & vision, HSA, HSA coverage;
  - then the two existing fieldsets, as groups;
  - then the "Withholding split (optional)" disclosure;
  - then Notes, spanning the full width.
- **Open rule:** the flag lives in ProfilesPanel. It starts open on an Apply mount, or with no rows.
- **The table:**
  - It gets the scroll-edge fade the page's `useScrollEdges` already drives, so the columns under the
    pinned actions show they continue.
  - `.paycheck-scroll` stays mounted from the first render.
  - The stale "twelve columns" comment becomes fifteen.
- **The 7 fields that appear only in the form** (match and employer HSA) stay reachable through Edit,
  as today.
- **Tests and the guide:**
  - About 30 tests type into the form straight after render. They first click "+ New profile".
  - The Apply and Edit tests stay as written.
  - The guide's "The form opens pre-filled…" and "Profiles opens with the form filled and focused"
    are rewritten into true sentences about "+ New profile".

### 3.2 Comp → Manage
- **Comp reviews:** the rules line only; its InfoHint carries the rest.
- **RSU grants:**
  - The order: rules line → table → "+ New grant" → the inset ("New grant" / "Edit grant").
  - Groups, in DOM order:
    - "Grant": Kind, Label, Review, Grant focal year;
    - "Terms": Grant date, Shares, Price at grant, Target value;
    - "Vesting": Vesting, Cliff % and Step % (only while Vesting is Custom), First vest, Vest rounding;
    - "Records": Award ID, Grant notes (wide).
  - The table gets the scroll-edge cue too.
  - A review's "Add grant to this review" and the seed chips open the inset first.
- **Vest-date exceptions:** the empty state or the list → "+ New exception" → an inset with one group
  of three fields.
- **Fixes:**
  - the stale "schedule below";
  - review notes cut under the sticky actions get the room the comment claims, or wrap.
- **Skeleton:** the Manage placeholder heights (334 / 604) are re-measured on the new layout. The
  controller does this in verification, with production data, and updates `skeletonMetrics` and its
  pins.

### 3.3 Credit cards → Manage
- **Card roster:**
  - The order: table → "+ New card" → the inset ("New card" / "Edit card").
  - Groups, in DOM order:
    - "Card & rewards": Card name, Annual fee, Rewards currency, Point value;
    - "Holders & account": Owner, Authorized users, Opened, Linked liability account;
    - then Card notes (wide).
  - The header "+ Add card" opens the inset (§1.6), through the same reveal as the slot and an Edit
    (`revealEditor`): the caret lands in Card name, and a kept draft's name is selected.
  - The roster's empty note "add your first card above" becomes "add your first card below". An
    empty roster shows the inset open in the slot's place (§1.2), so the note points at the form, not
    at a slot that is hidden. The scoped note ("no cards for this owner") says "add one below", where
    the slot does stand.
  - Deleting the card that is in edit keeps today's landing, the name box: the inset opens for
    adding before the form resets, where §1.2's fallback would close it.
- **Categories & weights:**
  - The order: table → "+ New category" → an inset with one group: Category name, Annual spend
    override, Spending category, Pin to card.
  - The seed button stays in the empty note.
  - Deleting the category that is in edit keeps today's landing the same way as the roster.
  - The page-level left-align rule (`CreditCardsPage.css:4-8`) is now covered by the grammar's
    inset rule. Remove it only where nothing outside the insets depends on it.
- **Fixes:**
  - the categories' action cell gets the roster's inner-div layout (56081b94), so the row lines line
    up;
  - the weight caption becomes a block line under the figure, in the UI font;
  - the Weight and Limit headers use the UI font;
  - the categories cap gets the bottom fade the table-scroll boxes use;
  - the status pills lose the badge's stray left margin.

### 3.4 Settings → Household
- **Household:**
  - The members list → "+ New member" → a one-field inset (Add member, Close).
  - The marriage date stays a visible setting under it, in a compact row: label, date box, "Save
    marriage date". Its two help lines stay inside `form.household-date`, where tests pin them.
  - The card no longer stretches the date form to its foot.
- **Portfolio accounts:** the footnote becomes the rules line above the table.
- **Spending categories:** rules line (§1.5) → table → "+ New category" → a one-field inset.
- **Accounts:**
  - rules line → table → "+ New account" → the inset (New account / Edit account);
  - one group: Account name, Group, Owner, Parent account, then "Component of the parent" on its own
    line;
  - validation's selectors still hold: the first input, `name="parent_account_id"`, the only
    checkbox.
- **Skeleton:** the placeholder heights (695 / 1114) are re-measured in verification, like Comp's.

## 4. Lanes, testing and verification
- **Foundation first.** The controller commits the hook, `FormAddSlot` and the grammar, all tested
  and pinned. Then four lanes run in parallel worktrees branched from that commit, one per view
  (§3.1–§3.4). Each lane edits its own page, its own CSS, its own tests and its own guide lines:
  - Paycheck and Comp: `src/guide/content/pages-income.tsx` (and `reference.tsx` for Paycheck);
  - Credit cards: `pages-tracking.tsx`;
  - Settings: `pages-planning.tsx` and `start.tsx`.
  No lane edits `panels.css`, the hook or the slot. A lane that needs a grammar change reports it
  instead.
- **TDD per lane.** Each new behaviour fails before its change:
  - the slot opens and closes;
  - an Edit opens, then closes;
  - an empty list opens;
  - entry points land;
  - focus never reaches `<body>`.
  Updated tests click "+ New …" before typing.
- **Tests that typed into the form.** Role queries skip `[hidden]`, but label queries still find
  hidden inputs. So a test that typed into an always-open form must now assert first that the inset
  is open (`form.hidden === false`). The Comp inventory found a test (CompPage.test.tsx:1286) that
  would still pass while typing into an invisible form. The suite runs without jest-dom: visibility
  is the `hidden` property, and focus is `document.activeElement`.
- **CSS pins** for each page's moved and removed rules.
- **The controller's verification** compares production's code with the branch on production data,
  read-only:
  - every list row, figure and order matches;
  - the forms' fields, ids, names and order match;
  - the visible-after-open check holds;
  - screenshots at 1440, 1280 and 1024, dark and light;
  - the skeleton heights are re-measured.
- **Gates:** full vitest, tsc (app and node), eslint, the build, the leak scan, and a whole-branch
  review.

## 5. Guide
- Steps that start "Type the **Account name**" (and similar) gain the slot first, e.g. "Click **+ New
  account**, then type the **Account name**".
- The guide's fence holds: every bold label exists in source.
- The `cards-add` step's "Manage opens with the name box focused" stays true (§1.6).
