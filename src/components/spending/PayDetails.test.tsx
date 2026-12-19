import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { ApiError } from '../../api/client'
import { fetchBankTransactions } from '../../api/bankTransactions'
import { fetchHousehold } from '../../api/household'
import { fetchMonthReview, saveMonthReview, type MonthReview } from '../../api/monthReview'
import { fetchSpendingMonth } from '../../api/spending'
import { getSpendingProposal, type SpendingProposal } from '../../api/spendingProposal'
import { resetServerTodayForTests, setServerToday } from '../../utils/productToday'
import { CATEGORIES, PEOPLE, page, payDeposit } from '../banktransactions/fixtures.testing'
import { readDraft, writeDraft } from '../monthly/drafts'
import PayDetails from './PayDetails'

vi.mock('../../api/bankTransactions')
vi.mock('../../api/household')
vi.mock('../../api/monthReview')
vi.mock('../../api/spending')
vi.mock('../../api/spendingProposal')

const month = '2026-11-01'
const refresh = vi.fn()
const revision = 'f'.repeat(64)
const reviewed = { balances: true, spending: false, take_home: true }
const review: MonthReview = {
  month, input_revision: revision, state: 'ready_to_review', reviewed,
  coverage: { balances: true, spending: true, take_home: true, spending_nonzero: true, missing_account_ids: [], missing_category_ids: [] },
  can_close: true, blockers: [], eligible_spending: false, eligible_savings: false, legacy_eligible: false,
  closed_at: null, closed_by: null, source_link: '',
}
const proposal: SpendingProposal = {
  month, active: true, recorded_automatically: true, ready_on: '2026-12-05', recorded_on: '2026-12-05', lines: [], waiting: [],
  summary: { transactions: 4, accounts: 1, unplaced: 0, unplaced_value: '0.00', not_counted: 0, differs: 0 },
  take_home: {
    value: '5600.00', count: 2, by_person: [{ person_id: 1, value: '2600.00' }, { person_id: 2, value: '3000.00' }],
    unassigned_count: 0, unassigned_value: '0.00', stored: '5600.00', stored_by_person: [],
  },
}
const spending = {
  month, exists: true, net_pay: '5600.00', net_pay_by_person: { 1: '2600.00', 2: '3000.00' },
  amounts: [{ category_id: 5, amount: '50.00' }], budgets: [],
}
const draw = () => render(<MemoryRouter><PayDetails month={month} categories={CATEGORIES} onSaved={refresh} /></MemoryRouter>)
const edit = async () => fireEvent.click(await screen.findByRole('button', { name: 'Override November pay' }))
const stage = async () => {
  await edit()
  fireEvent.change(screen.getByLabelText('Alex take-home'), { target: { value: '2777.11' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply to draft' }))
}
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save November pay' }))

beforeEach(() => {
  setServerToday('2026-12-19')
  vi.mocked(fetchMonthReview).mockResolvedValue(review)
  vi.mocked(fetchHousehold).mockResolvedValue({ people: PEOPLE, marriage_date: null })
  vi.mocked(fetchSpendingMonth).mockResolvedValue(spending)
  vi.mocked(getSpendingProposal).mockResolvedValue(proposal)
  vi.mocked(fetchBankTransactions).mockResolvedValue(page([payDeposit(), payDeposit({
    merchant: 'Another payroll', amount: '-3000.00', placement: { ...payDeposit().placement, person_id: 2 },
  })]))
})

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  resetServerTodayForTests()
  vi.resetAllMocks()
})

it('keeps a draft between visits, sends only this month’s pay and retries the same save after a lost reply', async () => {
  vi.mocked(saveMonthReview).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    month, balances: null, batch_id: null, review,
    spending: { month, created: 0, updated: 0, unchanged: 0, net_pay_set: true, net_pay_cleared: false, skipped_blank: 0, batch_id: null },
  })
  const first = draw()
  await screen.findByText('Recorded from deposits')
  expect(fetchBankTransactions).toHaveBeenCalledWith(expect.objectContaining({ month, takeHome: true }))
  await stage()
  expect(saveMonthReview).not.toHaveBeenCalled()
  expect(readDraft('flows', month)).toMatchObject({ netPay: '5777.11', netPayByPerson: { 1: '2777.11', 2: '3000.00' } })
  first.unmount()
  draw()
  await screen.findByText('Pay draft')
  save()
  await screen.findByRole('alert')
  expect(saveMonthReview).toHaveBeenCalledWith(month, {
    request_id: expect.any(String), expected_revision: revision, close: false, reviewed: { ...reviewed, take_home: false },
    spending: { amounts: [], net_pay: '5777.11', net_pay_by_person: { 1: '2777.11', 2: '3000.00' } },
  })
  save()
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
  expect(vi.mocked(saveMonthReview).mock.calls[0]).toEqual(vi.mocked(saveMonthReview).mock.calls[1])
  expect(readDraft('flows', month)).toBeNull()
})

it('does not adopt an incomplete deposit allocation or save a missing household member', async () => {
  vi.mocked(getSpendingProposal).mockResolvedValue({ ...proposal, take_home: { ...proposal.take_home, unassigned_count: 1 } })
  draw()
  await edit()
  expect(screen.queryByText(/from deposits/)).toBeNull()
  fireEvent.change(screen.getByLabelText('Sam take-home'), { target: { value: '' } })
  expect((screen.getByRole('button', { name: 'Apply to draft' }) as HTMLButtonElement).disabled).toBe(true)
  expect(saveMonthReview).not.toHaveBeenCalled()
})

it('blocks a second write after a revision conflict and preserves the draft', async () => {
  vi.mocked(saveMonthReview).mockRejectedValueOnce(new ApiError('stale', 409))
  draw()
  await stage()
  save()
  await screen.findByRole('alert')
  save()
  expect(saveMonthReview).toHaveBeenCalledTimes(1)
  expect(readDraft('flows', month)).toMatchObject({ netPay: '5777.11' })
})

it('preserves a spending draft from the wizard and routes it back for comparison', async () => {
  const draft = { amounts: { 4: '90' }, netPay: '100.00' }
  writeDraft('flows', month, draft)
  draw()
  await screen.findByText('Draft in Monthly update')
  expect(screen.queryByRole('button', { name: /Override/ })).toBeNull()
  expect(screen.getByRole('link', { name: 'Open monthly update' }).getAttribute('href')).toBe('/update?month=2026-11-01&step=spending')
  expect(readDraft('flows', month)).toEqual(draft)
})

it('keeps closed months read-only on the overview', async () => {
  vi.mocked(fetchMonthReview).mockResolvedValue({ ...review, state: 'closed' })
  draw()
  await screen.findByText('Closed')
  expect(screen.queryByRole('button', { name: /Override/ })).toBeNull()
  expect(saveMonthReview).not.toHaveBeenCalled()
})
