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

describe('Vesting schedule', () => {
  it('stretches the grant panel beside the dates and stacks it above them on narrow screens', () => {
    expect(declarationsFor('.vest-grid')).toContain('align-items: stretch;')
    expect(css).toMatch(/@container page \(width <= 900px\)\s*\{\s*\.vest-grid\s*\{\s*grid-template-columns: minmax\(0, 1fr\);/)
    expect(declarationsFor('.vest-detail')).toContain('grid-row: 1;')
  })
})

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
    // Anchored on the two forms, not the page (2026-12-09 dialog surfaces spec §10.3): in a dialog the
    // forms sit outside .comp-page, where a page-scoped rule no longer reaches them. Same weight, (0,3,0).
    for (const form of ['.comp-grant-form', '.comp-exception-form']) {
      expect(declarationsFor(`${form} .form-inset-foot .button`), form).toContain('white-space: nowrap;')
      // The refusal's own line is panels.css's now (.form-inset-foot .error-banner, formGrammar.test.ts),
      // for every inset's foot: a page copy here would only shadow it.
      expect(() => declarationsFor(`${form} .form-inset-foot .error-banner`), form).toThrow()
    }
    expect(() => declarationsFor('.comp-page .form-inset-foot .button')).toThrow()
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

// The three forms open in dialogs (2026-12-09 dialog surfaces spec §4 #1–#3): portaled to <body>, out of
// .comp-page, so a rule scoped by the page no longer reaches them. Each that did is anchored on the form as
// well, at the same weight (spec §10.3); the controller compares the computed styles, inline against dialog.
describe('CompPage.css — the forms in dialogs (2026-12-09 dialog surfaces spec §10.3)', () => {
  it('gives the review form’s hints and asides the page’s look in its dialog: one rule, two anchors', () => {
    expect(declarationsFor('.comp-review-form .hint')).toBe(declarationsFor('.comp-page .hint'))
    expect(declarationsFor('.comp-review-form .sub')).toBe(declarationsFor('.comp-page .sub'))
    expect(declarationsFor('.comp-review-form .hint')).toContain('font-size: 0.75rem;')
    expect(declarationsFor('.comp-review-form .sub')).toContain('font-size: 11px;')
    // The checks box's hints keep their own margin: the same weight, later in the sheet.
    expect(declarationsFor('.comp-checks-box .hint')).toContain('margin: 0;')
    expect(css.indexOf('.comp-checks-box .hint')).toBeGreaterThan(css.indexOf('.comp-review-form .hint'))
  })

  it('lets the dialog frame the review form, its header carrying the form’s title', () => {
    // As dialog.css does for an inset (.dialog-body .form-inset): the dialog is the frame. Two classes,
    // so it outranks the form's own (0,1,0) frame in any load order.
    const frame = declarationsFor('.dialog-body .comp-review-form')
    for (const declaration of ['margin: 0;', 'padding: 0;', 'border: 0;', 'border-radius: 0;', 'background: none;']) {
      expect(frame, declaration).toContain(declaration)
    }
    // The header says "Record a comp review" or "Edit {label}" already (as .form-inset-head, M9); the
    // form keeps its heading for its own name (aria-labelledby).
    expect(declarationsFor('.dialog-body .comp-review-form-title')).toContain('display: none;')
    // On the page — outside a dialog — the form keeps its frame and title.
    expect(declarationsFor('.comp-review-form')).toContain('border: 1px solid var(--border);')
    expect(declarationsFor('.comp-review-form-title')).toContain('font-size: 0.95rem;')
    // Its grant rows are --surface tiles on the form's own --surface-2 on the page. On the dialog's
    // --surface they step up to --surface-2: the house grammar for a panel nested on --surface
    // (the raised inset's fill before forms moved into dialogs). Three classes, over the page rule's two.
    expect(declarationsFor('.dialog-body .comp-review-form .comp-grant-row')).toContain('background: var(--surface-2);')
    expect(declarationsFor('.comp-review-form .comp-grant-row')).toContain('background: var(--surface);')
  })
})

// Rows grow in and roll up, and the rows below glide (2026-12-09 dialog polish spec §9.1, D46): a collapsed
// border is painted by the table, so a moving row would leave its hairline behind. The resting table is
// compared before and after in Edge at 1440px, both themes (the lane's screenshots): it must not change.
describe('CompPage.css — rows that move (2026-12-09 dialog polish spec §9.1, D46)', () => {
  it('gives every cell its own border, with no spacing, so a moving row carries its hairline', () => {
    const table = declarationsFor('.comp-scroll .data-table')
    expect(table).toContain('border-collapse: separate;')
    expect(table).toContain('border-spacing: 0;')
    // The table's earlier rule still holds beside it.
    expect(table).toContain('white-space: nowrap;')
  })

  it('keeps the pinned identity column free of the hairline the collapsed table never painted', () => {
    // panels.css's 1px box-shadow, kept as a box but transparent: separate borders would paint it.
    for (const cell of ['th.col-identity', 'td.col-identity']) {
      expect(declarationsFor(`.comp-scroll .data-table ${cell}`), cell).toContain('box-shadow: 1px 0 0 transparent;')
    }
    // The actions column's edge is drawn inside its cells (above), the same in either model.
    expect(declarationsFor('.comp-page .data-table td.row-actions')).toContain('box-shadow: inset 1px 0 0 var(--border);')
  })
})
