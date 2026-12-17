import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetServerTodayForTests, setServerToday } from '../../utils/productToday'
import { installRealisticFocus } from '../../testing/realisticFocus'
import DetailPanelProvider from '../details/DetailPanelProvider'
import { ConfirmProvider } from '../feedback/confirm'
import type { BankTransaction } from '../../api/bankTransactions'
import { CATEGORIES, PEOPLE, page, txn } from './fixtures.testing'
import TransactionsDialog from './TransactionsDialog'

vi.mock('../../api/bankTransactions', () => ({
  fetchBankTransactions: vi.fn(),
  placeBankTransaction: vi.fn(),
  addBankTransaction: vi.fn(),
  editBankTransaction: vi.fn(),
  removeBankTransaction: vi.fn(),
}))
import { fetchBankTransactions, placeBankTransaction } from '../../api/bankTransactions'

// The transactions dialog the Monthly update opens (spec §11.4): the one list, titled by the month,
// seeded from what opened it, and it tells its opener whether anything was written.

let restoreFocus: () => void = () => {}
beforeEach(() => {
  restoreFocus = installRealisticFocus()
  setServerToday('2026-12-17')
  vi.mocked(fetchBankTransactions).mockResolvedValue(page([txn()]))
})
afterEach(() => {
  cleanup()
  restoreFocus()
  vi.clearAllMocks()
  resetServerTodayForTests()
})

function Opener({ initial, onClose }: { initial?: { state?: 'unplaced'; categoryId?: number; takeHome?: boolean }; onClose: (changed: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  return (
    <ConfirmProvider>
      <DetailPanelProvider>
        <button ref={opener} type="button" onClick={() => setOpen(true)}>31 transactions</button>
        <TransactionsDialog
          open={open}
          month="2026-11-01"
          categories={CATEGORIES}
          people={PEOPLE}
          initial={initial}
          returnTo={opener}
          onClose={(changed) => {
            setOpen(false)
            onClose(changed)
          }}
        />
      </DetailPanelProvider>
    </ConfirmProvider>
  )
}

const lastQuery = () => vi.mocked(fetchBankTransactions).mock.calls.at(-1)?.[0]

describe('the transactions dialog', () => {
  it('is titled by its month, holds the list, and closes with nothing written', async () => {
    const onClose = vi.fn()
    render(<Opener onClose={onClose} />)
    const trigger = screen.getByRole('button', { name: '31 transactions' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: 'November transactions' })
    expect(await within(dialog).findByText('Example Market')).toBeTruthy()
    expect(lastQuery()).toMatchObject({ month: '2026-11-01', state: 'all' })
    // Nothing unsaved is ever asked about: every change saved as it was made.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText('Discard your changes?')).toBeNull()
    expect(onClose).toHaveBeenCalledWith(false)
    expect(document.activeElement).toBe(trigger)
  })

  it('opens on the category it was opened from, with a filter that clears category_id once removed', async () => {
    render(<Opener initial={{ categoryId: 4 }} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '31 transactions' }))
    const dialog = await screen.findByRole('dialog', { name: 'November transactions' })
    await within(dialog).findByText('Example Market')
    expect(lastQuery()).toMatchObject({ categoryId: 4 })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove the Groceries filter' }))
    await waitFor(() => expect(lastQuery()).not.toHaveProperty('categoryId'))
  })

  it('opens on To place or on take-home when asked, and afresh each time', async () => {
    const view = render(<Opener initial={{ state: 'unplaced' }} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '31 transactions' }))
    let dialog = await screen.findByRole('dialog', { name: 'November transactions' })
    await within(dialog).findByText('Example Market')
    expect(lastQuery()).toMatchObject({ state: 'unplaced' })
    // The reader moves to All, closes, and opens again: the dialog starts from what opened it.
    fireEvent.click(within(dialog).getByRole('button', { name: /^All/ }))
    await waitFor(() => expect(lastQuery()).toMatchObject({ state: 'all' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '31 transactions' }))
    dialog = await screen.findByRole('dialog', { name: 'November transactions' })
    await waitFor(() => expect(lastQuery()).toMatchObject({ state: 'unplaced' }))
    view.unmount()
    render(<Opener initial={{ takeHome: true }} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '31 transactions' }))
    dialog = await screen.findByRole('dialog', { name: 'November transactions' })
    await within(dialog).findByText('Example Market')
    expect(lastQuery()).toMatchObject({ takeHome: true })
    expect(within(dialog).getByRole('button', { name: 'Remove the Take-home pay filter' })).toBeTruthy()
  })

  it('tells its opener something changed only when a write landed', async () => {
    const row = txn()
    vi.mocked(fetchBankTransactions).mockResolvedValue(page([row]))
    vi.mocked(placeBankTransaction).mockResolvedValue({ transaction: { ...row, decided: true }, also_placed: 0 })
    const onClose = vi.fn()
    render(<Opener onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: '31 transactions' }))
    const dialog = await screen.findByRole('dialog', { name: 'November transactions' })
    await within(dialog).findByText('Example Market')
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'category:5' } })
    await waitFor(() => expect(placeBankTransaction).toHaveBeenCalled())
    await within(dialog).findByText('Always put Example Market in Dining?')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true))
    // The next opening starts unchanged, and its offer is gone with the dialog.
    fireEvent.click(screen.getByRole('button', { name: '31 transactions' }))
    const again = await screen.findByRole('dialog', { name: 'November transactions' })
    await within(again).findByText('Example Market')
    expect(within(again).queryByText('Always put Example Market in Dining?')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenLastCalledWith(false))
  })

  it('holds its close while a placement is on the wire, then tells its opener the write landed', async () => {
    const row = txn()
    vi.mocked(fetchBankTransactions).mockResolvedValue(page([row]))
    let release: (value: { transaction: BankTransaction; also_placed: number }) => void = () => {}
    vi.mocked(placeBankTransaction).mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    const onClose = vi.fn()
    render(<Opener onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: '31 transactions' }))
    const dialog = await screen.findByRole('dialog', { name: 'November transactions' })
    await within(dialog).findByText('Example Market')
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'category:5' } })
    await waitFor(() => expect(placeBankTransaction).toHaveBeenCalled())
    // Escape and × wait for the save: closing now would tell the opener nothing was written.
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('dialog', { name: 'November transactions' })).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => release({ transaction: { ...row, decided: true }, also_placed: 0 }))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenCalledWith(true))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stacks the add form over the list, and Escape puts away only the form', async () => {
    render(<Opener onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '31 transactions' }))
    const list = await screen.findByRole('dialog', { name: 'November transactions' })
    await within(list).findByText('Example Market')
    const add = within(list).getByRole('button', { name: 'Add a transaction' })
    add.focus()
    fireEvent.click(add)
    const form = await screen.findByRole('dialog', { name: 'Add a transaction' })
    expect(within(form).getByLabelText('Description')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a transaction' })).toBeNull())
    expect(screen.getByRole('dialog', { name: 'November transactions' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a transaction' }))
  })

  it('names a month outside the server’s year with its year', async () => {
    function Old() {
      return (
        <ConfirmProvider>
          <DetailPanelProvider>
            <TransactionsDialog open month="2025-11-01" categories={CATEGORIES} people={PEOPLE} onClose={vi.fn()} />
          </DetailPanelProvider>
        </ConfirmProvider>
      )
    }
    render(<Old />)
    expect(await screen.findByRole('dialog', { name: 'November 2025 transactions' })).toBeTruthy()
  })
})
