import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MonthlyUpdatePage from './MonthlyUpdatePage'
import { ConfirmProvider } from '../components/feedback/confirm'
import { ApiError } from '../api/client'
import type { SpendingProposal, SpendingProposalLine } from '../api/spendingProposal'
import type { MonthReview } from '../api/monthReview'
import type { TransactionsDialogProps } from '../components/banktransactions/TransactionsDialog'
import type { CoverageOut, SpendingMonth } from '../types/api'

// The Spending step's figures from the month's transactions (2026-12-17 spending from transactions
// spec §11): the three cases of §11.1, the Save's rule, the marks, the lines above the table, Use the
// transactions, the recorded banner, the re-read after the dialog — and, above all, that a proposal
// that is inactive, failed or still on its way leaves the step exactly as it is (§3.12).
// Invented categories, people and figures only.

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
// The dialog is the transactions lane's, tested there; here it is what the wizard opens it with and
// what it says as it closes.
const dialog = vi.hoisted(() => ({ props: [] as TransactionsDialogProps[] }))
vi.mock('../components/banktransactions/TransactionsDialog', () => ({
  default: (props: TransactionsDialogProps) => {
    dialog.props.push(props)
    if (!props.open) return null
    return (
      <div role="dialog" aria-label="September transactions">
        <button type="button" onClick={() => props.onClose(false)}>Close unchanged</button>
        <button type="button" onClick={() => props.onClose(true)}>Close changed</button>
      </div>
    )
  },
}))

import * as monthReviewApi from '../api/monthReview'
import * as netWorthApi from '../api/netWorth'
import * as spendingApi from '../api/spending'
import * as householdApi from '../api/household'
import { fetchCoverage } from '../api/coverage'
import { getMonthProposal } from '../api/monthProposal'
import { getSpendingProposal } from '../api/spendingProposal'
import { clearSnapshots } from '../api/snapshotCache'
import { canonicalAmount } from '../utils/amount'
import { setServerToday } from '../utils/productToday'
import { TIME_OCT_3, septemberFlows } from '../testing/timeStatusFixtures'

const account = {
  id: 1, name: 'Example Checking', slug: 'example-checking', group: 'cash' as const,
  sort_order: 1, is_active: true, is_component: false, parent_account_id: null, person_id: 1,
}
const cat = (id: number, name: string, sort_order: number) => ({
  id, name, slug: name.toLowerCase(), sort_order, is_active: true, kind: 'living' as const,
})
const groceries = cat(4, 'Groceries', 1)
const dining = cat(5, 'Dining', 2)
const rent = cat(6, 'Rent', 3)
const ALEX = { id: 1, name: 'Alex', is_primary: true }
const SAM = { id: 2, name: 'Sam', is_primary: false }

const MONTH = '2026-09-01'
const line = (category_id: number, value: string, count: number, stored: string | null = null): SpendingProposalLine => ({
  category_id, value, count, stored,
})

