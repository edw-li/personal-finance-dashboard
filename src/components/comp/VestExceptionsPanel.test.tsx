import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '../../api/client'
import { createVestException, deleteVestException, fetchVestExceptions } from '../../api/comp'
import { undoBatch } from '../../api/lifecycle'
import ToastProvider from '../ToastProvider'
import { expectInDocumentOrder } from '../../testing/domOrder'
import type { VestDateExceptionOut } from '../../types/api'
import VestExceptionsPanel from './VestExceptionsPanel'

vi.mock('../../api/comp', () => ({
  fetchVestExceptions: vi.fn(),
  createVestException: vi.fn(),
  deleteVestException: vi.fn(),
}))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))

// Invented days (the repository is public). Both scheduled days are real company vest days:
// 2031-03-19 is March's 3rd Wednesday and 2031-12-10 December's 2nd.
const MARCH: VestDateExceptionOut = {
  id: 1,
  scheduled_date: '2031-03-19',
  actual_date: '2031-03-18',
  note: 'moved for a holiday',
}
const DECEMBER: VestDateExceptionOut = { id: 2, scheduled_date: '2031-12-10', actual_date: '2031-12-09', note: null }
const JUNE: VestDateExceptionOut = { id: 3, scheduled_date: '2031-06-18', actual_date: '2031-06-17', note: 'broker moved it' }

const onChanged = vi.fn()

function renderPanel() {
  return render(
    <ToastProvider>
      <VestExceptionsPanel onChanged={onChanged} />
    </ToastProvider>,
  )
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })
const table = () => screen.getByRole('table')
/** The exception form and its "+ New exception" slot. Role queries skip a hidden subtree, so the
 *  form is found through its first box and the slot with `hidden: true`; open is `form.hidden === false`. */
const exceptionForm = () => document.getElementById('comp-exception-scheduled')?.closest('form') as HTMLFormElement
const exceptionSlot = () => screen.getByRole('button', { name: /^\+ New exception/, hidden: true }) as HTMLButtonElement

/** Open the inset from its slot and say it is open: a label query finds a box in a hidden form. */
function openExceptionForm() {
  fireEvent.click(exceptionSlot())
  expect(exceptionForm().hidden).toBe(false)
}

