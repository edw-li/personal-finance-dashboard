import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// tableScrollCss.test.ts's idiom: comments out, whitespace flattened, so a pin fails only when a
// declaration changes. jsdom lays nothing out: the frozen account heading is held here as text.
const CSS = readFileSync(path.join(__dirname, 'positions.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')
const TABLE_SCROLL = readFileSync(path.join(__dirname, '..', 'tableScroll.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

describe('the Positions table (positions.css, spec §10.1)', () => {
  it('pins each account heading under the column header, as an opaque band with an edge', () => {
    expect(CSS).toContain(
      '.position-account-row > th, .position-account-row > td { position: sticky; top: var(--table-head-h, 0px); z-index: 1; background: var(--surface-2); box-shadow: 0 1px 0 var(--border); }',
    )
  })

  it('keeps the heading at the column header’s own layer, under its pinned corners', () => {
    expect(TABLE_SCROLL).toContain('.table-scroll > table > thead th { position: sticky; top: 0; z-index: 1;')
    expect(TABLE_SCROLL).toContain('.table-scroll > table:has(td.row-actions) > thead th:last-child { z-index: 2; }')
    expect(CSS.match(/z-index: (\d+)/g)).toEqual(['z-index: 1'])
  })

  it('keeps the heading’s action at the right edge with the lines’ own actions', () => {
    expect(CSS).toContain('.position-account-row > td:last-child { right: 0; }')
  })

  it('lands a focused line clear of both pinned rows', () => {
    expect(CSS).toContain(
      '.table-scroll > .positions-table > tbody > tr:not(.position-account-row) * { scroll-margin-top: calc(var(--table-head-h, 0px) + 2.5rem); }',
    )
  })

  it('keeps TableScroll’s default cap: no height of its own', () => {
    expect(CSS).not.toMatch(/max-height/)
  })

  it('carries a status in a mark as well as a colour', () => {
    expect(CSS).toContain('.position-status[data-tone="ok"] .position-status-mark { color: var(--positive); }')
    expect(CSS).toContain('.position-status[data-tone="warn"] { color: var(--warn); }')
  })

  it('uses tokens only, in both themes', () => {
    expect(CSS).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(CSS).not.toMatch(/rgba?\(|hsla?\(/)
  })
})
