import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '../../api/client'
import { createVestException, deleteVestException, fetchVestExceptions } from '../../api/comp'
import { undoBatch } from '../../api/lifecycle'
import ToastProvider from '../ToastProvider'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { expectInDocumentOrder } from '../../testing/domOrder'
import { installRealisticFocus } from '../../testing/realisticFocus'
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
  // The app's order (App.tsx): the toasts outside the dialog layer's provider, the page inside it.
  return render(
    <ToastProvider>
      <DetailPanelProvider>
        <VestExceptionsPanel onChanged={onChanged} />
      </DetailPanelProvider>
    </ToastProvider>,
  )
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })
const table = () => screen.getByRole('table')
/** The exception form and its "+ New exception" slot. Role queries skip a hidden subtree — closed, the
 *  form waits in the dialog layer's hidden holder — so the form is found through its first box; open is
 *  `form.hidden === false`. The slot never hides now (2026-12-09 dialog surfaces spec §3.3). */
const exceptionForm = () => document.getElementById('comp-exception-scheduled')?.closest('form') as HTMLFormElement
const exceptionSlot = () => screen.getByRole('button', { name: /^\+ New exception/ }) as HTMLButtonElement
const exceptionsCard = () => screen.getByRole('heading', { name: /Vest-date exceptions/ }).closest('section') as HTMLElement
const exceptionDialog = () => screen.getByRole('dialog', { name: 'New exception' })

/** Open the dialog from its slot and say it is open: a label query finds a box in a hidden form. */
function openExceptionForm() {
  fireEvent.click(exceptionSlot())
  expect(exceptionForm().hidden).toBe(false)
}

// Browser focus rules (2026-12-09 dialog surfaces, review decision I7): a form parked out of the page,
// or the page under an open dialog, refuses the caret here as it does in a browser.
let restoreFocus: () => void

