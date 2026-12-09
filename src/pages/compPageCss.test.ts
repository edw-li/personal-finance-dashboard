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

  it('lets an inset foot’s refusal take a line of its own, its buttons never breaking their words', () => {
    expect(declarationsFor('.comp-page .form-inset-foot .button')).toContain('white-space: nowrap;')
    const banner = declarationsFor('.comp-page .form-inset-foot .error-banner')
    expect(banner).toContain('flex-basis: 100%;')
    expect(banner).toContain('margin: 0;')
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

  it('draws the pinned actions’ hairline and cue inside the cell, where Edge paints them', () => {
    // Edge paints no OUTER box-shadow on a sticky cell in a collapsed table.
    expect(declarationsFor('.comp-page .data-table td.row-actions')).toContain(
      'box-shadow: inset 1px 0 0 var(--border);',
    )
    expect(() => declarationsFor('.comp-scroll[data-scroll-more~="right"] .data-table td.row-actions')).toThrow()
    // The cue that columns run on under the pinned actions: a shadow cast over the columns still to come.
    const cue = declarationsFor('.comp-scroll[data-scroll-more~="right"] .data-table td.row-actions::before')
    for (const declaration of [
      "content: '';",
      'position: absolute;',
      'top: 0;',
      'bottom: 0;',
      'left: -8px;',
      'width: 8px;',
      'background: linear-gradient(to left, rgb(var(--shadow)), transparent);',
      'pointer-events: none;',
    ]) {
      expect(cue, declaration).toContain(declaration)
    }
  })

  it('casts the pinned actions’ shadow from the header’s last cell too', () => {
    expect(
      declarationsFor('.comp-scroll[data-scroll-more~="right"] .data-table:has(td.row-actions) th:last-child'),
    ).toContain('box-shadow: -1px 0 0 var(--border), -8px 0 10px -6px rgb(var(--shadow));')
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
