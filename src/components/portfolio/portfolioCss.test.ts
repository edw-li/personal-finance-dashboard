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

  it('gives Save price and Cancel the actions cell’s button look, spacing and focus ring', () => {
    expect(CSS).toContain('.row-actions button, .price-form button { margin-right: 6px; }')
    expect(CSS).toContain(
      '.form-actions button, .row-actions button, .price-form button { border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); color: var(--text); font-size: 0.85rem; padding: 0.35rem 0.75rem; cursor: pointer; }',
    )
    expect(CSS).toContain('.form-actions button:hover, .row-actions button:hover, .price-form button:hover { border-color: var(--muted); }')
    expect(CSS).toContain(
      '.form-actions button:disabled, .row-actions button:disabled, .price-form button:disabled { opacity: 0.5; cursor: not-allowed; }',
    )
    expect(CSS).toContain(
      '.row-actions button:focus-visible, .price-form button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }',
    )
  })
})
