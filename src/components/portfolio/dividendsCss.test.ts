import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// tableScrollCss.test.ts's idiom: comments out, whitespace flattened, so a pin fails only when a
// declaration changes. jsdom computes none of these rules.
const CSS = readFileSync(path.join(__dirname, 'dividends.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

describe('the dividend ledger by month (dividends.css)', () => {
  // The automatic layout sized every column from the rows on screen, so opening or folding a month
  // moved the column headings; the box's scrollbar coming and going with the fold rescaled them too.
  it('fixes its columns and keeps the scrollbar lane, so no fold moves a heading', () => {
    expect(CSS).toContain('.dividend-table { table-layout: fixed; }')
    expect(CSS).toContain('.table-scroll.dividend-scroll { scrollbar-gutter: stable; }')
  })

  it('places a readable ledger beside the chart only when both panels fit', () => {
    expect(CSS).toContain('@container page (width >= 720px) { .dividend-workspace:has(> .chart-card-slot) { grid-template-columns: minmax(0, 1.4fr) minmax(355px, 1fr); }')
    expect(CSS).toContain('@container ledger (width < 340px)')
  })

  it('glides only where the browser can interpolate to auto and the reader allows motion', () => {
    const gate = CSS.indexOf(
      '@supports (interpolate-size: allow-keywords) { @media (prefers-reduced-motion: no-preference) {',
    )
    expect(gate).toBeGreaterThan(-1)
    expect(CSS.slice(0, gate)).not.toMatch(/is-entering|is-leaving|@starting-style/)
  })
})

// Quiet rows (2026-12-16 secondary tabs UX spec §3): an entry's Edit and kebab ride the actions cell's glide
// block (DividendsPanel's Cell); rowActions.css finds the group at any depth inside `td.row-actions`.
describe('an entry’s row actions (dividends.css, spec §3)', () => {
  it('leaves the row wash to rowActions.css: the ledger keeps no copy of it', () => {
    expect(CSS).not.toMatch(/tr\.dividend-entry:is\(:hover/)
    expect(CSS).not.toMatch(/\.dividend-table tbody > tr[^{]*\{ background: var\(--accent-wash\)/)
  })

  it('pads the row’s buttons without a margin rule of its own', () => {
    expect(CSS).toContain('.dividend-table .row-actions .button { padding: .35rem; }')
  })

  it('lays the group at the cell’s end, and stacks it when the ledger is narrow', () => {
    expect(CSS).toContain('.dividend-table .row-actions .dividend-cell { display: flex; align-items: center; justify-content: end; }')
    expect(CSS).toMatch(/@container ledger \(width < 340px\) \{[^}]*\}[^@]*\.dividend-table \.row-actions-group \{ flex-direction: column; align-items: end; \}/)
    // Stacked, the kebab is not beside the Edit it stretches to elsewhere (rowActions.css): it keeps its
    // 28px square, at the column's end. (0,5,0) beats rowActions.css's (0,4,0).
    expect(CSS).toMatch(
      /@container ledger \(width < 340px\) \{[^@]*\.dividend-table \.row-actions-group > \.button\.busy-button\.row-action-more \{ align-self: auto; block-size: 28px; \}/,
    )
  })

  it('leaves the Delete’s ink to the shared menu: no icon-button rules', () => {
    expect(CSS).not.toContain('[data-delete]')
  })
})
