import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { calendarEvent } from '../../testing/calendarFixtures'
import { installRealisticFocus } from '../../testing/realisticFocus'
import type { CalendarEvent } from '../../types/api'
import EventDetails from './EventDetails'

afterEach(cleanup)

function mount(event: CalendarEvent) {
  const handlers = { onEdit: vi.fn(), onDelete: vi.fn(), onOverride: vi.fn() }
  render(
    <MemoryRouter>
      <EventDetails event={event} deleting={false} saving={false} {...handlers} />
    </MemoryRouter>,
  )
  return handlers
}

type DetailsProps = ComponentProps<typeof EventDetails>

/** EventDetails as the shell hosts it: under the dialog layer's provider. */
function mountInShell(event: CalendarEvent, over: Partial<DetailsProps> = {}) {
  const handlers = { onEdit: vi.fn(), onDelete: vi.fn(), onOverride: vi.fn() }
  const ui = (props: Partial<DetailsProps>) => (
    <MemoryRouter>
      <DetailPanelProvider>
        <EventDetails event={event} deleting={false} saving={false} {...handlers} {...over} {...props} />
      </DetailPanelProvider>
    </MemoryRouter>
  )
  const view = render(ui({}))
  return { ...handlers, rerender: (props: Partial<DetailsProps>) => view.rerender(ui(props)) }
}

const q3 = calendarEvent({
  date: '2026-09-15',
  type: 'tax_deadline',
  label: 'Tax deadline — Q3 estimated payment',
  detail: 'Shortfall $2,400.00 to the prior-year leg',
  amount: '1200.00',
  direction: 'out',
  basis: 'estimated',
})

