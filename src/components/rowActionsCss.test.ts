import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Quiet rows (2026-12-16 secondary tabs UX spec §3). Comments out, whitespace flattened (chartToolsCss.test.ts's
// idiom). jsdom computes none of these rules; what they look like is checked in a browser, what they promise is
// pinned here.
const flat = (file: string) =>
  readFileSync(path.join(__dirname, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')

const SHEET = flat('rowActions.css')
const KEBAB = '.row-actions-group > .button.busy-button.row-action-more'
const ITEM = '.row-actions-group > .row-action-menu > .button.row-action-item'
const ruleOf = (selector: string) => {
  const at = SHEET.indexOf(`${selector} {`)
  expect(at, selector).toBeGreaterThanOrEqual(0)
  return SHEET.slice(at, SHEET.indexOf('}', at) + 1)
}

describe('rowActions.css — the cell and the row (spec §3.1)', () => {
  it('keeps the actions cell a real table cell: nothing here makes a td flex', () => {
    // Any depth inside the actions cell: Dividends keeps the group in its cell's glide block.
    const cell = ruleOf('td.row-actions:has(.row-actions-group)')
    expect(cell).toContain('width: 1%;')
    expect(cell).toContain('text-align: right;')
    expect(cell).toContain('vertical-align: middle;')
    expect(cell).toContain('white-space: nowrap;')
    expect(cell).not.toContain('display')
    expect(SHEET).not.toMatch(/td[^{]*\{[^}]*display: (inline-)?flex/)
  })

  // Anchored on the row's own actions cell, at any depth inside it (Dividends' glide block), so an outer
  // expansion row holding a nested table — Comp's review detail, ESPP's lot detail — never matches.
  it('washes the row on hover, focus within and while its menu is open — never a row in edit, lifted or leaving', () => {
    expect(SHEET).not.toContain('> td > .row-actions-group')
    expect(ruleOf(
      "tbody > tr:has(> td.row-actions .row-actions-group):is(:hover, :focus-within, :has(.row-action-menu:popover-open)):not(.is-editing, [data-reorder='lifted'], [data-leaving]) > td",
    )).toContain('background: var(--accent-wash);')
  })
})

describe('rowActions.css — the primary appears, the kebab stays quiet (spec §3.1)', () => {
  it('reveals the primary by opacity alone on hover, focus within and an open menu, and always under (hover: none)', () => {
    expect(ruleOf('.row-actions-group')).toContain('--row-action-shown: 0;')
    expect(ruleOf('tbody > tr:is(:hover, :focus-within, :has(.row-action-menu:popover-open)) .row-actions-group'))
      .toContain('--row-action-shown: 1;')
    expect(SHEET).toContain('@media (hover: none) { .row-actions-group { --row-action-shown: 1; } }')
    expect(ruleOf('.row-actions-group > .button.row-action-primary')).toContain('opacity: var(--row-action-shown);')
    expect(ruleOf(".row-actions-group > .button.row-action-primary[aria-disabled='true']:not([aria-busy='true'])"))
      .toContain('opacity: calc(var(--row-action-shown) * 0.5);')
  })

  it('moves only under reduced-motion: no-preference', () => {
    expect(SHEET).toContain(
      '@media (prefers-reduced-motion: no-preference) { .row-actions-group > .button.row-action-primary { transition: opacity var(--t-fast) var(--ease-out); } }',
    )
    expect(SHEET).toContain(
      `@media (prefers-reduced-motion: no-preference) { ${KEBAB} { transition: background-color var(--t-fast) var(--ease-out), color var(--t-fast) var(--ease-out); } }`,
    )
  })

  it('draws the kebab as a quiet 28px-wide icon, lit on hover, keyboard focus and while open', () => {
    const rest = ruleOf(KEBAB)
    for (const line of ['inline-size: 28px;', 'padding: 0;', 'margin: 0;', 'border: 1px solid transparent;',
      'background: transparent;', 'box-shadow: none;', 'color: var(--muted);']) expect(rest).toContain(line)
    expect(ruleOf(`${KEBAB}:is(:hover, :focus-visible)`)).toContain('background: var(--accent-wash);')
    expect(ruleOf(`${KEBAB}:has(+ .row-action-menu:popover-open)`))
      .toContain('background: color-mix(in srgb, var(--accent) 24%, var(--surface));')
    expect(ruleOf(`${KEBAB}[aria-busy='true'] .busy-button-label`)).toContain('display: none;')
  })

  // A 28px kebab beside a 27.6px Edit grew every row whose height comes from its actions cell by 0.4px
  // (measured at 1600). The group's height is the primary's; the kebab stretches to it — 31.2px beside
  // Transactions' Edit, a touch floor's height under (pointer: coarse) — and never sets it.
  it('never makes the row taller than its primary: the kebab takes the primary’s height', () => {
    expect(ruleOf('.row-actions-group')).toContain('align-items: stretch;')
    const rest = ruleOf(KEBAB)
    expect(rest).toContain('block-size: auto;')
    expect(rest).toContain('min-height: 0;')
    expect(rest).toContain('align-self: stretch;')
    expect(rest).toContain('align-items: center;')
    expect(rest).toContain('justify-content: center;')
    expect(rest).not.toContain('block-size: 28px;')
    // With no primary before it, nothing gives the group a height: the kebab keeps its 28px square.
    expect(ruleOf(`${KEBAB}:first-child`)).toContain('min-height: 28px;')
  })
})

// refined.css's hover lift (`.refined-page :is(…, .button:not(…)):hover { box-shadow: … }`, (0,4,0)) ties
// the kebab's and the items' rest rules: their lit states, (0,5,0) and up, hold the shadow off themselves,
// so no load order lifts them.
describe('rowActions.css — no hover lift in any load order', () => {
  it('holds box-shadow: none on the kebab’s hover, focus and open states and on a hovered or focused item', () => {
    for (const selector of [
      `${KEBAB}:is(:hover, :focus-visible)`,
      `${KEBAB}:has(+ .row-action-menu:popover-open)`,
      `${ITEM}:is(:hover, :focus-visible)`,
    ]) expect(ruleOf(selector), selector).toContain('box-shadow: none;')
  })
})

describe('rowActions.css — the menu’s touch floor', () => {
  // Pages' coarse-pointer row-button floors reach the items unevenly — ESPP's (0,3,0) loses to the items'
  // (0,4,0) rest, Credit cards' (0,5,1) wins — so the items carry one of their own at (0,6,1).
  it('gives every menu item a 2.75rem floor under (pointer: coarse), whatever the page', () => {
    expect(SHEET).toContain(
      '@media (pointer: coarse) { td.row-actions .row-actions-group > .row-action-menu:popover-open > .button.row-action-item { min-height: 2.75rem; } }',
    )
    expect(ruleOf(ITEM)).toContain('min-height: 2.1rem;')
  })
})

describe('rowActions.css — the menu (spec §3.2)', () => {
  it('draws the open menu as the roster popover’s box, its items as menu rows, the danger in --negative', () => {
    const box = ruleOf('@supports selector(:popover-open) { .row-action-menu:popover-open')
    expect(box).toContain('display: grid;')
    expect(box).toContain('border: 1px solid var(--border);')
    expect(box).toContain('box-shadow: 0 5px 15px rgb(var(--shadow));')
    expect(ruleOf(ITEM)).toContain('justify-content: flex-start;')
    expect(ruleOf(`${ITEM}:is(:hover, :focus-visible)`)).toContain('background: var(--accent-wash);')
    expect(ruleOf(`${ITEM}.row-action-danger`)).toContain('color: var(--negative);')
    expect(ruleOf('.row-action-separator')).toContain('height: 1px;')
  })

  it('anchors the menu under the kebab only where anchor positioning is (RowActions places it otherwise)', () => {
    expect(SHEET).toContain(
      '@supports (position-area: bottom span-left) { .row-action-menu:popover-open { inset: auto; margin: 0.25rem 0; position-area: bottom span-left; position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline; justify-self: end; } }',
    )
  })

  it('without the Popover API renders the items inline after the primary and hides the kebab', () => {
    expect(SHEET).toContain(
      `@supports not selector(:popover-open) { ${KEBAB}, .row-action-separator { display: none; } .row-action-menu { display: inline-flex; gap: 0.3rem; } .row-actions-group { --row-action-shown: 1; } }`,
    )
  })
})
