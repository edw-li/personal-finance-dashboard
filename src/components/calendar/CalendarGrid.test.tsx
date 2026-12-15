import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { calendarEvent } from '../../testing/calendarFixtures'
import type { CalendarEvent } from '../../types/api'
import CalendarGrid, { gutterLines, shiftMonth } from './CalendarGrid'
import { summarize } from './cashflow'

afterEach(cleanup)

const SEP15 = '2026-09-15'
const SEP08 = '2026-09-08'
const fixtures: CalendarEvent[] = [
  calendarEvent({ date: SEP15, type: 'payday', label: 'Payday', short_label: 'Payday', amount: '6812.44', direction: 'in' }),
  calendarEvent({ date: SEP15, type: 'tax_deadline', label: 'Tax deadline — Q3 estimated payment', short_label: 'Q3 est. tax', amount: '395.00', direction: 'out', basis: 'estimated' }),
  calendarEvent({ date: SEP15, type: 'ex_dividend', label: 'Ex-dividend — NVDA', short_label: 'Ex-div NVDA' }),
  calendarEvent({ date: SEP15, type: 'custom', label: 'Zoo', id: 3 }),
  calendarEvent({ date: SEP15, type: 'espp_qualify', label: 'ESPP lot qualifies — 2024-08-30', short_label: 'ESPP lot qualifies' }),
  calendarEvent({ date: '2026-09-16', type: 'rsu_vest', label: 'RSU vest — 4 grants', short_label: 'RSU vest · 4 grants', amount: '41200.00', direction: 'in', basis: 'estimated' }),
  calendarEvent({ date: '2026-09-02', type: 'update_due', label: 'Monthly update — Sep 1 balances · August spending & take-home', short_label: 'Monthly update', done: true }),
  // Sep 8 holds EXACTLY three: the cap's boundary, where "+N more" must NOT appear.
  calendarEvent({ date: SEP08, type: 'custom', label: 'Vet', id: 4 }),
  calendarEvent({ date: SEP08, type: 'payday', label: 'Payday', short_label: 'Payday', amount: '6812.44', direction: 'in' }),
  calendarEvent({ date: SEP08, type: 'ex_dividend', label: 'Ex-dividend — SCHD', short_label: 'Ex-div SCHD' }),
]

function mount(over: Partial<Parameters<typeof CalendarGrid>[0]> = {}) {
  const handlers = {
    onActiveDay: vi.fn(),
    onOpenDay: vi.fn(),
    onToggleEvent: vi.fn(),
    onMonthStep: vi.fn(),
  }
  render(
    <CalendarGrid
      month="2026-09-01"
      events={fixtures}
      today="2026-09-03"
      activeDay={SEP15}
      focusTick={0}
      openKey={null}
      popoverRef={createRef<HTMLDivElement>()}
      renderDetails={(event) => <span>details for {event.label}</span>}
      {...handlers}
      {...over}
    />,
  )
  return handlers
}

const cell = (day: string) =>
  document.querySelector(`[role="gridcell"][data-day="${day}"]`) as HTMLElement