const proposal = (over: Partial<SpendingProposal> = {}): SpendingProposal => ({
  month: MONTH,
  active: true,
  recorded_automatically: false,
  recorded_on: null,
  ready_on: '2026-10-05',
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
const takeHome = (over: Partial<SpendingProposal['take_home']>) => ({ ...proposal().take_home, ...over })

const reviewFixture = (month: string): MonthReview => ({
  month, state: 'in_progress', input_revision: 'a'.repeat(64),
  reviewed: { balances: false, spending: false, take_home: false },
  coverage: { balances: true, spending: true, take_home: true, spending_nonzero: true, missing_account_ids: [], missing_category_ids: [] },
  can_close: true, blockers: [], eligible_spending: false, eligible_savings: false, legacy_eligible: false,
  closed_at: null, closed_by: null, source_link: `/update?month=${month}&step=review`,
})

const TIME = { ...TIME_OCT_3, today: '2026-10-06' }
const coverage = (flowsDue = false): CoverageOut => ({
  balances: ['2026-08-01', MONTH, '2026-10-01'],
  spending: flowsDue ? [MONTH] : [],
  net_pay: [],
  time: { ...TIME, flows_due: flowsDue ? [septemberFlows()] : [] },
})

/** September as stored: nothing (the default), or the amounts and take-home given. */
function storedSeptember(amounts: Record<number, string>, netPay: string | null = null, byPerson: Record<number, string> | null = null) {
  vi.mocked(spendingApi.fetchSpendingMonth).mockImplementation(async (month: string): Promise<SpendingMonth> => month === MONTH
    ? {
        month, exists: true, net_pay: netPay, net_pay_by_person: byPerson,
        amounts: Object.entries(amounts).map(([id, amount]) => ({ category_id: Number(id), amount })), budgets: [],
      }
    : { month, exists: false, net_pay: null, amounts: [], budgets: [] })
}

beforeEach(() => {
  setServerToday('2026-10-06')
  clearSnapshots()
  dialog.props = []
  vi.mocked(monthReviewApi.fetchMonthReview).mockImplementation(async month => reviewFixture(month))
  vi.mocked(monthReviewApi.saveMonthReview).mockImplementation(async (month, body) => {
    const spending = body.spending ? await spendingApi.putSpendingMonth(month, body.spending) : null
    return { month, balances: null, spending, batch_id: null,
      review: { ...reviewFixture(month), reviewed: body.reviewed, state: body.close ? 'closed' : 'in_progress' } }
  })
  vi.mocked(spendingApi.putSpendingMonth).mockResolvedValue({
    month: MONTH, created: 2, updated: 0, unchanged: 0, net_pay_set: true, skipped_blank: 0, net_pay_cleared: false, batch_id: null,
  })
  vi.mocked(fetchCoverage).mockResolvedValue(coverage())
  vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX], marriage_date: null })
  vi.mocked(netWorthApi.fetchAccounts).mockResolvedValue([account])
  vi.mocked(netWorthApi.fetchMonthBalances).mockImplementation(async (month: string) => ({
    month, exists: true, recorded_on: month, notes: null, balances: [{ account_id: 1, balance: '1000.00' }],
  }))
  vi.mocked(netWorthApi.fetchSummary).mockImplementation(async (_owner, month) => ({
    month: month ?? null, net_worth: '0.00', mom_delta: null, mom_pct: null, groups: [], owner_totals: [],
    as_of: month ?? null, provisional: false, previous: null, days_since_previous: null,
  }))
  vi.mocked(spendingApi.fetchCategories).mockResolvedValue([groceries, dining, rent])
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
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  sessionStorage.clear()
})

function renderPage(entry = `/update?month=${MONTH}&step=spending`) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ConfirmProvider><MonthlyUpdatePage /></ConfirmProvider>
    </MemoryRouter>,
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const box = (name: string) => screen.getByLabelText(name) as HTMLInputElement
// The focused box shows what was typed, the others their $-formatted echo: compare the figure.
const amount = (name: string) => canonicalAmount(box(name).value)
const card = () => box('Groceries').closest('.card') as HTMLElement
const save = () => screen.getByRole('button', { name: 'Save September spending' })
const quiet = (button: HTMLElement) => button.getAttribute('aria-disabled') === 'true'
const DRAFT = `finance-update-draft:flows:${MONTH}`
const sentSpending = () => vi.mocked(monthReviewApi.saveMonthReview).mock.calls.at(-1)![1].spending
const nameCell = (name: string) => box(name).closest('tr')!.querySelector('td') as HTMLElement
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

/** The spending card as it settles: no busy flag, every pending answer in. */
async function settledCard(): Promise<string> {
  await screen.findByLabelText('Groceries')
  await waitFor(() => expect(card().getAttribute('aria-busy')).toBeNull())
  await settle()
  return card().innerHTML
}

function requests() {
  return {
    accounts: vi.mocked(netWorthApi.fetchAccounts).mock.calls,
    balances: vi.mocked(netWorthApi.fetchMonthBalances).mock.calls,
    review: vi.mocked(monthReviewApi.fetchMonthReview).mock.calls,
    spending: vi.mocked(spendingApi.fetchSpendingMonth).mock.calls,
    categories: vi.mocked(spendingApi.fetchCategories).mock.calls,
    coverage: vi.mocked(fetchCoverage).mock.calls.length,
  }
}

