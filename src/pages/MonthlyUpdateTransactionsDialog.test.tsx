import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MonthlyUpdatePage from './MonthlyUpdatePage'
import { ConfirmProvider } from '../components/feedback/confirm'
import DetailPanelProvider from '../components/details/DetailPanelProvider'
import type { SpendingProposal, SpendingProposalLine } from '../api/spendingProposal'
import type { MonthReview } from '../api/monthReview'
import type { CoverageOut } from '../types/api'
import { installRealisticFocus } from '../testing/realisticFocus'
import { page, payDeposit, txn } from '../components/banktransactions/fixtures.testing'

// The wizard with the REAL transactions dialog (2026-12-17 spending from transactions spec §11.4; review
// I5): where the caret goes when it closes — after a press that never focused the control, and after the
// re-read a placement causes takes that control away — and the re-read itself. Invented names and figures.

vi.mock('../api/monthReview', async importOriginal => ({
  ...await importOriginal<typeof import('../api/monthReview')>(),
  fetchMonthReview: vi.fn(), fetchMonthReviews: vi.fn(), saveMonthReview: vi.fn(), batchCloseMonths: vi.fn(),
}))
vi.mock('../api/netWorth', () => ({
  deleteMonthBalances: vi.fn(),
  fetchAccounts: vi.fn(),
  fetchMonthBalances: vi.fn(),
  fetchSummary: vi.fn(),
  fetchTimeseries: vi.fn(),
  putMonthBalances: vi.fn(),
}))
vi.mock('../api/spending', () => ({
  deleteSpendingMonth: vi.fn(),
  fetchCategories: vi.fn(),
  fetchMatrix: vi.fn(),
  fetchSpendingMonth: vi.fn(),
  putSpendingMonth: vi.fn(),
}))
vi.mock('../api/household', () => ({ fetchHousehold: vi.fn() }))
vi.mock('../api/lifecycle', () => ({ undoBatch: vi.fn() }))
vi.mock('../api/coverage', () => ({ fetchCoverage: vi.fn() }))
vi.mock('../api/monthProposal', () => ({ getMonthProposal: vi.fn() }))
vi.mock('../api/spendingProposal', () => ({ getSpendingProposal: vi.fn() }))
vi.mock('../api/bankTransactions', () => ({
  fetchBankTransactions: vi.fn(),
  placeBankTransaction: vi.fn(),
  addBankTransaction: vi.fn(),
  editBankTransaction: vi.fn(),
  removeBankTransaction: vi.fn(),
}))

import * as monthReviewApi from '../api/monthReview'
import * as netWorthApi from '../api/netWorth'
import * as spendingApi from '../api/spending'
import * as householdApi from '../api/household'
import { fetchCoverage } from '../api/coverage'
import { getMonthProposal } from '../api/monthProposal'
import { getSpendingProposal } from '../api/spendingProposal'
import { fetchBankTransactions, placeBankTransaction } from '../api/bankTransactions'
import { clearSnapshots } from '../api/snapshotCache'
import { canonicalAmount } from '../utils/amount'
import { setServerToday } from '../utils/productToday'
import { TIME_OCT_3 } from '../testing/timeStatusFixtures'

const MONTH = '2026-09-01'
const cat = (id: number, name: string, sort_order: number, is_active = true) => ({
  id, name, slug: name.toLowerCase(), sort_order, is_active, kind: 'living' as const,
})
const ALEX = { id: 1, name: 'Alex', is_primary: true }
const SAM = { id: 2, name: 'Sam', is_primary: false }
const line = (category_id: number, value: string, count: number): SpendingProposalLine => ({ category_id, value, count, stored: null })
const proposal = (over: Partial<SpendingProposal> = {}): SpendingProposal => ({
  month: MONTH, active: true, recorded_automatically: false, recorded_on: null, ready_on: '2026-10-05',
  lines: [line(4, '612.40', 31), line(5, '88.10', 3)],
  take_home: {
    value: '8400.00', count: 4,
    by_person: [{ person_id: 1, value: '5200.00' }, { person_id: 2, value: '3200.00' }],
    unassigned_value: '0.00', unassigned_count: 0, stored: null, stored_by_person: [],
  },
  summary: { transactions: 143, accounts: 6, unplaced: 0, unplaced_value: '0.00', not_counted: 21, differs: 0 },
  waiting: [],
  ...over,
})
const reviewFixture = (month: string): MonthReview => ({
  month, state: 'in_progress', input_revision: 'a'.repeat(64),
  reviewed: { balances: false, spending: false, take_home: false },
  coverage: { balances: true, spending: true, take_home: true, spending_nonzero: true, missing_account_ids: [], missing_category_ids: [] },
  can_close: true, blockers: [], eligible_spending: false, eligible_savings: false, legacy_eligible: false,
  closed_at: null, closed_by: null, source_link: `/update?month=${month}&step=review`,
})
const coverage: CoverageOut = {
  balances: ['2026-08-01', MONTH, '2026-10-01'], spending: [], net_pay: [],
  time: { ...TIME_OCT_3, today: '2026-10-06', flows_due: [] },
}