beforeEach(() => {
  vi.mocked(fetchVestExceptions).mockResolvedValue([MARCH, DECEMBER])
  vi.mocked(createVestException).mockResolvedValue({ data: JUNE, batchId: 'batch-7' })
  vi.mocked(deleteVestException).mockResolvedValue({ batchId: 'exception-batch' })
  vi.mocked(undoBatch).mockResolvedValue(undefined as never)
  onChanged.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('VestExceptionsPanel', () => {
  it('lists each exception: the grid day, the day it really vested, and the note', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

    const rows = within(table()).getAllByRole('row').slice(1)
    expect(rows.map((row) => Array.from(row.querySelectorAll('td')).slice(0, 3).map((td) => td.textContent))).toEqual([
      ['Mar 19, 2031', 'Mar 18, 2031', 'moved for a holiday'],
      ['Dec 10, 2031', 'Dec 9, 2031', '—'],
    ])
    expect(screen.getByRole('heading', { name: /Vest-date exceptions/ })).toBeTruthy()
  })

  it('holds each row’s Delete in a flex row inside a plain cell, as the other Comp tables do', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

    const rows = table().querySelectorAll('tbody tr')
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      const cell = row.querySelector(':scope > td.row-actions') as HTMLElement
      // A td set to flex is boxed into an anonymous cell only as tall as its buttons (CompPage.css).
      expect([...cell.children].map((child) => child.className)).toEqual(['comp-row-actions'])
      expect([...cell.firstElementChild!.children].map((button) => button.textContent)).toEqual(['Delete'])
    }
  })

  it('says every vest follows the company grid when there are none', async () => {
    vi.mocked(fetchVestExceptions).mockResolvedValue([])
    renderPanel()

    expect(
      await screen.findByText(
        'None — every vest follows the company grid: the 3rd Wednesday of March, June and September, and the 2nd Wednesday of December.',
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('adds an exception with the exact body, reloads its list and tells the page — then Undo takes it back', async () => {
    vi.mocked(fetchVestExceptions)
      .mockResolvedValueOnce([MARCH, DECEMBER])
      .mockResolvedValueOnce([MARCH, JUNE, DECEMBER])
      .mockResolvedValueOnce([MARCH, DECEMBER])
    renderPanel()
    await screen.findByText('moved for a holiday')
    openExceptionForm()

    type('Scheduled date', '2031-06-18')
    type('Actual date', '2031-06-17')
    type('Exception note', '  broker moved it  ')
    // Pressed from the button: the slot already put the caret in Scheduled date, and the caret
    // check below must still prove that the save hands it back there.
    const add = screen.getByRole('button', { name: 'Add exception' })
    add.focus()
    fireEvent.click(add)

    await waitFor(() => expect(createVestException).toHaveBeenCalledTimes(1))
    expect(vi.mocked(createVestException).mock.calls[0][0]).toEqual({
      scheduled_date: '2031-06-18',
      actual_date: '2031-06-17',
      note: 'broker moved it',
    })
    // Its own list, and the page's schedule: every grant's vest that day just moved.
    await screen.findByText('broker moved it')
    expect(onChanged).toHaveBeenCalledTimes(1)
    // The boxes empty for the next one, and the caret waits in the first.
    expect(field('Scheduled date').value).toBe('')
    expect(document.activeElement).toBe(field('Scheduled date'))
    // The form stays open for the next one, as it always did.
    expect(exceptionForm().hidden).toBe(false)

    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await screen.findByText('Undone — the Jun 18, 2031 exception is gone')
    expect(undoBatch).toHaveBeenCalledWith('batch-7')
    expect(screen.queryByText('broker moved it')).toBeNull()
    expect(onChanged).toHaveBeenCalledTimes(2)
  })

  it('requires both dates before spending a request, caret on the first one missing', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')
    openExceptionForm()

    type('Scheduled date', '2031-06-18')
    fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))

    expect(await screen.findByText('The scheduled and actual dates are both required')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(field('Actual date')))
    expect(createVestException).not.toHaveBeenCalled()
  })

  it('shows a refusal in the server’s own sentence and keeps what was typed', async () => {
    vi.mocked(createVestException).mockRejectedValue(
      new ApiError(
        'Scheduled date must be a company vest date — the 3rd Wednesday of March, June or September, or the 2nd Wednesday of December',
        422,
      ),
    )
    renderPanel()
    await screen.findByText('moved for a holiday')
    openExceptionForm()

    type('Scheduled date', '2031-06-17')
    type('Actual date', '2031-06-16')
    fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))

    expect(
      await screen.findByText(
        'Scheduled date must be a company vest date — the 3rd Wednesday of March, June or September, or the 2nd Wednesday of December',
      ),
    ).toBeTruthy()
    expect(field('Scheduled date').value).toBe('2031-06-17')
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('reads a conflict as the vest day already having an exception', async () => {
    vi.mocked(createVestException).mockRejectedValue(new ApiError('an exception for 2031-03-19 already exists', 409))
    renderPanel()
    await screen.findByText('moved for a holiday')
    openExceptionForm()

    type('Scheduled date', '2031-03-19')
    type('Actual date', '2031-03-20')
    fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))

    expect(await screen.findByText('That vest day already has an exception')).toBeTruthy()
  })

  it('deletes at once, with Undo bringing the same row back', async () => {
    vi.mocked(fetchVestExceptions)
      .mockResolvedValueOnce([MARCH, DECEMBER])
      .mockResolvedValueOnce([DECEMBER])
      .mockResolvedValueOnce([MARCH, DECEMBER])
    renderPanel()
    await screen.findByText('moved for a holiday')

    fireEvent.click(screen.getByRole('button', { name: 'Delete the exception for Mar 19, 2031' }))
    await screen.findByText('Deleted the exception for Mar 19, 2031')
    expect(deleteVestException).toHaveBeenCalledWith(1)
    expect(screen.queryByText('moved for a holiday')).toBeNull()
    expect(onChanged).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Restored the exception for Mar 19, 2031')
    expect(undoBatch).toHaveBeenCalledWith('exception-batch')
    expect(screen.getByText('moved for a holiday')).toBeTruthy()
    expect(onChanged).toHaveBeenCalledTimes(2)
  })

  it('says why the list could not load, and offers to try again', async () => {
    vi.mocked(fetchVestExceptions)
      .mockRejectedValueOnce(new ApiError('down', 503))
      .mockResolvedValueOnce([MARCH])
    renderPanel()

    expect(
      await screen.findByText("Couldn't load the vest-date exceptions — the server had a problem (HTTP 503)"),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading the vest-date exceptions' }))
    expect(await screen.findByText('moved for a holiday')).toBeTruthy()
  })
})

