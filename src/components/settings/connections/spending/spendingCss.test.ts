import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The Spending card's rules in settings.css (spending-from-transactions spec §10). jsdom draws
// nothing, so what the card leans on is pinned as text: nothing wider than the card at 390 px, a
// difference marked by weight (its words carry it too), and tokens only.

/** Comments first, over the whole file: a `}` inside a comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Every declaration of `selector`, concatenated (settingsCss.test.ts's helper). */
function declarationsFor(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const blocks = [...stripComments(css).matchAll(new RegExp(`(?<=^|[,{}])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
  if (blocks.length === 0) throw new Error(`no ${selector} block`)
  return blocks.map((m) => m[1]).join(' ')
}

const settings = readFileSync(path.resolve(__dirname, '../../settings.css'), 'utf8')
const section = (() => {
  const start = settings.indexOf('/* --- Spending from transactions')
  if (start < 0) throw new Error('no Spending section')
  return settings.slice(start)
})()

describe('settings.css — the Spending card', () => {
  it('keeps the card’s body inside the card: it may shrink, and long words break', () => {
    const body = declarationsFor(section, '.connections-spending-body')
    expect(body).toContain('display: grid;')
    expect(body).toContain('min-width: 0;')
    // Its one column may shrink below its widest part, so a wide table scrolls in its box instead of
    // widening the card (the category list did, by 27px on a 390px phone).
    expect(body).toContain('grid-template-columns: minmax(0, 1fr);')
    const head = declarationsFor(section, '.connections-spending-head')
    expect(head).toContain('overflow-wrap: anywhere;')
    expect(head).toContain('margin: 0;')
  })

  it('scrolls a wide table sideways inside its own box, never the page', () => {
    const box = declarationsFor(section, '.connections-spending .settings-scroll')
    expect(box).toContain('overflow-x: auto;')
    expect(box).toContain('max-width: 100%;')
    // …and a cell's visually hidden words are clipped with their row, not hung off the page.
    expect(box).toContain('position: relative;')
    // The shared box keeps its own cap and its vertical scroll.
    const shared = declarationsFor(settings, '.settings-scroll')
    expect(shared).toContain('max-height: 420px;')
    expect(shared).toContain('overflow-y: auto;')
  })

  it('never lets a select grow wider than its cell', () => {
    const select = declarationsFor(section, '.connections-spending select.field-input')
    expect(select).toContain('width: auto;')
    expect(select).toContain('max-width: min(16rem, 100%);')
  })

  it('marks a difference by weight, and keeps each figure pair on one line', () => {
    expect(declarationsFor(section, '.connections-compare-differs')).toContain('font-weight: 600;')
    expect(declarationsFor(section, '.connections-compare-table .num')).toContain('white-space: nowrap;')
  })

  it('reads the switch box in the accent, as the Recording switches do', () => {
    expect(declarationsFor(section, ".connections-counts-table input[type='checkbox']")).toContain('accent-color: var(--accent);')
  })

  it('gives the category list’s group rows the coverage table’s lead-in', () => {
    expect(declarationsFor(section, '.data-table.connections-map-table tbody > tr.accounts-group-row > th')).toContain(
      'padding-top: 0.9rem;',
    )
  })

  it('draws the section with colour tokens only', () => {
    expect(stripComments(section)).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i)
  })
})
