import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { calendarEvent } from '../../testing/calendarFixtures'
import { installRealisticFocus } from '../../testing/realisticFocus'
import DayDrawer from './DayDrawer'

// Browser focus rules (review decision I7): the page under a dialog, or a parked one, refuses the caret.
let restoreFocus: () => void = () => {}
beforeEach(() => { restoreFocus = installRealisticFocus() })
afterEach(() => {
  cleanup()
  restoreFocus()
})

const events = [
  calendarEvent({ date: '2026-09-15', type: 'custom', label: 'Zoo membership', id: 3, amount: '120.00', direction: 'out', basis: 'confirmed' }),
  calendarEvent({ date: '2026-09-15', type: 'payday', label: 'Payday', amount: '6812.44', direction: 'in' }),
  calendarEvent({ date: '2026-09-15', type: 'tax_deadline', label: 'Tax deadline — Q3 estimated payment', amount: '395.00', direction: 'out', basis: 'estimated' }),
]

/** The day dialog as the shell hosts it: under the dialog layer's provider. */
function mount() {
  const handlers = { onClose: vi.fn(), onAddOnDay: vi.fn() }
  render(
    <DetailPanelProvider>
      <DayDrawer
        day="2026-09-15"
        events={events}
        renderDetails={(e) => <span>details: {e.label}</span>}
        {...handlers}
      />
    </DetailPanelProvider>,
  )
  return handlers
}

const dayDialog = () => screen.getByRole('dialog', { name: 'Sep 15, 2026' })

// The "+N more" / day-number drawer became the day dialog (2026-12-09 dialog surfaces §8 P5): titled with
// the date, it keeps the cash line, the rows that expand to their details and Add event on {date}. Its
// name was "Sep 15, 2026 — 3 events" on the drawer's shell; the count now reads as the subtitle.
describe('DayDrawer — the day dialog (2026-12-09 dialog surfaces §8 P5)', () => {
  it('is a dialog titled with the date, its count beneath, the cash line and one row per event', () => {
    mount()
    const dialog = dayDialog()
    expect(dialog.classList.contains('dialog-m')).toBe(true)
    expect(dialog.querySelector('.dialog-subtitle')?.textContent).toBe('3 events')
    // A dialog of details takes the caret itself, as the drawer's heading did.
    expect(document.activeElement).toBe(dialog)
    expect(within(dialog).getByRole('button', { name: 'Close the day' })).toBeTruthy()
    expect(within(dialog).getByText('+$6.8k in · ~−$515 out')).toBeTruthy()
    const rows = within(dialog).getAllByRole('button', { expanded: false })
    expect(rows.map((r) => r.textContent)).toEqual([
      'Zoo membership−$120',
      'Payday+$6.8k',
      'Tax deadline — Q3 estimated payment~−$395est.',
    ])
  })

  it('a row expands to the details; Escape, × and a click outside ask to close it; the foot adds on the day', () => {
    const handlers = mount()
    fireEvent.click(screen.getByRole('button', { name: /^Payday/ }))
    expect(screen.getByText('details: Payday')).toBeTruthy()
    // Add event on {date} sits in the dialog's foot and names the dialog it opens.
    const add = screen.getByRole('button', { name: 'Add event on Sep 15, 2026' })
    expect(add.closest('.dialog-foot')).not.toBeNull()
    expect(add.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(add)
    expect(handlers.onAddOnDay).toHaveBeenCalledWith('2026-09-15')
    // The page closes it (onClose): the provider's Escape, the × "Close the day", and a click outside,
    // which closes every dialog now (2026-12-09 dialog polish D33). The day holds nothing typed, so
    // "Discard your changes?" never comes first (D35).
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    expect(handlers.onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Close the day' }))
    expect(handlers.onClose).toHaveBeenCalledTimes(2)
    const backdrop = document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
    expect(handlers.onClose).toHaveBeenCalledTimes(3)
  })

  it("takes the caret back when a row's own verb takes the row away (Hide)", () => {
    function Day() {
      const [shown, setShown] = useState(events)
      return (
        <DayDrawer
          day="2026-09-15"
          events={shown}
          onClose={() => {}}
          onAddOnDay={() => {}}
          renderDetails={(event) => (
            <button type="button" onClick={() => setShown((all) => all.filter((e) => e.key !== event.key))}>
              Hide
            </button>
          )}
        />
      )
    }
    render(<DetailPanelProvider><Day /></DetailPanelProvider>)
    fireEvent.click(screen.getByRole('button', { name: /^Payday/ }))
    const hide = screen.getByRole('button', { name: 'Hide' })
    hide.focus()
    fireEvent.click(hide)
    expect(within(dayDialog()).queryByRole('button', { name: /^Payday/ })).toBeNull()
    // Never <body>: the page's own landing (the day's cell) is out of reach under the dialog.
    expect(document.activeElement).toBe(dayDialog())
  })

  it('wears no est. badge on a zero estimate — an estimate of nothing is just $0', () => {
    render(
      <DetailPanelProvider>
        <DayDrawer
          day="2026-09-15"
          events={[calendarEvent({ date: '2026-09-15', type: 'tax_deadline', label: 'Tax deadline — Q3 estimated payment', amount: '0.00', direction: 'out', basis: 'estimated' })]}
          renderDetails={() => null}
          onClose={vi.fn()}
          onAddOnDay={vi.fn()}
        />
      </DetailPanelProvider>,
    )
    expect(dayDialog().querySelector('.dialog-subtitle')?.textContent).toBe('1 event')
    expect(screen.getByText('$0')).toBeTruthy()
    expect(screen.queryByText('est.')).toBeNull()
  })
})
