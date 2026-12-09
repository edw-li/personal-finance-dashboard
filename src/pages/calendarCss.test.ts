import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/** Comments first, over the WHOLE file (settingsCss.test.ts's rule): a `}` parked inside a
 *  multi-line comment would otherwise truncate a block. */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

const css = stripComments(readFileSync(path.resolve(__dirname, 'CalendarPage.css'), 'utf8'))

/** Every rule as its selector LIST and its declarations — `[^{}]` on both sides, so an at-rule's
 *  header never swallows the rules inside it. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: selectors.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
  body,
}))

/** Every declaration of `selector`, including rules that name it inside a selector group. */
function declarationsFor(selector: string): string {
  const found = rules.filter((rule) => rule.selectors.includes(selector))
  if (found.length === 0) throw new Error(`no ${selector} rule`)
  return found.map((rule) => rule.body).join(' ')
}

describe('CalendarPage.css — the five-tile cash-flow strip (2026-09-23 spec §B2)', () => {
  // The shared .kpi-row-5 goes five-across only from 1000px of page container; a 1280 window
  // gives this page ~990px, which laid the strip out as four tiles and a lone Vesting. jsdom
  // resolves no container query, so the rule itself is what can be pinned.
  it('holds five columns from 880px of the PAGE container, asked for by name', () => {
    const block = /@container page \(min-width: 880px\) \{\s*\.cal-strip\.kpi-row\.kpi-row-5 \{([^}]*)\}/.exec(css)
    expect(block).not.toBeNull()
    expect(block?.[1]).toContain('grid-template-columns: repeat(5, minmax(0, 1fr));')
  })
})

describe('CalendarPage.css — out-of-month days and the event popover (batch-2 polish D2)', () => {
  // The out-of-month cell wore `opacity: 0.45`, and opacity reaches every descendant: the popover
  // open inside it (September's Oct 1 reminder, August's Aug 31 ESPP purchase) painted at 45%, the
  // legend showing through it, and — the cell being its own stacking context — under the next rows'
  // chips. The day's own parts recede instead; the popover is a layer above the grid, not part of
  // the day. jsdom applies no stylesheet, so the rules are what can be pinned.
  it("dims the day's border, date, chips and overflow button — never the cell that holds the popover", () => {
    expect(declarationsFor('.cal-day-outside')).not.toMatch(/opacity|filter/)
    for (const part of ['.cal-day-outside > .cal-day-number', '.cal-day-outside .cal-chip', '.cal-day-outside > .cal-more']) {
      expect(declarationsFor(part)).toContain('opacity: 0.45;')
    }
    // Nothing dims what holds the popover: no dimming rule's subject is the cell, the chip's slot or
    // the popover itself (the date button, the chips and "+N more" are the day's own parts).
    const holders = ['.cal-day', '.cal-day-outside', '.cal-day-today', '.cal-day-active', '.cal-chip-slot', '.cal-popover', '.cal-popover-right', '.cal-popover-up']
    for (const rule of rules.filter((r) => /opacity|filter/.test(r.body))) {
      for (const selector of rule.selectors) {
        const subject = selector.split(/\s*[\s>+~]\s*/).pop() ?? ''
        expect((subject.match(/\.[\w-]+/g) ?? []).filter((name) => holders.includes(name))).toEqual([])
      }
    }
  })

  // The popover used to open downward from every row, so a bubble in the last rows ran off the
  // grid and over the legend and notes under it. The monthly reminder always sits in the last row
  // (the 1st of the next month) and is the tallest bubble; the grid's lower half opens upward
  // (CalendarGrid.tsx picks the rows).
  it('opens an upward bubble above its chip', () => {
    const up = declarationsFor('.cal-popover-up')
    expect(up).toContain('top: auto;')
    expect(up).toContain('bottom: calc(100% + 4px);')
  })
})

describe('CalendarPage.css — Your figure in its dialog (2026-12-09 dialog surfaces §4 #12)', () => {
  // The form used to mount under the details' buttons, 0.5rem below them. It now stands alone in a
  // dialog body that brings its own padding: a top margin there was a gap above the first field.
  it('lays the figure form out as before, without the gap it kept from the buttons above it', () => {
    const form = declarationsFor('.cal-figure-form')
    expect(form).toContain('display: flex;')
    expect(form).toContain('flex-wrap: wrap;')
    expect(form).toContain('align-items: flex-end;')
    expect(form).toContain('gap: 0.5rem;')
    expect(form).not.toMatch(/margin/)
  })
})

