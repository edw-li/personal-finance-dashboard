import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MonthlyUpdatePage from './MonthlyUpdatePage'
import { ConfirmProvider } from '../components/feedback/confirm'
import { ApiError } from '../api/client'
import type { MonthProposal, ProposalRow } from '../api/monthProposal'
import type { MonthReview } from '../api/monthReview'

// The Balances step's account connections (2026-12-17 account connections spec §12): the prefill
// from the month proposal, the source marks, the summary line and Use the readings — and, above
// all, that a proposal that is inactive, failed or still on its way changes nothing (§12.4).
// Invented accounts, institutions and figures only.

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
// No linked transactions here: the Spending step's proposal answers inactive (spending from transactions §3.12).
vi.mock('../api/spendingProposal', () => ({ getSpendingProposal: vi.fn(async () => ({ active: false })) }))

import * as monthReviewApi from '../api/monthReview'
import * as netWorthApi from '../api/netWorth'
import * as spendingApi from '../api/spending'
import * as householdApi from '../api/household'
import { fetchCoverage } from '../api/coverage'
import { getMonthProposal } from '../api/monthProposal'
import { clearSnapshots } from '../api/snapshotCache'
import { canonicalAmount } from '../utils/amount'
import { setServerToday } from '../utils/productToday'

const base = { sort_order: 1, is_active: true, is_component: false, parent_account_id: null, person_id: 1 }
const checking = { ...base, id: 1, name: 'Example Checking', slug: 'example-checking', group: 'cash' as const }
const savings = { ...base, id: 2, name: 'Example Savings', slug: 'example-savings', group: 'cash' as const, sort_order: 2 }
const plan = { ...base, id: 3, name: 'Example Plan', slug: 'example-plan', group: 'pre_tax' as const, sort_order: 3 }
const preTax = {
  ...base, id: 4, name: 'Example Plan pre-tax', slug: 'example-plan-pre-tax', group: 'pre_tax' as const,
  sort_order: 4, is_component: true, parent_account_id: 3,
}
const roth = {
  ...base, id: 5, name: 'Example Plan Roth', slug: 'example-plan-roth', group: 'pre_tax' as const,
  sort_order: 5, is_component: true, parent_account_id: 3,
}
const loan = { ...base, id: 6, name: 'Example Loan', slug: 'example-loan', group: 'liability' as const, sort_order: 6 }
const accounts = [checking, savings, plan, preTax, roth, loan]

// July 1 is the month before; August 1 (the month on screen) has no snapshot unless a test says so.
const JULY = [
  { account_id: 1, balance: '1000.00' },
  { account_id: 2, balance: '2000.00' },
  { account_id: 3, balance: '1000.00' },
  { account_id: 4, balance: '600.00' },
  { account_id: 5, balance: '400.00' },
  { account_id: 6, balance: '-5000.00' },
]

const row = (over: Partial<ProposalRow> & Pick<ProposalRow, 'account_id' | 'source'>): ProposalRow => ({
  value: null, reading_date: null, label: null, note: null, stored: null, ...over,
})

// The proposal for Aug 1: Checking read, the plan's two sources estimated from its total, the loan
// by rule, Savings carried with a note saying why it was not read.
const ROWS: ProposalRow[] = [
  row({ account_id: 1, source: 'synced', value: '1234.56', reading_date: '2026-08-01', label: 'Example Bank' }),
  row({ account_id: 2, source: 'carried', value: '2000.00', note: 'No reading yet from Example Brokerage' }),
  row({ account_id: 4, source: 'estimated', value: '650.00', reading_date: '2026-08-02', label: 'Example Plan' }),
  row({ account_id: 5, source: 'estimated', value: '420.00', reading_date: '2026-08-02', label: 'Example Plan' }),
  row({ account_id: 6, source: 'rule', value: '-4950.00', label: 'Changes by 50.00 each month' }),
]
const proposal = (over: Partial<MonthProposal> = {}): MonthProposal => ({
  month: '2026-08-01',
  active: true,
  recorded_automatically: false,
  window_end: '2026-08-10',
  rows: ROWS,
  summary: { synced: 1, estimated: 2, rule: 1, carried: 1, none: 0, differs: 0 },
  ...over,
})

