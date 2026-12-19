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

// These cases exercise grid entry, including its marks, shortcuts and focus restoration.
const box = (name: string) => {
  const editAll = screen.queryByText('Edit all')
  if (editAll) fireEvent.click(editAll)
  return screen.getByLabelText(name) as HTMLInputElement
}
// The focused box shows what was typed, the others their $-formatted echo: compare the figure.
const amount = (name: string) => canonicalAmount(box(name).value)
const card = () => box('Groceries').closest('.card') as HTMLElement
const save = () => screen.getByRole('button', { name: 'Save September spending' })
const quiet = (button: HTMLElement) => button.getAttribute('aria-disabled') === 'true'
const DRAFT = `finance-update-draft:flows:${MONTH}`
const sentSpending = () => vi.mocked(monthReviewApi.saveMonthReview).mock.calls.at(-1)![1].spending
const nameCell = (name: string) => box(name).closest('tr')!.querySelector('td') as HTMLElement
// The dialog is handed a ref to the control the caret goes back to, read as it closes (review I5).
const returnOf = (props: TransactionsDialogProps) => {
  const target = props.returnTo
  return target !== null && typeof target === 'object' && 'current' in target ? target.current : target
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

it('shows a pay breakdown and keeps a manual category linked to its transactions', async () => {
  vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX, SAM], marriage_date: null })
  renderPage()
  const groceriesEdit = await screen.findByRole('button', { name: 'Edit Groceries for this month' })
  fireEvent.click(groceriesEdit)
  fireEvent.change(screen.getByRole('textbox', { name: 'Groceries' }), { target: { value: '900.00' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply to draft' }))
  expect(screen.getByRole('button', { name: 'Review transactions for Groceries' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Edit take-home pay for this month' }))
  const alex = screen.getByLabelText('Alex take-home')
  fireEvent.change(alex, { target: { value: '' } })
  const apply = () => screen.getByRole('button', { name: 'Apply to draft' }) as HTMLButtonElement
  expect(apply().disabled).toBe(true)
  fireEvent.change(alex, { target: { value: '5400.00' } })
  fireEvent.click(apply())
  expect(JSON.parse(sessionStorage.getItem(DRAFT)!)).toMatchObject({
    netPayByPerson: { 1: '5400.00', 2: '3200.00' }, netPay: '8600.00', amounts: { 4: '900.00' },
  })
  expect(monthReviewApi.saveMonthReview).not.toHaveBeenCalled()
})

/** The spending card as it settles: no busy flag, every pending answer in. */
async function settledCard(): Promise<string> {
  await waitFor(() => box('Groceries'))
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
  it('leaves the step as it is without linked transactions — still loading, inactive, failed or malformed — before and after a figure is typed', async () => {
    // What "today" means here, pinned rather than compared only among the variants: nothing new on the
    // card, a Save that is quiet on an untouched empty month and on the moment a figure is typed — even
    // while the request is still out — and the same markup, untouched and typed, whatever the answer.
    const answers: [string, () => Promise<SpendingProposal>][] = [
      ['still loading', () => new Promise<SpendingProposal>(() => {})],
      ['a 404 from an older backend', () => Promise.reject(new ApiError('Not Found', 404))],
      ['a 500', () => Promise.reject(new ApiError('Internal Server Error', 500))],
      ['a network failure', () => Promise.reject(new ApiError('Network error — is the server reachable?', 0))],
      ['inactive', async () => proposal({ active: false })],
      ['malformed', async () => ({}) as SpendingProposal],
    ]
    for (const stored of [false, true]) {
      let reference: { untouched: string; typed: string; requests: ReturnType<typeof requests> } | null = null
      for (const [what, answer] of answers) {
        if (stored) storedSeptember({ 4: '600.00' }, '8000.00')
        vi.mocked(getSpendingProposal).mockImplementation(answer)
        const page = renderPage()
        const untouched = await settledCard()
        expect(card().querySelector('.entry-source, .entry-feed, .entry-take-home-source, .entry-readings'), what).toBeNull()
        expect(screen.queryByRole('button', { name: /transactions/i }), what).toBeNull()
        expect(quiet(save()), what).toBe(true)
        fireEvent.change(box('Dining'), { target: { value: '40.00' } })
        expect(quiet(save()), what).toBe(false)
        const typed = card().innerHTML
        const seen = requests()
        if (reference === null) reference = { untouched, typed, requests: seen }
        else {
          expect(untouched, what).toBe(reference.untouched)
          expect(typed, what).toBe(reference.typed)
          expect(seen, what).toEqual(reference.requests)
        }
        page.unmount()
        vi.clearAllMocks()
        sessionStorage.clear()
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
    expect((await waitFor(() => box('Groceries')), amount('Groceries'))).toBe('0.00')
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

  it('never makes Save wait for the proposal: a typed figure saves today’s body while the request is out, and the late answer moves nothing', async () => {
    const answer = deferred<SpendingProposal>()
    vi.mocked(getSpendingProposal).mockReturnValue(answer.promise)
    renderPage()
    await settledCard()
    fireEvent.change(box('Rent'), { target: { value: '1500.00' } })
    expect(quiet(save())).toBe(false)
    fireEvent.click(save())
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).toEqual({ amounts: [{ category_id: 6, amount: '1500.00' }] })
    await waitFor(() => expect(quiet(save())).toBe(true))
    // The first answer, and the read after the save, both land now: the month is the reader's.
    await act(async () => { answer.resolve(proposal()) })
    await settle()
    expect(amount('Groceries')).toBe('0.00')
    expect(amount('Rent')).toBe('1500.00')
    expect(box('Household take-home').value).toBe('')
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
  })

  it('saves a restored draft at once while the request is out', async () => {
    vi.mocked(getSpendingProposal).mockRejectedValue(new ApiError('Not Found', 404))
    const page = renderPage()
    await settledCard()
    fireEvent.change(box('Rent'), { target: { value: '1500.00' } })
    page.unmount()
    vi.mocked(getSpendingProposal).mockReturnValue(new Promise(() => {}))
    renderPage()
    await screen.findByText(/Restored unsaved September spending/)
    expect(quiet(save())).toBe(false)
    // Ctrl+S, the step's own key, saves it too.
    fireEvent.keyDown(box('Rent'), { key: 's', ctrlKey: true })
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).toEqual({ amounts: [{ category_id: 6, amount: '1500.00' }] })
  })

  it('saves a typed figure as today after the proposal failed with a 500', async () => {
    vi.mocked(getSpendingProposal).mockRejectedValue(new ApiError('Internal Server Error', 500))
    renderPage()
    await settledCard()
    expect(quiet(save())).toBe(true)
    fireEvent.change(box('Rent'), { target: { value: '1500.00' } })
    expect(quiet(save())).toBe(false)
    fireEvent.click(save())
    await waitFor(() => expect(sentSpending()).toEqual({ amounts: [{ category_id: 6, amount: '1500.00' }] }))
  })

  it('saves a seeded, untouched step with Ctrl+S', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    fireEvent.keyDown(box('Rent'), { key: 's', ctrlKey: true })
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).toEqual({
      amounts: [{ category_id: 4, amount: '612.40' }, { category_id: 5, amount: '88.10' }],
      net_pay: '8400.00',
    })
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
    expect(screen.getByRole('button', { name: 'From 4 pay deposits: September take-home, show them' })).toBeTruthy()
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
    expect(screen.getByRole('button', { name: 'From 4 pay deposits: September take-home, show them' }).textContent).toBe('From 4 pay deposits')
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
    expect(screen.queryByRole('button', { name: /take-home, show them/ })).toBeNull()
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
    expect(screen.queryByRole('button', { name: /take-home, show them/ })).toBeNull()
    fireEvent.change(box('Household take-home'), { target: { value: '8400' } })
    expect(screen.getByRole('button', { name: 'From 4 pay deposits: September take-home, show them' })).toBeTruthy()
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
    expect(returnOf(props)).toBe(mark)
    fireEvent.click(screen.getByRole('button', { name: 'Close unchanged' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    // Nothing changed: nothing is read again.
    expect(getSpendingProposal).toHaveBeenCalledTimes(1)
    const payMark = screen.getByRole('button', { name: 'From 4 pay deposits: September take-home, show them' })
    fireEvent.click(payMark)
    props = dialog.props.at(-1)!
    expect(props.initial).toEqual({ takeHome: true })
    expect(returnOf(props)).toBe(payMark)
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
    expect(returnOf(dialog.props.at(-1)!)).toBe(review)
  })

  it('opens Review transactions on the whole list when nothing needs placing', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Review transactions' }))
    expect(dialog.props.at(-1)!.initial).toEqual({})
    expect(screen.queryByText(/still need/)).toBeNull()
  })

  it('says nothing about where figures came from over a month the reader typed — only what still needs a category', async () => {
    storedSeptember({ 4: '612.40' }, '8000.00')
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      summary: { ...proposal().summary, unplaced: 4 }, waiting: ['Example Bank’s transactions are still arriving.'],
    }))
    renderPage()
    await screen.findByRole('button', { name: /31 transactions/ })
    expect(screen.queryByText(/From 143 transactions/)).toBeNull()
    expect(screen.queryByText(/still arriving/)).toBeNull()
    expect(card().querySelector('.entry-feed')).toBeNull()
    // The doors to the list over the reader's own figures (review M10) are tested below.
    expect(screen.getByText('4 transactions still need a category.').closest('.entry-readings')).toBeTruthy()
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
    fireEvent.click(screen.getByRole('button', { name: 'Edit all' }))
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

// ── The fresh-eyes review's findings (2026-12-17) ─────────────────────────────────────────────────

const recordedProposal = (over: Partial<SpendingProposal> = {}) => proposal({
  recorded_automatically: true,
  recorded_on: '2026-10-05',
  lines: [line(4, '612.40', 31, '612.40'), line(5, '88.10', 3, '88.10')],
  take_home: takeHome({ stored: '8400.00' }),
  ...over,
})
const confirmButton = () => screen.queryByRole('button', { name: 'Confirm September spending is complete' })

describe('a recorded month where the job wrote 0.00 for a member (I1)', () => {
  beforeEach(() => {
    vi.mocked(fetchCoverage).mockResolvedValue(coverage(true))
    vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX, SAM], marriage_date: null })
    storedSeptember({ 4: '612.40', 5: '88.10' }, '5200.00', { 1: '5200.00', 2: '0.00' })
  })

  it('opens on the stored figures, valid, with its Confirm and its mark', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(recordedProposal({
      take_home: takeHome({ value: '5200.00', count: 2, by_person: [{ person_id: 1, value: '5200.00' }], stored: '5200.00' }),
    }))
    renderPage()
    await screen.findByText(/^Recorded automatically on Oct 5/)
    expect(amount('Alex take-home')).toBe('5200.00')
    expect(amount('Sam take-home')).toBe('0.00')
    expect(screen.queryByText(/Enter a non-negative amount for each person/)).toBeNull()
    expect(confirmButton()).toBeTruthy()
    expect(quiet(save())).toBe(true)
    expect(screen.getByRole('button', { name: 'From 2 pay deposits: September take-home, show them' })).toBeTruthy()
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
  })
})

describe('a re-read whose proposal can no longer fill the take-home (I2)', () => {
  it('empties the untouched take-home of a month with nothing stored, so a press never saves the old figure', async () => {
    renderPage()
    await waitFor(() => expect(amount('Household take-home')).toBe('8400.00'))
    // The reader moves the pay deposits to Not counted in the list.
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({ take_home: takeHome({ value: '0.00', count: 0, by_person: [] }) }))
    fireEvent.click(screen.getByRole('button', { name: 'Review transactions' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close changed' }))
    await waitFor(() => expect(box('Household take-home').value).toBe(''))
    expect(screen.queryByRole('button', { name: /take-home, show them/ })).toBeNull()
    expect(amount('Groceries')).toBe('612.40')
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
    expect(quiet(save())).toBe(false)
    fireEvent.click(save())
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).toEqual({ amounts: [{ category_id: 4, amount: '612.40' }, { category_id: 5, amount: '88.10' }] })
  })

  it('empties a household of two’s boxes when a deposit loses its person', async () => {
    vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX, SAM], marriage_date: null })
    renderPage()
    await waitFor(() => expect(amount('Alex take-home')).toBe('5200.00'))
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      take_home: takeHome({ unassigned_count: 1, unassigned_value: '3200.00', by_person: [{ person_id: 1, value: '5200.00' }] }),
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Review transactions' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close changed' }))
    await waitFor(() => expect(box('Alex take-home').value).toBe(''))
    expect(box('Sam take-home').value).toBe('')
    expect(screen.getByText('1 pay deposit has no person yet.')).toBeTruthy()
    fireEvent.click(save())
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).not.toHaveProperty('net_pay')
  })
})

