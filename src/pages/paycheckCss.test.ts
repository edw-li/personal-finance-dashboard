import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// PaycheckPage.css read as text (monthlyUpdateCss.test.ts's technique): jsdom applies no stylesheet,
// so the rules are what can be pinned. PaycheckPage.test.tsx pins the markup they style.

/** Comments first, over the WHOLE file (settingsCss.test.ts's rule): a `}` parked inside a
 *  multi-line comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** A selector list split at its top-level commas only: `:is(a, b)` and `:not(a, b)` stay whole. */
function splitSelectorList(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++
    else if (list[i] === ')') depth--
    else if (list[i] === ',' && depth === 0) {
      parts.push(list.slice(start, i))
      start = i + 1
    }
  }
  parts.push(list.slice(start))
  return parts.map((s) => s.trim().replace(/\s+/g, ' '))
}

const raw = readFileSync(path.resolve(__dirname, 'PaycheckPage.css'), 'utf8')
const blocks = [...stripComments(raw).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: splitSelectorList(selectors),
  body,
}))

/** The history's hover ground for a row that is not compared (2026-12-16 secondary tabs UX spec §3.1). */
const HOVER_GROUND =
  '.paycheck-page .paycheck-scroll .data-table tbody > tr:not([data-compared]):is(:hover, :focus-within, :has(.row-action-menu:popover-open)):not(.is-editing, [data-leaving]) > td'

/** Every declaration of `selector` — a rule split across two blocks answers as one. */
function declarationsFor(selector: string): string {
  const found = blocks.filter((block) => block.selectors.includes(selector))
  if (found.length === 0) throw new Error(`no ${selector} rule`)
  return found.map((block) => block.body).join(' ')
}

describe('PaycheckPage.css — the profile form as an inset (2026-12-08 manage tabs redesign spec §1.3, §3.1)', () => {
  it('leaves the form’s layout to the grammar: no grid, no bottom alignment, no capitals', () => {
    // The form sits in a dialog, framed by dialog.css (the body's padding; 2026-12-09 dialog surfaces
    // spec §10), so it keeps no rule of its own.
    expect(() => declarationsFor('.paycheck-form')).toThrow()
    for (const block of blocks.filter((b) => b.selectors.some((s) => s.includes('.paycheck-form')))) {
      const name = block.selectors.join(', ')
      expect(block.body, name).not.toContain('display: grid')
      expect(block.body, name).not.toContain('align-items: end')
      expect(block.body, name).not.toContain('uppercase')
      expect(block.body, name).not.toContain('grid-column')
    }
  })

  it('drops the rules the grammar now makes', () => {
    for (const gone of [
      '.paycheck-form label', '.paycheck-form .span-2', '.paycheck-form .span-2 .field-input',
      '.paycheck-form select.field-input', '.paycheck-form .paycheck-match', '.paycheck-form .paycheck-match legend',
      '.paycheck-form .paycheck-split-grid', '.paycheck-match-words', '.paycheck-form .paycheck-count-field',
      '.paycheck-form .paycheck-field-note', '.paycheck-form-actions',
    ]) {
      expect(() => declarationsFor(gone), gone).toThrow()
    }
    // The foot is the grammar's .form-inset-foot, and so is a refusal's line of its own under its
    // buttons (formGrammar.test.ts): the page keeps only its buttons on one line.
    expect(declarationsFor('.paycheck-form-actions .button')).toContain('white-space: nowrap;')
    expect(() => declarationsFor('.paycheck-form-actions .error-banner')).toThrow()
  })

  it('spaces the split, the policy sentences and Notes inside the form', () => {
    expect(declarationsFor('.paycheck-form .paycheck-split')).toContain('margin-top: 0.85rem;')
    expect(declarationsFor('.paycheck-form .paycheck-notes')).toContain('margin-top: 0.85rem;')
    expect(declarationsFor('.paycheck-form .paycheck-match-words')).toContain('margin-top: 0.45rem;')
    // The split's summary reads in sentence case, like the group titles above it.
    const summary = declarationsFor('.paycheck-form .paycheck-split > summary')
    expect(summary).toContain('letter-spacing: normal;')
    expect(summary).toContain('text-transform: none;')
  })

  it('gives the rules line the grammar’s measure; the page’s other hints keep theirs', () => {
    expect(() => declarationsFor('.paycheck-page .drill-hint')).toThrow()
    expect(declarationsFor('.paycheck-page .drill-hint:not(.form-rules)')).toContain('max-width: 78ch;')
    expect(declarationsFor('.paycheck-page .form-rules')).toContain('margin-bottom: 0.5rem;')
  })
})

