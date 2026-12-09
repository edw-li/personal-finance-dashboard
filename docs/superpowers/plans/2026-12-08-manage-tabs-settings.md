# Settings → Household lane (manage tabs redesign, batch 2) — implementation plan (2026-12-08)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redraw Settings → Household list-first. Two changes:
- Portfolio accounts' footnote and the Spending categories and Accounts notes become rules lines above their tables.
- The Household, Spending categories and Accounts forms open on demand, as grammar insets behind "+ New …" slots.

Every stored value, id, `name`, accessible name, list order, field order, figure and focus move stays exactly as it is.

**Architecture:**
- Each card keeps its `<form>`, its state, its refs and its handlers.
- The form moves under its list. It gains `hidden={!inset.shown}` from the committed `useFormInset` hook, and a `FormAddSlot` stands in its place while it is closed.
- In `settings.css`, the page drops the per-form grids and the upper-case label rules that the grammar now owns. It gains only spacing, the Household date row, the one-column member inset and the Accounts checkbox row.
- The five tasks run in order, because they share `settings.css` and `settingsCss.test.ts`.
- The guide's copy comes last, once the slot names exist in the source for the guide's label fence.

**Tech Stack:**
- React 19 + TypeScript (strict, with `noUnusedLocals`/`noUnusedParameters`).
- Vitest 3 + Testing Library on jsdom, with no jest-dom matchers.
- Plain CSS with design tokens.
- ESLint, including eslint-plugin-react-hooks 7.

**Spec:** `docs/superpowers/specs/2026-12-08-manage-tabs-redesign-design.md`. Read §0 (its invariants), §1–§2 (the pattern and the grammar), §3.4 (this view), §4 (testing) and §5 (the guide).

**Inventory:** `C:/Users/edyli/AppData/Local/Temp/claude/s/882160316104/scratchpad/manage-survey/inventory-settings-household.md`. Its citations were checked against the worktree: the four card files are unchanged on this branch.

**Foundation:** commits `22be7e4a` and `0c4321e3` hold the following, all tested and pinned:
- `src/components/feedback/useFormInset.ts` gives `shown`, `closable`, `open`, `close` and `slotRef`.
  - Escape in add mode closes the inset.
  - When the inset hides with focus inside the form, or with focus already on `<body>`, the hook moves focus to the slot without scrolling.
  - A page that has already moved focus out of the form is left alone, and the page's own later focus move still lands.
- `src/components/feedback/FormAddSlot.tsx` exports two components:
  - `FormAddSlot({ inset, label, draftKept?, onOpen? })`. `label` is the slot's full words ("+ New member"), so the guide's label fence finds them in the source.
  - `FormInsetClose({ inset, what })`. It renders only while `closable`, shows the word "Close", and is named "Close the ‹what› form".
- `src/components/feedback/formInset.test.tsx`;
- the grammar at the end of `src/components/panels.css`, pinned in `src/components/formGrammar.test.ts`.

This lane changes none of them.

---

## Working rules (every task)

**Where to work**
- Work in your lane's worktree, branched from the foundation's tip (`0c4321e3`, or the base the controller names).
- Run every command from that worktree's root, and never `cd` to the main checkout.
- The shell is Git Bash. Relative `src/…` paths work for every command below.

**Commands**
- **Tests:** run only `npx vitest run <files> --minWorkers=1 --maxWorkers=1`. Never run the whole suite: the machine's low-memory reaper kills wide runs. No dev server may run while you test.
- **Types:** `npx tsc -p tsconfig.app.json --noEmit`. Never `tsc -b`.
- **Lint:** `npx eslint <the files you touched>`.
- Both types and lint must be clean after each task.

**Fixtures:** invented names only, as the files already use: Me, Partner, Groceries, Pets, Taxes, Wedding, Joint Checking, Fidelity HSA, Savings, Food.

**Commits**
- Make one commit per task, with the message given, ending with the trailer line `Co-Authored-By: Claude <noreply@anthropic.com>`.
- Never push, never amend, never skip hooks.

**Comments:** the codebase writes dense "why" comments that cite their spec section. Keep that voice in what you add. Do not strip comments you are not replacing.

**Do NOT change any of the following:**
- `panels.css`, `useFormInset.ts`, `FormAddSlot.tsx`, `formInset.test.tsx` or `formGrammar.test.ts`.
- The placeholder heights:
  - `<SettingsGhost height={695} />` in CategoriesCard, pinned at `CategoriesCard.test.tsx:768`;
  - `<SettingsGhost height={1114} />` in AccountsCard, pinned at `AccountsCard.test.tsx:680`;
  - the 420 ghosts in the Household and Portfolio cards;
  - the PageFrame skeleton in `src/pages/SettingsPage.tsx:311-318` (cards 362 / 637 / 1056), pinned at `SettingsPage.test.tsx:392`.

  The controller re-measures all of these on the new layout afterwards (spec §3.4).