describe('Review over a seed that is not saved (I3)', () => {
  const UNSAVED = "September's spending is filled in from your transactions but not saved yet — save it on the Spending step."
  const spendingTick = () => screen.getByLabelText('I checked September spending, tax and transfers.') as HTMLInputElement
  const payTick = () => screen.getByLabelText('I checked September household take-home.') as HTMLInputElement

  it('says the seed is not saved, blocks the close with that reason, and takes no tick over it', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    fireEvent.click(screen.getByRole('button', { name: 'Next: review' }))
    const close = await screen.findByRole('button', { name: 'Save and close September' })
    expect(screen.getByText(UNSAVED)).toBeTruthy()
    expect(quiet(close)).toBe(true)
    expect(close.getAttribute('aria-describedby')).toBe(screen.getByText(UNSAVED).id)
    expect(spendingTick().disabled).toBe(true)
    expect(payTick().disabled).toBe(true)
    fireEvent.click(screen.getByLabelText(/^I checked every Sep 1 account balance\.$/))
    fireEvent.click(screen.getByRole('button', { name: 'Save progress' }))
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    const body = vi.mocked(monthReviewApi.saveMonthReview).mock.calls[0][1]
    expect(body).not.toHaveProperty('spending')
    expect(body.reviewed).toEqual({ balances: true, spending: false, take_home: false })
    expect(body.close).toBe(false)
  })

  it('treats a seed the reader has typed in as entered, as today', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    fireEvent.change(box('Rent'), { target: { value: '1500.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Next: review' }))
    await screen.findByRole('button', { name: 'Save and close September' })
    expect(screen.queryByText(UNSAVED)).toBeNull()
    expect(spendingTick().disabled).toBe(false)
  })

  it('says nothing of the kind once the seed is saved', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    fireEvent.click(save())
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(quiet(save())).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Next: review' }))
    await screen.findByRole('button', { name: 'Save and close September' })
    expect(screen.queryByText(UNSAVED)).toBeNull()
    expect(spendingTick().disabled).toBe(false)
  })
})

