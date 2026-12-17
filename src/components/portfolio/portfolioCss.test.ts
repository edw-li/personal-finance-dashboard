import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments out, whitespace flattened (tableScrollCss.test.ts's idiom).
const CSS = readFileSync(path.join(__dirname, 'portfolio.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

describe('the manual-price form in its dialog (portfolio.css, dialog surfaces spec #15)', () => {
  // The dialog is portaled to <body>, so the rules that reached the form through its old actions cell
  // (`.row-actions …`) and table (`.port-table`'s 13px, inherited) are anchored on the form itself.
  it('bounds the Price box on the form, not on the actions cell it left', () => {
    expect(CSS).toContain('.price-form .price-mini { width: 12ch; }')
    expect(CSS).not.toContain('.row-actions .price-mini')
  })

  it('keeps the table’s 13px the form inherited inline', () => {
    expect(CSS).toContain('.price-form { font-size: 13px; }')
  })

  it('gives Save price and Cancel their button look, spacing and focus ring', () => {
    expect(CSS).toContain('.price-form button { margin-right: 6px; }')
    expect(CSS).toContain(
      '.form-actions button, .price-form button { border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); color: var(--text); font-size: 0.85rem; padding: 0.35rem 0.75rem; cursor: pointer; }',
    )
    expect(CSS).toContain('.form-actions button:hover, .price-form button:hover { border-color: var(--muted); }')
    expect(CSS).toContain(
      '.form-actions button:disabled, .price-form button:disabled { opacity: 0.5; cursor: not-allowed; }',
    )
    expect(CSS).toContain('.price-form button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }')
  })
})

// Quiet rows (2026-12-16 secondary tabs UX spec §3): the bare `.row-actions button` rules were globally bundled,
// so they reached every table's row buttons — and RowActions' kebab and menu items — on every page. They are
// gone; the two ledgers that leaned on them keep their dense Edit through a rule of their own.
describe('the ledgers’ row buttons (portfolio.css, spec §3)', () => {
  it('leaves no bare `.row-actions button` rule to leak into other tables', () => {
    expect(CSS).not.toMatch(/(^|[ ,{}])\.row-actions button/)
  })

  it('keeps the Securities and Transactions Edit at its dense size, and a finger’s height when narrow', () => {
    expect(CSS).toContain('.holdings-scroll .row-actions .row-action-primary { padding: 0.35rem 0.75rem; }')
    expect(CSS).toContain('@container page (width < 550px) { .trade-ledger .row-actions .row-action-primary { min-height: 2.25rem; } }')
    // The icon buttons' narrow sizing went with the icons: it would have widened the kebab past its square.
    expect(CSS).not.toContain('.trade-ledger .row-actions .button')
  })
})
