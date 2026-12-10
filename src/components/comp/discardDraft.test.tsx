import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '../../api/client'
import {
  createRsuGrant,
  createVestException,
  deleteRsuGrant,
  deleteVestException,
  fetchVestExceptions,
  updateRsuGrant,
} from '../../api/comp'
import { undoBatch } from '../../api/lifecycle'
import ToastProvider from '../ToastProvider'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { rsuGrant } from '../../testing/compFixtures'
import { installRealisticFocus } from '../../testing/realisticFocus'
import type { RsuGrantOut, VestDateExceptionOut } from '../../types/api'
import RsuGrantsPanel from './RsuGrantsPanel'
import VestExceptionsPanel from './VestExceptionsPanel'

vi.mock('../../api/comp', () => ({
  createRsuGrant: vi.fn(),
  updateRsuGrant: vi.fn(),
  deleteRsuGrant: vi.fn(),
  fetchVestExceptions: vi.fn(),
  createVestException: vi.fn(),
  deleteVestException: vi.fn(),
}))
vi.mock('../../api/lifecycle', () => ({ undoBatch: vi.fn() }))

// "Discard draft" in the comp page's two add forms (2026-12-09 dialog polish spec §5). Invented grants and
// days only: the repository is public.

// Browser focus rules (2026-12-09 dialog surfaces, review decision I7): a parked form, or the page under a
// dialog, refuses the caret here as it does in a browser.
let restoreFocus: () => void = () => {}
beforeEach(() => {
  restoreFocus = installRealisticFocus()
})
afterEach(() => {
  cleanup()
  restoreFocus()
  vi.resetAllMocks()
})

/** A browser's click focuses the button it lands on; jsdom's does not. */
const press = (button: HTMLElement) => {
  button.focus()
  fireEvent.click(button)
}
const box = (id: string) => document.getElementById(id) as HTMLInputElement
const type = (id: string, value: string) => fireEvent.change(box(id), { target: { value } })

describe('RsuGrantsPanel — Discard draft', () => {
  const HIRING: RsuGrantOut = rsuGrant({ id: 7, label: 'Hiring grant' })

  function renderGrants(grants: RsuGrantOut[] = []) {
    return render(
      <ToastProvider>
        <DetailPanelProvider>
          <RsuGrantsPanel grants={grants} seedCandidates={[]} events={[]} onChanged={vi.fn()} />
        </DetailPanelProvider>
      </ToastProvider>,
    )
  }

  const slot = () => screen.getByRole('button', { name: /^\+ New grant/ })
  const newGrant = () => screen.getByRole('dialog', { name: 'New grant' })
  const discard = () => within(newGrant()).queryByRole('button', { name: 'Discard draft — new grant' })

  /** The add form holding a draft: a label, a count, a price and a vesting shape of its own. */
  function typeDraft() {
    fireEvent.click(slot())
    type('grant-label', 'Retention grant')
    type('grant-shares', '240')
    type('grant-price', '61.25')
    fireEvent.change(box('comp-grant-vesting'), { target: { value: 'cliff_1y' } })
  }

  it('shows after Close only while the add form holds a draft', () => {
    renderGrants()
    fireEvent.click(slot())
    expect(discard()).toBeNull()

    type('grant-label', 'Retention grant')
    const button = discard()!
    expect(button.textContent).toBe('Discard draft — new grant')
    const foot = newGrant().querySelector('.form-inset-foot')!
    expect([...foot.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Add grant', 'Close', 'Discard draft — new grant',
    ])

    // Typed back to the empty form, the draft is gone, and the button with it.
    type('grant-label', '')
    expect(discard()).toBeNull()
  })

  it('empties the form, keeps the dialog open and puts the caret in Label', () => {
    renderGrants()
    typeDraft()
    const dialog = newGrant()
    expect(slot().textContent).toBe('+ New grant · draft kept')

    press(discard()!)

    expect(box('grant-label').value).toBe('')
    expect(box('grant-shares').value).toBe('')
    expect(box('grant-price').value).toBe('')
    // The add's own empty form: the common 4-year quarterly shape, single-share rounding.
    expect(box('comp-grant-vesting').value).toBe('quarterly_4y')
    expect(box('grant-vest-quantum').value).toBe('1')
    expect(newGrant()).toBe(dialog)
    expect(dialog.contains(box('grant-label'))).toBe(true)
    expect(document.activeElement).toBe(box('grant-label'))
    expect(discard()).toBeNull()
    expect(slot().textContent).toBe('+ New grant')
    // Never a request: the draft was never saved.
    expect(createRsuGrant).not.toHaveBeenCalled()
    expect(updateRsuGrant).not.toHaveBeenCalled()
    expect(deleteRsuGrant).not.toHaveBeenCalled()
  })

  it("clears the form's refusal and its save's", async () => {
    vi.mocked(createRsuGrant).mockRejectedValue(new ApiError('That label is already a grant', 409))
    renderGrants()
    fireEvent.click(slot())
    type('grant-label', 'Retention grant')
    fireEvent.click(within(newGrant()).getByRole('button', { name: 'Add grant' }))
    expect(within(newGrant()).getByRole('alert').textContent).toBe(
      'Label, shares, price and the first vest date are required',
    )
    press(discard()!)
    expect(within(newGrant()).queryByRole('alert')).toBeNull()

    type('grant-label', 'Retention grant')
    type('grant-shares', '240')
    type('grant-price', '61.25')
    type('grant-first-vest', '2031-06-18')
    fireEvent.click(within(newGrant()).getByRole('button', { name: 'Add grant' }))
    expect((await within(newGrant()).findByRole('alert')).textContent).toBe('That label is already a grant')
    press(discard()!)
    expect(within(newGrant()).queryByRole('alert')).toBeNull()
    expect(newGrant().querySelector('.save-status')).toBeNull()
    expect(box('grant-label').value).toBe('')
    expect(document.activeElement).toBe(box('grant-label'))
  })

  it('never shows during an edit', () => {
    renderGrants([HIRING])
    fireEvent.click(screen.getByRole('button', { name: 'Edit the Hiring grant' }))
    const dialog = screen.getByRole('dialog')
    expect(box('grant-label').value).toBe('Hiring grant')
    type('grant-label', 'Hiring grant, amended')
    expect(within(dialog).queryByRole('button', { name: /Discard draft/ })).toBeNull()
  })
})