describe('failures around the reads (M2, M3)', () => {
  it('asks again when a save fails while the first answer is out, and that answer seeds the untouched boxes', async () => {
    const first = deferred<SpendingProposal>()
    vi.mocked(getSpendingProposal).mockReturnValueOnce(first.promise).mockResolvedValue(proposal())
    vi.mocked(monthReviewApi.saveMonthReview).mockRejectedValue(new ApiError('Service Unavailable', 503))
    renderPage()
    await settledCard()
    fireEvent.change(box('Rent'), { target: { value: '1500.00' } })
    fireEvent.click(save())
    await waitFor(() => expect(getSpendingProposal).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    expect(amount('Rent')).toBe('1500.00')
    // The first answer, older, lands after and moves nothing.
    await act(async () => { first.resolve(proposal({ lines: [line(4, '1.00', 1)] })) })
    expect(amount('Groceries')).toBe('612.40')
  })

  it('asks again when a save fails while a dialog’s re-read is out', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    const reread = deferred<SpendingProposal>()
    vi.mocked(getSpendingProposal).mockReturnValueOnce(reread.promise).mockResolvedValue(proposal({ lines: [line(4, '650.00', 33)] }))
    vi.mocked(monthReviewApi.saveMonthReview).mockRejectedValue(new ApiError('Service Unavailable', 503))
    fireEvent.click(screen.getByRole('button', { name: 'Review transactions' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close changed' }))
    fireEvent.change(box('Rent'), { target: { value: '1500.00' } })
    fireEvent.click(save())
    await waitFor(() => expect(getSpendingProposal).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(amount('Groceries')).toBe('650.00'))
    await act(async () => { reread.resolve(proposal({ lines: [line(4, '1.00', 1)] })) })
    expect(amount('Groceries')).toBe('650.00')
  })

  it('drops the job’s note once the reader saved by hand, even when the read after fails', async () => {
    vi.mocked(fetchCoverage).mockResolvedValue(coverage(true))
    storedSeptember({ 4: '612.40', 5: '88.10' }, '8400.00')
    vi.mocked(getSpendingProposal).mockResolvedValueOnce(recordedProposal()).mockRejectedValue(new ApiError('Bad Gateway', 502))
    renderPage()
    await screen.findByText(/^Recorded automatically on Oct 5/)
    fireEvent.change(box('Rent'), { target: { value: '20.00' } })
    fireEvent.click(save())
    await waitFor(() => expect(getSpendingProposal).toHaveBeenCalledTimes(2))
    await settle()
    expect(screen.queryByText(/^Recorded automatically/)).toBeNull()
  })

  it('drops it after the Confirm too', async () => {
    vi.mocked(fetchCoverage).mockResolvedValue(coverage(true))
    storedSeptember({ 4: '612.40', 5: '88.10' }, '8400.00')
    vi.mocked(getSpendingProposal).mockResolvedValueOnce(recordedProposal()).mockRejectedValue(new ApiError('Bad Gateway', 502))
    renderPage()
    await screen.findByText(/^Recorded automatically on Oct 5/)
    fireEvent.click(confirmButton()!)
    await waitFor(() => expect(getSpendingProposal).toHaveBeenCalledTimes(2))
    await settle()
    expect(screen.queryByText(/^Recorded automatically/)).toBeNull()
  })

  it('says a recorded month without the day it was written with no day at all', async () => {
    vi.mocked(fetchCoverage).mockResolvedValue(coverage(true))
    storedSeptember({ 4: '612.40', 5: '88.10' }, '8400.00')
    vi.mocked(getSpendingProposal).mockResolvedValue(recordedProposal({ recorded_on: null }))
    renderPage()
    expect(await screen.findByText(
      "Recorded automatically from your transactions. Add anything they miss and save, or confirm it's complete.",
    )).toBeTruthy()
  })

  it('drops a re-read for a month the reader has left', async () => {
    renderPage()
    await waitFor(() => expect(amount('Groceries')).toBe('612.40'))
    const reread = deferred<SpendingProposal>()
    vi.mocked(getSpendingProposal).mockImplementation(async (month) => month === MONTH ? reread.promise : proposal({ month, active: false }))
    fireEvent.click(screen.getByRole('button', { name: 'Review transactions' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close changed' }))
    fireEvent.click(screen.getByRole('button', { name: /^Aug 2026/ }))
    await waitFor(() => expect(getSpendingProposal).toHaveBeenCalledWith('2026-08-01'))
    await settledCard()
    await act(async () => { reread.resolve(proposal({ lines: [line(4, '650.00', 33)] })) })
    expect(amount('Groceries')).toBe('0.00')
    expect(card().querySelector('.entry-source, .entry-feed')).toBeNull()
  })
})

describe('Use the transactions over a typed figure (I6)', () => {
  beforeEach(() => {
    storedSeptember({ 4: '600.00', 6: '1500.00' }, '8000.00')
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      lines: [line(4, '612.40', 31, '600.00'), line(6, '1450.00', 2, '1500.00')],
      take_home: takeHome({ stored: '8000.00' }),
      summary: { ...proposal().summary, differs: 2 },
    }))
  })

  it('fills the differing boxes still holding their stored figure and leaves the typed one as typed', async () => {
    renderPage()
    await screen.findByText('2 categories differ from your transactions.')
    fireEvent.change(box('Groceries'), { target: { value: '700.00' } })
    expect(screen.getByText('1 category differs from your transactions.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use the transactions' }))
    expect(amount('Groceries')).toBe('700.00')
    expect(amount('Rent')).toBe('1450.00')
    expect(JSON.parse(sessionStorage.getItem(DRAFT)!).amounts).toMatchObject({ 4: '700.00', 6: '1450.00' })
  })

  it('offers nothing to fill once every differing box was typed in', async () => {
    renderPage()
    await screen.findByText('2 categories differ from your transactions.')
    fireEvent.change(box('Groceries'), { target: { value: '700.00' } })
    fireEvent.change(box('Rent'), { target: { value: '1400.00' } })
    expect(screen.queryByRole('button', { name: 'Use the transactions' })).toBeNull()
    expect(screen.queryByText(/differ from your transactions/)).toBeNull()
  })
})

describe('doors to the list on a month with the reader’s own figures (M10)', () => {
  beforeEach(() => storedSeptember({ 4: '612.40', 5: '88.10' }, '8400.00'))

  it('offers Review transactions beside Use the transactions', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      lines: [line(4, '650.00', 33, '612.40'), line(5, '88.10', 3, '88.10')],
      summary: { ...proposal().summary, differs: 1 },
    }))
    renderPage()
    await screen.findByText('1 category differs from your transactions.')
    const review = screen.getByRole('button', { name: 'Review transactions' })
    expect(review.closest('.entry-readings')).toBe(screen.getByRole('button', { name: 'Use the transactions' }).closest('.entry-readings'))
    fireEvent.click(review)
    expect(dialog.props.at(-1)!.initial).toEqual({})
  })

  it('says what still needs a category, whether or not anything differs, and opens on them', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      lines: [line(4, '612.40', 31, '612.40'), line(5, '88.10', 3, '88.10')],
      summary: { ...proposal().summary, unplaced: 4, unplaced_value: '210.55' },
    }))
    renderPage()
    const line4 = await screen.findByText('4 transactions still need a category.')
    expect(line4.className).toBe('entry-feed-attention')
    expect(screen.queryByRole('button', { name: 'Use the transactions' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Review transactions' }))
    expect(dialog.props.at(-1)!.initial).toEqual({ state: 'unplaced' })
  })

  it('keeps transactions reachable without a warning when the figures match', async () => {
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      lines: [line(4, '612.40', 31, '612.40'), line(5, '88.10', 3, '88.10')],
    }))
    renderPage()
    await screen.findByRole('button', { name: 'September Groceries: 31 transactions, show them' })
    expect(screen.getByRole('button', { name: 'Review transactions' })).toBeTruthy()
    expect(card().querySelector('.entry-readings, .entry-feed')).toBeNull()
  })

  it('offers nothing on a closed month', async () => {
    vi.mocked(monthReviewApi.fetchMonthReview).mockImplementation(async month => ({ ...reviewFixture(month), state: 'closed' }))
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      lines: [line(4, '650.00', 33, '612.40')], summary: { ...proposal().summary, unplaced: 4, differs: 1 },
    }))
    renderPage()
    await settledCard()
    expect(screen.queryByRole('button', { name: 'Review transactions' })).toBeNull()
    expect(screen.queryByText(/still need a category/)).toBeNull()
  })

  it('opens on take-home in a seeded month when only pay deposits lack a person', async () => {
    vi.mocked(spendingApi.fetchSpendingMonth).mockImplementation(async (month) => ({ month, exists: false, net_pay: null, amounts: [], budgets: [] }))
    vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX, SAM], marriage_date: null })
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({ take_home: takeHome({ unassigned_count: 1, unassigned_value: '3200.00' }) }))
    renderPage()
    await screen.findByText('1 pay deposit has no person yet.')
    fireEvent.click(screen.getByRole('button', { name: 'Review transactions' }))
    expect(dialog.props.at(-1)!.initial).toEqual({ takeHome: true })
  })
})

