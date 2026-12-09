# Credit cards → Manage: the list first, the form on demand (lane: cards) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redraw Credit cards → Manage so each card lists first and opens its add/edit form on demand: the card roster and Categories & weights each get a "+ New …" slot and a grouped inset. The header's "+ Add card" opens the roster's inset. The view's own fixes land too: the categories' action cells, the weight caption, the headers' font, the pills' margin and the cap's fade. All of it is cosmetic.

**Architecture:**
- Both panels wire the committed foundation (`useFormInset`, `FormAddSlot`, `FormInsetClose`, panels.css's form grammar) around the `<form>` they already own. The form never unmounts: closed is `hidden`. Its fields keep their ids, names and DOM order, and only gain group boundaries. Each panel hands the hook its form's own save flag, `saveState.status === 'saving'`, as `busy`, so a save in flight holds Close and Escape (Controller decisions, §10).
- `CardsPanel` exposes one imperative call, `openAdd()`, through a React 19 ref-as-prop. The page's header press sets a pending flag and switches the section. An effect declared after `useLocalSections` then runs `openAdd()` in a frame requested after LocalSections' own scroll-restore frame.
- The fixes are scoped CSS plus one inner `<div>` per categories action cell. The categories cap also reuses `useScrollEdges(…, 'xy')` for its bottom fade.

**Tech Stack:** React 19.2 (ref-as-prop), react-router 7, TypeScript, Vitest 3 + React Testing Library on jsdom (no jest-dom), plain CSS with design tokens.

---

## 0. Ground rules for whoever runs this plan

- **Where:** the lane's own worktree, branched from `feat/manage-redesign` at **ba97141f** or later. All paths below are relative to the repo root.
  - 0c4321e3 is the foundation: `useFormInset`, `FormAddSlot` with `label`, `FormInsetClose`, and the hook's focus hand-off.
  - 3143661b changes no code. It fixes the foot's order in spec §1.4, which every inset in this plan follows.
  - ba97141f gives `useFormInset` an optional `busy`: while a save is out, Close and Escape hold. 63fc02fc makes Close a quiet BusyButton while busy, and spec §1.2 now reads: each page passes its form's OWN save flag as `busy`, never a card-wide request count. Tasks 1 and 4 pass `saveState.status === 'saving'`.
  - The files this lane edits are the same at ba97141f as at 3143661b. This plan's code was run against ba97141f.
  - Batch 2's spec is `docs/superpowers/specs/2026-12-08-manage-tabs-redesign-design.md`. This lane is §3.3, and it uses §1–§2 and §5.
- **Implementer model:** opus (the user's standing rule for implementation subagents).
- **Hard rules (the user's):** the changes are cosmetic only. Nothing changes in:
  - stored data, API calls or payloads;
  - handler logic or validation;
  - ids, `name`s, or the accessible names of existing controls;
  - list order, or the DOM order of a form's fields;
  - any figure.

  Every existing focus move must still land, and no path may leave focus on `<body>`. Every sentence of help stays reachable.
- **Do not touch:**
  - `src/components/feedback/useFormInset.ts`, `src/components/feedback/FormAddSlot.tsx`, `src/components/panels.css`;
  - `src/guide/guideContent.test.ts`;
  - any other lane's guide steps.
- **Commands:** the shell is Git Bash.
  - Tests: `npx vitest run <files> --minWorkers=1 --maxWorkers=1`, naming files. Never the whole suite: the machine is memory-constrained.
  - Types: `npx tsc -p tsconfig.app.json --noEmit`. Never `tsc -b`.
  - Lint: `npx eslint <files>`.
  - One eslint **warning** is already there and stays: `react-refresh/only-export-components` at `CategoriesPanel.tsx`'s `export const SEED_CATEGORIES`. Errors must be zero.
- **No jest-dom.**
  - Shown means the `hidden` property; focus means `document.activeElement`.
  - Label queries (`getByLabelText`) DO find boxes inside a hidden form. Role queries skip hidden elements unless given `hidden: true`.
  - jsdom also lets `.focus()` land on a box inside a hidden form, which a browser would refuse.
  - So every test that types into a form first asserts `form.hidden === false`.
- **Fixtures:** the test file's own invented cards (Venture X, SavorOne, RH Gold), categories (Groceries, Dining, Rent) and people (Ed, Sam). Add no real names or figures.
- **No visual checks.** The controller verifies on production data; see "Layout risks" at the end.
- **Commits:** one per task, with the messages given. Never push.

## 1. The foundation this lane builds on (0c4321e3 and ba97141f, read-only)

- **`useFormInset({ formRef, editing, empty, initiallyOpen?, busy? })`** returns `{ shown, closable, busy, open, close, slotRef, formRef }`.
  - `shown = opened || editing || empty`, and `closable = shown && !editing && !empty`.
  - `open()` and `close()` commit in a `flushSync`. `close()` also focuses the slot.
  - The hook binds its own `useEscapeCancel(formRef, close, closable && !busy)`, so Escape closes the inset in add mode only, and not while a save is out.
  - An `empty` list latches the inset open.
  - **New in 0c4321e3:** the inset can hide while focus is still inside it, or after focus already fell to `<body>`. Examples: an edit's save, Cancel, or Escape. In those cases a layout effect hands focus to the slot (`preventScroll`). A page that already moved focus out of the form is left alone, and the page's later moves (the saved row's Edit, in its rAF) still land.
  - **New in ba97141f:** `busy` (optional, default `false`) is the page's own saving flag, handed back as `inset.busy`. Spec §1.2: "Each page passes its own saving flag as `busy` (the flag its submit button already disables on). … The flag is the page's existing one; nothing new is tracked."
- **`<FormAddSlot inset label="+ New card" draftKept onOpen />`** renders `div.form-add-row[hidden=shown] > button.button.form-add`.
  - Its text is `label`, plus " · draft kept" while `draftKept` holds.
  - A press calls `open()`, then `onOpen()`, or `revealEditor(form)` when no `onOpen` is given.
- **`<FormInsetClose inset what="new card" />`** renders only while `closable`: the text "Close", with the accessible name "Close the new card form". Since ba97141f it is natively `disabled` while `inset.busy`.
- **The grammar** (panels.css, pinned by `formGrammar.test.ts`) provides:
  - `.form-inset`, `.form-inset-raised` and `.form-inset[hidden] { display: none !important }`;
  - `.form-inset-head`, `.form-inset-title` and `.form-inset-mode`;
  - `.form-group`, `.form-group-title`, `.form-fields`, `.form-field`, `.form-field-wide` and `.form-field-note`;
  - one height for every box (2.2rem);
  - the UI font, start-aligned, for `input.field-input:not([inputmode])`, `select.field-input` and `textarea.field-input` inside `.form-inset`;
  - `.form-inset-foot` and `.form-add-row`.
- **Spec §1.3 (amended in 0c4321e3):** an inset with ONE group has no fieldset and no legend. Its fields sit straight in a `.form-fields` grid, and the inset's title names them.
- **Spec §1.4 (amended in 3143661b):** the foot's order in every inset is the submit, then Cancel (edit mode), then Close (add mode), then the status text. The status text is a failure's sentence (`FeedBanner`), or "Unsaved changes" / "Saved ✓" (`SaveStatus`). The two never show together: `SaveStatus` renders only while `error === null`.
  - Today both panels put `FeedBanner` first and `SaveStatus` between the submit and Cancel. Tasks 1 and 4 move them after the buttons.
  - The keyboard order does not change. The three buttons keep their relative order, and the two status elements are not focusable.

## 2. What the code does today (verified on the branch; the files this lane touches are unchanged since 3bf1b8fd)

**`src/components/creditcards/CardsPanel.tsx`**
- Imports and state:
  - `:1` imports `{ useRef, useState }`.
  - `:94` computes `saveState` from an inline dirty check.
  - `:97` holds `editingRef`.
- Focus and editing helpers:
  - `:102-:108` `focusRow`. Its no-row fallback (`:104`) focuses the form's first input.
  - `:109-:117` `resetForm` focuses that input first, to blur an AmountInput.
  - `:118-:122` `cancelEdit`; `:123` the edit's `useEscapeCancel`.
  - `:125-:129` the request counter: a comment, then `const { busy, track } = useRequestCount()`. `busy` is up while any request the panel runs through `track` is out: a save with its reload, a delete and its Undo, a reorder's PUT. `submit` returns early while it is up, and the submit button is `aria-disabled` by it. It is NOT the inset's `busy` (§10): that is the form's own `saveState`.
  - `:158` `cardById`.
  - `:187-:203` `startEdit` commits `editingId` in a `flushSync`, then calls `revealEditor(formRef.current, '#card-name')`.
- Delete:
  - `:326-:343` `remove()`. Its `onDeleted` resets the form when the deleted card is the one in edit. Its `focusAfter` tries the next row's Edit, else the previous row's, else the form's first input.
- Markup, top to bottom:
  - `:449-:579` the 9-field `<form className="roster-form">`, always open, ABOVE the table. Its last child, `div.roster-form-actions` (`:562-:578`), holds `FeedBanner`, the submit ("Add card" / "Save card"), `SaveStatus`, then Cancel while editing. Card notes is `label.span-2` (`:554`);
  - `:580` the scope hint (`p.drill-hint`);
  - `:581-:682` the empty note (`:582`, "…add your first card above.") or the table;
  - `:685-:691` the undated-card nudge;
  - `:692` `</section>`.

**`src/components/creditcards/CategoriesPanel.tsx`**
- The panel mirrors CardsPanel, with the same helpers at these lines:

  | Item | Line(s) |
  |---|---|
  | `saveState` | `:102` |
  | `editingRef` | `:105` |
  | `focusRow` fallback | `:112` |
  | `cancelEdit` | `:126-:130` |
  | `useEscapeCancel` | `:131` |
  | the request counter, `const { busy, track } = useRequestCount()` with its comment | `:133-:137` |
  | `categoryById` | `:166` |
  | `onDeleted` / `focusAfter` | `:273-:278` |

- Markup, top to bottom:
  - `:433-:440` the empty note, with the seed button;
  - `:441-:515` the 4-field `<form className="categories-form">`, always open, ABOVE the table. Its `div.categories-form-actions` (`:498-:514`) holds the same four elements in the same order as the roster's. The seed button's failure ("Seeding failed") also shows through this form's `FeedBanner`;
  - `:516-:608` the table inside `div.categories-scroll` (`:526`), with `td.row-actions` at `:569`.

**`src/pages/CreditCardsPage.tsx`**
- `:73` `const views = useLocalSections(...)`.
- `:357-:362` the header's "+ Add card": `onClick={() => { views.setSection('manage', { removeParams: ['card'] }); requestAnimationFrame(() => document.getElementById('card-name')?.focus()) }}`.
- `:522-:541` the Manage panel. It mounts `CardsPanel` only when `cards !== null` (`:523`) and `CategoriesPanel` only when `categories !== null` (`:532`). A seeded snapshot fills both before the first paint.
  - So inside each panel an empty `cards` or `categories` prop is a LOADED empty list. That makes `empty: cards.length === 0` the spec's "empty only once loaded".

**`src/components/shell/LocalSections.tsx`**, the scroll restore the header entry must wait for:
- `setSection` (`:51-:58`) records `positions.set(section, window.scrollY)`. It then navigates with `preventScrollReset: true`.
  - With a non-empty `removeParams` it navigates even when the section is already current (`:52`).
- Its effect (`:69-:141`) is keyed on `[location.key, address, section, targetId, navigationType, preserveHashPosition]`. On the commit that switches, it requests ONE animation frame (`:113`).
  - In that frame, with no hash target, a section change scrolls to that section's remembered depth (`:136-:137`: `window.scrollTo({ top: positions.get(section) ?? 0, behavior: 'instant' })`, only when `scrollY` differs).
- Today's header press requests its own frame inside the click, BEFORE the commit, so its focus runs FIRST. The restore then scrolls the page to Manage's remembered depth (the top on a first visit), away from the focused box.
- Passive effects run in declaration order, and rAF callbacks run in request order. So a page effect declared AFTER `useLocalSections` that requests a frame on the same commit gets its frame AFTER the restore's. That is the wait Task 3 uses. No guessed timeout.

**`src/components/creditcards/roster.css`**
- `:5-:36` the form's own grid, its labels, `.span-2`, `.roster-form-actions`, and a word-box rule (left-aligned UI font for plain inputs and pickers).
- `:61-:65` a `@media (max-width: 900px)` rule for the form grid.
- `:37-:60` the table's rules, kept.

**`src/components/creditcards/categories.css`**
- `:1-:18` the form's grid, its labels and `.categories-form-actions`.
- `:52-:56` a `@media (max-width: 900px)` rule for the form grid.
- `:41-:44` `.categories-table .row-actions { display: flex }` on the `td` itself. This is the 4–5 px misalignment the spec names: the cell stops being a table cell.

**`src/pages/CreditCardsPage.css`**, `:4-:8`:
- The page-wide word-box rule (`.credit-cards-page input.field-input:not([inputmode]):not([type]), .credit-cards-page select.field-input`). It **stays**, untouched:
  - `CardDetail.tsx:438` (Credit label) and `CardDetail.tsx:544` (Limit note) depend on it;
  - so does `RewardsMatrix.tsx:416` (Condition note).
- Inside the insets it agrees with the grammar: `left` equals `start` in this LTR app, and both set `font-family: inherit`. Spec §3.3 says to remove it "only where nothing outside the insets depends on it". Here something does.

**Commit 56081b94** (`git show 56081b94 -- src/components/creditcards/`):
- It wrapped the roster's three row buttons in `<div className="roster-actions">` inside `td.row-actions`.
- It moved the flex rule from `.roster-table .row-actions` to `.roster-table .roster-actions`.
- Task 5 gives the categories table the same treatment.

## 3. File map

| File | Task | What changes |
|---|---|---|
| `src/components/creditcards/CardsPanel.tsx` | 1, 2, 3 | T1: the slot and the inset, with head, 2 titled groups + the notes group, the foot in §1.4's order with Close, the empty note's "below", and `useFormInset` with a hoisted `dirty` and `busy: saveState.status === 'saving'`. T2: `formFallback` for `focusRow` and `focusAfter`; `open()` before the reset when the card in edit is deleted. T3: `CardsPanelHandle.openAdd()` via ref-as-prop. |
| `src/components/creditcards/roster.css` | 1, 5 | T1: the old form rules and the `@media` block go; `.roster-form { margin-top: 0.6rem }` stays. T5: `th.num` in the UI font, and the status pill without the badge's left margin. |
| `src/pages/CreditCardsPage.tsx` | 3 | The header press sets a pending flag and switches the section. An effect after `useLocalSections` calls `openAdd()` one frame after the restore's frame. The `ref` goes on `<CardsPanel>`. |
| `src/components/creditcards/CategoriesPanel.tsx` | 4, 5 | T4: the slot and the one-group inset, with head, `.form-fields` straight in the form, the foot in §1.4's order with Close; `useFormInset` with `busy: saveState.status === 'saving'`, `formFallback`, and `open()` before the reset on deleting the row in edit. T5: `div.categories-actions` inside each action cell, and `useScrollEdges(scrollRef, …, 'xy')` on `.categories-scroll`. |
| `src/components/creditcards/categories.css` | 4, 5 | T4: the old form rules and the `@media` block go; `.categories-form { margin-top: 0.6rem }` stays. T5: the inner action box, the caption as a block line in the UI font, `th.num` in the UI font, the pill margin, and the cap's bottom fade with its reduced-motion, forced-colors and print rules. |
| `src/guide/content/pages-tracking.tsx` | 6 | Only the Credit cards steps `cards-add`, `cards-opened-date`, `cards-owner` and `cards-category-add`. |
| `src/pages/CreditCardsPage.test.tsx` | 1–5 | The shared helpers, five new describes, `renderManage(entry)`, and the existing-test edits in §4. |
| `src/components/creditcards/manageCss.test.ts` (new) | 1, 4, 5 | CSS pins for roster.css, categories.css and the page rule that stays. |
| `src/guide/cardsGuide.test.ts` (new) | 6 | Copy pins for the four rewritten steps, in the pattern of `esppGuide.test.ts` and `filingGuide.test.ts`. |

Not touched: `src/pages/CreditCardsPage.css`, `src/components/feedback/*`, `src/components/panels.css`, `src/guide/guideContent.test.ts`, `src/components/paletteRegistry*.ts`.

## 4. Existing tests this lane changes (found by grep, not estimated)

Search used: every query of a form label, the form's buttons, its ids, its classes, the empty notes and the scope hint in `src/pages/CreditCardsPage.test.tsx`:
```
grep -n "'Card name'\|'Annual fee'\|Rewards currency\|Point value\|'Owner'\|Authorized users\|'Opened'\|Linked liability\|Card notes\|Category name\|Annual spend override\|Spending category (for\|Pin to card\|'Add card'\|'Add category'\|'Save card'\|'Save category'\|Cancel the card edit\|Cancel the category edit\|card-name\|reward-category\|Seeding failed\|Start with the spreadsheet\|roster-form\|categories-form\|empty-note\|drill-hint" src/pages/CreditCardsPage.test.tsx
```
Also searched across `src/` for other tests that name these panels, classes or ids (`CardsPanel`, `CategoriesPanel`, `roster.css`, `categories.css`, `#card-name`, `.categories-scroll`). Three matched besides the page test, and none needs a change:
- `src/components/tableScrollCss.test.ts:135` pins index.css's print release, which lists `.categories-scroll`. Unchanged.
- `src/focusCss.test.ts:62` lists `.categories-scroll` as a focus-ring container. Unchanged.
- `src/components/paletteRegistry.test.ts:140` ranks `guide:cards-add` first for "add a card". It stays true and is re-run in Task 6.

The changes, by test (line numbers are the test's `it(` on the branch today):

| # | Test (line) | Why it is affected | Exact change | Task |
|---|---|---|---|---|
| 1 | `roster edit preserves is_active and sort_order on the full-replace PATCH` (:662) | Types into the form after an Edit. | After `fireEvent.click(screen.getByRole('button', { name: 'Edit Venture X' }))`, add `// An Edit shows the inset (2026-12-08 manage tabs redesign spec §1.2).` and `expect(rosterForm().hidden).toBe(false)`. | 1 |
| 2 | `roster add flow POSTs the full card body with defaults filled` (:683) | Types into the add form straight after render. | After `await screen.findByText('Card roster')`, add `// The add form opens on demand under the roster (2026-12-08 manage tabs redesign spec §3.3).` and `expect(openInset('card').hidden).toBe(false)`. | 1 |
| 3 | `shows the owner per row and defaults a NEW card to the primary person` (:954) | Reads the add form's Owner. | Extend the comment before `const select = …` (see Task 1 Step 2). Add `expect(openInset('card').hidden).toBe(false)` before it. | 1 |
| 4 | `sends person_id on create and leaves primary_holder alone` (:970) | Types into the add form. | After `await screen.findByText('Card roster')`, add `expect(openInset('card').hidden).toBe(false)`. | 1 |
| 5 | `partitions person and shared cards in Manage and starts All despite an old saved owner` (:1021) | Reads the add form's Owner after the chip loop. | After the `for` loop, add `// The add form opens on demand (2026-12-08 manage tabs redesign spec §3.3).` and `expect(openInset('card').hidden).toBe(false)`. | 1 |
| 6 | `scopes the matrix, KPIs, credit lines and Manage roster to the chosen owner` (:1038) | Reads the add form's Owner. | Before `expect((screen.getByLabelText('Owner', …)).value).toBe('2')`, add `expect(openInset('card').hidden).toBe(false)`. | 1 |
| 7 | `an edit after a reorder sends the card's renumbered sort_order, never the one it loaded with` (:1961) | Types into the form after an Edit. | After the `Edit Venture X` click, add `// An Edit shows the inset (2026-12-08 manage tabs redesign spec §1.2).` and `expect(rosterForm().hidden).toBe(false)`. | 1 |
| 8–9 | `focuses the named invalid field in the %s editor` (:2201, `it.each`, two cases: RH Gold and Rent) | Types into the form after an Edit. | After `const field = screen.getByLabelText(label)`, add `// An Edit shows its inset (2026-12-08 manage tabs redesign spec §1.2).` and `expect(field.closest('form')?.hidden).toBe(false)`. | 1 |
| 10–11 | `reveals the %s editor and returns focus on Escape` (:2215, `it.each`, two cases) | The Edit shows the inset; Escape now also closes it. | Task 1: after `const input = screen.getByLabelText(label)`, add `// An Edit shows its inset (2026-12-08 manage tabs redesign spec §1.2).` and `expect(input.closest('form')?.hidden).toBe(false)`. Task 4: after `expect(document.activeElement).toBe(edit)`, add `// The inset was closed before the Edit, so it closes again (spec §1.2).` and `expect(input.closest('form')?.hidden).toBe(true)`. This fails for the Rent case until Task 4. | 1, 4 |
| 12 | `retains an unfinished card edit across tasks and Add card opens management` (:1148) | The header press must now open the inset and land the caret, and the draft must survive with the inset still open. | See Task 3 Step 1: wait for focus in Card name, assert the inset is open, and assert it is still open back on Manage. | 3 |
| 13 | `a new category names no position — the server appends it after the last row` (:1643) | Types into the category add form straight after render. | After `await screen.findByText('Categories & weights')`, add `// The add form opens on demand under the list (2026-12-08 manage tabs redesign spec §3.3).` and `expect(openInset('category').hidden).toBe(false)`. | 4 |

That is **11 test declarations (13 cases)**. Three more were checked and need **no change**:
- `empty state: no categories → the seed button renders` (:844): the seed button stays in the empty note, and `/No cards yet/` still matches the new note.
- `opens rewards first and makes line history and management reachable` (:1131): its `expectInDocumentOrder(roster, categories)` compares the two `h2`s, which keep their order.
- `gives a lone card a disabled grip, and an empty roster no table at all (spec §9)` (:1705, `/No cards yet/` at :1714): the regex still matches.

The drag-retirement pins (:1349-:1367) and the table class pins (:1285, :1680) are untouched, because the tables do not change class.

## 5. How the tasks run

- Six tasks, in order. Each ends green and with a commit.
- **Do not stop between Task 1 and Task 3 and ship.** From Task 1 until Task 3 lands, the header's "+ Add card" still runs today's code, which focuses `#card-name` inside the now-hidden form. jsdom allows that focus; a browser refuses it and leaves the caret where it was.
- A red run's "Expected" lists every test that fails and its message. A test named under "Guards" passes both before and after the change: it is there so a later change cannot break it silently.
- Test counts, for orientation:

  | File | Before | After T1 | After T2 | After T3 | After T4 | After T5 | After T6 |
  |---|---|---|---|---|---|---|---|
  | `src/pages/CreditCardsPage.test.tsx` | 105 | 118 | 123 | 126 | 137 | 139 | 139 |
  | `src/components/creditcards/manageCss.test.ts` | — | 3 | 3 | 3 | 4 | 9 | 9 |
  | `src/guide/cardsGuide.test.ts` | — | — | — | — | — | — | 3 |

---

### Task 1: The card roster — the "+ New card" slot and the grouped inset

**Files:**
- Modify: `src/components/creditcards/CardsPanel.tsx`: the imports (`:12-:15`), the state (`:93-:97`), after `cardById` (`:158`), the form (`:449-:579`), the empty note (`:582`), and after the undated-card nudge (`:685-:691`)
- Modify: `src/components/creditcards/roster.css`: `:5-:36` and `:61-:65` go
- Modify: `src/pages/CreditCardsPage.test.tsx`: the helpers after `:301`, the Task 1 parts of §4 rows 1–11, and a new `describe` at the end
- Create: `src/components/creditcards/manageCss.test.ts`

**What it does** (spec §1.1–§1.4, §3.3):
- **Layout.** The roster lists first. The "+ New card" slot stands under it, after the undated-card nudge, because the nudge belongs to the list it counts. The existing `<form>` becomes the inset in the slot's place, `hidden` while closed. It never unmounts.
- **When it shows.** `useFormInset` shows the form:
  - for adding, from the slot;
  - for an Edit (`editing: editingId !== null`);
  - as an empty roster's state (`empty: cards.length === 0`). This is "empty only once loaded": the page mounts this panel only once `cards !== null`.
  - `initiallyOpen` is not used. This view has no mount that must open the form.
- **A save in flight holds the inset** (spec §1.2, as amended in ba97141f and 63fc02fc). The hook takes `busy: saveState.status === 'saving'`, the form's own save. While it is up, Close goes quiet (a BusyButton: `aria-disabled`, the press swallowed), and Escape does nothing. So "Saving…", then "Saved ✓" or a failure's sentence, stays on screen in the foot.
  - Nothing new is tracked, and no hook moves. The panel's request counter stays where it is and keeps its own readers.
  - A delete, its Undo and a reorder's PUT put no status in this foot, so they do not hold Close.
- **The head.** "New card" or "Edit card". While editing, the mode names the card as stored (`editedCard.name`), not the draft's typed name.
- **The groups**, in DOM order:
  - **Card & rewards:** Card name, Annual fee, Rewards currency, Point value (¢).
  - **Holders & account:** Owner, Authorized users, Opened, Linked liability account.
  - An untitled `div.form-group`, holding Card notes across the grid. `form-field-wide` replaces `span-2`.
- **The foot**, in §1.4's order:
  - the submit, unchanged;
  - Cancel while editing;
  - `<FormInsetClose inset={inset} what="new card" />` while adding;
  - `FeedBanner`, then `SaveStatus`.
- **The slot.**
  - Its `onOpen` is the Edit's own reveal: `revealEditor(formRef.current, '#card-name')`.
  - `draftKept={editingId === null && dirty}`. Only an add draft is "kept": while an edit is open the inset shows, so the slot is hidden anyway.
- **The empty notes** say "below".
- **Untouched:**
  - every control's id, name, props, handlers and DOM order;
  - `submit`, `startEdit`, `cancelEdit`, `resetForm`, and the edit's own `useEscapeCancel`.

- [ ] **Step 1: Add the shared helpers to the page test**

In `src/pages/CreditCardsPage.test.tsx`, find `rowIds`:

```tsx
/** A table's row ids, top to bottom, as rendered. */
const rowIds = (table: '.roster-table' | '.categories-table') =>
  [...document.querySelectorAll(`${table} tbody tr`)].map((row) => row.getAttribute('data-reorder-id'))
```

After it, insert one blank line and then this block, so that one blank line still separates it from `serveCategories`'s doc comment below:

```tsx
// ── The inset forms (2026-12-08 manage tabs redesign spec §1, §3.3) ─────────────────────────────
// No jest-dom: shown is the `hidden` property, and focus is document.activeElement.

/** The card roster's add/edit form: the inset under the roster. */
const rosterForm = () => document.querySelector<HTMLFormElement>('form.roster-form')!
/** Categories & weights' add/edit form: the inset under its table. */
const categoriesForm = () => document.querySelector<HTMLFormElement>('form.categories-form')!
/** A "+ New …" slot by its whole name ("+ New card", "+ New card · draft kept"), shown or not: its
 *  row hides while the inset stands in its place. */
const slot = (name: string) => screen.getByRole('button', { name, hidden: true })
/** Press a view's "+ New …" slot and answer the form it opens, for the caller to check that it
 *  shows: a label query finds a box in a hidden form too (spec §4). */
function openInset(thing: 'card' | 'category'): HTMLFormElement {
  fireEvent.click(screen.getByRole('button', { name: `+ New ${thing}` }))
  return thing === 'card' ? rosterForm() : categoriesForm()
}
/** A label's own words: its first text node, without the option text a select inside it adds. */
const labelWords = (label: Element) => label.firstChild?.textContent?.trim()
/** A foot's children in DOM order, each by the words it is known by: a button by its accessible
 *  name, the status text by its own words. */
const footOrder = (foot: Element) =>
  [...foot.children].map((child) => child.getAttribute('aria-label') ?? child.textContent)
```

`categoriesForm` is used from Task 4, but `openInset` already reads it, so the lint is clean now.

- [ ] **Step 2: Open the form before the existing tests use it (§4 rows 1–11, the Task 1 parts)**

Each edit adds lines and changes nothing else. Every old block below occurs exactly once in the file.

**Row 1**, `roster edit preserves is_active and sort_order on the full-replace PATCH`. A guard: it passes before and after. Replace

```tsx
    fireEvent.click(screen.getByRole('button', { name: 'Edit Venture X' }))
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Venture X Prime' } })
```

with

```tsx
    fireEvent.click(screen.getByRole('button', { name: 'Edit Venture X' }))
    // An Edit shows the inset (2026-12-08 manage tabs redesign spec §1.2).
    expect(rosterForm().hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Venture X Prime' } })
```

**Row 2**, `roster add flow POSTs the full card body with defaults filled`. Replace

```tsx
    await screen.findByText('Card roster')
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'BILT' } })
```

with

```tsx
    await screen.findByText('Card roster')
    // The add form opens on demand under the roster (2026-12-08 manage tabs redesign spec §3.3).
    expect(openInset('card').hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'BILT' } })
```

**Row 3**, `shows the owner per row and defaults a NEW card to the primary person`. Replace

```tsx
    // labelled "Whose", but the selector is the durable way to name this box.
    const select = screen.getByLabelText('Owner', { selector: 'select' }) as HTMLSelectElement
```

with

```tsx
    // labelled "Whose", but the selector is the durable way to name this box. The add form opens
    // on demand (2026-12-08 manage tabs redesign spec §3.3), so it is opened first.
    expect(openInset('card').hidden).toBe(false)
    const select = screen.getByLabelText('Owner', { selector: 'select' }) as HTMLSelectElement
```

**Row 4**, `sends person_id on create and leaves primary_holder alone`. Replace

```tsx
    await screen.findByText('Card roster')
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Blue Cash' } })
```

with

```tsx
    await screen.findByText('Card roster')
    expect(openInset('card').hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Blue Cash' } })
```

**Row 5**, `partitions person and shared cards in Manage and starts All despite an old saved owner`. Replace

```tsx
      expect(rowNames()).toEqual([expected])
    }
    expect((screen.getByLabelText('Owner', { selector: 'select' }) as HTMLSelectElement).value).toBe('')
```

with

```tsx
      expect(rowNames()).toEqual([expected])
    }
    // The add form opens on demand (2026-12-08 manage tabs redesign spec §3.3).
    expect(openInset('card').hidden).toBe(false)
    expect((screen.getByLabelText('Owner', { selector: 'select' }) as HTMLSelectElement).value).toBe('')
```

**Row 6**, `scopes the matrix, KPIs, credit lines and Manage roster to the chosen owner`. Replace

```tsx
    expect(screen.getByRole('button', { name: 'Edit RH Gold' })).toBeTruthy()
    expect((screen.getByLabelText('Owner', { selector: 'select' }) as HTMLSelectElement).value).toBe('2')
```

with

```tsx
    expect(screen.getByRole('button', { name: 'Edit RH Gold' })).toBeTruthy()
    expect(openInset('card').hidden).toBe(false)
    expect((screen.getByLabelText('Owner', { selector: 'select' }) as HTMLSelectElement).value).toBe('2')
```

**Row 7**, `an edit after a reorder sends the card's renumbered sort_order, never the one it loaded with`. A guard. Replace

```tsx
    fireEvent.click(screen.getByRole('button', { name: 'Edit Venture X' }))
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Updated after reorder' } })
```

with

```tsx
    fireEvent.click(screen.getByRole('button', { name: 'Edit Venture X' }))
    // An Edit shows the inset (2026-12-08 manage tabs redesign spec §1.2).
    expect(rosterForm().hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Updated after reorder' } })
```

**Rows 8–9**, `focuses the named invalid field in the %s editor` (`it.each`, the RH Gold and Rent cases). A guard. Replace

```tsx
    const field = screen.getByLabelText(label)
    fireEvent.change(field, { target: { value: invalid } })
```

with

```tsx
    const field = screen.getByLabelText(label)
    // An Edit shows its inset (2026-12-08 manage tabs redesign spec §1.2).
    expect(field.closest('form')?.hidden).toBe(false)
    fireEvent.change(field, { target: { value: invalid } })
```

**Rows 10–11**, `reveals the %s editor and returns focus on Escape` (`it.each`, two cases). The Task 1 part is a guard; the Escape part comes in Task 4. Replace

```tsx
    const input = screen.getByLabelText(label)
    expect(document.activeElement).toBe(input)
```

with

```tsx
    const input = screen.getByLabelText(label)
    // An Edit shows its inset (2026-12-08 manage tabs redesign spec §1.2).
    expect(input.closest('form')?.hidden).toBe(false)
    expect(document.activeElement).toBe(input)
```

- [ ] **Step 3: Write the roster's inset tests**

Append this at the end of `src/pages/CreditCardsPage.test.tsx`, after the closing `})` of `describe('Polish L7 — card details', …)`, with one blank line before it:

```tsx
describe('CreditCardsPage — the card roster: the list first, the form on demand (2026-12-08 manage tabs redesign spec §3.3)', () => {
  it('puts the roster first and a "+ New card" slot under it, with the form closed', async () => {
    renderManage()
    await screen.findByText('Card roster')
    const form = rosterForm()
    expect(form.hidden).toBe(true)
    expect(form.className).toBe('roster-form form-inset form-inset-raised')
    const add = slot('+ New card')
    expect([...add.classList]).toEqual(['button', 'form-add'])
    expect(add.parentElement?.hidden).toBe(false)
    // The nudge belongs to the list it counts, so it stays under the table, above the slot.
    expectInDocumentOrder(
      document.querySelector('.roster-table')!,
      screen.getByText(/2 active cards have no opened date/),
      add,
      form,
    )
  })

  it('waits for the roster to load: nothing opens while the cards are still on their way', () => {
    vi.mocked(fetchCreditCards).mockReturnValue(new Promise<never>(() => {}))
    renderManage()
    expect(document.querySelector('form.roster-form')).toBeNull()
    expect(screen.queryByRole('button', { name: '+ New card', hidden: true })).toBeNull()
  })

  it('opens from the slot as "New card" with the caret in Card name', async () => {
    renderManage()
    await screen.findByText('Card roster')
    const form = openInset('card')
    expect(form.hidden).toBe(false)
    expect(slot('+ New card').parentElement?.hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByLabelText('Card name'))
    expect(form.querySelector(':scope > .form-inset-head > h3.form-inset-title')?.textContent).toBe('New card')
    expect(form.querySelector('.form-inset-mode')).toBeNull()
  })

  it('groups the nine fields in the order they are typed: Card & rewards, Holders & account, then the notes across', async () => {
    renderManage()
    await screen.findByText('Card roster')
    const form = openInset('card')
    const groups = [...form.querySelectorAll(':scope > .form-group')]
    expect(groups.map((group) => group.tagName)).toEqual(['FIELDSET', 'FIELDSET', 'DIV'])
    expect(groups.map((group) => group.querySelector(':scope > legend.form-group-title')?.textContent ?? null)).toEqual([
      'Card & rewards',
      'Holders & account',
      null,
    ])
    const fields = (group: Element) => [...group.querySelectorAll(':scope > .form-fields > label.form-field')].map(labelWords)
    expect(fields(groups[0])).toEqual(['Card name', 'Annual fee', 'Rewards currency', 'Point value (¢)'])
    expect(fields(groups[1])).toEqual(['Owner', 'Authorized users', 'Opened', 'Linked liability account'])
    expect(fields(groups[2])).toEqual(['Card notes'])
    expect(groups[2].querySelector('label')?.className).toBe('form-field form-field-wide')
    // Grouping adds boundaries only: the boxes run in today's order, the name box first.
    expect([...form.querySelectorAll('label')].map(labelWords)).toEqual([
      'Card name', 'Annual fee', 'Rewards currency', 'Point value (¢)',
      'Owner', 'Authorized users', 'Opened', 'Linked liability account', 'Card notes',
    ])
    expect(form.querySelector('input')?.id).toBe('card-name')
  })

  it('keeps the submit, Cancel and the status in the foot — the buttons first — and offers Close only while adding', async () => {
    renderManage()
    await screen.findByText('Card roster')
    const form = openInset('card')
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    expect(form.lastElementChild).toBe(foot)
    expect(within(foot).getByRole('button', { name: 'Add card' }).getAttribute('type')).toBe('submit')
    const close = within(foot).getByRole('button', { name: 'Close the new card form' })
    expect(close.className).toBe('button')
    expect(close.getAttribute('type')).toBe('button')
    // The order in every inset (spec §1.4): the submit, Cancel (edit mode), Close (add mode), then
    // the status text — "Unsaved changes", or a failure's sentence in its place.
    expect(footOrder(foot)).toEqual(['Add card', 'Close the new card form'])
    fireEvent.change(screen.getByLabelText('Authorized users'), { target: { value: 'Pat' } })
    expect(footOrder(foot)).toEqual(['Add card', 'Close the new card form', 'Unsaved changes'])
    fireEvent.click(within(foot).getByRole('button', { name: 'Add card' }))
    expect(footOrder(foot)).toEqual(['Add card', 'Close the new card form', 'Card name is required'])
    fireEvent.click(screen.getByRole('button', { name: 'Edit SavorOne' }))
    expect(footOrder(foot)).toEqual(['Save card', 'Cancel the card edit'])
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Dining card' } })
    expect(footOrder(foot)).toEqual(['Save card', 'Cancel the card edit', 'Unsaved changes'])
  })

  it('closes on Close with the draft kept, the caret back on the slot that now says so', async () => {
    renderManage()
    await screen.findByText('Card roster')
    expect(openInset('card').hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Draft card' } })
    fireEvent.click(within(rosterForm()).getByRole('button', { name: 'Close the new card form' }))
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card · draft kept'))
    fireEvent.click(slot('+ New card · draft kept'))
    expect(rosterForm().hidden).toBe(false)
    expect((screen.getByLabelText('Card name') as HTMLInputElement).value).toBe('Draft card')
  })

  it('closes on Escape while adding, the way Close does', async () => {
    renderManage()
    await screen.findByText('Card roster')
    expect(openInset('card').hidden).toBe(false)
    fireEvent.keyDown(screen.getByLabelText('Card name'), { key: 'Escape' })
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card'))
  })

  it('holds Close and Escape while the add is out, so its status or error is never put away unseen', async () => {
    // The POST is held, so the save is still out while Close and Escape are tried (spec §1.2).
    let answer: (card: CreditCardOut) => void = () => {}
    vi.mocked(createCreditCard).mockReturnValue(new Promise((resolve) => { answer = resolve }))
    renderManage()
    await screen.findByText('Card roster')
    const form = openInset('card')
    expect(form.hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Blue Cash' } })
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    const close = within(foot).getByRole('button', { name: 'Close the new card form' })
    fireEvent.click(within(foot).getByRole('button', { name: 'Add card' }))
    fireEvent.click(close)
    fireEvent.keyDown(screen.getByLabelText('Card name'), { key: 'Escape' })
    expect(rosterForm().hidden).toBe(false)
    expect(footOrder(foot)).toEqual(['Add card', 'Close the new card form', 'Saving…'])
    await act(async () => answer(vx({ id: 4, name: 'Blue Cash', slug: 'blue-cash' })))
    await waitFor(() => expect(footOrder(foot)).toEqual(['Add card', 'Close the new card form', 'Saved ✓']))
    fireEvent.click(close)
    expect(rosterForm().hidden).toBe(true)
  })

  it('shows the form for an Edit as "Edit card" naming the card, and closes it again when the edit ends', async () => {
    renderManage()
    const edit = await screen.findByRole('button', { name: 'Edit SavorOne' })
    fireEvent.click(edit)
    const form = rosterForm()
    expect(form.hidden).toBe(false)
    expect(document.activeElement).toBe(screen.getByLabelText('Card name'))
    expect(form.querySelector('.form-inset-title')?.textContent).toBe('Edit card')
    expect(form.querySelector('.form-inset-mode')?.textContent).toBe('SavorOne')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the card edit' }))
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(edit)
    expect(slot('+ New card').parentElement?.hidden).toBe(false)
  })

  it('stays open in add mode when the edit began with the inset open for adding', async () => {
    renderManage()
    await screen.findByText('Card roster')
    expect(openInset('card').hidden).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Edit SavorOne' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the card edit' }))
    expect(rosterForm().hidden).toBe(false)
    expect(rosterForm().querySelector('.form-inset-title')?.textContent).toBe('New card')
  })

  it('never leaves the caret on <body> when an edit is saved: the slot holds it until the saved row’s Edit takes it', async () => {
    vi.mocked(updateCreditCard).mockResolvedValue(SAVOR)
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SavorOne' }))
    expect(rosterForm().hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Card notes'), { target: { value: 'Groceries and dining' } })
    // The save's reload is held, so the moment between the edit's end and the saved row's focus stays put.
    let land: (cards: CreditCardOut[]) => void = () => {}
    vi.mocked(fetchCreditCards).mockReturnValue(new Promise((resolve) => { land = resolve }))
    const save = screen.getByRole('button', { name: 'Save card' })
    save.focus()
    fireEvent.click(save)
    await waitFor(() => expect(rosterForm().hidden).toBe(true))
    expect(document.activeElement).toBe(slot('+ New card'))
    await act(async () => land([vx(), SAVOR, RH]))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit SavorOne' })))
  })

  it('shows the form as an empty roster’s state — no slot, no Close — and keeps it open once the first card lands', async () => {
    serveCards([])
    vi.mocked(createCreditCard).mockResolvedValue(vx())
    renderManage()
    const note = await screen.findByText('No cards yet — add your first card below.')
    expect(rosterForm().hidden).toBe(false)
    expectInDocumentOrder(note, rosterForm())
    expect(slot('+ New card').parentElement?.hidden).toBe(true)
    expect(within(rosterForm()).queryByRole('button', { name: 'Close the new card form' })).toBeNull()
    vi.mocked(fetchCreditCards).mockResolvedValue([vx()])
    fireEvent.change(screen.getByLabelText('Card name'), { target: { value: 'Venture X' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }))
    await screen.findByRole('button', { name: 'Edit Venture X' })
    expect(rosterForm().hidden).toBe(false)
    expect(within(rosterForm()).getByRole('button', { name: 'Close the new card form' })).toBeTruthy()
  })

  it('points a scope that holds no cards at the slot below', async () => {
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR])
    renderPage('/credit-cards?section=manage&owner=2')
    const note = await screen.findByText('No cards for this owner yet — add one below or select All.')
    expect(rosterForm().hidden).toBe(true)
    expectInDocumentOrder(note, slot('+ New card'), rosterForm())
  })
})
```

What these tests pin:
- **The slot.** Under the roster and the nudge, with the form closed. The slot's classes come from the foundation.
- **Loading.** While the cards are still loading there is no form and no slot: the page mounts the panel only once they land. This test is a guard.
- **The inset.** Open from the slot, it reads "New card" with no mode, and the caret is in Card name.
- **The groups.** FIELDSET, FIELDSET, DIV; their legends; their fields; and all nine labels in today's order.
- **The foot.**
  - It is the form's last child.
  - Its order holds through add, unsaved, a failed check, edit, and an unsaved edit.
  - Close is `button.button`, `type="button"`, and is gone while editing.
- **Closing.**
  - Close keeps the draft, and the slot says so.
  - Escape closes the inset while adding.
  - While the add's POST is out, a press on Close and an Escape both leave the inset open, with "Saving…" in the foot. Once the save lands, the foot reads "Saved ✓" and Close closes again. Without `busy` passed, this test fails with `expected true to be false`: Close puts the form away mid-save.
  - An Edit opens the inset as "Edit card" with the card's name. Cancel closes it again and hands focus back to the row's Edit.
  - An edit begun while adding falls back to add mode.
- **Never `<body>`.** An edit's save never leaves focus on `<body>`. The reload is held so the gap can be seen: the slot holds focus until the saved row's Edit takes it.
- **The empty roster.** The form shows as its state: no slot and no Close, and it stays open once the first card lands.
- **An empty scope.** It points at the slot below.

- [ ] **Step 4: Write the CSS pins**

Create `src/components/creditcards/manageCss.test.ts`:

```ts
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Credit cards → Manage drawn with the form grammar (2026-12-08 manage tabs redesign spec §3.3).
// Comments come out over the WHOLE file first (settingsCss.test.ts's rule: a `}` inside a comment
// would otherwise cut a block short); `flat` then folds the whitespace (tableScrollCss.test.ts's
// idiom), so a pinned rule reads as one line.
const sheet = (file: string) => readFileSync(path.join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const flat = (css: string) => css.replace(/\s+/g, ' ')
const ROSTER = sheet('roster.css')
const PAGE = sheet('../../pages/CreditCardsPage.css')

/** Every selector a sheet styles, one entry per selector in a list, whitespace folded. A rule
 *  inside an @media block counts too, so a media query's leftover rule is found as well. */
const selectorsOf = (css: string): string[] =>
  [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(([, selectors]) =>
    selectors.split(',').map((selector) => selector.trim().replace(/\s+/g, ' ')),
  )

describe('roster.css — the card form is an inset now (spec §1.3, §3.3)', () => {
  it('keeps nothing of the old form but the gap the slot keeps above itself', () => {
    expect(selectorsOf(ROSTER).filter((selector) => selector.includes('roster-form'))).toEqual(['.roster-form'])
    expect(flat(ROSTER)).toContain('.roster-form { margin-top: 0.6rem; }')
    expect(ROSTER).not.toContain('@media')
  })

  it('keeps the table’s own rules', () => {
    expect(flat(ROSTER)).toContain('.roster-table .roster-actions { display: flex; gap: 0.4rem; }')
    expect(flat(ROSTER)).toContain('.roster-table .row-actions .button { padding: 0.3rem 0.6rem; font-size: 0.78rem; }')
    expect(flat(ROSTER)).toContain('.roster-table tr.is-editing td { background: var(--surface-2); }')
  })
})

describe('CreditCardsPage.css — the page-wide word-box rule stays', () => {
  // The inset grammar covers the two Manage forms, but the card detail's Credit label and Limit note
  // boxes and the rewards matrix's Condition note still read as words through this rule.
  it('still left-aligns the page’s word boxes and pickers in the UI font', () => {
    expect(flat(PAGE)).toContain(
      '.credit-cards-page input.field-input:not([inputmode]):not([type]), .credit-cards-page select.field-input { text-align: left; font-family: inherit; }',
    )
  })
})
```

- [ ] **Step 5: Run the tests and watch them fail**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL. 17 failed in `CreditCardsPage.test.tsx` and 1 in `manageCss.test.ts`.

Twelve tests fail on `Unable to find an accessible element with the role "button" and name "+ New card"`: the five §4 rows that open the form, and seven of the new describe's tests.

| Where | Test |
|---|---|
| §4 row 2 | `roster add flow POSTs the full card body with defaults filled` |
| §4 row 3 | `shows the owner per row and defaults a NEW card to the primary person` |
| §4 row 4 | `sends person_id on create and leaves primary_holder alone` |
| §4 row 5 | `partitions person and shared cards in Manage and starts All despite an old saved owner` |
| §4 row 6 | `scopes the matrix, KPIs, credit lines and Manage roster to the chosen owner` |
| new describe | `opens from the slot as "New card" with the caret in Card name` |
| new describe | `groups the nine fields in the order they are typed: Card & rewards, Holders & account, then the notes across` |
| new describe | `keeps the submit, Cancel and the status in the foot — the buttons first — and offers Close only while adding` |
| new describe | `closes on Close with the draft kept, the caret back on the slot that now says so` |
| new describe | `closes on Escape while adding, the way Close does` |
| new describe | `holds Close and Escape while the add is out, so its status or error is never put away unseen` |
| new describe | `stays open in add mode when the edit began with the inset open for adding` |

The rest fail with their own messages:

| Test | Message |
|---|---|
| `puts the roster first and a "+ New card" slot under it, with the form closed` | `expected false to be true` |
| `shows the form for an Edit as "Edit card" naming the card, and closes it again when the edit ends` | `expected undefined to be 'Edit card'` |
| `never leaves the caret on <body> when an edit is saved: the slot holds it until the saved row’s Edit takes it` | `expected false to be true` |
| `shows the form as an empty roster’s state — no slot, no Close — and keeps it open once the first card lands` | `Unable to find an element with the text: No cards yet — add your first card below..` |
| `points a scope that holds no cards at the slot below` | `Unable to find an element with the text: No cards for this owner yet — add one below or select All..` |
| `roster.css — … > keeps nothing of the old form but the gap the slot keeps above itself` | `expected [ '.roster-form', …(6) ] to deeply equal [ '.roster-form' ]` |

**Guards (pass now):**
- `waits for the roster to load: nothing opens while the cards are still on their way`;
- `keeps the table’s own rules`;
- `still left-aligns the page’s word boxes and pickers in the UI font`;
- §4 rows 1, 7, 8–9 and 10–11.

- [ ] **Step 6: Wire the inset in `CardsPanel.tsx`**

**6a. The imports.** Two foundation imports join the feedback block. The result reads:

```tsx
import BusyButton from '../feedback/BusyButton'
import { FormAddSlot, FormInsetClose } from '../feedback/FormAddSlot'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useFormInset } from '../feedback/useFormInset'
import { useSaveState } from '../feedback/useSaveState'
```

**6b. The state.** The request counter (`:125-:129`) stays exactly where it is: the hook reads the form's own save state, not the counter (Controller decisions, §10). In the state block, replace

```tsx
  const [baseline, setBaseline] = useState(EMPTY_CARD)
  const saveState = useSaveState({ dirty: JSON.stringify(form) !== JSON.stringify(baseline) })
  const formRef = useRef<HTMLFormElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const editingRef = useLatest(editingId)
```

with

```tsx
  const [baseline, setBaseline] = useState(EMPTY_CARD)
  // Named once: the save state reads it, and so does the slot's "· draft kept".
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline)
  const saveState = useSaveState({ dirty })
  const formRef = useRef<HTMLFormElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const editingRef = useLatest(editingId)
  // The list first, the form on demand (2026-12-08 manage tabs redesign spec §1.2, §3.3): the form
  // shows while it is open for adding, while a card is in edit, and as an empty roster's state. The
  // page mounts this panel only once its cards have loaded, so an empty `cards` is a real "no cards
  // yet", never a list still on its way. `busy` is the form's OWN save, not the panel's request
  // count (deletes, Undo and reorders put no status in this foot): while it runs, Close and Escape
  // hold, so the save's status or error is never put away unseen.
  const inset = useFormInset({ formRef, editing: editingId !== null, empty: cards.length === 0, busy: saveState.status === 'saving' })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown } = inset
```

The hook sits straight after `editingRef`, above `focusRow`: Task 2's `focusRow` and `remove()` call what the hook returns, and the React Compiler lint refuses a closure that reads a `const` declared further down. It reads `saveState`, declared above it in the same block. No other hook moves.

**6c. The card in edit, for the head.** After `cardById`, the block reads:

```tsx
  const cardById = new Map(ordered.map((card) => [card.id, card]))

  /** The card in edit as stored, for the inset's head. */
  const editedCard = editingId === null ? undefined : cardById.get(editingId)

  // A card is paid from a LIABILITY account and nothing else — offering the cash and
```

**6d. Remove the old form.** Delete the whole `<form ref={formRef} className="roster-form" …>…</form>` element (`:449-:579`): from the `<form` line under the `</h2>` to its `</form>`, which sits just above the scope hint `{owner !== null && <p className="drill-hint">…`. Nothing else in that span survives here; its nine labels move, unchanged inside, into 6f.

**6e. The empty note says "below".** Replace

```tsx
        <p className="empty-note">{owner === null ? 'No cards yet — add your first card above.' : 'No cards for this owner yet — add one above or select All.'}</p>
```

with

```tsx
        <p className="empty-note">{owner === null ? 'No cards yet — add your first card below.' : 'No cards for this owner yet — add one below or select All.'}</p>
```

**6f. The slot and the inset.** The undated-card nudge ends the panel today:

```tsx
      {undated.length > 0 && (
        <p className="drill-hint">
          {undated.length === 1 ? '1 active card has' : `${undated.length} active cards have`} no
          opened date — add one ({undated.map((c) => c.name).join(', ')}) so fees, anniversaries
          and credit resets reach the calendar.
        </p>
      )}
    </section>
```

Between that `)}` and `</section>`, insert:

```tsx
      {/* The list first, the form on demand (2026-12-08 manage tabs redesign spec §1.1, §3.3): the
          slot stands under the roster while the inset is closed, and the inset in its place while
          it is open. The slot's own reveal is Edit's: the caret lands in Card name. */}
      <FormAddSlot
        inset={inset}
        label="+ New card"
        draftKept={editingId === null && dirty}
        onOpen={() => revealEditor(formRef.current, '#card-name')}
      />
      <form
        ref={formRef}
        className="roster-form form-inset form-inset-raised"
        hidden={!shown}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="form-inset-head">
          <h3 className="form-inset-title">{editingId !== null ? 'Edit card' : 'New card'}</h3>
          {editedCard !== undefined && <span className="form-inset-mode">{editedCard.name}</span>}
        </div>
        {/* Groups add boundaries only: the boxes keep the order they are typed in (spec §1.3). */}
        <fieldset className="form-group">
          <legend className="form-group-title">Card &amp; rewards</legend>
          <div className="form-fields">
            <label className="form-field">
              Card name
              <input
                // The form's first TYPED entry field, so the save-success path can hand the
                // caret back to it by id.
                id="card-name"
                className="field-input"
                value={form.name}
                onChange={(e) => set('name')(e.target.value)}
              />
            </label>
            <label className="form-field">
              Annual fee
              <AmountInput
                id="card-annual-fee"
                kind="money"
                value={form.annual_fee}
                onValueChange={set('annual_fee')}
                placeholder="$0"
              />
            </label>
            <label className="form-field">
              Rewards currency
              {/* dedicated handler: the currency is a union, the string setter cannot write it */}
              <select
                className="field-input"
                value={form.rewards_currency}
                onChange={(e) =>
                  { setError(null); saveState.clearError(); setForm((f) => ({ ...f, rewards_currency: e.target.value as RewardsCurrency })) }
                }
              >
                {CURRENCIES.map((currency) => (
                  <option key={currency} value={currency}>
                    {currency}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              Point value (¢)
              {/* kind="plain": Numeric(6,4) — a 2dp money echo over 1.7000 would lie. */}
              <AmountInput
                id="card-point-value"
                kind="plain"
                value={form.point_value_cents}
                onValueChange={set('point_value_cents')}
                placeholder="1 = 1¢ (cash)"
              />
            </label>
          </div>
        </fieldset>
        <fieldset className="form-group">
          <legend className="form-group-title">Holders &amp; account</legend>
          <div className="form-fields">
            <label className="form-field">
              Owner
              <select
                className="field-input"
                value={ownerValue}
                onChange={(e) => set('person_id')(e.target.value)}
              >
                <option value="">Joint</option>
                {people.map((person) => (
                  <option key={person.id} value={String(person.id)}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              Authorized users
              <input
                className="field-input"
                value={form.authorized_users}
                placeholder="comma-separated"
                onChange={(e) => set('authorized_users')(e.target.value)}
              />
            </label>
            <label className="form-field">
              Opened
              <input
                className="field-input"
                type="date"
                value={form.opened_on}
                onChange={(e) => set('opened_on')(e.target.value)}
              />
            </label>
            <label className="form-field">
              Linked liability account
              <select
                className="field-input"
                value={form.account_id}
                onChange={(e) => set('account_id')(e.target.value)}
              >
                <option value="">— none —</option>
                {liabilityAccounts.map((account) => (
                  <option key={account.id} value={String(account.id)}>
                    {account.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </fieldset>
        <div className="form-group">
          <div className="form-fields">
            <label className="form-field form-field-wide">
              Card notes
              <input
                className="field-input"
                value={form.notes}
                onChange={(e) => set('notes')(e.target.value)}
              />
            </label>
          </div>
        </div>
        {/* The order in every inset (spec §1.4): the submit, Cancel while editing, Close while
            adding, then the status text — a failure's sentence, or "Unsaved changes" / "Saved ✓". */}
        <div className="form-inset-foot">
          <SaveButton type="submit" className="button button-primary" state={saveState} aria-disabled={busy || undefined}>
            {editingId !== null ? 'Save card' : 'Add card'}
          </SaveButton>
          {editingId !== null && (
            <button
              type="button"
              className="button"
              aria-label="Cancel the card edit"
              onClick={cancelEdit}
            >
              Cancel
            </button>
          )}
          <FormInsetClose inset={inset} what="new card" />
          <FeedBanner error={error} />
          {error === null && <SaveStatus state={saveState} />}
        </div>
      </form>
```

Every control inside is today's, character for character: the ids, `className="field-input"`, values, handlers, placeholders, and the `id="card-name"` comment. The only changes are:
- the wrapping;
- `className="form-field"` on each `<label>` (Card notes': `form-field form-field-wide`, in place of `span-2`);
- the foot's order.

- [ ] **Step 7: Let the grammar draw the form, in `roster.css`**

Delete the form's own rules: `.roster-form` (its grid), `.roster-form label`, `.roster-form .span-2`, `.roster-form-actions`, the word-box rule with its comment (`:5-:36`), and the `@media (max-width: 900px)` block (`:61-:65`). Keep the header comment and the table's rules. The whole file then reads:

```css
/* CardsPanel only. The shared vocabulary (.card, .eyebrow, .data-table, .badge,
   .field-input, .button, .error-banner, .empty-note) lives in panels.css and is not
   redefined here. */

/* The add/edit form is an inset under the roster now (2026-12-08 manage tabs redesign spec §3.3),
   drawn by panels.css's form grammar: its groups and 11rem grid, sentence-case labels over their
   boxes, one box height, and dates, words and pickers in the UI font from the start. The form's
   own grid, label, span and word-box rules gave way to it — a page rule outranking .form-field
   would have won. All it keeps is the slot's gap above it: the inset stands in the slot's place. */
.roster-form {
  margin-top: 0.6rem;
}
/* .sub is per-feature CSS in this codebase (portfolio.css precedent), not global. */
.roster-table td .sub {
  display: block;
  color: var(--muted);
  font-size: 0.72rem;
  font-weight: 400;
}
/* The house's row-action and edited-row rules (CompPage.css / EsppPage.css) are PAGE-scoped
   in those features, and this feature's page sheet is deliberately empty — the feature CSS
   travels with the components. So they live here, scoped to this panel's own table rather
   than leaking a bare `.row-actions` into every sibling panel on the page. */
/* Keep the td a table cell so its height and border follow wrapped rows. Only the
   inner button group uses flex; the cell retains the shared sticky-column styles. */
.roster-table .roster-actions {
  display: flex;
  gap: 0.4rem;
}
.roster-table .row-actions .button {
  padding: 0.3rem 0.6rem;
  font-size: 0.78rem;
}
.roster-table tr.is-editing td {
  background: var(--surface-2);
}
```

Why the word-box rule goes: the grammar's `.form-inset input.field-input:not([inputmode])` and `.form-inset select.field-input` do the same job inside the inset, start-aligned and in the UI font. Nothing outside this form matched `.roster-form`.

- [ ] **Step 8: Run the tests and watch them pass**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS. 118 passed in `CreditCardsPage.test.tsx`, 3 in `manageCss.test.ts`.

- [ ] **Step 9: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output, exit 0.

Run: `npx eslint src/components/creditcards/CardsPanel.tsx src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts`
Expected: no problems.

- [ ] **Step 10: Commit**

```bash
git add src/components/creditcards/CardsPanel.tsx src/components/creditcards/roster.css src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts
git commit -m "$(cat <<'EOF'
feat(credit-cards): the card roster lists first, its form opens on demand as a grouped inset

The roster's add/edit form moves under the table behind a "+ New card" slot
(spec §3.3): "New card" / "Edit card", Card & rewards and Holders & account,
the notes across, and the foot in §1.4's order with Close while adding. An
empty roster shows it open, and a save in flight holds Close and Escape:
the form's own save state goes in as busy.
roster.css gives the form's grid, label, span and word-box rules to the
grammar. Ids, names, field order and handlers unchanged.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: The card roster — focus never lands in the hidden form

**Files:**
- Modify: `src/components/creditcards/CardsPanel.tsx`: the hook block from Task 1, `focusRow` (`:104` on the branch), and `remove()`'s `onDeleted` and `focusAfter` (`:334-:339` on the branch)
- Modify: `src/pages/CreditCardsPage.test.tsx`: `renderManage` (`:229-:237`) and a new `describe` at the end

**What it does** (spec §1.2 "Deleting a row while the inset is closed …"):
- Today's last focus fallback is the form's first input. It covers `focusRow`'s missing row and `focusAfter` with no neighbouring row. Now that box can be inside a hidden form, where a browser refuses focus and the caret drops to `<body>`.
- `formFallback()` answers instead:
  - the form's first box while the inset shows;
  - else the slot standing in its place.
- When the list empties, the inset shows as the empty state before `focusAfter` runs. useDeleteWithUndo calls it after React commits the reload, so the fallback is the form's first box, as the spec asks.
- Deleting the card that is in edit ends the edit. Today `resetForm()` then leaves the caret in Card name.
  - `open()` first, so the inset stays up in add mode and that box stays on screen.
  - Without it, the inset would close and the hook would move the caret to the slot. That is a change from today, so `open()` keeps today's landing (see Open questions).
- Cancel and Escape need no code here, even when the edited row is no longer in view. The edit ends with focus inside the inset, and the foundation's hand-off moves it to the slot as the inset hides. The guard `hands the caret to the slot when an edit ends on a row the scope has hidden` pins that.
- A save is different. After its reload, its frame calls `focusRow(saved.id)`. When the saved card has left the scope, that falls back to the form's first box, which is hidden by then. This task's `formFallback` sends it to the slot instead.

- [ ] **Step 1: Let `renderManage` take an entry**

Replace

```tsx
function renderManage() {
  return render(
    <MemoryRouter initialEntries={['/credit-cards?section=manage']}>
```

with

```tsx
function renderManage(entry = '/credit-cards?section=manage') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
```

so the function reads:

```tsx
function renderManage(entry = '/credit-cards?section=manage') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <CreditCardsPage />
      </ToastProvider>
    </MemoryRouter>,
  )
}
```

- [ ] **Step 2: Write the focus tests**

Append at the end of `src/pages/CreditCardsPage.test.tsx`, after Task 1's describe:

```tsx
describe('CreditCardsPage — the card roster: focus never lands in the hidden form (2026-12-08 manage tabs redesign spec §1.2)', () => {
  beforeEach(() => {
    vi.mocked(deleteCreditCard).mockResolvedValue({ batchId: 'card-delete' })
  })

  it('puts the caret in Card name when the last card goes: the empty roster opens the inset', async () => {
    serveCards([vx()])
    renderManage()
    const button = await screen.findByRole('button', { name: 'Delete Venture X' })
    expect(rosterForm().hidden).toBe(true)
    vi.mocked(fetchCreditCards).mockResolvedValue([])
    button.focus()
    fireEvent.click(button)
    await screen.findByRole('button', { name: 'Undo' })
    expect(rosterForm().hidden).toBe(false)
    expect(document.activeElement).toBe(screen.getByLabelText('Card name'))
    expect(within(rosterForm()).queryByRole('button', { name: 'Close the new card form' })).toBeNull()
  })

  it('hands the caret to the slot when a deleted card leaves no row in scope to take it', async () => {
    renderManage('/credit-cards?section=manage&owner=2')
    const button = await screen.findByRole('button', { name: 'Delete RH Gold' })
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR])
    button.focus()
    fireEvent.click(button)
    await screen.findByRole('button', { name: 'Undo' })
    // RH Gold's neighbour, SavorOne, is Ed's — outside Sam's scope, so no row of it is there to take
    // the caret. The inset is closed: the slot takes it, never a box in the hidden form.
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card'))
  })

  it('hands the caret to the slot when an edit ends on a row the scope has hidden', async () => {
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit RH Gold' }))
    expect(rosterForm().hidden).toBe(false)
    // Joint hides Sam's card while its edit stays open.
    fireEvent.click(screen.getByRole('button', { name: 'Joint' }))
    expect(screen.queryByRole('button', { name: 'Edit RH Gold' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the card edit' }))
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card'))
  })

  it('hands the caret to the slot when a saved edit moves its card out of the scope', async () => {
    vi.mocked(updateCreditCard).mockResolvedValue({ ...RH, person_id: 1 })
    renderManage('/credit-cards?section=manage&owner=2')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit RH Gold' }))
    expect(rosterForm().hidden).toBe(false)
    // Sam's card goes to Ed: once it is saved, Sam's scope holds no row for the caret to go back to.
    fireEvent.change(screen.getByLabelText('Owner', { selector: 'select' }), { target: { value: '1' } })
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), SAVOR, { ...RH, person_id: 1 }])
    fireEvent.click(screen.getByRole('button', { name: 'Save card' }))
    await screen.findByText('No cards for this owner yet — add one below or select All.')
    // The save's own frame (its focusRow, after the reload) has run once a frame asked for now has.
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(rosterForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New card'))
  })

  it('keeps the inset open in add mode when the card in edit is deleted — the caret stays in Card name, as today', async () => {
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SavorOne' }))
    expect(rosterForm().hidden).toBe(false)
    vi.mocked(fetchCreditCards).mockResolvedValue([vx(), RH])
    fireEvent.click(screen.getByRole('button', { name: 'Delete SavorOne' }))
    await screen.findByRole('button', { name: 'Undo' })
    expect(rosterForm().hidden).toBe(false)
    expect(rosterForm().querySelector('.form-inset-title')?.textContent).toBe('New card')
    expect(document.activeElement).toBe(screen.getByLabelText('Card name'))
  })
})
```

The fixtures: Ed (1) holds Venture X and SavorOne, and Sam (2) holds RH Gold. "Joint" scopes to shared cards, and the fixtures have none.

- [ ] **Step 3: Run the tests and watch them fail**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 3 failed:

| Test | Message |
|---|---|
| `hands the caret to the slot when a deleted card leaves no row in scope to take it` | `expected <input id="card-name" …(2)></input> to be <button type="button" …(1)></button>` |
| `hands the caret to the slot when a saved edit moves its card out of the scope` | `expected <input id="card-name" …(2)></input> to be <button type="button" …(1)></button>` |
| `keeps the inset open in add mode when the card in edit is deleted — the caret stays in Card name, as today` | `expected true to be false` |

In the first two, the old fallback put the caret in the hidden form.

**Guards (pass now):**
- `puts the caret in Card name when the last card goes: the empty roster opens the inset`. The empty latch already shows the form.
- `hands the caret to the slot when an edit ends on a row the scope has hidden`. The hook's hand-off.

- [ ] **Step 4: Implement the fallbacks in `CardsPanel.tsx`**

**4a.** In Task 1's hook block, replace

```tsx
  const { shown } = inset
```

with

```tsx
  const { shown, open, slotRef } = inset
  /** Where the caret goes when the row meant for it is not on screen: the form's first box while
   *  the inset shows, else the slot standing in its place — never a box in a hidden form, which
   *  would leave it on <body> (spec §1.2). */
  const formFallback = () => {
    const formEl = formRef.current
    return formEl !== null && !formEl.hidden ? formEl.querySelector<HTMLElement>('input') : slotRef.current
  }
```

**4b.** In `focusRow`, replace

```tsx
    if (!row) { formRef.current?.querySelector<HTMLInputElement>('input')?.focus(); return }
```

with

```tsx
    if (!row) { formFallback()?.focus(); return }
```

**4c.** In `remove()`, replace

```tsx
      onDeleted: async () => {
        if (editingRef.current === card.id) resetForm()
        await reload()
      },
      focusAfter: () => (neighbour ? rowFor(neighbour.id)?.querySelector<HTMLElement>('[data-row-edit]') : null)
        ?? formRef.current?.querySelector<HTMLElement>('input') ?? null,
```

with

```tsx
      onDeleted: async () => {
        if (editingRef.current === card.id) {
          // The reset leaves the caret in Card name, as it always has. The inset stays open in add
          // mode, so that box is still on screen once the edit is gone (spec §1.2).
          open()
          resetForm()
        }
        await reload()
      },
      focusAfter: () => (neighbour ? rowFor(neighbour.id)?.querySelector<HTMLElement>('[data-row-edit]') : null)
        ?? formFallback(),
```

`open()` commits in a `flushSync`, so `resetForm()`'s focus finds Card name on screen. `resetForm` itself and its comment are unchanged.

- [ ] **Step 5: Run the tests and watch them pass**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS. 123 passed in `CreditCardsPage.test.tsx`, 3 in `manageCss.test.ts`.

- [ ] **Step 6: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output, exit 0.

Run: `npx eslint src/components/creditcards/CardsPanel.tsx src/pages/CreditCardsPage.test.tsx`
Expected: no problems.

- [ ] **Step 7: Commit**

```bash
git add src/components/creditcards/CardsPanel.tsx src/pages/CreditCardsPage.test.tsx
git commit -m "$(cat <<'EOF'
feat(credit-cards): a roster delete or save with no row to land on hands the caret to the slot

The last focus fallback was the form's first box, which can now sit in a
hidden form (spec §1.2): it is that box only while the inset shows, else the
"+ New card" slot. Deleting the card in edit keeps the inset open in add mode,
so the caret stays in Card name as it does today.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: The header's "+ Add card" opens the roster's inset after Manage's scroll restore

**Files:**
- Modify: `src/components/creditcards/CardsPanel.tsx`: the React import (`:1`), after `EMPTY_CARD` (`:67-:70`), the signature (`:76-:89`), and Task 1's hook block
- Modify: `src/pages/CreditCardsPage.tsx`: the imports (`:3`, `:18`), after `views` (`:73`), the header button (`:357-:362`), and `<CardsPanel` (`:524`)
- Modify: `src/pages/CreditCardsPage.test.tsx`: §4 row 12 (`:1148`), and a new `describe` at the end

**What it does** (spec §1.6), with the wait built on LocalSections' restore (§2 above):

1. **The press.** It sets the page's `addPending` flag, then calls today's `views.setSection('manage', { removeParams: ['card'] })` unchanged.
2. **LocalSections' frame.** The navigation commits. LocalSections' effect, keyed on `location.key` and `section`, requests its one frame: the restore of Manage's remembered depth.
3. **The page's frame.** The page's new effect is declared after `useLocalSections` and keyed on `[location.key, views.section]`.
   - On the same commit it runs after LocalSections' effect, because effects run in declaration order.
   - So its frame comes after the restore's frame, because frames run in request order.
   - In its frame it clears the flag and calls `cardsPanel.current?.openAdd()`.
4. **A press on Manage itself.** It still navigates, because `removeParams` forces it. So `location.key` changes and the effect runs. No restore runs then: the section did not change.
5. **Cancelling.** The effect's cleanup cancels a frame that has not run yet. A newer commit requests a fresh frame while the flag still holds.
6. **`openAdd()`.** This is CardsPanel's handle, passed with React 19's ref-as-prop, as ClassificationEditor's is.
   - It calls `open()` unless an edit is in progress.
   - It then calls `revealEditor(formRef.current, '#card-name')`. That is the Edit's own reveal: it scrolls the form into view, then focuses and selects Card name.
   - While an edit is open, it only puts the caret back in the edit's name box (§1.6), as the press does today.
7. **The cards are still loading.** The panel is not mounted, so `cardsPanel.current` is null and the press only switches the view. Today's press finds no `#card-name` then either, so nothing changes.

- [ ] **Step 1: Update the existing test (§4 row 12)**

Replace the whole test `retains an unfinished card edit across tasks and Add card opens management` (`:1148-:1159`) with:

```tsx
  it('retains an unfinished card edit across tasks and Add card opens management', async () => {
    renderPage()
    await screen.findByRole('heading', { name: /Rewards matrix/ })
    fireEvent.click(screen.getByRole('button', { name: '+ Add card' }))
    // The press opens the roster's inset and lands the caret in its name box (2026-12-08 manage
    // tabs redesign spec §1.6).
    const name = await screen.findByLabelText('Card name')
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(rosterForm().hidden).toBe(false)
    fireEvent.change(name, { target: { value: 'Travel card draft' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Rewards' }))
    expect(screen.queryByRole('heading', { name: /Card roster/ })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Manage' }))
    // Back on Manage the inset is still open, the draft as typed.
    expect(rosterForm().hidden).toBe(false)
    expect((screen.getByLabelText('Card name') as HTMLInputElement).value).toBe('Travel card draft')
    expect(createCreditCard).not.toHaveBeenCalled()
  })
```

It used to find the name box with `findByLabelText`, which also matches a hidden box. Now it waits for the caret to land, and checks that the inset shows both then and after the round trip through Rewards. The Manage panel stays mounted while hidden, so the open inset and its draft survive.

- [ ] **Step 2: Write the header's tests**

Append at the end of `src/pages/CreditCardsPage.test.tsx`, after Task 2's describe:

```tsx
describe('CreditCardsPage — the header’s "+ Add card" lands in the roster’s inset (2026-12-08 manage tabs redesign spec §1.6)', () => {
  it('switches to Manage, opens the inset and lands the caret in Card name only after the view’s scroll restore', async () => {
    // A reader deep in Rewards: switching to Manage restores Manage's own depth (LocalSections),
    // the top on a first visit. Each restore records where the caret stood at that moment.
    const depth = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(600)
    const atRestore: (Element | null)[] = []
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {
      atRestore.push(document.activeElement)
    })
    onTestFinished(() => {
      depth.mockRestore()
      scrollTo.mockRestore()
    })
    renderPage()
    await screen.findByRole('heading', { name: /Rewards matrix/ })
    fireEvent.click(screen.getByRole('button', { name: '+ Add card' }))
    const name = screen.getByLabelText('Card name')
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(rosterForm().hidden).toBe(false)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' })
    // The restore ran first: the caret was not in the name box yet when it scrolled.
    expect(atRestore).not.toContain(name)
  })

  it('opens the inset when Manage is already the view', async () => {
    renderPage('/credit-cards?section=manage')
    await screen.findByText('Card roster')
    expect(rosterForm().hidden).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '+ Add card' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Card name')))
    expect(rosterForm().hidden).toBe(false)
  })

  it('only puts the caret back in the edit’s name box while an edit is open', async () => {
    renderPage('/credit-cards?section=manage')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit SavorOne' }))
    const name = screen.getByLabelText('Card name') as HTMLInputElement
    const header = screen.getByRole('button', { name: '+ Add card' })
    header.focus()
    fireEvent.click(header)
    await waitFor(() => expect(document.activeElement).toBe(name))
    // Still the edit, never add mode under it: ending it closes the inset it opened.
    expect(name.value).toBe('SavorOne')
    expect(screen.getByRole('button', { name: 'Save card' })).toBeTruthy()
    fireEvent.keyDown(name, { key: 'Escape' })
    expect(rosterForm().hidden).toBe(true)
  })
})
```

The first test is the timing pin.
- It reads a page scrolled 600px deep in Rewards, so the switch to Manage must restore to 0 with `window.scrollTo`.
- Each restore records where the caret stood at that moment.
- The test asserts that the caret was not yet in Card name at the restore.
- Fail case: a frame requested inside the click, today's, runs before the restore. Then this fails with `expected [ <input id="card-name" …(2)></input> ] to not include <input id="card-name" …(2)></input>`. That message was checked against a one-frame version of the fix.

- [ ] **Step 3: Run the tests and watch them fail**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 3 failed, each `expected true to be false`. Today's frame focuses Card name inside the hidden form, which jsdom allows, and the inset never opens:

| Test |
|---|
| `retains an unfinished card edit across tasks and Add card opens management` |
| `switches to Manage, opens the inset and lands the caret in Card name only after the view’s scroll restore` |
| `opens the inset when Manage is already the view` |

**Guard (passes now):** `only puts the caret back in the edit’s name box while an edit is open`.

- [ ] **Step 4: Give `CardsPanel` its handle**

**4a.** Replace `import { useRef, useState } from 'react'` (`:1`) with:

```tsx
import { useImperativeHandle, useRef, useState } from 'react'
import type { Ref } from 'react'
```

**4b.** After `EMPTY_CARD` (`:67-:70`) and its blank line, before the component's doc comment, insert this, followed by a blank line:

```tsx
/** What the page's header asks of the roster (2026-12-08 manage tabs redesign spec §1.6). */
export interface CardsPanelHandle {
  /** "+ Add card": open the inset for adding — unless an edit holds it, which stays as it is — and
   *  put the caret in the name box. */
  openAdd: () => void
}
```

**4c.** The signature gains `ref`. It reads:

```tsx
export default function CardsPanel({
  cards,
  accounts,
  people,
  owner = null,
  onChanged,
  ref,
}: {
  cards: CreditCardOut[]
  accounts: AccountOut[]
  /** Primary first, then by id — the page's ordering, so the select reads like the chips. */
  people: PersonOut[]
  owner?: OwnerScope
  onChanged: () => void | Promise<void>
  /** React 19 ref-as-prop: the page's "+ Add card" drives openAdd(). */
  ref?: Ref<CardsPanelHandle>
}) {
```

**4d.** Directly under Task 2's `formFallback` (inside the hook block, above `const deleteWithUndo = …`), insert:

```tsx
  useImperativeHandle(ref, () => ({
    openAdd: () => {
      // While an edit is open the header still only puts the caret in the edit's name box (§1.6).
      if (editingRef.current === null) open()
      revealEditor(formRef.current, '#card-name')
    },
  }), [open, editingRef])
```

`open` is stable: it is a `useCallback` in the foundation. `editingRef` is `useLatest`'s ref. The deps lint is clean.

- [ ] **Step 5: Wire the page in `CreditCardsPage.tsx`**

**5a.** The router import (`:3`) becomes:

```tsx
import { useLocation, useSearchParams } from 'react-router-dom'
```

and the type import joins the CardsPanel import (`:18`):

```tsx
import CardsPanel from '../components/creditcards/CardsPanel'
import type { CardsPanelHandle } from '../components/creditcards/CardsPanel'
```

**5b.** After `const views = useLocalSections(…)` (`:73`), insert the comment, the refs and the effect. The block then reads:

```tsx
  const views = useLocalSections(PAGE_SECTIONS, 'rewards', { resolveLegacy: ({ searchParams, hash }) => searchParams.get('add') === '1' || hash.includes('card-name') || hash.includes('categories') ? 'manage' : hash.includes('credit-line') ? 'lines' : null })
  // The header's "+ Add card" (2026-12-08 manage tabs redesign spec §1.6): the press switches to
  // Manage; the roster's inset opens, caret in Card name, once that switch has landed. LocalSections
  // restores Manage's own scroll depth in a frame its effect requests on the commit that switches.
  // This effect is declared after that hook's, so on the same commit it runs second and its frame
  // comes second: the caret lands after the restore, not before it (a frame requested in the click
  // ran first, and the restore then scrolled the form away). A press on Manage itself is still a
  // navigation (it drops ?card=), so the same commit carries it.
  const location = useLocation()
  const cardsPanel = useRef<CardsPanelHandle>(null)
  const addPending = useRef(false)
  useEffect(() => {
    if (!addPending.current || views.section !== 'manage') return
    const frame = requestAnimationFrame(() => {
      addPending.current = false
      cardsPanel.current?.openAdd()
    })
    return () => cancelAnimationFrame(frame)
  }, [location.key, views.section])
```

The effect MUST stay below the `useLocalSections` call: its frame comes second only because its effect runs second.

**5c.** The header button (`:357-:362`):

```tsx
          <button
            className="button button-primary"
            onClick={() => { views.setSection('manage', { removeParams: ['card'] }); requestAnimationFrame(() => document.getElementById('card-name')?.focus()) }}
          >
            + Add card
          </button>
```

becomes:

```tsx
          <button
            className="button button-primary"
            onClick={() => {
              addPending.current = true
              views.setSection('manage', { removeParams: ['card'] })
            }}
          >
            + Add card
          </button>
```

**5d.** `<CardsPanel` (`:524`) takes the ref first:

```tsx
                <CardsPanel
                  ref={cardsPanel}
                  cards={cards}
```

- [ ] **Step 6: Run the tests and watch them pass**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts src/components/shell/LocalSections.test.tsx --minWorkers=1 --maxWorkers=1`

Expected: PASS. 126 passed in `CreditCardsPage.test.tsx` and 3 in `manageCss.test.ts`. `LocalSections.test.tsx` passes unchanged: LocalSections is not edited, and it is run only as a neighbour.

- [ ] **Step 7: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output, exit 0.

Run: `npx eslint src/components/creditcards/CardsPanel.tsx src/pages/CreditCardsPage.tsx src/pages/CreditCardsPage.test.tsx`
Expected: no problems.

- [ ] **Step 8: Commit**

```bash
git add src/components/creditcards/CardsPanel.tsx src/pages/CreditCardsPage.tsx src/pages/CreditCardsPage.test.tsx
git commit -m "$(cat <<'EOF'
feat(credit-cards): the header's "+ Add card" opens the roster's inset after Manage's scroll restore

The press switches to Manage as before; an effect declared after
useLocalSections then opens the inset and reveals Card name in a frame
requested after LocalSections' restore frame (spec §1.6), so the restore no
longer scrolls the form away. With an edit open it only refocuses the edit's
name box, as today.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Categories & weights — the "+ New category" slot and the one-group inset

**Files:**
- Modify: `src/components/creditcards/CategoriesPanel.tsx`:
  - the imports (`:12-:15`) and the state (`:101-:105`);
  - `focusRow` (`:112`) and `categoryById` (`:166`);
  - `remove()`'s `onDeleted` and `focusAfter` (`:273-:278`);
  - the form (`:441-:515`), and the space after the table block (`:516-:608`, before `</section>` at `:609`)
- Modify: `src/components/creditcards/categories.css`: `:1-:18` and `:52-:56` go
- Modify: `src/pages/CreditCardsPage.test.tsx`: §4 row 13, the Escape part of rows 10–11, and two new `describe`s at the end
- Modify: `src/components/creditcards/manageCss.test.ts`: the `CATEGORIES` sheet and one `describe`

**What it does** (spec §1.1–§1.4, §3.3). It is Tasks 1–2's pattern, for the categories:
- **The order:** the heading, then the empty note with its seed button (only while there are no rows), then the table, then "+ New category", then the inset.
- **One group** (§1.3 as amended in 0c4321e3), so no fieldset and no legend. `div.form-fields` sits straight in the form after the head. It holds Category name, Annual spend override, Spending category (for auto weight) and Pin to card, each a `label.form-field`, in today's order.
- **The head.** "New category" / "Edit category" names the fields. While editing, the mode is the stored row's name.
- **The foot**, in §1.4's order, with `<FormInsetClose inset={inset} what="new category" />`.
  - The seed's failure, "Seeding failed", reaches the user through this foot's `FeedBanner`, as it does in today's actions row.
  - The seed button only shows while there are no rows, and then the inset is open. So the sentence is on screen.
- **`useFormInset`:** `editing: editingId !== null` and `empty: categories.length === 0`. The page mounts the panel only once `categories !== null`. There is no `initiallyOpen`.
- **A save in flight holds the inset** (spec §1.2, as amended in ba97141f and 63fc02fc), as in Task 1: `busy: saveState.status === 'saving'`, the form's own save. A delete, its Undo, a reorder's PUT and the seed do not hold Close.
- **The slot's `onOpen`:** `revealEditor(formRef.current, '#reward-category-name')`, the Edit's own target.
- **Focus.** `formFallback`, and `open()` before the reset when the row in edit is deleted, as in Task 2.
- **Unchanged:** the seed button, the table, and every handler.

- [ ] **Step 1: Open the form before the existing tests use it (§4 row 13, rows 10–11's Escape part)**

**Row 13**, `a new category names no position — the server appends it after the last row`. Replace

```tsx
    await screen.findByText('Categories & weights')
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
```

with

```tsx
    await screen.findByText('Categories & weights')
    // The add form opens on demand under the list (2026-12-08 manage tabs redesign spec §3.3).
    expect(openInset('category').hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
```

**Rows 10–11**, `reveals the %s editor and returns focus on Escape`. Replace

```tsx
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(document.activeElement).toBe(edit)
```

with

```tsx
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(document.activeElement).toBe(edit)
    // The inset was closed before the Edit, so it closes again (spec §1.2).
    expect(input.closest('form')?.hidden).toBe(true)
```

- [ ] **Step 2: Write the categories' inset tests**

Append at the end of `src/pages/CreditCardsPage.test.tsx`, after Task 3's describe:

```tsx
describe('CreditCardsPage — Categories & weights: the list first, the form on demand (2026-12-08 manage tabs redesign spec §3.3)', () => {
  it('puts the categories first and a "+ New category" slot under them, with the form closed', async () => {
    renderManage()
    await screen.findByText('Categories & weights')
    const form = categoriesForm()
    expect(form.hidden).toBe(true)
    expect(form.className).toBe('categories-form form-inset form-inset-raised')
    const add = slot('+ New category')
    expect([...add.classList]).toEqual(['button', 'form-add'])
    expect(add.parentElement?.hidden).toBe(false)
    expectInDocumentOrder(document.querySelector('.categories-scroll')!, add, form)
  })

  it('opens from the slot as "New category": one group of the four fields in today’s order, the caret in Category name, the foot in its order', async () => {
    renderManage()
    await screen.findByText('Categories & weights')
    const form = openInset('category')
    expect(form.hidden).toBe(false)
    expect(slot('+ New category').parentElement?.hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByLabelText('Category name'))
    expect(form.querySelector(':scope > .form-inset-head > h3.form-inset-title')?.textContent).toBe('New category')
    expect(form.querySelector('.form-inset-mode')).toBeNull()
    // One group, so no fieldset and no legend (spec §1.3): the boxes sit straight in the grid, in the
    // order they are typed in, and the inset's title names them.
    expect(form.querySelector('fieldset, legend, .form-group')).toBeNull()
    expect([...form.querySelectorAll(':scope > .form-fields > label.form-field')].map(labelWords)).toEqual([
      'Category name',
      'Annual spend override',
      'Spending category (for auto weight)',
      'Pin to card',
    ])
    expect(form.querySelector('input')?.id).toBe('reward-category-name')
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    expect(form.lastElementChild).toBe(foot)
    expect(within(foot).getByRole('button', { name: 'Add category' }).getAttribute('type')).toBe('submit')
    const close = within(foot).getByRole('button', { name: 'Close the new category form' })
    expect([close.className, close.textContent]).toEqual(['button', 'Close'])
    // The order in every inset (spec §1.4): the submit, Cancel (edit mode), Close (add mode), then
    // the status text — "Unsaved changes", or a failure's sentence in its place.
    expect(footOrder(foot)).toEqual(['Add category', 'Close the new category form'])
    fireEvent.change(screen.getByLabelText('Pin to card'), { target: { value: String(SAVOR.id) } })
    expect(footOrder(foot)).toEqual(['Add category', 'Close the new category form', 'Unsaved changes'])
    fireEvent.click(within(foot).getByRole('button', { name: 'Add category' }))
    expect(footOrder(foot)).toEqual(['Add category', 'Close the new category form', 'Category name is required'])
    fireEvent.click(screen.getByRole('button', { name: 'Edit Dining' }))
    expect(footOrder(foot)).toEqual(['Save category', 'Cancel the category edit'])
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Dining out' } })
    expect(footOrder(foot)).toEqual(['Save category', 'Cancel the category edit', 'Unsaved changes'])
  })

  it('closes on Close with the draft kept, the caret back on the slot that now says so', async () => {
    renderManage()
    await screen.findByText('Categories & weights')
    expect(openInset('category').hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
    fireEvent.click(within(categoriesForm()).getByRole('button', { name: 'Close the new category form' }))
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New category · draft kept'))
    fireEvent.click(slot('+ New category · draft kept'))
    expect((screen.getByLabelText('Category name') as HTMLInputElement).value).toBe('Gas')
  })

  it('closes on Escape while adding, the way Close does', async () => {
    renderManage()
    await screen.findByText('Categories & weights')
    expect(openInset('category').hidden).toBe(false)
    fireEvent.keyDown(screen.getByLabelText('Category name'), { key: 'Escape' })
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New category'))
  })

  it('holds Close and Escape while the add is out, so its status or error is never put away unseen', async () => {
    // The POST is held, so the save is still out while Close and Escape are tried (spec §1.2).
    let answer: (row: RewardCategoryOut) => void = () => {}
    vi.mocked(createRewardCategory).mockReturnValue(new Promise((resolve) => { answer = resolve }))
    renderManage()
    await screen.findByText('Categories & weights')
    const form = openInset('category')
    expect(form.hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Gas' } })
    const foot = form.querySelector(':scope > .form-inset-foot') as HTMLElement
    const close = within(foot).getByRole('button', { name: 'Close the new category form' })
    fireEvent.click(within(foot).getByRole('button', { name: 'Add category' }))
    fireEvent.click(close)
    fireEvent.keyDown(screen.getByLabelText('Category name'), { key: 'Escape' })
    expect(categoriesForm().hidden).toBe(false)
    expect(footOrder(foot)).toEqual(['Add category', 'Close the new category form', 'Saving…'])
    await act(async () => answer({ ...CATEGORIES[0], id: 13, name: 'Gas', slug: 'gas', sort_order: 3 }))
    await waitFor(() => expect(footOrder(foot)).toEqual(['Add category', 'Close the new category form', 'Saved ✓']))
    fireEvent.click(close)
    expect(categoriesForm().hidden).toBe(true)
  })

  it('shows the form for an Edit as "Edit category" naming the row, with no Close, and closes it when the edit ends', async () => {
    renderManage()
    const edit = await screen.findByRole('button', { name: 'Edit Dining' })
    fireEvent.click(edit)
    const form = categoriesForm()
    expect(form.hidden).toBe(false)
    expect(document.activeElement).toBe(screen.getByLabelText('Category name'))
    expect(form.querySelector('.form-inset-title')?.textContent).toBe('Edit category')
    expect(form.querySelector('.form-inset-mode')?.textContent).toBe('Dining')
    expect(within(form).queryByRole('button', { name: 'Close the new category form' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the category edit' }))
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(edit)
  })

  it('never leaves the caret on <body> when an edit is saved: the slot holds it until the saved row’s Edit takes it', async () => {
    vi.mocked(updateRewardCategory).mockResolvedValue(CATEGORIES[1])
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Dining' }))
    expect(categoriesForm().hidden).toBe(false)
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Dining out' } })
    // The save's reload is held, so the moment between the edit's end and the saved row's focus stays put.
    let land: (rows: RewardCategoryOut[]) => void = () => {}
    vi.mocked(fetchRewardCategories).mockReturnValue(new Promise((resolve) => { land = resolve }))
    const save = screen.getByRole('button', { name: 'Save category' })
    save.focus()
    fireEvent.click(save)
    await waitFor(() => expect(categoriesForm().hidden).toBe(true))
    expect(document.activeElement).toBe(slot('+ New category'))
    await act(async () => land(CATEGORIES))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Dining' })))
  })

  it('shows the form under the seed note as the empty list’s state — no slot, no Close — and a failed seed says so in its foot', async () => {
    serveCategories([])
    vi.mocked(createRewardCategory).mockRejectedValue(new Error('offline'))
    renderManage()
    const seed = await screen.findByRole('button', { name: "Start with the spreadsheet's categories" })
    expect(categoriesForm().hidden).toBe(false)
    expectInDocumentOrder(seed, categoriesForm())
    expect(slot('+ New category').parentElement?.hidden).toBe(true)
    expect(within(categoriesForm()).queryByRole('button', { name: 'Close the new category form' })).toBeNull()
    fireEvent.click(seed)
    const failed = await screen.findByText('Seeding failed')
    expect(categoriesForm().contains(failed)).toBe(true)
  })
})

describe('CreditCardsPage — Categories & weights: focus never lands in the hidden form (2026-12-08 manage tabs redesign spec §1.2)', () => {
  beforeEach(() => {
    vi.mocked(deleteRewardCategory).mockResolvedValue({ batchId: 'category-delete' })
  })

  it('puts the caret in Category name when the last category goes: the empty list opens the inset', async () => {
    serveCategories([CATEGORIES[0]])
    renderManage()
    const button = await screen.findByRole('button', { name: 'Delete Groceries' })
    expect(categoriesForm().hidden).toBe(true)
    vi.mocked(fetchRewardCategories).mockResolvedValue([])
    button.focus()
    fireEvent.click(button)
    await screen.findByRole('button', { name: 'Undo' })
    expect(categoriesForm().hidden).toBe(false)
    expect(document.activeElement).toBe(screen.getByLabelText('Category name'))
  })

  it('keeps the inset open in add mode when the category in edit is deleted — the caret stays in Category name, as today', async () => {
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Dining' }))
    expect(categoriesForm().hidden).toBe(false)
    vi.mocked(fetchRewardCategories).mockResolvedValue([CATEGORIES[0], CATEGORIES[2]])
    fireEvent.click(screen.getByRole('button', { name: 'Delete Dining' }))
    await screen.findByRole('button', { name: 'Undo' })
    expect(categoriesForm().hidden).toBe(false)
    expect(categoriesForm().querySelector('.form-inset-title')?.textContent).toBe('New category')
    expect(document.activeElement).toBe(screen.getByLabelText('Category name'))
  })

  it('hands the caret to the slot when an edit ends on a row that is gone', async () => {
    renderManage()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Rent' }))
    expect(categoriesForm().hidden).toBe(false)
    // Another tab deleted Rent: the next reload — the one a Hide makes — no longer carries it.
    vi.mocked(updateRewardCategory).mockResolvedValue({ ...CATEGORIES[1], is_active: false })
    vi.mocked(fetchRewardCategories).mockResolvedValue([CATEGORIES[0], { ...CATEGORIES[1], is_active: false }])
    fireEvent.click(screen.getByRole('button', { name: 'Hide Dining' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit Rent' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the category edit' }))
    expect(categoriesForm().hidden).toBe(true)
    expect(document.activeElement).toBe(slot('+ New category'))
  })
})
```

The fixtures: Groceries (10), Dining (11) and Rent (12). "Hide Dining" with a reload that no longer carries Rent stands in for another tab deleting Rent.

- [ ] **Step 3: Pin the categories form's CSS**

In `src/components/creditcards/manageCss.test.ts`, add the sheet under `ROSTER`, so the three read:

```ts
const ROSTER = sheet('roster.css')
const CATEGORIES = sheet('categories.css')
const PAGE = sheet('../../pages/CreditCardsPage.css')
```

and append, after the `CreditCardsPage.css` describe:

```ts
describe('categories.css — the category form is an inset now (spec §1.3, §3.3)', () => {
  it('keeps nothing of the old form but the gap the slot keeps above itself', () => {
    expect(selectorsOf(CATEGORIES).filter((selector) => selector.includes('categories-form'))).toEqual(['.categories-form'])
    expect(flat(CATEGORIES)).toContain('.categories-form { margin-top: 0.6rem; }')
  })
})
```

A leftover `@media` rule for the form shows up as a second `.categories-form` in that list.

- [ ] **Step 4: Run the tests and watch them fail**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL. 13 failed in `CreditCardsPage.test.tsx` and 1 in `manageCss.test.ts`:

| Test | Message |
|---|---|
| `a new category names no position — the server appends it after the last row` | `Unable to find an accessible element with the role "button" and name "+ New category"` |
| `reveals the Rent editor and returns focus on Escape` | `expected false to be true` |
| `puts the categories first and a "+ New category" slot under them, with the form closed` | `expected false to be true` |
| `opens from the slot as "New category": one group of the four fields in today’s order, the caret in Category name, the foot in its order` | `Unable to find an accessible element with the role "button" and name "+ New category"` |
| `closes on Close with the draft kept, the caret back on the slot that now says so` (categories) | `Unable to find an accessible element with the role "button" and name "+ New category"` |
| `closes on Escape while adding, the way Close does` (categories) | `Unable to find an accessible element with the role "button" and name "+ New category"` |
| `holds Close and Escape while the add is out, so its status or error is never put away unseen` (categories) | `Unable to find an accessible element with the role "button" and name "+ New category"` |
| `shows the form for an Edit as "Edit category" naming the row, with no Close, and closes it when the edit ends` | `expected undefined to be 'Edit category'` |
| `never leaves the caret on <body> when an edit is saved: …` (categories) | `expected false to be true` |
| `shows the form under the seed note as the empty list’s state — no slot, no Close — and a failed seed says so in its foot` | `Unable to find an element with the role "button" and name "+ New category"` |
| `puts the caret in Category name when the last category goes: the empty list opens the inset` | `expected false to be true` |
| `keeps the inset open in add mode when the category in edit is deleted — the caret stays in Category name, as today` | `expected undefined to be 'New category'` |
| `hands the caret to the slot when an edit ends on a row that is gone` | `expected false to be true` |
| `categories.css — … > keeps nothing of the old form but the gap the slot keeps above itself` | `expected [ '.categories-form', …(3) ] to deeply equal [ '.categories-form' ]` |

**Guard (passes now):** `reveals the RH Gold editor and returns focus on Escape`. The roster's inset already closes, since Task 1.

- [ ] **Step 5: Wire the inset in `CategoriesPanel.tsx`**

**5a. The imports.** The result reads:

```tsx
import BusyButton from '../feedback/BusyButton'
import { FormAddSlot, FormInsetClose } from '../feedback/FormAddSlot'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useFormInset } from '../feedback/useFormInset'
import { useSaveState } from '../feedback/useSaveState'
```

**5b. The state.** The request counter (`:133-:137`) stays exactly where it is: the hook reads the form's own save state, not the counter (Controller decisions, §10). Replace

```tsx
  const [baseline, setBaseline] = useState(EMPTY_CATEGORY)
  const saveState = useSaveState({ dirty: JSON.stringify(form) !== JSON.stringify(baseline) })
  const formRef = useRef<HTMLFormElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const editingRef = useLatest(editingId)
```

with

```tsx
  const [baseline, setBaseline] = useState(EMPTY_CATEGORY)
  // Named once: the save state reads it, and so does the slot's "· draft kept".
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline)
  const saveState = useSaveState({ dirty })
  const formRef = useRef<HTMLFormElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const editingRef = useLatest(editingId)
  // The list first, the form on demand (2026-12-08 manage tabs redesign spec §1.2, §3.3): the form
  // shows while it is open for adding, while a category is in edit, and as an empty list's state.
  // The page mounts this panel only once its categories have loaded, so an empty `categories` is a
  // real "no categories yet", never a list still on its way. `busy` is the form's OWN save, not the
  // panel's request count (deletes, Undo, reorders and the seed put no status in this foot): while
  // it runs, Close and Escape hold, so the save's status or error is never put away unseen.
  const inset = useFormInset({ formRef, editing: editingId !== null, empty: categories.length === 0, busy: saveState.status === 'saving' })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown, open, slotRef } = inset
  /** Where the caret goes when the row meant for it is not on screen: the form's first box while
   *  the inset shows, else the slot standing in its place — never a box in a hidden form, which
   *  would leave it on <body> (spec §1.2). */
  const formFallback = () => {
    const formEl = formRef.current
    return formEl !== null && !formEl.hidden ? formEl.querySelector<HTMLElement>('input') : slotRef.current
  }
```

The hook reads `saveState`, declared above it in the same block; no other hook moves. `focusRow` and `remove()` call what the hook returns, so the hook stays above them.

**5c.** In `focusRow`, replace

```tsx
    if (!row) { formRef.current?.querySelector<HTMLInputElement>('input')?.focus(); return }
```

with

```tsx
    if (!row) { formFallback()?.focus(); return }
```

**5d. The row in edit, for the head.** After `categoryById`, it reads:

```tsx
  const categoryById = new Map(ordered.map((category) => [category.id, category]))
  /** The category in edit as stored, for the inset's head. */
  const editedCategory = editingId === null ? undefined : categoryById.get(editingId)
```

**5e.** In `remove()`, replace

```tsx
      onDeleted: async () => {
        if (editingRef.current === category.id) resetForm()
        await reload()
      },
      focusAfter: () => (neighbour ? rowFor(neighbour.id)?.querySelector<HTMLElement>('[data-row-edit]') : null)
        ?? formRef.current?.querySelector<HTMLElement>('input') ?? null,
```

with

```tsx
      onDeleted: async () => {
        if (editingRef.current === category.id) {
          // The reset leaves the caret in Category name, as it always has. The inset stays open in
          // add mode, so that box is still on screen once the edit is gone (spec §1.2).
          open()
          resetForm()
        }
        await reload()
      },
      focusAfter: () => (neighbour ? rowFor(neighbour.id)?.querySelector<HTMLElement>('[data-row-edit]') : null)
        ?? formFallback(),
```

**5f. Remove the old form.** Delete the whole `<form ref={formRef} className="categories-form" …>…</form>` element (`:441-:515`). It runs from the `<form` line under the empty note's `)}` to its `</form>`, just above `{ordered.length > 0 && (`.

**5g. The slot and the inset.** The table block ends the panel today:

```tsx
          </div>
        </>
      )}
    </section>
```

Between that `)}` and `</section>`, insert:

```tsx
      {/* The list first, the form on demand (2026-12-08 manage tabs redesign spec §1.1, §3.3): the
          slot stands under the categories while the inset is closed, and the inset in its place
          while it is open. The slot's own reveal is Edit's: the caret lands in Category name. */}
      <FormAddSlot
        inset={inset}
        label="+ New category"
        draftKept={editingId === null && dirty}
        onOpen={() => revealEditor(formRef.current, '#reward-category-name')}
      />
      <form
        ref={formRef}
        className="categories-form form-inset form-inset-raised"
        hidden={!shown}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="form-inset-head">
          <h3 className="form-inset-title">{editingId !== null ? 'Edit category' : 'New category'}</h3>
          {editedCategory !== undefined && <span className="form-inset-mode">{editedCategory.name}</span>}
        </div>
        {/* One group, so no fieldset and no legend (spec §1.3): the boxes sit straight in the grid,
            in the order they are typed in, and the inset's title names them. */}
        <div className="form-fields">
          <label className="form-field">
            Category name
            <input
              id="reward-category-name"
              className="field-input"
              value={form.name}
              onChange={(e) => set('name')(e.target.value)}
            />
          </label>
          <label className="form-field">
            Annual spend override
            <AmountInput
              id="reward-category-spend"
              kind="money"
              value={form.annual_spend}
              onValueChange={set('annual_spend')}
              placeholder="blank = auto"
            />
          </label>
          <label className="form-field">
            Spending category (for auto weight)
            <select
              className="field-input"
              value={form.spending_category_id}
              onChange={(e) => set('spending_category_id')(e.target.value)}
            >
              <option value="">— none —</option>
              {spendingCategories.map((category) => (
                <option key={category.id} value={String(category.id)}>
                  {category.name}
                </option>
              ))}
            </select>
          </label>
          <label className="form-field">
            Pin to card
            <select
              className="field-input"
              value={form.pinned_card_id}
              onChange={(e) => set('pinned_card_id')(e.target.value)}
            >
              <option value="">— best card wins —</option>
              {activeCards.map((card) => (
                <option key={card.id} value={String(card.id)}>
                  {card.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {/* The order in every inset (spec §1.4): the submit, Cancel while editing, Close while
            adding, then the status text — a failure's sentence, or "Unsaved changes" / "Saved ✓". */}
        <div className="form-inset-foot">
          <SaveButton type="submit" className="button button-primary" state={saveState} aria-disabled={busy || undefined}>
            {editingId !== null ? 'Save category' : 'Add category'}
          </SaveButton>
          {editingId !== null && (
            <button
              type="button"
              className="button"
              aria-label="Cancel the category edit"
              onClick={cancelEdit}
            >
              Cancel
            </button>
          )}
          <FormInsetClose inset={inset} what="new category" />
          <FeedBanner error={error} />
          {error === null && <SaveStatus state={saveState} />}
        </div>
      </form>
```

Every control inside is today's, character for character. The changes are the wrapping, `className="form-field"` on each label, and the foot's order.

- [ ] **Step 6: Let the grammar draw the form, in `categories.css`**

Delete the form's own rules: `.categories-form` (its grid), `.categories-form label` and `.categories-form-actions` (`:1-:18`), and the `@media (max-width: 900px)` block (`:52-:56`). The whole file then reads:

```css
/* The add/edit form is an inset under the categories now (2026-12-08 manage tabs redesign spec
   §3.3), drawn by panels.css's form grammar: its group and 11rem grid, sentence-case labels over
   their boxes, one box height, words and pickers in the UI font. The form's own grid, label and
   actions rules gave way to it — a page rule outranking .form-field would have won. All it keeps is
   the slot's gap above it: the inset stands in the slot's place. */
.categories-form {
  margin-top: 0.6rem;
}
/* Cap the row list at ~10 rows and scroll the TABLE, never the page (comp-scroll's
   law, turned vertical). Shorter lists render naturally — max-height only bites when
   the list outgrows it. The sticky header needs the card's own solid surface or
   scrolling rows would ghost through it. */
.categories-scroll {
  max-height: 440px;
  overflow-y: auto;
}
.categories-scroll thead th {
  position: sticky;
  top: 0;
  background: var(--surface);
  z-index: 1;
}
.categories-table td .sub {
  color: var(--muted);
  font-size: 0.72rem;
  font-weight: 400;
}
/* Same panel-scoped row-action/edited-row rules as roster.css — without them the
   spec-required is-editing class is inert and portfolio.css's bare `.row-actions
   button` rules (globally bundled) leak into this table. */
.categories-table .row-actions {
  display: flex;
  gap: 0.4rem;
}
.categories-table .row-actions .button {
  padding: 0.3rem 0.6rem;
  font-size: 0.78rem;
}
.categories-table tr.is-editing td {
  background: var(--surface-2);
}
```

- [ ] **Step 7: Run the tests and watch them pass**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS. 137 passed in `CreditCardsPage.test.tsx` and 4 in `manageCss.test.ts`.

- [ ] **Step 8: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output, exit 0.

Run: `npx eslint src/components/creditcards/CategoriesPanel.tsx src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts`
Expected: the one known warning, and no errors. The warning is `react-refresh/only-export-components` at `SEED_CATEGORIES`, and it is already on the branch.

- [ ] **Step 9: Commit**

```bash
git add src/components/creditcards/CategoriesPanel.tsx src/components/creditcards/categories.css src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts
git commit -m "$(cat <<'EOF'
feat(credit-cards): Categories & weights lists first, its one-group form opens on demand

The category form moves under the table behind a "+ New category" slot
(spec §3.3): one group, so no fieldset (§1.3), the foot in §1.4's order with
Close while adding, open as the empty list's state under the seed note. A
save in flight holds Close and Escape: the form's own save state goes in
as busy. A delete or a save with no row to land
on hands the caret to the slot. categories.css gives the form's grid and
label rules to the grammar.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: The view's fixes — the categories' action box, the weight caption, the headers, the pills and the cap's fade

**Files:**
- Modify: `src/components/creditcards/CategoriesPanel.tsx`:
  - the import under `InfoHint` (`:19`);
  - a scroll ref under Task 4's `editedCategory`;
  - `ref` on `div.categories-scroll` (`:526` on the branch);
  - the action cell (`:569-:601` on the branch)
- Modify: `src/components/creditcards/categories.css`
- Modify: `src/components/creditcards/roster.css`
- Modify: `src/pages/CreditCardsPage.test.tsx`: a new `describe` at the end
- Modify: `src/components/creditcards/manageCss.test.ts`: two `describe`s

**What it does** (spec §3.3 "Fixes"):
- **The categories' action cell.** It follows commit 56081b94's roster pattern (`git show 56081b94 -- src/components/creditcards/`).
  - The three buttons move into `div.categories-actions` inside `td.row-actions`.
  - The flex rule moves from the `td` to that box: `.categories-table .row-actions` becomes `.categories-table .categories-actions`.
  - The cell stays a table cell. Its height and border then follow the row, and the row lines line up.
  - The buttons, names, order and handlers are unchanged. `data-row-edit` stays on Edit: `focusRow` and `focusAfter` find it with `querySelector`, at any depth.
  - `.categories-table .row-actions .button` (the buttons' size) stays. It is a descendant selector, so it still matches.
- **The weight caption** (`td .sub` in the Weight cell).
  - `display: block` puts it on its own line under the figure.
  - It takes the UI font stack, because the cell is a `.num` and the caption inherited its monospace. The stack is index.css's body font, restated as panels.css's `.stat-value-unit` does.
- **The Weight (categories) and Limit (roster) headers.** `th.num { font-family: inherit }`. That is (0,2,1), which outranks panels.css's `.data-table .num` (0,2,0) in any load order. The header keeps `.num`'s right alignment and reads in the UI font.
- **The status pills** (`td .badge`, both tables) lose `.badge`'s `margin-left: 0.5rem`. That margin is for a pill beside a title.
- **The categories cap** (`div.categories-scroll`, `max-height: 440px`) gets tableScroll.css's bottom fade.
  - `useScrollEdges(scrollRef, ordered.length > 0, 'xy')` writes the edges that still hide rows into `data-scroll-more`.
    - `'xy'` because the hook's only other mode, `'x'`, reads sideways edges only.
    - `active` because the box renders only once there are rows. This is the hook's documented shape for a conditional scroller.
  - A sticky `::after` at the box's foot fades in while "bottom" is named.
  - Reduced-motion, forced-colours and print rules follow tableScroll.css's.

- [ ] **Step 1: Write the failing tests**

Append at the end of `src/pages/CreditCardsPage.test.tsx`, after Task 4's describes:

```tsx
describe('CreditCardsPage — Categories & weights: the table’s own fixes (2026-12-08 manage tabs redesign spec §3.3)', () => {
  it('holds each row’s buttons in one box inside the cell, so the cell stays a table cell — the roster’s layout (56081b94)', async () => {
    renderManage()
    await screen.findByRole('button', { name: 'Edit Dining' })
    const cells = [...document.querySelectorAll('.categories-table td.row-actions')]
    expect(cells.map((cell) => [...cell.children].map((child) => child.className))).toEqual([
      ['categories-actions'],
      ['categories-actions'],
      ['categories-actions'],
    ])
    expect([...cells[1].children[0].children].map((button) => button.getAttribute('aria-label'))).toEqual([
      'Edit Dining',
      'Hide Dining',
      'Delete Dining',
    ])
  })

  it('names the rows hidden under the cap, so its foot can fade as the table-scroll boxes do', async () => {
    renderManage()
    await screen.findByRole('button', { name: 'Edit Dining' })
    const box = document.querySelector<HTMLElement>('.categories-scroll')!
    // jsdom lays nothing out: the box is faked as own properties, then announced with a scroll
    // (useScrollEdges.test.ts's idiom). A box that fits carries no attribute.
    expect(box.hasAttribute('data-scroll-more')).toBe(false)
    Object.defineProperty(box, 'scrollHeight', { value: 900, configurable: true })
    Object.defineProperty(box, 'clientHeight', { value: 440, configurable: true })
    box.dispatchEvent(new Event('scroll'))
    expect(box.getAttribute('data-scroll-more')).toBe('bottom')
    box.scrollTop = 460
    box.dispatchEvent(new Event('scroll'))
    expect(box.getAttribute('data-scroll-more')).toBe('top')
  })
})
```

Append at the end of `src/components/creditcards/manageCss.test.ts`:

```ts
describe('categories.css — the table’s own fixes (spec §3.3)', () => {
  it('lays the row buttons out in an inner box, leaving the cell a table cell (56081b94’s roster rule)', () => {
    expect(flat(CATEGORIES)).toContain('.categories-table .categories-actions { display: flex; gap: 0.4rem; }')
    expect(selectorsOf(CATEGORIES)).not.toContain('.categories-table .row-actions')
    expect(flat(CATEGORIES)).toContain('.categories-table .row-actions .button { padding: 0.3rem 0.6rem; font-size: 0.78rem; }')
  })

  it('puts the weight caption on a line of its own in the UI font, and the Weight header in that font too', () => {
    expect(flat(CATEGORIES)).toContain(
      ".categories-table td .sub { display: block; color: var(--muted); font-family: system-ui, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 0.72rem; font-weight: 400; }",
    )
    expect(flat(CATEGORIES)).toContain('.categories-table th.num { font-family: inherit; }')
  })

  it('starts the status pill at its cell’s edge', () => {
    expect(flat(CATEGORIES)).toContain('.categories-table td .badge { margin-left: 0; }')
  })

  it('fades the cap’s foot while rows hide below it, as the table-scroll boxes do', () => {
    expect(flat(CATEGORIES)).toContain(
      ".categories-scroll::after { content: ''; position: sticky; left: 0; bottom: 0; z-index: 1; display: block; height: 28px; margin-top: -28px; pointer-events: none; background: linear-gradient(to bottom, transparent, var(--surface)); opacity: 0; }",
    )
    expect(flat(CATEGORIES)).toContain('.categories-scroll[data-scroll-more~="bottom"]::after { opacity: 1; }')
    expect(flat(CATEGORIES)).toContain(
      '@media (prefers-reduced-motion: no-preference) { .categories-scroll::after { transition: opacity var(--t-fast) var(--ease-out); } }',
    )
    expect(flat(CATEGORIES)).toContain('@media (forced-colors: active) { .categories-scroll::after { display: none; } }')
    expect(flat(CATEGORIES)).toContain('@media print { .categories-scroll::after { display: none; } }')
  })
})

describe('roster.css — the table’s own fixes (spec §3.3)', () => {
  it('sets the Limit header in the UI font and starts the status pill at its cell’s edge', () => {
    expect(flat(ROSTER)).toContain('.roster-table th.num { font-family: inherit; }')
    expect(flat(ROSTER)).toContain('.roster-table td .badge { margin-left: 0; }')
  })
})
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL. 2 failed in `CreditCardsPage.test.tsx` and 5 in `manageCss.test.ts`:

| Test | Message |
|---|---|
| `holds each row’s buttons in one box inside the cell, so the cell stays a table cell — the roster’s layout (56081b94)` | `expected [ Array(3) ] to deeply equal [ [ 'categories-actions' ], …(2) ]` |
| `names the rows hidden under the cap, so its foot can fade as the table-scroll boxes do` | `expected null to be 'bottom'` |
| `lays the row buttons out in an inner box, leaving the cell a table cell (56081b94’s roster rule)` | `expected ' .categories-form { margin-top: 0.6re…' to contain '.categories-table .categories-actions…'` |
| `puts the weight caption on a line of its own in the UI font, and the Weight header in that font too` | `expected ' .categories-form { margin-top: 0.6re…' to contain '.categories-table td .sub { display: …'` |
| `starts the status pill at its cell’s edge` | `expected ' .categories-form { margin-top: 0.6re…' to contain '.categories-table td .badge { margin-…'` |
| `fades the cap’s foot while rows hide below it, as the table-scroll boxes do` | `expected ' .categories-form { margin-top: 0.6re…' to contain '.categories-scroll::after { content: …'` |
| `sets the Limit header in the UI font and starts the status pill at its cell’s edge` | `expected ' .roster-form { margin-top: 0.6rem; }…' to contain '.roster-table th.num { font-family: i…'` |

- [ ] **Step 3: Implement the box and the edges in `CategoriesPanel.tsx`**

**3a.** The hook's import joins under `InfoHint`:

```tsx
import InfoHint from '../InfoHint'
import { useScrollEdges } from '../useScrollEdges'
```

**3b.** Under Task 4's `editedCategory`, add the scroll ref and the hook. The block then reads:

```tsx
  const categoryById = new Map(ordered.map((category) => [category.id, category]))
  /** The category in edit as stored, for the inset's head. */
  const editedCategory = editingId === null ? undefined : categoryById.get(editingId)
  // The cap's "more below" (2026-12-08 manage tabs redesign spec §3.3): the box names the edges that
  // still hide rows, and categories.css fades its foot while rows hide there, as the table-scroll
  // boxes do. `active`, because the box renders only once there are rows.
  const scrollRef = useRef<HTMLDivElement>(null)
  useScrollEdges(scrollRef, ordered.length > 0, 'xy')
```

**3c.** Replace `          <div className="categories-scroll">` with:

```tsx
          <div className="categories-scroll" ref={scrollRef}>
```

**3d.** The action cell: wrap its three `BusyButton`s, unchanged, in `div.categories-actions`, re-indented by two spaces. The cell then reads:

```tsx
                    <td className="row-actions">
                      <div className="categories-actions">
                        <BusyButton
                          type="button"
                          className="button"
                          data-row-edit
                          aria-label={`Edit ${category.name}`}
                          inert={busy || rowBusy.has(category.id) || reorder.active}
                          onClick={() => startEdit(category)}
                        >
                          Edit
                        </BusyButton>
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={
                            category.is_active ? `Hide ${category.name}` : `Show ${category.name}`
                          }
                          busy={rowBusy.has(category.id)}
                          inert={busy || reorder.active}
                          onClick={() => toggleActive(category)}
                        >
                          {category.is_active ? 'Hide' : 'Show'}
                        </BusyButton>
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={`Delete ${category.name}`}
                          inert={busy || rowBusy.has(category.id) || reorder.active}
                          onClick={() => remove(category)}
                        >
                          Delete
                        </BusyButton>
                      </div>
                    </td>
```

- [ ] **Step 4: The categories' CSS**

`src/components/creditcards/categories.css` gains:
- the fade, after the sticky-header rule;
- `display: block` and the UI font on `.sub`;
- the `th.num` and `.badge` rules;
- the action box's selector.

The whole file then reads:

```css
/* The add/edit form is an inset under the categories now (2026-12-08 manage tabs redesign spec
   §3.3), drawn by panels.css's form grammar: its group and 11rem grid, sentence-case labels over
   their boxes, one box height, words and pickers in the UI font. The form's own grid, label and
   actions rules gave way to it — a page rule outranking .form-field would have won. All it keeps is
   the slot's gap above it: the inset stands in the slot's place. */
.categories-form {
  margin-top: 0.6rem;
}
/* Cap the row list at ~10 rows and scroll the TABLE, never the page (comp-scroll's
   law, turned vertical). Shorter lists render naturally — max-height only bites when
   the list outgrows it. The sticky header needs the card's own solid surface or
   scrolling rows would ghost through it. */
.categories-scroll {
  max-height: 440px;
  overflow-y: auto;
}
.categories-scroll thead th {
  position: sticky;
  top: 0;
  background: var(--surface);
  z-index: 1;
}
/* "More below" (spec §3.3): tableScroll.css's fade, for this older cap — a child of the box stuck
   to its foot while rows hide there (useScrollEdges' "bottom"), so the cap no longer cuts a row in
   half with no cue. Hidden at the end: the last row is never faded. */
.categories-scroll::after {
  content: '';
  position: sticky;
  left: 0;
  bottom: 0;
  z-index: 1;
  display: block;
  height: 28px;
  margin-top: -28px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--surface));
  opacity: 0;
}
.categories-scroll[data-scroll-more~="bottom"]::after {
  opacity: 1;
}
@media (prefers-reduced-motion: no-preference) {
  .categories-scroll::after {
    transition: opacity var(--t-fast) var(--ease-out);
  }
}
/* Forced colours drop author backgrounds (a gradient left there reads as a smear), and paper has no
   "more below": tableScroll.css's two hides, for this box. */
@media (forced-colors: active) {
  .categories-scroll::after {
    display: none;
  }
}
@media print {
  .categories-scroll::after {
    display: none;
  }
}
/* The weight's caption is a line of its own under the figure (spec §3.3), in the UI font: the cell
   is a .num, whose monospace it would otherwise take. The stack is index.css's body font, restated
   as panels.css's .stat-value-unit does. */
.categories-table td .sub {
  display: block;
  color: var(--muted);
  font-family: system-ui, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 0.72rem;
  font-weight: 400;
}
/* Headers are words, not figures: the Weight header keeps .num's right alignment, not its
   monospace. (0,2,1) outranks panels.css's `.data-table .num` (0,2,0) in any load order. */
.categories-table th.num {
  font-family: inherit;
}
/* The status pill starts its cell: .badge's left margin is for a pill beside a title. */
.categories-table td .badge {
  margin-left: 0;
}
/* Same panel-scoped row-action/edited-row rules as roster.css — without them the
   spec-required is-editing class is inert and portfolio.css's bare `.row-actions
   button` rules (globally bundled) leak into this table. */
/* Keep the td a table cell so its height and border follow the row (roster.css's 56081b94 fix):
   only the inner button group uses flex; the cell keeps the shared sticky-column styles. */
.categories-table .categories-actions {
  display: flex;
  gap: 0.4rem;
}
.categories-table .row-actions .button {
  padding: 0.3rem 0.6rem;
  font-size: 0.78rem;
}
.categories-table tr.is-editing td {
  background: var(--surface-2);
}
```

- [ ] **Step 5: The roster's CSS**

`src/components/creditcards/roster.css` gains the `th.num` and `.badge` rules after `.roster-table td .sub`. The whole file then reads:

```css
/* CardsPanel only. The shared vocabulary (.card, .eyebrow, .data-table, .badge,
   .field-input, .button, .error-banner, .empty-note) lives in panels.css and is not
   redefined here. */

/* The add/edit form is an inset under the roster now (2026-12-08 manage tabs redesign spec §3.3),
   drawn by panels.css's form grammar: its groups and 11rem grid, sentence-case labels over their
   boxes, one box height, and dates, words and pickers in the UI font from the start. The form's
   own grid, label, span and word-box rules gave way to it — a page rule outranking .form-field
   would have won. All it keeps is the slot's gap above it: the inset stands in the slot's place. */
.roster-form {
  margin-top: 0.6rem;
}
/* .sub is per-feature CSS in this codebase (portfolio.css precedent), not global. */
.roster-table td .sub {
  display: block;
  color: var(--muted);
  font-size: 0.72rem;
  font-weight: 400;
}
/* Headers are words, not figures: the Limit header keeps .num's right alignment, not its monospace
   (2026-12-08 manage tabs redesign spec §3.3). (0,2,1) outranks panels.css's `.data-table .num`
   (0,2,0) in any load order. */
.roster-table th.num {
  font-family: inherit;
}
/* The status pill starts its cell: .badge's left margin is for a pill beside a title. */
.roster-table td .badge {
  margin-left: 0;
}
/* The house's row-action and edited-row rules (CompPage.css / EsppPage.css) are PAGE-scoped
   in those features, and this feature's page sheet is deliberately empty — the feature CSS
   travels with the components. So they live here, scoped to this panel's own table rather
   than leaking a bare `.row-actions` into every sibling panel on the page. */
/* Keep the td a table cell so its height and border follow wrapped rows. Only the
   inner button group uses flex; the cell retains the shared sticky-column styles. */
.roster-table .roster-actions {
  display: flex;
  gap: 0.4rem;
}
.roster-table .row-actions .button {
  padding: 0.3rem 0.6rem;
  font-size: 0.78rem;
}
.roster-table tr.is-editing td {
  background: var(--surface-2);
}
```

- [ ] **Step 6: Run the tests and watch them pass**

Run: `npx vitest run src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts src/components/useScrollEdges.test.ts src/focusCss.test.ts src/components/tableScrollCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS. 139 passed in `CreditCardsPage.test.tsx` and 9 in `manageCss.test.ts`. The three neighbours pass unchanged:
- `focusCss.test.ts` lists `.categories-scroll` as a focus-ring container;
- `tableScrollCss.test.ts` pins index.css's print release of the cap;
- `useScrollEdges.test.ts` is the hook's own test.

- [ ] **Step 7: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit`
Expected: no output, exit 0.

Run: `npx eslint src/components/creditcards/CategoriesPanel.tsx src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts`
Expected: the one known `SEED_CATEGORIES` warning, and no errors.

- [ ] **Step 8: Commit**

```bash
git add src/components/creditcards/CategoriesPanel.tsx src/components/creditcards/categories.css src/components/creditcards/roster.css src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts
git commit -m "$(cat <<'EOF'
fix(credit-cards): the categories' rows line up, and Manage's captions, headers, pills and cap read right

The categories' action cell keeps its buttons in an inner box, as the roster
has since 56081b94, so the cell stays a table cell (spec §3.3). The weight
caption takes its own line in the UI font, the Weight and Limit headers drop
the figures' monospace, the status pills lose the badge's stray margin, and the
categories cap fades its foot while rows hide below it.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: The guide's Credit cards steps

**Files:**
- Create: `src/guide/cardsGuide.test.ts`
- Modify: `src/guide/content/pages-tracking.tsx`: four Credit cards steps (`:594`, `:607`, `:620`, `:632`), and nothing else

**What it does** (spec §5, and the guide's own verb "Press"):
- A step that types or picks in a Manage form now first says how to open it.
- `cards-add` keeps its "Manage opens with the name box focused", which Task 3 keeps true. It also names the slot.
- `cards-owner`'s first step would pass the 160-character fence (`guideContent.test.ts`) once the slot is named, so its second sentence becomes a step of its own. Every sentence survives.
- **The fence.** `guideContent.test.ts` checks that every bold label in a step exists in the source. "+ New card" and "+ New category" are written out whole in `label="+ New card"` and `label="+ New category"` (Tasks 1 and 4). "Edit", "Opened", "Owner", "Joint" and "Category name" were already there.

| Task | Step | Today | After | Chars |
|---|---|---|---|---|
| `cards-add` | 1 | "Press **+ Add card** in the title row — Manage opens with the name box focused." | "Press **+ Add card** in the title row — Manage opens with the name box focused. Or, on Manage, press **+ New card** under the roster." | 133 |
| `cards-opened-date` | 1 | "Type the day the card was opened." | "Press **Edit** on the card — or **+ New card** for a new one — then type the day it was opened in **Opened**." | 109 |
| `cards-owner` | 1 | "Pick a person in **Owner**, or pick **Joint** for a shared card. A new card follows the selected owner; on All it starts on the primary person." | "Press **Edit** on the card — or **+ New card** for a new one — then pick a person in **Owner**, or **Joint** for a shared card." | 127 |
| `cards-owner` | 2 (new) | — | "A new card follows the selected owner; on All it starts on the primary person." | 78 |
| `cards-category-add` | 1 | "Type the **Category name**." | "Press **+ New category** under the list — with none yet, the form is already open — then type the **Category name**." | 116 |

- [ ] **Step 1: Write the copy pins**

Create `src/guide/cardsGuide.test.ts`, in the pattern of `esppGuide.test.ts` and `filingGuide.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import type { GuideCard, GuideTask } from './types'

// Credit cards → Manage in the guide's words (2026-12-08 manage tabs redesign spec §5): the roster's
// form and the categories' form open on demand now, from "+ New card" and "+ New category" under
// their lists, so a step that types into either opens it first; the header's "+ Add card" still
// lands in the name box (§1.6). guideContent.test.ts already fences every label against the UI;
// this pins the words.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const task = (id: string): GuideTask | undefined =>
  cards.flatMap((card) => [...card.tasks, ...(card.more ?? [])]).find((t) => t.id === id)
/** A task's steps, in order. */
const steps = (id: string): string[] => task(id)?.steps ?? []

describe('the Credit cards guide card — the Manage forms open on demand (2026-12-08 manage tabs redesign spec §5)', () => {
  it('keeps the header’s + Add card landing in the name box, and names the slot under the roster', () => {
    expect(steps('cards-add')[0]).toBe(
      'Press **+ Add card** in the title row — Manage opens with the name box focused. Or, on Manage, press **+ New card** under the roster.',
    )
  })

  it('opens the card’s form before a step types or picks in it', () => {
    expect(steps('cards-opened-date')[0]).toBe(
      'Press **Edit** on the card — or **+ New card** for a new one — then type the day it was opened in **Opened**.',
    )
    expect(steps('cards-owner').slice(0, 2)).toEqual([
      'Press **Edit** on the card — or **+ New card** for a new one — then pick a person in **Owner**, or **Joint** for a shared card.',
      'A new card follows the selected owner; on All it starts on the primary person.',
    ])
  })

  it('opens the category form from its slot', () => {
    expect(steps('cards-category-add')[0]).toBe(
      'Press **+ New category** under the list — with none yet, the form is already open — then type the **Category name**.',
    )
  })
})
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run src/guide/cardsGuide.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 3 failed:

| Test | Message |
|---|---|
| `keeps the header’s + Add card landing in the name box, and names the slot under the roster` | `expected 'Press **+ Add card** in the title row…' to be 'Press **+ Add card** in the title row…'` |
| `opens the card’s form before a step types or picks in it` | `expected 'Type the day the card was opened.' to be 'Press **Edit** on the card — or **+ N…'` |
| `opens the category form from its slot` | `expected 'Type the **Category name**.' to be 'Press **+ New category** under the li…'` |

The two cards-add strings share their first 40 characters, so the diff is past the cut.

- [ ] **Step 3: Rewrite the four steps in `src/guide/content/pages-tracking.tsx`**

Each old line occurs once in the file.

Replace

```tsx
          'Press **+ Add card** in the title row — Manage opens with the name box focused.',
```

with

```tsx
          'Press **+ Add card** in the title row — Manage opens with the name box focused. Or, on Manage, press **+ New card** under the roster.',
```

Replace

```tsx
          'Type the day the card was opened.',
```

with

```tsx
          'Press **Edit** on the card — or **+ New card** for a new one — then type the day it was opened in **Opened**.',
```

Replace

```tsx
          'Pick a person in **Owner**, or pick **Joint** for a shared card. A new card follows the selected owner; on All it starts on the primary person.',
```

with

```tsx
          'Press **Edit** on the card — or **+ New card** for a new one — then pick a person in **Owner**, or **Joint** for a shared card.',
          'A new card follows the selected owner; on All it starts on the primary person.',
```

Replace

```tsx
          'Type the **Category name**.',
```

with

```tsx
          'Press **+ New category** under the list — with none yet, the form is already open — then type the **Category name**.',
```

- [ ] **Step 4: Run the guide's suites and watch them pass**

Run: `npx vitest run src/guide/cardsGuide.test.ts src/guide/guideContent.test.ts src/guide/search.test.ts src/guide/palette.test.ts src/guide/GuideCard.test.tsx src/pages/GuidePage.test.tsx src/components/paletteRegistry.test.ts src/components/paletteRegistry.guide.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS.
- `cardsGuide.test.ts`: 3 passed.
- `guideContent.test.ts`: the label fence, the 160-character limit and the required ids all hold.
- `paletteRegistry.test.ts`'s "answers "add a card" with the guide task that walks it" still ranks `guide:cards-add` first.

- [ ] **Step 5: Lint**

Run: `npx eslint src/guide/cardsGuide.test.ts src/guide/content/pages-tracking.tsx`
Expected: no problems.

- [ ] **Step 6: Commit**

```bash
git add src/guide/cardsGuide.test.ts src/guide/content/pages-tracking.tsx
git commit -m "$(cat <<'EOF'
fix(guide): the Credit cards steps open the Manage forms from "+ New card" and "+ New category"

The roster's and the categories' forms open on demand now (spec §5): the steps
that type or pick in them say "Press **Edit** … or **+ New card**" and "Press
**+ New category**" first, and cards-add names the slot under the roster while
keeping the header's landing. cardsGuide.test.ts pins the words.

Co-Authored-By: Claude <noreply@anthropic.com>
EOF
)"
```

---

## 6. Final verification (the lane's last step, before handing back)

- [ ] **Run every suite this lane touches or borders:**

Run:

```bash
npx vitest run src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts src/guide/cardsGuide.test.ts src/guide/guideContent.test.ts src/guide/search.test.ts src/guide/palette.test.ts src/components/paletteRegistry.test.ts src/components/paletteRegistry.guide.test.ts src/guide/GuideCard.test.tsx src/pages/GuidePage.test.tsx src/components/formGrammar.test.ts src/components/feedback/formInset.test.tsx src/focusCss.test.ts src/components/tableScrollCss.test.ts src/components/creditcards/carddetailCss.test.ts src/components/creditcards/RewardsMatrix.test.tsx src/components/useScrollEdges.test.ts src/components/shell/LocalSections.test.tsx --minWorkers=1 --maxWorkers=1
```

Expected: `Test Files  18 passed (18)` and `Tests  315 passed (315)`. That count was taken on ba97141f plus this plan. If another lane has merged into the guide suites since, the count moves, but nothing may fail.

- [ ] **Types:** `npx tsc -p tsconfig.app.json --noEmit` prints nothing and exits 0.
- [ ] **Lint:**

```bash
npx eslint src/components/creditcards/CardsPanel.tsx src/components/creditcards/CategoriesPanel.tsx src/pages/CreditCardsPage.tsx src/pages/CreditCardsPage.test.tsx src/components/creditcards/manageCss.test.ts src/guide/cardsGuide.test.ts src/guide/content/pages-tracking.tsx
```

Expected: `✖ 1 problem (0 errors, 1 warning)`, the known `SEED_CATEGORIES` warning.

- [ ] **The diff's reach:** `git diff --stat <base>..HEAD` names only the nine files in §3, in six commits:
  - `CardsPanel.tsx`, `CategoriesPanel.tsx`, `roster.css`, `categories.css`;
  - `CreditCardsPage.tsx`, `CreditCardsPage.test.tsx`;
  - `manageCss.test.ts`, `cardsGuide.test.ts`, `pages-tracking.tsx`.
- [ ] **No figure, id or name moved:** `git diff <base>..HEAD -- src/components/creditcards/CardsPanel.tsx src/components/creditcards/CategoriesPanel.tsx | grep -E '^[-+].*\b(id|name)="'` lists each id line twice, once removed and once added. The ids are `card-name`, `card-annual-fee`, `card-point-value`, `reward-category-name` and `reward-category-spend`, each unchanged. Neither form has a `name=` attribute.

## 7. Layout risks (for the controller's screenshots at 1440, 1280 and 1024, dark and light)

The implementer runs no visual check. These are the places a picture can go wrong:

1. **Long labels.** "Spending category (for auto weight)" probably wraps at the grammar's 11rem column. Its box then drops a line below its neighbours (§1.3 allows that: only its own box moves). The roster's "Linked liability account" may wrap the same way at 1024.
2. **Empty tracks.** The roster's groups hold 4 fields in `repeat(auto-fill, minmax(11rem, 1fr))`. A wide card at 1440 can fit 5–6 tracks, which leaves empty tracks after each group's fourth field. Card notes spans the whole row (`form-field-wide`) where it used to span two of four columns.
3. **The error banner in the foot.** `FeedBanner` (`.error-banner`: `margin: 0.75rem 0`, a border, padding) now follows the buttons in a wrapping flex row with `align-items: center`.
   - A short sentence ("Card name is required", "Seeding failed") may sit beside the buttons, and its vertical margin makes that row taller.
   - A long one wraps to a line of its own.
   - Check one of each.
4. **The cap's fade.** Its 28px covers the last visible rows while more hide below. TableScroll reserves the fade's height for a revealed row; this older cap does not. So a row that `revealRow` brings into view at the box's foot (a keyboard reorder, the flash after a save) can sit partly under the fade.
5. **Sideways masks.** With `'xy'` the categories box also names "left" and "right". At narrow widths the table can scroll sideways. panels.css's global `[data-scroll-more~="left"]:not(:has(.col-identity))` mask then fades the box's left 28px, the grip column, while it is scrolled right. The right mask stays off because the table has `.row-actions`.
6. **Opened.** The date box changes from monospace to the UI font. The grammar's `input.field-input:not([inputmode])` matches `type="date"`, where the old roster rule left it monospace. Check its width at 1024, and the native picker icon in dark mode.
7. **The header's "+ Add card".** The press switches views (LocalSectionPanel's 6px entrance) and then smooth-scrolls the inset into view (`revealEditor`, `block: 'nearest'`). Check that the whole inset lands clear of the sticky scope row, with no jump.
8. **Taller rows.** The weight caption on its own line makes every captioned Weight row a line taller. The 440px cap then holds fewer rows.
9. **The pills.** With the badge's left margin gone, the Status pill starts at the cell's padding. Check that it lines up with the header's text.
10. **The raised inset.** Both insets use `--surface-2` inside a `--surface` card, under a table. Check the contrast between the slot's dashed border, the inset's border and the table's last hairline in both themes.
11. **The empty states.** In the empty roster, "No cards yet — add your first card below." is followed straight by the open inset. In the empty categories list, the seed note and button come first, then the inset. Check that the spacing reads as one block, not two.
12. **Close while the form's own save is out** (superseded by §10.12 and 63fc02fc). Close is a BusyButton that goes quiet only while `saveState.status === 'saving'`: `aria-disabled`, the press swallowed, the caret kept, never native `disabled`. A delete, an Undo or a reorder leaves it a plain Close. Check that the quiet look during a quick save is not a jarring blink, in both themes.

## 8. Self-review against the spec

**Spec coverage:**

| Spec | Where |
|---|---|
| §1.1 card head unchanged; rules line | Neither heading nor InfoHint is touched. Credit cards has no rules paragraph and gets none (§1.5's table). |
| §1.1 list unchanged | Neither table changes content or order. T5 changes only the action cell's inner wrapper and CSS. |
| §1.1 slot, written out whole, "· draft kept" | T1 and T4: `label="+ New card"` and `label="+ New category"`. `draftKept` is pinned by the "closes on Close with the draft kept" tests. |
| §1.1 inset: head, groups, foot, Close | T1 and T4, with their "opens from the slot", "groups …" and foot tests. |
| §1.2 form never unmounts | `hidden={!shown}` on the existing `<form>`. Its ref, state and listeners stay. |
| §1.2 the slot's `onOpen` reveals the Edit's field | T1 (`#card-name`), T4 (`#reward-category-name`). |
| §1.2 an Edit shows the inset | `editing: editingId !== null`; `startEdit`'s `flushSync` commits it before `revealEditor`. Pinned by the "Edit card" / "Edit category" tests and §4 rows 1, 7–11. |
| §1.2 entry points open first | T3 (`openAdd`). |
| §1.2 an empty list shows it, latched; `empty` only once loaded | T1 and T4 (`cards.length` / `categories.length`, mounted only once loaded). Pinned by the empty-state tests, including "keeps it open once the first card lands", and by T1's loading guard. |
| §1.2 `initiallyOpen` | Not used: no Credit cards entry mounts the form open. |
| §1.2 after an add the inset stays open | Unchanged code path. Pinned by the existing add-flow tests and the empty-roster test. |
| §1.2 after an edit ends | The hook. Pinned by the Cancel/Escape tests and "stays open in add mode when the edit began with the inset open for adding". |
| §1.2 Close, Escape | The foundation's `FormInsetClose` and Escape binding. Pinned per inset. |
| §1.2 a save in flight holds the inset (ba97141f, 63fc02fc) | T1 and T4 pass `busy: saveState.status === 'saving'`, the form's own save; nothing new is tracked and no hook moves. Pinned by each inset's "holds Close and Escape while the add is out" test, which presses Close and Escape mid-save and fails with `expected true to be false` when `busy` is not passed (checked against the panels without it). |
| §1.2 focus never falls | The hook's hand-off. Pinned by each inset's "never leaves the caret on `<body>` when an edit is saved" test, plus T2 and T4's focus describes. |
| §1.2 delete fallbacks, while closed and when the list empties | T2 and T4 (`formFallback`). Pinned by the "last card goes" / "last category goes" and "no row in scope" tests. |
| §1.2 hooks lint | Members are destructured (`{ shown, open, slotRef }`). `inset` is passed whole to the slot and to Close. |
| §1.3 groups follow DOM order; unique legends | T1's groups test pins all nine labels in order. "Card & rewards" and "Holders & account" appear nowhere else on the page (no other `<legend>` under `src/components/creditcards/` or in the page). |
| §1.3 one-group inset | T4: no fieldset or legend; `.form-fields` straight in the form; pinned. |
| §1.3 labels and controls | The page's label rules are removed (T1, T4). The grammar draws labels, heights and the word-box font. The page-wide word-box rule stays (see Open questions). AmountInputs keep `inputmode`, so they keep the figures' monospace. |
| §1.4 foot order; submit look; submit in the form; no `.form-actions` | T1 and T4, pinned by `footOrder` through add, unsaved, failed, edit and unsaved edit. The SaveButton is untouched. |
| §1.5 rules lines | None for Credit cards. Nothing moves, so no sentence of help is lost. Both InfoHints are untouched. |
| §1.6 header "+ Add card" | T3: after the restore, by effect and frame order rather than a timeout. "While an edit is open it still just focuses the edit's name box" is pinned. |
| §3.3 roster order, groups, empty note | T1. The note's wording is under Open questions. |
| §3.3 categories order, one group, seed button stays | T4. The seed-state test pins the button's place above the open inset. |
| §3.3 page left-align rule | Kept, with a pin. It still serves the card detail and the matrix (Open questions). |
| §3.3 fixes (five) | T5: action box, caption, headers, fade, pills. Each has a DOM or CSS pin. |
| §4 TDD, tests that type assert open, CSS pins | Every task: red, then green. §4 rows 1–13. `manageCss.test.ts`. |
| §5 guide | T6, using the guide's "Press" per the coordinator. The fence and the 160-character limit hold. |

**Placeholder scan:** every code step shows the code. Each "the whole file then reads" block is the file. Line numbers are the branch's own, for orientation. Every replacement quotes its exact old text; the two form deletions (Task 1 6d, Task 4 5f) name the element and its first and last lines.

**Type and name consistency:**
- `CardsPanelHandle.openAdd` is defined in T3 and called in T3's page effect.
- `formFallback` is defined in T2 (cards) and T4 (categories), and used only there.
- `inset`'s destructuring grows from `{ shown }` (T1) to `{ shown, open, slotRef }` (T2). T3's `useImperativeHandle` uses `open`.
- The inset's `busy` is `saveState.status === 'saving'` in T1 (cards) and T4 (categories). The request counter `const { busy, track } = useRequestCount()` stays where it is, and its readers (`submit`, the SaveButton, the rows' and the reorder's locks, and the categories' seed button) are unchanged.
- The test helpers (`rosterForm`, `categoriesForm`, `slot`, `openInset`, `labelWords`, `footOrder`) are added in T1, before any use.
- `renderManage(entry)` is added in T2, before its first caller with an argument.
- `manageCss.test.ts`'s `CATEGORIES` is added in T4, with its first use.

## 9. Open questions

1. **The roster's empty-note words (spec §3.3).** The spec reads: "add your first card above" becomes "+ New card below".
   - With no cards the roster IS empty, so the inset shows open in the slot's place and the slot is hidden. A note naming "+ New card" would point at a button that is not there.
   - Planned: "No cards yet — add your first card below." The open form is right below. The scoped note becomes "No cards for this owner yet — add one below or select All.", where the slot does stand below.
   - If the controller wants the slot named in the scoped note, it is one string: "No cards for this owner yet — press + New card below or select All." The pin in T1's "points a scope that holds no cards at the slot below" would move with it.
2. **`CreditCardsPage.css:4-:8` stays.** The spec says to remove it "only where nothing outside the insets depends on it". Three boxes outside the insets read as words only through it: the card detail's Credit label (`CardDetail.tsx:438`), its Limit note (`:544`), and the rewards matrix's Condition note (`RewardsMatrix.tsx:416`). Inside the insets it agrees with the grammar. A pin in `manageCss.test.ts` keeps it.
3. **Deleting the row that is in edit (both panels).**
   - Spec §1.2 says an ended edit falls back to add mode, closed unless the inset was open for adding.
   - The hard rule says every existing focus move must still land. Today that delete leaves the caret in the name box, through `resetForm()`.
   - Planned: `open()` before the reset. The inset stays open in add mode and the caret lands where it does today.
   - The alternative is to drop `open()`: the inset closes, and the hook hands the caret to the slot. That moves today's landing, so the plan does not take it.
4. **`revealEditor` replaces the header's bare `focus()`.** It is the reveal the slot and Edit already use. It scrolls the whole inset into view, clear of the sticky scope row; a bare `focus()` scrolls only the box, and can leave it under that row. It also selects the box's text.
   - So with a kept add draft, the press selects the drafted name, where today it put the caret at its end.
   - Keeping today's caret exactly would need `open()`, then `focus()`, then a separate `scrollIntoView`. That would be a second reveal path for the same box.
5. **A cached "no cards" snapshot.** Suppose the seeded snapshot holds an empty list and the fresh load brings rows. The hook's latch keeps the inset open, now with Close, until it is closed.
   - That is the foundation's documented latch, and it only happens when the cache was empty.
   - The alternative, keying `empty` off a "fresh" flag, would need the page to pass its load state down.
6. **`'xy'` brings sideways tokens too.** The hook has no "y only" mode. At narrow widths the categories box can now pick up panels.css's global left-edge mask while it is scrolled sideways (Layout risk 5).
   - Options: accept it; or add `section.card .categories-scroll[data-scroll-more] { mask-image: none; }` to categories.css, whose (0,3,1) outranks the global rule's (0,2,0) in any load order; or give `useScrollEdges` a `'y'` mode. That last is a shared hook outside this lane.
7. **The fade and `revealRow` (Layout risk 4).** Keeping a revealed row clear of the fade needs `reveal.ts`'s `ensureVisible` to learn the fade's height, as TableScroll's `revealInBox` does. That is shared code, outside this lane.
8. **The legacy links.** `?add=1` and `#card-name` resolve to Manage through `resolveLegacy`, as today. They have not focused Card name since useScope's arrival write, and this plan does not make them open the inset. Spec §1.6 accepts "one click short of the form" for links that only reach a card.
9. **The Card notes group has no title.** "Card & rewards" and "Holders & account" carry legends. Spec §3.3 lists Card notes after them, "(wide)", with no group name, so it sits in a plain `div.form-group`. A `fieldset` with no legend would be announced as an unnamed group. If the controller wants a title ("Notes"), it is a `fieldset` with `legend.form-group-title`, and T1's groups test moves with it.
10. **`empty` reads the props, the empty note reads `ordered`.** The categories' empty note follows `ordered`, the list a reorder layer may be showing. The hook's `empty` reads `categories.length` (and `cards.length`) instead, because the hook sits above `ordered`'s declaration, which the compiler lint requires. The two lists differ only while a reorder shows its own order, and a reorder never changes the row count. Once a list has been empty, the hook's latch keeps the inset open anyway.
11. **This lane needs no foundation or grammar change.** Nothing here edits `useFormInset.ts`, `FormAddSlot.tsx` or panels.css. Question 12 is a note for the foundation's owner, not a need of this lane.
12. **Close is natively `disabled` while busy (the foundation, ba97141f), and a disabled button can drop the caret.**
    - BusyButton's own contract (C3, `BusyButton.tsx`) avoids native `disabled` for this reason: "a disabled button drops the focus it holds, and focus must never fall to `<body>` mid-save". It goes quiet with `aria-disabled` and swallows the press instead.
    - Close holds the caret when a request starts only if the caret was left on it. One path: a browser that does not focus a button on click (Safari, and Firefox on macOS). A keyboard user tabs to Close, then clicks a row's Delete or drags a grip. The request disables Close under the caret, and the caret can fall to `<body>`.
    - The hook's hand-off does not catch this: it runs only when the inset hides, and here the inset stays shown.
    - The rare path is the foundation's, not this lane's: this lane passes `busy` as spec §1.2 asks. The option for the foundation is BusyButton's way: `aria-disabled` while busy, with the press swallowed.
    - This lane's two "holds Close and Escape" tests press Close and read the result. They never read `disabled`, so they pass either way.

## 10. Controller decisions (2026-12-08)

These settle §9. Where one changes this plan, the plan text above already says so.

1. **Accepted as planned.** "No cards yet — add your first card below." and "No cards for this owner yet — add one below or select All." Spec §3.3 now says so.
2. **Accepted.** `CreditCardsPage.css:4-8` stays, pinned.
3. **Accepted.** `open()` before the reset when the row in edit is deleted, so today's landing in the name box holds. Spec §3.3 now says so.
4. **Accepted.** The header press uses `revealEditor` (open, then the same reveal the slot and Edit use). The focus still lands on `#card-name`, and a kept draft's name is selected. Spec §3.3 now says so.
5. **Accepted.** The cached-empty latch is the foundation's documented behaviour.
6. **Accepted: the global left-edge mask.** It is the house cue for a sideways-scrolled box. The controller checks it at 1024 in the screenshot pass. No override and no new hook mode.
7. **Accepted** as a layout risk for the screenshot pass. `reveal.ts` stays untouched.
8. **Accepted.** The legacy links reach Manage only, as today.
9. **Accepted.** No group title for Card notes.
10. **Accepted.**
11. Noted.
12. **Fixed in the foundation.**
    - Since `63fc02fc`, FormInsetClose is a BusyButton with `inert={busy}`: `aria-disabled`, the press swallowed, never native `disabled`.
    - Each panel passes its form's OWN save flag, `busy: saveState.status === 'saving'` (T1 6b, T4 5b). That means no hook move, and Close no longer dims during deletes, Undo, reorders or the seed (layout risk "Close briefly dims during every request" is gone).
    - The two "holds Close and Escape while the add is out" tests stand as written: the held POST keeps `saveState` at `'saving'`, and "Saving…" in the foot shows it.

Base: the lane branches from the integration head carrying this plan. It holds `63fc02fc` on top of `ba97141f` (rebased onto main `b1a56090`). The rebase changed no file this plan touches: only `useEntryHeaders.ts`, `inputGroups.ts` and `MonthlyUpdatePage.test.tsx` differ from the tree this plan was run against.
