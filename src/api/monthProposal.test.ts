import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from './client'
import { getMonthProposal, type MonthProposal } from './monthProposal'

// fetch is the seam (client.test.ts's arrangement): the client is a path mapper over api().
const fetchMock = vi.fn()

const proposal: MonthProposal = {
  month: '2027-01-01',
  active: true,
  recorded_automatically: false,
  window_end: '2027-01-10',
  rows: [
    { account_id: 12, source: 'synced', value: '1500.25', reading_date: '2027-01-01',
      label: 'Example Bank', note: null, stored: null },
  ],
  summary: { synced: 1, estimated: 0, rule: 0, carried: 0, none: 0, differs: 0 },
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('GETs the month proposal for a 1st (account connections spec §10.4)', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(proposal), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  }))
  await expect(getMonthProposal('2027-01-01')).resolves.toEqual(proposal)
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
  expect(url).toBe('/api/v1/connections/months/2027-01-01')
  expect(init.method).toBeUndefined()
})

it('fails as an ApiError when the server has no such route (an older backend)', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ detail: 'Not Found' }), {
    status: 404, headers: { 'Content-Type': 'application/json' },
  }))
  await expect(getMonthProposal('2027-01-01')).rejects.toBeInstanceOf(ApiError)
})
