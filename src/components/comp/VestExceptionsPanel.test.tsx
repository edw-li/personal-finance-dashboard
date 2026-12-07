import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '../../api/client'
import { createVestException, deleteVestException, fetchVestExceptions } from '../../api/comp'
import { undoBatch } from '../../api/lifecycle'
import ToastProvider from '../ToastProvider'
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

    type('Scheduled date', '2031-06-18')
    type('Actual date', '2031-06-17')
    type('Exception note', '  broker moved it  ')
    fireEvent.click(screen.getByRole('button', { name: 'Add exception' }))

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

    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await screen.findByText('Undone — the Jun 18, 2031 exception is gone')
    expect(undoBatch).toHaveBeenCalledWith('batch-7')
    expect(screen.queryByText('broker moved it')).toBeNull()
    expect(onChanged).toHaveBeenCalledTimes(2)
  })

  it('requires both dates before spending a request, caret on the first one missing', async () => {
    renderPanel()
    await screen.findByText('moved for a holiday')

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
