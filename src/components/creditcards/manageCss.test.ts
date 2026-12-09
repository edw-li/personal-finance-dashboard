import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Credit cards → Manage drawn with the form grammar (2026-12-08 manage tabs redesign spec §3.3).
// Comments come out over the WHOLE file first (settingsCss.test.ts's rule: a `}` inside a comment
// would otherwise cut a block short); `flat` then folds the whitespace (tableScrollCss.test.ts's
// idiom), so a pinned rule reads as one line.
const sheet = (file: string) => readFileSync(path.join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const flat = (css: string) => css.replace(/\s+/g, ' ')
const ROSTER = sheet('roster.css')
const CATEGORIES = sheet('categories.css')
const PAGE = sheet('../../pages/CreditCardsPage.css')

/** Every selector a sheet styles, one entry per selector in a list, whitespace folded. A rule
 *  inside an @media block counts too, so a media query's leftover rule is found as well. */
const selectorsOf = (css: string): string[] =>
  [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(([, selectors]) =>
    selectors.split(',').map((selector) => selector.trim().replace(/\s+/g, ' ')),
  )

describe('roster.css — the card form is an inset now (spec §1.3, §3.3)', () => {
  it('keeps nothing of the old form but the gap the slot keeps above itself', () => {
    expect(selectorsOf(ROSTER).filter((selector) => selector.includes('roster-form'))).toEqual(['.roster-form'])
    expect(flat(ROSTER)).toContain('.roster-form { margin-top: 0.6rem; }')
    expect(ROSTER).not.toContain('@media')
  })

  it('keeps the table’s own rules', () => {
    expect(flat(ROSTER)).toContain('.roster-table .roster-actions { display: flex; gap: 0.4rem; }')
    expect(flat(ROSTER)).toContain('.roster-table .row-actions .button { padding: 0.3rem 0.6rem; font-size: 0.78rem; }')
    expect(flat(ROSTER)).toContain('.roster-table tr.is-editing td { background: var(--surface-2); }')
  })
})

describe('CreditCardsPage.css — the page-wide word-box rule stays', () => {
  // The inset grammar covers the two Manage forms, but the card detail's Credit label and Limit note
  // boxes and the rewards matrix's Condition note still read as words through this rule.
  it('still left-aligns the page’s word boxes and pickers in the UI font', () => {
    expect(flat(PAGE)).toContain(
      '.credit-cards-page input.field-input:not([inputmode]):not([type]), .credit-cards-page select.field-input { text-align: left; font-family: inherit; }',
    )
  })
})

describe('categories.css — the category form is an inset now (spec §1.3, §3.3)', () => {
  it('keeps nothing of the old form but the gap the slot keeps above itself', () => {
    expect(selectorsOf(CATEGORIES).filter((selector) => selector.includes('categories-form'))).toEqual(['.categories-form'])
    expect(flat(CATEGORIES)).toContain('.categories-form { margin-top: 0.6rem; }')
  })
})

describe('categories.css — the table’s own fixes (spec §3.3)', () => {
  it('lays the row buttons out in an inner box, leaving the cell a table cell (56081b94’s roster rule)', () => {
    expect(flat(CATEGORIES)).toContain('.categories-table .categories-actions { display: flex; gap: 0.4rem; }')
    expect(selectorsOf(CATEGORIES)).not.toContain('.categories-table .row-actions')
    expect(flat(CATEGORIES)).toContain('.categories-table .row-actions .button { padding: 0.3rem 0.6rem; font-size: 0.78rem; }')
  })

  it('puts the weight caption on a line of its own in the UI font, and the Weight header in that font too', () => {
    expect(flat(CATEGORIES)).toContain(
      ".categories-table td .sub { display: block; color: var(--muted); font-family: system-ui, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 0.72rem; font-weight: 400; }",
    )
    expect(flat(CATEGORIES)).toContain('.categories-table th.num { font-family: inherit; }')
  })

  it('starts the status pill at its cell’s edge', () => {
    expect(flat(CATEGORIES)).toContain('.categories-table td .badge { margin-left: 0; }')
  })

  it('fades the cap’s foot while rows hide below it, as the table-scroll boxes do', () => {
    expect(flat(CATEGORIES)).toContain(
      ".categories-scroll::after { content: ''; position: sticky; left: 0; bottom: 0; z-index: 1; display: block; height: 28px; margin-top: -28px; pointer-events: none; background: linear-gradient(to bottom, transparent, var(--surface)); opacity: 0; }",
    )
    expect(flat(CATEGORIES)).toContain('.categories-scroll[data-scroll-more~="bottom"]::after { opacity: 1; }')
    expect(flat(CATEGORIES)).toContain(
      '@media (prefers-reduced-motion: no-preference) { .categories-scroll::after { transition: opacity var(--t-fast) var(--ease-out); } }',
    )
    expect(flat(CATEGORIES)).toContain('@media (forced-colors: active) { .categories-scroll::after { display: none; } }')
    expect(flat(CATEGORIES)).toContain('@media print { .categories-scroll::after { display: none; } }')
  })
})

describe('roster.css — the table’s own fixes (spec §3.3)', () => {
  it('sets the Limit header in the UI font and starts the status pill at its cell’s edge', () => {
    expect(flat(ROSTER)).toContain('.roster-table th.num { font-family: inherit; }')
    expect(flat(ROSTER)).toContain('.roster-table td .badge { margin-left: 0; }')
  })
})