// Your figure opens a small dialog (2026-12-09 dialog surfaces spec §4 #12): the form that mounted under
// the details' buttons now stands over the page, and the caret goes back to its trigger when it closes.
// It used to focus the box and return to the trigger inline (the first test here, before the batch).
describe('EventDetails — Your figure in a dialog (2026-12-09 dialog surfaces §4 #12)', () => {
  // Browser focus rules (review decision I7): the page under a dialog, or a parked form, refuses the caret.
  let restoreFocus: () => void = () => {}
  beforeEach(() => { restoreFocus = installRealisticFocus() })
  afterEach(() => { restoreFocus() })

  const figureDialog = () => screen.getByRole('dialog', { name: 'Your figure — Tax deadline — Q3 estimated payment' })
  const trigger = () => screen.getByRole('button', { name: 'Your figure' })
  /** A browser's click focuses the button it lands on; jsdom's does not. */
  const press = (button: HTMLElement) => {
    button.focus()
    fireEvent.click(button)
  }

  it('opens a small dialog named for the event, its trigger says so, and the caret is in the amount', () => {
    mountInShell(q3)
    expect(trigger().getAttribute('aria-haspopup')).toBe('dialog')
    press(trigger())
    const dialog = figureDialog()
    expect(dialog.classList.contains('dialog-s')).toBe(true)
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Amount you paid'))
    expect(within(dialog).getByLabelText('Note')).toBeTruthy()
  })

  it('Cancel, Escape and × each close it, and the caret returns to Your figure', () => {
    mountInShell(q3)
    press(trigger())
    fireEvent.click(within(figureDialog()).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
    press(trigger())
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
    press(trigger())
    fireEvent.click(within(figureDialog()).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('ignores a click outside: it holds a form (D6)', () => {
    mountInShell(q3)
    press(trigger())
    const backdrop = document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
    expect(figureDialog()).toBeTruthy()
  })

  it('keeps Save figure quiet, and sends nothing, until the amount parses', () => {
    const handlers = mountInShell(q3)
    press(trigger())
    const dialog = figureDialog()
    fireEvent.change(within(dialog).getByLabelText('Amount you paid'), { target: { value: 'abc' } })
    const save = within(dialog).getByRole('button', { name: 'Save figure' })
    expect(save.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(save)
    expect(handlers.onOverride).not.toHaveBeenCalled()
    expect(figureDialog()).toBe(dialog)
    fireEvent.change(within(dialog).getByLabelText('Amount you paid'), { target: { value: '1250' } })
    expect(save.getAttribute('aria-disabled')).toBeNull()
  })

  it('closes once the page confirms the save, the caret back on its trigger; a refused save stays open', async () => {
    const onOverride = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    mountInShell(q3, { onOverride })
    press(trigger())
    fireEvent.change(within(figureDialog()).getByLabelText('Amount you paid'), { target: { value: '1250' } })
    fireEvent.click(within(figureDialog()).getByRole('button', { name: 'Save figure' }))
    // The refusal answers; the dialog keeps the typed figure for another try.
    await act(async () => {})
    expect((within(figureDialog()).getByLabelText('Amount you paid') as HTMLInputElement).value).toBe('1250')
    fireEvent.click(within(figureDialog()).getByRole('button', { name: 'Save figure' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(trigger())
    // The full override body (spec §13 — PUT is a full replace), both times.
    expect(onOverride).toHaveBeenCalledTimes(2)
    expect(onOverride).toHaveBeenLastCalledWith(q3, { done: false, hidden: false, note: null, amount: '1250' })
  })

  it('holds while the figure saves: × quiet, Escape kept', () => {
    const view = mountInShell(q3)
    press(trigger())
    view.rerender({ saving: true })
    const dialog = figureDialog()
    expect(within(dialog).getByRole('button', { name: 'Close' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    expect(figureDialog()).toBe(dialog)
  })

  it('is for generated events only; Edit names the dialog it opens', () => {
    mountInShell(calendarEvent({ date: '2026-08-12', type: 'custom', label: 'Zoo', id: 9 }))
    expect(screen.queryByRole('button', { name: 'Your figure' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Edit' }).getAttribute('aria-haspopup')).toBe('dialog')
  })
})

describe('EventDetails', () => {
  it('shows the amount with its basis badge, the detail and the Open link', () => {
    mount(q3)
    expect(screen.getByText('Tax deadline · Sep 15, 2026')).toBeTruthy()
    expect(screen.getByText('$1,200.00 out')).toBeTruthy()
    expect(screen.getByText('estimated')).toBeTruthy()
    expect(screen.getByText('Shortfall $2,400.00 to the prior-year leg')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open Taxes →' }).getAttribute('href')).toBe('/taxes')
  })

  it('Mark done and Hide PUT the full override body', () => {
    const handlers = mount(q3)
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    expect(handlers.onOverride).toHaveBeenCalledWith(q3, {
      done: true,
      hidden: false,
      note: null,
      amount: null,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }))
    expect(handlers.onOverride).toHaveBeenCalledWith(q3, {
      done: false,
      hidden: true,
      note: null,
      amount: null,
    })
  })

  it('a done deadline offers Reopen; a hidden event offers Unhide', () => {
    mount({ ...q3, done: true, hidden: true })
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Unhide' })).toBeTruthy()
  })

  it('Your figure saves an amount and a note, and "Use the estimate" clears it', () => {
    const handlers = mount(q3)
    fireEvent.click(screen.getByRole('button', { name: 'Your figure' }))
    fireEvent.change(screen.getByLabelText('Amount you paid'), { target: { value: '1250' } })
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: ' paid via EFTPS ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save figure' }))
    expect(handlers.onOverride).toHaveBeenCalledWith(q3, {
      done: false,
      hidden: false,
      note: 'paid via EFTPS',
      amount: '1250',
    })
    cleanup()
    const overridden = {
      ...q3,
      amount: '1250.00',
      basis: 'confirmed' as const,
      amount_overridden: true,
      note: 'paid via EFTPS',
    }
    const again = mount(overridden)
    expect(screen.getByText('your figure')).toBeTruthy()
    expect(screen.getByText('Note: paid via EFTPS')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use the estimate' }))
    expect(again.onOverride).toHaveBeenCalledWith(overridden, {
      done: false,
      hidden: false,
      note: 'paid via EFTPS',
      amount: null,
    })
  })

  it('a folded vest lists its items', () => {
    mount(
      calendarEvent({
        date: '2026-09-16',
        type: 'rsu_vest',
        label: 'RSU vest — 2 grants',
        amount: '17500.00',
        direction: 'in',
        basis: 'estimated',
        items: [
          { label: '2025 offer', amount: '12500.00', person_id: null, detail: '25 sh' },
          { label: '2026 refresh', amount: '5000.00', person_id: null, detail: '10 sh' },
        ],
      }),
    )
    const items = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(items).toEqual(['2025 offer$12,500.00 · 25 sh', '2026 refresh$5,000.00 · 10 sh'])
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull() // not a deadline
    expect(screen.getByRole('button', { name: 'Hide' })).toBeTruthy()
  })

  // The monthly reminder's items are the parts still pending (2026-09-23 spec §T6), not money:
  // a column of dashes beside them said nothing (spec review M4). A dash still marks ONE unknown
  // figure among known ones.
  it('lists a reminder’s parts without an amount column', () => {
    mount(calendarEvent({
      date: '2026-10-03',
      type: 'update_due',
      label: 'Monthly update — Oct 1 balances · September spending & take-home',
      short_label: 'Monthly update',
      detail: 'Due since Oct 1',
      items: [
        { label: 'Oct 1 balances', amount: null, person_id: null, detail: 'recorded early, on Sep 22 — update them' },
        { label: 'September spending & take-home', amount: null, person_id: null, detail: 'take-home not entered' },
      ],
    }))
    const items = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(items).toEqual([
      'Oct 1 balances · recorded early, on Sep 22 — update them',
      'September spending & take-home · take-home not entered',
    ])
    expect(document.querySelector('.cal-event-items .num')).toBeNull()
  })

  it('keeps the dash for an unknown figure beside known ones', () => {
    mount(
      calendarEvent({
        date: '2026-09-16',
        type: 'rsu_vest',
        label: 'RSU vest — 2 grants',
        amount: null,
        direction: 'in',
        basis: 'estimated',
        items: [
          { label: '2025 offer', amount: '12500.00', person_id: null, detail: '25 sh' },
          { label: '2026 refresh', amount: null, person_id: null, detail: '10 sh' },
        ],
      }),
    )
    const items = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(items).toEqual(['2025 offer$12,500.00 · 25 sh', '2026 refresh— · 10 sh'])
  })

  it('a custom event offers Edit/Delete and says how it repeats; no override buttons', () => {
    const handlers = mount(
      calendarEvent({
        date: '2026-08-12',
        type: 'custom',
        label: 'Piano lesson',
        id: 8,
        recurrence: 'weekly',
        until: '2026-08-19',
        series_start: '2026-08-05',
        amount: '60.00',
        direction: 'out',
        basis: 'confirmed',
      }),
    )
    expect(screen.getByText('Repeats weekly until Aug 19, 2026')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Hide' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(handlers.onEdit).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(handlers.onDelete).toHaveBeenCalled()
  })

  it('a one-off custom row says nothing about repeating', () => {
    // 'none' is a real wire value, not an absence — "Repeats none" would be nonsense.
    mount(calendarEvent({ date: '2026-08-12', type: 'custom', label: 'Zoo', id: 9, recurrence: 'none' }))
    expect(screen.queryByText(/^Repeats/)).toBeNull()
  })
})