describe('CalendarGrid', () => {
  it('is an ARIA grid with one tab stop on the active day and a Week header', () => {
    mount()
    expect(screen.getByRole('grid', { name: 'Sep 2026 calendar' })).toBeTruthy()
    expect(screen.getByRole('gridcell', { current: 'date' }).getAttribute('data-day')).toBe('2026-09-03')
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Sun',
      'Mon',
      'Tue',
      'Wed',
      'Thu',
      'Fri',
      'Sat',
      'Week',
    ])
    const cells = screen.getAllByRole('gridcell').filter((c) => c.hasAttribute('data-day'))
    expect(cells.filter((c) => c.getAttribute('tabindex') === '0')).toHaveLength(1)
    expect(cell(SEP15).getAttribute('aria-selected')).toBe('true')
    expect(cell('2026-09-16').getAttribute('aria-selected')).toBe('false')
    // Chips in the active cell are tabbable; elsewhere they are not.
    expect(cell(SEP15).querySelector('button.cal-chip')?.getAttribute('tabindex')).toBe('0')
    expect(cell('2026-09-16').querySelector('button.cal-chip')?.getAttribute('tabindex')).toBe('-1')
  })

  it('caps a day at three slots: two chips plus "+N more" in priority order', () => {
    const handlers = mount()
    const chips = Array.from(cell(SEP15).querySelectorAll('button.cal-chip')).map((c) => [
      c.querySelector('.cal-chip-label')?.textContent,
      c.querySelector('.cal-chip-amount')?.textContent ?? null,
    ])
    expect(chips).toEqual([
      ['Zoo', null],
      ['Q3 est. tax', '~−$395'],
    ])
    const more = cell(SEP15).querySelector('button.cal-more') as HTMLElement
    expect(more.textContent).toBe('+3 more')
    fireEvent.click(more)
    expect(handlers.onOpenDay).toHaveBeenCalledWith(SEP15)
    // A one-event day shows it in full, with no overflow button.
    expect(cell('2026-09-16').querySelectorAll('button.cal-chip')).toHaveLength(1)
    expect(cell('2026-09-16').querySelector('button.cal-more')).toBeNull()
    // CHIP_CAP is a CAP, not a threshold: exactly three still fit as three chips, and
    // spending a slot on "+1 more" to hide one event would be a worse trade.
    expect(cell(SEP08).querySelectorAll('button.cal-chip')).toHaveLength(3)
    expect(cell(SEP08).querySelector('button.cal-more')).toBeNull()
  })

  it('renders chip text, title, source color and the done strike-through', () => {
    mount()
    const vest = cell('2026-09-16').querySelector('button.cal-chip') as HTMLElement
    // Label and amount are separate text nodes: the label span ellipsizes in a narrow
    // cell, the amount span never does (2026-09-09 audit item 54).
    expect(vest.querySelector('.cal-chip-label')?.textContent).toBe('RSU vest · 4 grants')
    expect(vest.querySelector('.cal-chip-amount')?.textContent).toBe('~+$41.2k')
    const zoo = cell(SEP15).querySelector('button.cal-chip') as HTMLElement
    expect(zoo.querySelector('.cal-chip-amount')).toBeNull() // Zoo has no amount, no span
    // Split spans, one accessible name — the sentence the chip read before the split.
    expect(screen.getByRole('button', { name: 'RSU vest · 4 grants ~+$41.2k' })).toBe(vest)
    expect(vest.getAttribute('title')).toBe('RSU vest — 4 grants · $41,200.00 · estimated')
    // RSU's registry hue (charts/entities.ts) — the same one the money flow and comp use.
    expect(vest.getAttribute('style')).toContain('border-left-color: var(--chart-2)')
    expect(cell('2026-09-02').querySelector('button.cal-chip')?.classList.contains('is-done')).toBe(
      true,
    )
  })

  it('day number opens the day; a chip toggles its event with the anchor', () => {
    const handlers = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Open Sep 16, 2026' }))
    expect(handlers.onOpenDay).toHaveBeenCalledWith('2026-09-16')
    const chip = cell('2026-09-16').querySelector('button.cal-chip') as HTMLElement
    fireEvent.click(chip)
    expect(handlers.onToggleEvent).toHaveBeenCalledWith(fixtures[5], chip)
  })

  it('shows the anchored popover for the open key', () => {
    mount({ openKey: 'rsu:vest:2026-09-16' })
    const dialog = screen.getByRole('dialog', { name: 'RSU vest — 4 grants' })
    expect(dialog.textContent).toContain('details for RSU vest — 4 grants')
    expect(cell('2026-09-16').querySelector('button.cal-chip')?.getAttribute('aria-expanded')).toBe(
      'true',
    )
  })

  // Batch-2 polish D2: a bubble opened in the grid's lower half opens UPWARD, so it stays on the
  // grid instead of running down over the legend beneath it. The monthly reminder always sits in
  // the last row — the 1st of the next month — and is the tallest bubble.
  it('opens a popover upward in the lower half of the grid and downward above it', () => {
    const reminder = calendarEvent({ date: '2026-10-01', type: 'update_due', label: 'Monthly update — Oct 1 balances', short_label: 'Monthly update', entity_ref: '2026-09' })
    const sep24 = calendarEvent({ date: '2026-09-24', type: 'custom', label: 'Dentist', id: 9 })
    const sep30 = calendarEvent({ date: '2026-09-30', type: 'payday', label: 'Payday', short_label: 'Payday', amount: '4137.11', direction: 'in' })
    const aug31 = calendarEvent({ date: '2026-08-31', type: 'espp_purchase', label: 'ESPP purchase — August 2026', short_label: 'ESPP purchase' })
    const oct2 = calendarEvent({ date: '2026-10-02', type: 'custom', label: 'Fri', id: 10 })
    const events = [...fixtures, reminder, sep24, sep30, aug31, oct2]
    const popover = (event: CalendarEvent) => {
      cleanup()
      mount({ events, openKey: event.key })
      return screen.getByRole('dialog', { name: event.label }).className.split(' ')
    }
    // September 2026 is five rows: Oct 1 (Thu, out of month) and Sep 30 (Wed) in row 5, Sep 24 in row 4.
    expect(popover(reminder)).toEqual(['cal-popover', 'cal-popover-up'])
    expect(popover(sep30)).toEqual(['cal-popover', 'cal-popover-up'])
    expect(popover(sep24)).toEqual(['cal-popover', 'cal-popover-up'])
    // Rows 1-3 open downward, as before — an out-of-month day's included.
    expect(popover(fixtures[5])).toEqual(['cal-popover']) // Sep 16, row 3
    expect(popover(aug31)).toEqual(['cal-popover']) // Aug 31 (Mon, out of month), row 1
    // The right two columns still anchor right, in either direction.
    expect(popover(oct2)).toEqual(['cal-popover', 'cal-popover-right', 'cal-popover-up'])
    // A six-row month's lower half is three rows: August 2026's Aug 16-22 (row 4) opens upward too,
    // where only two rows of grid lie below it; Aug 9-15 (row 3) still opens downward.
    const aug18 = calendarEvent({ date: '2026-08-18', type: 'custom', label: 'Row four', id: 11 })
    const aug11 = calendarEvent({ date: '2026-08-11', type: 'custom', label: 'Row three', id: 12 })
    for (const [event, expected] of [[aug18, ['cal-popover', 'cal-popover-up']], [aug11, ['cal-popover']]] as const) {
      cleanup()
      mount({ month: '2026-08-01', activeDay: '2026-08-11', events: [aug18, aug11], openKey: event.key })
      expect(screen.getByRole('dialog', { name: event.label }).className.split(' ')).toEqual(expected)
    }
  })

  it('moves the active day with the keyboard and steps the month at the edges', () => {
    const handlers = mount()
    const active = cell(SEP15)
    fireEvent.keyDown(active, { key: 'ArrowRight' })
    expect(handlers.onActiveDay).toHaveBeenLastCalledWith('2026-09-16')
    fireEvent.keyDown(active, { key: 'ArrowDown' })
    expect(handlers.onActiveDay).toHaveBeenLastCalledWith('2026-09-22')
    fireEvent.keyDown(active, { key: 'Home' })
    expect(handlers.onActiveDay).toHaveBeenLastCalledWith('2026-09-13')
    fireEvent.keyDown(active, { key: 'End' })
    expect(handlers.onActiveDay).toHaveBeenLastCalledWith('2026-09-19')
    expect(handlers.onMonthStep).not.toHaveBeenCalled()
    fireEvent.keyDown(active, { key: 'PageDown' })
    expect(handlers.onMonthStep).toHaveBeenLastCalledWith(1)
    expect(handlers.onActiveDay).toHaveBeenLastCalledWith('2026-10-15')
    fireEvent.keyDown(active, { key: 'Enter' })
    expect(handlers.onOpenDay).toHaveBeenCalledWith(SEP15)
  })

  // A popover's details may open a dialog (Your figure, 2026-12-09 dialog surfaces §4 #12): its content is
  // portaled out of the grid but stays in the grid's React tree, so its keys bubble to the grid's handler.
  // They are the dialog's: an arrow edits its box, and PageDown must not page the month under the scrim.
  it("leaves a portaled dialog's keys alone; the day's openers name the dialog they open", () => {
    const handlers = mount({
      openKey: 'rsu:vest:2026-09-16',
      renderDetails: () => createPortal(<input aria-label="Amount you paid" />, document.body),
    })
    const box = screen.getByLabelText('Amount you paid')
    for (const key of ['ArrowLeft', 'ArrowDown', 'Home', 'End', 'PageDown', 'PageUp', 'Enter', ' ']) {
      expect(fireEvent.keyDown(box, { key })).toBe(true)
    }
    expect(handlers.onActiveDay).not.toHaveBeenCalled()
    expect(handlers.onMonthStep).not.toHaveBeenCalled()
    expect(handlers.onOpenDay).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Open Sep 16, 2026' }).getAttribute('aria-haspopup')).toBe('dialog')
    expect(cell(SEP15).querySelector('button.cal-more')?.getAttribute('aria-haspopup')).toBe('dialog')
  })

  it('an arrow off the last day of the month steps the month', () => {
    const handlers = mount({ activeDay: '2026-09-30' })
    fireEvent.keyDown(cell('2026-09-30'), { key: 'ArrowRight' })
    expect(handlers.onMonthStep).toHaveBeenCalledWith(1)
    expect(handlers.onActiveDay).toHaveBeenCalledWith('2026-10-01')
  })

  it('every row ends with a Week totals gutter reading in over out, on two lines', () => {
    mount()
    const gutters = screen.getAllByRole('gridcell', { name: 'Week totals' })
    expect(gutters).toHaveLength(5) // September 2026 spans five Sunday-first rows
    const lines = (cell: HTMLElement) =>
      Array.from(cell.querySelectorAll('.cal-gutter-line')).map((line) => line.textContent)
    // The week of Sep 13-19: two deliberate lines, no slash for an 84px track to break in half.
    expect(lines(gutters[2])).toEqual(['+$6.8k', '~−$395'])
    expect(lines(gutters[4])).toEqual(['—']) // Sep 27 - Oct 3: nothing
  })

  it('helpers: shiftMonth clamps to month end; gutterLines prints only the sides that moved', () => {
    expect(shiftMonth('2026-01-31', 1)).toBe('2026-02-28')
    expect(shiftMonth('2026-03-15', -1)).toBe('2026-02-15')
    expect(shiftMonth('2026-12-31', 1)).toBe('2027-01-31')
    expect(gutterLines(summarize([]))).toEqual(['—'])
    // A "$0" under every payday week was noise the audit counted (2026-09-23 spec §B2).
    const paydayOnly = [calendarEvent({ date: SEP15, type: 'payday', label: 'Payday', amount: '6812.44', direction: 'in' })]
    expect(gutterLines(summarize(paydayOnly))).toEqual(['+$6.8k'])
    const taxOnly = [calendarEvent({ date: SEP15, type: 'tax_deadline', label: 'Q3', amount: '395.00', direction: 'out', basis: 'estimated' })]
    expect(gutterLines(summarize(taxOnly))).toEqual(['~−$395'])
  })
})