describe('a proposal that adds nothing (spec §3.12, §11.5)', () => {
  it('leaves the step exactly as it is today when inactive, failed (an older backend’s 404), malformed or still loading', async () => {
    for (const stored of [false, true]) {
      if (stored) storedSeptember({ 4: '600.00' }, '8000.00')
      vi.mocked(getSpendingProposal).mockReturnValue(new Promise(() => {}))
      let page = renderPage()
      const loadingDom = await settledCard()
      const loadingRequests = requests()
      expect(card().querySelector('.entry-source, .entry-feed')).toBeNull()
      page.unmount()
      vi.clearAllMocks()
      sessionStorage.clear()
      if (stored) storedSeptember({ 4: '600.00' }, '8000.00')

      for (const answer of [
        () => Promise.reject(new ApiError('Not Found', 404)),
        () => Promise.reject(new ApiError('Network error — is the server reachable?', 0)),
        async () => proposal({ active: false }),
        async () => ({}) as SpendingProposal,
      ]) {
        vi.mocked(getSpendingProposal).mockImplementation(answer)
        page = renderPage()
        expect(await settledCard()).toBe(loadingDom)
        expect(requests()).toEqual(loadingRequests)
        expect(sessionStorage.getItem(DRAFT)).toBeNull()
        expect(screen.queryByRole('button', { name: /transactions/i })).toBeNull()
        page.unmount()
        vi.clearAllMocks()
        if (stored) storedSeptember({ 4: '600.00' }, '8000.00')
      }
    }
  })

  it('saves today’s body when the proposal failed', async () => {
    vi.mocked(getSpendingProposal).mockRejectedValue(new ApiError('Not Found', 404))
    renderPage()
    await settledCard()
    expect(quiet(save())).toBe(true)
    fireEvent.change(box('Dining'), { target: { value: '40.00' } })
    fireEvent.click(save())
    await waitFor(() => expect(sentSpending()).toEqual({ amounts: [{ category_id: 5, amount: '40.00' }] }))
  })

  it('asks once per month load, only after the month’s own load, and never holds the first paint', async () => {
    const categories = deferred<typeof groceries[]>()
    vi.mocked(spendingApi.fetchCategories).mockReturnValue(categories.promise)
    vi.mocked(getSpendingProposal).mockReturnValue(new Promise(() => {}))
    renderPage()
    await settle()
    expect(getSpendingProposal).not.toHaveBeenCalled()
    categories.resolve([groceries, dining, rent])
    expect((await screen.findByLabelText('Groceries'), amount('Groceries'))).toBe('0.00')
    await settle()
    expect(getSpendingProposal).toHaveBeenCalledTimes(1)
    expect(getSpendingProposal).toHaveBeenCalledWith(MONTH)
  })

  it('never asks for a month that has not begun', async () => {
    renderPage('/update?month=2026-11-01&step=spending')
    await settledCard()
    expect(getSpendingProposal).not.toHaveBeenCalled()
  })

  it('drops a proposal for a month the reader has left', async () => {
    const september = deferred<SpendingProposal>()
    vi.mocked(getSpendingProposal).mockImplementation(async (month) => month === MONTH ? september.promise : proposal({ month, active: false }))
    renderPage()
    await settledCard()
    // Straight to August through the ribbon, before September's answer is in.
    fireEvent.click(screen.getByRole('button', { name: /^Aug 2026/ }))
    await waitFor(() => expect(getSpendingProposal).toHaveBeenCalledWith('2026-08-01'))
    await settledCard()
    await act(async () => { september.resolve(proposal()) })
    expect(amount('Groceries')).toBe('0.00')
    expect(card().querySelector('.entry-source, .entry-feed')).toBeNull()
    expect(sessionStorage.getItem('finance-update-draft:flows:2026-08-01')).toBeNull()
  })
})

