import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (surfaceGrammar.test.ts's idiom): a pin survives a re-indent
// and a comment moving, and fails only when a declaration actually changes. jsdom computes none of
// this — no layout, no :hover, no :focus-visible — so the rules themselves are what is pinned.
const PANELS = readFileSync(path.join(__dirname, 'panels.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

/**
 * Every block the flattened sheet opens: its head (a selector list, or an at-rule's prelude) and
 * the heads of the blocks it sits inside, outermost first — `[]` for a rule at the top level.
 */
function blocks(css: string): { head: string; within: string[] }[] {
  const found: { head: string; within: string[] }[] = []
  const open: string[] = []
  let start = 0
  for (let i = 0; i < css.length; i += 1) {
    const char = css[i]
    if (char === '{') {
      const head = css.slice(start, i).trim()
      found.push({ head, within: [...open] })
      open.push(head)
    } else if (char === '}') {
      open.pop()
    }
    // A head starts after the last brace or semicolon: the end of a block, a rule or a declaration.
    if (char === '{' || char === '}' || char === ';') start = i + 1
  }
  return found
}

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
  // than every rule naming .drill-hint bare — `.drill-hint {`, or in a list, `.drill-hint,` and
  // `, .drill-hint {`, at the top level or in an at-rule — for its margin to win on the element both
  // classes are on. A scoped `.x .drill-hint` outranks both wherever it sits, so only the bare ones
  // are ordered against; and the check means something only if it finds one.
  it('sets the rules line after every bare .drill-hint rule, so its margin wins', () => {
    expect(PANELS).toContain('.form-rules { max-width: 110ch; margin: 0; }')
    const bare = Array.from(PANELS.matchAll(/(?<=(?:^|[{},])\s*)\.drill-hint(?=\s*[{,])/g), (match) => match.index)
    expect(bare.length, 'a bare .drill-hint rule').toBeGreaterThan(0)
    expect(PANELS.indexOf('.form-rules {')).toBeGreaterThan(Math.max(...bare))
  })

  it('starts search text at the leading edge and separates it from the native clear control', () => {
    expect(PANELS).toContain('input.field-input[type="search"] { text-align: start; font-family: var(--font-ui, inherit); }')
    expect(PANELS).toContain('input.field-input[type="search"]::-webkit-search-cancel-button { margin-inline-start: 0.55rem;')
    expect(PANELS).toMatch(/\.field-input \{[^}]*text-align: right;/)
  })

  it('draws the control band, its label and its larger segmented control', () => {
    expect(PANELS).toContain(
      '.form-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 0.6rem 0.9rem; margin: 0.35rem 0 1rem; padding: 0.65rem 0.85rem; border: 1px solid var(--border); border-radius: 10px; background: var(--surface-2); }',
    )
    expect(PANELS).toContain('.form-bar-head { display: inline-flex; align-items: center; gap: 0.3rem; }')
    expect(PANELS).toContain('.form-bar-label { font-size: 0.85rem; font-weight: 600; color: var(--text); }')
    expect(PANELS).toContain('.segmented.form-tabs { flex-wrap: wrap; background: var(--surface); }')
    expect(PANELS).toContain('.segmented.form-tabs button { padding: 0.45rem 0.95rem; font-size: 0.88rem; }')
    expect(PANELS).toContain('.segmented.form-tabs .busy-button { max-width: 100%; justify-content: center; }')
    expect(PANELS).toContain('.segmented.form-tabs .busy-button-label { flex-wrap: wrap; white-space: normal; justify-content: center; }')
    expect(PANELS).toContain('.segmented.form-tabs button:not(.active, [aria-current="location"]):hover { color: var(--text); }')
  })

  // The button paints itself (a group drawing this look passes animateIndicator={false}). Naming
  // `.segmented` in each selector outranks shell.css's and this sheet's `.segmented button` rules,
  // whatever order the sheets load in. A scroll-spy's aria-current="location" counts as pressed too.
  it('paints the pressed tab in the accent, in the accent’s own ink, and rings its focus in that ink', () => {
    expect(PANELS).toContain(
      '.segmented.form-tabs:not(.segmented-sliding) button.active, .segmented.form-tabs button[aria-current="location"] { background: var(--accent); color: var(--on-accent); }',
    )
    expect(PANELS).toContain(
      '.segmented.form-tabs:not(.segmented-sliding) button.active:focus-visible, .segmented.form-tabs button[aria-current="location"]:focus-visible { outline-color: var(--on-accent); outline-offset: -4px; }',
    )
    expect(PANELS).not.toMatch(/(^|[^.\w-])\.form-tabs/)
  })

  it('leaves an animated status selector free to use the shared indicator and keyboard focus ring', () => {
    expect(PANELS).not.toContain('.segmented-sliding.form-tabs > .segmented-indicator { display: none; }')
    expect(PANELS).not.toContain('.segmented-sliding.form-tabs[data-indicator-ready] > button.active')
    expect(PANELS).not.toContain('.segmented.form-tabs button.active')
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

  // The inset form (2026-12-08 manage tabs redesign spec §2): a manage card's add/edit form under
  // its list, opened on demand. Closed is the `hidden` attribute, which must beat the `display` a page
  // gives its form whatever that rule's specificity or place — hence the one !important.
  it('hides a closed inset whatever display its page gives the form', () => {
    expect(PANELS).toContain('.form-inset[hidden] { display: none !important; }')
  })

  // Every inset form opens in a dialog now (2026-12-09 dialog surfaces, D26): the dialog is its frame,
  // so the raised fill an inset placed straight in a card wore is gone with its last caller.
  it('keeps no raised inset: every inset form opens in a dialog, which is its frame (D26)', () => {
    expect(PANELS).not.toContain('.form-inset-raised')
  })

  it('heads an inset with its title and its mode in muted words', () => {
    expect(PANELS).toContain(
      '.form-inset-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0.2rem 0.6rem; margin-bottom: 0.75rem; }',
    )
    expect(PANELS).toContain('.form-inset-mode { font-size: 0.76rem; color: var(--muted); }')
  })

  it('groups the fields under small captions, in a grid of 11rem columns aligned at their tops', () => {
    expect(PANELS).toContain('.form-group { margin: 0; padding: 0; border: 0; min-width: 0; }')
    expect(PANELS).toContain('.form-group + .form-group { margin-top: 0.85rem; }')
    expect(PANELS).toContain(
      '.form-group-title { margin: 0 0 0.35rem; padding: 0; font-size: 0.72rem; font-weight: 600; color: var(--muted); }',
    )
    expect(PANELS).toContain(
      '.form-fields { display: grid; grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr)); gap: 0.6rem 0.9rem; align-items: start; }',
    )
  })

  it('stacks a sentence-case label over its box, with a note under it and a full-width variant', () => {
    expect(PANELS).toContain(
      '.form-field { display: flex; flex-direction: column; gap: 0.3rem; min-width: 0; font-size: 0.78rem; color: var(--muted); }',
    )
    expect(PANELS).toContain('.form-field-wide { grid-column: 1 / -1; }')
    expect(PANELS).toContain('.form-field-note { margin: 0; font-size: 0.74rem; line-height: 1.35; color: var(--muted); }')
  })

  // One height for every box but a textarea — the tallest a box draws on its own, a date or a picker
  // in the UI font (34.8px in Edge). Figures keep .field-input's right-aligned monospace: each carries
  // an inputmode (AmountInput's decimal, a count's numeric), so only dates, words and pickers move.
  it('gives every box in an inset one height, and its dates, words and pickers the UI font', () => {
    expect(PANELS).toContain('.form-inset .field-input:not(textarea) { height: 2.2rem; }')
    expect(PANELS).toContain(
      '.form-inset input.field-input:not([inputmode]), .form-inset select.field-input, .form-inset textarea.field-input { text-align: start; font-family: inherit; }',
    )
  })

  it('lays the inset’s foot in one wrapping row, and sets the slot’s row under its list', () => {
    expect(PANELS).toContain(
      '.form-inset-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.75rem; margin-top: 0.9rem; }',
    )
    expect(PANELS).toContain('.form-add-row { margin-top: 0.6rem; }')
    // The form no longer stands in its slot's place under the list: it opens in a dialog (D26).
    expect(PANELS).not.toContain('.form-add-row + .form-inset')
  })

  // A refusal's banner keeps a 0.75rem margin everywhere else: inline in the foot's row, its margin
  // box stood the row 63px tall around 36px buttons (measured in Edge, 2026-12-09 Cards review).
  it('gives a refused save’s banner in the foot a line of its own, with no margin', () => {
    expect(PANELS).toContain('.form-inset-foot .error-banner { flex-basis: 100%; margin: 0; }')
  })

  // The grammar follows the scrims' `@supports (animation-timeline: scroll())` block, the last in the
  // sheet, and must not fall inside it: a browser with no scroll timeline would drop the whole grammar
  // there, while every pin above still passed. Its one nested block is the stacks' container query.
  it('sits at the top level of the sheet, outside the @supports block before it', () => {
    const grammar = blocks(PANELS).filter(({ head }) => head.includes('.form-'))
    expect(grammar.length).toBeGreaterThan(0)
    for (const { head, within } of grammar) {
      const stacksQuery = head === '.form-columns' && within.length > 0
      expect(within, head).toEqual(stacksQuery ? ['@container page (max-width: 899px)'] : [])
    }
  })
})