describe('small things (M1, M4, M5, M6)', () => {
  it('says a repeated waiting sentence once, with no key clash', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      waiting: ['Example Bank’s transactions are still arriving.', 'Example Bank’s transactions are still arriving.'],
    }))
    renderPage()
    expect(await screen.findAllByText('Example Bank’s transactions are still arriving.')).toHaveLength(1)
    expect(errors.mock.calls.some((call) => String(call[0]).includes('same key'))).toBe(false)
    errors.mockRestore()
  })

  it('names transactions in a retired category, opens the list on it, and hands the dialog every category', async () => {
    const hobbies = { ...cat(9, 'Hobbies', 4), is_active: false }
    vi.mocked(spendingApi.fetchCategories).mockResolvedValue([groceries, dining, rent, hobbies])
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({ lines: [line(4, '612.40', 31), line(9, '40.00', 2)] }))
    renderPage()
    expect(await screen.findByText('2 transactions are in a category that is no longer active.')).toBeTruthy()
    // No box for it: the step's categories are the active ones.
    expect(screen.queryByLabelText('Hobbies')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Review transactions' }))
    const props = dialog.props.at(-1)!
    expect(props.initial).toEqual({ categoryId: 9 })
    expect(props.categories.map((c) => c.name)).toEqual(['Groceries', 'Dining', 'Rent', 'Hobbies'])
  })

  it('lets a household of two save with a 0 for the person no deposit names, keeping the mark', async () => {
    vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [ALEX, SAM], marriage_date: null })
    vi.mocked(getSpendingProposal).mockResolvedValue(proposal({
      take_home: takeHome({ value: '5200.00', count: 2, by_person: [{ person_id: 1, value: '5200.00' }] }),
    }))
    renderPage()
    await waitFor(() => expect(amount('Alex take-home')).toBe('5200.00'))
    expect(box('Sam take-home').value).toBe('')
    // The form asks for everyone's figure, so the seed alone cannot be saved.
    expect(quiet(save())).toBe(true)
    expect(screen.getByRole('button', { name: 'From 2 pay deposits: September take-home, show them' })).toBeTruthy()
    fireEvent.change(box('Sam take-home'), { target: { value: '0' } })
    expect(quiet(save())).toBe(false)
    expect(screen.getByRole('button', { name: 'From 2 pay deposits: September take-home, show them' })).toBeTruthy()
    fireEvent.click(save())
    await waitFor(() => expect(monthReviewApi.saveMonthReview).toHaveBeenCalledTimes(1))
    expect(sentSpending()).toMatchObject({ net_pay: '5200.00', net_pay_by_person: { 1: '5200.00', 2: '0.00' } })
  })
})
