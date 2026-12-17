import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addBankTransaction,
  editBankTransaction,
  fetchBankTransactions,
  placeBankTransaction,
  removeBankTransaction,
} from './bankTransactions'

// The transactions routes of the spending-from-transactions contract (2026-12-17 spec §9.4), key for
// key: the backend is written against the same sentences, so a renamed key here is a broken list there.

function stubFetch(status = 200, body: unknown = {}) {
  const spy = vi.fn().mockResolvedValue({
    ok: status < 400,
    status,
    statusText: '',
    json: async () => body,
  })
  vi.stubGlobal('fetch', spy)
  return spy
}

function call(spy: ReturnType<typeof stubFetch>) {
  const [url, init] = spy.mock.calls[0] as [string, RequestInit]
  return { url, method: init.method ?? 'GET', body: init.body === undefined ? undefined : JSON.parse(String(init.body)) }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

const PAGE = {
  month: '2026-11-01',
  first_month: '2026-01-01',
  last_month: '2026-12-01',
  total: 0,
  counts: { all: 0, unplaced: 0, not_counted: 0, counted: 0 },
  items: [],
}

describe('the bank transactions client', () => {
  it('asks for the newest month with nothing in the query when nothing is given', async () => {
    const spy = stubFetch(200, PAGE)
    expect(await fetchBankTransactions()).toEqual(PAGE)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/transactions', method: 'GET', body: undefined })
  })

  it('carries every filter it is given', async () => {
    const spy = stubFetch(200, PAGE)
    await fetchBankTransactions({
      month: '2026-11-01',
      state: 'unplaced',
      categoryId: 4,
      takeHome: true,
      connectionAccountId: 7,
      q: ' example market ',
      limit: 200,
      offset: 400,
    })
    const url = new URL(call(spy).url, 'http://localhost')
    expect(url.pathname).toBe('/api/v1/connections/transactions')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      month: '2026-11-01',
      state: 'unplaced',
      category_id: '4',
      take_home: 'true',
      connection_account_id: '7',
      q: 'example market',
      limit: '200',
      offset: '400',
    })
  })

  it('leaves the defaults out: All, no take-home filter, a blank search, the first page', async () => {
    const spy = stubFetch(200, PAGE)
    await fetchBankTransactions({ month: '2026-11-01', state: 'all', takeHome: false, q: '   ', offset: 0 })
    expect(call(spy).url).toBe('/api/v1/connections/transactions?month=2026-11-01')
  })

  it('keeps a category id of zero rather than dropping it as falsy', async () => {
    const spy = stubFetch(200, PAGE)
    await fetchBankTransactions({ month: '2026-11-01', categoryId: 0 })
    expect(call(spy).url).toBe('/api/v1/connections/transactions?month=2026-11-01&category_id=0')
  })

  it('places a transaction, remembered or not, and clears a choice with a null target', async () => {
    let spy = stubFetch(200, { transaction: { id: 9001 }, also_placed: 6 })
    expect(
      await placeBankTransaction(9001, { target: 'category', category_id: 4, person_id: null, remember: true }),
    ).toEqual({ transaction: { id: 9001 }, also_placed: 6 })
    expect(call(spy)).toEqual({
      url: '/api/v1/connections/transactions/9001',
      method: 'PATCH',
      body: { target: 'category', category_id: 4, person_id: null, remember: true },
    })
    spy = stubFetch(200, { transaction: { id: 9001 }, also_placed: 0 })
    await placeBankTransaction(9001, { target: null, category_id: null, person_id: null, remember: false })
    expect(call(spy).body).toEqual({ target: null, category_id: null, person_id: null, remember: false })
  })

  it('adds, edits and removes a transaction added by hand', async () => {
    const body = {
      spent_on: '2026-11-12',
      description: 'Cash at the market',
      amount: '25.00',
      target: 'category' as const,
      category_id: 4,
      person_id: null,
    }
    let spy = stubFetch(201, { id: 77 })
    expect(await addBankTransaction(body)).toEqual({ id: 77 })
    expect(call(spy)).toEqual({ url: '/api/v1/connections/transactions', method: 'POST', body })
    spy = stubFetch(200, { id: 77 })
    await editBankTransaction(77, { ...body, amount: '-5.00' })
    expect(call(spy)).toEqual({
      url: '/api/v1/connections/transactions/77',
      method: 'PUT',
      body: { ...body, amount: '-5.00' },
    })
    spy = vi.fn().mockResolvedValue({ ok: true, status: 204, statusText: '', json: async () => ({}) })
    vi.stubGlobal('fetch', spy)
    expect(await removeBankTransaction(77)).toBeUndefined()
    expect(call(spy)).toEqual({ url: '/api/v1/connections/transactions/77', method: 'DELETE', body: undefined })
  })

  it('hands a coded refusal back with its code', async () => {
    stubFetch(409, { detail: { code: 'not_placeable', message: 'Its account is not counted.' } })
    await expect(
      placeBankTransaction(5, { target: 'not_counted', category_id: null, person_id: null, remember: false }),
    ).rejects.toMatchObject({ status: 409, code: 'not_placeable', message: 'Its account is not counted.' })
  })
})
