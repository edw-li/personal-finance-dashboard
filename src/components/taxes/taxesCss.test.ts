import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (tableScrollCss.test.ts's idiom); the packed columns are measured
// in Edge (2026-09-25 polish spec §3.5).
const CSS = readFileSync(path.join(__dirname, 'taxes.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

describe('Tax tables in two independent columns (taxes.css)', () => {
  it('packs the tables in two stacks that end independently', () => {
    expect(CSS).toContain('.bracket-columns { display: flex; align-items: flex-start; gap: 1rem 2rem; }')
    expect(CSS).toContain('.bracket-column { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 1rem; }')
  })

  // Two columns down to 900px of PAGE — 1280 (≈990px) keeps two, the dock gets one.
  it('falls to one column below 900px of page, asked for by name', () => {
    expect(CSS).toContain('@container page (max-width: 899px) { .bracket-columns { flex-direction: column; align-items: stretch; } }')
  })

  it('retires the row grid', () => {
    expect(CSS).not.toContain('.bracket-grid')
  })
})

// jsdom computes no :focus-visible and no outline (focusCss.test.ts's note): the Filing status
// tables' focus stop and row headers are pinned here.
describe('the Filing status tables (taxes.css)', () => {
  it('rings a focused scroll box inset, in the accent, so a clipping Disclosure cannot cut it', () => {
    expect(CSS).toContain('.filing-table-scroll:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }')
  })

  it('reads the row headers as body text, and keeps the Total row’s label as bold as its figures', () => {
    expect(CSS).toContain(
      '.filing-table tbody th { font-size: inherit; font-weight: inherit; letter-spacing: normal; text-transform: none; color: inherit; }',
    )
    expect(CSS).toContain('.filing-table .filing-total-row :is(th, td) { font-weight: 600; }')
  })
})

// The recommended filing status in green (2026-12-08 spec §1): the tile, both pills and the column.
describe('the recommended filing status (taxes.css)', () => {
  it('borders and washes the recommended tile in the house green, and fills its pill', () => {
    expect(CSS).toContain(
      '.filing-recommended > .stat-tile { border-color: var(--positive); background: color-mix(in srgb, var(--positive) 7%, var(--surface)); }',
    )
    expect(CSS).toContain(
      '.filing-recommended .stat-badge { max-width: none; background: var(--positive); color: var(--on-accent); font-weight: 600; }',
    )
  })

  it('fills the header’s badge the same way, and washes the column with its Total in green', () => {
    expect(CSS).toMatch(/\.badge\.badge-recommended \{[^}]*border-color: var\(--positive\); background: var\(--positive\); color: var\(--on-accent\);/)
    expect(CSS).toContain('.filing-table .is-recommended { background: color-mix(in srgb, var(--positive) 7%, transparent); }')
    expect(CSS).toContain('.filing-table .filing-total-row td.is-recommended { color: var(--positive); }')
  })
})
