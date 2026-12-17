import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './client'
import {
  deleteSpendingRule,
  fetchSpendingCompare,
  fetchSpendingFeed,
  putCategoryMap,
  putSpendingAccount,
  saveSpendingRule,
} from './spendingFeed'

// The Spending card's routes (spending-from-transactions spec §9.1–§9.3, §9.6), key for key: the
// backend is written against the same sentences, so a renamed key here is a broken card there.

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

describe('the spending feed client', () => {
  it('reads the card in one request', async () => {
    const answer = { active: false, accounts: [], feeds: [], category_map: [], rules: [], counts: { transactions: 0, unplaced: 0, unplaced_months: [] } }
    const spy = stubFetch(200, answer)
    expect(await fetchSpendingFeed()).toEqual(answer)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/spending', method: 'GET', body: undefined })
  })

  it('switches an account on, off, and back to its type’s default', async () => {
    let spy = stubFetch(200, { connection_account_id: 7, counts: false })
    await putSpendingAccount(7, false)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/spending/accounts/7', method: 'PUT', body: { counts: false } })
    spy = stubFetch(200, {})
    await putSpendingAccount(7, true)
    expect(call(spy).body).toEqual({ counts: true })
    spy = stubFetch(200, {})
    await putSpendingAccount(7, null)
    // null is sent, not dropped: it is the way back to the default.
    expect(call(spy).body).toEqual({ counts: null })
  })

  it('sets a category list row by its code, escaped, with the target and the category', async () => {
    let spy = stubFetch(200, { pfc: 'FOOD_AND_DRINK_GROCERIES' })
    await putCategoryMap('FOOD_AND_DRINK_GROCERIES', { target: 'category', category_id: 4 })
    expect(call(spy)).toEqual({
      url: '/api/v1/connections/spending/category-map/FOOD_AND_DRINK_GROCERIES',
      method: 'PUT',
      body: { target: 'category', category_id: 4 },
    })
    spy = stubFetch(200, {})
    await putCategoryMap('ODD/CODE', { target: null, category_id: null })
    expect(call(spy).url).toBe('/api/v1/connections/spending/category-map/ODD%2FCODE')
    expect(call(spy).body).toEqual({ target: null, category_id: null })
  })

  it('creates a rule and deletes one', async () => {
    let spy = stubFetch(201, { id: 3 })
    await saveSpendingRule({
      match: 'merchant', pattern: 'example market', label: 'Example Market', target: 'category', category_id: 4, person_id: null,
    })
    expect(call(spy)).toEqual({
      url: '/api/v1/connections/spending/rules',
      method: 'POST',
      body: { match: 'merchant', pattern: 'example market', label: 'Example Market', target: 'category', category_id: 4, person_id: null },
    })
    spy = stubFetch(204)
    await deleteSpendingRule(3)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/spending/rules/3', method: 'DELETE', body: undefined })
  })

  it('reads the comparison for six months unless told otherwise', async () => {
    let spy = stubFetch(200, { months: [] })
    expect(await fetchSpendingCompare()).toEqual({ months: [] })
    expect(call(spy)).toEqual({ url: '/api/v1/connections/spending/compare?months=6', method: 'GET', body: undefined })
    spy = stubFetch(200, { months: [] })
    await fetchSpendingCompare(12)
    expect(call(spy).url).toBe('/api/v1/connections/spending/compare?months=12')
  })

  it('carries a refusal’s code and sentence', async () => {
    stubFetch(422, { detail: { code: 'category_unknown', message: 'That category no longer exists.' } })
    const err = await putCategoryMap('FOOD_AND_DRINK_GROCERIES', { target: 'category', category_id: 99 }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).code).toBe('category_unknown')
    expect((err as ApiError).message).toBe('That category no longer exists.')
  })
})