describe('CalendarPage.css — the event form in its dialog (2026-12-09 dialog surfaces §4 #11)', () => {
  // The form stood in the shell's ~400px dock as `.cal-form-panel`, its boxes fluid instead of the card's
  // fixed 170px. It now stands in the m dialog as `.cal-form-dialog`, with the same fluid columns.
  it('keeps the fluid columns, the note on a row of its own', () => {
    expect(declarationsFor('.cal-form-dialog .cal-form-field')).toContain('flex: 1 1 160px;')
    expect(declarationsFor('.cal-form-dialog .cal-form-field .cal-form-input')).toContain('width: 100%;')
    expect(declarationsFor('.cal-form-dialog .cal-form-note')).toContain('flex-basis: 100%;')
  })

  // Its verbs are the dialog's sticky foot (dialog.css .dialog-foot, whose negative margins reach the
  // dialog's edges). In the wrapping form the foot takes a line of its own, edge to edge: its basis adds
  // back the 2 × --dialog-pad-x the margins take away.
  it('gives the verbs, the sticky foot, a line of their own from edge to edge', () => {
    expect(declarationsFor('.cal-form-dialog .cal-form-actions')).toContain(
      'flex: 0 0 calc(100% + 2 * var(--dialog-pad-x, 0px));',
    )
  })

  it('names the dock no more', () => {
    const named = rules.flatMap((rule) => rule.selectors)
    expect(named.filter((selector) => selector.includes('.cal-form-panel'))).toEqual([])
  })
})

describe('CalendarPage.css — the day dialog (2026-12-09 dialog surfaces §8 P5)', () => {
  // The drawer's rows ran edge to edge under its own 0.75rem of padding, each closed by a hairline below. In
  // the dialog the body brings --dialog-pad-x on both sides: the rows bleed through it and take it back as
  // their own, and each draws its hairline ABOVE — the first under the cash line, the sticky foot's own
  // hairline closing the list, so no double line meets the foot.
  it('runs the rows edge to edge through the body padding, a hairline above each', () => {
    expect(declarationsFor('.cal-drawer-rows')).toContain('margin-inline: calc(-1 * var(--dialog-pad-x, 0px));')
    const row = declarationsFor('.cal-drawer-row')
    expect(row).toContain('padding: 0.5rem var(--dialog-pad-x, 0.75rem);')
    expect(row).toContain('border-top: 1px solid var(--border);')
    expect(row).not.toContain('border-bottom')
    expect(declarationsFor('.cal-drawer-rows > .empty-note')).toContain('padding-inline: var(--dialog-pad-x, 0px);')
  })

  it("indents an open row's details 0.65rem past the row's own padding, with no hairline of their own", () => {
    const expansion = declarationsFor('.cal-drawer-expansion')
    expect(expansion).toContain(
      'padding: 0.25rem var(--dialog-pad-x, 0.75rem) 0.75rem calc(var(--dialog-pad-x, 0.75rem) + 0.65rem);',
    )
    expect(expansion).not.toMatch(/border/)
  })

  // D21: what a <Dialog> renders inherits `normal` from its host (dialog.css .dialog-host), right for a
  // form. The day's rows are reading content, read at the dock body's 1.55 before: the day's content
  // root takes back the dialog body's reading standard. The forms stay at `normal` — no rule of theirs
  // sets a line height, and Your figure stands in a dialog of its own, outside the day's content.
  it("reads at the dialog body's 1.5 from the day's content root; the forms keep normal", () => {
    expect(declarationsFor('.cal-day-dialog')).toContain('line-height: 1.5;')
    for (const rule of rules.filter((r) => /line-height/.test(r.body))) {
      for (const selector of rule.selectors) expect(selector).not.toMatch(/\.cal-(form|figure-form)/)
    }
  })

  it('sets the cash line as a plain muted line — the first row draws the rule under it', () => {
    const cash = declarationsFor('.cal-drawer-cash')
    expect(cash).toContain('color: var(--muted);')
    expect(cash).not.toMatch(/border|padding/)
  })

  it("keeps none of the drawer's shell: its width, its heading's focus rule, its footer, its own scroll box", () => {
    const named = rules.flatMap((rule) => rule.selectors)
    for (const gone of ['cal-drawer', 'cal-drawer-title', 'cal-drawer-footer']) {
      const pattern = new RegExp(`\\.${gone}(?![\\w-])`)
      expect(named.filter((selector) => pattern.test(selector))).toEqual([])
    }
    // The dialog body is the one part that scrolls (dialog.css).
    expect(declarationsFor('.cal-drawer-rows')).not.toMatch(/overflow|flex/)
  })
})

describe('CalendarPage.css — the weekday header (2026-09-25 polish spec §3.4, PCC-04)', () => {
  // The header row is row 1 of the same grid (the ARIA rows are display: contents), and
  // grid-auto-rows sized it like a week: 76px for 15px of labels, a 65px blank band above the month.
  it('sizes the header row to its labels and leaves the weeks to the auto rows', () => {
    const grid = declarationsFor('.cal-grid')
    expect(grid).toContain('grid-template-rows: auto;')
    expect(grid).toContain('grid-auto-rows: minmax(76px, auto);')
  })
})
