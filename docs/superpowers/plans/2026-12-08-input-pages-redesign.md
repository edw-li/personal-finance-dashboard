# Input pages redesign — implementation plan (2026-12-08)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Carry the Tax tables page's design language — titled sections, raised cards, a rules line above what it governs, a control band, an accent sub-card — to Taxes → Inputs and the Monthly update's Balances and Spending steps, through one shared form grammar in `panels.css`. Every stored value, every id, every accessible name and every figure stays exactly as it is.

**Spec:** `docs/superpowers/specs/2026-12-08-input-pages-redesign-design.md` (commit dd49d8c1). Read it before your task. Its §0 invariants bind every task: no change to storage or the API, to any order (server items, categories, accounts), to the Enter/Arrow walk or paste, to any element id, to drafts/preview/save, to accessible names (except where the spec says so), or to any figure.

**Architecture:** T1 moves the generic half of the Tax tables look into `panels.css` as `.form-*` classes and switches the Tax tables markup to carry them beside its own classes (pixel-identical). T2 rebuilds the Inputs form's render from a pure card model (`inputGroups.ts`) over the unchanged form model. T3 and T4 restyle the two Monthly update steps inside their existing single tables. T5 updates the guide's copy. T6 is the controller's own verification against read-only production data.

**Tech stack:** React 19 + TypeScript (strict, `noUnusedLocals`/`noUnusedParameters`), Vitest 3 + Testing Library on jsdom, plain CSS with design tokens, ESLint.

---

## Working rules (every task)

