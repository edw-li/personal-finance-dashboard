import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BankTransaction } from '../../api/bankTransactions'
import { ApiError } from '../../api/client'
import { resetServerTodayForTests, setServerToday } from '../../utils/productToday'
import { byHand, CATEGORIES, PEOPLE } from './fixtures.testing'
import HandTransactionDialog from './HandTransactionDialog'

vi.mock('../../api/bankTransactions', () => ({
  addBankTransaction: vi.fn(),
  editBankTransaction: vi.fn(),
}))
import { addBankTransaction, editBankTransaction } from '../../api/bankTransactions'

// "Add a transaction" and a hand-added row's Edit (spec §11.4): the small form in its own dialog. Outside
// a dialog provider the dialog renders inline, which is all these tests need.

beforeEach(() => setServerToday('2026-12-17'))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  resetServerTodayForTests()
})

function Host({
  month = '2026-11-01',
  editRow = null,
  onSaved = vi.fn(),
}: {
  month?: string
  editRow?: BankTransaction | null
  onSaved?: (saved: BankTransaction) => void
}) {
  const [editing, setEditing] = useState<BankTransaction | null>(editRow)
  return (
    <>
      <HandTransactionDialog
        month={month}
        categories={CATEGORIES}
        people={PEOPLE}
        editing={editing}
        onEditEnd={() => setEditing(null)}
        onSaved={onSaved}
      />
      {editRow !== null && <button type="button" onClick={() => setEditing(editRow)}>Edit again</button>}
    </>
  )
}

const form = () => screen.getByRole('form', { name: /transaction/ })

function fill({ date = '2026-11-12', description = 'Cash at the farmers market', amount = '25', where = 'category:4' } = {}) {
  fireEvent.change(screen.getByLabelText('Date'), { target: { value: date } })
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: description } })
  const amountBox = screen.getByLabelText('Amount')
  fireEvent.focus(amountBox)
  fireEvent.change(amountBox, { target: { value: amount } })
  fireEvent.blur(amountBox)
  fireEvent.change(screen.getByLabelText('Where it goes'), { target: { value: where } })
}

describe('adding a transaction by hand', () => {
  it('opens from its button with the month’s days only, and sends what was typed', async () => {
    const saved = byHand()
    vi.mocked(addBankTransaction).mockResolvedValue(saved)
    const onSaved = vi.fn()
    render(<Host onSaved={onSaved} />)
    expect(screen.queryByRole('form', { name: /transaction/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    const date = screen.getByLabelText('Date') as HTMLInputElement
    expect(date.min).toBe('2026-11-01')
    expect(date.max).toBe('2026-11-30')
    expect((screen.getByLabelText('Description') as HTMLInputElement).maxLength).toBe(255)
    fill()
    fireEvent.click(within(form()).getByRole('button', { name: 'Add transaction' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved))
    expect(addBankTransaction).toHaveBeenCalledWith({
      spent_on: '2026-11-12',
      description: 'Cash at the farmers market',
      amount: '25.00',
      target: 'category',
      category_id: 4,
      person_id: null,
    })
    // The add closes the form and empties it for the next one.
    await waitFor(() => expect(screen.queryByRole('form', { name: /transaction/ })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe('')
  })

  it('offers the active categories, take-home per person and Not counted, after a prompt', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    const options = within(screen.getByLabelText('Where it goes')).getAllByRole('option').map((o) => o.textContent)
    expect(options).toEqual([
      'Choose where it goes', 'Groceries', 'Dining', 'Bills', 'Take-home pay · Alex', 'Take-home pay · Sam', 'Not counted',
    ])
  })

  it('takes a refund as a negative amount', async () => {
    vi.mocked(addBankTransaction).mockResolvedValue(byHand())
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    fill({ amount: '-5.5', where: 'category:5', date: '2026-11-30' })
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }))
    await waitFor(() => expect(addBankTransaction).toHaveBeenCalled())
    expect(vi.mocked(addBankTransaction).mock.calls[0][0]).toMatchObject({
      spent_on: '2026-11-30', amount: '-5.50', target: 'category', category_id: 5, person_id: null,
    })
  })

  it('takes take-home as the pay received, positive, and sends it as money in for its person', async () => {
    vi.mocked(addBankTransaction).mockResolvedValue(byHand())
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    const rules = screen.getByText('Money spent is positive; a refund is negative.')
    expect(screen.getByLabelText('Amount').getAttribute('aria-describedby')).toBe(rules.id)
    fill({ amount: '2600', where: 'take_home:2', date: '2026-11-30' })
    // The rules line follows Where it goes.
    expect(rules.textContent).toBe('Pay received is positive; pay taken back is negative.')
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }))
    await waitFor(() => expect(addBankTransaction).toHaveBeenCalled())
    expect(vi.mocked(addBankTransaction).mock.calls[0][0]).toMatchObject({
      spent_on: '2026-11-30', amount: '-2600.00', target: 'take_home', category_id: null, person_id: 2,
    })
  })

  it('takes pay taken back as a negative take-home amount, which lowers take-home', async () => {
    vi.mocked(addBankTransaction).mockResolvedValue(byHand())
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    fill({ amount: '-40', where: 'take_home:1' })
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }))
    await waitFor(() => expect(addBankTransaction).toHaveBeenCalled())
    expect(vi.mocked(addBankTransaction).mock.calls[0][0]).toMatchObject({ amount: '40.00', target: 'take_home', person_id: 1 })
  })

  it('keeps the figure typed when Where it goes changes, and reads it for the new place', async () => {
    vi.mocked(addBankTransaction).mockResolvedValue(byHand())
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    fill({ amount: '25', where: 'category:4' })
    const amount = screen.getByLabelText('Amount') as HTMLInputElement
    const shown = amount.value
    fireEvent.change(screen.getByLabelText('Where it goes'), { target: { value: 'take_home:2' } })
    expect(amount.value).toBe(shown)
    fireEvent.change(screen.getByLabelText('Where it goes'), { target: { value: 'category:6' } })
    expect(amount.value).toBe(shown)
    fireEvent.change(screen.getByLabelText('Where it goes'), { target: { value: 'take_home:2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }))
    await waitFor(() => expect(addBankTransaction).toHaveBeenCalled())
    expect(vi.mocked(addBankTransaction).mock.calls[0][0]).toMatchObject({ amount: '-25.00', target: 'take_home' })
  })

  it('refuses an amount that rounds to zero cents', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    fill({ amount: '0.004' })
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }))
    expect(screen.getByRole('alert').textContent).toBe('Enter an amount other than zero.')
    expect(addBankTransaction).not.toHaveBeenCalled()
  })

  it('lets go of a date from another month when the month changes, and keeps the rest of the draft', () => {
    const { rerender } = render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    fill({ date: '2026-11-12', description: 'Cash at the bake sale' })
    rerender(<Host month="2026-10-01" />)
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Date') as HTMLInputElement).min).toBe('2026-10-01')
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe('Cash at the bake sale')
  })

  it('refuses a day outside the month, a blank description, a zero or missing amount, and no place, in words', () => {
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }))
    fill({ date: '2026-12-01' })
    submit()
    expect(screen.getByRole('alert').textContent).toBe('Choose a day in November.')
    fill({ date: '2026-10-31' })
    submit()
    expect(screen.getByRole('alert').textContent).toBe('Choose a day in November.')
    fill({ description: '   ' })
    submit()
    expect(screen.getByRole('alert').textContent).toBe('Describe the transaction.')
    fill({ amount: '0' })
    submit()
    expect(screen.getByRole('alert').textContent).toBe('Enter an amount other than zero.')
    fill({ amount: '' })
    submit()
    expect(screen.getByRole('alert').textContent).toBe('Enter the amount.')
    fill({ amount: 'twelve' })
    submit()
    expect(screen.getByRole('alert').textContent).toBe('Enter the amount.')
    fill({ where: '' })
    submit()
    expect(screen.getByRole('alert').textContent).toBe('Choose where it goes.')
    expect(addBankTransaction).not.toHaveBeenCalled()
    // A change clears the refusal.
    fireEvent.change(screen.getByLabelText('Where it goes'), { target: { value: 'not_counted' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the form open with the server’s own sentence when it refuses', async () => {
    vi.mocked(addBankTransaction).mockRejectedValue(new ApiError('The amount cannot be zero.', 422, 'amount_zero'))
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a transaction' }))
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }))
    expect((await screen.findByRole('alert')).textContent).toBe('The amount cannot be zero.')
    expect(form()).toBeTruthy()
  })
})