let restoreFocus: () => void = () => {}
beforeEach(() => {
  restoreFocus = installRealisticFocus()
  setServerToday('2026-10-06')
  clearSnapshots()
  vi.mocked(monthReviewApi.fetchMonthReview).mockImplementation(async month => reviewFixture(month))
  vi.mocked(fetchCoverage).mockResolvedValue(coverage)
  vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX], marriage_date: null })
  vi.mocked(netWorthApi.fetchAccounts).mockResolvedValue([{
    id: 1, name: 'Example Checking', slug: 'example-checking', group: 'cash' as const,
    sort_order: 1, is_active: true, is_component: false, parent_account_id: null, person_id: 1,
  }])
  vi.mocked(netWorthApi.fetchMonthBalances).mockImplementation(async (month: string) => ({
    month, exists: true, recorded_on: month, notes: null, balances: [{ account_id: 1, balance: '1000.00' }],
  }))
  vi.mocked(netWorthApi.fetchSummary).mockImplementation(async (_owner, month) => ({
    month: month ?? null, net_worth: '0.00', mom_delta: null, mom_pct: null, groups: [], owner_totals: [],
    as_of: month ?? null, provisional: false, previous: null, days_since_previous: null,
  }))
  vi.mocked(spendingApi.fetchCategories).mockResolvedValue([cat(4, 'Groceries', 1), cat(5, 'Dining', 2), cat(6, 'Rent', 3)])
  vi.mocked(spendingApi.fetchMatrix).mockResolvedValue({
    months: [], categories: [], series: [], totals: [], net_pay: [], savings_rate: [], four_pct_rule: [], total_budget: [],
  })
  vi.mocked(spendingApi.fetchSpendingMonth).mockImplementation(async (month: string) => ({
    month, exists: false, net_pay: null, amounts: [], budgets: [],
  }))
  vi.mocked(getMonthProposal).mockResolvedValue({
    month: MONTH, active: false, recorded_automatically: false, window_end: MONTH, rows: [],
    summary: { synced: 0, estimated: 0, rule: 0, carried: 0, none: 0, differs: 0 },
  })
  vi.mocked(getSpendingProposal).mockResolvedValue(proposal())
  vi.mocked(fetchBankTransactions).mockResolvedValue(page([txn({ spent_on: '2026-09-14', posted_on: '2026-09-15' })], { month: MONTH }))
})