beforeEach(() => {
  restoreFocus = installRealisticFocus()
  vi.mocked(fetchVestExceptions).mockResolvedValue([MARCH, DECEMBER])
  vi.mocked(createVestException).mockResolvedValue({ data: JUNE, batchId: 'batch-7' })
  vi.mocked(deleteVestException).mockResolvedValue({ batchId: 'exception-batch' })
  vi.mocked(undoBatch).mockResolvedValue(undefined as never)
  onChanged.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  restoreFocus()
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

describe('VestExceptionsPanel — the form in a dialog (2026-12-09 dialog surfaces spec §4 #2)', () => {
  it('lists the exceptions first, with the form closed behind "+ New exception"', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

    expect(exceptionForm().hidden).toBe(true)
    expect(exceptionSlot().textContent).toBe('+ New exception')
    expect(exceptionSlot().parentElement!.hidden).toBe(false)
    expectInDocumentOrder(table(), exceptionSlot())
    // The slot opens a dialog (spec §4 #2): closed, the form waits out of the page — never unmounted,
    // its ids still resolve — and no dialog is up.
    expect(exceptionSlot().getAttribute('aria-haspopup')).toBe('dialog')
    expect(exceptionsCard().contains(exceptionForm())).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    // Out of the accessibility tree while closed: its submit is not offered.
    expect(screen.queryByRole('button', { name: 'Add exception' })).toBeNull()
  })

  it('opens from the slot in a small dialog with the caret in Scheduled date, its three boxes in one grid', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')
    openExceptionForm()

    await waitFor(() => expect(document.activeElement).toBe(field('Scheduled date')))
    // Its own dialog, small (spec §4 #2), titled for the form: an add has no row to name, so no
    // subtitle. The slot stays under the list, for the caret to come back to.
    const dialog = exceptionDialog()
    expect(dialog.contains(exceptionForm())).toBe(true)
    expect(dialog.classList.contains('dialog-s')).toBe(true)
    expect(dialog.querySelector('.dialog-subtitle')).toBeNull()
    expect(exceptionSlot().parentElement!.hidden).toBe(false)
    // The dialog is its frame: no raised inset (spec §3.3), under the form's own class.
    expect(exceptionForm().className).toBe('form-inset comp-exception-form')
    // The head stays in the form as on main; the dialog's CSS hides it (spec §10.1, M9).
    expect(exceptionForm().querySelector(':scope > .form-inset-head > h3.form-inset-title')?.textContent).toBe('New exception')
    // One group (manage tabs spec §1.3): no fieldset and no legend. The boxes sit straight in the
    // grid, and the dialog's title names them.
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
    // Every form's foot order (manage tabs spec §1.4): the submit, Close in add mode, then the status text.
    type('Scheduled date', '2031-06-18')
    expectInDocumentOrder(add, close, within(foot).getByText('Unsaved changes'))
  })

  it('closes on Close, Escape or the dialog’s ×, keeping the draft, with the caret on the slot', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

    openExceptionForm()
    type('Scheduled date', '2031-06-18')
    fireEvent.click(screen.getByRole('button', { name: 'Close the new exception form' }))
    expect(exceptionForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(exceptionSlot())
    expect(exceptionSlot().textContent).toBe('+ New exception · draft kept')
    openExceptionForm()
    expect(field('Scheduled date').value).toBe('2031-06-18')
    // The provider's Escape is the form's Escape now (spec §3.3): in add mode it does what Close does.
    fireEvent.keyDown(field('Scheduled date'), { key: 'Escape' })
    expect(exceptionForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(exceptionSlot())
    openExceptionForm()
    fireEvent.click(within(exceptionDialog()).getByRole('button', { name: 'Close' }))
    expect(exceptionForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(exceptionSlot())
    expect(field('Scheduled date').value).toBe('2031-06-18')
  })

  // 2026-12-09 dialog polish D33, replacing D6: a click outside puts the form away as Close does — an
  // add keeps its draft, so nothing typed is lost to it and nothing asks.
  it('puts the form away on a click outside, the draft kept and the caret on the slot (D33)', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

    openExceptionForm()
    type('Scheduled date', '2031-06-18')
    const backdrop = document.querySelector('.dialog-layer > .dialog-backdrop') as HTMLElement
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
    expect(exceptionForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(exceptionSlot())
    expect(exceptionSlot().textContent).toBe('+ New exception · draft kept')
    expect(field('Scheduled date').value).toBe('2031-06-18')
  })

  it('stays closed while the list loads and for an empty list, and an add keeps it open for the next one', async () => {
    let answer!: (rows: VestDateExceptionOut[]) => void
    vi.mocked(fetchVestExceptions)
      .mockReturnValueOnce(new Promise<VestDateExceptionOut[]>((resolve) => { answer = resolve }))
      .mockResolvedValueOnce([JUNE])
    renderPanel()
    expect(exceptionForm().hidden).toBe(true)

    await act(async () => answer([]))
    // Batch 2 opened the form as the empty state; an empty list now waits behind its slot (spec D10).
    expect(exceptionForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(exceptionSlot().parentElement!.hidden).toBe(false)
    openExceptionForm()
    // Add mode offers Close even with no list behind it: the draft waits behind the slot.
    expect(screen.getByRole('button', { name: 'Close the new exception form' })).toBeTruthy()
    type('Scheduled date', '2031-06-18')
    type('Actual date', '2031-06-17')
    fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
    await screen.findByText('broker moved it')
    // The one add that keeps its dialog (spec §4 #2, D15): emptied for the next entry, the caret in
    // its first box, and Close still there to end it.
    expect(exceptionForm().hidden).toBe(false)
    expect(exceptionDialog().contains(exceptionForm())).toBe(true)
    expect(field('Scheduled date').value).toBe('')
    expect(document.activeElement).toBe(field('Scheduled date'))
    expect(screen.getByRole('button', { name: 'Close the new exception form' })).toBeTruthy()
  })

  it('keeps the page under the dialog still while it stays open; Close lets the saved row land', async () => {
    vi.mocked(fetchVestExceptions)
      .mockResolvedValueOnce([MARCH, DECEMBER])
      .mockResolvedValueOnce([MARCH, JUNE, DECEMBER])
    // jsdom has no scrollIntoView (the ChartCard test's idiom): a spy records which rows the page scrolls to.
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true, writable: true })
    try {
      renderPanel()
      await screen.findByText('moved for a holiday')
      const page = () => exceptionsCard().closest('.detail-layout-content') as HTMLElement
      expect(page().hasAttribute('inert')).toBe(false)

      openExceptionForm()
      // Under the dialog the page is inert (spec §2.2): its rows and Deletes wait until it closes.
      expect(page().hasAttribute('inert')).toBe(true)
      type('Scheduled date', '2031-06-18')
      type('Actual date', '2031-06-17')
      fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))
      await screen.findByText('broker moved it')
      const row = () => screen.getByText('broker moved it').closest('tr') as HTMLElement
      await waitFor(() => expect(field('Scheduled date').value).toBe(''))
      // The saved row's reveal and flash wait for the dialog (spec §10.1): nothing under the scrim
      // scrolls or flashes while the next entry is typed, and the caret stays in the first box.
      expect(scrollIntoView.mock.instances).not.toContain(row())
      expect(row().hasAttribute('data-flash')).toBe(false)
      expect(document.activeElement).toBe(field('Scheduled date'))
      expect(page().hasAttribute('inert')).toBe(true)

      fireEvent.click(screen.getByRole('button', { name: 'Close the new exception form' }))
      // Put away, the dialog lets the row land — shown and flashed — and the caret goes to the slot.
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(page().hasAttribute('inert')).toBe(false)
      expect(scrollIntoView.mock.instances).toContain(row())
      expect(row().hasAttribute('data-flash')).toBe(true)
      expect(document.activeElement).toBe(exceptionSlot())
      // Emptied by its save, the form holds no draft to keep.
      expect(exceptionSlot().textContent).toBe('+ New exception')
    } finally {
      if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original)
      else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    }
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

  it('lands a delete that empties the list on the slot, the form still closed (D10)', async () => {
    vi.mocked(fetchVestExceptions).mockResolvedValueOnce([MARCH]).mockResolvedValueOnce([])
    renderPanel()
    const remove = await screen.findByRole('button', { name: 'Delete the exception for Mar 19, 2031' })
    expect(exceptionForm().hidden).toBe(true)
    remove.focus()
    fireEvent.click(remove)

    await screen.findByText('Deleted the exception for Mar 19, 2031')
    // Batch 2 opened the emptied list's form as its empty state, the caret on Add exception. An empty
    // list now waits behind its slot (spec D10), and the slot takes the caret.
    expect(exceptionForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(exceptionSlot())
  })

  it('holds Close, × and Escape while a save is in flight, so its status is never put away unseen', async () => {
    // The create is held, so the save's own moment can be read (spec §1.2: a save in flight holds
    // the form — the form's own saving flag, not the card's busy, which a delete sets too).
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
    const x = () => within(exceptionDialog()).getByRole('button', { name: 'Close' }) as HTMLButtonElement
    // Still offered, so the foot does not jump — only held, the house way: quiet, never natively
    // disabled (that would drop a caret on it to <body>), and a press is swallowed.
    expect(close().getAttribute('aria-disabled')).toBe('true')
    expect(close().disabled).toBe(false)
    fireEvent.click(close())
    expect(exceptionForm().hidden).toBe(false)
    fireEvent.keyDown(field('Scheduled date'), { key: 'Escape' })
    expect(exceptionForm().hidden).toBe(false)
    // The dialog's own × is held the same way.
    expect(x().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(x())
    expect(exceptionForm().hidden).toBe(false)

    await act(async () => land({ data: JUNE, batchId: 'batch-7' }))
    // The save, its reload included, has landed: the dialog stays for the next entry (spec §4 #2),
    // Close and × are themselves again, and Escape puts the dialog away once more.
    await waitFor(() => expect(close().getAttribute('aria-disabled')).toBeNull())
    expect(x().getAttribute('aria-disabled')).toBeNull()
    expect(exceptionForm().hidden).toBe(false)
    fireEvent.keyDown(field('Scheduled date'), { key: 'Escape' })
    expect(exceptionForm().hidden).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
