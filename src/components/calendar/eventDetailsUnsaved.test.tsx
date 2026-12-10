import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { calendarEvent } from '../../testing/calendarFixtures'
import { installRealisticFocus } from '../../testing/realisticFocus'
import type { CalendarEvent } from '../../types/api'
import EventDetails from './EventDetails'

// Your figure's "Unsaved changes" (2026-12-09 dialog polish spec §5, §4.2): SaveStatus's dirty line, shown while
// a close would lose what was typed over what the dialog opened on. Invented events and figures only.

type DetailsProps = ComponentProps<typeof EventDetails>

function mountInShell(event: CalendarEvent) {
  const handlers = { onEdit: vi.fn(), onDelete: vi.fn(), onOverride: vi.fn() }
  const ui = (props: Partial<DetailsProps>) => (
    <MemoryRouter>
      <DetailPanelProvider>
        <EventDetails event={event} deleting={false} saving={false} {...handlers} {...props} />
      </DetailPanelProvider>
    </MemoryRouter>
  )
  const view = render(ui({}))
  return { ...handlers, rerender: (props: Partial<DetailsProps>) => view.rerender(ui(props)) }
}

const estimate = calendarEvent({
  date: '2031-06-15',
  type: 'tax_deadline',
  label: 'Estimated tax — second quarter',
  amount: '640.00',
  direction: 'out',
  basis: 'estimated',
})
const paid = { ...estimate, amount: '615.25', amount_overridden: true, note: 'paid early' }

let restoreFocus: () => void = () => {}
beforeEach(() => { restoreFocus = installRealisticFocus() })
afterEach(() => {
  cleanup()
  restoreFocus()
})

const figureDialog = () => screen.getByRole('dialog', { name: 'Your figure — Estimated tax — second quarter' })
const openFigure = () => {
  const trigger = screen.getByRole('button', { name: 'Your figure' })
  trigger.focus()
  fireEvent.click(trigger)
  return figureDialog()
}
const cue = () => within(figureDialog()).queryByText('Unsaved changes')
const amountBox = () => within(figureDialog()).getByLabelText('Amount you paid') as HTMLInputElement
const noteBox = () => within(figureDialog()).getByLabelText('Note') as HTMLInputElement

describe('EventDetails — "Unsaved changes" in Your figure', () => {
  it('appears beside Save once a figure is typed, in the dirty line’s markup, and goes when the box is back', () => {
    mountInShell(estimate)
    const dialog = openFigure()
    expect(cue()).toBeNull()

    fireEvent.change(amountBox(), { target: { value: '655' } })
    const line = cue()!
    expect(line.tagName).toBe('SPAN')
    expect(line.className).toBe('save-status save-status-dirty')
    // After the buttons, inside the form: Save figure, Cancel, then the words.
    const form = dialog.querySelector('form')!
    expect(line.parentElement).toBe(form)
    expect(within(form).getByRole('button', { name: 'Cancel' }).nextElementSibling).toBe(line)

    fireEvent.change(amountBox(), { target: { value: '' } })
    expect(cue()).toBeNull()
  })

  it('counts a typed note too', () => {
    mountInShell(estimate)
    openFigure()
    fireEvent.change(noteBox(), { target: { value: 'paid from savings' } })
    expect(cue()).not.toBeNull()
    fireEvent.change(noteBox(), { target: { value: '' } })
    expect(cue()).toBeNull()
  })

  it('measures from what the dialog opened on: a stored figure and note are no change', () => {
    mountInShell(paid)
    openFigure()
    expect(amountBox().value).toBe('615.25')
    expect(noteBox().value).toBe('paid early')
    expect(cue()).toBeNull()
    fireEvent.change(noteBox(), { target: { value: 'paid early, by check' } })
    expect(cue()).not.toBeNull()
    fireEvent.change(noteBox(), { target: { value: 'paid early' } })
    expect(cue()).toBeNull()
  })

  it('keeps measuring from the open when the event changes under the dialog: that is no typing', () => {
    const { rerender } = mountInShell(paid)
    openFigure()
    expect(amountBox().value).toBe('615.25')
    // The toast's Undo sits above the dim: it puts the estimate back under the open dialog.
    rerender({ event: estimate })
    expect(figureDialog()).toBeTruthy()
    expect(amountBox().value).toBe('615.25')
    expect(noteBox().value).toBe('paid early')
    expect(cue()).toBeNull()
    // What the reader types still counts, against what the dialog opened on.
    fireEvent.change(amountBox(), { target: { value: '620' } })
    expect(cue()).not.toBeNull()
    fireEvent.change(amountBox(), { target: { value: '615.25' } })
    expect(cue()).toBeNull()
  })

  it('steps aside while the save is on the wire, and is back if it fails', () => {
    const { rerender } = mountInShell(estimate)
    openFigure()
    fireEvent.change(amountBox(), { target: { value: '655' } })
    expect(cue()).not.toBeNull()
    rerender({ saving: true })
    expect(cue()).toBeNull()
    rerender({ saving: false })
    expect(cue()).not.toBeNull()
  })

  it('starts clean on every open: Cancel throws the typing away, as the next open seeds the boxes again', () => {
    mountInShell(estimate)
    openFigure()
    fireEvent.change(amountBox(), { target: { value: '655' } })
    fireEvent.click(within(figureDialog()).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    openFigure()
    expect(amountBox().value).toBe('')
    expect(cue()).toBeNull()
  })
})