const reviewFixture = (month: string): MonthReview => ({
  month, state: 'in_progress', input_revision: 'a'.repeat(64),
  reviewed: { balances: false, spending: false, take_home: false },
  coverage: { balances: true, spending: true, take_home: true, spending_nonzero: true, missing_account_ids: [], missing_category_ids: [] },
  can_close: true, blockers: [], eligible_spending: false, eligible_savings: false, legacy_eligible: false,
  closed_at: null, closed_by: null, source_link: `/update?month=${month}&step=review`,
})

/** August 1 as stored, for the tests of a month that has a snapshot. */
function withAugustStored(balances: { account_id: number; balance: string }[]) {
  vi.mocked(netWorthApi.fetchMonthBalances).mockImplementation(async (month: string) => {
    if (month === '2026-08-01') return { month, exists: true, recorded_on: '2026-08-02', notes: null, balances }
    return { month, exists: month === '2026-07-01', recorded_on: null, notes: null, balances: month === '2026-07-01' ? JULY : [] }
  })
}

beforeEach(() => {
  setServerToday('2026-09-24')
  clearSnapshots()
  vi.mocked(monthReviewApi.fetchMonthReview).mockImplementation(async month => reviewFixture(month))
  vi.mocked(monthReviewApi.saveMonthReview).mockImplementation(async (month, body) => {
    const balances = body.balances ? await netWorthApi.putMonthBalances(month, body.balances) : null
    return { month, balances, spending: null, batch_id: null,
      review: { ...reviewFixture(month), reviewed: body.reviewed } }
  })
  vi.mocked(fetchCoverage).mockResolvedValue({ balances: ['2026-07-01'], spending: ['2026-07-01'], net_pay: ['2026-07-01'] })
  vi.mocked(householdApi.fetchHousehold).mockResolvedValue({ people: [{ id: 1, name: 'Me', is_primary: true }], marriage_date: null })
  vi.mocked(netWorthApi.fetchAccounts).mockResolvedValue(accounts)
  vi.mocked(netWorthApi.fetchMonthBalances).mockImplementation(async (month: string) => ({
    month, exists: month === '2026-07-01', recorded_on: null, notes: null, balances: month === '2026-07-01' ? JULY : [],
  }))
  vi.mocked(netWorthApi.putMonthBalances).mockResolvedValue({
    month: '2026-08-01', snapshot_created: true, created: 5, updated: 0, unchanged: 0,
  })
  vi.mocked(netWorthApi.fetchSummary).mockImplementation(async (_owner, month) => ({
    month: month ?? null, net_worth: '0.00', mom_delta: null, mom_pct: null, groups: [], owner_totals: [],
    as_of: month ?? null, provisional: false, previous: null, days_since_previous: null,
  }))
  vi.mocked(spendingApi.fetchCategories).mockResolvedValue([])
  vi.mocked(spendingApi.fetchMatrix).mockResolvedValue({
    months: [], categories: [], series: [], totals: [], net_pay: [], savings_rate: [], four_pct_rule: [], total_budget: [],
  })
  vi.mocked(spendingApi.fetchSpendingMonth).mockResolvedValue({
    month: '2026-08-01', exists: false, net_pay: null, amounts: [], budgets: [],
  })
  vi.mocked(getMonthProposal).mockResolvedValue(proposal())
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  sessionStorage.clear()
})