describe('editing one added by hand', () => {
  it('opens on the row’s own values and saves them through the edit', async () => {
    const row = byHand({ id: 77, amount: '-5.00', placement: { target: 'not_counted', category_id: null, person_id: null, how: 'you', rule_id: null } })
    const saved = { ...row, description: 'Refund at the market' }
    vi.mocked(editBankTransaction).mockResolvedValue(saved)
    const onSaved = vi.fn()
    render(<Host editRow={row} onSaved={onSaved} />)
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('2026-11-12')
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe('Cash at the farmers market')
    expect((screen.getByLabelText('Where it goes') as HTMLSelectElement).value).toBe('not_counted')
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Refund at the market' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved))
    expect(editBankTransaction).toHaveBeenCalledWith(77, {
      spent_on: '2026-11-12',
      description: 'Refund at the market',
      amount: '-5.00',
      target: 'not_counted',
      category_id: null,
      person_id: null,
    })
    await waitFor(() => expect(screen.queryByRole('form', { name: /transaction/ })).toBeNull())
  })

  it('shows take-home added by hand as the pay received, and saves it back unchanged', async () => {
    const row = byHand({ id: 78, amount: '-2600.00', placement: { target: 'take_home', category_id: null, person_id: 1, how: 'you', rule_id: null } })
    vi.mocked(editBankTransaction).mockResolvedValue(row)
    render(<Host editRow={row} />)
    const amount = screen.getByLabelText('Amount') as HTMLInputElement
    expect(amount.value).not.toContain('-')
    expect(amount.value).toContain('2,600')
    expect(screen.getByText('Pay received is positive; pay taken back is negative.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Pay from the side job' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }))
    await waitFor(() => expect(editBankTransaction).toHaveBeenCalled())
    expect(vi.mocked(editBankTransaction).mock.calls[0][1]).toMatchObject({ amount: '-2600.00', target: 'take_home', person_id: 1 })
  })

  it('still shows a retired category the row was placed in', () => {
    const row = byHand({ placement: { target: 'category', category_id: 9, person_id: null, how: 'you', rule_id: null } })
    render(<Host editRow={row} />)
    const select = screen.getByLabelText('Where it goes') as HTMLSelectElement
    expect(select.value).toBe('category:9')
    expect(select.selectedOptions[0].textContent).toBe('Hobbies (retired)')
  })
})