describe('a month with nothing stored (spec §11.1, first case)', () => {
  it('starts each box on its line, the rest at 0.00, and the household take-home for a household of one', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    expect(amount('Dining')).toBe('88.10')
    expect(amount('Rent')).toBe('0.00')
    expect(amount('Household take-home')).toBe('8400.00')
  })

  it('treats the seed as the starting value: no draft, no restore note — and Save is on, sending exactly the seeded boxes', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
    expect(screen.queryByText(/Restored unsaved/)).toBeNull()
    expect(quiet(save())).toBe(false)
    fireEvent.click(save())
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).toEqual({
      amounts: [{ category_id: 4, amount: '612.40' }, { category_id: 5, amount: '88.10' }],
      net_pay: '8400.00',
    })
  })

  it('keeps Save waiting while the first proposal is on its way, and lets it go when it lands', async () => {
    const answer = deferred<SpendingProposal>()
    vi.mocked(getSpendingProposal).mockReturnValue(answer.promise)
    renderPage()
    await settledCard()
    expect(quiet(save())).toBe(true)
    // Quiet, not disabled: it keeps its place in the tab order.
    expect(save().hasAttribute('disabled')).toBe(false)
    fireEvent.change(box('Rent'), { target: { value: '1500.00' } })
    expect(quiet(save())).toBe(true)
    fireEvent.click(save())
    await settle()
    expect(monthReviewApi.saveMonthReview).not.toHaveBeenCalled()
    await act(async () => { answer.resolve(proposal()) })
    expect(quiet(save())).toBe(false)
  })

  it('lets Save go the moment the proposal fails, as today', async () => {
    const answer = deferred<SpendingProposal>()
    vi.mocked(getSpendingProposal).mockReturnValue(answer.promise)
    renderPage()
    await settledCard()
    fireEvent.change(box('Rent'), { target: { value: '1500.00' } })
    await act(async () => { answer.reject(new ApiError('Request timed out', 0)) })
    expect(quiet(save())).toBe(false)
  })

  it('seeds only the boxes the reader has not typed in before it landed', async () => {
    const answer = deferred<SpendingProposal>()
    vi.mocked(getSpendingProposal).mockReturnValue(answer.promise)
    renderPage()
    await settledCard()
    fireEvent.change(box('Groceries'), { target: { value: '650.00' } })
    await act(async () => { answer.resolve(proposal()) })
    expect(amount('Groceries')).toBe('650.00')
    expect(amount('Dining')).toBe('88.10')
    expect(amount('Household take-home')).toBe('8400.00')
    // The typed box is the one difference from the seed, so it is the draft.
    expect(JSON.parse(sessionStorage.getItem(DRAFT)!).amounts).toMatchObject({ 4: '650.00', 5: '88.10' })
    // Its mark is gone; the others stand.
    expect(within(nameCell('Groceries')).queryByRole('button')).toBeNull()
    expect(within(nameCell('Dining')).getByRole('button', { name: 'September Dining: 3 transactions, show them' })).toBeTruthy()
  })

  it('lets a restored draft win over the seed, and marks only the boxes that hold their line', async () => {
    vi.mocked(getSpendingProposal).mockRejectedValue(new ApiError('Not Found', 404))
    const page = renderPage()
    await settledCard()
    fireEvent.change(box('Dining'), { target: { value: '88.10' } })
    fireEvent.change(box('Rent'), { target: { value: '1500.00' } })
    page.unmount()
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal())
    renderPage()
    await screen.findByText(/Restored unsaved September spending/)
    await settle()
    expect(amount('Groceries')).toBe('0.00')
    expect(amount('Dining')).toBe('88.10')
    expect(amount('Rent')).toBe('1500.00')
    expect(box('Household take-home').value).toBe('')
    expect(within(nameCell('Groceries')).queryByRole('button')).toBeNull()
    expect(within(nameCell('Dining')).getByRole('button', { name: 'September Dining: 3 transactions, show them' })).toBeTruthy()
    // Discarding the draft lands on the transactions' figures, the month's real seed.
    fireEvent.click(screen.getByRole('button', { name: 'Discard restored spending' }))
    expect(amount('Groceries')).toBe('612.40')
    expect(amount('Rent')).toBe('0.00')
    expect(amount('Household take-home')).toBe('8400.00')
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
  })

  it('leaves Save quiet when the proposal fills nothing a save would write', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      lines: [line(4, '0.00', 2)], take_home: takeHome({ count: 0, value: '0.00', by_person: [] }),
    }))
    renderPage()
    await settledCard()
    expect(amount('Groceries')).toBe('0.00')
    expect(quiet(save())).toBe(true)
  })

  it('after a save, reads the proposal again; the marks stand and the button goes quiet', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      lines: [line(4, '612.40', 31, '612.40'), line(5, '88.10', 3, '88.10')],
      take_home: takeHome({ stored: '8400.00' }),
    }))
    fireEvent.click(save())
    await waitFor(() => expect(getSpendingProposal).toHaveBeenCalledTimes(2))
    expect(vi.mocked(getSpendingProposal).mock.calls[1]).toEqual([MONTH])
    await settle()
    expect(quiet(save())).toBe(true)
    expect(within(nameCell('Groceries')).getByRole('button', { name: 'September Groceries: 31 transactions, show them' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'September take-home: 4 pay deposits, show them' })).toBeTruthy()
    // The month is the reader's now: the lines that described the seed are gone.
    expect(screen.queryByText('From 143 transactions on 6 accounts.')).toBeNull()
  })

  it('keeps the zero confirmation and paste working on a seeded step', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    fireEvent.paste(box('Dining'), { clipboardData: { getData: () => '90\n1450' } })
    expect(amount('Dining')).toBe('90.00')
    expect(amount('Rent')).toBe('1450.00')
    expect(screen.getByText('Pasted 2 of 3 values')).toBeTruthy()
    expect(within(nameCell('Dining')).queryByRole('button')).toBeNull()
    fireEvent.click(screen.getByLabelText('Confirm remaining categories as $0'))
    fireEvent.click(save())
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).toEqual({
      amounts: [
        { category_id: 4, amount: '612.40' },
        { category_id: 5, amount: '90' },
        { category_id: 6, amount: '1450' },
      ],
      net_pay: '8400.00',
      confirm_zero: true,
    })
  })
})