function renderPage(entry = '/update?month=2026-08-01') {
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
const card = () => box('Example Checking').closest('.card') as HTMLElement
const DRAFT = 'finance-update-draft:balances:2026-08-01'

/** Every request the page made, as call lists — the "requests are what they are today" half. */
function requests() {
  return {
    accounts: vi.mocked(netWorthApi.fetchAccounts).mock.calls,
    balances: vi.mocked(netWorthApi.fetchMonthBalances).mock.calls,
    summary: vi.mocked(netWorthApi.fetchSummary).mock.calls,
    review: vi.mocked(monthReviewApi.fetchMonthReview).mock.calls,
    spending: vi.mocked(spendingApi.fetchSpendingMonth).mock.calls,
    coverage: vi.mocked(fetchCoverage).mock.calls.length,
  }
}

it('opens a connected balance in place, keeps an uncommitted edit local and applies it only on request', async () => {
  renderPage()
  const edit = await screen.findByRole('button', { name: 'Edit Example Checking for this month' })
  expect(screen.queryByLabelText('Example Checking')).toBeNull()
  const row = edit.closest('tr')!
  fireEvent.click(edit)
  const field = screen.getByRole('textbox', { name: 'Example Checking' })
  expect(row.nextElementSibling?.contains(field)).toBe(true)
  expect(document.activeElement).toBe(field)
  fireEvent.change(field, { target: { value: '1420.27' } })
  fireEvent.click(screen.getByRole('button', { name: 'Edit all' }))
  expect(screen.getByRole('alert').textContent).toMatch(/Apply your edit/)
  expect(sessionStorage.getItem(DRAFT)).toBeNull()
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(document.activeElement).toBe(edit)
  expect(edit.textContent).toContain('$1,234.56')
  fireEvent.click(edit)
  const reopened = screen.getByRole('textbox', { name: 'Example Checking' })
  fireEvent.change(reopened, { target: { value: '=1200+54' } })
  fireEvent.keyDown(reopened, { key: 'Enter' })
  expect(edit.textContent).toContain('$1,254.00')
  expect(edit.closest('tr')).toBe(row)
  expect(JSON.parse(sessionStorage.getItem(DRAFT)!).balances[1]).toBe('1254.00')
  expect(monthReviewApi.saveMonthReview).not.toHaveBeenCalled()
})

/** The balances card as it settles: no busy flag, every pending answer in. */
async function settledCard(): Promise<string> {
  await waitFor(() => box('Example Checking'))
  await waitFor(() => expect(card().getAttribute('aria-busy')).toBeNull())
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  return card().innerHTML
}

describe('a proposal that adds nothing (spec §12.4)', () => {
  it('leaves the step exactly as it is today when inactive, failed (an older backend’s 404) or still loading', async () => {
    // Still loading: the reference — before any answer the page is today's page.
    vi.mocked(getMonthProposal).mockReturnValue(new Promise(() => {}))
    let page = renderPage()
    await settledCard()
    // The one deliberate difference while it loads (review finding 6): a new month's Save waits for
    // it. Everything else is compared as it stands.
    const primary = card().querySelector('[data-entry-primary]') as HTMLElement
    expect(primary.getAttribute('aria-disabled')).toBe('true')
    const held = card().cloneNode(true) as HTMLElement
    held.querySelector('[data-entry-primary]')!.removeAttribute('aria-disabled')
    const loadingDom = held.innerHTML
    const loadingRequests = requests()
    expect(amount('Example Checking')).toBe('1000.00')
    expect(card().querySelector('.entry-source, .entry-sources')).toBeNull()
    page.unmount()
    vi.clearAllMocks()
    sessionStorage.clear()

    for (const answer of [
      () => Promise.reject(new ApiError('Not Found', 404)),
      () => Promise.reject(new ApiError('Network error — is the server reachable?', 0)),
      async () => proposal({ active: false }),
      async () => ({}) as MonthProposal,
    ]) {
      vi.mocked(getMonthProposal).mockImplementation(answer)
      page = renderPage()
      expect(await settledCard()).toBe(loadingDom)
      expect(requests()).toEqual(loadingRequests)
      expect(sessionStorage.getItem(DRAFT)).toBeNull()
      page.unmount()
      vi.clearAllMocks()
    }
  })

  it('saves today’s body when the proposal failed', async () => {
    vi.mocked(getMonthProposal).mockRejectedValue(new ApiError('Not Found', 404))
    renderPage()
    await settledCard()
    fireEvent.click(screen.getByRole('button', { name: 'Save Aug 1 balances' }))
    await waitFor(() => expect(netWorthApi.putMonthBalances).toHaveBeenCalledWith('2026-08-01', {
      balances: [
        { account_id: 1, balance: '1000.00' },
        { account_id: 2, balance: '2000.00' },
        { account_id: 4, balance: '600.00' },
        { account_id: 5, balance: '400.00' },
        { account_id: 6, balance: '-5000.00' },
      ],
      notes: null,
    }))
  })

  it('asks once per month load, only after the month’s own load, and never holds the first paint', async () => {
    const accountsAnswer = deferred<typeof accounts>()
    vi.mocked(netWorthApi.fetchAccounts).mockReturnValue(accountsAnswer.promise)
    vi.mocked(getMonthProposal).mockReturnValue(new Promise(() => {}))
    renderPage()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(getMonthProposal).not.toHaveBeenCalled()
    accountsAnswer.resolve(accounts)
    // The boxes paint while the proposal is still on its way.
    expect((await waitFor(() => box('Example Checking')), amount('Example Checking'))).toBe('1000.00')
    expect(getMonthProposal).toHaveBeenCalledTimes(1)
    expect(getMonthProposal).toHaveBeenCalledWith('2026-08-01')
  })
})

describe('the prefill (spec §12.1)', () => {
  it('seeds a month with no snapshot from readings, estimates and rules, and the rest from the 1st before', async () => {
    renderPage()
    await waitFor(() => expect(amount('Example Checking')).toBe('1234.56'))
    expect(amount('Example Savings')).toBe('2000.00') // carried: today's seed
    expect(amount('Example Plan pre-tax component')).toBe('650.00')
    expect(amount('Example Plan Roth component')).toBe('420.00')
    expect(amount('Example Loan')).toBe('-4950.00')
    // The derived parent is its components' sum, and its Δ follows.
    const parentRow = screen.getByText('Example Plan').closest('tr') as HTMLElement
    const cells = within(parentRow).getAllByRole('cell')
    expect(cells[2].textContent).toBe('$1,070.00')
    expect(cells[3].textContent).toBe('$70.00')
  })

  it('treats the prefilled seed as today’s seed: not dirty, no draft, and saved as it stands', async () => {
    renderPage()
    await waitFor(() => expect(amount('Example Checking')).toBe('1234.56'))
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
    expect(screen.queryByText(/Restored unsaved/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save Aug 1 balances' }))
    await waitFor(() => expect(netWorthApi.putMonthBalances).toHaveBeenCalledWith('2026-08-01', {
      balances: [
        { account_id: 1, balance: '1234.56' },
        { account_id: 2, balance: '2000.00' },
        { account_id: 4, balance: '650.00' },
        { account_id: 5, balance: '420.00' },
        { account_id: 6, balance: '-4950.00' },
      ],
      notes: null,
    }))
  })

  it('never fills a box the reader typed into before the proposal arrived', async () => {
    const answer = deferred<MonthProposal>()
    vi.mocked(getMonthProposal).mockReturnValue(answer.promise)
    renderPage()
    fireEvent.change(await waitFor(() => box('Example Checking')), { target: { value: '999.00' } })
    await act(async () => { answer.resolve(proposal()) })
    expect(amount('Example Checking')).toBe('999.00')
    expect(amount('Example Loan')).toBe('-4950.00')
    // The typed box is the only difference from the new seed, so it is the draft.
    expect(JSON.parse(sessionStorage.getItem(DRAFT)!).balances).toMatchObject({ 1: '999.00', 6: '-4950.00' })
  })

  it('lets a restored draft win over the proposal', async () => {
    vi.mocked(getMonthProposal).mockRejectedValue(new ApiError('Not Found', 404))
    const page = renderPage()
    fireEvent.change(await waitFor(() => box('Example Savings')), { target: { value: '2500.00' } })
    page.unmount()
    vi.mocked(getMonthProposal).mockResolvedValue(proposal())
    renderPage()
    await screen.findByText(/Restored unsaved Aug 1 balances/)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(amount('Example Savings')).toBe('2500.00')
    expect(amount('Example Checking')).toBe('1000.00')
    expect(amount('Example Loan')).toBe('-5000.00')
    // Discarding the draft lands on the readings, the month's real seed — never on the 1st before.
    fireEvent.click(screen.getByRole('button', { name: 'Discard restored balances' }))
    expect(amount('Example Savings')).toBe('2000.00')
    expect(amount('Example Checking')).toBe('1234.56')
    expect(amount('Example Plan Roth component')).toBe('420.00')
    expect(amount('Example Loan')).toBe('-4950.00')
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save Aug 1 balances' }))
    await waitFor(() => expect(netWorthApi.putMonthBalances).toHaveBeenCalledWith('2026-08-01', {
      balances: [
        { account_id: 1, balance: '1234.56' },
        { account_id: 2, balance: '2000.00' },
        { account_id: 4, balance: '650.00' },
        { account_id: 5, balance: '420.00' },
        { account_id: 6, balance: '-4950.00' },
      ],
      notes: null,
    }))
  })

  it('lands a discard made before the proposal arrived on the readings once they arrive', async () => {
    vi.mocked(getMonthProposal).mockRejectedValue(new ApiError('Not Found', 404))
    const page = renderPage()
    fireEvent.change(await waitFor(() => box('Example Savings')), { target: { value: '2500.00' } })
    page.unmount()
    const answer = deferred<MonthProposal>()
    vi.mocked(getMonthProposal).mockReturnValue(answer.promise)
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Discard restored balances' }))
    expect(amount('Example Savings')).toBe('2000.00')
    await act(async () => { answer.resolve(proposal()) })
    expect(amount('Example Checking')).toBe('1234.56')
    expect(amount('Example Loan')).toBe('-4950.00')
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
  })

  it('lets the first box, focused as the page opens, take the prefill as its starting figure', async () => {
    const answer = deferred<MonthProposal>()
    vi.mocked(getMonthProposal).mockReturnValue(answer.promise)
    renderPage()
    const first = await waitFor(() => box('Example Checking')) as HTMLInputElement
    await waitFor(() => expect(document.activeElement).toBe(first))
    // Interacting with the grid before readings arrive keeps this editor mounted.
    fireEvent.pointerDown(first)
    await act(async () => { answer.resolve(proposal()) })
    expect(first.value).toBe('1234.56')
    // Selected whole: the first keystroke replaces the reading.
    expect([first.selectionStart, first.selectionEnd]).toEqual([0, '1234.56'.length])
    // Escape has nothing to undo — the reading stays, marked, and no draft is filed.
    fireEvent.keyDown(first, { key: 'Escape' })
    await act(async () => { await Promise.resolve() })
    expect(first.value).toBe('1234.56')
    expect(screen.getByRole('textbox', { name: 'Example Checking', description: 'Read from Example Bank on Aug 1' })).toBeTruthy()
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
    // A keystroke replaces the selection, as a browser would.
    const typed = `${first.value.slice(0, first.selectionStart!)}7${first.value.slice(first.selectionEnd!)}`
    fireEvent.change(first, { target: { value: typed } })
    expect(first.value).toBe('7')
    // …and Escape now goes back to the reading, not to the 1st before.
    fireEvent.keyDown(first, { key: 'Escape' })
    expect(first.value).toBe('1234.56')
  })

  it('never fills or reselects the focused box once the reader typed in it', async () => {
    const answer = deferred<MonthProposal>()
    vi.mocked(getMonthProposal).mockReturnValue(answer.promise)
    renderPage()
    const first = await waitFor(() => box('Example Checking')) as HTMLInputElement
    await waitFor(() => expect(document.activeElement).toBe(first))
    fireEvent.change(first, { target: { value: '55' } })
    await act(async () => { answer.resolve(proposal()) })
    expect(first.value).toBe('55')
    expect(amount('Example Loan')).toBe('-4950.00')
    fireEvent.keyDown(first, { key: 'Escape' })
    expect(first.value).toBe('1000.00')
  })

  it('never prefills a month that has a snapshot', async () => {
    withAugustStored(JULY)
    renderPage()
    await settledCard()
    expect(amount('Example Checking')).toBe('1000.00')
    expect(amount('Example Loan')).toBe('-5000.00')
  })
})

describe('the save and the proposal', () => {
  const save = () => screen.getByRole('button', { name: 'Save Aug 1 balances' })

  it('keeps Save quiet on a new month while the proposal is on its way, and lets it go when it lands', async () => {
    const answer = deferred<MonthProposal>()
    vi.mocked(getMonthProposal).mockReturnValue(answer.promise)
    renderPage()
    await settledCard()
    expect(save().getAttribute('aria-disabled')).toBe('true')
    // Quiet, not disabled: it keeps its place in the tab order.
    expect(save().hasAttribute('disabled')).toBe(false)
    fireEvent.click(save())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(monthReviewApi.saveMonthReview).not.toHaveBeenCalled()
    await act(async () => { answer.resolve(proposal()) })
    expect(save().getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(save())
    await waitFor(() => expect(netWorthApi.putMonthBalances).toHaveBeenCalledWith('2026-08-01', expect.objectContaining({
      balances: expect.arrayContaining([{ account_id: 1, balance: '1234.56' }]),
    })))
  })

  it('lets Save go the moment a proposal fails', async () => {
    const answer = deferred<MonthProposal>()
    vi.mocked(getMonthProposal).mockReturnValue(answer.promise)
    renderPage()
    await settledCard()
    expect(save().getAttribute('aria-disabled')).toBe('true')
    await act(async () => { answer.reject(new ApiError('Request timed out', 0)) })
    expect(save().getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(save())
    await waitFor(() => expect(netWorthApi.putMonthBalances).toHaveBeenCalled())
  })

  it('never holds Save on a month that has a snapshot', async () => {
    withAugustStored(JULY)
    vi.mocked(getMonthProposal).mockReturnValue(new Promise(() => {}))
    renderPage()
    await settledCard()
    fireEvent.change(box('Example Checking'), { target: { value: '1100.00' } })
    expect(save().getAttribute('aria-disabled')).toBeNull()
  })

  it('reads the proposal again after a save, so the marks and Use the readings follow what is stored', async () => {
    renderPage()
    await waitFor(() => expect(amount('Example Checking')).toBe('1234.56'))
    fireEvent.change(box('Example Checking'), { target: { value: '1200.00' } })
    // What the server answers once the save has stored the typed figure.
    vi.mocked(getMonthProposal).mockResolvedValue(proposal({
      rows: ROWS.map((r) => ({ ...r, stored: { 1: '1200.00', 2: '2000.00', 4: '650.00', 5: '420.00', 6: '-4950.00' }[r.account_id] ?? null })),
      summary: { synced: 1, estimated: 2, rule: 1, carried: 1, none: 0, differs: 1 },
    }))
    fireEvent.click(save())
    await waitFor(() => expect(netWorthApi.putMonthBalances).toHaveBeenCalled())
    await waitFor(() => expect(getMonthProposal).toHaveBeenCalledTimes(2))
    expect(vi.mocked(getMonthProposal).mock.calls[1]).toEqual(['2026-08-01'])
    expect(await screen.findByText('1 account has a newer reading than what is entered.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use the readings' }))
    expect(amount('Example Checking')).toBe('1234.56')
  })
})

describe('the source marks (spec §12.2)', () => {
  it('marks each prefilled row in words, with its source as the box’s description, and keeps every name', async () => {
    renderPage()
    await waitFor(() => expect(amount('Example Checking')).toBe('1234.56'))
    expect(screen.getByRole('textbox', { name: 'Example Checking', description: 'Read from Example Bank on Aug 1' })).toBeTruthy()
    expect(screen.getByRole('textbox', {
      name: 'Example Plan pre-tax component', description: 'Estimated from the Example Plan total read Aug 2',
    })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Example Loan', description: 'Changes by 50.00 each month' })).toBeTruthy()
    const nameCell = (name: string) => box(name).closest('tr')!.querySelector('.entry-account-name') as HTMLElement
    expect(within(nameCell('Example Checking')).getByText('Read Aug 1')).toBeTruthy()
    expect(within(nameCell('Example Plan Roth component')).getByText('Estimated')).toBeTruthy()
    expect(within(nameCell('Example Loan')).getByText('By rule')).toBeTruthy()
    // A carried row expected to be read shows why it was not, in the mark's place.
    expect(within(nameCell('Example Savings')).getByText('No reading yet from Example Brokerage')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Example Savings', description: 'No reading yet from Example Brokerage' })).toBeTruthy()
  })

  it('says a read row’s note beside its mark: it is about the figure in the box', async () => {
    const said = 'Example Bank holds fewer shares than your unsold ESPP lots; check the lots on the ESPP page and mark any you sold'
    vi.mocked(getMonthProposal).mockResolvedValue(proposal({
      rows: ROWS.map((entry) => (entry.account_id === 1 ? { ...entry, note: said } : entry)),
    }))
    renderPage()
    await waitFor(() => expect(amount('Example Checking')).toBe('1234.56'))
    const cell = box('Example Checking').closest('tr')!.querySelector('.entry-account-name') as HTMLElement
    expect(within(cell).getByText('Read Aug 1')).toBeTruthy()
    expect(within(cell).getByText(said).className).toBe('entry-source-note')
    // The box is described by both, the mark in full and then the note.
    expect(screen.getByRole('textbox', {
      name: 'Example Checking', description: `Read from Example Bank on Aug 1. ${said}`,
    })).toBeTruthy()
    // Typed over, the figure is the reader's: the mark goes and the note stands alone.
    fireEvent.change(box('Example Checking'), { target: { value: '1300' } })
    expect(within(cell).queryByText('Read Aug 1')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Example Checking', description: said })).toBeTruthy()
  })

  it('takes a mark away the moment the amount changes, and gives it back for the same amount', async () => {
    renderPage()
    await waitFor(() => expect(amount('Example Checking')).toBe('1234.56'))
    const cell = box('Example Checking').closest('tr')!.querySelector('.entry-account-name') as HTMLElement
    fireEvent.change(box('Example Checking'), { target: { value: '1234.57' } })
    expect(within(cell).queryByText('Read Aug 1')).toBeNull()
    expect(box('Example Checking').getAttribute('aria-describedby')).toBeNull()
    fireEvent.change(box('Example Checking'), { target: { value: '$1,234.560' } })
    expect(within(cell).getByText('Read Aug 1')).toBeTruthy()
  })
})

describe('the summary line and Use the readings (spec §12.3)', () => {
  it('counts the sources above the table', async () => {
    renderPage()
    expect(await screen.findByText('1 read from your accounts, 2 estimated, 1 by rule, 1 carried from Jul 1.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Use the readings' })).toBeNull()
  })

  it('says nothing about sources over a stored month the reader typed: its figures were neither read nor carried', async () => {
    withAugustStored(JULY)
    renderPage()
    // The proposal has landed: the carried row's note is on screen.
    await screen.findAllByText('No reading yet from Example Brokerage')
    expect(card().querySelector('.entry-sources')).toBeNull()
    expect(screen.queryByText(/read from your accounts/)).toBeNull()
  })

  it('counts the sources over a stored month the job recorded', async () => {
    withAugustStored(JULY)
    vi.mocked(getMonthProposal).mockResolvedValue(proposal({ recorded_automatically: true }))
    renderPage()
    expect(await screen.findByText('1 read from your accounts, 2 estimated, 1 by rule, 1 carried from Jul 1.')).toBeTruthy()
  })

  it('offers the newer readings on a month that has a snapshot, and fills them as typing would, saving nothing', async () => {
    withAugustStored([
      { account_id: 1, balance: '1200.00' },
      { account_id: 2, balance: '2000.00' },
      { account_id: 4, balance: '650.00' },
      { account_id: 5, balance: '400.00' },
      { account_id: 6, balance: '-4950.00' },
    ])
    vi.mocked(getMonthProposal).mockResolvedValue(proposal({
      rows: ROWS.map((r) => ({ ...r, stored: { 1: '1200.00', 2: '2000.00', 4: '650.00', 5: '400.00', 6: '-4950.00' }[r.account_id] ?? null })),
      summary: { synced: 1, estimated: 2, rule: 1, carried: 1, none: 0, differs: 2 },
    }))
    renderPage()
    expect(await screen.findByText('2 accounts have a newer reading than what is entered.')).toBeTruthy()
    expect(amount('Example Checking')).toBe('1200.00')
    expect(sessionStorage.getItem(DRAFT)).toBeNull()
    const use = screen.getByRole('button', { name: 'Use the readings' })
    use.focus()
    expect(document.activeElement).toBe(use)
    fireEvent.click(use)
    expect(amount('Example Checking')).toBe('1234.56')
    expect(amount('Example Plan Roth component')).toBe('420.00')
    // The derived parent and its Δ move with the fill, exactly as for typing.
    const parentRow = screen.getByText('Example Plan').closest('tr') as HTMLElement
    expect(within(parentRow).getAllByRole('cell')[2].textContent).toBe('$1,070.00')
    // A draft, not a save.
    expect(monthReviewApi.saveMonthReview).not.toHaveBeenCalled()
    expect(JSON.parse(sessionStorage.getItem(DRAFT)!).balances).toMatchObject({ 1: '1234.56', 5: '420.00' })
    expect(screen.queryByText(/newer reading/)).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Example Checking', description: 'Read from Example Bank on Aug 1' })).toBeTruthy()
  })

  it('offers nothing for a rule, and nothing on a closed month', async () => {
    const stored = { 1: '1200.00', 2: '2000.00', 4: '650.00', 5: '420.00', 6: '-4900.00' } as Record<number, string>
    withAugustStored(Object.entries(stored).map(([id, balance]) => ({ account_id: Number(id), balance })))
    // Only the loan's rule differs from what is stored: a rule is not a reading.
    vi.mocked(getMonthProposal).mockResolvedValue(proposal({
      rows: ROWS.map((r) => ({ ...r, stored: r.account_id === 1 ? '1234.56' : stored[r.account_id] ?? null })),
      summary: { synced: 1, estimated: 2, rule: 1, carried: 1, none: 0, differs: 1 },
    }))
    const first = renderPage()
    await screen.findAllByText('No reading yet from Example Brokerage')
    expect(screen.queryByText(/newer reading/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Use the readings' })).toBeNull()
    first.unmount()

    // A closed month with a reading that differs, and the job's record: its figures were confirmed.
    clearSnapshots()
    vi.mocked(monthReviewApi.fetchMonthReview).mockImplementation(async month => ({ ...reviewFixture(month), state: 'closed' }))
    vi.mocked(getMonthProposal).mockResolvedValue(proposal({
      recorded_automatically: true,
      rows: ROWS.map((r) => ({ ...r, stored: stored[r.account_id] ?? null })),
      summary: { synced: 1, estimated: 2, rule: 1, carried: 1, none: 0, differs: 2 },
    }))
    renderPage()
    await screen.findByText(/read from your accounts/)
    await waitFor(() => expect(monthReviewApi.fetchMonthReview).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByText(/newer reading/)).toBeNull())
    expect(screen.queryByRole('button', { name: 'Use the readings' })).toBeNull()
    expect(screen.queryByText(/Recorded automatically/)).toBeNull()
  })

  it('says once that the job recorded the month', async () => {
    withAugustStored(JULY)
    vi.mocked(getMonthProposal).mockResolvedValue(proposal({ recorded_automatically: true }))
    const page = renderPage()
    expect(await screen.findByText(
      'Recorded automatically on Aug 2. It counts as reviewed only once you choose Save and close August on the Review step.',
    )).toBeTruthy()
    page.unmount()
    // The control it names is the Review step's own, by that name.
    renderPage('/update?month=2026-08-01&step=review')
    expect(await screen.findByRole('button', { name: 'Save and close August' })).toBeTruthy()
  })

  it('never says so for a month that has no snapshot', async () => {
    vi.mocked(getMonthProposal).mockResolvedValue(proposal({ recorded_automatically: true }))
    renderPage()
    await screen.findByText(/read from your accounts/)
    expect(screen.queryByText(/Recorded automatically/)).toBeNull()
  })
})
