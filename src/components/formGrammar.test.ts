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
