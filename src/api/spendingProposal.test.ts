import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from './client'
import { getSpendingProposal, type SpendingProposal } from './spendingProposal'

// fetch is the seam (client.test.ts's arrangement): the client is a path mapper over api().
const fetchMock = vi.fn()

const proposal: SpendingProposal = {
  month: '2026-11-01',
  active: true,
  recorded_automatically: true,
  recorded_on: '2026-12-05',
  ready_on: '2026-12-05',
  lines: [{ category_id: 4, value: '612.40', count: 31, stored: '612.40' }],
  take_home: {
    value: '8400.00', count: 4,
    by_person: [{ person_id: 1, value: '5200.00' }, { person_id: 2, value: '3200.00' }],
    unassigned_value: '0.00', unassigned_count: 0,
    stored: '8400.00', stored_by_person: [{ person_id: 1, value: '5200.00' }],
  },
  summary: { transactions: 143, accounts: 6, unplaced: 4, unplaced_value: '210.55', not_counted: 21, differs: 0 },
  waiting: [],
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('GETs a month’s spending proposal for a 1st (spending from transactions spec §9.5)', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(proposal), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  }))
  await expect(getSpendingProposal('2026-11-01')).resolves.toEqual(proposal)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
  expect(url).toBe('/api/v1/connections/months/2026-11-01/spending')
  expect(init.method).toBeUndefined()
  expect(init.body).toBeUndefined()
})

it('fails as an ApiError when the server has no such route (an older backend)', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ detail: 'Not Found' }), {
    status: 404, headers: { 'Content-Type': 'application/json' },
  }))
  await expect(getSpendingProposal('2026-11-01')).rejects.toBeInstanceOf(ApiError)
})

it('fails as an ApiError for a day that is not a 1st', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ detail: 'month must be the first of a month' }), {
    status: 422, headers: { 'Content-Type': 'application/json' },
  }))
  await expect(getSpendingProposal('2026-11-02')).rejects.toMatchObject({ status: 422 })
})