describe('PaycheckPage.css — the profile form in a dialog (2026-12-09 dialog surfaces spec §4 row #10, §10.3)', () => {
  // The dialog portals the form out of the page, to <body>: a rule that reached it through .paycheck-page,
  // a card or the tab panel would not reach it there. PaycheckPage.test.tsx checks the same rules against
  // the open form itself, inline and in the dialog.
  const selectors = blocks.flatMap((block) => block.selectors)
  // Every class the form draws with (PaycheckPage.tsx's form and the grammar's parts in it).
  const FORM_CLASSES = [
    'paycheck-form', 'paycheck-form-actions', 'paycheck-split', 'paycheck-notes', 'paycheck-match-words',
    'form-inset', 'form-inset-foot', 'form-group', 'form-group-title', 'form-fields', 'form-field',
    'form-field-note', 'disclosure', 'field-input', 'error-banner',
  ]
  const namesFormClass = (selector: string) => FORM_CLASSES.some((name) => new RegExp(`\\.${name}(?![\\w-])`).test(selector))

  it('anchors every rule that styles the profile form on the form’s own classes, with no page ancestor', () => {
    const formRules = selectors.filter(namesFormClass)
    expect(formRules).toEqual([
      '.paycheck-form .paycheck-match-words',
      '.paycheck-form .paycheck-split',
      '.paycheck-form .paycheck-split > summary',
      '.paycheck-form .paycheck-notes',
      '.paycheck-form-actions .button',
    ])
    for (const selector of formRules) {
      expect(selector, selector).toMatch(/^\.paycheck-form(-actions)? /)
      expect(selector, selector).not.toMatch(/\.paycheck-page|\.card\b|\.local-section-panel|\.dialog/)
    }
  })

  it('keeps the page-scoped rules on what stays on the page: the card, its hints and rules line, the rows', () => {
    // Re-read, not re-anchored: none of them reaches into the form, inline or in the dialog.
    expect(declarationsFor('.paycheck-page .card')).toContain('margin-bottom: 1rem;')
    expect(declarationsFor('.paycheck-page .drill-hint:not(.form-rules)')).toContain('max-width: 78ch;')
    expect(declarationsFor('.paycheck-page .form-rules')).toContain('margin-bottom: 0.5rem;')
    const pageRules = selectors.filter((selector) => selector.startsWith('.paycheck-page'))
    expect(pageRules).toEqual([
      '.paycheck-page .card',
      '.paycheck-page .drill-hint:not(.form-rules)',
      '.paycheck-page .form-rules',
      '.paycheck-page .row-actions .button',
      '.paycheck-page tr.is-editing td',
      HOVER_GROUND,
    ])
    for (const selector of pageRules) expect(namesFormClass(selector), selector).toBe(false)
  })
})