describe('the take-home (spec §11.1)', () => {
  it('gives two people their own figures when every pay deposit has a person', async () => {
    vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX, SAM], marriage_date: null })
    renderPage()
    await waitFor(() => expect(amount('Alex take-home')).toBe('5200.00'))
    expect(amount('Sam take-home')).toBe('3200.00')
    expect(screen.getByRole('button', { name: 'September take-home: 4 pay deposits, show them' }).textContent).toBe('From 4 pay deposits')
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
    fireEvent.click(save())
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).toMatchObject({ net_pay: '8400.00', net_pay_by_person: { 1: '5200.00', 2: '3200.00' } })
  })

  it('leaves the boxes as they were, and says so, while a pay deposit has no person', async () => {
    vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX, SAM], marriage_date: null })
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      take_home: takeHome({ unassigned_count: 2, unassigned_value: '3200.00', by_person: [{ person_id: 1, value: '5200.00' }] }),
    }))
    renderPage()
    expect(await screen.findByText('2 pay deposits have no person yet.')).toBeTruthy()
    expect(amount('Groceries')).toBe('612.40')
    expect(box('Alex take-home').value).toBe('')
    expect(box('Sam take-home').value).toBe('')
    expect(screen.queryByRole('button', { name: /take-home: .*show them/ })).toBeNull()
  })

  it('never says a household of one has deposits without a person', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({ take_home: takeHome({ unassigned_count: 2 }) }))
    renderPage()
    await waitFor(() => expect(amount('Household take-home')).toBe('8400.00'))
    expect(screen.queryByText(/no person yet/)).toBeNull()
  })
})

