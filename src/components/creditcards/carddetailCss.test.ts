import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (tableScrollCss.test.ts's idiom); the equal bottoms are measured
// in Edge (2026-09-25 polish spec §3.1).
const CSS = readFileSync(path.join(__dirname, 'carddetail.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

describe('card detail — the credits card beside the credit-line chart (carddetail.css)', () => {
  // PCC-28: the two cards ended 20–44px apart. The chart card now fills its row (ChartCard `fill`);
  // its non-chart partner is stretched by the grid, and pins its add row to its foot.
  it('lays the credits card out as a column with the add-credit row pinned to its foot', () => {
    expect(CSS).toContain('.card-detail .card-grid > .card { display: flex; flex-direction: column; }')
    expect(CSS).toContain('.card-detail .card-grid > .card > .credit-add { margin-top: auto; padding-top: 0.6rem; }')
  })

  // As a column its children's margins no longer collapse: "No credits tracked." and "No multipliers
  // yet" gained ~13px above and ~10px below (review). The note keeps its own 1.5rem padding for air.
  it('drops the empty notes’ margins inside the column, where they would no longer collapse', () => {
    expect(CSS).toContain('.card-detail .card-grid > .card > .empty-note { margin: 0; }')
  })
})

// A deleted credit line rolls up and the lines below glide (2026-12-09 dialog polish spec §9.1, D46): a
// collapsed border is painted by the table, so a moving row would leave its hairline behind. The resting
// table is compared before and after in Edge at 1440px, both themes: it must not change.
describe('card detail — the credit lines move (2026-12-09 dialog polish spec §9.1, D46)', () => {
  it('gives every cell its own border, with no spacing, outranking .data-table’s collapse', () => {
    expect(CSS).toContain('table.limit-table { border-collapse: separate; border-spacing: 0; }')
  })

  it('keeps the pinned actions header free of the hairline the collapsed table never painted', () => {
    expect(CSS).toContain('table.limit-table:has(td.row-actions) th:last-child { box-shadow: -1px 0 0 transparent; }')
  })
})