describe('PaycheckPage.css — the history’s right edge (2026-12-08 manage tabs redesign spec §3.1)', () => {
  // panels.css masks a scroller's hidden edge, but not the side a pinned column holds: the history's
  // actions are pinned right, so nothing said the columns under them run on. useScrollEdges already
  // flags the scroller (data-scroll-more); the pinned cells now fade the columns that pass under them.
  it('fades the columns that run on under the pinned actions while more lie to the right', () => {
    // Every row's pinned cell and the header's last cell, each read on its own.
    for (const selector of [
      '.paycheck-scroll[data-scroll-more~="right"] td.row-actions::before',
      '.paycheck-scroll[data-scroll-more~="right"] th:last-child::before',
    ]) {
      const fade = declarationsFor(selector)
      expect(fade, selector).toContain("content: '';")
      expect(fade, selector).toContain('position: absolute;')
      expect(fade, selector).toContain('top: 0;')
      expect(fade, selector).toContain('bottom: 0;')
      // Clear of the pinned column's 1px hairline (panels.css's box-shadow), which stays drawn.
      expect(fade, selector).toContain('right: calc(100% + 1px);')
      expect(fade, selector).toContain('width: 1.75rem;')
      // The strip is its own cell's fill, faded in by a mask: never a fixed colour, which draws a
      // seam wherever the cell paints another (a saved row's flash, the row in edit).
      expect(fade, selector).toContain('background-color: inherit;')
      expect(fade, selector).toContain('mask-image: linear-gradient(to right, transparent, #000);')
      expect(fade, selector).not.toMatch(/\bbackground:|var\(--surface/)
      expect(fade, selector).toContain('pointer-events: none;')
    }
    // The row in edit's --surface-2 reaches its strip through the cell, as a flash does: no row
    // paints a strip of its own.
    expect(() => declarationsFor('.paycheck-scroll[data-scroll-more~="right"] tr.is-editing td.row-actions::before')).toThrow()
  })
})

// Rows grow in and roll up, and the rows below glide (2026-12-09 dialog polish spec §9.1, D46): a collapsed
// border is painted by the table, so a moving row would leave its hairline behind. The resting table is
// compared before and after in Edge at 1440px, both themes (the lane's screenshots): it must not change.
describe('PaycheckPage.css — the history’s rows move (2026-12-09 dialog polish spec §9.1, D46)', () => {
  it('gives every cell its own border, with no spacing, so a moving row carries its hairline', () => {
    const table = declarationsFor('.paycheck-scroll .data-table')
    expect(table).toContain('border-collapse: separate;')
    expect(table).toContain('border-spacing: 0;')
    expect(table).toContain('white-space: nowrap;')
  })

  it('keeps the pinned cells free of the hairlines the collapsed table never painted', () => {
    // panels.css's box-shadows, kept as boxes but transparent: separate borders would paint them, and
    // `none` changed how Edge draws the identity column's text (measured).
    for (const cell of ['th.col-identity', 'td.col-identity']) {
      expect(declarationsFor(`.paycheck-scroll .data-table ${cell}`), cell).toContain('box-shadow: 1px 0 0 transparent;')
    }
    expect(declarationsFor('.paycheck-scroll .data-table:has(td.row-actions) th:last-child')).toContain(
      'box-shadow: -1px 0 0 transparent;',
    )
    // Pinned actions fill the row even when a date carries a second status line: the cell is a plain table
    // cell, which nothing here restyles — RowActions' own sheet sizes it and lays its group out (2026-12-16
    // secondary tabs UX spec §3.1), so the old inline spacing between two buttons is gone too.
    expect(() => declarationsFor('.paycheck-page .row-actions')).toThrow()
    expect(() => declarationsFor('.paycheck-scroll .data-table td.row-actions')).toThrow()
    expect(() => declarationsFor('.paycheck-scroll .row-actions button + button')).toThrow()
    // The old hover ground, (0,3,3), would only ever lose to the shared row wash (0,5,4): its successor
    // below carries the weight to win.
    expect(() => declarationsFor('.paycheck-scroll tbody tr:not([data-compared]):hover > td')).toThrow()
  })

  it('greys a profile row that is not compared on hover, focus or open menu, over the shared accent wash', () => {
    // (0,7,3) beats rowActions.css's (0,5,4) in any load order. The accent wash stays the compared
    // row's alone, hovered or not, so the two never read alike.
    expect(declarationsFor(HOVER_GROUND)).toContain('background: var(--surface-2);')
    expect(declarationsFor('.paycheck-scroll tbody tr[data-compared] > td')).toContain('background: var(--accent-wash);')
    expect(declarationsFor('.paycheck-scroll tbody tr[data-compared] > td.col-identity')).toContain(
      'box-shadow: inset 3px 0 var(--accent);',
    )
  })
})
