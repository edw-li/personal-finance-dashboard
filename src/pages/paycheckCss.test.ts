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

const raw = readFileSync(path.resolve(__dirname, 'PaycheckPage.css'), 'utf8')
const blocks = [...stripComments(raw).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: selectors.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
  body,
}))

/** Every declaration of `selector` — a rule split across two blocks answers as one. */
function declarationsFor(selector: string): string {
  const found = blocks.filter((block) => block.selectors.includes(selector))
  if (found.length === 0) throw new Error(`no ${selector} rule`)
  return found.map((block) => block.body).join(' ')
}

describe('PaycheckPage.css — the profile form as an inset (2026-12-08 manage tabs redesign spec §1.3, §3.1)', () => {
  it('leaves the form’s layout to the grammar: no grid, no bottom alignment, no capitals', () => {
    // The form sits under the history, where the slot stood.
    expect(declarationsFor('.paycheck-form').trim()).toBe('margin-top: 0.6rem;')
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
    // The foot is the grammar's .form-inset-foot; the page keeps its buttons on one line and its
    // error banner on a line of its own.
    expect(declarationsFor('.paycheck-form-actions .button')).toContain('white-space: nowrap;')
    const banner = declarationsFor('.paycheck-form-actions .error-banner')
    expect(banner).toContain('flex-basis: 100%;')
    expect(banner).toContain('margin: 0;')
  })

  it('spaces the split, the policy sentences and Notes inside the inset', () => {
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

  it('counts the history’s columns as they are', () => {
    expect(raw).toContain('Fifteen columns, eleven of them numeric')
    expect(raw).not.toContain('Twelve columns')
    expect(readFileSync(path.resolve(__dirname, 'PaycheckPage.tsx'), 'utf8')).not.toMatch(/twelve columns/i)
  })
})