describe('VestExceptionsPanel — Discard draft', () => {
  // Real company vest days, invented exceptions: 2031-03-19 is March's 3rd Wednesday, 2031-06-18 June's.
  const MARCH: VestDateExceptionOut = { id: 1, scheduled_date: '2031-03-19', actual_date: '2031-03-18', note: 'a holiday' }
  const JUNE: VestDateExceptionOut = { id: 3, scheduled_date: '2031-06-18', actual_date: '2031-06-17', note: 'the broker moved it' }

  beforeEach(() => {
    vi.mocked(fetchVestExceptions).mockResolvedValue([MARCH])
    vi.mocked(createVestException).mockResolvedValue({ data: JUNE, batchId: 'batch-3' })
    vi.mocked(deleteVestException).mockResolvedValue({ batchId: 'exception-batch' })
    vi.mocked(undoBatch).mockResolvedValue(undefined as never)
  })

  function renderExceptions() {
    return render(
      <ToastProvider>
        <DetailPanelProvider>
          <VestExceptionsPanel onChanged={vi.fn().mockResolvedValue(undefined)} />
        </DetailPanelProvider>
      </ToastProvider>,
    )
  }

  const slot = () => screen.getByRole('button', { name: /^\+ New exception/ })
  const newException = () => screen.getByRole('dialog', { name: 'New exception' })
  const discard = () => within(newException()).queryByRole('button', { name: 'Discard draft — new exception' })

  it('shows only with a draft, empties the form, keeps the dialog open and puts the caret in the first box', async () => {
    renderExceptions()
    await screen.findByText('a holiday')
    fireEvent.click(slot())
    expect(discard()).toBeNull()

    type('comp-exception-scheduled', '2031-06-18')
    type('comp-exception-note', 'the broker moved it')
    const dialog = newException()
    const foot = dialog.querySelector('.form-inset-foot')!
    expect([...foot.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Add exception', 'Close', 'Discard draft — new exception',
    ])

    press(discard()!)

    expect(box('comp-exception-scheduled').value).toBe('')
    expect(box('comp-exception-actual').value).toBe('')
    expect(box('comp-exception-note').value).toBe('')
    expect(newException()).toBe(dialog)
    expect(document.activeElement).toBe(box('comp-exception-scheduled'))
    expect(discard()).toBeNull()
    expect(slot().textContent).toBe('+ New exception')
    expect(createVestException).not.toHaveBeenCalled()
  })

  it("clears the form's refusal and its save's", async () => {
    vi.mocked(createVestException).mockRejectedValue(new ApiError('conflict', 409))
    renderExceptions()
    await screen.findByText('a holiday')
    fireEvent.click(slot())
    type('comp-exception-scheduled', '2031-06-18')
    fireEvent.click(within(newException()).getByRole('button', { name: 'Add exception' }))
    expect(within(newException()).getByRole('alert').textContent).toBe('The scheduled and actual dates are both required')
    press(discard()!)
    expect(within(newException()).queryByRole('alert')).toBeNull()

    type('comp-exception-scheduled', '2031-03-19')
    type('comp-exception-actual', '2031-03-20')
    fireEvent.click(within(newException()).getByRole('button', { name: 'Add exception' }))
    expect((await within(newException()).findByRole('alert')).textContent).toBe('That vest day already has an exception')
    press(discard()!)
    expect(within(newException()).queryByRole('alert')).toBeNull()
    expect(document.activeElement).toBe(box('comp-exception-scheduled'))
  })

  it("leaves the last add's landing waiting for Close", async () => {
    vi.mocked(fetchVestExceptions).mockResolvedValueOnce([MARCH]).mockResolvedValueOnce([MARCH, JUNE])
    renderExceptions()
    await screen.findByText('a holiday')
    fireEvent.click(slot())
    type('comp-exception-scheduled', '2031-06-18')
    type('comp-exception-actual', '2031-06-17')
    fireEvent.click(within(newException()).getByRole('button', { name: 'Add exception' }))
    await screen.findByText('the broker moved it')
    await waitFor(() => expect(box('comp-exception-scheduled').value).toBe(''))
    const row = () => screen.getByText('the broker moved it').closest('tr') as HTMLElement
    expect(row().hasAttribute('data-flash')).toBe(false)

    // The next entry, begun and thrown away: the saved row still lands once the dialog is put away.
    type('comp-exception-note', 'a second thought')
    press(discard()!)
    fireEvent.click(within(newException()).getByRole('button', { name: 'Close the new exception form' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(row().hasAttribute('data-flash')).toBe(true)
  })
})