describe('the marks (spec §11.2)', () => {
  it('counts each category’s transactions, quietly, beside its name, and keeps the box’s name', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    const mark = within(nameCell('Groceries')).getByRole('button', { name: 'September Groceries: 31 transactions, show them' })
    expect(mark.textContent).toBe('31 transactions')
    expect(mark.className).toBe('entry-source')
    expect(mark.getAttribute('type')).toBe('button')
    expect(within(nameCell('Rent')).queryByRole('button')).toBeNull()
    // The table carries the class the marks' look hangs on, beside its own.
    expect(box('Groceries').closest('table')!.className).toBe('data-table entry-table entry-spending')
  })

  it('takes a mark away when the amount changes and gives it back for the same amount', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    fireEvent.change(box('Groceries'), { target: { value: '612.41' } })
    expect(within(nameCell('Groceries')).queryByRole('button')).toBeNull()
    fireEvent.change(box('Groceries'), { target: { value: '$612.4' } })
    expect(within(nameCell('Groceries')).getByRole('button', { name: /31 transactions/ })).toBeTruthy()
    fireEvent.change(box('Household take-home'), { target: { value: '8000' } })
    expect(screen.queryByRole('button', { name: /take-home: .*show them/ })).toBeNull()
    fireEvent.change(box('Household take-home'), { target: { value: '8400' } })
    expect(screen.getByRole('button', { name: 'September take-home: 4 pay deposits, show them' })).toBeTruthy()
  })

  it('opens the dialog on the category, or on take-home, and hands it the mark to return to', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    const mark = screen.getByRole('button', { name: 'September Groceries: 31 transactions, show them' })
    fireEvent.click(mark)
    expect(screen.getByRole('dialog', { name: 'September transactions' })).toBeTruthy()
    let props = dialog.props.at(-1)!
    expect(props).toMatchObject({ open: true, month: MONTH, initial: { categoryId: 4 } })
    expect(props.categories.map((c) => c.name)).toEqual(['Groceries', 'Dining', 'Rent'])
    expect(props.people).toEqual([ALEX])
    expect(props.returnTo).toBe(mark)
    fireEvent.click(screen.getByRole('button', { name: 'Close unchanged' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    // Nothing changed: nothing is read again.
    expect(getSpendingProposal).toHaveBeenCalledTimes(1)
    const payMark = screen.getByRole('button', { name: 'September take-home: 4 pay deposits, show them' })
    fireEvent.click(payMark)
    props = dialog.props.at(-1)!
    expect(props.initial).toEqual({ takeHome: true })
    expect(props.returnTo).toBe(payMark)
  })

  it('marks a stored month’s boxes that hold their line, filling nothing', async () => {
    storedSeptember({ 4: '612.40', 5: '70.00' }, '8000.00')
    renderPage()
    await screen.findByRole('button', { name: 'September Groceries: 31 transactions, show them' })
    expect(amount('Dining')).toBe('70.00')
    expect(within(nameCell('Dining')).queryByRole('button')).toBeNull()
    expect(amount('Household take-home')).toBe('8000.00')
  })
})

