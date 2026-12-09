import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// CompPage.css read as text (monthlyUpdateCss.test.ts's technique): jsdom computes no layout, so the
// rules are what can be pinned; the panels' tests pin the markup they hang on.

/** Comments first, over the WHOLE file (settingsCss.test.ts's rule): a `}` parked inside a
 *  multi-line comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

const css = stripComments(readFileSync(path.resolve(__dirname, 'CompPage.css'), 'utf8'))

/** Every declaration of `selector` — a rule split across two blocks answers as one. */
function declarationsFor(selector: string): string {
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) =>
    selectors.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).includes(selector),
  )
  if (blocks.length === 0) throw new Error(`no ${selector} rule`)
  return blocks.map((m) => m[2]).join(' ')
}

describe('CompPage.css — Manage (2026-12-08 manage tabs redesign spec §3.2)', () => {
  it('gives a rules line back the room under it that it had as a plain hint', () => {
    expect(declarationsFor('.comp-page .form-rules')).toContain('margin-bottom: 0.5rem;')
  })

  it('ellipsises a review’s note inside its own 12rem cell, on one line', () => {
    const notes = declarationsFor('.comp-reviews .comp-notes-cell')
    expect(notes).toContain('max-width: 12rem;')
    // Never wrapped: a wrapped note made its row taller than the pinned actions beside it.
    expect(notes).not.toContain('white-space')
    expect(notes).not.toContain('overflow-wrap')
    expect(notes).not.toContain('min-width')
    // The ellipsis is the shared cell's, on the table's one line.
    const cell = declarationsFor('.comp-notes-cell')
    expect(cell).toContain('overflow: hidden;')
    expect(cell).toContain('text-overflow: ellipsis;')
    expect(declarationsFor('.comp-scroll .data-table')).toContain('white-space: nowrap;')
  })

  it('keeps an inset foot’s buttons from breaking their words, and leaves the refusal’s line to the grammar', () => {
    expect(declarationsFor('.comp-page .form-inset-foot .button')).toContain('white-space: nowrap;')
    // The refusal's own line is panels.css's now (.form-inset-foot .error-banner, formGrammar.test.ts),
    // for every inset's foot: a page copy here would only shadow it.
    expect(() => declarationsFor('.comp-page .form-inset-foot .error-banner')).toThrow()
  })

  it('keeps the actions cell a table cell, its buttons in an inner flex row', () => {
    // A td set to flex is boxed into an anonymous cell only as tall as its buttons: a taller row
    // left the cell's border, background and edge short of it.
    expect(() => declarationsFor('.comp-page .row-actions')).toThrow()
    const buttons = declarationsFor('.comp-page .comp-row-actions')
    expect(buttons).toContain('display: flex;')
    expect(buttons).toContain('gap: 0.4rem;')
    // The buttons' own size still reaches them through the inner row.
    expect(declarationsFor('.comp-page .row-actions .button')).toContain('padding: 0.3rem 0.6rem;')
  })

  it('draws the pinned actions’ hairline and cue inside the cells, header to last row, where Edge paints them', () => {
    // Edge paints no OUTER box-shadow on a sticky cell in a collapsed table — the header's last cell
    // included, so an outer shadow there never showed at all.
    const CUE = [
      "content: '';",
      'position: absolute;',
      'top: 0;',
      'bottom: 0;',
      'right: 100%;',
      'width: 1.75rem;',
      'background-color: inherit;',
      'mask-image: linear-gradient(to right, transparent, #000);',
      'pointer-events: none;',
    ]
    for (const cell of ['.data-table td.row-actions', '.data-table:has(td.row-actions) th:last-child']) {
      expect(declarationsFor(`.comp-page ${cell}`), cell).toContain('box-shadow: inset 1px 0 0 var(--border);')
      expect(() => declarationsFor(`.comp-scroll[data-scroll-more~="right"] ${cell}`), cell).toThrow()
      // The cue that columns run on under the pinned actions: the scroll-edge fade Paycheck's history
      // draws — the cell's own fill, faded in over the columns still to come.
      const cue = declarationsFor(`.comp-scroll[data-scroll-more~="right"] ${cell}::before`)
      for (const declaration of CUE) expect(cue, `${cell} ${declaration}`).toContain(declaration)
    }
  })

  it('drops the grid form the grant and exception insets replaced, keeping the review form’s rules', () => {
    for (const selector of [
      '.comp-form',
      '.comp-form label',
      '.comp-form .span-2',
      '.comp-form .span-2 .field-input',
      '.comp-form select.field-input',
      '.comp-form .comp-text',
    ]) {
      expect(() => declarationsFor(selector), selector).toThrow()
    }
    // The review form keeps its actions row and its word boxes.
    expect(declarationsFor('.comp-form-actions')).toContain('flex-wrap: wrap;')
    expect(declarationsFor('.comp-review-form .comp-text')).toContain('font-family: inherit;')
  })
})