**Hard rules (the user's)**
- Changes are cosmetic only. Nothing below may change:
  - stored data, API calls or payloads;
  - handler logic or validation;
  - ids, `name`s, or the accessible names of existing controls;
  - list order, the DOM order of a form's fields, or any figure.
- Every existing focus move must still land, and no path may leave focus on `<body>`.
- Every sentence of help or rules stays reachable: visible, in the card's ⓘ, or in a `title`.

## Facts the tests stand on (jsdom, RTL, no jest-dom)

- **Visibility** is the `hidden` property, of the `<form>` and of the slot's `div.form-add-row`.
- **Focus** is `document.activeElement`.
- **Role queries skip `[hidden]` subtrees** unless you pass `hidden: true`. Label queries (`getByLabelText`) do not skip them. A test that types into a form must therefore first open it AND assert `form.hidden === false`; the helpers `openForm()` / `openMemberForm()` below do both.
- **jsdom's `focus()` succeeds on an input inside a hidden form.** A focus assertion alone never proves visibility. Pair each one with a `hidden` assertion.
- **The slot's accessible name** is its `label`, "+ New ‹thing›". While an add draft is kept it is "+ New ‹thing› · draft kept", so the helpers match it with `/^\+ New …/`.
- **Close is `FormInsetClose`.** It shows the word "Close" and is named "Close the new ‹thing› form", and tests find it by that full name.
  - It does not exist while an edit runs or while the list is empty.
  - So a "no Close" check queries the full name with `hidden: true` and expects `null`, which cannot pass merely because the form is hidden.

## Decisions and refinements (settled with the coordinator, 2026-12-08; implement as written here)

1. **An edit's save keeps focus off `<body>` through the hook, with no per-card hold** (Categories and Accounts).
   - `submit` clears `editingId` as soon as the PUT answers, then awaits the reload.
   - The inset then hides, if it was closed before the Edit, while focus is still on its Save or in its name box.
   - The hook sees the inset hide with focus inside the form and moves focus to the "+ New …" slot, without scrolling.
   - When the reload lands, the card's landing effect (unchanged) focuses the saved row's Edit.
   - `editing` is plain `editingId !== null`.
   - Each card gets one test: after an edit's save, focus is on the slot while the reload is pending, then on the saved row's Edit, and never on `<body>`.
2. **One-group insets carry no `fieldset` and no `legend`** (spec §1.3 since `0c4321e3`).
   - This applies to Categories (one field), Accounts (one group of five) and the Household member (one field).
   - Their fields sit in a single `div.form-fields`, and the inset's title names them.
3. **The Household member inset has no head (title row).** Its one label already reads "Add a household member", and a "New member" title over it would say it twice. The coordinator accepted this.
4. **The Household member inset is one column wide.** A page rule, `.household-add .form-fields { grid-template-columns: minmax(0, 1fr); }`, keeps the grammar's 11rem track from overflowing the span-4 card, which is about 190 px wide inside at 1024. This is page CSS scoped to one inset, not a grammar change.
5. **The marriage-date row uses flex `order`.**
   - It draws "Save marriage date" beside the box, with the two help lines under the row.
   - The DOM, the tab order and a screen reader's reading order stay today's: the box, the two lines, then Save. Tests pin that, and spec §3.4 says the lines stay inside `form.household-date`.
   - The actions `div` steps aside (`display: contents`, the sheet's `.system-fact` precedent), so the status line takes its own line. It no longer pushes Save under the box when it appears.
6. **The Spending categories rules line** uses the spec's §1.5 text: "The Monthly update lists categories in this order — a pasted column fills them in this order too. Changing a kind recomputes all history."
   - The two sentences it shortens move into the card's ⓘ whole and word for word, with the three kind definitions:
     - the order sentence, pinned at `CategoriesCard.test.tsx:755`;
     - "Changing a kind recomputes ALL history: …".
   - Each definition also rides its kind button's `title`.
   - The pins move to the tooltip, as spec §1.5 requires ("Each pinned sentence keeps its exact text where tests pin it, and the pins move with it").
   - The coordinator chose this option (Open questions, item 1).
7. **Stale words are corrected.**
   - "No categories yet — add the first one above." and "No accounts yet — add the first one above." now end "below": the form stands under the note in the empty state.
   - The guide's "one table down" (`accounts-owner`) now names the Portfolio accounts card.
8. **The slot's words are its `label` prop**: `label="+ New member"`, `label="+ New category"` and `label="+ New account"`.
   - The guide's label fence (`guideContent.test.ts:162-171`) checks `UI_TEXT.includes(label)` over the raw source, so it finds each literal.
   - No comment spells them out.
9. **The guide says "Press",** its own voice ("Press **Add member**", "Press **Rename**"), not spec §5's "Click". The coordinator chose this.
10. **No `onOpen` is passed to any Settings slot.**
    - Settings' Edit focuses `'input'`, the form's first input, through `revealEditor(formRef.current, 'input')`. The slot's default `revealEditor(form)` focuses the first field, and in each of these forms the first field is that same input:
      - the member box;
      - "Category name";
      - "Account name", which precedes the three selects.
    - Spec §1.2's "same field as Edit" holds with no `onOpen`. The tests assert it.

## File map

| File | Task | What changes |
|---|---|---|
| `src/components/settings/PortfolioAccountsCard.tsx` | T1 | The footnote `p.settings-note` becomes `p.drill-hint.form-rules`, moved above `div.settings-scroll`. Same words; still only for a non-empty list. The refused-retag `FeedBanner` stays under the table. |
| `src/components/settings/PortfolioAccountsCard.test.tsx` | T1 | One new test: the rules line's class and position. |
| `src/components/settings/HouseholdCard.tsx` | T2 | `memberFormRef` and `useFormInset` (`editing: false`, `empty: loaded && people.length === 0`). `<FormAddSlot label="+ New member">` after the list. The member form drawn as `form.form-inset.form-inset-raised.household-add`: `div.form-fields > label.form-field`, then `div.form-inset-foot` (Add member, `<FormInsetClose what="new member">`, status). The date form drops `settings-card-form`; its label gains `form-field`. DOM order unchanged. |
| `src/components/settings/HouseholdCard.test.tsx` | T2 | Helpers. 5 changed tests (:53, :97, :129, :140, :170). 4 new tests. |
| `src/components/settings/CategoriesCard.tsx` | T3 | `KINDS` gains `title` (the definitions). `ORDER_SENTENCE`, `KIND_SENTENCE` and `CATEGORIES_HINT` for the ⓘ. `useFormInset` (`editing: editingId !== null`). `focusAfter` gains the slot fallback. Render: empty note (copy "below") or [rules line, table, reorder spans], then `<FormAddSlot label="+ New category">`, then the inset (head, one field, foot with `<FormInsetClose what="new category">`). |
| `src/components/settings/CategoriesCard.test.tsx` | T3 | Import, helpers. 5 changed tests (:186, :325 rewritten, :357, :402 copy at :411, :750 rewritten). 8 new tests. |
| `src/components/settings/AccountsCard.tsx` | T4 | The same pattern: `useFormInset`, `focusAfter`. Render: empty note (copy "below") or [rules line, roster, reorder spans], then `<FormAddSlot label="+ New account">`, then the inset (head "New account" / "Edit account", one grid of five fields with the checkbox `form-field-wide`, foot with `<FormInsetClose what="new account">`). `accounts-form` dropped. |
| `src/components/settings/AccountsCard.test.tsx` | T4 | Import, helpers. 7 changed tests (:306, :425, :568, :589, :608, :633, :1156 rewritten). 10 new tests. |
| `src/components/settings/settings.css` | T1–T4 | **T1:** + `.settings-page .form-rules`. **T2:** `.household-people` margin 0; `.household-date` becomes the compact row (+4 child rules, + its date font); + `.settings-page .form-inset`; + `.household-add .form-fields`. **T3:** − `.category-form`, − `.category-form label` in the label stack. **T4:** − `.accounts-form`, − `.accounts-form label`, − the 900px block; `.accounts-form label.accounts-check` becomes `.form-field.accounts-check`. |
| `src/components/settings/settingsCss.test.ts` | T1–T4 | Five new pins (T1 1, T2 2, T3 1, T4 1). No existing pin changes: none covers a rule this lane moves (grep below). |
| `src/guide/content/pages-planning.tsx` | T5 | Seven steps: `household-add-member` 1, `accounts-add` 1, `accounts-owner` 1 and 3, `accounts-parent-component` 1, `categories-add` 1, `categories-kind` 1. |
| `src/guide/content/start.tsx` | T5 | `setup-household` step 1 only. |
| `src/guide/settingsGuide.test.ts` (new) | T5 | Copy pins. It is a file of its own, like `filingGuide.test.ts`, so four lanes do not all append to `guideContent.test.ts`. |

**Checked and not changed:**
- `src/pages/SettingsPage.tsx`, `src/pages/SettingsPage.css`, `src/pages/SettingsPage.test.tsx`.
- `src/guide/guideContent.test.ts`, `src/guide/filingGuide.test.ts`, `src/guide/GuideExperience.test.tsx`.
- `src/components/settings/settingsPrefetch.ts`.
- Every other settings card that uses `.settings-card-form` / `.settings-card-actions`: Assistant, CalendarFeed (three forms), Limits, PlanAssumptions, PriceRefresh. Those two classes and their rules stay.

## Existing tests this lane changes (17), found by grep

The commands that found them:

```bash
grep -n "Add a household member\|name: 'Add member'" src/components/settings/HouseholdCard.test.tsx
grep -n "Category name\|'Add category'\|Living: \|ALL history\|first one above\|lists categories in this order" src/components/settings/CategoriesCard.test.tsx
grep -n "Account name'\|'Add account'\|Parent account'\|Component of the parent'\|lists accounts in this order\|created owned by" src/components/settings/AccountsCard.test.tsx
grep -n "accounts-form\|category-form\|household\|accounts-check\|settings-card-form" src/components/settings/settingsCss.test.ts   # → nothing
grep -rn "Add member\|Type the\|one table down\|Pick \*\*Living" src/guide --include=*.test.*                                       # → nothing
```

| Test (file:line) | Why it breaks | Exact change (code in its task) |
|---|---|---|
| `HouseholdCard.test.tsx:53` "adds a member on the trimmed name and refetches" | `getByRole('button', { name: 'Add member' })` skips the closed inset | `openMemberForm()` right after `await screen.findByText('Me')` |
| `HouseholdCard.test.tsx:97` "renders a rejected add verbatim and keeps the typed name" | same | `openMemberForm()` before `const box = …` |
| `HouseholdCard.test.tsx:129` "renders a validation error inline with no Retry beside it (motion spec §9)" | same, through `fireEvent.submit(getByRole(…).closest('form'))` | `openMemberForm()` before the submit |
| `HouseholdCard.test.tsx:140` "is a span-4 card: a two-field form beside the wide categories table…" | its load signal `findByRole('button', { name: 'Add member' })` is hidden now; the title describes an old layout | load signal `findByRole('button', { name: '+ New member' })`; title "is a span-4 card beside the wide Portfolio accounts table (2026-09-13 spec §7)" |
| `HouseholdCard.test.tsx:170` "adding a member leaves a separately edited marriage date intact" | role query for "Add member" | `openMemberForm()` after the date change, before typing the name |
| `CategoriesCard.test.tsx:186` "creates a category from its name alone — …" | role query for "Add category" | `openForm()` after `await screen.findByRole('table')` |
| `CategoriesCard.test.tsx:325` "spells out what each kind means and that a change moves ALL history" | the bullets and the kind paragraph leave the card's body for the ⓘ and the kind buttons' `title`s | rewritten: the rules line, three `title`s, and the tooltip carrying all four sentences |
| `CategoriesCard.test.tsx:357` "renders a validation error inline with no Retry beside it (motion spec §9)" | role query for "Add category" | `openForm()` before the submit |
| `CategoriesCard.test.tsx:402` (copy at `:411`) "a list with nothing to move has a disabled grip; an empty list has none (spec §9)" | the empty note now says "below" | `'No categories yet — add the first one below.'` |
| `CategoriesCard.test.tsx:750` "says what the order is for and how to change it (spec §8.1)" | the note is now the rules line ABOVE the table, in spec §1.5's words; the original sentence lives in the ⓘ | rewritten: the rules line (text, class, above the table); the ⓘ carries the drag sentence and the original order sentence |
| `AccountsCard.test.tsx:306` "creates an account with owner, parent and the component flag" | role query for "Add account" | `openForm()` |
| `AccountsCard.test.tsx:425` "renders a rejected save verbatim in the card error slot" | same | `openForm()` |
| `AccountsCard.test.tsx:568` "refuses a component with no parent, in the server's own sentence" | same | `openForm()` |
| `AccountsCard.test.tsx:589` "refuses a parent link with no component flag, in the server's own sentence" | same | `openForm()` |
| `AccountsCard.test.tsx:608` "clears the refusal as soon as the pair is fixed" | same | `openForm()` |
| `AccountsCard.test.tsx:633` "renders a validation error inline with no Retry beside it (motion spec §9)" | role query for the submit | `openForm()` |
| `AccountsCard.test.tsx:1156` "says what the order is for and how to change it (spec §8.1)" | the note moves ABOVE the roster as its rules line | rewritten: class `drill-hint form-rules`; precedes the table; still precedes `.portfolio-accounts-heading`; the ⓘ pin is unchanged |

### Unaffected, checked one by one

- **`HouseholdCard.test.tsx`**
  - `:36`, `:80`, `:112`, `:147`: the date form stays visible, its label unchanged.
  - `:68`, `:154`: the rename form is not the inset.
  - `:181`: the hint stays inside `form.household-date`, in its order. The class list becomes exactly `household-date`, and `toContain` still holds.
- **`CategoriesCard.test.tsx`**
  - `:128`, `:206`: Edit shows the inset in the same commit as the reveal.
  - `:145`, `:160`: the delete neighbour is still connected.
  - `:177`, `:199`, `:220`, `:239`, `:258`, `:274`, `:292`, `:309`, `:335`, `:369`.
  - `:380`: the reorder spans stay outside the table.
  - The reorder block `:415`–`:730`, and `:765` (ghost 695).
- **`AccountsCard.test.tsx`**
  - `:254`, `:337`, `:358`, `:997`: the Edit flows.
    - A save hides the inset once the PUT answers, and the hook parks focus on the slot until the reload lands.
    - The landing effect still focuses the row's Edit. `:254` waits for the row's flash before it checks focus.
    - None of them queries the form by role after its save.
  - `:275`, `:292`, `:330`, `:380`, `:393`, `:403`.
  - The Portfolio tests `:441`–`:487`. The footnote's words are unchanged, and `:487`'s `getByText` still matches.
  - `:501`, `:518`, `:531`, `:552`, `:645`, `:657`, `:674` (ghost 1114).
  - The reorder block `:699`–`:1139`.
- **`PortfolioAccountsCard.test.tsx:9`.**
- **`SettingsPage.test.tsx`**
  - `:951` "mounts the three management cards…": `getByLabelText('Owner')` reaches the select inside a closed inset, and its options are unchanged.
  - `:974`.
  - `:1020` (card order by id).
  - `:392` (skeleton cards).
- **The settings CSS pins and the foundation tests:** the existing `settingsCss.test.ts` pins, `formInset.test.tsx` and `formGrammar.test.ts`.
- **The guide tests**
  - `guideContent.test.ts`: the fence, the 160-character limit, and 3–8 tasks per page card (still 8 on `page-settings`).
  - `filingGuide.test.ts:191-195`: the `setup-household` line 2 and `household-marriage-date` are untouched.
  - `GuideExperience.test.tsx`: navigation only.

**Outside the suite (not planned):** `tools/probes/motion-v/smoke.mjs:508-509` fills "Account name" and clicks Add account without opening the inset. See Open questions.

---

## Task 0: Baseline (no commit)

- [ ] **Step 1: Confirm the foundation and a green baseline**

```bash
git log --oneline -3
grep -n "export function FormAddSlot\|export function FormInsetClose\|  label: string" src/components/feedback/FormAddSlot.tsx
grep -n "wasShown" src/components/feedback/useFormInset.ts
npx vitest run src/components/settings/HouseholdCard.test.tsx src/components/settings/PortfolioAccountsCard.test.tsx src/components/settings/CategoriesCard.test.tsx src/components/settings/AccountsCard.test.tsx src/components/settings/settingsCss.test.ts src/guide/guideContent.test.ts src/guide/filingGuide.test.ts --minWorkers=1 --maxWorkers=1
```

Expected:
- the log shows `0c4321e3` (or a later controller commit) in the history;
- `FormAddSlot.tsx` exports `FormAddSlot` (with its `label: string` prop) and `FormInsetClose`;
- `useFormInset.ts` has the `wasShown` focus hand-off;
- every test in the seven files PASSES.

If anything fails before you start, stop and report: it is not this lane's to fix.

---

## Task 1: Portfolio accounts — the footnote becomes the rules line above the table

**Files:**
- Modify: `src/components/settings/PortfolioAccountsCard.tsx:74-122`
- Modify: `src/components/settings/settings.css` (append at the end)
- Test: `src/components/settings/PortfolioAccountsCard.test.tsx`
- Test: `src/components/settings/settingsCss.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `src/components/settings/PortfolioAccountsCard.test.tsx`:

```tsx
it('says where a new label comes from in its rules line, above the table (2026-12-08 manage tabs spec §1.5)', async () => {
  vi.mocked(fetchPortfolioAccounts).mockResolvedValue([{ id: 7, label: 'Brokerage', person_id: 1 }])
  render(<PortfolioAccountsCard people={[{ id: 1, name: 'Me', is_primary: true }]} />)
  const table = await screen.findByRole('table', { name: 'Portfolio accounts' })
  const rules = screen.getByText(
    'A new account label typed on a transaction or dividend is created owned by Me — ' +
      're-tag it here. The labels themselves are fixed: they identify the positions.',
  )
  // The footnote's own words, now the rules line: the grammar's class on the .drill-hint it rides…
  expect(rules.className).toBe('drill-hint form-rules')
  // …said before the rows it governs, no longer under them.
  expect(rules.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
```

In `src/components/settings/settingsCss.test.ts`, inside `describe('settings.css', …)`, add this after the last test there (the one titled "the reorder.css pins survive a reformat of that sheet — another lane owns it", which ends at line 98):

```ts
  // The manage cards' rules lines (2026-12-08 manage tabs spec §1.5) ride .drill-hint, whose margin
  // the grammar's .form-rules zeroes; on this page each stands 0.6rem off the list it governs.
  it('spaces a rules line off the list under it', () => {
    expect(declarationsFor(settings, '.settings-page .form-rules')).toContain('margin-bottom: 0.6rem;')
  })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/settings/PortfolioAccountsCard.test.tsx src/components/settings/AccountsCard.test.tsx src/components/settings/settingsCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 2 tests.
- The new Portfolio test fails with `expected 'settings-note' to be 'drill-hint form-rules'`.
- "spaces a rules line off the list under it" fails with `no .settings-page .form-rules block`.
- Everything else passes, including `AccountsCard.test.tsx:487`.

- [ ] **Step 3: Implement**

In `src/components/settings/PortfolioAccountsCard.tsx`, replace:

```tsx
          ) : (
            <>
              <div className="settings-scroll">
```

with:

```tsx
          ) : (
            <>
              {/* The rules line (2026-12-08 manage tabs spec §1.5): where a new label comes from and
                  that this table is where it is re-tagged, said before the rows it governs. */}
              <p className="drill-hint form-rules">
                A new account label typed on a transaction or dividend is created owned by{' '}
                {primaryName} — re-tag it here. The labels themselves are fixed: they identify
                the positions.
              </p>
              <div className="settings-scroll">
```

and replace:

```tsx
              <FeedBanner error={portfolioFormError} />
              <p className="settings-note">
                A new account label typed on a transaction or dividend is created owned by{' '}
                {primaryName} — re-tag it here. The labels themselves are fixed: they identify
                the positions.
              </p>
            </>
```

with:

```tsx
              <FeedBanner error={portfolioFormError} />
            </>
```

The FeedBanner and its comment ("Inline under the table the select lives in, and with NO Retry …") stay where they are, under the table.

Append to the very end of `src/components/settings/settings.css`, after the `.household-date { … }` block:

```css

/* --- manage cards: the list first, the form on demand (2026-12-08 manage tabs spec §1, §3.4) --- */

/* A rules line rides .drill-hint, whose margin the grammar's .form-rules zeroes: on this page it
   stands 0.6rem off the list it governs. */
.settings-page .form-rules {
  margin-bottom: 0.6rem;
}
```

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run src/components/settings/PortfolioAccountsCard.test.tsx src/components/settings/AccountsCard.test.tsx src/components/settings/settingsCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS, every test in all three files.

- [ ] **Step 5: Types and lint**

```bash
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/settings/PortfolioAccountsCard.tsx src/components/settings/PortfolioAccountsCard.test.tsx src/components/settings/settingsCss.test.ts
```

Expected: no output from either.

- [ ] **Step 6: Commit**

```bash
git add src/components/settings/PortfolioAccountsCard.tsx src/components/settings/PortfolioAccountsCard.test.tsx src/components/settings/settings.css src/components/settings/settingsCss.test.ts
git commit -m "feat(settings): the Portfolio accounts footnote becomes the rules line above its table

Same words, on the grammar's rules line (drill-hint form-rules), said before the
rows it governs; the refused-retag banner stays under the table it is about.
Manage tabs redesign spec §1.5, §3.4.

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 2: Household — "+ New member" opens a one-field inset; the marriage date is a compact row

**Files:**
- Modify: `src/components/settings/HouseholdCard.tsx` (imports `:1-15`, refs `:27`, after `:32`, the forms `:121-139`)
- Modify: `src/components/settings/settings.css` (`.household-people` `:175-182`; `.household-date` `:620-626`; append at the end)
- Test: `src/components/settings/HouseholdCard.test.tsx`
- Test: `src/components/settings/settingsCss.test.ts`

**What must not change:**
- the member form's `onSubmit`, its box and its `readOnly`/`onChange`;
- the "Add member" button (`className="button"`, quiet while clean);
- `SaveStatus`;
- the date form's handlers, its box, its two `p.settings-note` lines and their DOM order (box → "Also decides…" → "Blank = not set…" → Save);
- the `household-date` class;
- the rename flow.

- [ ] **Step 1: Write the failing tests**

In `src/components/settings/HouseholdCard.test.tsx`, add these helpers after the `afterEach(…)` block (line 34):

```tsx
/** The add form, found through its one box: a label query reaches a hidden form too. */
const memberBox = () => screen.getByLabelText('Add a household member') as HTMLInputElement
const memberForm = () => memberBox().closest('form') as HTMLFormElement
/** The "+ New member" slot. "· draft kept" may trail its name, and its row hides while the inset shows. */
const memberSlot = () => screen.getByRole('button', { name: /^\+ New member/, hidden: true })
/** Opens the inset the way a reader does, and proves it opened: a label query would find the box in
 *  a hidden form too (2026-12-08 manage tabs spec §4). */
function openMemberForm() {
  fireEvent.click(memberSlot())
  expect(memberForm().hidden).toBe(false)
}
```

Change the five existing tests.

`:53`: replace

```tsx
it('adds a member on the trimmed name and refetches', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')

  fireEvent.change(screen.getByLabelText('Add a household member'), {
```

with

```tsx
it('adds a member on the trimmed name and refetches', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  openMemberForm()

  fireEvent.change(screen.getByLabelText('Add a household member'), {
```

`:97`: replace

```tsx
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')

  const box = screen.getByLabelText('Add a household member') as HTMLInputElement
```

with

```tsx
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  openMemberForm()

  const box = screen.getByLabelText('Add a household member') as HTMLInputElement
```

`:129`: replace

```tsx
  await screen.findByText('Me')
  fireEvent.submit(screen.getByRole('button', { name: 'Add member' }).closest('form')!)
```

with

```tsx
  await screen.findByText('Me')
  openMemberForm()
  fireEvent.submit(screen.getByRole('button', { name: 'Add member' }).closest('form')!)
```

`:140`: replace the whole test with

```tsx
it('is a span-4 card beside the wide Portfolio accounts table (2026-09-13 spec §7)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByRole('button', { name: '+ New member' })
  expect((document.getElementById('household') as HTMLElement).classList.contains('span-4')).toBe(true)
})
```

`:170`: replace

```tsx
  fireEvent.change(date, { target: { value: '2027-01-01' } })
  fireEvent.change(screen.getByLabelText('Add a household member'), { target: { value: 'Partner' } })
```

with

```tsx
  fireEvent.change(date, { target: { value: '2027-01-01' } })
  openMemberForm()
  fireEvent.change(screen.getByLabelText('Add a household member'), { target: { value: 'Partner' } })
```

Append the new tests at the end of the file:

```tsx
// --- the list first, the form on demand (2026-12-08 manage tabs spec §1.2, §3.4) ---

it('offers "+ New member" under the list; it opens a one-field inset that Close and Escape fold away, the draft kept (manage tabs spec §3.4)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  const form = memberForm()
  expect(form.hidden).toBe(true)
  expect(form.className).toBe('form-inset form-inset-raised household-add')
  // The list first, then the slot, the inset standing in its place.
  expectInDocumentOrder(screen.getByText('Me'), memberSlot(), form)

  fireEvent.click(memberSlot())
  expect(form.hidden).toBe(false)
  expect((memberSlot().parentElement as HTMLElement).hidden).toBe(true)
  // The box takes the caret, as revealEditor's first field.
  expect(document.activeElement).toBe(memberBox())
  expect(memberBox().closest('label')?.className).toBe('form-field')
  expect(
    form.querySelector('.form-inset-foot')?.contains(screen.getByRole('button', { name: 'Add member' })),
  ).toBe(true)

  fireEvent.change(memberBox(), { target: { value: 'Partner' } })
  // Close says "Close" and is named for the form it shuts (FormInsetClose).
  const close = within(form).getByRole('button', { name: 'Close the new member form' })
  expect(close.textContent).toBe('Close')
  fireEvent.click(close)
  expect(form.hidden).toBe(true)
  expect(document.activeElement).toBe(memberSlot())
  expect(memberSlot().textContent).toBe('+ New member · draft kept')

  fireEvent.click(memberSlot())
  expect(memberBox().value).toBe('Partner')
  fireEvent.keyDown(memberBox(), { key: 'Escape' })
  expect(form.hidden).toBe(true)
  expect(document.activeElement).toBe(memberSlot())
})

it('opens the member inset as an empty household’s state, with no Close to fold it into (manage tabs spec §1.2)', async () => {
  vi.mocked(fetchHousehold).mockResolvedValue(household({ people: [] }))
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByLabelText('Marriage date')
  expect(memberForm().hidden).toBe(false)
  expect(screen.queryByRole('button', { name: 'Close the new member form', hidden: true })).toBeNull()
  expect((memberSlot().parentElement as HTMLElement).hidden).toBe(true)
})

it('keeps the marriage date a visible row of its own, under the member slot and inset (manage tabs spec §3.4)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  const date = (await screen.findByLabelText('Marriage date')) as HTMLInputElement
  const dateForm = date.closest('form') as HTMLFormElement
  // Never folded away, and no longer the shared card form that stretched it to the card's foot.
  expect(dateForm.hidden).toBe(false)
  expect(dateForm.className).toBe('household-date')
  expect(date.closest('label')?.className).toBe('form-field')
  // Under the add slot and its inset, inside neither.
  expect(memberForm().contains(date)).toBe(false)
  expectInDocumentOrder(memberSlot(), memberForm(), dateForm)
  // Its own order is today's: the box, the two help lines, then Save (settings.css draws Save beside
  // the box without moving it in the DOM).
  expectInDocumentOrder(
    date,
    screen.getByText('Also decides which filing statuses each tax year can use.'),
    screen.getByText(/^Blank = not set\./),
    screen.getByRole('button', { name: 'Save marriage date' }),
  )
})

it('stays open after an add, the box cleared for the next name and Saved in its foot (manage tabs spec §1.2)', async () => {
  render(<HouseholdCard onPeopleChange={vi.fn()} />)
  await screen.findByText('Me')
  openMemberForm()
  vi.mocked(fetchHousehold).mockResolvedValue(household({ people: [ME, PARTNER] }))
  fireEvent.change(memberBox(), { target: { value: 'Partner' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add member' }))

  expect(await screen.findByText('Partner')).toBeTruthy()
  expect(await within(memberForm()).findByText(/^Saved/)).toBeTruthy()
  expect(memberForm().hidden).toBe(false)
  expect(memberBox().value).toBe('')
})
```

In `src/components/settings/settingsCss.test.ts`, add after the Task 1 test:

```ts
  // Household (2026-12-08 manage tabs spec §3.4): the marriage date is a compact row under the
  // members — its box, Save beside it, its two help lines under the row — and no longer grows to fill
  // the card's foot. Flex order draws Save beside the box; the DOM keeps the box, the lines, then Save.
  it('draws the marriage date as a compact row, never stretched to the card’s foot', () => {
    const row = declarationsFor(settings, '.household-date')
    expect(row).toContain('display: flex;')
    expect(row).toContain('flex-wrap: wrap;')
    expect(row).toContain('align-items: flex-end;')
    expect(row).not.toContain('flex: 1;')
    expect(row).not.toContain('flex-direction: column;')
    expect(declarationsFor(settings, '.household-date > .form-field')).toContain('flex: 0 1 10rem;')
    expect(declarationsFor(settings, '.household-date > .settings-card-actions')).toContain('display: contents;')
    expect(declarationsFor(settings, '.household-date > .settings-card-actions > .button')).toContain('order: 1;')
    const status = declarationsFor(settings, '.household-date > .settings-card-actions > .save-status')
    expect(status).toContain('order: 2;')
    expect(status).toContain('flex-basis: 100%;')
    const lines = declarationsFor(settings, '.household-date > .settings-note')
    expect(lines).toContain('order: 3;')
    expect(lines).toContain('flex-basis: 100%;')
    expect(declarationsFor(settings, '.household-date .field-input')).toContain('font-family: inherit;')
  })

  it('lets the slot row and the inset bring their own space under the members, the member inset one column wide', () => {
    expect(declarationsFor(settings, '.household-people')).toContain('margin: 0;')
    expect(declarationsFor(settings, '.settings-page .form-inset')).toContain('margin-top: 0.6rem;')
    expect(declarationsFor(settings, '.household-add .form-fields')).toContain(
      'grid-template-columns: minmax(0, 1fr);',
    )
  })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/settings/HouseholdCard.test.tsx src/components/settings/settingsCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 11 tests. Every other test passes.

| Failing tests | Failure |
|---|---|
| The 4 new tests | the member form is not hidden (`expected false to be true`), the date form still carries `settings-card-form`, or the "+ New member" slot is missing (`Unable to find an element with the role "button" and name /^\+ New member/`) |
| The 5 changed tests `:53`, `:97`, `:129`, `:140`, `:170` | the same missing slot |
| "draws the marriage date as a compact row…" | `flex-wrap: wrap;` missing |
| "lets the slot row…" | `margin: 0;` missing |

- [ ] **Step 3: Implement**

**3a.** In `src/components/settings/HouseholdCard.tsx`, after `import BusyButton from '../feedback/BusyButton'` add:

```ts
import { FormAddSlot, FormInsetClose } from '../feedback/FormAddSlot'
import { useFormInset } from '../feedback/useFormInset'
```

**3b.** After `const renameRef = useRef<HTMLFormElement>(null)` add:

```ts
  const memberFormRef = useRef<HTMLFormElement>(null)
```

**3c.** After `const renameBusy = renameState.status === 'saving'` add:

```ts
  // The add form opens on demand under the list, from its "+ New member" slot (2026-12-08 manage
  // tabs spec §3.4). Add-only — a rename edits in place, in its own row — so nothing edits in it. An
  // empty household (the list has LOADED and holds nobody) shows it as the card's empty state.
  const memberInset = useFormInset({ formRef: memberFormRef, editing: false, empty: loaded && people.length === 0 })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown: memberShown } = memberInset
```

**3d.** Replace the two forms (lines 121–139, from `<form className="settings-card-form" onSubmit=…` through the date form's closing `</form>`) with:

```tsx
        <FormAddSlot inset={memberInset} label="+ New member" draftKept={newName.trim() !== ''} />
        <form ref={memberFormRef} className="form-inset form-inset-raised household-add" hidden={!memberShown} onSubmit={(event) => { event.preventDefault(); addPerson() }}>
          <div className="form-fields">
            <label className="form-field">Add a household member<input className="field-input" value={newName} readOnly={addState.status === 'saving'} onChange={(event) => { setNewName(event.target.value); addState.clearError() }} /></label>
          </div>
          <div className="form-inset-foot">
            <SaveButton type="submit" className="button" state={addState}>Add member</SaveButton>
            <FormInsetClose inset={memberInset} what="new member" />
            <SaveStatus state={addState} />
          </div>
        </form>
        {/* The marriage date stays a visible setting, a compact row under the members: its label over
            the box, Save beside it, its two help lines under the row (spec §3.4). settings.css draws
            the row; the DOM keeps the box, the lines, then Save. */}
        <form className="household-date" onSubmit={(event) => { event.preventDefault(); saveDate() }}>
          <label className="form-field">Marriage date<input className="field-input" type="date" value={dateBox} readOnly={dateState.status === 'saving'} onChange={(event) => { setDateBox(event.target.value); dateState.clearError() }} /></label>
          {/* Since 2026-12-07 (filing-status spec §13) the date also decides each tax year's
              statuses: with a date, married on its Dec 31 → the married statuses, after it →
              Single; blank → all three (spec §5). */}
          <p className="settings-note">Also decides which filing statuses each tax year can use.</p>
          <p className="settings-note">Blank = not set. Nothing is backfilled — partner accounts and balances start when you enter them.</p>
          <div className="settings-card-actions">
            <SaveButton type="submit" className="button button-primary" state={dateState}>Save marriage date</SaveButton>
            <SaveStatus state={dateState} />
          </div>
        </form>
```

The `</ul>` before it and the `</>}` after it are unchanged.

**3e.** In `src/components/settings/settings.css`, replace

```css
/* The people list: one row per member, the rename editor swapping in place. */
.household-people {
  list-style: none;
  margin: 0 0 0.9rem;
```

with

```css
/* The people list: one row per member, the rename editor swapping in place. The "+ New member" slot
   row and the inset under it bring their own space (2026-12-08 manage tabs spec §3.4). */
.household-people {
  list-style: none;
  margin: 0;
```

**3f.** Replace the last block before Task 1's section:

```css
/* This last form carries the Household card's bottom action alongside the ownership list. */
.household-date {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 1rem;
}
```

with

```css
/* The marriage date: a compact row under the members (2026-12-08 manage tabs spec §3.4). Its label
   over the date box, "Save marriage date" beside it, and the form's two help lines under the row — no
   longer grown to the card's foot. Flex order draws Save beside the box; the DOM, the tab order and a
   screen reader keep the form's own order (the box, the two lines, then Save). The actions box steps
   aside (display: contents, .system-fact's idiom), so the status takes a line of its own rather than
   pushing Save under the box the moment it appears. */
.household-date {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.35rem 0.75rem;
  margin-top: 0.9rem;
}

.household-date > .form-field {
  flex: 0 1 10rem;
}

.household-date > .settings-card-actions {
  display: contents;
}

.household-date > .settings-card-actions > .button {
  order: 1;
}

.household-date > .settings-card-actions > .save-status {
  order: 2;
  flex-basis: 100%;
}

.household-date > .settings-note {
  order: 3;
  flex-basis: 100%;
}

/* A date reads in the UI font, from the start — the insets' rule for their dates (panels.css), here
   for the one date box that is not in an inset. */
.household-date .field-input {
  text-align: start;
  font-family: inherit;
}
```

**3g.** Append to the very end of the file, after Task 1's `.settings-page .form-rules` rule:

```css

/* An inset stands where its slot stood: the slot row's 0.6rem under the list (.form-add-row). */
.settings-page .form-inset {
  margin-top: 0.6rem;
}

/* The member inset's one field, in a span-4 card that can be ~190px wide inside: one column that
   fits it, where the grammar's 11rem track would overflow the card. */
.household-add .form-fields {
  grid-template-columns: minmax(0, 1fr);
}
```

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run src/components/settings/HouseholdCard.test.tsx src/components/settings/settingsCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS, every test in both files.

- [ ] **Step 5: Types and lint**

```bash
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/settings/HouseholdCard.tsx src/components/settings/HouseholdCard.test.tsx src/components/settings/settingsCss.test.ts
```

Expected: no output from either.
- A `react-hooks` complaint about reading `memberInset` members during render would mean the destructure in 3c is missing. Pass `memberInset` whole only to `FormAddSlot` and `FormInsetClose`.

- [ ] **Step 6: Commit**

```bash
git add src/components/settings/HouseholdCard.tsx src/components/settings/HouseholdCard.test.tsx src/components/settings/settings.css src/components/settings/settingsCss.test.ts
git commit -m "feat(settings): Household lists its members first; + New member opens a one-field inset; the marriage date is a compact row

The add form is a grammar inset opened from its slot (Close and Escape fold it,
the draft kept); an empty household shows it open. The marriage date stays a
visible row: its box, Save beside it, its two help lines under it, no longer
stretched to the card's foot. Manage tabs redesign spec §3.4.

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 3: Spending categories — rules line above the table; "+ New category" opens the form as an inset

**Files:**
- Modify: `src/components/settings/CategoriesCard.tsx` (imports `:19`, `KINDS` `:48-54`, after `:110-113`, `remove` `:216-234`, render `:308-403`)
- Modify: `src/components/settings/settings.css` (`.category-form` `:136-141`, the label stack `:143-145`)
- Test: `src/components/settings/CategoriesCard.test.tsx`
- Test: `src/components/settings/settingsCss.test.ts`

**What must not change:**
- `submit` and its validation, including `revealEditor(formRef.current, 'input')`;
- `cancelEdit` and the edit's `useEscapeCancel`;
- the Edit flow (`revealRequested` → layout-effect reveal);
- the landing effect;
- `changeRow` / kinds / retire / reorder;
- the payloads;
- the "Category name" label;
- the "Add category" / "Save category" / "Cancel" names;
- the InfoHint's first four words, which name its button "About The spending matrix's rows.…";
- the 695 ghost.

- [ ] **Step 1: Write the failing tests**

In `src/components/settings/CategoriesCard.test.tsx`, after `import CategoriesCard from './CategoriesCard'` add:

```tsx
import { expectInDocumentOrder } from '../../testing/domOrder'
```

After the `live` helper (line 126), add:

```tsx
/** The add/edit form, found through its one box: a label query reaches a hidden form too. */
const nameBox = () => screen.getByLabelText('Category name') as HTMLInputElement
const categoryForm = () => nameBox().closest('form') as HTMLFormElement
/** The "+ New category" slot. "· draft kept" may trail its name, and its row hides while the inset shows. */
const slot = () => screen.getByRole('button', { name: /^\+ New category/, hidden: true })
/** Opens the inset the way a reader does, and proves it opened (2026-12-08 manage tabs spec §4). */
function openForm() {
  fireEvent.click(slot())
  expect(categoryForm().hidden).toBe(false)
}
```

Change the five existing tests.

`:186`: replace

```tsx
  render(<CategoriesCard />)
  await screen.findByRole('table')

  fireEvent.change(screen.getByLabelText('Category name'), { target: { value: '  Wedding  ' } })
```

with

```tsx
  render(<CategoriesCard />)
  await screen.findByRole('table')
  openForm()

  fireEvent.change(screen.getByLabelText('Category name'), { target: { value: '  Wedding  ' } })
```

`:325`: replace the whole test with

```tsx
it('spells out what each kind means and that a change moves ALL history — on each kind button and in the card’s ⓘ (manage tabs spec §1.5)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')

  // The rules line says the one thing to know before choosing a kind…
  expect(screen.getByText(/Changing a kind recomputes all history\.$/).className).toBe('drill-hint form-rules')
  // …each kind button carries its own definition, read while deciding that row's picker…
  const kinds = within(screen.getByRole('group', { name: 'Kind for Groceries' }))
  expect(kinds.getByRole('button', { name: 'Living' }).title).toBe(
    'Living: money that left the household — food, housing, a loan payment you must fund each month.',
  )
  expect(kinds.getByRole('button', { name: 'Tax' }).title).toBe(
    'Tax: an income-tax payment made from take-home — the April bill, estimated payments; payroll withholding is not here, it never reaches net pay.',
  )
  expect(kinds.getByRole('button', { name: 'Transfer' }).title).toBe(
    'Transfer: money that stayed yours — a brokerage or savings deposit, extra principal — part of net worth, not spend.',
  )
  // …and the card's ⓘ reads all three, with the whole kind sentence, word for word.
  fireEvent.click(screen.getByRole('button', { name: /^About The spending matrix's/ }))
  const hint = screen.getByRole('tooltip').textContent
  expect(hint).toContain('Living: money that left the household — food, housing, a loan payment you must fund each month.')
  expect(hint).toContain('Tax: an income-tax payment made from take-home — the April bill, estimated payments; payroll withholding is not here, it never reaches net pay.')
  expect(hint).toContain('Transfer: money that stayed yours — a brokerage or savings deposit, extra principal — part of net worth, not spend.')
  expect(hint).toContain(
    'Changing a kind recomputes ALL history: every month, chart and projection that reads it moves, not just this one. The change is recorded in Activity.',
  )
  // The bulleted notes under the table are gone: nothing is said twice in the card's body.
  expect(screen.queryByText(/^Living: money that left the household/)).toBeNull()
})
```

`:357`: replace

```tsx
  render(<CategoriesCard />)
  await screen.findByRole('table')
  fireEvent.submit(screen.getByRole('button', { name: 'Add category' }).closest('form')!)
```

with

```tsx
  render(<CategoriesCard />)
  await screen.findByRole('table')
  openForm()
  fireEvent.submit(screen.getByRole('button', { name: 'Add category' }).closest('form')!)
```

`:411` (in the test at `:402`): replace

```tsx
  expect(await screen.findByText('No categories yet — add the first one above.')).toBeTruthy()
```

with

```tsx
  expect(await screen.findByText('No categories yet — add the first one below.')).toBeTruthy()
```

`:750`: replace the whole test with

```tsx
it('says what the order is for above the table, and how to change it in the card’s ⓘ (spec §8.1; manage tabs spec §1.5)', async () => {
  render(<CategoriesCard />)
  const table = await screen.findByRole('table')

  const rules = screen.getByText(
    'The Monthly update lists categories in this order — a pasted column fills them in this order too. Changing a kind recomputes all history.',
  )
  expect(rules.className).toBe('drill-hint form-rules')
  // Above the table now: the rule to know before reading or moving a row.
  expect(rules.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^About The spending matrix's/ }))
  const hint = screen.getByRole('tooltip').textContent
  expect(hint).toContain('Drag a row by its grip to change the order the app lists categories in.')
  // The sentence the rules line shortens, whole and word for word.
  expect(hint).toContain(
    'The Monthly update lists categories in this order — a spreadsheet column pasted there fills them in this order too.',
  )
})
```

Append the new tests at the end of the file, after the ghost test (`:765`):

```tsx
// --- the list first, the form on demand (2026-12-08 manage tabs spec §1.2, §3.4) ---

it('opens the add form from the "+ New category" slot under the table, and Close hands the caret back (manage tabs spec §1.2)', async () => {
  render(<CategoriesCard />)
  const table = await screen.findByRole('table')
  const form = categoryForm()
  expect(form.hidden).toBe(true)
  expect(form.className).toBe('form-inset form-inset-raised')
  // The list first, then the slot, the inset standing in its place.
  expectInDocumentOrder(table, slot(), form)

  fireEvent.click(slot())
  expect(form.hidden).toBe(false)
  expect((slot().parentElement as HTMLElement).hidden).toBe(true)
  // The field an Edit focuses too: the form's first input.
  expect(document.activeElement).toBe(nameBox())
  expect(within(form).getByRole('heading', { name: 'New category' })).toBeTruthy()
  expect(form.querySelector('.form-inset-mode')?.textContent).toBe('lands at the end of the list')
  expect(nameBox().closest('label')?.className).toBe('form-field')
  expect(nameBox().closest('.form-fields')).not.toBeNull()
  expect(
    form.querySelector('.form-inset-foot')?.contains(screen.getByRole('button', { name: 'Add category' })),
  ).toBe(true)

  fireEvent.change(nameBox(), { target: { value: 'Wedding' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Close the new category form' }))
  expect(form.hidden).toBe(true)
  expect(document.activeElement).toBe(slot())
  // The draft stays as typed, and the slot says so.
  expect(slot().textContent).toBe('+ New category · draft kept')
  expect(nameBox().value).toBe('Wedding')
})

it('Escape folds the add form away like Close, keeping the draft (manage tabs spec §1.2)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  openForm()
  fireEvent.change(nameBox(), { target: { value: 'Wedding' } })
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(categoryForm().hidden).toBe(true)
  expect(document.activeElement).toBe(slot())
  expect(nameBox().value).toBe('Wedding')
})

it('an Edit opens the inset as "Edit category", naming the row, and its Escape folds it back to the row (manage tabs spec §1.2)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  const edit = screen.getByRole('button', { name: 'Edit Groceries' })
  fireEvent.click(edit)
  const form = categoryForm()
  expect(form.hidden).toBe(false)
  expect(within(form).getByRole('heading', { name: 'Edit category' })).toBeTruthy()
  expect(form.querySelector('.form-inset-mode')?.textContent).toBe('Groceries')
  // An edit has Cancel; Close is add mode's.
  expect(screen.queryByRole('button', { name: 'Close the new category form', hidden: true })).toBeNull()
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(document.activeElement).toBe(edit)
  expect(form.hidden).toBe(true)
})

it('shows the inset as the empty list’s state — no Close, under the note that says so (manage tabs spec §1.2)', async () => {
  vi.mocked(fetchCategories).mockResolvedValue([])
  render(<CategoriesCard />)
  const note = await screen.findByText('No categories yet — add the first one below.')
  const form = categoryForm()
  expect(form.hidden).toBe(false)
  expect(screen.queryByRole('button', { name: 'Close the new category form', hidden: true })).toBeNull()
  expect((slot().parentElement as HTMLElement).hidden).toBe(true)
  expectInDocumentOrder(note, form)
  // As today, the rules speak only about a list that is there.
  expect(document.querySelector('#categories .form-rules')).toBeNull()
})

it('stays open after an add, the box cleared for the next one, the caret on the new row (manage tabs spec §1.2)', async () => {
  vi.mocked(createCategory).mockResolvedValue(WEDDING)
  render(<CategoriesCard />)
  await screen.findByRole('table')
  openForm()
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES, PETS, TAXES, WEDDING])
  fireEvent.change(nameBox(), { target: { value: 'Wedding' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add category' }))

  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Wedding' })))
  expect(categoryForm().hidden).toBe(false)
  expect(nameBox().value).toBe('')
})

it('a delete whose neighbour went too hands the caret to the slot while the inset is closed (manage tabs spec §1.2)', async () => {
  render(<CategoriesCard />)
  await screen.findByRole('table')
  expect(categoryForm().hidden).toBe(true)
  // Pets went in another tab meanwhile: the reload after the delete brings Groceries alone, so the
  // row beside Taxes is gone too, and the form's box is hidden.
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES])
  const remove = screen.getByRole('button', { name: 'Delete Taxes' })
  remove.focus()
  fireEvent.click(remove)
  await waitFor(() => expect(row(7)).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(slot()))
  expect(categoryForm().hidden).toBe(true)
})

it('deleting the last category opens the inset as the empty list’s state and hands its box the caret (manage tabs spec §1.2)', async () => {
  vi.mocked(fetchCategories).mockResolvedValue([GROCERIES])
  render(<CategoriesCard />)
  await screen.findByRole('table')
  expect(categoryForm().hidden).toBe(true)
  vi.mocked(fetchCategories).mockResolvedValue([])
  const remove = screen.getByRole('button', { name: 'Delete Groceries' })
  remove.focus()
  fireEvent.click(remove)
  await screen.findByText('No categories yet — add the first one below.')
  await waitFor(() => expect(document.activeElement).toBe(nameBox()))
  expect(categoryForm().hidden).toBe(false)
})

it('after an edit’s save, focus waits on the slot while the reload is on the wire, then lands on the saved row — never on <body> (manage tabs spec §1.2)', async () => {
  const reload = deferred<CategoryOut[]>()
  vi.mocked(fetchCategories).mockResolvedValueOnce([GROCERIES, PETS, TAXES]).mockReturnValueOnce(reload.promise)
  vi.mocked(updateCategory).mockResolvedValue({ ...GROCERIES, name: 'Food' })
  render(<CategoriesCard />)
  await screen.findByRole('table')
  fireEvent.click(screen.getByRole('button', { name: 'Edit Groceries' }))
  const form = categoryForm()
  fireEvent.change(nameBox(), { target: { value: 'Food' } })
  const save = screen.getByRole('button', { name: 'Save category' })
  save.focus()
  fireEvent.click(save)
  // The save has answered and ended the edit; its reload is still on the wire. The inset hides with
  // focus on its Save (jsdom would leave it there), and the hook hands focus to the slot standing in
  // the inset's place.
  await waitFor(() => expect(form.hidden).toBe(true))
  expect(vi.mocked(fetchCategories)).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(slot())
  expect((slot().parentElement as HTMLElement).hidden).toBe(false)

  await act(async () => {
    reload.resolve([{ ...GROCERIES, name: 'Food' }, PETS, TAXES])
  })
  // The page's own move still lands: the saved row's Edit.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Food' })))
  expect(form.hidden).toBe(true)
})
```

In `src/components/settings/settingsCss.test.ts`, add after Task 2's tests:

```ts
  // Spending categories (2026-12-08 manage tabs spec §3.4): the form is a grammar inset now, so the
  // page's two-column form grid is gone, and its selector with it from the upper-case label stack.
  it('drops the Spending categories form grid — the inset wears the grammar', () => {
    expect(() => declarationsFor(settings, '.category-form')).toThrow()
    expect(stripComments(settings)).not.toMatch(/\.category-form\b/)
  })
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/settings/CategoriesCard.test.tsx src/components/settings/settingsCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 14 tests. Every other test passes.

| Failing tests | Failure |
|---|---|
| The 8 new tests | no slot, no `hidden`, no inset head, or the empty note still says "above" |
| `:186`, `:357` | cannot find the slot |
| `:325` | no rules line |
| `:402` | the copy says "above" |
| `:750` | the rules-line text is not found |
| "drops the Spending categories form grid…" | the `.category-form` block still exists |

- [ ] **Step 3: Implement**

**3a.** In `src/components/settings/CategoriesCard.tsx`, after `import { flashElement, revealEditor, revealRow, useEscapeCancel } from '../feedback/reveal'` add:

```ts
import { FormAddSlot, FormInsetClose } from '../feedback/FormAddSlot'
import { useFormInset } from '../feedback/useFormInset'
```

**3b.** Replace the `KINDS` block (lines 48–54):

```ts
// Living · Tax · Transfer (2026-09-04 honest-numbers spec §1) on the house's ONE pick-one
// control, so a category's kind reads like every other three-way choice in the app.
const KINDS: { value: CategoryKind; label: string }[] = [
  { value: 'living', label: 'Living' },
  { value: 'tax', label: 'Tax' },
  { value: 'transfer', label: 'Transfer' },
]
```

with:

```ts
// Living · Tax · Transfer (2026-09-04 honest-numbers spec §1) on the house's ONE pick-one
// control, so a category's kind reads like every other three-way choice in the app. Each carries
// its definition as the button's title (2026-12-08 manage tabs spec §1.5): read while deciding that
// row's picker, one hover away, where the bulleted list under the table used to say it.
const KINDS: { value: CategoryKind; label: string; title: string }[] = [
  {
    value: 'living',
    label: 'Living',
    title: 'Living: money that left the household — food, housing, a loan payment you must fund each month.',
  },
  {
    value: 'tax',
    label: 'Tax',
    title:
      'Tax: an income-tax payment made from take-home — the April bill, estimated payments; payroll withholding is not here, it never reaches net pay.',
  },
  {
    value: 'transfer',
    label: 'Transfer',
    title: 'Transfer: money that stayed yours — a brokerage or savings deposit, extra principal — part of net worth, not spend.',
  },
]

// The two sentences the rules line shortens, whole and word for word (2026-12-08 manage tabs spec
// §1.5): what the order is FOR (2026-09-23 reorder spec §8.1) and what a kind change does.
const ORDER_SENTENCE =
  'The Monthly update lists categories in this order — a spreadsheet column pasted there fills them in this order too.'
const KIND_SENTENCE =
  'Changing a kind recomputes ALL history: every month, chart and projection that reads it moves, not just this one. The change is recorded in Activity.'

// The card's ⓘ: what the table is, then everything the notes under it used to say — the order
// sentence, the three kind definitions, the kind sentence — so no sentence the card said is lost.
const CATEGORIES_HINT = [
  "The spending matrix's rows. Retire keeps a category out of the wizard without losing its history; delete only works while a category has no monthly rows. The slug never changes — it is the workbook importer's key. Drag a row by its grip to change the order the app lists categories in.",
  ORDER_SENTENCE,
  ...KINDS.map((kind) => kind.title),
  KIND_SENTENCE,
].join(' ')
```

`setKind`'s toast still reads `KINDS.find(…)?.label`. The Segmented options (`KINDS.map((k) => ({ ...k, disabled: rowLocked }))`) now carry `title`, which `SegmentedOption` already supports (`Segmented.tsx:21`, passed to each button at `:144`). Button names still come from their labels.

**3c.** Right after the adjust-during-render block

```ts
  if (lastCategories !== categories) {
    setLastCategories(categories)
    setPendingOrder(null)
  }
```

(lines 110–113), add:

```ts
  // The form is an inset under the table now, opened on demand (2026-12-08 manage tabs spec §3.4,
  // §1.2). An edit's save clears editingId before its reload lands: the inset hides with focus still
  // on its Save, the hook hands focus to the "+ New category" slot, and the landing effect above puts
  // it on the saved row's Edit once the reload is in.
  const inset = useFormInset({ formRef, editing: editingId !== null, empty: loaded && categories.length === 0 })
  // Taken apart first (the hooks lint reads every member of an object that carries a ref as a ref),
  // and renamed: `shown` is already the rows the table draws.
  const { shown: insetShown, slotRef } = inset
```

**3d.** In `remove`, replace

```ts
      focusAfter: () => neighbour?.isConnected
        ? neighbour.querySelector<HTMLButtonElement>('[data-delete]')
        : formRef.current?.querySelector<HTMLInputElement>('input') ?? null,
```

with

```ts
      // Today's fallbacks, then the inset's (2026-12-08 manage tabs spec §1.2): the neighbour's
      // Delete; else the form's first field while the inset shows (an emptied list shows it, and the
      // reload has committed by now); else the "+ New category" slot — never a hidden box.
      focusAfter: () => {
        if (neighbour?.isConnected) return neighbour.querySelector<HTMLButtonElement>('[data-delete]')
        const editor = formRef.current
        if (editor === null) return null
        return editor.hidden ? slotRef.current : editor.querySelector<HTMLInputElement>('input')
      },
```

**3e.** Replace the whole `return (…)` of `CategoriesCard`: lines 308–403, from `  return (` through the `  )` just before the component's closing `}`. Use:

```tsx
  return (
    <section className="card span-12" id="categories">
      <h2 className="eyebrow">
        Spending categories
        <InfoHint text={CATEGORIES_HINT} />
      </h2>
      <FeedBanner error={loadError} retry={() => load()} retryLabel="Retry loading the categories" />
      {!loaded && loadError === null && <SettingsGhost height={695} />}
      {loaded && (
        <>
          {categories.length === 0 ? (
            <p className="empty-note">No categories yet — add the first one below.</p>
          ) : (
            <>
              {/* The rules line (2026-12-08 manage tabs spec §1.5): what the order is FOR — the wizard
                  walks it and a positional paste fills it (reorder spec §8.1) — and what a kind
                  change does, said before the rows. The two sentences it shortens, and the three kind
                  definitions, read whole in the ⓘ; each definition also rides its kind button's title. */}
              <p className="drill-hint form-rules">
                The Monthly update lists categories in this order — a pasted column fills them in this
                order too. Changing a kind recomputes all history.
              </p>
              <CategoriesTable
                categories={shown}
                busy={busy && Object.keys(rowUpdates).length === 0}
                pendingIds={Object.keys(rowUpdates).map(Number)}
                editingId={editingId}
                reorder={reorder}
                onEdit={(category) => {
                  revealRequested.current = true
                  setEditingId(category.id)
                  setFormError(null)
                  saveState.clearError()
                  setForm({ name: category.name })
                }}
                onToggleActive={toggleActive}
                onKind={setKind}
                onRemove={remove}
              />
              {/* Once per card and OUTSIDE the table (a <span> is not a table child): the grips'
                  aria-describedby target and the lift/move/drop announcements (spec §2.4). */}
              <ReorderInstructions id={reorder.instructionsId} />
              <ReorderLiveRegion text={reorder.announcement} />
            </>
          )}
          <FormAddSlot inset={inset} label="+ New category" draftKept={editingId === null && form.name !== ''} />
          <form
            ref={formRef}
            className="form-inset form-inset-raised"
            hidden={!insetShown}
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            <div className="form-inset-head">
              <h3 className="form-inset-title">{editingId !== null ? 'Edit category' : 'New category'}</h3>
              <span className="form-inset-mode">{editingId !== null ? savedName : 'lands at the end of the list'}</span>
            </div>
            <div className="form-fields">
              <label className="form-field">
                Category name
                <input
                  className="field-input"
                  value={form.name}
                  onChange={(e) => setText('name')(e.target.value)}
                />
              </label>
            </div>
            <div className="form-inset-foot">
              <SaveButton type="submit" className="button button-primary" state={saveState} aria-disabled={busy}>
                {editingId !== null ? 'Save category' : 'Add category'}
              </SaveButton>
              {editingId !== null && (
                <button type="button" className="button" onClick={cancelEdit}>
                  Cancel
                </button>
              )}
              <FormInsetClose inset={inset} what="new category" />
              {formError ? <span role="alert" className="save-status save-status-error">{formError}</span> : <SaveStatus state={saveState} />}
            </div>
          </form>
        </>
      )}
    </section>
  )
```

`CategoriesTable` (`:406-506`) is unchanged.

**3f.** In `src/components/settings/settings.css`, replace

```css
.category-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.6rem 0.8rem;
  margin-bottom: 0.9rem;
}

.settings-card-form label,
.accounts-form label,
.category-form label {
```

with

```css
.settings-card-form label,
.accounts-form label {
```

The declarations of that label stack (`display: flex` … `color: var(--muted)`) are unchanged.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run src/components/settings/CategoriesCard.test.tsx src/components/settings/settingsCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS, every test in both files.
- `act` warnings printed in the output are not failures; only a red assertion is.
- If the edit-save focus test finds focus on Save rather than on the slot, the `<form>` is not the `formRef` passed to `useFormInset`: check 3c and 3e.

- [ ] **Step 5: Types and lint**

```bash
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/settings/CategoriesCard.tsx src/components/settings/CategoriesCard.test.tsx src/components/settings/settingsCss.test.ts
```

Expected: no output from either.
- `noUnusedLocals` would flag a leftover; nothing is left unused.
- `slotRef` is used in `focusAfter` and `insetShown` in the render; `inset` goes whole to `FormAddSlot` and `FormInsetClose`.

- [ ] **Step 6: Commit**

```bash
git add src/components/settings/CategoriesCard.tsx src/components/settings/CategoriesCard.test.tsx src/components/settings/settings.css src/components/settings/settingsCss.test.ts
git commit -m "feat(settings): Spending categories — rules line above the table; + New category opens the form as an inset

The order and kind notes under the table become one rules line; their full
sentences and the three kind definitions move to the card's info hint, and each
definition rides its kind button's title. The form opens from its slot, an edit
opens it in place, an empty list shows it, and a delete never leaves the caret
on a hidden box. Manage tabs redesign spec §1.5, §3.4.

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 4: Accounts — rules line above the roster; "+ New account" opens the form as an inset

**Files:**
- Modify: `src/components/settings/AccountsCard.tsx` (imports `:24`, after `:138-141`, `remove` `:270-288`, render `:506-666`)
- Modify: `src/components/settings/settings.css` (`.accounts-form` `:129-134`, the label stack, `.accounts-form label.accounts-check` `:156-164`, the 900px block `:236-240`)
- Test: `src/components/settings/AccountsCard.test.tsx`
- Test: `src/components/settings/settingsCss.test.ts`

**What must not change:**
- `submit`'s three refusals and their reveals:
  - `revealEditor(formRef.current, 'input')`, so "Account name" stays the first input;
  - `'select[name="parent_account_id"]'`;
  - `'input[type="checkbox"]'`, the only checkbox.
- The five-key payload.
- `startEdit` / `cancelEdit` / the edit's Escape.
- The landing effect and the roster.
- The labels "Account name", "Group", "Owner", "Parent account" and "Component of the parent", in that DOM order.
- The names "Add account", "Save account" and "Cancel".
- The 1114 ghost.

- [ ] **Step 1: Write the failing tests**

In `src/components/settings/AccountsCard.test.tsx`, after `import PortfolioAccountsCard from './PortfolioAccountsCard'` add:

```tsx
import { expectInDocumentOrder } from '../../testing/domOrder'
```

After the `live` helper (line 252), add:

```tsx
/** The add/edit form, found through its first box: a label query reaches a hidden form too. */
const nameBox = () => screen.getByLabelText('Account name') as HTMLInputElement
const accountForm = () => nameBox().closest('form') as HTMLFormElement
/** The "+ New account" slot. "· draft kept" may trail its name, and its row hides while the inset shows. */
const slot = () => screen.getByRole('button', { name: /^\+ New account/, hidden: true })
/** Opens the inset the way a reader does, and proves it opened (2026-12-08 manage tabs spec §4). */
function openForm() {
  fireEvent.click(slot())
  expect(accountForm().hidden).toBe(false)
}
```

Change the seven existing tests.

`:306`: replace

```tsx
  render(<AccountsCard people={[ME, PARTNER]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Partner 401(k)' } })
```

with

```tsx
  render(<AccountsCard people={[ME, PARTNER]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()

  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Partner 401(k)' } })
```

`:425`: replace

```tsx
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Joint Checking' } })
```

with

```tsx
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()

  fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Joint Checking' } })
```

`:568`, `:589` and `:608` each start with the same lines. In each of the three, replace

```tsx
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })

  fireEvent.change(screen.getByLabelText('Account name'), {
    target: { value: 'Traditional slice' },
  })
```

with

```tsx
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()

  fireEvent.change(screen.getByLabelText('Account name'), {
    target: { value: 'Traditional slice' },
  })
```

Edit each test in turn, inside its own `it(…)`; the snippet is not unique across the file.

`:633`: replace

```tsx
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  fireEvent.submit(screen.getByRole('button', { name: 'Add account' }).closest('form')!)
```

with

```tsx
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  fireEvent.submit(screen.getByRole('button', { name: 'Add account' }).closest('form')!)
```

`:1156`: replace the whole test with

```tsx
it('says what the order is for above the roster, and how to change it in the card’s ⓘ (spec §8.1; manage tabs spec §1.5)', async () => {
  render(<AccountsCard people={[ME]} />)
  const table = await screen.findByRole('table', { name: 'Net-worth accounts' })

  const note = screen.getByText(
    'The Monthly update lists accounts in this order within each person and group — a spreadsheet column pasted there fills them in this order too.',
  )
  // The same words, now the roster's rules line…
  expect(note.className).toBe('drill-hint form-rules')
  // …above the roster, and still in the Accounts card, above the Portfolio accounts heading.
  expect(note.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const labelsHeading = document.querySelector('.portfolio-accounts-heading') as HTMLElement
  expect(note.compareDocumentPosition(labelsHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^About The net-worth roster/ }))
  expect(screen.getByRole('tooltip').textContent).toContain(
    'Drag a row by its grip to reorder accounts within their group; a parent brings its components with it.',
  )
})
```

Append the new tests at the end of the file:

```tsx
// --- the list first, the form on demand (2026-12-08 manage tabs spec §1.2, §3.4) ---

it('opens the add form from the "+ New account" slot under the roster, and Close hands the caret back (manage tabs spec §1.2)', async () => {
  render(<AccountsCard people={[ME]} />)
  const table = await screen.findByRole('table', { name: 'Net-worth accounts' })
  const form = accountForm()
  expect(form.hidden).toBe(true)
  expect(form.className).toBe('form-inset form-inset-raised')
  // The list first, then the slot, the inset standing in its place.
  expectInDocumentOrder(table, slot(), form)

  fireEvent.click(slot())
  expect(form.hidden).toBe(false)
  expect((slot().parentElement as HTMLElement).hidden).toBe(true)
  // The field an Edit focuses too: the form's first input.
  expect(document.activeElement).toBe(nameBox())
  expect(within(form).getByRole('heading', { name: 'New account' })).toBeTruthy()
  expect(form.querySelector('.form-inset-mode')?.textContent).toBe('lands at the end of its group')

  fireEvent.change(screen.getByLabelText('Owner'), { target: { value: '1' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Close the new account form' }))
  expect(form.hidden).toBe(true)
  expect(document.activeElement).toBe(slot())
  // The draft stays as typed, and the slot says so.
  expect(slot().textContent).toBe('+ New account · draft kept')
  expect((screen.getByLabelText('Owner') as HTMLSelectElement).value).toBe('1')
})

it('keeps the five fields in their order in one grid, the component flag on a line of its own, and the validation’s selectors holding (manage tabs spec §3.4)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  const form = accountForm()

  const expected = ['Account name', 'Group', 'Owner', 'Parent account', 'Component of the parent'].map(
    (label) => screen.getByLabelText(label),
  )
  const controls = [...form.querySelectorAll('input, select')]
  expect(controls.length).toBe(expected.length)
  controls.forEach((control, index) => expect(control).toBe(expected[index]))
  // submit()'s three reveals: the first input, the parent's name, the one checkbox.
  expect(form.querySelector('input')).toBe(screen.getByLabelText('Account name'))
  expect(form.querySelector('select[name="parent_account_id"]')).toBe(screen.getByLabelText('Parent account'))
  expect(form.querySelectorAll('input[type="checkbox"]')).toHaveLength(1)
  // One group: every field a grid cell, the checkbox spanning the grid.
  const grid = form.querySelector('.form-fields') as HTMLElement
  expect([...grid.children].map((field) => field.className)).toEqual([
    'form-field',
    'form-field',
    'form-field',
    'form-field',
    'form-field form-field-wide accounts-check',
  ])
  // Today's buttons and status, in the foot.
  expect(
    form.querySelector('.form-inset-foot')?.contains(screen.getByRole('button', { name: 'Add account' })),
  ).toBe(true)
})

it('Escape folds the add form away like Close, keeping the draft (manage tabs spec §1.2)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  fireEvent.change(nameBox(), { target: { value: 'Partner 401(k)' } })
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(accountForm().hidden).toBe(true)
  expect(document.activeElement).toBe(slot())
  expect(nameBox().value).toBe('Partner 401(k)')
})

it('an Edit opens the inset as "Edit account", naming the row, and its Escape folds it back to the row (manage tabs spec §1.2)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  const edit = screen.getByRole('button', { name: 'Edit Fidelity HSA' })
  fireEvent.click(edit)
  const form = accountForm()
  expect(form.hidden).toBe(false)
  expect(within(form).getByRole('heading', { name: 'Edit account' })).toBeTruthy()
  expect(form.querySelector('.form-inset-mode')?.textContent).toBe('Fidelity HSA')
  // An edit has Cancel; Close is add mode's.
  expect(screen.queryByRole('button', { name: 'Close the new account form', hidden: true })).toBeNull()
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(document.activeElement).toBe(edit)
  expect(form.hidden).toBe(true)
})

it('an Edit begun with the add form open leaves it open in add mode when the edit ends (manage tabs spec §1.2)', async () => {
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  const edit = screen.getByRole('button', { name: 'Edit Fidelity HSA' })
  fireEvent.click(edit)
  expect(within(accountForm()).getByRole('heading', { name: 'Edit account' })).toBeTruthy()
  fireEvent.keyDown(nameBox(), { key: 'Escape' })
  expect(document.activeElement).toBe(edit)
  expect(accountForm().hidden).toBe(false)
  expect(within(accountForm()).getByRole('heading', { name: 'New account' })).toBeTruthy()
  expect(within(accountForm()).getByRole('button', { name: 'Close the new account form' })).toBeTruthy()
})

it('shows the inset as the empty roster’s state — no Close, under the note that says so (manage tabs spec §1.2)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([])
  render(<AccountsCard people={[ME]} />)
  const note = await screen.findByText('No accounts yet — add the first one below.')
  const form = accountForm()
  expect(form.hidden).toBe(false)
  expect(screen.queryByRole('button', { name: 'Close the new account form', hidden: true })).toBeNull()
  expect((slot().parentElement as HTMLElement).hidden).toBe(true)
  expectInDocumentOrder(note, form)
  // As today, the rules speak only about a roster that is there.
  expect(document.querySelector('#accounts .form-rules')).toBeNull()
})

it('stays open after an add, the boxes reset for the next account, the caret on the new row (manage tabs spec §1.2)', async () => {
  const SAVINGS: AccountOut = { ...CHECKING, id: 12, name: 'Savings', slug: 'savings', sort_order: 3 }
  vi.mocked(createAccount).mockResolvedValue(SAVINGS)
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  openForm()
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, SAVINGS, HSA])
  fireEvent.change(nameBox(), { target: { value: 'Savings' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))

  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Savings' })))
  expect(accountForm().hidden).toBe(false)
  expect(nameBox().value).toBe('')
})

it('a delete whose neighbour went too hands the caret to the slot while the inset is closed (manage tabs spec §1.2)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING, HSA, TRAD])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  expect(accountForm().hidden).toBe(true)
  // The HSA went in another tab meanwhile: the reload after the delete brings the checking account
  // alone, so the row beside the 401(k) is gone too, and the form's box is hidden.
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING])
  const remove = screen.getByRole('button', { name: 'Delete Fidelity Traditional 401(k)' })
  remove.focus()
  fireEvent.click(remove)
  await waitFor(() => expect(row(20)).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(slot()))
  expect(accountForm().hidden).toBe(true)
})

it('deleting the last account opens the inset as the empty roster’s state and hands its first box the caret (manage tabs spec §1.2)', async () => {
  vi.mocked(fetchAccounts).mockResolvedValue([CHECKING])
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  expect(accountForm().hidden).toBe(true)
  vi.mocked(fetchAccounts).mockResolvedValue([])
  const remove = screen.getByRole('button', { name: 'Delete Joint Checking' })
  remove.focus()
  fireEvent.click(remove)
  await screen.findByText('No accounts yet — add the first one below.')
  await waitFor(() => expect(document.activeElement).toBe(nameBox()))
  expect(accountForm().hidden).toBe(false)
})

it('after an edit’s save, focus waits on the slot while the reload is on the wire, then lands on the saved row — never on <body> (manage tabs spec §1.2)', async () => {
  const reload = deferred<AccountOut[]>()
  vi.mocked(fetchAccounts).mockResolvedValueOnce([CHECKING, HSA]).mockReturnValueOnce(reload.promise)
  vi.mocked(updateAccount).mockResolvedValue({ ...HSA, name: 'Fidelity HSA (renamed)' })
  render(<AccountsCard people={[ME]} />)
  await screen.findByRole('table', { name: 'Net-worth accounts' })
  fireEvent.click(screen.getByRole('button', { name: 'Edit Fidelity HSA' }))
  const form = accountForm()
  fireEvent.change(nameBox(), { target: { value: 'Fidelity HSA (renamed)' } })
  const save = screen.getByRole('button', { name: 'Save account' })
  save.focus()
  fireEvent.click(save)
  // The save has answered and ended the edit; its reload is still on the wire. The inset hides with
  // focus on its Save (jsdom would leave it there), and the hook hands focus to the slot standing in
  // the inset's place.
  await waitFor(() => expect(form.hidden).toBe(true))
  expect(vi.mocked(fetchAccounts)).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(slot())
  expect((slot().parentElement as HTMLElement).hidden).toBe(false)

  await act(async () => {
    reload.resolve([CHECKING, { ...HSA, name: 'Fidelity HSA (renamed)' }])
  })
  // The page's own move still lands: the saved row's Edit.
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Fidelity HSA (renamed)' })),
  )
  expect(form.hidden).toBe(true)
})
```

In `src/components/settings/settingsCss.test.ts`, add after Task 3's test:

```ts
  // Accounts (2026-12-08 manage tabs spec §3.4): the roster's form is a grammar inset too — its
  // three-column grid, its 900px two-column step and its selector in the upper-case label stack go;
  // the checkbox keeps reading left to right; the shared management form (Assistant, Calendar feed,
  // Limits, Plan assumptions, Price refresh) keeps its label stack.
  it('drops the Accounts form grid and its narrow step, keeps the checkbox a row, and leaves the shared card form alone', () => {
    expect(() => declarationsFor(settings, '.accounts-form')).toThrow()
    expect(stripComments(settings)).not.toMatch(/\.accounts-form\b/)
    const check = declarationsFor(settings, '.form-field.accounts-check')
    expect(check).toContain('flex-direction: row;')
    expect(check).toContain('align-items: center;')
    expect(check).toContain('gap: 0.4rem;')
    const shared = declarationsFor(settings, '.settings-card-form label')
    expect(shared).toContain('max-width: 320px;')
    expect(shared).toContain('text-transform: uppercase;')
  })
```

`declarationsFor` reads only a selector that stands directly before `{`. While `.accounts-form label` still follows `.settings-card-form label` in the label stack, the stack's declarations do not answer for `.settings-card-form label`. That is why the `text-transform` pin fails until Step 3.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run src/components/settings/AccountsCard.test.tsx src/components/settings/settingsCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 18 tests. Every other test passes, including the Portfolio tests and `:487`.

| Failing tests | Failure |
|---|---|
| The 10 new tests | no slot, no `hidden`, no head or grid classes, or the empty note still says "above" |
| `:306`, `:425`, `:568`, `:589`, `:608`, `:633` | cannot find the slot |
| `:1156` | `expected 'settings-note' to be 'drill-hint form-rules'` |
| The new CSS pin | the `.accounts-form` block still exists |

- [ ] **Step 3: Implement**

**3a.** In `src/components/settings/AccountsCard.tsx`, after `import { flashElement, revealEditor, revealRow, useEscapeCancel } from '../feedback/reveal'` add:

```ts
import { FormAddSlot, FormInsetClose } from '../feedback/FormAddSlot'
import { useFormInset } from '../feedback/useFormInset'
```

**3b.** Right after the adjust-during-render block

```ts
  if (lastAccounts !== accounts) {
    setLastAccounts(accounts)
    setPendingOrder(null)
  }
```

(lines 138–141), add:

```ts
  // The form is an inset under the roster now, opened on demand (2026-12-08 manage tabs spec §3.4,
  // §1.2). An edit's save clears editingId before its reload lands: the inset hides with focus still
  // on its Save, the hook hands focus to the "+ New account" slot, and the landing effect above puts
  // it on the saved row's Edit once the reload is in.
  const inset = useFormInset({ formRef, editing: editingId !== null, empty: loaded && accounts.length === 0 })
  // Taken apart first (the hooks lint reads every member of an object that carries a ref as a ref),
  // and renamed: `shown` is already the rows the roster draws.
  const { shown: insetShown, slotRef } = inset
```

**3c.** In `remove`, replace

```ts
      focusAfter: () => neighbour?.isConnected
        ? neighbour.querySelector<HTMLButtonElement>('[data-delete]')
        : formRef.current?.querySelector<HTMLInputElement>('input') ?? null,
```

with

```ts
      // Today's fallbacks, then the inset's (2026-12-08 manage tabs spec §1.2): the neighbour's
      // Delete; else the form's first field while the inset shows (an emptied roster shows it, and the
      // reload has committed by now); else the "+ New account" slot — never a hidden box.
      focusAfter: () => {
        if (neighbour?.isConnected) return neighbour.querySelector<HTMLButtonElement>('[data-delete]')
        const editor = formRef.current
        if (editor === null) return null
        return editor.hidden ? slotRef.current : editor.querySelector<HTMLInputElement>('input')
      },
```

**3d.** Replace the whole `return (…)` of `AccountsCard`: lines 506–666, from `  return (` through the closing `}` of the component. Use:

```tsx
  return (
    <section className="card span-12" id="accounts">
      <h2 className="eyebrow">
        Accounts
        <InfoHint text="The net-worth roster. Owner blank = joint. Retire keeps an account out of the wizard and the charts without losing its history; delete only works while an account has no balances. The slug never changes — it is the workbook importer's key. Drag a row by its grip to reorder accounts within their group; a parent brings its components with it." />
      </h2>
      <FeedBanner error={loadError} retry={() => load()} retryLabel="Retry loading the accounts" />
      {!loaded && loadError === null && <SettingsGhost height={1114} />}
      {loaded && (
        <>
          {accounts.length === 0 ? (
            <p className="empty-note">No accounts yet — add the first one below.</p>
          ) : (
            <>
              {/* The rules line (2026-12-08 manage tabs spec §1.5): what the order is FOR (2026-09-23
                  reorder spec §8.1) — the wizard walks it inside each person's section, and a
                  positional paste fills it — said above the rows it governs. */}
              <p className="drill-hint form-rules">
                The Monthly update lists accounts in this order within each person and group — a
                spreadsheet column pasted there fills them in this order too.
              </p>
              <div className="settings-scroll">
                {/* Named because the card now carries TWO tables (screen readers and the
                    role queries both need to tell them apart). Grouped (reorder spec §4.2):
                    the heading row carries what the Group column used to say, and
                    `.reorder-table` gives each cell its own hairline so a moving row takes
                    its border with it (reorder.css). */}
                <table
                  className="data-table accounts-table reorder-table"
                  aria-label="Net-worth accounts"
                >
                  <thead>
                    <tr>
                      <th className="reorder-grip-cell" aria-hidden="true" />
                      <th>Account</th>
                      <th>Owner</th>
                      <th>Roll-up</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  {/* One row group per account group, its heading the first row: a row-group
                      header, since the table has no <colgroup> for a colgroup scope to name. Rows
                      move only within their group (reorder spec §4.2), so a drag never crosses
                      a <tbody>. */}
                  {groups.map(({ group, units }) => (
                    <tbody key={group}>
                      <tr className="accounts-group-row">
                        <th scope="rowgroup" colSpan={ROSTER_COLUMNS}>
                          {GROUP_LABELS[group]}
                        </th>
                      </tr>
                      {units.flatMap(({ account, components }) => [
                        rosterRow(account, false),
                        ...components.map((component) => rosterRow(component, true)),
                      ])}
                    </tbody>
                  ))}
                </table>
              </div>
              {/* Once per card and OUTSIDE the table (a <span> is not a table child): the
                  grips' aria-describedby target and the lift/move/drop announcements. */}
              <ReorderInstructions id={reorder.instructionsId} />
              <ReorderLiveRegion text={reorder.announcement} />
            </>
          )}
          <FormAddSlot
            inset={inset}
            label="+ New account"
            draftKept={editingId === null && JSON.stringify(form) !== JSON.stringify(EMPTY_ACCOUNT)}
          />
          {/* One group, in the fields' own order — name, group, owner, parent, then the component flag
              on a line of its own — so submit()'s reveals still find the first input,
              select[name="parent_account_id"] and the one checkbox. */}
          <form
            ref={formRef}
            className="form-inset form-inset-raised"
            hidden={!insetShown}
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            <div className="form-inset-head">
              <h3 className="form-inset-title">{editingId !== null ? 'Edit account' : 'New account'}</h3>
              <span className="form-inset-mode">
                {editingId !== null ? (storedAccount?.name ?? '') : 'lands at the end of its group'}
              </span>
            </div>
            <div className="form-fields">
              <label className="form-field">
                Account name
                <input
                  className="field-input"
                  value={form.name}
                  onChange={(e) => setText('name')(e.target.value)}
                />
              </label>
              <label className="form-field">
                Group
                <select
                  className="field-input"
                  value={form.group}
                  onChange={(e) => {
                    setForm((f) => ({ ...f, group: e.target.value as AccountGroup }))
                    setFormError(null)
                    saveState.clearError()
                  }}
                >
                  {GROUP_ORDER.map((group) => (
                    <option key={group} value={group}>
                      {GROUP_LABELS[group]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                Owner
                <select
                  className="field-input"
                  value={form.person_id}
                  onChange={(e) => setText('person_id')(e.target.value)}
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
                Parent account
                <select
                  className="field-input"
                  value={form.parent_account_id}
                  name="parent_account_id"
                  onChange={(e) => setText('parent_account_id')(e.target.value)}
                >
                  <option value="">— none —</option>
                  {parentOptions.map((account) => (
                    <option key={account.id} value={String(account.id)}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field form-field-wide accounts-check">
                <input
                  type="checkbox"
                  checked={form.is_component}
                  onChange={(e) => {
                    setForm((f) => ({ ...f, is_component: e.target.checked }))
                    setFormError(null)
                    saveState.clearError()
                  }}
                />
                Component of the parent
              </label>
            </div>
            <div className="form-inset-foot">
              <SaveButton type="submit" className="button button-primary" state={saveState} aria-disabled={busy}>
                {editingId !== null ? 'Save account' : 'Add account'}
              </SaveButton>
              {editingId !== null && (
                <button type="button" className="button" onClick={cancelEdit}>
                  Cancel
                </button>
              )}
              <FormInsetClose inset={inset} what="new account" />
              {formError ? <span role="alert" className="save-status save-status-error">{formError}</span> : <SaveStatus state={saveState} />}
            </div>
          </form>
        </>
      )}
    </section>
  )
}
```

**3e.** In `src/components/settings/settings.css`, replace

```css
.accounts-form {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.6rem 0.8rem;
  margin-bottom: 0.9rem;
}

.settings-card-form label,
.accounts-form label {
```

with

```css
.settings-card-form label {
```

The label stack's declarations are unchanged. Then replace

```css
/* The checkbox is the one control whose label reads left-to-right, in sentence case. */
.accounts-form label.accounts-check {
  flex-direction: row;
  align-items: center;
  gap: 0.4rem;
  text-transform: none;
  letter-spacing: 0;
  font-size: 0.78rem;
}
```

with

```css
/* The checkbox is the one field whose label reads left to right — the box, then its words — on a
   line of its own in the Accounts inset (.form-field-wide, 2026-12-08 manage tabs spec §3.4). The
   grammar's .form-field is already sentence case at 0.78rem; only the direction is this field's. */
.form-field.accounts-check {
  flex-direction: row;
  align-items: center;
  gap: 0.4rem;
}
```

Delete this block, including the blank line after it:

```css
@media (max-width: 900px) {
  .accounts-form {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

```

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run src/components/settings/AccountsCard.test.tsx src/components/settings/PortfolioAccountsCard.test.tsx src/components/settings/settingsCss.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS, every test in the three files.

- [ ] **Step 5: Types and lint**

```bash
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/settings/AccountsCard.tsx src/components/settings/AccountsCard.test.tsx src/components/settings/settingsCss.test.ts
```

Expected: no output from either.

- [ ] **Step 6: Commit**

```bash
git add src/components/settings/AccountsCard.tsx src/components/settings/AccountsCard.test.tsx src/components/settings/settings.css src/components/settings/settingsCss.test.ts
git commit -m "feat(settings): Accounts — rules line above the roster; + New account opens the form as an inset

The order note moves above the roster as its rules line. The five fields keep
their order in one grid, the component flag on a line of its own, so the
validation's selectors still hold. Slot, edit, empty-list, edit-save and
delete-focus behaviour match Spending categories. The page's form grid, its
900px step and its upper-case labels give way to the grammar.
Manage tabs redesign spec §3.4.

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 5: The guide's Settings → Household steps

**Files:**
- Modify: `src/guide/content/pages-planning.tsx` (lines 281, 292, 305, 307, 317, 330, 341)
- Modify: `src/guide/content/start.tsx` (line 143)
- Create: `src/guide/settingsGuide.test.ts`

The label fence (`guideContent.test.ts:162-171`) needs every `**…**` to exist in non-guide source:
- "+ New member", "+ New account" and "+ New category" exist as the T2–T4 slots' `label` props;
- "Portfolio accounts" is the card's heading;
- "Edit" and "Joint" are existing button and option texts.

Every step below is at most 160 characters; the longest is 140. The `page-settings` card keeps its 8 tasks.

- [ ] **Step 1: Write the failing test**

Create `src/guide/settingsGuide.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { GUIDE } from './content'
import type { GuideCard, GuideTask } from './types'

// The Settings → Household steps after the manage tabs redesign (2026-12-08 spec §5): the forms
// open on demand now, so each add starts at its "+ New …" slot, and an existing row's fields are
// reached through its Edit. guideContent.test.ts already fences every **label** against the UI
// source and caps each step at 160 characters; this pins the words.
const cards: GuideCard[] = GUIDE.flatMap((chapter) => chapter.cards)
const task = (id: string): GuideTask | undefined =>
  cards.flatMap((c) => [...c.tasks, ...(c.more ?? [])]).find((t) => t.id === id)
const steps = (id: string): string[] => {
  const found = task(id)
  expect(found, id).toBeDefined()
  return found?.steps ?? []
}

describe('the Settings → Household steps (2026-12-08 manage tabs spec §5)', () => {
  it('starts each add at its slot', () => {
    expect(steps('household-add-member')[0]).toBe(
      'Press **+ New member**, type the name under **Add a household member** and press **Add member**.',
    )
    expect(steps('setup-household')[0]).toBe(
      'Press **+ New member**, then add each person: type the name and press **Add member**.',
    )
    expect(steps('accounts-add')[0]).toBe(
      'Press **+ New account**, type the **Account name** and pick the **Group**: Cash, Pre-tax, Post-tax, Taxable, Equity, Other or Liabilities.',
    )
    expect(steps('categories-add')[0]).toBe(
      'Press **+ New category**, type the **Category name** and press **Add category** — it lands at the end of the list; drag its grip to move it.',
    )
  })

  it('reaches an account’s Owner and Parent through its Edit, or a new one through the slot', () => {
    expect(steps('accounts-owner')[0]).toBe(
      'Press **Edit** on the account (or **+ New account**), then pick a person in **Owner** to make it theirs, or **Joint** to leave it shared.',
    )
    expect(steps('accounts-parent-component')[0]).toBe(
      'On the component — its row’s **Edit**, or **+ New account** — pick the **Parent account** and tick **Component of the parent**.',
    )
  })

  it('sends the portfolio owner to its own card, not "one table down"', () => {
    expect(steps('accounts-owner')[2]).toBe(
      'Portfolio accounts have their own **Owner** column, in the **Portfolio accounts** card.',
    )
  })

  it('says where each kind is defined, now that the list under the table is gone', () => {
    expect(steps('categories-kind')[0]).toBe(
      'Pick **Living**, **Tax** or **Transfer** on the row — hover one for what it means; the card’s ⓘ lists all three.',
    )
  })
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run src/guide/settingsGuide.test.ts --minWorkers=1 --maxWorkers=1`

Expected: FAIL, 4 tests. Each reports today's copy, e.g. `expected 'Type the name under **Add a household member** and press **Add member**.' to be 'Press **+ New member**, …'`.

- [ ] **Step 3: Implement the copy**

In `src/guide/content/pages-planning.tsx`, make seven one-line replacements.

Line 281 (`household-add-member`):

```tsx
          'Type the name under **Add a household member** and press **Add member**.',
```

becomes

```tsx
          'Press **+ New member**, type the name under **Add a household member** and press **Add member**.',
```

Line 292 (`accounts-add`):

```tsx
          'Type the **Account name** and pick the **Group**: Cash, Pre-tax, Post-tax, Taxable, Equity, Other or Liabilities.',
```

becomes

```tsx
          'Press **+ New account**, type the **Account name** and pick the **Group**: Cash, Pre-tax, Post-tax, Taxable, Equity, Other or Liabilities.',
```

Line 305 (`accounts-owner` step 1):

```tsx
          'In **Owner**, pick a person to make the account theirs, or **Joint** to leave it shared.',
```

becomes

```tsx
          'Press **Edit** on the account (or **+ New account**), then pick a person in **Owner** to make it theirs, or **Joint** to leave it shared.',
```

Line 307 (`accounts-owner` step 3, the stale position):

```tsx
          'Portfolio accounts have their own **Owner** column, one table down.',
```

becomes

```tsx
          'Portfolio accounts have their own **Owner** column, in the **Portfolio accounts** card.',
```

Line 317 (`accounts-parent-component` step 1):

```tsx
          'On the component, pick the **Parent account** and tick **Component of the parent**.',
```

becomes

```tsx
          'On the component — its row’s **Edit**, or **+ New account** — pick the **Parent account** and tick **Component of the parent**.',
```

Line 330 (`categories-add` step 1):

```tsx
          'Type the **Category name** and press **Add category** — it lands at the end of the list; drag its grip to move it.',
```

becomes

```tsx
          'Press **+ New category**, type the **Category name** and press **Add category** — it lands at the end of the list; drag its grip to move it.',
```

Line 341 (`categories-kind` step 1):

```tsx
          'Pick **Living**, **Tax** or **Transfer** on the row.',
```

becomes

```tsx
          'Pick **Living**, **Tax** or **Transfer** on the row — hover one for what it means; the card’s ⓘ lists all three.',
```

In `src/guide/content/start.tsx`, line 143 (`setup-household` step 1):

```tsx
          'Press **Add member** for each person.',
```

becomes

```tsx
          'Press **+ New member**, then add each person: type the name and press **Add member**.',
```

No other line in either file changes. The following are other lanes' steps, or untouched by the dispatch:
- `setup-household` steps 2–3 (pinned by `filingGuide.test.ts:192-193`);
- `setup-accounts` and `setup-categories`;
- `household-marriage-date`;
- the Credit cards "Type the **Category name**." (`pages-tracking.tsx:632`).

- [ ] **Step 4: Run the guide's tests**

Run: `npx vitest run src/guide/settingsGuide.test.ts src/guide/guideContent.test.ts src/guide/filingGuide.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS, every test in all three files.
- If the label fence lists `+ New member`, `+ New account` or `+ New category` as missing, a T2–T4 slot's `label` is missing or misspelt. Fix the `label`, and never weaken the fence.

- [ ] **Step 5: Types and lint**

```bash
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/guide/content/pages-planning.tsx src/guide/content/start.tsx src/guide/settingsGuide.test.ts
```

Expected: no output from either.

- [ ] **Step 6: Commit**

```bash
git add src/guide/content/pages-planning.tsx src/guide/content/start.tsx src/guide/settingsGuide.test.ts
git commit -m "docs(guide): the Settings → Household steps start at their + New slots

Add member, add account, add category and the household setup step name the
slot first; the owner and parent steps say Edit or the slot; Portfolio accounts
are a card of their own, not one table down; the kind step says where each kind
is defined now. Manage tabs redesign spec §5.

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 6: Lane wrap-up (no commit)

- [ ] **Step 1: Every touched test file, once more, together**

Run: `npx vitest run src/components/settings/HouseholdCard.test.tsx src/components/settings/PortfolioAccountsCard.test.tsx src/components/settings/CategoriesCard.test.tsx src/components/settings/AccountsCard.test.tsx src/components/settings/settingsCss.test.ts src/pages/SettingsPage.test.tsx src/components/feedback/formInset.test.tsx src/components/formGrammar.test.ts src/guide/settingsGuide.test.ts src/guide/guideContent.test.ts src/guide/filingGuide.test.ts --minWorkers=1 --maxWorkers=1`

Expected: PASS, all eleven files.

- [ ] **Step 2: Types, lint, and a clean tree**

```bash
npx tsc -p tsconfig.app.json --noEmit
npx eslint src/components/settings src/guide/content/pages-planning.tsx src/guide/content/start.tsx src/guide/settingsGuide.test.ts
git status --short
git log --oneline -6
```

Expected:
- tsc and eslint print nothing;
- `git status --short` prints nothing;
- the log shows the five lane commits on top of the base.

Report to the controller:
- the five commit hashes;
- the new test counts: Household +4, Portfolio +1, Categories +8, Accounts +10, settings.css pins +5, guide +4;
- the 17 changed tests;
- anything this plan did not foresee.

---

## Layout risks

The controller checks these on production data at 1440, 1280 and 1024, in dark and light themes.

1. **The Household date row's widths.** The row is the label (10rem) + 0.75rem gap + "Save marriage date" (about 145 px).
   - It fits on one line in the span-4 card's content box at 1440 (about 332 px).
   - At 1280 (about 285 px) and 1024 (about 193 px), Save wraps under the box.
   - When "Unsaved changes" / "Saved ✓" appears it takes a line of its own (by design) and pushes the two help lines down by a line.
2. **The Household card still stretches.** It keeps the row height of the Portfolio card beside it (`SettingsPage.css` `.settings-page .card-grid { align-items: stretch }`). The date form no longer grows to fill it, so the card now ends in empty space under the date row, and more of it with the member inset closed.
   - The spec only asks that the date form stop stretching; the stretch itself is page layout.
   - The PageFrame skeleton height for this card (362) will be off until the controller re-measures it.
3. **Visual order and DOM order differ in the date row.** Save is drawn before the two help lines but is read and tabbed after them. The tab order (box → Save) matches what the eye sees. The visual move is small, but a screen-reader user hears the lines before reaching Save while a sighted user sees Save first.
4. **The Spending categories ⓘ grows to about 900 characters**: the original text, the order sentence, three definitions and the kind sentence.
   - In the 280 px bubble that is about 20 lines (about 340 px). InfoHint estimates 96 px for its flip decision.
   - Near the top or bottom of the viewport the bubble can open toward an edge and clip.
   - Check it scrolled to the top and to the bottom at 1024 × 768.
5. **Inset grid columns** come from `repeat(auto-fill, minmax(11rem, 1fr))`.
   - The span-12 Accounts inset holds about 5 columns at 1440: name, group, owner and parent on row 1 with one empty track, then the checkbox on its own row. It holds about 3–4 at 1024.
   - The Categories inset puts its one box in the first track (about 200 px) and leaves the rest of the row empty.
   - The removed 900px media query (2 columns) is replaced by auto-fill, which drops to 2 and then 1 column on its own.
6. **The edit reveal now scrolls down.** The form sits under a roster capped at 420 px, and `revealEditor` scrolls the page (`block: 'nearest'`) to the inset under it. On a long roster the edited row can leave the viewport; the inset's mode words name the row being edited.
7. **Three insets can be open at once** (Household, Categories, Accounts). Each Close shows the word "Close" but is named for its form: "Close the new member form", "Close the new category form" and "Close the new account form". A screen reader's list of buttons tells them apart, and the tests query each one by its full name.
8. **Kind buttons carry `title`s.** Hover shows a native tooltip, and screen readers may announce the definition as each button's description: 3 per row times every category row.
9. **The rules lines read smaller.** They switch from `.settings-note` (0.85rem) to `.drill-hint` (0.75rem), capped at 110ch.
   - The Categories, Accounts and Portfolio lines each run about 140–150 characters, so two lines in their cards: within the spec's "two at most".
   - Portfolio's line in the span-8 card may run to two lines at 1024.
10. **The member inset is one column** (`.household-add .form-fields`) so the 11rem track cannot overflow the span-4 card at 1024. The member box spans the inset's width at every size.
11. **The empty states.** An empty Categories or Accounts list draws the empty note (padding 1.5rem) and then the open inset (margin-top 0.6rem). No rules line shows, as today.
12. **Insets change the UI font.** The grammar draws the inset's words and pickers in the UI font, start-aligned (it outranks `.settings-page .field-input { text-align: left }`). Account and category names typed in the form no longer show in monospace. The Household date box follows (`.household-date .field-input`).
13. **The settings scroll boxes still have no bottom fade** (inventory fact 10). That is unchanged and not in this view's spec.
14. **After an edit's save the inset closes**, unless it was open for adding before the Edit.
    - Its "Saved ✓" renders inside the hidden form, so it is neither seen nor announced. The saved row's flash and focus on its Edit are the confirmation.
    - While the reload is on the wire, focus rests on the "+ New …" slot, so a screen reader announces the slot and then the row's Edit.

## Self-review against the spec

**Spec coverage**

- **§0 invariants.**
  - Every handler, payload, validation, id, `name`, label text, button name, list order and field order is unchanged. This is checked in each task's "What must not change" and pinned by:
    - T4's field-order and selector test;
    - the unchanged existing tests: payloads in `:306`, `:337`, `:358` and the Categories create/rename tests; ids and order in the reorder blocks.
  - Help text:
    - Categories: every sentence is reachable in the ⓘ, and the definitions also sit in the titles (T3 `:325`/`:750`).
    - Accounts and Portfolio: same words, moved (T4 `:1156`, T1).
    - Household's two lines: unchanged (`:181` + T2's date-row test).
  - Stale words corrected: "below" (T3/T4) and "one table down" (T5).
- **§1.1 order.** Card head (unchanged), rules line (T1, T3, T4), list (unchanged), `FormAddSlot` with its full `label` (T2, T3, T4), and the inset: head, fields, and a foot ending in `FormInsetClose` (T2–T4).
  - Household has no head: refinement 3, accepted by the coordinator.
  - "· draft kept" is pinned in T2, T3 and T4, and each Close is queried by its full name.
- **§1.2 `useFormInset`.**
  - The `formRef` is the existing one (Categories, Accounts) or a new one (Household's `memberFormRef`).
  - `editing`: Household `false`; the others `editingId !== null`.
  - There is no per-card hold. When an edit's save hides the inset with focus in it, the hook moves focus to the slot, and each card pins slot → row (refinement 1).
  - `empty` is `loaded && rows.length === 0` in all three, because the forms render only once loaded. While loading, the ghost shows and no form exists (`:765`, `:674`).
  - `initiallyOpen` is not used: Settings has no Apply mount.
  - The form never unmounts: the conditional sits before the slot and the form, which keep fixed positions in the fragment.
  - What shows it:
    - The slot uses its default reveal, whose first field is the Edit's own `'input'` focus target, so no `onOpen` (refinement 10, tested).
    - An Edit shows it in the same commit as the layout-effect reveal (existing `:128`/`:254` + new tests).
    - An empty list latches it open (T3/T4 empty tests, T2 empty household).
  - After an add the inset stays open (T2/T3/T4 "stays open").
  - After an edit ends it closes, or stays in add mode if it was open for adding (T3/T4 Escape tests, T4 "Edit begun with the add form open"). After an edit's save, focus goes slot → saved row's Edit, never `<body>` (T3/T4 edit-save focus tests).
  - Close is `FormInsetClose`: it renders only while closable (tested both ways) and is named for its form.
  - Escape in add mode is tested in all three.
  - The delete fallback is tested in Categories and Accounts:
    - while closed, with the neighbour gone, it goes to the slot;
    - when the list empties, it goes to the first field.
  - Deleting the row in edit: `cancelEdit` moves focus to that row before the edit's end commits. The reload commits a network round trip later, so the hook finds focus outside the form, leaves it alone, and today's neighbour fallback lands. No test covers this path today, and the plan adds none.
  - The hooks lint is handled by the destructure-with-rename.
- **§1.3 grouped fields.**
  - `.form-fields` / `.form-field` / `.form-field-wide` are used, in DOM order. One group per inset, so no fieldset and no legend (spec §1.3).
  - The page label rules that upper-cased these forms' labels are removed (`.accounts-form label` and `.category-form label`), and `settings-card-form` is dropped from both Household forms (T2–T4 + pins).
  - `.settings-page .field-input` was checked: the grammar outranks it inside an inset, and start equals left in LTR.
  - No page rule restyles the insets' controls.
- **§1.4 foot.** Today's SaveButton (same classes, quiet state, `aria-disabled={busy}`), Cancel, status and alert, plus `FormInsetClose`, all inside the `<form>`, so native Enter-to-submit holds. Close sits after Cancel and before the status text, so the buttons stay together. No `.form-actions`.
- **§1.5.** All three Settings rows are implemented. The Categories wording is the spec's, as the coordinator decided (refinement 6, Open questions item 1), and the pins move.
- **§1.6.** No Settings link or entry point opens a form today, so there is nothing to wire: links land on cards, "one click short". The guide names the slot (T5).
- **§2.** The grammar is used and unchanged.
- **§3.4.**
  - Household: T2. The date form no longer stretches: pinned, `flex: 1` gone.
  - Portfolio: T1. Categories: T3. Accounts: T4, with the validation selectors pinned.
  - The skeleton heights are not touched (Working rules) and are listed for the controller.
- **§4.**
  - TDD: every behaviour fails first, with each task's expected failures listed.
  - Tests that typed into the form open it first and assert `hidden === false` (`openForm`/`openMemberForm`).
  - The CSS pins of moved and removed rules are in `settingsCss.test.ts`.
  - Visual checks are left to the controller (Layout risks).
- **§5.** The steps gain the slot, and the fence finds the slots' `label` literals (T5 Step 4).

**Placeholder scan:** none. Every code step shows its code, every run shows its command and expected result, and no step says "similar to".

**Type and name consistency**
- Household: `memberFormRef`, `memberInset`, `memberShown`.
- Categories and Accounts: `inset`, `insetShown`, `slotRef`. The local `editor` inside `focusAfter` avoids shadowing the `form` state.
- Imports: `FormAddSlot` and `FormInsetClose` from `'../feedback/FormAddSlot'`, and `useFormInset` from `'../feedback/useFormInset'`.
- Categories: `ORDER_SENTENCE`, `KIND_SENTENCE`, `CATEGORIES_HINT`.
- Test helpers:
  - `memberBox`, `memberForm`, `memberSlot`, `openMemberForm` in Household;
  - `nameBox`, `categoryForm`, `slot`, `openForm` in Categories;
  - `nameBox`, `accountForm`, `slot`, `openForm` in Accounts.

  None clashes with an existing top-level name; the existing ones are `deferred`, `grip`, `press`, `rowIds`, `row`, `live`, `roster`, `headings`, `portfolioTable` and `household`.
- `deferred`, `row`, `act`, `waitFor` and `within` already exist in the files that use them. `expectInDocumentOrder` is imported in T3/T4 and was already imported in Household.

## Open questions

None remain open. The coordinator settled each one on 2026-12-08, and this plan now follows those decisions:

1. **The Spending categories rules line.** Use the spec's wording. Both original sentences stay word for word in the ⓘ, and their pins move there (T3, refinement 6).
2. **The edit-save hold.** Dropped. The hook moves focus to the slot when the inset hides with focus inside the form or on `<body>`. Each card has a test: focus goes to the slot, then to the saved row, and never to `<body>` (T3, T4, refinement 1).
3. **The label fence.** The slots' `label` literals: "+ New member", "+ New category" and "+ New account". The JSX comments are gone (refinement 8).
4. **No title row on the one-field member form.** Accepted (refinement 3).
5. **One group means no fieldset and no legend.** This is now in spec §1.3 (refinement 2).
6. **The two extra guide fixes.** Approved: `accounts-owner` step 3 drops "one table down", and `categories-kind` says where each kind is defined (T5).
7. **"Press".** Used throughout T5 (refinement 9).
8. **The other `start.tsx` setup steps.** Fine as planned. `setup-accounts` and `setup-categories` stay untouched, per the dispatch's scope.
9. **The stale probe.** Fine as planned. `tools/probes/motion-v/smoke.mjs:508-509` fills "Account name" without opening the inset, but it is already stale and outside the suite.
10. **Placeholder heights.** Noted: the controller re-measures them, and this plan changes none of them. They are:
    - `CategoriesCard.tsx:315` (695, pinned `CategoriesCard.test.tsx:768`);
    - `AccountsCard.tsx:513` (1114, pinned `AccountsCard.test.tsx:680`);
    - the 420 ghosts in HouseholdCard and PortfolioAccountsCard;
    - `SettingsPage.tsx:311-318` (362 / 637 / 1056, pinned `SettingsPage.test.tsx:392`).
11. **The Household card's stretch.** Noted: it stays (Layout risk 2).