describe('the lines above the table (spec §11.3)', () => {
  it('says where the figures come from, what still needs the reader, and why the month is not whole', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      summary: { ...proposal().summary, unplaced: 4, unplaced_value: '210.55' },
      waiting: ['Example Bank’s transactions are still arriving.', 'Purchases from the last days of September may still be posting.'],
    }))
    renderPage()
    expect(await screen.findByText('From 143 transactions on 6 accounts.')).toBeTruthy()
    expect(screen.getByText('4 transactions still need a category.')).toBeTruthy()
    expect(screen.getByText('Example Bank’s transactions are still arriving.')).toBeTruthy()
    expect(screen.getByText('Purchases from the last days of September may still be posting.')).toBeTruthy()
    // Above the table, and above the take-home card too: they describe both.
    const lines = screen.getByText('From 143 transactions on 6 accounts.')
    expect(lines.compareDocumentPosition(box('Household take-home')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const review = screen.getByRole('button', { name: 'Review transactions' })
    fireEvent.click(review)
    expect(dialog.props.at(-1)).toMatchObject({ open: true, initial: { state: 'unplaced' } })
    expect(dialog.props.at(-1)!.returnTo).toBe(review)
  })

  it('opens Review transactions on the whole list when nothing needs placing', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Review transactions' }))
    expect(dialog.props.at(-1)!.initial).toEqual({})
    expect(screen.queryByText(/still need/)).toBeNull()
  })

  it('says nothing about where figures came from over a month the reader typed', async () => {
    storedSeptember({ 4: '612.40' }, '8000.00')
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      summary: { ...proposal().summary, unplaced: 4 }, waiting: ['Example Bank’s transactions are still arriving.'],
    }))
    renderPage()
    await screen.findByRole('button', { name: /31 transactions/ })
    expect(screen.queryByText(/From 143 transactions/)).toBeNull()
    expect(screen.queryByText(/still need a category/)).toBeNull()
    expect(screen.queryByText(/still arriving/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Review transactions' })).toBeNull()
  })

  it('reads the proposal again after the dialog changed something: untouched boxes follow it, typed ones keep the reader’s figure', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    fireEvent.change(box('Dining'), { target: { value: '95.00' } })
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      lines: [line(4, '650.00', 33), line(5, '100.00', 4), line(6, '1500.00', 1)],
      take_home: takeHome({ value: '9000.00', count: 5 }),
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Review transactions' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close changed' }))
    await waitFor(() => expect(amount('Groceries')).toBe('650.00'))
    expect(getSpendingProposal).toHaveBeenCalledTimes(2)
    expect(amount('Rent')).toBe('1500.00')
    expect(amount('Household take-home')).toBe('9000.00')
    expect(amount('Dining')).toBe('95.00')
    expect(screen.getByRole('button', { name: 'September Groceries: 33 transactions, show them' })).toBeTruthy()
    // Still a seed: only the typed box is the draft.
    expect(JSON.parse(sessionStorage.getItem(DRAFT)!).amounts).toMatchObject({ 4: '650.00', 5: '95.00', 6: '1500.00' })
    fireEvent.change(box('Dining'), { target: { value: '100.00' } })
    await waitFor(() => expect(sessionStorage.getItem(DRAFT)).toBeNull())
  })
})

