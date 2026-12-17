import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/client'
import { resetServerTodayForTests, setServerToday } from '../../utils/productToday'
import { ConfirmProvider } from '../feedback/confirm'
import { CATEGORIES, PEOPLE, page, txn } from './fixtures.testing'
import TransactionsView from './TransactionsView'

vi.mock('../../api/bankTransactions', () => ({
  fetchBankTransactions: vi.fn(),
  placeBankTransaction: vi.fn(),
  addBankTransaction: vi.fn(),
  editBankTransaction: vi.fn(),
  removeBankTransaction: vi.fn(),
}))
vi.mock('../../api/household', () => ({ fetchHousehold: vi.fn() }))
import { fetchBankTransactions } from '../../api/bankTransactions'
import { fetchHousehold } from '../../api/household'

// The Spending page's Transactions view (spec §12): its month stepper, bounded by the months that hold a
// transaction, its household, and the one list. Invented merchants and figures only.

const fetched = vi.mocked(fetchBankTransactions)
const household = vi.mocked(fetchHousehold)

beforeEach(() => {
  setServerToday('2026-12-17')
  household.mockResolvedValue({ people: PEOPLE, marriage_date: null })
  // The months that hold a transaction: January to December 2026.
  fetched.mockImplementation(async (query) => page([txn()], { month: query?.month ?? '2026-12-01' }))
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  resetServerTodayForTests()
})

function View({ month, onMonth = vi.fn() }: { month: string | null; onMonth?: (month: string) => void }) {
  return (
    <MemoryRouter>
      <ConfirmProvider>
        <TransactionsView
          month={month}
          onMonth={onMonth}
          state="all"
          onState={vi.fn()}
          categoryId={null}
          onCategoryId={vi.fn()}
          categories={CATEGORIES}
        />
      </ConfirmProvider>
    </MemoryRouter>
  )
}

const stepper = () => screen.getByRole('group', { name: 'Month' })
const step = (name: 'Previous month' | 'Next month') => within(stepper()).getByRole('button', { name })
const inert = (button: HTMLElement) => button.getAttribute('aria-disabled') === 'true'

describe('the month stepper', () => {
  it('steps one month either way inside the months that hold a transaction', async () => {
    const onMonth = vi.fn()
    render(<View month="2026-06-01" onMonth={onMonth} />)
    await screen.findByText('Example Market')
    fireEvent.click(step('Previous month'))
    expect(onMonth).toHaveBeenLastCalledWith('2026-05-01')
    fireEvent.click(step('Next month'))
    expect(onMonth).toHaveBeenLastCalledWith('2026-07-01')
  })

  it('goes from a month before the first straight to the first, and no further back', async () => {
    const onMonth = vi.fn()
    render(<View month="2025-03-01" onMonth={onMonth} />)
    await screen.findByText('Example Market')
    expect(inert(step('Previous month'))).toBe(true)
    fireEvent.click(step('Next month'))
    expect(onMonth).toHaveBeenCalledWith('2026-01-01')
    fireEvent.click(step('Previous month'))
    expect(onMonth).toHaveBeenCalledTimes(1)
  })

  it('goes from a month after the last straight to the last, and no further on', async () => {
    const onMonth = vi.fn()
    render(<View month="2027-09-01" onMonth={onMonth} />)
    await screen.findByText('Example Market')
    expect(inert(step('Next month'))).toBe(true)
    fireEvent.click(step('Previous month'))
    expect(onMonth).toHaveBeenCalledWith('2026-12-01')
    fireEvent.click(step('Next month'))
    expect(onMonth).toHaveBeenCalledTimes(1)
  })

  it('reads the month it is given, and a new one from its first page', async () => {
    const { rerender } = render(<View month="2026-11-01" />)
    await screen.findByText('Example Market')
    expect(fetched).toHaveBeenLastCalledWith({ month: '2026-11-01', state: 'all', limit: 200, offset: 0 })
    rerender(<View month="2026-10-01" />)
    await waitFor(() => expect(fetched).toHaveBeenLastCalledWith({ month: '2026-10-01', state: 'all', limit: 200, offset: 0 }))
    expect(within(stepper()).getByText(/October/)).toBeTruthy()
  })

  it('asks the server for the newest month when none is given', async () => {
    render(<View month={null} />)
    await screen.findByText('Example Market')
    expect(fetched.mock.calls[0][0]).toEqual({ limit: 1 })
    expect(within(stepper()).getByText(/December/)).toBeTruthy()
  })
})

describe('the household', () => {
  it('says a household that would not load, offers no take-home without its people, and retries', async () => {
    household.mockRejectedValueOnce(new ApiError('', 503))
    render(<View month="2026-11-01" />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't load the household")
    // Without its people, take-home could not be placed for the right person: no select is offered.
    expect(screen.queryAllByRole('combobox')).toHaveLength(0)
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry the household' }))
    const select = await screen.findByRole('combobox')
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toContain('Take-home pay · Sam')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