describe('VestExceptionsPanel — the form as an inset (2026-12-08 manage tabs redesign spec §3.2)', () => {
  it('lists the exceptions first, with the form closed behind "+ New exception"', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

    expect(exceptionForm().hidden).toBe(true)
    expect(exceptionSlot().textContent).toBe('+ New exception')
    expectInDocumentOrder(table(), exceptionSlot(), exceptionForm())
    expect(screen.queryByRole('button', { name: 'Add exception' })).toBeNull()
  })

  it('opens from the slot with the caret in Scheduled date, its three boxes in one grid the title names', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')
    openExceptionForm()

    expect(document.activeElement).toBe(field('Scheduled date'))
    expect(exceptionSlot().parentElement!.hidden).toBe(true)
    expect(exceptionForm().className).toBe('form-inset form-inset-raised')
    expect(exceptionForm().querySelector(':scope > .form-inset-head > h3.form-inset-title')?.textContent).toBe('New exception')
    // One group (spec §1.3): no fieldset and no legend. The boxes sit straight in the grid, and the
    // inset's title names them.
    expect(exceptionForm().querySelector('fieldset, legend')).toBeNull()
    const grid = exceptionForm().querySelector(':scope > .form-fields') as HTMLElement
    expect([...grid.querySelectorAll(':scope > label.form-field')].map((label) => label.firstChild?.textContent)).toEqual([
      'Scheduled date', 'Actual date', 'Exception note',
    ])
    expect([...exceptionForm().querySelectorAll('input')].map((box) => box.id)).toEqual([
      'comp-exception-scheduled', 'comp-exception-actual', 'comp-exception-note',
    ])
    expect(field('Exception note').closest('label')!.className).toBe('form-field form-field-wide')
    const foot = exceptionForm().querySelector(':scope > .form-inset-foot') as HTMLElement
    const add = within(foot).getByRole('button', { name: 'Add exception' })
    expect(add.getAttribute('type')).toBe('submit')
    // Its name says which form it shuts; its face says only "Close".
    const close = within(foot).getByRole('button', { name: 'Close the new exception form' })
    expect(close.textContent).toBe('Close')
    // Every inset's order (spec §1.4): the submit, Close in add mode, then the status text.
    type('Scheduled date', '2031-06-18')
    expectInDocumentOrder(add, close, within(foot).getByText('Unsaved changes'))
  })

  it('closes on Close or Escape, keeping the draft, with the caret on the slot', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

    openExceptionForm()
    type('Scheduled date', '2031-06-18')
    fireEvent.click(screen.getByRole('button', { name: 'Close the new exception form' }))
    expect(exceptionForm().hidden).toBe(true)
    expect(document.activeElement).toBe(exceptionSlot())
    expect(exceptionSlot().textContent).toBe('+ New exception · draft kept')
    openExceptionForm()
    expect(field('Scheduled date').value).toBe('2031-06-18')
    fireEvent.keyDown(field('Scheduled date'), { key: 'Escape' })
    expect(exceptionForm().hidden).toBe(true)
    expect(document.activeElement).toBe(exceptionSlot())
  })

  it('stays closed while the list loads, shows as the empty state, and stays open after the first add', async () => {
    let answer!: (rows: VestDateExceptionOut[]) => void
    vi.mocked(fetchVestExceptions)
      .mockReturnValueOnce(new Promise<VestDateExceptionOut[]>((resolve) => { answer = resolve }))
      .mockResolvedValueOnce([JUNE])
    renderPanel()
    expect(exceptionForm().hidden).toBe(true)

    await act(async () => answer([]))
    expect(exceptionForm().hidden).toBe(false)
    expect(screen.queryByRole('button', { name: 'Close the new exception form' })).toBeNull()
    type('Scheduled date', '2031-06-18')
    type('Actual date', '2031-06-17')
    fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
    await screen.findByText('broker moved it')
    // Latched open: the first add does not close the form under the caret.
    expect(exceptionForm().hidden).toBe(false)
    expect(document.activeElement).toBe(field('Scheduled date'))
    expect(screen.getByRole('button', { name: 'Close the new exception form' })).toBeTruthy()
  })

  it('hands the caret to the slot when a delete’s last fallback is the closed form', async () => {
    // The neighbour the delete aimed for is gone after the reload too (another tab's work).
    vi.mocked(fetchVestExceptions).mockResolvedValueOnce([MARCH, DECEMBER]).mockResolvedValueOnce([JUNE])
    renderPanel()
    const remove = await screen.findByRole('button', { name: 'Delete the exception for Mar 19, 2031' })
    remove.focus()
    fireEvent.click(remove)

    await screen.findByText('Deleted the exception for Mar 19, 2031')
    expect(exceptionForm().hidden).toBe(true)
    expect(document.activeElement).toBe(exceptionSlot())
  })

  it('lands a delete that empties the list on Add exception, the form open as the empty state', async () => {
    vi.mocked(fetchVestExceptions).mockResolvedValueOnce([MARCH]).mockResolvedValueOnce([])
    renderPanel()
    const remove = await screen.findByRole('button', { name: 'Delete the exception for Mar 19, 2031' })
    expect(exceptionForm().hidden).toBe(true)
    remove.focus()
    fireEvent.click(remove)

    await screen.findByText('Deleted the exception for Mar 19, 2031')
    expect(exceptionForm().hidden).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add exception' }))
  })

  it('holds Close and Escape while a save is in flight, so its status is never put away unseen', async () => {
    // The create is held, so the save's own moment can be read (spec §1.2: a save in flight holds
    // the inset — the form's own saving flag, not the card's busy, which a delete sets too).
    let land!: (created: Awaited<ReturnType<typeof createVestException>>) => void
    vi.mocked(createVestException).mockReturnValueOnce(new Promise((resolve) => { land = resolve }))
    renderPanel()
    await screen.findByText('moved for a holiday')

    openExceptionForm()
    type('Scheduled date', '2031-06-18')
    type('Actual date', '2031-06-17')
    fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
    expect(createVestException).toHaveBeenCalledTimes(1)
    const close = () => screen.getByRole('button', { name: 'Close the new exception form' }) as HTMLButtonElement
    // Still offered, so the foot does not jump — only held, the house way: quiet, never natively
    // disabled (that would drop a caret on it to <body>), and a press is swallowed.
    expect(close().getAttribute('aria-disabled')).toBe('true')
    expect(close().disabled).toBe(false)
    fireEvent.click(close())
    expect(exceptionForm().hidden).toBe(false)
    fireEvent.keyDown(field('Scheduled date'), { key: 'Escape' })
    expect(exceptionForm().hidden).toBe(false)

    await act(async () => land({ data: JUNE, batchId: 'batch-7' }))
    // The save, its reload included, has landed: Close is Close again, and Escape puts the form away
    // once more (the grants card's test presses Close itself).
    await waitFor(() => expect(close().getAttribute('aria-disabled')).toBeNull())
    expect(exceptionForm().hidden).toBe(false)
    fireEvent.keyDown(field('Scheduled date'), { key: 'Escape' })
    expect(exceptionForm().hidden).toBe(true)
  })
})