describe('a month the job recorded (spec §11.1, second case; §11.3)', () => {
  const recorded = (over: Partial<SpendingProposal> = {}) => proposal({
    recorded_automatically: true,
    recorded_on: '2026-10-05',
    lines: [line(4, '612.40', 31, '612.40'), line(5, '88.10', 3, '88.10')],
    take_home: takeHome({ stored: '8400.00' }),
    ...over,
  })
  const PARTIAL = "September's spending was saved during September. Add anything that has posted since and save, or confirm it's complete."
  const RECORDED = "Recorded automatically on Oct 5 from your transactions. Add anything they miss and save, or confirm it's complete."

  beforeEach(() => {
    vi.mocked(fetchCoverage).mockResolvedValue(coverage(true))
    storedSeptember({ 4: '612.40', 5: '88.10' }, '8400.00')
  })

  it('says the job recorded it in place of the partial banner, and keeps the Confirm when nothing differs', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(recorded())
    renderPage()
    expect(await screen.findByText(RECORDED)).toBeTruthy()
    expect(screen.queryByText(PARTIAL)).toBeNull()
    expect(screen.getByText(RECORDED).className).toBe('part-note part-note-warn')
    expect(screen.getByText('From 143 transactions on 6 accounts.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm September spending is complete' })).toBeTruthy()
    expect(quiet(save())).toBe(true)
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
  })

  it('shows the partial banner as today while the proposal is inactive', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(recorded({ active: false }))
    renderPage()
    expect(await screen.findByText(PARTIAL)).toBeTruthy()
    await settle()
    expect(screen.queryByText(/Recorded automatically/)).toBeNull()
  })

  it('shows the transactions’ figures over what the job stored, so a placement since is a change to save', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(recorded({
      lines: [line(4, '650.00', 33, '612.40'), line(6, '1500.00', 1, null)],
      take_home: takeHome({ stored: '8400.00', value: '9000.00', count: 5 }),
      summary: { ...proposal().summary, differs: 3 },
    }))
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('650.00'))
    // A category the job wrote that has no transactions any more: 0.00.
    expect(amount('Dining')).toBe('0.00')
    expect(amount('Rent')).toBe('1500.00')
    expect(amount('Household take-home')).toBe('9000.00')
    expect(quiet(save())).toBe(false)
    expect(screen.queryByRole('button', { name: 'Confirm September spending is complete' })).toBeNull()
    // What the transactions say is no typing: no draft, and no restore note on the next visit.
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
    expect(screen.queryByText(/differ from your transactions/)).toBeNull()
    fireEvent.click(save())
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).toEqual({
      amounts: [
        { category_id: 4, amount: '650.00' },
        { category_id: 5, amount: '0.00' },
        { category_id: 6, amount: '1500.00' },
      ],
      net_pay: '9000.00',
    })
  })

  it('keeps the stored take-home where the proposal cannot fill it', async () => {
    vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX, SAM], marriage_date: null })
    storedSeptember({ 4: '612.40', 5: '88.10' }, '8400.00', { 1: '5200.00', 2: '3200.00' })
    vi.mocked(getSpendingProposal).mockResolvedValue(recorded({
      lines: [line(4, '650.00', 33, '612.40'), line(5, '88.10', 3, '88.10')],
      take_home: takeHome({ unassigned_count: 1, unassigned_value: '300.00', value: '8700.00' }),
    }))
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('650.00'))
    expect(amount('Alex take-home')).toBe('5200.00')
    expect(amount('Sam take-home')).toBe('3200.00')
    expect(screen.getByText('1 pay deposit has no person yet.')).toBeTruthy()
  })

  it('offers nothing new on a closed month', async () => {
    vi.mocked(monthReviewApi.fetchMonthReview).mockImplementation(async month => ({ ...reviewFixture(month), state: 'closed' }))
    vi.mocked(getSpendingProposal).mockResolvedValue(recorded({ recorded_automatically: false, summary: { ...proposal().summary, differs: 2 },
      lines: [line(4, '650.00', 33, '612.40'), line(5, '90.00', 3, '88.10')] }))
    renderPage()
    await settledCard()
    expect(screen.queryByText(/Recorded automatically/)).toBeNull()
    expect(screen.queryByText(/differ from your transactions/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Use the transactions' })).toBeNull()
  })
})

describe('Use the transactions (spec §11.3)', () => {
  beforeEach(() => {
    storedSeptember({ 4: '600.00', 5: '88.10', 6: '1500.00' }, '8000.00')
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      lines: [line(4, '612.40', 31, '600.00'), line(5, '88.10', 3, '88.10'), line(6, '1450.00', 2, '1500.00')],
      take_home: takeHome({ stored: '8000.00' }),
      summary: { ...proposal().summary, differs: 2 },
    }))
  })

  it('fills only the boxes that differ, as a draft, and saves nothing', async () => {
    renderPage()
    expect(await screen.findByText('2 categories differ from your transactions.')).toBeTruthy()
    expect(amount('Groceries')).toBe('600.00')
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Use the transactions' }))
    expect(amount('Groceries')).toBe('612.40')
    expect(amount('Rent')).toBe('1450.00')
    expect(amount('Dining')).toBe('88.10')
    // The take-home is the reader's: Use the transactions is about categories.
    expect(amount('Household take-home')).toBe('8000.00')
    expect(monthReviewApi.saveMonthReview).not.toHaveBeenCalled()
    expect(JSON.parse(sessionStorage.getItem(DRAFT)!).amounts).toMatchObject({ 4: '612.40', 6: '1450.00' })
    expect(screen.queryByText(/differ from your transactions/)).toBeNull()
    expect(quiet(save())).toBe(false)
    expect(screen.getByRole('button', { name: 'September Rent: 2 transactions, show them' })).toBeTruthy()
  })

  it('counts only what still differs from the boxes', async () => {
    renderPage()
    await screen.findByText('2 categories differ from your transactions.')
    fireEvent.change(box('Groceries'), { target: { value: '612.40' } })
    expect(screen.getByText('1 category differs from your transactions.')).toBeTruthy()
  })
})