- **Worktree:** `C:\Users\edyli\personal-finance-dashboard\.worktrees\inputs-redesign`, branch `feat/inputs-redesign`. Run every command from there. Never `cd` to the main checkout.
- **Tests:** `npx vitest run <file> [<file>…] --minWorkers=1 --maxWorkers=2` (this machine's low-memory reaper kills wider runs). No dev server may be running while you run the suite.
- **Types and lint after each task:** `npx tsc -p tsconfig.app.json --noEmit` and `npx eslint <the files you touched>`. Both must be clean.
- **Shell paths (Git Bash):** prefix commands that take Windows paths with `MSYS_NO_PATHCONV=1` and use `C:/…` forward-slash paths, or use the PowerShell tool.
- **Fixtures:** invented figures and invented names only (the fixtures here use Alex and Sam). Never copy a real figure from anywhere.
- **Commits:** one per task, exactly the message given, ending with the trailer line `Co-Authored-By: Claude <noreply@anthropic.com>`. Never push. Never amend.
- **Comments:** the codebase writes dense "why" comments that cite the spec section. Keep that voice on what you add; do not strip existing comments you are not replacing.

## Deliberate refinements of the spec (decided by the controller; implement as written here)

1. **The liability cue row** (spec §3.1.5) is one cell spanning the name, reference and amount columns (`colSpan={3}`), plus an empty `td.entry-delta`. The cue's right edge then lands on the amount box's right edge at every width, with no hand-tuned padding. The spec's "one cell spanning the table" assumed a padding offset that box-sizing and auto table layout make fragile.
2. **The hidden hierarchy words carry a leading space** (`" component"`, `" derived"`). The spec says the accessible names keep the words — "401(k) pre-tax component". Without the visible pill, a browser can glue the words together ("pre-taxcomponent"). The space makes the spec's name exact in every engine.
3. **A single-entry card on a married year whose line has two boxes** keeps the person names over the boxes. It is drawn as a normal card: a plain-text title, the names in the head, and the line under the head. Only a server reorder can make such a card, but two unnamed boxes would be illegible data.
4. **`CardShape` gains `boxHead`**, the single-entry card's box-tall head, so the T6 calibration can weigh it separately.
5. **The guide's `season-inputs` routine** also loses its "badged derived" sentence (T5), because that badge goes away.
6. **The Budget column gives up its fixed width below 720px.** The spec keeps the column at narrow widths. Beside the 160px amount column, at 390 a fixed 120px track would leave the category names about 45px. Its width goes `auto`, so it is only as wide as its figures. T6 checks the result at 390.
7. **A card takes its total only when the server computes it** (T2 review). A line under a total's key that arrives editable keeps its place among the card's lines, in an "Other lines" card in the server's order, so the Enter walk (DOM order) and a positional paste (model order) can never disagree.

---

## File map

| File | Task | Responsibility |
|---|---|---|
| `src/components/panels.css` | T1 | + the form grammar (`.form-section` … `.button.form-add`), appended at the end |
| `src/components/formGrammar.test.ts` (new) | T1 | pins every grammar rule |
| `src/components/taxes/taxes.css` | T1, T2 | T1: drops the declarations the grammar now makes. T2: the Inputs card rules |
| `src/components/taxes/taxesCss.test.ts` | T1, T2 | pins move with their rules; T2 adds the Inputs card pins |
| `src/components/taxes/BracketsEditor.tsx` | T1 | grammar classes beside the page's own |
| `src/components/taxes/BracketsEditor.test.tsx` | T1 | the classes are on the markup |
| `src/components/taxes/StatusFiguresCard.tsx` | T1 | grammar classes; `tax-section` dropped |
| `src/components/taxes/StatusFiguresCard.test.tsx` | T1 | the sub-card classes |
| `src/components/taxes/inputGroups.ts` (new) | T2 | the card map, `cardsOf`, `shortLabel`, the weights |
| `src/components/taxes/inputGroups.test.ts` (new) | T2 | unit tests for the above |
| `src/testing/taxInputsFixtures.ts` (new) | T2 | `fullYearInputs()`: every server definition, invented values |
| `src/components/taxes/InputsForm.tsx` | T2 | renders sections → cards → rows |
| `src/components/taxes/InputsForm.test.tsx` | T2 | existing tests adjusted; a new "cards" describe |
| `src/components/monthly/useEntryHeaders.ts` | T3 | presses the Jump to button of the person on screen |
| `src/pages/MonthlyUpdatePage.tsx` | T3, T4 | Balances (T3), Spending (T4) |
| `src/pages/MonthlyUpdatePage.css` | T3, T4 | their rules |
| `src/pages/MonthlyUpdatePage.test.tsx` | T3, T4 | behaviour tests |
| `src/pages/monthlyUpdateCss.test.ts` | T3, T4 | CSS pins |
| `src/guide/content/pages-income.tsx`, `src/guide/content/routines.tsx` | T5 | copy |
| `src/guide/guideContent.test.ts` | T5 | copy pins |

Tasks are **sequential**: T1 and T2 share `taxes.css` and `taxesCss.test.ts`, and T3 and T4 share the Monthly update files.

---

## Task 1: The shared form grammar — and the Tax tables page drawn with it

**Files:**
- Modify: `src/components/panels.css` (append at the very end, after the closing `}` of the final `@supports (animation-timeline: scroll()) { … }` block)
- Create: `src/components/formGrammar.test.ts`
- Modify: `src/components/taxes/taxes.css`
- Modify: `src/components/taxes/taxesCss.test.ts`
- Modify: `src/components/taxes/BracketsEditor.tsx`
- Modify: `src/components/taxes/BracketsEditor.test.tsx`
- Modify: `src/components/taxes/StatusFiguresCard.tsx`
- Modify: `src/components/taxes/StatusFiguresCard.test.tsx`

**The invariant of this task:** the Tax tables page renders **pixel-identical**. Every value below is copied verbatim from the `taxes.css` rule it replaces, at the same specificity. The markup keeps every class it has; it only gains the shared one. The controller verifies it by screenshot diff in T6.

- [ ] **Step 1: Write the grammar pins (failing)**

Create `src/components/formGrammar.test.ts`:

```ts
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (surfaceGrammar.test.ts's idiom): a pin survives a re-indent
// and a comment moving, and fails only when a declaration actually changes. jsdom computes none of
// this — no layout, no :hover, no :focus-visible — so the rules themselves are what is pinned.
const PANELS = readFileSync(path.join(__dirname, 'panels.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

// The form grammar (2026-12-08 input pages redesign spec §1): the Tax tables redesign's look, made
// generic. Each value is the one taxes.css carried, so the Tax tables page renders pixel-identical.
describe('the form grammar (panels.css)', () => {
  it('draws a titled section, its rule running to the edge, over two stacks that become one below 900px of page', () => {
    expect(PANELS).toContain('.form-section { margin-top: 1.5rem; }')
    expect(PANELS).toContain(
      '.form-section-title { display: flex; align-items: center; gap: 0.75rem; margin: 0 0 0.75rem; font-size: 1rem; font-weight: 600; color: var(--text); }',
    )
    expect(PANELS).toContain(".form-section-title::after { content: ''; flex: 1; border-top: 1px solid var(--border); }")
    expect(PANELS).toContain('.form-columns { display: flex; align-items: flex-start; gap: 1rem; }')
    expect(PANELS).toContain('.form-column { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 1rem; }')
    expect(PANELS).toContain('@container page (max-width: 899px) { .form-columns { flex-direction: column; align-items: stretch; } }')
  })

  it('raises a card off its page, with its title and one muted line', () => {
    expect(PANELS).toContain(
      '.form-card { padding: 0.85rem 1rem 0.9rem; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-2); min-width: 0; }',
    )
    expect(PANELS).toContain('.form-card-title { margin: 0; font-size: 0.92rem; font-weight: 600; line-height: 1.4; color: var(--text); }')
    expect(PANELS).toContain('.form-card-note { margin: 0.15rem 0 0.55rem; font-size: 0.76rem; line-height: 1.4; color: var(--muted); }')
  })

  // The rules line sits on a .drill-hint, at the same specificity: it must come later in the sheet
  // for its margin to win on the element both classes are on.
  it('sets the rules line after .drill-hint, so its margin wins', () => {
    expect(PANELS).toContain('.form-rules { max-width: 110ch; margin: 0; }')
    expect(PANELS.indexOf('.form-rules {')).toBeGreaterThan(PANELS.indexOf('.drill-hint {'))
  })

  it('draws the control band, its label and its larger segmented control', () => {
    expect(PANELS).toContain(
      '.form-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 0.6rem 0.9rem; margin: 0.35rem 0 1rem; padding: 0.65rem 0.85rem; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-2); }',
    )
    expect(PANELS).toContain('.form-bar-head { display: inline-flex; align-items: center; gap: 0.3rem; }')
    expect(PANELS).toContain('.form-bar-label { font-size: 0.85rem; font-weight: 600; color: var(--text); }')
    expect(PANELS).toContain('.segmented.form-tabs { flex-wrap: wrap; margin-bottom: 0; background: var(--surface); }')
    expect(PANELS).toContain('.segmented.form-tabs button { padding: 0.45rem 0.95rem; font-size: 0.88rem; }')
    expect(PANELS).toContain('.segmented.form-tabs button:not(.active, [aria-current="location"]):hover { color: var(--text); }')
  })

  // The button paints itself (a group drawing this look passes animateIndicator={false}). Naming
  // `.segmented` in each selector outranks shell.css's and this sheet's `.segmented button` rules,
  // whatever order the sheets load in. A scroll-spy's aria-current="location" counts as pressed too.
  it('paints the pressed tab in the accent, in the accent’s own ink, and rings its focus in that ink', () => {
    expect(PANELS).toContain(
      '.segmented.form-tabs button.active, .segmented.form-tabs button[aria-current="location"] { background: var(--accent); color: var(--on-accent); }',
    )
    expect(PANELS).toContain(
      '.segmented.form-tabs button.active:focus-visible, .segmented.form-tabs button[aria-current="location"]:focus-visible { outline-color: var(--on-accent); outline-offset: -4px; }',
    )
    expect(PANELS).not.toMatch(/(^|[^.\w-])\.form-tabs/)
  })

  it('tints the sub-card with the accent, with a head row, a title and a pill', () => {
    expect(PANELS).toContain(
      '.form-subcard { margin: 0 0 1rem; padding: 0.85rem 1rem 0.9rem; border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--border)); border-radius: 10px; background: color-mix(in srgb, var(--accent) 4%, var(--surface-2)); }',
    )
    expect(PANELS).toContain(
      '.form-subcard-head { display: flex; align-items: center; flex-wrap: wrap; gap: 0.4rem 0.6rem; margin-bottom: 0.7rem; }',
    )
    expect(PANELS).toContain('.form-subcard-title { margin: 0; font-size: 0.92rem; font-weight: 600; color: var(--text); }')
    expect(PANELS).toContain(
      '.form-pill { padding: 0.05rem 0.55rem; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); font-size: 0.75rem; color: var(--muted); }',
    )
  })

  it('insets a panel on the page’s surface, and dashes the slot that adds one', () => {
    expect(PANELS).toContain(
      '.form-inset { padding: 0.6rem 0.75rem 0.7rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }',
    )
    expect(PANELS).toContain('.form-inset-title { margin: 0; font-size: 0.82rem; font-weight: 600; color: var(--text); }')
    expect(PANELS).toContain(
      '.button.form-add { padding: 0.35rem 0.75rem; border-style: dashed; background: transparent; color: var(--muted); font-size: 0.8rem; }',
    )
    expect(PANELS).toContain('.button.form-add:hover { border-color: var(--muted); color: var(--text); }')
  })
})
```

- [ ] **Step 2: Rewrite the Tax tables pins (failing)**

In `src/components/taxes/taxesCss.test.ts`:

(a) Replace the whole first `describe('Tax tables in two independent columns (taxes.css)', () => { … })` block — from that line through its closing `})` — with:

```ts
describe('Tax tables: the shared form grammar draws the frame (taxes.css)', () => {
  // The sections, stacks, cards, rules line, status bar, sub-card, inset panel and add slot moved to
  // panels.css (2026-12-08 input pages redesign spec §1; formGrammar.test.ts pins them there). The
  // markup carries both classes, and this sheet keeps only the page's own declarations.
  it('no longer draws what the form grammar draws', () => {
    for (const moved of [
      '.bracket-section {',
      '.bracket-section-title',
      '.bracket-columns',
      '.bracket-column {',
      '.bracket-group {',
      '.bracket-card-title',
      '.bracket-card-note',
      '.bracket-person-head',
      '.bracket-person-add',
      '.bracket-rules',
      '.bracket-status-row',
      '.bracket-status-head',
      '.bracket-status-label',
      '.segmented.bracket-status-tabs {',
      '.segmented.bracket-status-tabs button {',
      '.segmented.bracket-status-tabs button:not(.active):hover',
      '.segmented.bracket-status-tabs button.active',
      '.status-figures {',
      '.status-figures-head',
      '.status-figures-title',
      '.status-figures-for',
    ]) {
      expect(CSS, moved).not.toContain(moved)
    }
    // What stays the page's own: the person slot's grid, and a person's table stretching across it.
    expect(CSS).toContain('.bracket-person { display: grid; justify-items: start; gap: 0.35rem; }')
    expect(CSS).toContain('form.bracket-person { justify-items: stretch; }')
  })

  it('retires the row grid', () => {
    expect(CSS).not.toContain('.bracket-grid')
  })
})
```

(b) In `describe('the Tax tables cards (taxes.css)', …)`, delete the two tests `it('paints the pressed status tab in the accent, in the accent’s own ink', …)` and `it('rings the pressed tab’s keyboard focus in the ink, not the accent it sits on', …)`, and the comments directly above each. In their place, add:

```ts
  // The pressed tab's paint and its focus ring are the form grammar's now (formGrammar.test.ts). The
  // group still draws no sliding indicator, nothing here addresses the tabs without `.segmented`, and
  // a tab's mark keeps its own ink off the accent fill.
  it('keeps the tab’s mark its own, and the tabs addressed only through .segmented', () => {
    expect(CSS).not.toContain('.segmented-indicator')
    expect(CSS).not.toMatch(/(^|[^.\w-])\.bracket-status-tabs/)
    expect(CSS).toContain('.segmented.bracket-status-tabs button:not(.active) .bracket-tab-mark { color: var(--accent); }')
  })
```

Also update the describe's lead comment: change "what jsdom cannot compute — a focus-only reveal, the pressed tab's paint and the boxes' widths — is pinned here" to "what jsdom cannot compute — a focus-only reveal, the boxes' widths and a tab's mark — is pinned here".

- [ ] **Step 3: Add the markup tests (failing)**

In `src/components/taxes/BracketsEditor.test.tsx`, inside `describe('BracketsEditor — the 2026-12-08 redesign', …)`, add this test directly after `it('keeps every add button’s words, a + drawn beside them', …)`:

```tsx
  // The shared form grammar (2026-12-08 input pages redesign spec §1): every piece carries the
  // grammar's class beside its own, so panels.css draws it and the page's own selectors still hold.
  it('draws with the shared form grammar, beside its own classes', () => {
    render(<BracketsEditor brackets={bracketsFixture()} onSaved={vi.fn()} />)
    const both = (element: Element | null | undefined, shared: string, own: string) => {
      expect(element, own).toBeTruthy()
      expect(element?.classList.contains(shared), `${own} has ${shared}`).toBe(true)
      expect(element?.classList.contains(own), own).toBe(true)
    }
    const section = document.querySelector('.bracket-section')
    both(section, 'form-section', 'bracket-section')
    both(section?.querySelector(':scope > h3'), 'form-section-title', 'bracket-section-title')
    both(section?.querySelector(':scope > .bracket-columns'), 'form-columns', 'bracket-columns')
    const every = (own: string, shared: string) => {
      const found = Array.from(document.querySelectorAll(`.${own}`))
      expect(found.length, own).toBeGreaterThan(0)
      for (const element of found) expect(element.classList.contains(shared), `${own} has ${shared}`).toBe(true)
    }
    every('bracket-column', 'form-column')
    every('bracket-group', 'form-card')
    every('bracket-card-title', 'form-card-title')
    every('bracket-card-note', 'form-card-note')
    both(document.querySelector('.bracket-status-row'), 'form-bar', 'bracket-status-row')
    both(document.querySelector('.bracket-status-head'), 'form-bar-head', 'bracket-status-head')
    both(document.querySelector('.bracket-status-label'), 'form-bar-label', 'bracket-status-label')
    both(screen.getByRole('group', { name: 'Tables for status' }), 'form-tabs', 'bracket-status-tabs')
    const rules = document.querySelector('p.bracket-rules')
    both(rules, 'form-rules', 'bracket-rules')
    expect(rules?.classList.contains('drill-hint')).toBe(true)
    const offer = screen.getByRole('button', { name: 'Add a table for Alex — Disability' })
    both(offer, 'form-add', 'bracket-person-add')
    // A person's own table, once started, is the grammar's inset panel with its own small title.
    fireEvent.click(offer)
    const head = screen.getByRole('heading', { level: 5, name: 'Disability — Alex' })
    both(head, 'form-inset-title', 'bracket-person-head')
    both(head.closest('form'), 'form-inset', 'bracket-person')
  })
```

In `src/components/taxes/StatusFiguresCard.test.tsx`, extend `it('names its status beside the heading, outside it', …)` by adding these lines at the end of its body:

```ts
    // The form grammar's sub-card (2026-12-08 input pages redesign spec §1): its frame, head, title
    // and pill — and no `.tax-section`, whose margin would fight the sub-card's from a later sheet.
    const card = heading.closest('form') as HTMLElement
    expect(card.classList.contains('form-subcard')).toBe(true)
    expect(card.classList.contains('tax-section')).toBe(false)
    expect(heading.classList.contains('form-subcard-title')).toBe(true)
    expect(heading.parentElement?.classList.contains('form-subcard-head')).toBe(true)
    expect(heading.parentElement?.querySelector('.status-figures-for')?.classList.contains('form-pill')).toBe(true)
```

- [ ] **Step 4: Run the four test files to see them fail**

Run: `npx vitest run src/components/formGrammar.test.ts src/components/taxes/taxesCss.test.ts src/components/taxes/BracketsEditor.test.tsx src/components/taxes/StatusFiguresCard.test.tsx --minWorkers=1 --maxWorkers=2`

Expected: FAIL.
- `formGrammar.test.ts`: every test fails (no `.form-*` rule exists yet).
- `taxesCss.test.ts`: "no longer draws what the form grammar draws" fails (the rules are still there).
- `BracketsEditor.test.tsx`: "draws with the shared form grammar" fails.
- `StatusFiguresCard.test.tsx`: "names its status beside the heading" fails on `form-subcard`.
- Every other test passes.

- [ ] **Step 5: Append the grammar to panels.css**

Append to the very end of `src/components/panels.css` (after the last `}` in the file):

```css

/* ── The form grammar (2026-12-08 input pages redesign spec §1) ─────────────────────────────────
   The Tax tables redesign's look, made generic: a page with many inputs draws its sections, cards,
   rules line, control band, sub-card, inset panels and "add" slots with these classes, beside
   classes of its own. Every value is the one the Tax tables page carried in taxes.css, moved here
   verbatim — that page renders pixel-identical. At the end of the sheet on purpose: .form-rules
   sits on a .drill-hint, and must come after it to win its margin. */

/* A titled run of cards. The title carries a rule to the card's edge, so the eye reads the break
   between two kinds of thing before it reads a single card. */
.form-section {
  margin-top: 1.5rem;
}

.form-section-title {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin: 0 0 0.75rem;
  font-size: 1rem;
  font-weight: 600;
  color: var(--text);
}

.form-section-title::after {
  content: '';
  flex: 1;
  border-top: 1px solid var(--border);
}

/* Two independent stacks, the split chosen by the page from its cards' estimated heights — a
   contiguous split, so the first stack reads down and then the second, in order for the eye, the
   keyboard and a screen reader. Two stacks down to 900px of PAGE (the named container, so 1280 —
   ≈990px — keeps two and the dock gets one), then the stacks stack, still in order. */
.form-columns {
  display: flex;
  align-items: flex-start;
  gap: 1rem;
}

.form-column {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

@container page (max-width: 899px) {
  .form-columns {
    flex-direction: column;
    align-items: stretch;
  }
}

/* A card: raised off its page's surface, so each group of inputs is an object of its own rather
   than a run of rows that flows into the next — its title, and one muted line saying what it is. */
.form-card {
  padding: 0.85rem 1rem 0.9rem;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface-2);
  min-width: 0;
}

.form-card-title {
  margin: 0;
  font-size: 0.92rem;
  font-weight: 600;
  line-height: 1.4;
  color: var(--text);
}

.form-card-note {
  margin: 0.15rem 0 0.55rem;
  font-size: 0.76rem;
  line-height: 1.4;
  color: var(--muted);
}

/* The entry rules, just above what they govern. */
.form-rules {
  max-width: 110ch;
  margin: 0;
}

/* The control band: a label naming what the control is FOR, its hint beside it, then the control.
   .form-tabs is the band's larger .segmented, the pressed button in the accent, painted by the
   button itself at the tabs' own weight, so a press never shifts the others. Each rule names
   .segmented as well, so it outranks shell.css's and this sheet's `.segmented button` whatever order
   they load in. aria-current="location" is a scroll-spy's pressed button (the Monthly update's
   Jump to bar). */
.form-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.6rem 0.9rem;
  margin: 0.35rem 0 1rem;
  padding: 0.65rem 0.85rem;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface-2);
}

.form-bar-head {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
}

.form-bar-label {
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text);
}

.segmented.form-tabs {
  flex-wrap: wrap;
  margin-bottom: 0;
  background: var(--surface);
}

.segmented.form-tabs button {
  padding: 0.45rem 0.95rem;
  font-size: 0.88rem;
}

.segmented.form-tabs button:not(.active, [aria-current="location"]):hover {
  color: var(--text);
}

/* The pressed tab in the accent, its ink --on-accent (the primary button's pair: 6.0:1 dark, 5.1:1
   light). */
.segmented.form-tabs button.active,
.segmented.form-tabs button[aria-current="location"] {
  background: var(--accent);
  color: var(--on-accent);
}

/* Its focus ring. shell.css rings a segmented button in the accent, 2px inside its edge, and that
   ring vanishes on the accent fill (1:1). So the pressed tab is ringed in its own ink, inset so a
   band of accent frames it (6.0:1 dark, 5.1:1 light). */
.segmented.form-tabs button.active:focus-visible,
.segmented.form-tabs button[aria-current="location"]:focus-visible {
  outline-color: var(--on-accent);
  outline-offset: -4px;
}

/* A sub-card: the accent in its border, so it reads as the page's own figures rather than one more
   card. Its head row holds its title and a pill naming what the figures are for. */
.form-subcard {
  margin: 0 0 1rem;
  padding: 0.85rem 1rem 0.9rem;
  border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent) 4%, var(--surface-2));
}

.form-subcard-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem 0.6rem;
  margin-bottom: 0.7rem;
}

.form-subcard-title {
  margin: 0;
  font-size: 0.92rem;
  font-weight: 600;
  color: var(--text);
}

.form-pill {
  padding: 0.05rem 0.55rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  font-size: 0.75rem;
  color: var(--muted);
}

/* An inset panel inside a card, on the page's own surface (one person's own table, say), and its
   small title. */
.form-inset {
  padding: 0.6rem 0.75rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
}

.form-inset-title {
  margin: 0;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text);
}

/* The offer to add something, drawn as a dashed slot to fill. Two classes, so it outranks .button
   and .button:hover whatever order the sheets load in. */
.button.form-add {
  padding: 0.35rem 0.75rem;
  border-style: dashed;
  background: transparent;
  color: var(--muted);
  font-size: 0.8rem;
}

.button.form-add:hover {
  border-color: var(--muted);
  color: var(--text);
}
```

- [ ] **Step 6: Drop the moved declarations from taxes.css**

In `src/components/taxes/taxes.css`, make these six changes. Comments are stripped before the pins read the file, but stale comments must not survive either.

(a) **Sections, stacks, cards.** Replace everything from the comment line `/* The two sections, each a titled run of table cards. The title carries a rule to the card's` through the closing `}` of the `.bracket-card-note { … }` rule. That range covers `.bracket-section`, `.bracket-section-title`, `.bracket-section-title::after`, the `.bracket-columns` comment and rule, `.bracket-column`, the `@container page (max-width: 899px) { .bracket-columns … }` block, the `.bracket-group` comment and rule, `.bracket-card-title`, and the `.bracket-card-note` comment and rule. Replace it with:

```css
/* The two sections, their titles, the two independent stacks and the cards themselves are the
   shared form grammar since 2026-12-08 (panels.css .form-section, .form-columns, .form-card — input
   pages redesign spec §1): the markup carries both classes, and this sheet keeps what is the Tax
   tables page's own. The split between the stacks is BracketsEditor's (bracketColumns.ts), a stack
   each per section (2026-09-25 polish spec §3.5, TPC-12d), so a short card never leaves a ragged gap
   beside a tall one. Each card is a form plus its optional per-person strip, so a strip stays under
   the table it qualifies. */
```

Keep `/* Compact rows (spec §2.8): …` and everything after it.

(b) **A person's table.** Replace

```css
/* A person's own table (stored, or a draft): an inset panel, the table across it. */
form.bracket-person {
  justify-items: stretch;
  padding: 0.6rem 0.75rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
}
```

with

```css
/* A person's own table (stored, or a draft): the form grammar's inset panel (panels.css .form-inset),
   the table across it. */
form.bracket-person {
  justify-items: stretch;
}
```

(c) **The person head and the add slot.** Delete the `.bracket-person-head { … }` rule, the comment `/* The offer to start a person's table: a dashed "add" shape, so it reads as a slot to fill. */`, the `.bracket-person .bracket-person-add { … }` rule and the `.bracket-person .bracket-person-add:hover { … }` rule. Keep `.bracket-person-strip > .drill-hint { … }`.

(d) **The rules line.** Delete `/* The entry rules, just above the tables they govern (spec §2.6). */` and the `.bracket-rules { … }` rule after it.

(e) **The status bar.** Replace everything from the comment line `/* The status bar (2026-12-08 redesign spec §2.2): first under the card's title, on a raised band` through the closing `}` of `.segmented.bracket-status-tabs button.active:focus-visible { … }` with:

```css
/* The status bar (2026-12-08 redesign spec §2.2) is the form grammar's band since the input pages
   redesign (panels.css .form-bar, .form-bar-head, .form-bar-label, .segmented.form-tabs — the pressed
   status in the accent, its focus rung in its own ink). What is the page's own: a tab's mark. */
```

That range covers `.bracket-status-row`, `.bracket-status-head`, `.bracket-status-label`, `.segmented.bracket-status-tabs`, `… button`, `… button:not(.active):hover`, the pressed tab's comment and rule, and the focus ring's comment and rule. Keep `/* A tab's mark: …` and the four `.bracket-tab-mark` rules after it.

(f) **The figures sub-card.** Replace everything from the comment line `/* The status' deductions & credits (spec §2.5): a sub-card over the tables, the accent in its` through the closing `}` of `.status-figures-for { … }` with:

```css
/* The status' deductions & credits (spec §2.5): the form grammar's sub-card (panels.css
   .form-subcard, .form-subcard-head, .form-subcard-title, .form-pill), over the tables. */
```

Keep `/* The three side by side: …` and the `.status-figures-grid …` rules and `.status-figures .bracket-actions` after it.

- [ ] **Step 7: Put the grammar classes on the Tax tables markup**

In `src/components/taxes/BracketsEditor.tsx`, make exactly these replacements (each `old` string occurs once unless stated):

| Old | New |
|---|---|
| `// The 1rem between two tables in a column (taxes.css .bracket-column): the split charges each column` | `// The 1rem between two tables in a column (panels.css .form-column): the split charges each column` |
| `<div key="first" className="bracket-column">` | `<div key="first" className="form-column bracket-column">` |
| `<div key="second" className="bracket-column">` | `<div key="second" className="form-column bracket-column">` |
| `className="button bracket-person-add"` | `className="button form-add bracket-person-add"` |
| `className="bracket-person"` on the `<BracketForm` (the one directly after `key={`${activeStatus}:${person.id}`}`) — **not** the `<div key={person.id} className="bracket-person" data-bracket-key={key}>` offer slot | `className="form-inset bracket-person"` |
| `<h5 className="bracket-person-head">{title}</h5>` | `<h5 className="form-inset-title bracket-person-head">{title}</h5>` |
| `<div key={name} className="bracket-group">` (occurs twice: `tableCard` and `extraCard`) — replace both | `<div key={name} className="form-card bracket-group">` |
| `<h4 className="bracket-card-title">` (twice) — replace both | `<h4 className="form-card-title bracket-card-title">` |
| `<p className="bracket-card-note">` (twice) — replace both | `<p className="form-card-note bracket-card-note">` |
| `<div className="bracket-status-row">` | `<div className="form-bar bracket-status-row">` |
| `<span className="bracket-status-head">` | `<span className="form-bar-head bracket-status-head">` |
| `<span className="bracket-status-label">Tables for status</span>` | `<span className="form-bar-label bracket-status-label">Tables for status</span>` |
| `className="bracket-status-tabs"` (the SegmentedGroup's; keep its `animateIndicator={false}`) | `className="form-tabs bracket-status-tabs"` |
| `<p className="drill-hint bracket-rules">` | `<p className="drill-hint form-rules bracket-rules">` |
| `<div key={section.id} className="bracket-section">` | `<div key={section.id} className="form-section bracket-section">` |
| `<h3 className="bracket-section-title">{section.title}</h3>` | `<h3 className="form-section-title bracket-section-title">{section.title}</h3>` |
| `<div className="bracket-columns">` | `<div className="form-columns bracket-columns">` |

Leave the offer slot `<div key={person.id} className="bracket-person" data-bracket-key={key}>` as it is: it is a grid slot, not an inset panel. Leave `document.querySelector<HTMLElement>('.bracket-status-tabs button[aria-pressed="true"]')` as it is.

In `src/components/taxes/StatusFiguresCard.tsx`:

| Old | New |
|---|---|
| `className="tax-section status-figures"` | `className="form-subcard status-figures"` |
| `<div className="status-figures-head">` | `<div className="form-subcard-head status-figures-head">` |
| `<h3 className="status-figures-title">` | `<h3 className="form-subcard-title status-figures-title">` |
| `<span className="status-figures-for">{label}</span>` | `<span className="form-pill status-figures-for">{label}</span>` |

Also extend the comment above that `className`. After "…and read as part of neither." add: "The form grammar's sub-card since the input pages redesign. `tax-section` went: its margin, from a later sheet, would override the sub-card's."

- [ ] **Step 8: Run the four files again**

Run: `npx vitest run src/components/formGrammar.test.ts src/components/taxes/taxesCss.test.ts src/components/taxes/BracketsEditor.test.tsx src/components/taxes/StatusFiguresCard.test.tsx --minWorkers=1 --maxWorkers=2`

Expected: PASS, all four files.

- [ ] **Step 9: The neighbours that read panels.css or the Tax tables**

Run: `npx vitest run src/components/surfaceGrammar.test.ts src/components/motionCss.test.ts src/components/tileRowFence.test.ts src/theme/motion.test.ts src/pages/TaxesPage.test.tsx src/components/taxes --minWorkers=1 --maxWorkers=2`

Expected: PASS. If a fence test objects to a new panels.css rule, read what it guards and fix the rule — never weaken the fence.

- [ ] **Step 10: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit` and `npx eslint src/components/formGrammar.test.ts src/components/taxes/BracketsEditor.tsx src/components/taxes/BracketsEditor.test.tsx src/components/taxes/StatusFiguresCard.tsx src/components/taxes/StatusFiguresCard.test.tsx src/components/taxes/taxesCss.test.ts`

Expected: no output from either.

- [ ] **Step 11: Commit**

```bash
git add src/components/panels.css src/components/formGrammar.test.ts src/components/taxes/taxes.css src/components/taxes/taxesCss.test.ts src/components/taxes/BracketsEditor.tsx src/components/taxes/BracketsEditor.test.tsx src/components/taxes/StatusFiguresCard.tsx src/components/taxes/StatusFiguresCard.test.tsx
git commit -m "feat(form-grammar): the shared form grammar in panels.css — the Tax tables page draws with it, pixel for pixel

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 2: Taxes → Inputs as grouped cards

**Files:**
- Create: `src/components/taxes/inputGroups.ts`
- Create: `src/components/taxes/inputGroups.test.ts`
- Create: `src/testing/taxInputsFixtures.ts`
- Modify: `src/components/taxes/InputsForm.tsx`
- Modify: `src/components/taxes/InputsForm.test.tsx`
- Modify: `src/components/taxes/taxes.css`
- Modify: `src/components/taxes/taxesCss.test.ts`

**Read first:** spec §2 in full, and `InputsForm.tsx` top to bottom. This task changes only how the model is DRAWN. These stay byte-for-byte: `modelOf`'s cells and their order, `valuesOf`, `figuresOf`, `bodyOf`, `previewBodyOf`, the diff, drafts, the preview effect, `submit`, `handlePaste`, the flash, `onDirtyChange`, every `tax-input-*` id, `data-entry-scope`, `data-entry-primary`, and the save bar.

- [ ] **Step 1: Create the full-year fixture**

Create `src/testing/taxInputsFixtures.ts`:

```ts
import type { TaxInputItemOut, TaxInputsOut, TaxPersonOut } from '../types/api'

/** One server definition (backend/app/tax_keys.py): what the payload stamps on every item. */
interface Definition {
  key: string
  label: string
  section: 'ordinary_income' | 'deductions' | 'capital_gains'
  sort: number
  derived?: boolean
  perPerson?: boolean
  unit?: 'count' | 'percent'
  formula?: string
}

/**
 * Every tax input the server defines, as of 2026-12-08: the labels, sort orders and flags are
 * copied verbatim from backend/app/tax_keys.py (TAX_INPUT_DEFINITIONS, PER_PERSON_KEYS,
 * TAX_INPUT_UNITS, FORMULA_CAPTIONS), so a test over this fixture sees the form a real year
 * renders. Test-only, and never reached from the app bundle.
 */
export const TAX_INPUT_DEFINITIONS: readonly Definition[] = [
  { key: 'annual_salary', label: 'Annual Salary', section: 'ordinary_income', sort: 10, perPerson: true },
  { key: 'gross_paycheck', label: 'Gross Paycheck', section: 'ordinary_income', sort: 20, derived: true, perPerson: true, formula: 'Annual Salary ÷ 24' },
  {
    key: 'pay_periods',
    label: 'Pay periods (semi-monthly periods in the whole year — 24 for a full year, including those still to come)',
    section: 'ordinary_income',
    sort: 30,
    perPerson: true,
    unit: 'count',
  },
  { key: 'latest_w2_income', label: 'Latest W2 Income', section: 'ordinary_income', sort: 40, derived: true, perPerson: true, formula: 'Pay periods × Gross Paycheck' },
  {
    key: 'other_w2_income',
    label: 'Other W2 Income',
    section: 'ordinary_income',
    sort: 50,
    derived: true,
    perPerson: true,
    formula: 'RSUs sold + Bonuses + Salary checkpoint + ESPP sale component + Employer HSA + Other',
  },
  { key: 'w2_stock_rsus_sold', label: 'W2: Stock/RSUs Sold', section: 'ordinary_income', sort: 60, perPerson: true },
  { key: 'w2_bonuses', label: 'W2: Bonuses', section: 'ordinary_income', sort: 70, perPerson: true },
  { key: 'w2_salary_checkpoint', label: 'W2: Salary Checkpoint', section: 'ordinary_income', sort: 80, perPerson: true },
  { key: 'w2_espp_sale_component', label: 'W2: ESPP Sale Component', section: 'ordinary_income', sort: 90, perPerson: true },
  { key: 'w2_employer_hsa', label: 'W2: Employer HSA Contribution', section: 'ordinary_income', sort: 100, perPerson: true },
  { key: 'w2_other', label: 'W2: Other', section: 'ordinary_income', sort: 110, perPerson: true },
  { key: 'w2_fed_withholding', label: 'W2: Federal Withholding', section: 'ordinary_income', sort: 112, perPerson: true },
  { key: 'w2_state_withholding', label: 'W2: State Withholding', section: 'ordinary_income', sort: 114, perPerson: true },
  { key: 'w2_bonus_withholding', label: 'W-2: bonus withholding (actual, optional)', section: 'ordinary_income', sort: 116, perPerson: true },
  {
    key: 'stcg_total',
    label: 'Short Term Capital Gain/Loss',
    section: 'ordinary_income',
    sort: 120,
    derived: true,
    formula: 'Standard + ESPP short-term, netted against a long-term loss',
  },
  { key: 'stcg_standard', label: 'STCG: Standard Gain/Loss', section: 'ordinary_income', sort: 130 },
  { key: 'stcg_espp_component', label: 'STCG: ESPP Sale Component', section: 'ordinary_income', sort: 140 },
  { key: 'unqualified_dividends', label: 'Unqualified Dividends', section: 'ordinary_income', sort: 150, derived: true, formula: 'US Treasuries ETF + Other dividends' },
  { key: 'unq_div_us_treasuries_etf', label: 'Unq Div: US Treasuries ETF', section: 'ordinary_income', sort: 160 },
  { key: 'unq_div_state_exempt_pct', label: 'Treasury-fund dividends — state-exempt share (%)', section: 'ordinary_income', sort: 170, unit: 'percent' },
  { key: 'unq_div_other', label: 'Unq Div: Other Dividends', section: 'ordinary_income', sort: 180 },
  { key: 'interest_total', label: 'Interest', section: 'ordinary_income', sort: 190, derived: true, formula: 'Standard + US Treasuries' },
  { key: 'interest_standard', label: 'Interest: Standard', section: 'ordinary_income', sort: 200 },
  { key: 'interest_us_treasuries', label: 'Interest: US Treasuries', section: 'ordinary_income', sort: 210 },
  { key: 'other_income_1099', label: 'Other Income (e.g. 1099 MISC)', section: 'ordinary_income', sort: 220 },
  { key: 'trad_401k_contributions', label: 'Traditional 401k Contributions', section: 'deductions', sort: 10, perPerson: true },
  { key: 'hsa_contributions', label: 'HSA Contributions', section: 'deductions', sort: 20, perPerson: true },
  { key: 'hsa_contributions_employer', label: 'HSA Contributions (Employer)', section: 'deductions', sort: 30, perPerson: true },
  { key: 'capital_loss_deductions', label: 'Capital Loss Deductions', section: 'deductions', sort: 40 },
  { key: 'other_pretax_deductions', label: 'Other Pre-tax Deductions', section: 'deductions', sort: 50, derived: true, perPerson: true, formula: 'Dental + Vision' },
  { key: 'pretax_dental', label: 'Pre-tax: Dental', section: 'deductions', sort: 60, perPerson: true },
  { key: 'pretax_vision', label: 'Pre-tax: Vision', section: 'deductions', sort: 70, perPerson: true },
  {
    key: 'itemized_deduction',
    label: 'Itemized Deduction',
    section: 'deductions',
    sort: 90,
    derived: true,
    formula: 'SALT (capped) + Donations + Vehicle registration + Other',
  },
  { key: 'itemized_salt', label: 'Itemized: SALT Amount', section: 'deductions', sort: 100 },
  { key: 'itemized_donations', label: 'Itemized: Donations/Tithes', section: 'deductions', sort: 110 },
  { key: 'itemized_vehicle_reg', label: 'Itemized: Vehicle Registration Fees', section: 'deductions', sort: 120 },
  { key: 'itemized_sec199a_div', label: 'Sec 199A QBI deduction (20% of qualified REIT/PTP dividends)', section: 'deductions', sort: 130 },
  { key: 'itemized_other', label: 'Itemized: Other Items', section: 'deductions', sort: 140 },
  { key: 'ltcg_total', label: 'Long Term Capital Gain/Loss', section: 'capital_gains', sort: 10, derived: true, formula: 'Brokerage + ESPP long-term' },
  { key: 'ltcg_brokerage', label: 'LTCG: Brokerage Gain/Loss', section: 'capital_gains', sort: 20 },
  { key: 'ltcg_espp_component', label: 'LTCG: ESPP Sale Component', section: 'capital_gains', sort: 30 },
  { key: 'qualified_dividends', label: 'Qualified Dividends', section: 'capital_gains', sort: 40 },
  { key: 'other_capital_gains', label: 'Other Capital Gains', section: 'capital_gains', sort: 50 },
]

const SECTIONS = ['ordinary_income', 'deductions', 'capital_gains'] as const

/**
 * A whole year's `GET /taxes/{year}/inputs`, in the server's order, with INVENTED values: the
 * definition at position i holds (i + 1) × 100 (so Other W2 Income, the fifth, is $500.00), a
 * count 24 and a percent 50%. Two or more people make a married year: each per-person definition
 * then comes once per person, adjacent and primary first, as the server sends it. With one person,
 * a per-person item carries that person and a household item carries null.
 */
export function fullYearInputs(people: TaxPersonOut[] = [{ id: 1, name: 'Alex' }]): TaxInputsOut {
  const split = people.length >= 2
  const item = (definition: Definition, index: number, personId: number | null): TaxInputItemOut => ({
    key: definition.key,
    label: definition.label,
    sort_order: definition.sort,
    is_derived: definition.derived === true,
    unit: definition.unit ?? 'money',
    is_per_person: definition.perPerson === true,
    person_id: personId,
    value:
      definition.unit === 'count' ? '24.0000'
      : definition.unit === 'percent' ? '0.5000'
      : `${(index + 1) * 100}.0000`,
    suggested: null,
    suggestion_source: null,
    formula: definition.formula ?? null,
  })
  return {
    year: 2025,
    filing_status: split ? 'married_joint' : 'single',
    people,
    sections: SECTIONS.map((section) => ({
      section,
      items: TAX_INPUT_DEFINITIONS.flatMap((definition, index) => {
        if (definition.section !== section) return []
        if (definition.perPerson === true && split) return people.map((person) => item(definition, index, person.id))
        return [item(definition, index, definition.perPerson === true ? (people[0]?.id ?? null) : null)]
      }),
    })),
    married_at_year_end: split,
  }
}
```

- [ ] **Step 2: Write the card model's tests (failing)**

Create `src/components/taxes/inputGroups.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { fullYearInputs } from '../../testing/taxInputsFixtures'
import { CARD_DEFS, cardShape, cardWeight, cardsOf, shortLabel, type Card, type CardRow } from './inputGroups'

// The rows a section hands cardsOf: one per key, in the server's order. InputsForm groups a
// per-person key's items into one row before the cards are built, exactly as this does.
function rowsOf(section: string, inputs = fullYearInputs()): CardRow[] {
  const items = inputs.sections.find((candidate) => candidate.section === section)?.items ?? []
  const seen = new Set<string>()
  return items.flatMap((item) => {
    if (seen.has(item.key)) return []
    seen.add(item.key)
    return [{ key: item.key, label: item.label, computed: item.is_derived, formula: item.formula }]
  })
}

const entry = (key: string, label = key): CardRow => ({ key, label, computed: false, formula: null })

describe('shortLabel (2026-12-08 input pages redesign spec §2.4)', () => {
  it.each<[string, string, string, string | null]>([
    ['w2_bonuses', 'W2: Bonuses', 'Bonuses', null],
    ['w2_bonus_withholding', 'W-2: bonus withholding (actual, optional)', 'Bonus withholding', 'Actual, optional'],
    [
      'pay_periods',
      'Pay periods (semi-monthly periods in the whole year — 24 for a full year, including those still to come)',
      'Pay periods',
      'Semi-monthly periods in the whole year — 24 for a full year, including those still to come',
    ],
    ['other_income_1099', 'Other Income (e.g. 1099 MISC)', 'Other Income', 'E.g. 1099 MISC'],
    // A parenthetical with no space in it is part of the name, not an aside.
    ['hsa_contributions_employer', 'HSA Contributions (Employer)', 'HSA Contributions (Employer)', null],
    ['unq_div_state_exempt_pct', 'Treasury-fund dividends — state-exempt share (%)', 'Treasury-fund dividends — state-exempt share (%)', null],
    ['stcg_standard', 'STCG: Standard Gain/Loss', 'Standard Gain/Loss', null],
    ['ltcg_brokerage', 'LTCG: Brokerage Gain/Loss', 'Brokerage Gain/Loss', null],
    ['unq_div_other', 'Unq Div: Other Dividends', 'Other Dividends', null],
    ['interest_standard', 'Interest: Standard', 'Standard', null],
    ['pretax_dental', 'Pre-tax: Dental', 'Dental', null],
    ['itemized_salt', 'Itemized: SALT Amount', 'SALT Amount', null],
    ['annual_salary', 'Annual Salary', 'Annual Salary', null],
  ])('%s — "%s" shows as "%s"', (key, label, text, note) => {
    expect(shortLabel(key, label)).toEqual({ text, note })
  })

  it('strips one prefix, never two', () => {
    expect(shortLabel('odd_key', 'W2: Interest: Odd').text).toBe('Interest: Odd')
  })

  // The card would otherwise suggest the QBI line is a term of the itemized sum; the engine adds it to
  // the federal deduction on its own (fed_deduction = deduction_amount + itemized_sec199a_div).
  it('gives the QBI line the one note its server label cannot', () => {
    expect(shortLabel('itemized_sec199a_div', 'Sec 199A QBI deduction (20% of qualified REIT/PTP dividends)')).toEqual({
      text: 'Sec 199A QBI deduction',
      note: '20% of qualified REIT/PTP dividends — added to the federal deduction on its own, not part of the itemized total',
    })
  })
})

describe('cardsOf — the cards, in the server’s order (spec §2.2)', () => {
  it('maps every key a year sends, each section’s cards in the map’s order', () => {
    for (const section of ['ordinary_income', 'deductions', 'capital_gains']) {
      expect(cardsOf(rowsOf(section)).map((card) => card.key), section).toEqual(
        CARD_DEFS.filter((definition) => definition.section === section).map((definition) => definition.id),
      )
    }
  })

  it('titles and notes the Ordinary income cards as the spec’s table does', () => {
    expect(cardsOf(rowsOf('ordinary_income')).map((card) => [card.kind, card.title, card.note])).toEqual([
      ['titled', 'Salary', 'Base pay for the whole year — the paycheck lines below it are computed from it.'],
      ['totalled', 'Other W2 Income', 'RSUs sold + Bonuses + Salary checkpoint + ESPP sale component + Employer HSA + Other'],
      ['titled', 'W-2 withholding', 'Read by Will I owe? only — the tax itself never uses them.'],
      ['totalled', 'Short Term Capital Gain/Loss', 'Standard + ESPP short-term, netted against a long-term loss'],
      ['totalled', 'Unqualified Dividends', 'US Treasuries ETF + Other dividends'],
      ['totalled', 'Interest', 'Standard + US Treasuries'],
      ['single', null, 'E.g. 1099 MISC'],
    ])
  })

  it('titles the Deductions and Capital gains cards', () => {
    expect(cardsOf(rowsOf('deductions')).map((card) => [card.kind, card.title, card.note])).toEqual([
      ['titled', 'Retirement & HSA', 'Pre-tax payroll contributions for the whole year.'],
      ['single', null, null],
      ['totalled', 'Other Pre-tax Deductions', 'Dental + Vision'],
      ['totalled', 'Itemized Deduction', 'SALT (capped) + Donations + Vehicle registration + Other'],
    ])
    expect(cardsOf(rowsOf('capital_gains')).map((card) => [card.kind, card.title, card.note])).toEqual([
      ['totalled', 'Long Term Capital Gain/Loss', 'Brokerage + ESPP long-term'],
      ['titled', 'Qualified dividends & other gains', null],
    ])
  })

  it('moves a total to its card’s foot, and leaves an in-place computed line where it is', () => {
    const [salary, otherW2] = cardsOf(rowsOf('ordinary_income'))
    expect(otherW2.total?.key).toBe('other_w2_income')
    expect(otherW2.rows.map((row) => row.key)).toEqual([
      'w2_stock_rsus_sold', 'w2_bonuses', 'w2_salary_checkpoint', 'w2_espp_sale_component', 'w2_employer_hsa', 'w2_other',
    ])
    expect(salary.total).toBeNull()
    expect(salary.rows.map((row) => row.key)).toEqual(['annual_salary', 'gross_paycheck', 'pay_periods', 'latest_w2_income'])
  })

  it('puts a key the map does not know in an "Other lines" card, where the server put it', () => {
    const rows = rowsOf('capital_gains')
    rows.splice(3, 0, entry('imported_gain', 'Imported gain'))
    const cards = cardsOf(rows)
    expect(cards.map((card) => card.key)).toEqual(['ltcg', 'other', 'qualified'])
    expect(cards[1]).toMatchObject({ id: 'other', kind: 'other', title: 'Other lines', note: null, total: null })
    expect(cards[1].rows.map((row) => row.key)).toEqual(['imported_gain'])
  })

  it('never reorders a key the server moved: its card splits around it', () => {
    const rows = rowsOf('ordinary_income')
    const [moved] = rows.splice(rows.findIndex((row) => row.key === 'w2_bonuses'), 1)
    rows.push(moved)
    const cards = cardsOf(rows)
    expect(cards.at(-1)).toMatchObject({ key: 'other_w2-2', id: 'other_w2', kind: 'single', title: null })
    // The boxes, card by card, are exactly the server's entry order.
    const entries = (list: readonly CardRow[]) => list.filter((row) => !row.computed).map((row) => row.key)
    expect(entries(cards.flatMap((card) => card.rows))).toEqual(entries(rows))
  })

  it('reads a run without its total by what it has left', () => {
    const cards = cardsOf(rowsOf('ordinary_income').filter((row) => row.key !== 'interest_total'))
    expect(cards.find((card) => card.id === 'interest')).toMatchObject({ kind: 'other', title: 'Other lines', total: null })
    expect(cardsOf([entry('w2_bonuses', 'W2: Bonuses')])[0]).toMatchObject({ key: 'other_w2', kind: 'single', title: null, note: null })
  })
})

describe('the cards’ weights (spec §2.6)', () => {
  it('reads a card’s shape from what it shows', () => {
    const cards = cardsOf(rowsOf('ordinary_income'))
    expect(cardShape(cards[0])).toEqual({ note: true, boxHead: false, entries: 2, computed: 2, rowNotes: 3, total: false })
    expect(cardShape(cards[1])).toEqual({ note: true, boxHead: false, entries: 6, computed: 0, rowNotes: 0, total: true })
    // A single-entry card's line is its head: no line under it, the box in the head.
    expect(cardShape(cards[6])).toEqual({ note: true, boxHead: true, entries: 0, computed: 0, rowNotes: 0, total: false })
  })

  it('weighs a card heavier for every part it adds', () => {
    const card = (rows: CardRow[], extra: Partial<Card<CardRow>> = {}): Card<CardRow> => ({
      key: 'x', id: 'x', kind: 'titled', title: 'X', note: null, rows, total: null, ...extra,
    })
    const plain = cardWeight(card([entry('a')]))
    expect(cardWeight(card([entry('a'), entry('b')]))).toBeGreaterThan(plain)
    expect(cardWeight(card([entry('a')], { note: 'What it holds' }))).toBeGreaterThan(plain)
    expect(cardWeight(card([entry('a', 'A (with an aside)')]))).toBeGreaterThan(plain)
    expect(cardWeight(card([entry('a'), { key: 'c', label: 'C', computed: true, formula: 'A + B' }]))).toBeGreaterThan(
      cardWeight(card([entry('a'), { key: 'c', label: 'C', computed: true, formula: null }])),
    )
    expect(
      cardWeight(card([entry('a')], { kind: 'totalled', total: { key: 't', label: 'T', computed: true, formula: 'A' } })),
    ).toBeGreaterThan(plain)
  })
})
```

- [ ] **Step 3: Run it to see it fail**

Run: `npx vitest run src/components/taxes/inputGroups.test.ts --minWorkers=1 --maxWorkers=2`

Expected: FAIL. The file cannot import `./inputGroups` (the module does not exist).

- [ ] **Step 4: Write the card model**

Create `src/components/taxes/inputGroups.ts`:

```ts
/**
 * Taxes → Inputs as cards (2026-12-08 input pages redesign spec §2.2): which card each tax key
 * belongs to, the label a line SHOWS, and each card's estimated height for the two-stack split.
 * Presentation only — the form model (InputsForm's modelOf) is untouched. The cards are built by
 * walking a section's rows in the SERVER's order, so the boxes on screen always read in the model's
 * order: the Enter walk and a positional paste agree with what the eye sees.
 */

/** What a card needs of a line: the form's Row satisfies it. */
export interface CardRow {
  key: string
  label: string
  computed: boolean
  formula: string | null
}

/** One entry of the map. A totalled card names its total; a titled card names its title. */
export interface CardDef {
  id: string
  /** The server section the card lives in — a check the tests make, never a placement rule. */
  section: string
  title?: string
  note?: string
  /** The derived key whose figure closes the card (spec §2.3's Total row). */
  total?: string
  keys: readonly string[]
}

/**
 * The map (spec §2.2's table), in the server's own order. A key's card never moves it: a key whose
 * server section or order differs from this map's renders where the server put it, and splits its
 * card around it (cardsOf).
 */
export const CARD_DEFS: readonly CardDef[] = [
  {
    id: 'salary',
    section: 'ordinary_income',
    title: 'Salary',
    note: 'Base pay for the whole year — the paycheck lines below it are computed from it.',
    keys: ['annual_salary', 'gross_paycheck', 'pay_periods', 'latest_w2_income'],
  },
  {
    id: 'other_w2',
    section: 'ordinary_income',
    total: 'other_w2_income',
    keys: [
      'other_w2_income', 'w2_stock_rsus_sold', 'w2_bonuses', 'w2_salary_checkpoint',
      'w2_espp_sale_component', 'w2_employer_hsa', 'w2_other',
    ],
  },
  {
    id: 'withholding',
    section: 'ordinary_income',
    title: 'W-2 withholding',
    note: 'Read by Will I owe? only — the tax itself never uses them.',
    keys: ['w2_fed_withholding', 'w2_state_withholding', 'w2_bonus_withholding'],
  },
  { id: 'stcg', section: 'ordinary_income', total: 'stcg_total', keys: ['stcg_total', 'stcg_standard', 'stcg_espp_component'] },
  {
    id: 'unqualified_dividends',
    section: 'ordinary_income',
    total: 'unqualified_dividends',
    keys: ['unqualified_dividends', 'unq_div_us_treasuries_etf', 'unq_div_state_exempt_pct', 'unq_div_other'],
  },
  { id: 'interest', section: 'ordinary_income', total: 'interest_total', keys: ['interest_total', 'interest_standard', 'interest_us_treasuries'] },
  { id: 'other_income', section: 'ordinary_income', keys: ['other_income_1099'] },
  {
    id: 'retirement',
    section: 'deductions',
    title: 'Retirement & HSA',
    note: 'Pre-tax payroll contributions for the whole year.',
    keys: ['trad_401k_contributions', 'hsa_contributions', 'hsa_contributions_employer'],
  },
  { id: 'capital_loss', section: 'deductions', keys: ['capital_loss_deductions'] },
  {
    id: 'other_pretax',
    section: 'deductions',
    total: 'other_pretax_deductions',
    keys: ['other_pretax_deductions', 'pretax_dental', 'pretax_vision'],
  },
  {
    id: 'itemized',
    section: 'deductions',
    total: 'itemized_deduction',
    keys: [
      'itemized_deduction', 'itemized_salt', 'itemized_donations', 'itemized_vehicle_reg',
      'itemized_sec199a_div', 'itemized_other',
    ],
  },
  { id: 'ltcg', section: 'capital_gains', total: 'ltcg_total', keys: ['ltcg_total', 'ltcg_brokerage', 'ltcg_espp_component'] },
  { id: 'qualified', section: 'capital_gains', title: 'Qualified dividends & other gains', keys: ['qualified_dividends', 'other_capital_gains'] },
]

const DEF_OF = new Map<string, CardDef>(CARD_DEFS.flatMap((def) => def.keys.map((key) => [key, def] as const)))

/**
 * One card as drawn (spec §2.3):
 * - `totalled`: headed by a derived key's label and formula, its figure on a Total row at the foot;
 * - `titled`: the map's title and note;
 * - `single`: one entry line that heads the card itself (title null — the line's label is the title);
 * - `other`: "Other lines" — keys the map does not know, or a known run with neither its title nor
 *   its total (only a server reorder makes one).
 */
export interface Card<R extends CardRow> {
  /** Unique within the section: the def's id, then `${id}-2`, `${id}-3`… for later runs of it. */
  key: string
  /** The def's id, or 'other' for keys the map does not know. */
  id: string
  kind: 'totalled' | 'titled' | 'single' | 'other'
  title: string | null
  note: string | null
  /** The lines under the head, in the server's order — a totalled card's total is not among them. */
  rows: R[]
  total: R | null
}

/**
 * A section's rows as cards. A row joins the card its key maps to, and a NEW card starts whenever
 * the mapped card changes — so nothing is ever reordered, and a key the server moved splits its card
 * around it rather than being pulled back into it.
 */
export function cardsOf<R extends CardRow>(rows: readonly R[]): Card<R>[] {
  const runs: { def: CardDef | null; rows: R[] }[] = []
  for (const row of rows) {
    const def = DEF_OF.get(row.key) ?? null
    const last = runs.at(-1)
    if (last !== undefined && last.def === def) last.rows.push(row)
    else runs.push({ def, rows: [row] })
  }
  const seen = new Map<string, number>()
  return runs.map(({ def, rows: run }): Card<R> => {
    const id = def?.id ?? 'other'
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    const key = n === 1 ? id : `${id}-${n}`
    const totalKey = def?.total
    const total = totalKey === undefined ? undefined : run.find((row) => row.key === totalKey)
    if (total !== undefined) {
      return { key, id, kind: 'totalled', title: total.label, note: total.formula, rows: run.filter((row) => row !== total), total }
    }
    if (def?.title !== undefined) {
      return { key, id, kind: 'titled', title: def.title, note: def.note ?? null, rows: run, total: null }
    }
    if (def !== null && run.length === 1 && !run[0].computed) {
      return { key, id, kind: 'single', title: null, note: shortLabel(run[0].key, run[0].label).note, rows: run, total: null }
    }
    return { key, id, kind: 'other', title: 'Other lines', note: null, rows: run, total: null }
  })
}

// The prefixes a card's title already says (spec §2.4): one is stripped, never two.
const PREFIXES = ['W2: ', 'W-2: ', 'STCG: ', 'LTCG: ', 'Unq Div: ', 'Interest: ', 'Pre-tax: ', 'Itemized: ']

// A trailing parenthetical with a space in it is an aside ("(actual, optional)"); without one it is
// part of the name ("(Employer)", "(%)").
const TRAILING_NOTE = /^(.*\S)\s*\(([^()]*\s[^()]*)\)$/

// The one note the server label cannot give: grouped under Itemized Deduction, the QBI line would
// read as a term of its sum, and the engine adds it to the federal deduction on its own
// (fed_deduction = deduction_amount + itemized_sec199a_div).
const NOTE_OVERRIDES: Readonly<Partial<Record<string, string>>> = {
  itemized_sec199a_div:
    '20% of qualified REIT/PTP dividends — added to the federal deduction on its own, not part of the itemized total',
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * What a line SHOWS (spec §2.4). The server label stays the source, and stays every box's accessible
 * name: this is only the visible text — one prefix stripped, a spaced trailing parenthetical moved to
 * the note, the first letter upper-cased.
 */
export function shortLabel(key: string, label: string): { text: string; note: string | null } {
  const prefix = PREFIXES.find((candidate) => label.startsWith(candidate))
  const stripped = prefix === undefined ? label : label.slice(prefix.length)
  const parts = TRAILING_NOTE.exec(stripped)
  return {
    text: capitalized(parts === null ? stripped : parts[1]),
    note: NOTE_OVERRIDES[key] ?? (parts === null ? null : capitalized(parts[2])),
  }
}

// A card's parts, in pixels at the comfortable density at 1440 — INITIAL estimates. The controller
// calibrates them in Edge on a read-only copy of the production data (spec §2.6, as bracketColumns.ts
// was), and rewrites this comment with what was measured. A card's padding and title line; its note;
// the extra height of a head that holds a box; an entry row; an in-place computed row; a row's second
// line; the Total row with its divider. An estimate, not a measurement: it only has to choose the
// split the measured heights would.
const CARD = 62
const NOTE = 22
const HEAD_BOX = 14
const ROW = 38
const COMPUTED = 38
const ROW_NOTE = 18
const TOTAL = 48

/** The 1rem between two cards in a stack (panels.css .form-column): each stack is charged its own. */
export const CARD_GAP = 16

/** What a card shows, counted — the inputs of its weight. */
export interface CardShape {
  note: boolean
  /** A single-entry card's head holds its box, so the head is box-tall. */
  boxHead: boolean
  entries: number
  computed: number
  rowNotes: number
  total: boolean
}

export function cardShape(card: Card<CardRow>): CardShape {
  // A single-entry card's line IS its head: no line is drawn under it.
  const lines = card.kind === 'single' ? [] : card.rows
  return {
    note: card.note !== null,
    boxHead: card.kind === 'single',
    entries: lines.filter((row) => !row.computed).length,
    computed: lines.filter((row) => row.computed).length,
    rowNotes: lines.filter((row) => (row.computed ? row.formula !== null : shortLabel(row.key, row.label).note !== null)).length,
    total: card.total !== null,
  }
}

/** A card's estimated height (spec §2.6): what balancedSplit weighs. Fixed per year — it never moves while typing. */
export function cardWeight(card: Card<CardRow>): number {
  const shape = cardShape(card)
  return (
    CARD +
    (shape.note ? NOTE : 0) +
    (shape.boxHead ? HEAD_BOX : 0) +
    ROW * shape.entries +
    COMPUTED * shape.computed +
    ROW_NOTE * shape.rowNotes +
    (shape.total ? TOTAL : 0)
  )
}
```

**Note on the multi-cell 'single' card.** A per-person line on a married year has two boxes. If such a line ever forms a `single` card (only after a server reorder), InputsForm draws it as a normal card (refinement 3). Its weight is then slightly under-estimated. That is acceptable: the weight only chooses a split.

- [ ] **Step 5: Run the card tests**

Run: `npx vitest run src/components/taxes/inputGroups.test.ts --minWorkers=1 --maxWorkers=2`

Expected: PASS.

- [ ] **Step 6: Adjust the existing InputsForm tests (failing)**

In `src/components/taxes/InputsForm.test.tsx`:

(a) Add imports after `import { expectInDocumentOrder } from '../../testing/domOrder'`:

```ts
import { fullYearInputs } from '../../testing/taxInputsFixtures'
import { balancedSplit } from './bracketColumns'
import { CARD_DEFS, CARD_GAP, cardWeight, cardsOf } from './inputGroups'
```

(If `expectInDocumentOrder` turns out to be unused after your edits, leave it — it is used today.)

(b) In `it('renders a derived row as a read-only figure with its formula and no chip', …)`:
- Replace the comment `// The formula is the row's whole explanation, so it rides both the third track and the tooltip - the cell says where its number came from and where to go to change it.` (two lines) with `// The formula is the row's whole explanation, so it rides both the line under its name and the tooltip - the cell says where its number came from and where to go to change it.`
- Replace
  ```ts
      // The badge stays: it is what names the row's kind in the label track.
      expect(screen.getByText('derived')).toBeTruthy()
  ```
  with
  ```ts
      // No badge (2026-12-08 input pages redesign spec §2.3): the boxless figure and the formula
      // under its name say what kind of line it is.
      expect(screen.queryByText('derived')).toBeNull()
  ```

(c) In `it('renders a single-status year with one box per key and the ids it always had', …)`, replace

```ts
    expect(container.querySelector('.tax-input-grid.is-split')).toBeNull()
    expect(container.querySelector('.tax-input-head')).toBeNull()
    expect(container.querySelector('.field-input.tax-input-wide')).toBeNull()
    // Still a real <label htmlFor>, not an aria-label: one box means one control to point at.
    expect(field('Annual Salary').labels?.[0]?.tagName).toBe('LABEL')
```

with

```ts
    expect(container.querySelector('.tax-card.is-split')).toBeNull()
    expect(container.querySelector('.tax-input-person')).toBeNull()
    expect(container.querySelector('.field-input.tax-input-wide')).toBeNull()
    // Still a real <label htmlFor>: one box means one control to point at. The box's own aria-label
    // is the full server label, so the shortened visible text never becomes its name (spec §2.4).
    expect(field('Annual Salary').labels?.[0]?.tagName).toBe('LABEL')
    expect(field('Annual Salary').getAttribute('aria-label')).toBe('Annual Salary')
```

(d) In `it('splits the per-person keys into named columns on a married year', …)`, replace

```ts
    // Headers only over the sections that HAVE per-person lines: capital gains is purely
    // household here, so it keeps its single full-width column and no names.
    expect(container.querySelectorAll('.tax-input-head')).toHaveLength(2)
```

with

```ts
    // Names over each card that HAS per-person lines (Salary, Retirement & HSA); the purely
    // household card says "Household" over its wide box instead (2026-12-08 spec §2.3).
    expect(container.querySelectorAll('.tax-card-head .tax-input-person:not(.tax-input-household)')).toHaveLength(4)
    expect(container.querySelectorAll('.tax-card-head .tax-input-household')).toHaveLength(1)
```

(e) In `it('points the Deductions section at the year’s own status tab in Tax tables', …)`, replace `const section = line.closest('.tax-section') as HTMLElement` with `const section = line.closest('.form-section') as HTMLElement`.

(f) Add this new describe block at the end of the file:

```tsx
describe('InputsForm — cards (2026-12-08 input pages redesign spec §2)', () => {
  const cardKeys = () => Array.from(document.querySelectorAll<HTMLElement>('[data-tax-card]')).map((card) => card.dataset.taxCard)
  const card = (key: string) => document.querySelector<HTMLElement>(`[data-tax-card="${key}"]`) as HTMLElement
  const married = () => fullYearInputs([{ id: 1, name: 'Alex' }, { id: 4, name: 'Sam' }])

  it('draws one card per group, in the server’s order, under a titled section each', () => {
    render(<InputsForm inputs={fullYearInputs()} onSaved={vi.fn()} />)
    expect(cardKeys()).toEqual(CARD_DEFS.map((def) => def.id))
    expect(Array.from(document.querySelectorAll('.tax-card .form-card-title')).map((title) => title.textContent)).toEqual([
      'Salary', 'Other W2 Income', 'W-2 withholding', 'Short Term Capital Gain/Loss', 'Unqualified Dividends', 'Interest',
      'Other Income', 'Retirement & HSA', 'Capital Loss Deductions', 'Other Pre-tax Deductions', 'Itemized Deduction',
      'Long Term Capital Gain/Loss', 'Qualified dividends & other gains',
    ])
    expect(Array.from(document.querySelectorAll('.form-section > h3.form-section-title')).map((title) => title.textContent)).toEqual([
      'Ordinary income', 'Deductions', 'Capital gains',
    ])
    // The rules line sits above the cards it governs, in the grammar's dress.
    expect(screen.getByText(/^Stored values feed the engine/).className).toBe('drill-hint form-rules')
  })

  it('keeps the boxes in the server’s order, so Enter and a pasted column walk what the eye reads', () => {
    const inputs = fullYearInputs()
    render(<InputsForm inputs={inputs} onSaved={vi.fn()} />)
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input[data-entry-cell]')).map((box) => box.id)
    const entries = inputs.sections.flatMap((section) =>
      section.items.filter((item) => !item.is_derived).map((item) => `tax-input-${item.key}`),
    )
    expect(boxes).toEqual(entries)
  })

  it('heads a totalled card with its formula and closes it with the total', () => {
    render(<InputsForm inputs={fullYearInputs()} onSaved={vi.fn()} />)
    const otherW2 = card('other_w2')
    const formula = 'RSUs sold + Bonuses + Salary checkpoint + ESPP sale component + Employer HSA + Other'
    expect(within(otherW2).getByText(formula).className).toBe('form-card-note')
    const total = otherW2.lastElementChild as HTMLElement
    expect(total.className).toBe('tax-input-row tax-total-row')
    expect(within(total).getByText('Total')).toBeTruthy()
    // The same <output> as before — same id, name and title — moved from the top of the block to the foot.
    const figure = within(total).getByLabelText('Other W2 Income (computed)')
    expect(figure.id).toBe('tax-input-other_w2_income')
    expect(figure.textContent).toBe('$500.00')
    expect(figure.getAttribute('title')).toBe(`${formula} — edit the components`)
  })

  it('leaves Salary’s computed lines in place, each with its formula under its name', () => {
    render(<InputsForm inputs={fullYearInputs()} onSaved={vi.fn()} />)
    const salary = card('salary')
    const rows = Array.from(salary.querySelectorAll(':scope > .tax-input-row'))
    expect(rows.map((row) => row.querySelector('.tax-input-label')?.textContent)).toEqual([
      'Annual Salary', 'Gross Paycheck', 'Pay periods', 'Latest W2 Income',
    ])
    expect(rows[1].querySelector('.tax-input-note')?.textContent).toBe('Annual Salary ÷ 24')
    expect(rows[1].querySelector('output')?.id).toBe('tax-input-gross_paycheck')
    expect(rows[2].querySelector('.tax-input-note')?.textContent).toBe(
      'Semi-monthly periods in the whole year — 24 for a full year, including those still to come',
    )
    expect(salary.querySelector('.tax-total-row')).toBeNull()
    expect(within(salary).getByText('Base pay for the whole year — the paycheck lines below it are computed from it.').className).toBe(
      'form-card-note',
    )
    expect(screen.queryByText('derived')).toBeNull()
  })

  it('heads a single-entry card with the line itself', () => {
    render(<InputsForm inputs={fullYearInputs()} onSaved={vi.fn()} />)
    const other = card('other_income')
    const head = other.querySelector(':scope > .tax-card-head') as HTMLElement
    // Still a .tax-input-row: revealEditor and the #tax-input-… deep link's flash find the line by it.
    expect(head.classList.contains('tax-input-row')).toBe(true)
    const label = head.querySelector('h4.form-card-title > label') as HTMLLabelElement
    expect(label.textContent).toBe('Other Income')
    expect(label.htmlFor).toBe('tax-input-other_income_1099')
    expect(within(head).getByText('E.g. 1099 MISC').className).toBe('form-card-note')
    expect(field('Other Income (e.g. 1099 MISC)').closest('.tax-card-head')).toBe(head)
    expect(other.querySelectorAll('.tax-input-row')).toHaveLength(1)
  })

  it('shows short labels and keeps every box’s accessible name the server’s', () => {
    render(<InputsForm inputs={fullYearInputs()} onSaved={vi.fn()} />)
    const bonuses = screen.getByRole('textbox', { name: 'W2: Bonuses' }) as HTMLInputElement
    const label = bonuses.labels?.[0] as HTMLLabelElement
    expect(label.textContent).toBe('Bonuses')
    expect(label.getAttribute('title')).toBe('W2: Bonuses')
    const note = (labelText: string) => field(labelText).closest('.tax-input-row')?.querySelector('.tax-input-note')?.textContent
    expect(note('W-2: bonus withholding (actual, optional)')).toBe('Actual, optional')
    expect(note('Sec 199A QBI deduction (20% of qualified REIT/PTP dividends)')).toBe(
      '20% of qualified REIT/PTP dividends — added to the federal deduction on its own, not part of the itemized total',
    )
  })

  it('heads a married year’s cards with the people, or with Household', () => {
    render(<InputsForm inputs={married()} onSaved={vi.fn()} />)
    const otherW2 = card('other_w2')
    expect(otherW2.classList.contains('is-split')).toBe(true)
    expect(
      Array.from(otherW2.querySelectorAll('.tax-card-head .tax-input-person')).map((name) => [name.textContent, name.getAttribute('aria-hidden')]),
    ).toEqual([['Alex', 'true'], ['Sam', 'true']])
    expect(document.getElementById('tax-input-w2_bonuses:4')).not.toBeNull()
    const total = otherW2.querySelector('.tax-total-row') as HTMLElement
    expect(within(total).getByLabelText('Other W2 Income — Sam (computed)').id).toBe('tax-input-other_w2_income:4')
    const interest = card('interest')
    const household = interest.querySelector('.tax-card-head .tax-input-household') as HTMLElement
    expect(household.textContent).toBe('Household')
    expect(household.getAttribute('aria-hidden')).toBe('true')
    // A household total on a married year spans both person tracks.
    expect(within(interest).getByLabelText('Interest (computed)').className).toBe('tax-computed tax-input-wide')
  })

  it('keeps the people over a per-person line that heads a card alone on a married year', () => {
    const inputs = married()
    const ordinary = inputs.sections[0].items
    inputs.sections[0].items = [
      ...ordinary.filter((item) => item.key !== 'w2_bonuses'),
      ...ordinary.filter((item) => item.key === 'w2_bonuses'),
    ]
    render(<InputsForm inputs={inputs} onSaved={vi.fn()} />)
    const lone = card('other_w2-2')
    expect(lone.querySelector('.form-card-title')?.textContent).toBe('Bonuses')
    expect(Array.from(lone.querySelectorAll('.tax-card-head .tax-input-person')).map((name) => name.textContent)).toEqual(['Alex', 'Sam'])
    expect(within(lone).getByLabelText('W2: Bonuses — Alex')).toBeTruthy()
    expect(within(lone).getByLabelText('W2: Bonuses — Sam')).toBeTruthy()
  })

  it('puts an offered suggestion on a line of its own under its row, and draws nothing where none is offered', () => {
    const inputs = fullYearInputs()
    inputs.sections[0].items[0].suggested = '210000.0000' // annual_salary: stored 100, offered 210,000
    render(<InputsForm inputs={inputs} onSaved={vi.fn()} />)
    const row = field('Annual Salary').closest('.tax-input-row') as HTMLElement
    const chip = row.lastElementChild as HTMLElement
    expect(chip.className).toBe('tax-suggestion')
    expect(within(chip).getByRole('button', { name: 'Apply suggestion for Annual Salary' })).toBeTruthy()
    expect(document.querySelectorAll('.tax-suggestion')).toHaveLength(1)
  })

  it('splits each section into two contiguous stacks, balanced on the cards’ weights', () => {
    const inputs = fullYearInputs()
    render(<InputsForm inputs={inputs} onSaved={vi.fn()} />)
    const sections = Array.from(document.querySelectorAll('.form-section'))
    expect(sections).toHaveLength(3)
    sections.forEach((section, index) => {
      const seen = new Set<string>()
      const rows = inputs.sections[index].items.flatMap((item) => {
        if (seen.has(item.key)) return []
        seen.add(item.key)
        return [{ key: item.key, label: item.label, computed: item.is_derived, formula: item.formula }]
      })
      const cards = cardsOf(rows)
      const at = balancedSplit(cards.map(cardWeight), CARD_GAP)
      const stacks = Array.from(section.querySelectorAll(':scope > .form-columns > .form-column')).map((column) =>
        Array.from(column.querySelectorAll<HTMLElement>(':scope > [data-tax-card]')).map((element) => element.dataset.taxCard),
      )
      expect(stacks).toEqual([
        cards.slice(0, at).map((each) => each.key),
        ...(at < cards.length ? [cards.slice(at).map((each) => each.key)] : []),
      ])
    })
    // Ordinary income's seven cards fill two stacks.
    expect(sections[0].querySelectorAll(':scope > .form-columns > .form-column')).toHaveLength(2)
  })
})
```

- [ ] **Step 7: Run the InputsForm tests to see them fail**

Run: `npx vitest run src/components/taxes/InputsForm.test.tsx --minWorkers=1 --maxWorkers=2`

Expected: FAIL. The derived-row test fails (the badge is still there). The single-year, married-year and Deductions-pointer tests fail on the new classes. Every test in "InputsForm — cards" fails. The rest pass.

- [ ] **Step 8: Rebuild InputsForm's render**

In `src/components/taxes/InputsForm.tsx`:

(a) **Imports.** After `import SuggestionChip from './SuggestionChip'` add:

```ts
import { balancedSplit } from './bracketColumns'
import { CARD_GAP, cardWeight, cardsOf, shortLabel, type Card } from './inputGroups'
```

(b) **`Row` and `Section`.** Replace

```ts
  formula: string | null
  cells: Cell[]
}

interface Section {
  name: string
  /** A person header is drawn only where it has per-person lines to head. */
  headed: boolean
  rows: Row[]
}
```

with

```ts
  formula: string | null
  /** The definition is stored per PERSON (the payload's `is_per_person`): a card holding such a line is
   *  headed by the people's names on a married year (2026-12-08 input pages redesign spec §2.3). */
  perPerson: boolean
  cells: Cell[]
}

interface Section {
  name: string
  rows: Row[]
}
```

(c) **`rowsOf`.** In the row literal, after `formula: item.formula,` add `perPerson: item.is_per_person,`.

(d) **`modelOf`.** Replace

```ts
  const sections = inputs.sections.map((section) => ({
    name: section.section,
    headed: split && section.items.some((item) => item.is_per_person),
    rows: rowsOf(section, names, split),
  }))
```

with

```ts
  const sections = inputs.sections.map((section) => ({
    name: section.section,
    rows: rowsOf(section, names, split),
  }))
```

(e) **Render helpers.** Insert the following directly before the component's `return (` (that is, after the closing `}` of `handlePaste`):

```tsx
  // ── The cards (2026-12-08 input pages redesign spec §2) ──────────────────────────────────────
  // Presentation only: every helper below draws cells the model already has, with the ids, names,
  // classes and handlers the flat grid gave them.

  // One cell: the server's figure on a computed line, a box on an entry line. A household line on
  // a married year takes both person tracks rather than leaving a hole under one name.
  const cellNode = (row: Row, cell: Cell) => {
    const wide = split && row.cells.length === 1 ? 'tax-input-wide' : ''
    if (cell.computed) {
      // The server's figure and nothing else: the payload's, then whatever the last preview or
      // save echo replaced it with. An <output> in the box's own track and metrics; its title says
      // where the number comes from AND where to change it, because it cannot answer an edit.
      const figure = figures[cell.id] ?? null
      return (
        <output
          key={cell.id}
          id={`tax-input-${cell.id}`}
          className={`tax-computed${wide === '' ? '' : ` ${wide}`}`}
          aria-label={`${cellLabel(cell)} (computed)`}
          title={row.formula === null ? undefined : `${row.formula} — edit the components`}
        >
          {figure === null ? NO_FIGURE : figureText(cell.unit, figure)}
        </output>
      )
    }
    const value = values[cell.id] ?? ''
    const classes = [
      value.trim() !== '' && !isEntry(cell.unit, value) ? 'invalid' : '',
      flashIds.has(cell.id) ? 'pasted-flash' : '',
      wide,
    ]
      .filter((name) => name !== '')
      .join(' ')
    return (
      <AmountInput
        key={cell.id}
        id={`tax-input-${cell.id}`}
        // Every box names itself with the FULL server label (with its person on a married year), so
        // the shortened visible label never becomes its accessible name (spec §2.4) — and the
        // visible text stays contained in it (WCAG 2.5.3).
        aria-label={cellLabel(cell)}
        className={classes === '' ? undefined : classes}
        kind={UNIT_KINDS[cell.unit]}
        value={value}
        onValueChange={(next) => edit((current) => ({ ...current, [cell.id]: next }))}
      />
    )
  }

  // The line's offer, or nothing. The chip belongs to ONE cell: derived suggestions are the
  // primary person's (design §5.3), and the columns are ordered primary-first. A computed line has
  // no chip — the server sends it no suggestion, because there is nothing an Apply could write.
  const chipNode = (row: Row) => {
    if (row.computed) return null
    const suggestionCell = row.cells[0]
    const shown = values[suggestionCell.id] ?? ''
    // What Apply would write: the suggestion in BOX units, so a percent row whose stored 0.9753 is
    // showing as 97.53 is not offered its own value back.
    const applies =
      suggestionCell.suggested === null ? null : toBox(suggestionCell.unit, suggestionCell.suggested)
    // The salary chip is the paycheck profile's offer, offered only when the STORED salary differs
    // from it (2026-09-23 spec §W4) — numeric, because the two arrive at different quanta.
    const storedMatches =
      row.key === SALARY_KEY &&
      suggestionCell.suggested !== null &&
      suggestionCell.value !== null &&
      Number(suggestionCell.value) === Number(suggestionCell.suggested)
    if (suggestionCell.suggested === null || applies === shown || storedMatches) return null
    // On a line of its own under the row (spec §2.3): a chip appearing mid-keystroke may push the
    // rows BELOW down, but never moves the box being typed into.
    return (
      <span className="tax-suggestion">
        <SuggestionChip
          word="suggested"
          figure={figureText(suggestionCell.unit, suggestionCell.suggested)}
          label={row.label}
          onApply={() => edit((current) => ({ ...current, [suggestionCell.id]: applies ?? '' }))}
        />
      </span>
    )
  }

  // The line's name: its short label (spec §2.4), the full server label on hover. One box: a real
  // <label> pointing at it. Two boxes, or a computed figure (whose own name says "(computed)"):
  // plain text — each box names itself, and a <label> on an output would hand a query looking for a
  // box the bare label back.
  const nameNode = (row: Row) => {
    const { text } = shortLabel(row.key, row.label)
    return row.cells.length === 1 && !row.computed ? (
      <label htmlFor={`tax-input-${row.cells[0].id}`} title={row.label}>
        {text}
      </label>
    ) : (
      <span className="tax-input-name" title={row.label}>
        {text}
      </span>
    )
  }

  // One line: its name, the note under it — a computed line's formula, or the server label's own
  // aside — its box(es) or figure(s), and its chip.
  const rowNode = (row: Row) => {
    const note = row.computed ? row.formula : shortLabel(row.key, row.label).note
    return (
      <div key={row.key} className="tax-input-row">
        <span className="tax-input-label">{nameNode(row)}</span>
        {note !== null && <span className="tax-input-note">{note}</span>}
        {row.cells.map((cell) => cellNode(row, cell))}
        {chipNode(row)}
      </div>
    )
  }

  // One card (spec §2.3): the head (the title, and in the value tracks the line's own box, the
  // people, or "Household"), the note, the lines, and a totalled card's Total at the foot.
  const cardNode = (card: Card<Row>) => {
    // A single-entry card is headed by its line — when the line is ONE box. A per-person line on a
    // married year has two, which need the names over them, so that card (only a server reorder
    // makes one) is drawn like any other, its line under its head.
    const lead = card.kind === 'single' && card.rows[0].cells.length === 1 ? card.rows[0] : null
    const note = card.kind === 'single' && lead === null ? null : card.note
    const total = card.total
    const perPerson = card.rows.some((row) => row.perPerson) || total?.perPerson === true
    return (
      <div key={card.key} className={`form-card tax-card${split ? ' is-split' : ''}`} data-tax-card={card.key}>
        {/* The head of a single-entry card is its line, so it is a .tax-input-row too: revealEditor
            and the #tax-input-… deep link's flash find a box's line by that class. */}
        <div className={lead === null ? 'tax-card-head' : 'tax-card-head tax-input-row'}>
          <h4 className="form-card-title">
            {lead !== null ? nameNode(lead) : (card.title ?? shortLabel(card.rows[0].key, card.rows[0].label).text)}
          </h4>
          {lead !== null
            ? lead.cells.map((cell) => cellNode(lead, cell))
            : split &&
              // aria-hidden: every box already carries its person (or none) in its own accessible
              // name, and announcing the head again would double every line.
              (perPerson ? (
                columns.map((column) => (
                  <span key={column.id} className="tax-input-person" aria-hidden="true">
                    {column.name}
                  </span>
                ))
              ) : (
                <span className="tax-input-person tax-input-household" aria-hidden="true">
                  Household
                </span>
              ))}
          {note !== null && <p className="form-card-note">{note}</p>}
          {lead !== null && chipNode(lead)}
        </div>
        {lead === null && card.rows.map(rowNode)}
        {total !== null && (
          // The card's result: the derived key's own <output>s (same ids, names and titles), moved
          // from the top of the block to its foot. Its MODEL slot does not move — a positional paste
          // still counts it where the sheet's grey cell is.
          <div className="tax-input-row tax-total-row">
            <span className="tax-input-label">
              <span className="tax-input-name">Total</span>
            </span>
            {total.cells.map((cell) => cellNode(total, cell))}
          </div>
        )}
      </div>
    )
  }

```

(f) **The JSX.** Change `<section className="card">` (the component's root) to `<section className="card tax-inputs">`.

Change the rules paragraph's opening tag from

```tsx
      <p className="drill-hint">
        Stored values feed the engine; computed lines follow their components. Clearing a
```

to

```tsx
      {/* The entry rules, above the cards they govern (2026-12-08 input pages redesign spec §2.1). */}
      <p className="drill-hint form-rules">
        Stored values feed the engine; computed lines follow their components. Clearing a
```

Replace everything from the line `        {sections.map((section) => (` through its closing `        ))}` — the line immediately before `        {pasteNote && (` — with:

```tsx
        {sections.map((section) => {
          // The section's cards (spec §2.2) in two contiguous stacks, balanced on the cards'
          // estimated heights (§2.6). The split depends only on the model, which is fixed for the
          // year, so it never moves while typing.
          const cards = cardsOf(section.rows)
          const at = balancedSplit(cards.map(cardWeight), CARD_GAP)
          return (
            <div key={section.name} className="form-section">
              <h3 className="form-section-title">{sectionLabel(section.name)}</h3>
              {section.name === 'deductions' && (
                // The three published deduction rows left this form (2026-12-07 spec §9): they
                // depend on filing status, so each status' tab in Tax tables holds its own.
                <p className="drill-hint">
                  Standard deductions and exemption credits depend on filing status. Set them in{' '}
                  <Link to={{ pathname: '/taxes', search: `?${tablesDoor.toString()}` }} preventScrollReset>
                    Tax tables
                  </Link>
                  .
                </p>
              )}
              <div className="form-columns">
                <div className="form-column">{cards.slice(0, at).map(cardNode)}</div>
                {at < cards.length && <div className="form-column">{cards.slice(at).map(cardNode)}</div>}
              </div>
            </div>
          )
        })}
```

Everything else in the file — the paste note, the save bar, the notes above the form — stays exactly as it is.

- [ ] **Step 9: Run the InputsForm tests**

Run: `npx vitest run src/components/taxes/InputsForm.test.tsx src/components/taxes/inputGroups.test.ts --minWorkers=1 --maxWorkers=2`

Expected: PASS, every test in both files. If an old test fails, read what it pins before changing it. The only edits this task allows to old tests are those in Step 6: a test that read the derived badge, the old grid classes, or the section class.

- [ ] **Step 10: Pin the Inputs CSS (failing)**

In `src/components/taxes/taxesCss.test.ts`, add at the end of the file:

```ts
// Taxes → Inputs as cards (2026-12-08 input pages redesign spec §2.3): one track template per card
// — the label, then a 120px box track (two on a married year) — so the boxes line up down a stack;
// the chip on a line of its own; the total at the foot under a divider, in the text's own ink.
describe('the Taxes → Inputs cards (taxes.css)', () => {
  it('lays every row on the label track and one box track, washing it in --fill on hover', () => {
    expect(CSS).toContain('.tax-input-row { display: grid; grid-template-columns: minmax(0, 1fr) 120px; align-items: center; gap: 0.1rem 0.5rem; }')
    expect(CSS).toContain('.tax-input-row:hover { background: var(--fill); border-radius: 4px; }')
    expect(CSS).toContain(
      '.tax-input-note { grid-column: 1; grid-row: 2; min-width: 0; color: var(--muted); font-size: 0.72rem; line-height: 1.35; }',
    )
  })

  it('gives a married year’s cards two box tracks, a household line spanning both', () => {
    expect(CSS).toContain(
      '.tax-card.is-split .tax-card-head, .tax-card.is-split .tax-input-row { grid-template-columns: minmax(0, 1fr) 120px 120px; }',
    )
    expect(CSS).toContain(
      '.tax-card.is-split .field-input.tax-input-wide, .tax-card.is-split .tax-computed.tax-input-wide, .tax-card.is-split .tax-input-household { grid-column: span 2; }',
    )
  })

  it('puts a chip on its own line, and the total at the foot under a divider', () => {
    expect(CSS).toContain('.tax-card .tax-suggestion { grid-column: 1 / -1; justify-self: start; }')
    expect(CSS).toContain('.tax-card .tax-total-row { margin-top: 0.1rem; padding-top: 0.45rem; border-top: 1px solid var(--border); }')
    expect(CSS).toContain('.tax-total-row .tax-input-name, .tax-total-row .tax-computed { color: var(--text); font-weight: 600; }')
  })

  it('retires the flat grid’s reserved chip track and its person header row', () => {
    expect(CSS).not.toContain('170px')
    expect(CSS).not.toContain('.tax-input-head')
    expect(CSS).not.toContain('.tax-input-grid.is-split')
  })
})
```

Run: `npx vitest run src/components/taxes/taxesCss.test.ts --minWorkers=1 --maxWorkers=2`

Expected: FAIL on the four new tests.

- [ ] **Step 11: The Inputs CSS**

In `src/components/taxes/taxes.css`:

(a) Replace

```css
/* 520px cards, so the two columns a 1240px window fits leave the label track ~250px: at
   340px the field and the suggestion ate it and every label ellipsized. */
.tax-input-grid {
  display: grid;
  /* min(520px, 100%) so a narrow viewport shrinks the card instead of overflowing it. */
  grid-template-columns: repeat(auto-fill, minmax(min(520px, 100%), 1fr));
  gap: 0.4rem 1.5rem;
}

/* The third track is FIXED, not minmax(0, …): the suggestion appears and disappears as the
   field is typed into, and a collapsing track would move the input under the cursor. */
.tax-input-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 120px 170px;
  align-items: center;
  gap: 0.5rem;
}

/* A wash under the row the pointer is on (.row-click's spirit): in a form where a wrong cell is a
   wrong tax figure, the eye needs to be sure which box belongs to which label. */
.tax-input-row:hover {
  background: var(--surface-2);
  border-radius: 4px;
}
```

with

```css
/* The status figures' grid (StatusFiguresCard): its tracks and gaps are its own
   (.status-figures-grid below). The Inputs form's rows sit in cards now (.tax-card). */
.tax-input-grid {
  display: grid;
}

/* A line (2026-12-08 input pages redesign spec §2.3): the label track and ONE 120px box track —
   two on a married year (.tax-card.is-split below) — the same in every row of a card, so the boxes
   line up down a stack. The old reserved 170px chip track is gone: a chip takes a line of its own
   under its row, which may push the rows BELOW down but never moves the box being typed into. */
.tax-input-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 120px;
  align-items: center;
  gap: 0.1rem 0.5rem;
}

/* A wash under the row the pointer is on (.row-click's spirit): in a form where a wrong cell is a
   wrong tax figure, the eye needs to be sure which box belongs to which label. --fill, because the
   cards the rows sit on are --surface-2 already. */
.tax-input-row:hover {
  background: var(--fill);
  border-radius: 4px;
}
```

(b) After the rule `.tax-input-label label, .tax-input-label .tax-input-name { … }` add:

```css

/* A line's note, under its name: a computed line's formula, or the server label's own aside
   ("Actual, optional"). Placed in the label track's second row, so the box stays level with the
   name. */
.tax-input-note {
  grid-column: 1;
  grid-row: 2;
  min-width: 0;
  color: var(--muted);
  font-size: 0.72rem;
  line-height: 1.35;
}
```

(c) Delete the three `.tax-input-grid.is-split` rules (`.tax-input-grid.is-split { … }`, `.tax-input-grid.is-split .tax-input-row { … }`, and `.tax-input-grid.is-split .field-input.tax-input-wide, .tax-input-grid.is-split .tax-computed.tax-input-wide { … }`) and the two comments that introduce them (`/* Two-column years only: …` and `/* Two-column rows: …`).

(d) Replace

```css
/* Names, not data: the row is aria-hidden and must not read like a line item. */
.tax-input-head {
  padding-bottom: 0.1rem;
}

.tax-input-person {
```

with

```css
/* Names, not data: a card head's people (or "Household") are aria-hidden and must not read like a
   line item. */
.tax-input-person {
```

(e) After the `.tax-input-person { … }` rule add:

```css

/* ── The cards (2026-12-08 input pages redesign spec §2.3) ── panels.css .form-card is the frame;
   these are its insides. A head row (the title in the label track; the line's own box, the people or
   "Household" in the value tracks), the note under it, the lines, and a totalled card's Total at the
   foot. */
.tax-inputs .form-rules {
  margin-bottom: 0.5rem;
}

.tax-card {
  display: grid;
  gap: 0.35rem;
}

.tax-card-head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 120px;
  align-items: center;
  column-gap: 0.5rem;
}

.tax-card-head > .form-card-note {
  grid-column: 1 / -1;
  margin-bottom: 0.2rem;
}

.tax-card.is-split .tax-card-head,
.tax-card.is-split .tax-input-row {
  grid-template-columns: minmax(0, 1fr) 120px 120px;
}

/* A household line on a married year takes both person tracks rather than leaving a hole under one
   name, and so does its card's "Household". */
.tax-card.is-split .field-input.tax-input-wide,
.tax-card.is-split .tax-computed.tax-input-wide,
.tax-card.is-split .tax-input-household {
  grid-column: span 2;
}

.tax-card .tax-suggestion {
  grid-column: 1 / -1;
  justify-self: start;
}

.tax-card .tax-total-row {
  margin-top: 0.1rem;
  padding-top: 0.45rem;
  border-top: 1px solid var(--border);
}

.tax-card .tax-total-row:hover {
  background: none;
}

/* The card's result, at the text's own ink and weight rather than a computed line's muted one. */
.tax-total-row .tax-input-name,
.tax-total-row .tax-computed {
  color: var(--text);
  font-weight: 600;
}
```

(f) In the comment above `.tax-suggestion-value`, replace "Wraps to a second line rather than clipping — a truncated amount is worse than none, and the row's reserved track means the wrap moves nothing else." with "Wraps to a second line rather than clipping — a truncated amount is worse than none."

- [ ] **Step 12: Run the CSS pins and the Tax tables neighbours**

Run: `npx vitest run src/components/taxes src/components/formGrammar.test.ts src/pages/TaxesPage.test.tsx --minWorkers=1 --maxWorkers=2`

Expected: PASS. StatusFiguresCard reads `.tax-input-row` and `.tax-input-grid` too. Its own rules (`.status-figures-grid …`) override every declaration changed here, so its tests and its look are untouched.

- [ ] **Step 13: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit` and `npx eslint src/components/taxes/inputGroups.ts src/components/taxes/inputGroups.test.ts src/testing/taxInputsFixtures.ts src/components/taxes/InputsForm.tsx src/components/taxes/InputsForm.test.tsx src/components/taxes/taxesCss.test.ts`

Expected: no output.

- [ ] **Step 14: Commit**

```bash
git add src/components/taxes/inputGroups.ts src/components/taxes/inputGroups.test.ts src/testing/taxInputsFixtures.ts src/components/taxes/InputsForm.tsx src/components/taxes/InputsForm.test.tsx src/components/taxes/taxes.css src/components/taxes/taxesCss.test.ts
git commit -m "feat(tax-inputs): the inputs as grouped cards — each total at its card's foot, short labels with the full names kept, two balanced stacks

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 3: Monthly update — Balances

**Files:**
- Modify: `src/components/monthly/useEntryHeaders.ts`
- Modify: `src/pages/MonthlyUpdatePage.tsx` (the Balances step only)
- Modify: `src/pages/MonthlyUpdatePage.css`
- Modify: `src/pages/MonthlyUpdatePage.test.tsx`
- Modify: `src/pages/monthlyUpdateCss.test.ts`

**Read first:** spec §3.1. The table stays ONE table: its sticky header, its context label and its single vertical track of boxes are the Enter walk. Every id (`bal-*`, `balance-owner-*`), every accessible name, the paste behaviour, drafts and the footer stay as they are.

- [ ] **Step 1: Write the behaviour tests (failing)**

In `src/pages/MonthlyUpdatePage.test.tsx`:

(a) Add an import after `import { SEP_1, TIME_OCT_3, TIME_SEP_23, septemberFlows } from '../testing/timeStatusFixtures'`:

```ts
import { expectInDocumentOrder } from '../testing/domOrder'
```

(b) Add these tests directly after the test `it('renders the cue for a server-seeded positive liability and Flip marks the draft dirty', …)` — the last test in the `// --- liability sign cue` group:

```tsx
// --- the Balances step in the form grammar (2026-12-08 input pages redesign spec §3.1) ------------

it('states the sign rule above the table and keeps Notes under it', async () => {
  renderWizard()
  const table = (await screen.findByLabelText('Checking')).closest('table') as HTMLElement
  const rules = screen.getByText('Liabilities are stored signed — enter card balances as negative numbers.')
  expect(rules.className).toBe('drill-hint form-rules')
  expect(rules.hidden).toBe(false)
  const notes = screen.getByLabelText('Notes')
  expect(notes.closest('.meta-row')?.classList.contains('entry-notes')).toBe(true)
  expectInDocumentOrder(rules, table, notes, screen.getByRole('status', { name: /live totals/i }))
})

it('hides the sign rule with the table when the book has no accounts', async () => {
  vi.mocked(netWorthApi.fetchAccounts).mockResolvedValue([])
  renderWizard()
  await screen.findByText(/No accounts yet/)
  expect(screen.getByText('Liabilities are stored signed — enter card balances as negative numbers.').hidden).toBe(true)
})

it('marks whose balances are on screen in the Jump to bar', async () => {
  twoPersonHousehold()
  renderWizard()
  await screen.findByLabelText('Checking')
  const nav = screen.getByRole('navigation', { name: "Jump to a person's balances" })
  expect(within(nav).getByText('Jump to').className).toBe('form-bar-label')
  const jumps = within(nav).getAllByRole('button')
  expect(jumps.map((jump) => jump.dataset.entryOwner)).toEqual(['Me', 'Sam', 'Joint'])
  expect(jumps[0].parentElement?.classList.contains('form-tabs')).toBe(true)
  // jsdom lays nothing out: every row's box is zero-sized, so the hook falls back to the LAST row —
  // Joint's — as the first one visible.
  expect(jumps.map((jump) => jump.getAttribute('aria-current'))).toEqual([null, null, 'location'])
  // Scrolled until Sam's row is the first under the sticky header (the header's bottom is 0 here).
  const bottoms: Partial<Record<string, number>> = { Checking: -20, 'Sam Brokerage': 40, 'Joint Savings': 90 }
  for (const row of document.querySelectorAll<HTMLElement>('tr[data-entry-group]')) {
    const name = row.querySelector('label')?.textContent ?? ''
    row.getBoundingClientRect = () => ({ bottom: bottoms[name] ?? 0 }) as DOMRect
  }
  act(() => {
    window.dispatchEvent(new Event('resize'))
  })
  expect(jumps.map((jump) => jump.getAttribute('aria-current'))).toEqual([null, 'location', null])
})

it('keeps the hierarchy words for a reader, out of sight', async () => {
  withComponents()
  renderWizard()
  const parentRow = (await screen.findByText('Fidelity 401(k)')).closest('tr') as HTMLElement
  expect(within(parentRow).getByText('derived').className).toBe('visually-hidden')
  // The component's name still says what it is — exactly "401(k) pre-tax component".
  const part = screen.getByLabelText('401(k) pre-tax component') as HTMLInputElement
  expect(part.labels?.[0].querySelector('.visually-hidden')?.textContent).toBe(' component')
  expect(document.querySelector('.entry-balances .badge')).toBeNull()
})

it('gives a positive liability’s cue a row of its own, under its account', async () => {
  vi.mocked(netWorthApi.fetchAccounts).mockResolvedValue([account, creditCard])
  renderWizard()
  const visa = (await screen.findByLabelText('Visa')) as HTMLInputElement
  expect(document.querySelector('tr.entry-cue-row')).toBeNull()
  fireEvent.change(visa, { target: { value: '500' } })
  const cue = screen.getByText(/liabilities are entered negative/i)
  expect(cue.getAttribute('role')).toBe('status')
  const cueRow = cue.closest('tr') as HTMLElement
  expect(cueRow.className).toBe('entry-cue-row')
  expect(cueRow.previousElementSibling).toBe(visa.closest('tr'))
  // No data-entry-group: the sticky context label skips it.
  expect(cueRow.hasAttribute('data-entry-group')).toBe(false)
  // One cell across the name, reference and amount columns; the Δ column's cell left empty.
  const cells = Array.from(cueRow.children) as HTMLTableCellElement[]
  expect(cells.map((cell) => cell.colSpan)).toEqual([3, 1])
  expect(cells[1].className).toBe('entry-delta')
  expect(cells[1].textContent).toBe('')
  // The amount cell holds only its box.
  expect((visa.closest('td') as HTMLElement).querySelector('.entry-liability-cue')).toBeNull()
  fireEvent.click(within(cueRow).getByRole('button', { name: 'Flip sign on Visa' }))
  expect(visa.value).toBe('-$500.00')
  expect(document.querySelector('tr.entry-cue-row')).toBeNull()
})
```

`twoPersonHousehold`, `withComponents`, `account`, `creditCard` and `act` are already defined or imported in this file. `withComponents` is declared further down the file, as a hoisted function declaration, so calling it from a test placed earlier is fine.

- [ ] **Step 2: Write the CSS pins (failing)**

In `src/pages/monthlyUpdateCss.test.ts`, add at the end of the file:

```ts
describe('MonthlyUpdatePage.css — the Balances step (2026-12-08 input pages redesign spec §3.1)', () => {
  // The "component" pill is visually hidden now: a guide rule down the indent ties each component to
  // the row it sums into.
  it('draws a guide rule down a component’s indent', () => {
    expect(declarationsFor('.entry-balances .entry-component')).toContain('position: relative;')
    const rule = declarationsFor('.entry-balances .entry-component::before')
    expect(rule).toContain("content: '';")
    expect(rule).toContain('position: absolute;')
    expect(rule).toContain('left: calc(var(--entry-group-inset) + var(--entry-indent) + 0.3rem);')
    expect(rule).toContain('border-left: 1px solid var(--border);')
  })

  it('opens each person after the first with more air', () => {
    expect(declarationsFor('.entry-table tbody + tbody > .entry-owner-row:first-child th')).toContain('padding-top: 1.75rem;')
  })

  it('leaves the Jump to buttons to the form grammar', () => {
    const jumps = declarationsFor('.entry-owner-jumps')
    expect(jumps).toContain('font-weight: 400;')
    expect(jumps).not.toContain('font-size')
    expect(() => declarationsFor('.entry-owner-jumps .button')).toThrow()
  })

  it('runs the liability cue’s row on from its account’s', () => {
    expect(declarationsFor('.entry-balances tr:has(+ .entry-cue-row) td')).toContain('border-bottom-color: transparent;')
    expect(declarationsFor('.entry-balances .entry-cue-row td')).toContain('padding-block: 0 0.4rem;')
  })

  it('spaces the rules line and the Notes box', () => {
    expect(declarationsFor('.monthly-update-page .form-rules')).toContain('margin-bottom: 0.75rem;')
    expect(declarationsFor('.meta-row.entry-notes')).toContain('margin: 0.9rem 0 0;')
  })
})
```

- [ ] **Step 3: Run both files to see them fail**

Run: `npx vitest run src/pages/MonthlyUpdatePage.test.tsx src/pages/monthlyUpdateCss.test.ts --minWorkers=1 --maxWorkers=2`

Expected: FAIL. The five new behaviour tests fail and the five new CSS tests fail. Every older test passes.

- [ ] **Step 4: Press the person on screen**

In `src/components/monthly/useEntryHeaders.ts`:

After the line `const entries = [...table.querySelectorAll<HTMLElement>('tr[data-entry-group]')]` add:

```ts
    // The Jump to bar's buttons (2026-12-08 input pages redesign spec §3.1): the person whose rows
    // are on screen is pressed — aria-current="location", the form grammar's pressed look — by the
    // same frame that writes the label. DOM only, like the label: nothing re-renders on scroll.
    const jumps = [...table.querySelectorAll<HTMLElement>('button[data-entry-owner]')]
```

After the line `const owner = firstVisible?.closest('tbody')?.dataset.entryOwner` add:

```ts
      for (const jump of jumps) {
        if (owner !== undefined && jump.dataset.entryOwner === owner) jump.setAttribute('aria-current', 'location')
        else jump.removeAttribute('aria-current')
      }
```

- [ ] **Step 5: The Balances markup**

In `src/pages/MonthlyUpdatePage.tsx` (the Balances step):

(a) **Notes leaves the top.** Replace

```tsx
            <div className="meta-row">
              <label>
                Notes
                <input
                  type="text"
                  className="field-input"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="optional"
                  disabled={phase === 'beyond'}
                />
              </label>
            </div>
            {/* One table, not a card per group:
```

with

```tsx
            {/* One table, not a card per group:
```

(b) **The sign rule goes above the table.** Replace

```tsx
            <table
              ref={balanceTableRef}
```

with

```tsx
            {/* The sign rule, above the table it governs (2026-12-08 input pages redesign spec §3.1),
                hidden with the table when the book has no accounts. */}
            <p className="drill-hint form-rules" hidden={!loading && accounts.length === 0}>
              Liabilities are stored signed — enter card balances as negative numbers.
            </p>
            <table
              ref={balanceTableRef}
```

(c) **The Jump to bar.** Replace

```tsx
                    {ownerSections.length > 1 && <nav className="entry-owner-jumps" aria-label="Jump to a person's balances">
                      <span>Jump to</span>
                      {ownerSections.map(section => <button key={section.key} type="button" className="button"
                        onClick={() => {
                          const heading = document.getElementById(`balance-owner-${section.key}`)
                          heading?.closest('tr')?.scrollIntoView({ block: 'start' })
                          heading?.focus({ preventScroll: true })
                        }}>{section.label}</button>)}
                    </nav>}
```

with

```tsx
                    {/* The form grammar's bar (spec §3.1): its label, then the people as its larger
                        segmented control. useEntryHeaders presses the person on screen (aria-current,
                        matched on data-entry-owner) from the frame that writes the context label. No
                        sliding indicator: the pressed button paints itself, as on the Tax tables bar. */}
                    {ownerSections.length > 1 && <nav className="entry-owner-jumps" aria-label="Jump to a person's balances">
                      <span className="form-bar-label">Jump to</span>
                      <SegmentedGroup variant="toggle" className="form-tabs" animateIndicator={false}>
                        {ownerSections.map(section => <button key={section.key} type="button" className="button"
                          data-entry-owner={section.label ?? undefined}
                          onClick={() => {
                            const heading = document.getElementById(`balance-owner-${section.key}`)
                            heading?.closest('tr')?.scrollIntoView({ block: 'start' })
                            heading?.focus({ preventScroll: true })
                          }}>{section.label}</button>)}
                      </SegmentedGroup>
                    </nav>}
```

`SegmentedGroup` is already imported (`import { SegmentedGroup } from '../components/shell/Segmented'`).

(d) **The account row.** Inside `groupAccounts.map((account) => { … })`, replace everything from the line `const readOnly = isReadOnlyRow(account)` through the end of the `return (…)` — the `</tr>` and `)` right before `})}` that precedes `<tr className="entry-subtotal-row">` — with:

```tsx
                              const readOnly = isReadOnlyRow(account)
                              // A1 (2026-08-31 tier-1): advisory amber, NEVER a gate — a card can
                              // legitimately go positive after a refund, so Next/Save stay enabled and
                              // the rules line above the table states the sign convention.
                              const cue = !readOnly && account.group === 'liability' && committed(value) > 0
                              return (
                                <Fragment key={account.id}>
                                  <tr
                                    data-entry-group={GROUP_LABELS[group]}
                                    className={derived ? 'entry-derived' : undefined}
                                  >
                                    <td
                                      className={`entry-account-name${account.is_component ? ' entry-component' : ''}`}
                                    >
                                      {readOnly ? (
                                        // No <label>: there is no control to point at. The word is the
                                        // row's whole explanation (spec §5) — "derived" for a parent its
                                        // cells add up to, out of sight since the 2026-12-08 redesign
                                        // (§3.1: the boxless figure says it, the word stays for a
                                        // reader); "inactive" for a retired component the server still
                                        // counts this month, a visible badge — a state, not a structure.
                                        <span>
                                          {account.name}
                                          <span className={derived ? 'visually-hidden' : 'badge'}>
                                            {derived ? ' derived' : 'inactive'}
                                          </span>
                                        </span>
                                      ) : (
                                        <label htmlFor={`bal-${account.id}`}>
                                          {account.name}
                                          {/* Out of sight (spec §3.1: the guide rule down the indent
                                              says it); the leading space keeps the accessible name
                                              exactly "<name> component". */}
                                          {account.is_component && (
                                            <span className="visually-hidden">{' component'}</span>
                                          )}
                                        </label>
                                      )}
                                    </td>
                                    <td className="num entry-ref">
                                      {prior === undefined ? '—' : formatCurrency(prior)}
                                    </td>
                                    <td className="num entry-cell-col">
                                      {readOnly ? (
                                        // A derived parent shows the live sum of the cells below it,
                                        // written by the same state update that fills any of them; a
                                        // retired component shows the figure already stored for the
                                        // month, which nobody may edit here.
                                        <span className="entry-derived-value">
                                          {formatCurrency(committed(value))}
                                        </span>
                                      ) : (
                                        <AmountInput
                                          id={`bal-${account.id}`}
                                          className={
                                            `${isAmount(value) ? '' : 'invalid'}${
                                              flashIds.has(`bal-${account.id}`)
                                                ? ' pasted-flash'
                                                : ''
                                            }`.trim() || undefined
                                          }
                                          autoFocus={account.id === firstBalanceId}
                                          // A month beyond next month takes no balances yet
                                          // (2026-09-23 spec §M3) — its banner says when.
                                          disabled={phase === 'beyond'}
                                          value={value}
                                          onValueChange={(typed) =>
                                            // Spec §5: a component's keystroke IS its parent's
                                            // value — ONE write, so the row, the subtotals and the
                                            // live net worth can never show three different answers.
                                            fillBalances({ [account.id]: typed })
                                          }
                                        />
                                      )}
                                    </td>
                                    <td
                                      className={`num entry-delta${
                                        delta === null || delta === 0
                                          ? ''
                                          : delta > 0
                                            ? ' delta-positive'
                                            : ' delta-negative'
                                      }`}
                                    >
                                      {/* Typo tripwire: a fat-fingered digit shows a huge Δ instantly. */}
                                      {delta === null ? '—' : formatCurrency(delta)}
                                    </td>
                                  </tr>
                                  {cue && (
                                    // The cue's own row (spec §3.1), under its account: one cell across
                                    // the name, reference and amount columns, so its words and Flip
                                    // sign end under the amount box at every width; the Δ cell stays
                                    // empty. No data-entry-group, so the sticky context label skips it.
                                    <tr className="entry-cue-row">
                                      <td colSpan={3}>
                                        <span className="entry-liability-cue" role="status">
                                          liabilities are entered negative
                                          <button
                                            type="button"
                                            className="button"
                                            aria-label={`Flip sign on ${account.name}`}
                                            disabled={phase === 'beyond'}
                                            onClick={() => flipSign(account.id)}
                                          >
                                            Flip sign
                                          </button>
                                        </span>
                                      </td>
                                      <td className="entry-delta" />
                                    </tr>
                                  )}
                                </Fragment>
                              )
```

The lines before `const readOnly` (`const value = …`, `const prior = …`, `const delta = …`, `const derived = …`) stay as they are. `Fragment` is already imported from `react`.

(e) **Notes goes under the table.** Replace

```tsx
            </table>
            <p className="drill-hint">
              Liabilities are stored signed — enter card balances as negative numbers.
            </p>
```

with

```tsx
            </table>
            {/* Notes, under the table (spec §3.1): it is not an entry cell — not in the walk, not a
                paste target — so moving it moves nothing else. */}
            <div className="meta-row entry-notes">
              <label>
                Notes
                <input
                  type="text"
                  className="field-input"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="optional"
                  disabled={phase === 'beyond'}
                />
              </label>
            </div>
```

- [ ] **Step 6: The Balances CSS**

In `src/pages/MonthlyUpdatePage.css`:

(a) Replace

```css
/* Indent the cell, including wrapped lines and retired components' read-only text. */
.entry-balances .entry-component {
  padding-inline-start: calc(var(--entry-group-inset) + 2 * var(--entry-indent));
}
```

with

```css
/* Indent the cell, including wrapped lines and retired components' read-only text — and draw a guide
   rule down the indent, under the parent's name (2026-12-08 input pages redesign spec §3.1), so the
   eye ties each component to the row it sums into now that the "component" pill is out of sight. */
.entry-balances .entry-component {
  position: relative;
  padding-inline-start: calc(var(--entry-group-inset) + 2 * var(--entry-indent));
}
.entry-balances .entry-component::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(var(--entry-group-inset) + var(--entry-indent) + 0.3rem);
  border-left: 1px solid var(--border);
}
```

(b) After the rule `.entry-table tbody > .entry-owner-row:first-child th { padding-top: 0.6rem; }` add:

```css
/* More air between people (spec §3.1): every owner's band after the first opens further down. */
.entry-table tbody + tbody > .entry-owner-row:first-child th {
  padding-top: 1.75rem;
}
```

(c) Replace

```css
.entry-owner-jumps { display: flex; align-items: center; flex-wrap: wrap; gap: 0.4rem; font-size: 0.75rem; font-weight: 400; color: var(--muted); }
.entry-owner-jumps .button { padding: 0.2rem 0.55rem; font-size: inherit; }
```

with

```css
/* The Jump to bar (spec §3.1): the form grammar's label and larger segmented control (panels.css
   .form-bar-label, .segmented.form-tabs); the person on screen pressed by useEntryHeaders. */
.entry-owner-jumps { display: flex; align-items: center; flex-wrap: wrap; gap: 0.4rem 0.6rem; font-weight: 400; }
```

(d) After the `.entry-liability-cue { … }` rule (at the end of its block) add:

```css
/* The cue's own row (spec §3.1), under its account: the account row above drops its rule, so the two
   read as one entry. */
.entry-balances tr:has(+ .entry-cue-row) td { border-bottom-color: transparent; }
.entry-balances .entry-cue-row td { padding-block: 0 0.4rem; }

/* The rules line above the step's table, and Notes under it (spec §3.1, §3.2). */
.monthly-update-page .form-rules { margin-bottom: 0.75rem; }
.meta-row.entry-notes { margin: 0.9rem 0 0; }
```

`.meta-row.entry-notes` (0,2,0) outranks `.meta-row`'s `margin-bottom: 1rem` (0,1,0). The page sheet loads after panels.css, so `.monthly-update-page .form-rules` (0,2,0) sets the bottom margin over `.form-rules { margin: 0 }`.

- [ ] **Step 7: Run both files**

Run: `npx vitest run src/pages/MonthlyUpdatePage.test.tsx src/pages/monthlyUpdateCss.test.ts --minWorkers=1 --maxWorkers=2`

Expected: PASS, all tests in both files. If an existing test fails, read it before touching it. This task changes no id, no accessible name and no order. A failure means the markup drifted from Step 5.

- [ ] **Step 8: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit` and `npx eslint src/components/monthly/useEntryHeaders.ts src/pages/MonthlyUpdatePage.tsx src/pages/MonthlyUpdatePage.test.tsx src/pages/monthlyUpdateCss.test.ts`

Expected: no output.

- [ ] **Step 9: Commit**

```bash
git add src/components/monthly/useEntryHeaders.ts src/pages/MonthlyUpdatePage.tsx src/pages/MonthlyUpdatePage.css src/pages/MonthlyUpdatePage.test.tsx src/pages/monthlyUpdateCss.test.ts
git commit -m "feat(monthly-balances): the sign rule above the table, Notes under it, a Jump to bar that marks its person, quiet hierarchy marks, the liability cue on its own row

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 4: Monthly update — Spending

**Files:**
- Modify: `src/pages/MonthlyUpdatePage.tsx` (the Spending step only)
- Modify: `src/pages/MonthlyUpdatePage.css`
- Modify: `src/pages/MonthlyUpdatePage.test.tsx`
- Modify: `src/pages/monthlyUpdateCss.test.ts`

**Read first:** spec §3.2. `TakeHomeInputs` and the one-box fallback keep their insides: boxes, the total output, the hint, the Clear button, aria-labels, autofocus. The categories table keeps its order and ids (`amt-*`). The budget moves into its own column; the subtext under the box goes away.

- [ ] **Step 1: Rewrite and add the tests (failing)**

In `src/pages/MonthlyUpdatePage.test.tsx`:

(a) Replace the whole test `it('shows the budget subtext, tones it when over, and never blocks the save', …)` with:

```tsx
it('shows the budget in a column of its own, tones it when over, and never blocks the save (2026-12-08 input pages redesign spec §3.2)', async () => {
  vi.mocked(spendingApi.fetchSpendingMonth).mockResolvedValue({
    month: '2026-08-01',
    exists: false,
    net_pay: null,
    amounts: [],
    budgets: [{ category_id: 7, amount: '200.00' }],
  })
  renderWizard()
  fireEvent.click(await screen.findByRole('button', { name: /^next: [a-z]+ spending$/i }))
  const food = await screen.findByLabelText('Food')
  const cell = (food.closest('tr') as HTMLElement).querySelector('td.entry-budget-col') as HTMLElement
  // Within budget (seeded 0.00): the figure alone, muted by its column, untoned.
  expect(cell.textContent).toBe('$200.00')
  expect((cell.querySelector('.entry-budget') as HTMLElement).className).toBe('entry-budget')
  // Nothing under the box any more: every row is one box tall, and the amounts line up.
  expect((food.closest('td') as HTMLElement).querySelector('.entry-budget')).toBeNull()
  // Typing past the budget tones it — with the glyph and the words, never colour alone.
  fireEvent.change(food, { target: { value: '250.00' } })
  const budget = cell.querySelector('.entry-budget') as HTMLElement
  expect(budget.className).toBe('entry-budget delta-negative')
  expect(budget.textContent).toBe('▲ $200.00 — over budget')
  expect(budget.querySelector('[aria-hidden="true"]')?.textContent).toBe('▲ ')
  expect(budget.querySelector('.visually-hidden')?.textContent).toBe(' — over budget')
  // Advice, not validation (spec §4.1): the step advances and the PUT carries the amount.
  const next = screen.getByRole('button', { name: /next: review/i }) as HTMLButtonElement
  expect(next.disabled).toBe(false)
  fireEvent.click(next)
  fireEvent.click(await screen.findByRole('button', { name: /save progress/i }))
  await waitFor(() => {
    expect(spendingApi.putSpendingMonth).toHaveBeenCalledWith(
      '2026-08-01',
      expect.objectContaining({ amounts: [{ category_id: 7, amount: '250.00' }] }),
    )
  })
})
```

(b) Replace the whole test `it('leaves unbudgeted rows without the subtext', …)` with:

```tsx
it('reads a dash in the Budget column of an unbudgeted row', async () => {
  renderWizard() // the default fetchSpendingMonth mock ships budgets: []
  fireEvent.click(await screen.findByRole('button', { name: /^next: [a-z]+ spending$/i }))
  const food = await screen.findByLabelText('Food')
  const cell = (food.closest('tr') as HTMLElement).querySelector('td.entry-budget-col') as HTMLElement
  expect(cell.textContent).toBe('—')
  expect(cell.querySelector('.entry-budget')).toBeNull()
})

it('heads the Budget column between Typical and the month', async () => {
  renderWizard()
  fireEvent.click(await screen.findByRole('button', { name: /^next: [a-z]+ spending$/i }))
  const table = (await screen.findByLabelText('Food')).closest('table') as HTMLElement
  expect(Array.from(table.querySelectorAll('thead th')).map((th) => th.textContent)).toEqual([
    'Category', 'Typical (3-mo median)', 'Budget', 'August', 'Δ vs typical',
  ])
})

it('frames the take-home as the step’s sub-card, with the rules line between it and the table', async () => {
  renderWizard()
  fireEvent.click(await screen.findByRole('button', { name: /^next: [a-z]+ spending$/i }))
  const box = await screen.findByLabelText('Household take-home')
  const card = box.closest('.form-subcard') as HTMLElement
  expect(card.classList.contains('entry-take-home-card')).toBe(true)
  const title = within(card).getByRole('heading', { level: 3, name: 'Take-home pay' })
  expect(title.className).toBe('form-subcard-title')
  expect(title.parentElement?.className).toBe('form-subcard-head')
  expect(title.parentElement?.querySelector('.form-pill')?.textContent).toBe('August')
  const rules = screen.getByText(
    'Type each category’s spend for August. A column pasted from a spreadsheet fills down from the box it lands in, in this order. A budget is a guide, never a limit.',
  )
  expect(rules.className).toBe('drill-hint form-rules')
  expectInDocumentOrder(card, rules, screen.getByLabelText('Food').closest('table') as HTMLElement)
})
```

(c) In `it('leaves an exactly-typical month untoned instead of painting float residue', …)`, the Δ cell moved one column right. Replace

```ts
  const cells = within(food.closest('tr') as HTMLElement).getAllByRole('cell')
  expect(cells[3].textContent).toBe('$0.00') // never "-$0.00"
  expect(cells[3].className).not.toMatch(/delta-(positive|negative)/)
```

with

```ts
  const delta = (food.closest('tr') as HTMLElement).querySelector('td.entry-delta') as HTMLElement
  expect(delta.textContent).toBe('$0.00') // never "-$0.00"
  expect(delta.className).not.toMatch(/delta-(positive|negative)/)
```

(d) Inside `describe('household member take-home', …)`, add as its last test:

```tsx
  it('frames the people’s take-home as the step’s sub-card (2026-12-08 input pages redesign spec §3.2)', async () => {
    renderPage('/update?month=2026-08-01&step=spending')
    const region = await screen.findByRole('region', { name: 'Household take-home' })
    const card = region.closest('.form-subcard') as HTMLElement
    expect(card).not.toBeNull()
    expect(within(card).getByRole('heading', { level: 3, name: 'Take-home pay' })).toBeTruthy()
    expect(card.querySelector('.form-pill')?.textContent).toBe('August')
    expect(within(card).getByLabelText('Household take-home total')).toBeTruthy()
  })
```

(e) In `src/pages/monthlyUpdateCss.test.ts`, add at the end:

```ts
describe('MonthlyUpdatePage.css — the Spending step (2026-12-08 input pages redesign spec §3.2)', () => {
  it('gives the budget a muted column of its own, kept at every width', () => {
    const column = declarationsFor('.entry-table .entry-budget-col')
    expect(column).toContain('width: 120px;')
    expect(column).toContain('color: var(--muted);')
    expect(declarationsFor('.entry-budget')).not.toContain('display: block')
    expect(declarationsFor('.entry-budget.delta-negative')).toContain('color: var(--negative);')
    // The narrow-viewport rule hides Typical and Δ, never the budget the old subtext showed everywhere.
    expect(css).not.toMatch(/entry-budget[^{}]*\{[^{}]*display: none/)
    // Below 720px it gives up its fixed width — AFTER the 120px rule, or the cascade would undo it.
    const narrow = '@media (max-width: 720px) { .entry-table .entry-budget-col { width: auto; } }'
    expect(css).toContain(narrow)
    expect(css.indexOf(narrow)).toBeGreaterThan(css.indexOf('.entry-table .entry-budget-col { width: 120px;'))
  })

  it('lets the sub-card frame the take-home', () => {
    expect(declarationsFor('.entry-take-home-card .entry-take-home')).toContain('margin: 0;')
    expect(declarationsFor('.entry-take-home-card > .meta-row')).toContain('margin: 0;')
  })
})
```

- [ ] **Step 2: Run both files to see them fail**

Run: `npx vitest run src/pages/MonthlyUpdatePage.test.tsx src/pages/monthlyUpdateCss.test.ts --minWorkers=1 --maxWorkers=2`

Expected: FAIL. The rewritten budget tests, the header test, both take-home sub-card tests and the new CSS pins fail. The exactly-typical test fails too: its `td.entry-delta` exists already, so it passes before the change. That is fine, because it guards the column move.

- [ ] **Step 3: The Spending markup**

In `src/pages/MonthlyUpdatePage.tsx` (the Spending step):

(a) **Take-home as the sub-card, and the rules line.** Replace

```tsx
            {people.length > 1 || (people.length > 0 && netPayByPerson !== undefined) ? (
              <TakeHomeInputs
                people={people} amounts={netPayByPerson} total={netPay} disabled={notBegun}
                onChange={next => {
                  setNetPayByPerson(next)
                  setNetPay(takeHomeStatus(next, people.map(person => person.id)).total)
                }}
                onClearLegacy={() => setNetPay('')}
              />
            ) : <div className="meta-row">
              <label>
                Household take-home
                <AmountInput
                  className={netPay.trim() === '' || isAmount(netPay) ? undefined : 'invalid'}
                  autoFocus
                  disabled={notBegun}
                  value={netPay}
                  onValueChange={next => { setNetPay(next); setNetPayByPerson(undefined) }}
                  placeholder="leave blank to skip"
                />
              </label>
            </div>}
```

with

```tsx
            {/* Take-home is the step's sub-card (2026-12-08 input pages redesign spec §3.2): the form
                grammar's accent-tinted card, titled, the month in its pill. Its insides are unchanged. */}
            <div className="form-subcard entry-take-home-card">
              <div className="form-subcard-head">
                <h3 className="form-subcard-title">Take-home pay</h3>
                <span className="form-pill">{monthNameOf(month)}</span>
              </div>
              {people.length > 1 || (people.length > 0 && netPayByPerson !== undefined) ? (
                <TakeHomeInputs
                  people={people} amounts={netPayByPerson} total={netPay} disabled={notBegun}
                  onChange={next => {
                    setNetPayByPerson(next)
                    setNetPay(takeHomeStatus(next, people.map(person => person.id)).total)
                  }}
                  onClearLegacy={() => setNetPay('')}
                />
              ) : <div className="meta-row">
                <label>
                  Household take-home
                  <AmountInput
                    className={netPay.trim() === '' || isAmount(netPay) ? undefined : 'invalid'}
                    autoFocus
                    disabled={notBegun}
                    value={netPay}
                    onValueChange={next => { setNetPay(next); setNetPayByPerson(undefined) }}
                    placeholder="leave blank to skip"
                  />
                </label>
              </div>}
            </div>
            {/* The entry rules, above the table they govern (spec §3.2). */}
            <p className="drill-hint form-rules">
              Type each category’s spend for {monthNameOf(month)}. A column pasted from a spreadsheet
              fills down from the box it lands in, in this order. A budget is a guide, never a limit.
            </p>
```

(b) **The column head.** Replace

```tsx
                  <th className="num entry-ref">Typical (3-mo median)</th>
                  <th className="num">{monthNameOf(month)}</th>
```

with

```tsx
                  <th className="num entry-ref">Typical (3-mo median)</th>
                  <th className="num entry-budget-col">Budget</th>
                  <th className="num">{monthNameOf(month)}</th>
```

(c) **The Budget cell.** Replace

```tsx
                      <td className="num entry-ref">
                        {typical === null ? '—' : formatCurrency(typical)}
                      </td>
                      <td className="num entry-cell-col">
                        <AmountInput
                          id={`amt-${category.id}`}
```

with

```tsx
                      <td className="num entry-ref">
                        {typical === null ? '—' : formatCurrency(typical)}
                      </td>
                      {/* The budget in its own column (spec §3.2; the 2026-08-24 budget spec §4.1's
                          subtext, moved): advice, never a gate. Over it, the figure turns negative
                          with the ▲ glyph and a hidden " — over budget" — glyph and words, never
                          colour alone (StatTile's grammar): the amount went UP past the budget. */}
                      <td className="num entry-budget-col">
                        {budget === undefined ? '—' : (
                          <span className={`entry-budget${overBudget ? ' delta-negative' : ''}`}>
                            {overBudget && <span aria-hidden="true">▲ </span>}
                            {formatCurrency(budget)}
                            {overBudget && <span className="visually-hidden"> — over budget</span>}
                          </span>
                        )}
                      </td>
                      <td className="num entry-cell-col">
                        <AmountInput
                          id={`amt-${category.id}`}
```

(d) **No subtext under the box.** Replace

```tsx
                        />
                        {budget !== undefined && (
                          <span className={`entry-budget${overBudget ? ' delta-negative' : ''}`}>
                            {/* Glyph + colour, never colour alone (StatTile's grammar):
                                the amount went UP past the budget — the bad direction. */}
                            {overBudget && <span aria-hidden="true">▲ </span>}
                            {`of ${formatCurrency(budget)}`}
                          </span>
                        )}
                      </td>
```

with

```tsx
                        />
                      </td>
```

- [ ] **Step 4: The Spending CSS**

In `src/pages/MonthlyUpdatePage.css`:

(a) Replace

```css
/* The budget subtext under the amount cell (2026-08-24 spec §4.1): advice, never a gate —
   muted within budget, negative-toned (with the ▲ glyph, never colour alone) when the
   typed amount exceeds it. The Δ-vs-typical column keeps its own independent signal. */
.entry-budget {
  display: block;
  margin-top: 2px;
  font-size: 0.7rem;
  text-align: right;
  color: var(--muted);
}

.entry-budget.delta-negative {
  color: var(--negative);
}
```

with

```css
/* The Budget column (2026-12-08 input pages redesign spec §3.2 — the 2026-08-24 spec §4.1 subtext,
   moved): advice, never a gate — muted within budget, negative-toned (with the ▲ glyph and hidden
   words, never colour alone) when the typed amount exceeds it. A column of its own, so every row is
   one box tall and the amounts line up; it stays at every width, as the subtext did. The
   Δ-vs-typical column keeps its own independent signal. */
.entry-table .entry-budget-col { width: 120px; color: var(--muted); }
/* Below 720px Typical and Δ hide (the media rule above) and the budget stays, giving up its fixed
   width: at 390 a 120px track beside the 160px box would crush the category names. HERE, after the
   rule it overrides — a media query adds no specificity, so earlier in the sheet it would lose. */
@media (max-width: 720px) { .entry-table .entry-budget-col { width: auto; } }
.entry-budget { font-variant-numeric: tabular-nums; }
.entry-budget.delta-negative { color: var(--negative); }
```

Do **not** put the `width: auto` override inside the existing `@media (max-width: 720px) { … }` block near line 221: that block comes before this rule in the sheet, and the later `width: 120px` would win.

(b) After the line `@container page (max-width: 640px) { .entry-take-home { grid-template-columns: minmax(0, 1fr); } }` add:

```css
/* Take-home as the Spending step's sub-card (spec §3.2): panels.css .form-subcard frames it, so its
   own outer margins go. */
.entry-take-home-card .entry-take-home,
.entry-take-home-card > .meta-row { margin: 0; }
```

- [ ] **Step 5: Run both files**

Run: `npx vitest run src/pages/MonthlyUpdatePage.test.tsx src/pages/monthlyUpdateCss.test.ts --minWorkers=1 --maxWorkers=2`

Expected: PASS, every test in both files.

- [ ] **Step 6: Types and lint**

Run: `npx tsc -p tsconfig.app.json --noEmit` and `npx eslint src/pages/MonthlyUpdatePage.tsx src/pages/MonthlyUpdatePage.test.tsx src/pages/monthlyUpdateCss.test.ts`

Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add src/pages/MonthlyUpdatePage.tsx src/pages/MonthlyUpdatePage.css src/pages/MonthlyUpdatePage.test.tsx src/pages/monthlyUpdateCss.test.ts
git commit -m "feat(monthly-spending): take-home as the step's sub-card, a rules line, the budget in a column of its own

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 5: The guide's copy

**Files:**
- Modify: `src/guide/content/pages-income.tsx`
- Modify: `src/guide/content/routines.tsx`
- Modify: `src/guide/guideContent.test.ts`

**The guide's own fences** (`guideContent.test.ts`) run on every change:
- every `**Label**` must be text that exists in the UI source;
- each step is at most 160 characters;
- a page card has at most 5 card-level watch lines.

- [ ] **Step 1: Pin the new copy (failing)**

In `src/guide/guideContent.test.ts`, add before `describe('guide content — required coverage (spec §5.4)', …)`:

```ts
// The input pages redesign (2026-12-08 spec §5): Taxes → Inputs is drawn as cards with the totals at
// their foot and no "derived" badge; the Balances step has a Jump to bar; the Spending step a Budget
// column. No line may still describe a badge or a budget "underneath".
describe('guide content — the input pages redesign (2026-12-08 spec §5)', () => {
  const taskText = (id: string) => {
    const task = allTasks.find(({ task }) => task.id === id)?.task
    expect(task, id).toBeDefined()
    return [...(task?.steps ?? []), ...(task?.watch ?? [])].join(' ')
  }

  it('Taxes → Inputs names its cards, and no line badges a derived row', () => {
    expect(taskText('taxes-inputs')).toContain('groups its lines into cards')
    expect(taskText('taxes-derived-rows')).toContain('its formula sits under its name')
    expect(taskText('season-inputs')).toContain('grouped into cards')
    for (const id of ['taxes-inputs', 'taxes-derived-rows', 'season-inputs']) {
      expect(taskText(id), id).not.toContain('badged')
    }
  })

  it('the monthly update names the Jump to bar and the Budget column', () => {
    expect(taskText('update-balances')).toContain('**Jump to**')
    expect(taskText('update-balances')).not.toContain('badged')
    expect(taskText('update-spending')).toContain('**Budget** column')
    expect(taskText('update-spending')).not.toContain('underneath')
  })
})
```

Run: `npx vitest run src/guide/guideContent.test.ts --minWorkers=1 --maxWorkers=2`

Expected: FAIL on both new tests.

- [ ] **Step 2: The copy**

In `src/guide/content/pages-income.tsx`:

(a) In task `taxes-inputs`, insert a second step after `'Type the line items under **Ordinary income**, **Deductions** and **Capital gains**.',`:

```ts
          'Each section groups its lines into cards; a total sits at its card’s foot.',
```

(b) In task `taxes-derived-rows`, replace the first step `'A row badged derived shows the server’s figure and has no box — hover it for the formula.',` with:

```ts
          'A computed line has no box: the figure is the server’s, and its formula sits under its name — a card’s total sits at its foot.',
```

In `src/guide/content/routines.tsx`:

(c) In task `update-balances`, replace the step `'Type into the component rows; a parent badged **derived** sums them and takes no typing.',` with:

```ts
          'Type into the component rows, set in under their parent; the parent sums them and takes no typing.',
```

and add a FIRST line to its `watch` array:

```ts
          'With two or more people, **Jump to** in the table’s sticky bar moves to a person and marks whose balances are on screen.',
```

(d) In task `update-spending`, replace the watch line `'A budgeted category shows its budget underneath and turns red when over — advisory, never a block.',` with:

```ts
          'A budgeted category shows its budget in the **Budget** column, red with ▲ when over — advisory, never a block.',
```

(e) In task `season-inputs`, replace the step `'The year’s line items. A row badged “derived” computes itself.',` with:

```ts
          'The year’s line items, grouped into cards. A line with no box computes itself; a card’s total sits at its foot.',
```

- [ ] **Step 3: Run the guide tests**

Run: `npx vitest run src/guide --minWorkers=1 --maxWorkers=2`

Expected: PASS. That includes the label fence (`Jump to` and `Budget` exist in MonthlyUpdatePage.tsx) and the 160-character step limit.

- [ ] **Step 4: Lint, then commit**

Run: `npx eslint src/guide/content/pages-income.tsx src/guide/content/routines.tsx src/guide/guideContent.test.ts` (expected: no output), then:

```bash
git add src/guide/content/pages-income.tsx src/guide/content/routines.tsx src/guide/guideContent.test.ts
git commit -m "docs(guide): the input pages redesign — the inputs' cards, the Jump to bar, the Budget column

Co-Authored-By: Claude <noreply@anthropic.com>"
```

---

## Task 6: Verification (the controller's — not an implementer task)

Every request against production is a **GET**. A non-GET is rejected twice over: by the dev proxy's `bypass` and by the browser route.

**6.1 Setup**
- The ssh tunnel to production serves `https://127.0.0.1:18443` (background task; do not start a second one).
- Check the read-only token from the survey with one GET. If it has expired, mint a fresh one for at least 360 minutes per the prod census recipe (memory), and delete it afterwards.
- Write a scratchpad Vite wrapper config. It imports the worktree's `vite.config.ts` and overrides `server.proxy['/api']` to `{ target: 'https://127.0.0.1:18443', changeOrigin: true, secure: false, bypass: (req) => (req.method === 'GET' || req.method === 'HEAD' ? undefined : false) }`. It also sets a scratchpad `cacheDir`, because the worktree's node_modules is a junction to main's, and two servers must not share one `.vite` cache.
- Write a second wrapper for the main checkout (base 3bf1b8fd = this branch's base): the same overrides, its own cacheDir and port.
- Playwright (Edge, the survey script's pattern) aborts every non-GET request and lists what it blocked. The list must be empty, or contain only blocked writes the pages attempt on their own (none are expected).

**6.2 Tax tables — pixel identity (T1's invariant).**
- Shots: `/taxes?section=tables` for 2025 and 2026, each status tab that has tables, main against branch.
- Each at 1440 and 1280, dark and light, both densities (the `density` preference).
- They must be byte-identical PNGs. Any difference is a T1 defect: find it and fix it.

**6.3 Taxes → Inputs — data smoke.** For 2025 (single) and 2026 (split), at 1440, 1280 and 390:
- For every item of `GET /api/taxes/{year}/inputs`, the element `#tax-input-<key>[:<person>]` exists.
- It shows the API's value in its unit: a box's blurred echo, or an output's text.
- Its closest `[data-tax-card]` is the card `cardsOf` assigns.
- Its accessible name equals `cellLabel` (the full server label, plus the person on a split year).
- No figure is missing and none is extra.
- Then review the shots by eye.
- **At 390 on the split year,** the two 120px tracks leave each label about 35px. The old flat grid was wider than the screen there, so this is not a regression. If the labels are illegible, add a narrow-container rule that puts each line's label on its own row above the boxes, with a pin, as a follow-up commit.

**6.4 Calibrate the weights.**
- In Edge at 1440, read each `.tax-card`'s height for both years at both densities.
- Fit `CARD`, `NOTE`, `HEAD_BOX`, `ROW`, `COMPUTED`, `ROW_NOTE` and `TOTAL` so that, for every section, year, density and width (1440 and 1280), `balancedSplit(weights, CARD_GAP)` chooses the split that `balancedSplit(measured heights, CARD_GAP)` chooses.
- Rewrite the constants' comment with what was measured, and commit as `fix(tax-inputs): calibrate the card weights on measured heights`.

**6.5 Monthly update — figures before and after.**
- Use main against branch, on the default due month and one closed month: Balances and Spending.
- Collect the multiset of (row name → every figure and box value in the row).
- They must be identical, except that the budget text loses its "of " prefix. Before is "of $X" under the box; after is "$X" in its column.
- Shots at 1440, 1280 and 390, dark and light.
- Check by eye:
  - the cue row's right edge sits under the amount box;
  - the guide rule runs under each parent's name;
  - the Jump to bar presses the right person as the page scrolls;
  - the 390 width keeps the Budget column, and neither step's table is wider than its card
    (`scrollWidth <= clientWidth` on the card). If Spending overflows, narrow the amount column
    below 720px, with a pin, as a follow-up commit;
  - at 390 the Balances cue row (which spans the hidden reference column) still ends under the
    amount box.

**6.6 Gates.**
- `npx vitest run --minWorkers=1 --maxWorkers=2` — full suite, no dev server running.
- `npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.node.json --noEmit`.
- `npx eslint .`
- `npx vite build`
- The leak scan (`scratchpad/filing/leak_scan.py`) over the branch's diff and its new files.

**6.7 Whole-branch review.** Run a final code review of `main..feat/inputs-redesign` against this plan and the spec. Fix what it confirms.

**6.8 Report, then stop.**
- Report to the user. Pushing and deploying need the user's fresh OK.
- Clean up afterwards:
  - stop the tunnel task;
  - kill any leftover ssh or vite by PID;
  - delete the token file, and the token on the server if one was minted.
