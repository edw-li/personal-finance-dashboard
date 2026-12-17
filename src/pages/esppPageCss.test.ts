import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// EsppPage.css read as text (monthlyUpdateCss.test.ts's technique): jsdom applies no stylesheet, so the
// rules are what can be pinned. EsppPage.test.tsx pins the markup they style.

/** Comments first, over the WHOLE file (settingsCss.test.ts's rule): a `}` parked inside a
 *  multi-line comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function blocksOf(file: string) {
  return [...stripComments(readFileSync(file, 'utf8')).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
    selectors: selectors.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
    body,
  }))
}

const page = blocksOf(path.resolve(__dirname, 'EsppPage.css'))
const components = blocksOf(path.resolve(__dirname, '../components/espp/espp.css'))

/** Every declaration of `selector` — a rule split across two blocks answers as one. */
function declarationsFor(selector: string, blocks = page): string {
  const found = blocks.filter((block) => block.selectors.includes(selector))
  if (found.length === 0) throw new Error(`no ${selector} rule`)
  return found.map((block) => block.body).join(' ')
}

// The lots, the offerings and the modeler's periods move rows (2026-12-09 dialog polish spec §9.1, D46): a
// delete rolls its row up, an add or an Undo grows one in, a Reset swaps a period's row. A collapsed border
// is painted by the table, so a moving row would leave its hairline behind. The resting tables are compared
// before and after in Edge at 1440px, both themes (the lane's screenshots): they must not change.
describe('EsppPage.css — the tables’ rows move (2026-12-09 dialog polish spec §9.1, D46)', () => {
  it('gives every cell its own border, with no spacing, so a moving row carries its hairline', () => {
    const table = declarationsFor('.espp-scroll .data-table')
    expect(table).toContain('border-collapse: separate;')
    expect(table).toContain('border-spacing: 0;')
    expect(table).toContain('white-space: nowrap;')
  })

  it('keeps the pinned cells free of the hairlines the collapsed table never painted', () => {
    // panels.css's box-shadows, kept as boxes but transparent: separate borders would paint them, and
    // `none` changed how Edge draws the identity column's text (measured).
    for (const cell of ['th.col-identity', 'td.col-identity']) {
      expect(declarationsFor(`.espp-scroll .data-table ${cell}`), cell).toContain('box-shadow: 1px 0 0 transparent;')
    }
    expect(declarationsFor('.espp-scroll .data-table:has(td.row-actions) th:last-child')).toContain(
      'box-shadow: -1px 0 0 transparent;',
    )
    // The actions cells are real table cells now (2026-12-16 secondary tabs UX spec §3.1): no rule sets
    // them to flex — RowActions' group lays the lots' and offerings' buttons out — and their own hairline
    // (panels.css), which separate borders paint, is still drawn: nothing here reaches it.
    expect(() => declarationsFor('.espp-page .row-actions')).toThrow()
    expect(declarationsFor('.espp-scroll .data-table td.row-actions')).toContain('position: static;')
    // A purchase period's card puts its lone Reset at the card's end without a flex cell.
    const card = declarationsFor('.period-cards .data-table td.row-actions')
    expect(card).toContain('text-align: end;')
    expect(card).not.toContain('justify-content: end;')
  })

  it('leaves one rule over a totals row, where the collapsed table merged two', () => {
    // espp.css rules a line over each totals row; the row above's own line is the one that stays.
    expect(declarationsFor('.espp-page tfoot .espp-totals td', components)).toContain('border-top: 1px solid var(--border);')
    expect(declarationsFor('.espp-scroll .data-table tfoot .espp-totals td')).toContain('border-top: 0;')
  })
})
