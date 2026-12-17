import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/** Comments first, over the WHOLE file (settingsCss.test.ts's rule): a `}` parked inside a
 *  multi-line comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

const css = stripComments(readFileSync(path.resolve(__dirname, 'MonthlyUpdatePage.css'), 'utf8'))

/** Every declaration of `selector` — a rule split across two blocks (the footer's is) answers as one. */
function declarationsFor(selector: string): string {
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) =>
    selectors.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).includes(selector),
  )
  if (blocks.length === 0) throw new Error(`no ${selector} rule`)
  return blocks.map((m) => m[2]).join(' ')
}

describe('MonthlyUpdatePage.css — the Review footer (batch 2 final verification D6)', () => {
  // Beside the buttons, the gate sentence wrapped against "Save progress" once the primary read
  // "Save and close September" (1280 and 1600). It takes a line of its own now, right-aligned
  // above the button row, and the actions keep the right edge on whichever line they land. jsdom
  // computes no layout, so the rules are what can be pinned; the page test pins the order.
  it('gives the gate sentence a line of its own above right-aligned buttons', () => {
    expect(declarationsFor('.wizard-footer')).toContain('flex-wrap: wrap;')
    const note = declarationsFor('.wizard-footer-note')
    expect(note).toContain('flex: 1 0 100%;')
    expect(note).toContain('text-align: right;')
    expect(declarationsFor('.wizard-footer-actions')).toContain('margin-left: auto;')
  })
})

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

  // 2026-12-17 account connections spec §12.2–§12.3: the source mark is quiet text beside the name —
  // muted, smaller, never wrapped apart; a note says why a row was not read, in the advisory --warn
  // and in words. The summary line is the as-of line's register; the bulk action rides a part note.
  it('sets the source marks, the summary line and Use the readings in tokens', () => {
    const mark = declarationsFor('.entry-balances .entry-source')
    expect(mark).toContain('margin-inline-start: 0.5rem;')
    expect(mark).toContain('font-size: 0.75rem;')
    expect(mark).toContain('color: var(--muted);')
    expect(mark).toContain('white-space: nowrap;')
    const note = declarationsFor('.entry-balances .entry-source-note')
    expect(note).toContain('color: var(--warn);')
    expect(note).toContain('white-space: normal;')
    const line = declarationsFor('.entry-sources')
    expect(line).toContain('color: var(--muted);')
    expect(line).toContain('font-size: 0.85rem;')
    const readings = declarationsFor('.entry-readings')
    expect(readings).toContain('display: flex;')
    expect(readings).toContain('flex-wrap: wrap;')
  })

  it('spaces the rules line and the Notes box', () => {
    expect(declarationsFor('.monthly-update-page .form-rules')).toContain('margin-bottom: 0.75rem;')
    expect(declarationsFor('.meta-row.entry-notes')).toContain('margin: 0.9rem 0 0;')
  })
})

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

  // The marks (2026-12-17 spending from transactions spec §11.2) are buttons wearing the Balances step's
  // source mark: muted, smaller, on one line, with nothing of a button's fill or border; an underline,
  // never colour alone, says they can be pressed. Tokens only, so both themes hold.
  it('dresses the transaction marks as the source mark, and lays out the lines above the table', () => {
    for (const selector of ['.entry-spending .entry-source', '.entry-take-home-card .entry-source']) {
      const mark = declarationsFor(selector)
      expect(mark).toContain('margin-inline-start: 0.5rem;')
      expect(mark).toContain('font-size: 0.75rem;')
      expect(mark).toContain('color: var(--muted);')
      expect(mark).toContain('white-space: nowrap;')
      expect(mark).toContain('border: 0;')
      expect(mark).toContain('background: none;')
      expect(mark).toContain('text-decoration: underline dotted;')
      // font: inherit first, or the shorthand would undo the size.
      expect(mark.indexOf('font: inherit;')).toBeLessThan(mark.indexOf('font-size: 0.75rem;'))
      expect(mark).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    }
    expect(declarationsFor('.entry-spending .entry-source:hover')).toContain('color: var(--text);')
    expect(declarationsFor('.entry-take-home-source .entry-source')).toContain('margin-inline-start: 0;')
    const feed = declarationsFor('.entry-feed')
    expect(feed).toContain('display: flex;')
    expect(feed).toContain('flex-wrap: wrap;')
    expect(feed).toContain('color: var(--muted);')
    expect(feed).toContain('font-size: 0.85rem;')
    expect(declarationsFor('.entry-feed-attention')).toContain('color: var(--warn);')
    expect(declarationsFor('.entry-feed-lines p')).toContain('margin: 0;')
  })

  it('lets the sub-card frame the take-home', () => {
    expect(declarationsFor('.entry-take-home-card .entry-take-home')).toContain('margin: 0;')
    expect(declarationsFor('.entry-take-home-card > .meta-row')).toContain('margin: 0;')
  })

  // Measured on production data (2026-12-08). Under a ~990px window the fixed tracks crushed Spending's
  // boxes (33px at 768), so the page container's width decides; the sidebar never collapses.
  it('lets the reference columns give way before the boxes at mid widths, hiding nothing', () => {
    const mid = css.indexOf('@container page (max-width: 699px)')
    const narrow = css.indexOf('@container page (max-width: 519px)')
    expect(mid).toBeGreaterThan(-1)
    expect(narrow).toBeGreaterThan(mid)
    const block = (at: number) => css.slice(at, css.indexOf('\n}', at))
    const references = String.raw`\.entry-table \.entry-ref,\s*\.entry-table \.entry-delta,\s*\.entry-table \.entry-budget-col`
    expect(block(mid)).toMatch(new RegExp(`${references} \\{ width: auto; \\}`))
    expect(block(mid)).toContain('.entry-table td, .entry-table th { padding-inline: 0.4rem; }')
    expect(block(narrow)).toMatch(new RegExp(`${references} \\{ font-size: 0.75rem; \\}`))
    expect(block(narrow)).toContain('.entry-table td, .entry-table th { padding-inline: 0.3rem; }')
    expect(block(narrow)).toContain('.entry-table .entry-cell-col input { padding-inline: 0.3rem; }')
    // These come after every rule they override, because a container query adds no specificity.
    for (const fixed of [
      '.entry-table td, .entry-table th { padding: 0.3rem 0.6rem; }',
      '.entry-table .entry-ref, .entry-table .entry-delta { width: 130px;',
      '.entry-table .entry-budget-col { width: 120px;',
    ]) {
      expect(css.indexOf(fixed), fixed).toBeGreaterThan(-1)
      expect(mid, fixed).toBeGreaterThan(css.indexOf(fixed))
    }
    // Nothing hides here: neither block sets a display.
    expect(block(mid) + block(narrow)).not.toContain('display')
  })
})