afterEach(() => {
  cleanup()
  restoreFocus()
  vi.clearAllMocks()
  sessionStorage.clear()
})

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/update?month=${MONTH}&step=spending`]}>
      <ConfirmProvider><DetailPanelProvider><MonthlyUpdatePage /></DetailPanelProvider></ConfirmProvider>
    </MemoryRouter>,
  )
}

// These cases exercise grid entry, including its marks, shortcuts and focus restoration.
const box = (name: string) => {
  const editAll = screen.queryByText('Edit all')
  if (editAll) fireEvent.click(editAll)
  return screen.getByLabelText(name) as HTMLInputElement
}
const amount = (name: string) => canonicalAmount(box(name).value)
const GROCERIES_MARK = 'September Groceries: 31 transactions, show them'

/** A press a browser may leave unfocused (Safari never focuses a button it clicks): the caret stays put. */
function pressWithoutFocus(target: HTMLElement) {
  ;(document.activeElement as HTMLElement | null)?.blur()
  fireEvent.click(target)
}

async function openOn(name: string) {
  const mark = await screen.findByRole('button', { name })
  pressWithoutFocus(mark)
  const dialog = await screen.findByRole('dialog', { name: 'September transactions' })
  await within(dialog).findByText('Example Market')
  return { mark, dialog }
}

async function placeInDining(dialog: HTMLElement) {
  fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'category:5' } })
  await waitFor(() => expect(placeBankTransaction).toHaveBeenCalled())
}

async function closeDialog() {
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

describe('the real transactions dialog inside the wizard (review I5)', () => {
  it('hands the caret back to a mark pressed without focusing it, and reads nothing again when nothing changed', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    const { mark } = await openOn(GROCERIES_MARK)
    await closeDialog()
    expect(document.activeElement).toBe(mark)
    expect(getSpendingProposal).toHaveBeenCalledTimes(1)
  })

  it('reads the proposal again after a real placement, and the untouched boxes follow it', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    const { dialog } = await openOn(GROCERIES_MARK)
    vi.mocked(placeBankTransaction).mockImplementation(async (id) => ({
      transaction: { ...txn({ id }), decided: true }, also_placed: 0,
    }))
    await placeInDining(dialog)
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({ lines: [line(4, '558.30', 30), line(5, '142.20', 4)] }))
    await closeDialog()
    await waitFor(() => expect(amount('Groceries')).toBe('558.30'))
    expect(getSpendingProposal).toHaveBeenCalledTimes(2)
    expect(amount('Dining')).toBe('142.20')
    expect(screen.getByRole('button', { name: 'September Groceries: 30 transactions, show them' })).toBeTruthy()
  })

  it('puts the caret in the category’s box when the re-read takes its mark away', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    const { dialog } = await openOn(GROCERIES_MARK)
    vi.mocked(placeBankTransaction).mockImplementation(async (id) => ({
      transaction: { ...txn({ id }), decided: true }, also_placed: 0,
    }))
    await placeInDining(dialog)
    // Every Groceries transaction now sits in Dining: the line is gone, and with it the mark.
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({ lines: [line(5, '700.50', 34)] }))
    await closeDialog()
    await waitFor(() => expect(amount('Groceries')).toBe('0.00'))
    expect(screen.queryByRole('button', { name: /Groceries: .* show them/ })).toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.activeElement).toBe(box('Groceries'))
  })

  it('puts the caret in the first take-home box when the re-read takes the take-home mark away', async () => {
    vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX, SAM], marriage_date: null })
    vi.mocked(fetchBankTransactions).mockResolvedValue(page([payDeposit({ spent_on: '2026-09-14', posted_on: '2026-09-15' })], { month: MONTH }))
    renderPage()
    await waitFor(() => expect(amount('Alex take-home')).toBe('5200.00'))
    const mark = await screen.findByRole('button', { name: 'From 4 pay deposits: September take-home, show them' })
    pressWithoutFocus(mark)
    const dialog = await screen.findByRole('dialog', { name: 'September transactions' })
    await within(dialog).findByText('Example Corp Payroll')
    vi.mocked(placeBankTransaction).mockImplementation(async (id) => ({
      transaction: { ...payDeposit({ id }), decided: true }, also_placed: 0,
    }))
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'category:5' } })
    await waitFor(() => expect(placeBankTransaction).toHaveBeenCalled())
    // A deposit has lost its person: the boxes go back to what is stored (nothing), the mark with them.
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      take_home: { ...proposal().take_home, unassigned_count: 1, unassigned_value: '3200.00', by_person: [{ person_id: 1, value: '5200.00' }] },
    }))
    await closeDialog()
    await waitFor(() => expect(box('Alex take-home').value).toBe(''))
    expect(screen.queryByRole('button', { name: /take-home, show them/ })).toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.activeElement).toBe(box('Alex take-home'))
  })

  it('names a retired category’s transactions in the dialog by that category', async () => {
    vi.mocked(spendingApi.fetchCategories).mockResolvedValue([
      cat(4, 'Groceries', 1), cat(5, 'Dining', 2), cat(6, 'Rent', 3), cat(9, 'Hobbies', 4, false),
    ])
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({ lines: [line(4, '612.40', 31), line(9, '40.00', 2)] }))
    vi.mocked(fetchBankTransactions).mockResolvedValue(page([txn({
      spent_on: '2026-09-14', posted_on: '2026-09-15', description: 'EXAMPLE HOBBY SHOP', merchant: 'Example Hobby Shop',
      amount: '40.00', placement: { target: 'category', category_id: 9, person_id: null, how: 'you', rule_id: null }, decided: true,
    })], { month: MONTH }))
    renderPage()
    expect(await screen.findByText('2 transactions are in a category that is no longer active.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Review transactions' }))
    const dialog = await screen.findByRole('dialog', { name: 'September transactions' })
    await within(dialog).findByText('Example Hobby Shop')
    expect(vi.mocked(fetchBankTransactions).mock.calls.at(-1)?.[0]).toMatchObject({ categoryId: 9 })
    expect(within(dialog).getAllByText(/Hobbies/).length).toBeGreaterThan(0)
  })
})
