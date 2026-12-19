import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './client'
import { getSnapshot, setSnapshot } from './snapshotCache'
import {
  createPlaidLinkToken,
  deleteAccountRule,
  deletePortfolioLink,
  previewPortfolioLink,
  putPortfolioLink,
  type PortfolioLinkIn,
  exchangePlaidToken,
  fetchAccountHoldings,
  fetchConnections,
  patchConnection,
  putAccountMapping,
  putAccountRule,
  putConnectionSettings,
  reconcileSnaptrade,
  refreshConnection,
  removeConnection,
  snaptradePortal,
  syncConnections,
} from './connections'

// Every route of the account connections contract (2026-12-17 spec §10), key for key: the backend
// is written against the same sentences, so a renamed key here is a broken card there.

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

describe('the account connections client', () => {
  it('reads the overview', async () => {
    const spy = stubFetch(200, { connections: [] })
    await fetchConnections()
    expect(call(spy)).toEqual({ url: '/api/v1/connections', method: 'GET', body: undefined })
  })

  it('asks for a link token in each mode', async () => {
    let spy = stubFetch(200, { link_token: 'link-test', expiration: '2027-01-01T00:00:00+00:00' })
    expect(await createPlaidLinkToken({ mode: 'bank' })).toEqual({
      link_token: 'link-test',
      expiration: '2027-01-01T00:00:00+00:00',
    })
    expect(call(spy)).toEqual({ url: '/api/v1/connections/plaid/link-token', method: 'POST', body: { mode: 'bank' } })
    spy = stubFetch(200, {})
    await createPlaidLinkToken({ mode: 'update', connection_id: 3 })
    expect(call(spy).body).toEqual({ mode: 'update', connection_id: 3 })
  })

  it('posts the public token with the institution, whose login it is and the duplicate answer', async () => {
    const spy = stubFetch(201, { id: 1 })
    await exchangePlaidToken({
      public_token: 'public-test',
      institution_id: 'ins_1',
      institution_name: 'Example Bank',
      person_id: null,
      confirm_duplicate: true,
    })
    expect(call(spy)).toEqual({
      url: '/api/v1/connections/plaid/exchange',
      method: 'POST',
      body: {
        public_token: 'public-test',
        institution_id: 'ins_1',
        institution_name: 'Example Bank',
        person_id: null,
        confirm_duplicate: true,
      },
    })
  })

  it('hands a duplicate institution back as a coded refusal', async () => {
    stubFetch(409, {
      detail: { code: 'duplicate_institution', message: 'You already have a login at Example Bank.', connection_id: 2 },
    })
    const error = (await exchangePlaidToken({
      public_token: 'public-test',
      institution_id: null,
      institution_name: null,
      person_id: null,
      confirm_duplicate: false,
    }).catch((e: unknown) => e)) as ApiError
    expect(error).toBeInstanceOf(ApiError)
    expect(error.code).toBe('duplicate_institution')
    expect(error.info.connection_id).toBe(2)
  })

  it('asks for the SnapTrade portal, with and without a login to reconnect', async () => {
    let spy = stubFetch(200, { redirect_uri: 'https://example.test/portal' })
    expect(await snaptradePortal({ return_url: 'http://localhost/settings' })).toEqual({
      redirect_uri: 'https://example.test/portal',
    })
    expect(call(spy)).toEqual({
      url: '/api/v1/connections/snaptrade/portal',
      method: 'POST',
      body: { return_url: 'http://localhost/settings' },
    })
    spy = stubFetch(200, {})
    await snaptradePortal({ return_url: 'http://localhost/settings', connection_id: 5 })
    expect(call(spy).body).toEqual({ return_url: 'http://localhost/settings', connection_id: 5 })
  })

  it('reconciles SnapTrade, refreshes, re-owns and removes a login', async () => {
    let spy = stubFetch(200, { added: 1, already_linked: null, connections: [] })
    expect(await reconcileSnaptrade()).toEqual({ added: 1, already_linked: null, connections: [] })
    expect(call(spy)).toEqual({ url: '/api/v1/connections/snaptrade/reconcile', method: 'POST', body: undefined })
    // Back from the portal: the connection it named goes with the ask, and only then.
    spy = stubFetch(200, { added: 0, already_linked: 4, connections: [] })
    expect(await reconcileSnaptrade('conn-1')).toEqual({ added: 0, already_linked: 4, connections: [] })
    expect(call(spy)).toEqual({ url: '/api/v1/connections/snaptrade/reconcile', method: 'POST', body: { connection_id: 'conn-1' } })
    spy = stubFetch(200, { added: 0, already_linked: null, connections: [] })
    await reconcileSnaptrade(null)
    expect(call(spy).body).toBeUndefined()

    spy = stubFetch(200, { id: 4 })
    await refreshConnection(4)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/4/refresh', method: 'POST', body: undefined })

    spy = stubFetch(200, { id: 4 })
    await patchConnection(4, { person_id: null })
    expect(call(spy)).toEqual({ url: '/api/v1/connections/4', method: 'PATCH', body: { person_id: null } })

    spy = stubFetch(204)
    await removeConnection(4)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/4', method: 'DELETE', body: undefined })
  })

  it('runs a read and saves the recording switch', async () => {
    let spy = stubFetch(200, { ok: true })
    await syncConnections()
    expect(call(spy)).toEqual({ url: '/api/v1/connections/sync', method: 'POST', body: undefined })

    spy = stubFetch(200, { auto_record: false, auto_record_spending: true })
    expect(await putConnectionSettings({ auto_record: false })).toEqual({ auto_record: false, auto_record_spending: true })
    expect(call(spy)).toEqual({ url: '/api/v1/connections/settings', method: 'PUT', body: { auto_record: false } })
  })

  it('saves the spending switch alone: the balances switch is left out of the body, not sent as it was', async () => {
    const spy = stubFetch(200, { auto_record: true, auto_record_spending: false })
    expect(await putConnectionSettings({ auto_record_spending: false })).toEqual({
      auto_record: true,
      auto_record_spending: false,
    })
    expect(call(spy)).toEqual({ url: '/api/v1/connections/settings', method: 'PUT', body: { auto_record_spending: false } })
  })

  it('puts each mapping mode exactly as written', async () => {
    const bodies = [
      { mode: 'direct', account_id: 12 },
      { mode: 'direct', account_id: 12, invert_sign: true },
      {
        mode: 'split',
        invert_sign: false,
        members: [
          { account_id: 33, kind: 'pre_tax' },
          { account_id: 34, kind: 'employer_match' },
        ],
      },
      {
        mode: 'split',
        invert_sign: false,
        members: [
          { account_id: 21, kind: 'espp' },
          { account_id: 22, kind: 'rest' },
        ],
      },
      {
        mode: 'split',
        invert_sign: false,
        members: [
          { account_id: 27, kind: 'holding' },
          { account_id: 53, kind: 'rest' },
        ],
        holding_symbol: 'ACME',
        holding_less_loan: true,
      },
      { mode: 'ignored' },
      { mode: 'unmapped' },
    ] as const
    for (const body of bodies) {
      const spy = stubFetch(200, { id: 7 })
      await putAccountMapping(7, body)
      expect(call(spy)).toEqual({ url: '/api/v1/connections/accounts/7/mapping', method: 'PUT', body })
      vi.unstubAllGlobals()
    }
  })

  it('reads an account’s holdings, divided by the server, with the client’s own timeout', async () => {
    const answer = {
      read_on: '2027-01-02',
      loan: '325.12',
      holdings: [{
        symbol: 'ACME', name: 'Acme Treasury Fund', units: '120.5', price: '100.43',
        value: '12101.82', rest: '38000.00', value_less_loan: '11776.70', rest_less_loan: '38325.12',
      }],
      unvalued: ['XMPL'],
    }
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const spy = stubFetch(200, answer)
    expect(await fetchAccountHoldings(11)).toEqual(answer)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/accounts/11/holdings', method: 'GET', body: undefined })
    // A read of what is stored, not of a provider: the client's 15 s.
    expect(timeout).not.toHaveBeenCalledWith(120_000)
    timeout.mockRestore()
  })

  it('hands an unknown account’s holdings back as the server’s refusal', async () => {
    stubFetch(404, { detail: 'No such external account.' })
    const error = (await fetchAccountHoldings(99).catch((e: unknown) => e)) as ApiError
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(404)
    expect(error.message).toBe('No such external account.')
  })

  it('gives the five calls that wait on a provider two minutes, not the client’s 15 s', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const slow: Array<[string, () => Promise<unknown>]> = [
      ['exchange', () => exchangePlaidToken({
        public_token: 'public-test', institution_id: null, institution_name: null, person_id: null, confirm_duplicate: false,
      })],
      ['reconcile', () => reconcileSnaptrade()],
      ['refresh', () => refreshConnection(4)],
      ['remove', () => removeConnection(4)],
      ['sync', () => syncConnections()],
    ]
    for (const [what, run] of slow) {
      timeout.mockClear()
      const spy = stubFetch(200, {})
      await run()
      expect(timeout, what).toHaveBeenCalledWith(120_000)
      const init = spy.mock.calls[0][1] as RequestInit
      expect(init.signal, what).toBe(timeout.mock.results[0].value)
      vi.unstubAllGlobals()
    }
    timeout.mockRestore()
  })

  // Portfolio positions spec §7.1–§7.4: the link's preview, save and removal, key for key.
  it('previews a link without dropping a cached page, and saves and removes it', async () => {
    const body: PortfolioLinkIn = {
      account: 'Example Taxable',
      rest_account: null,
      award_cost: 'close',
      positions: [{ part: 'all', symbol: 'PLN1', shown_as: 'ACMX', left_off: false, cost: '1500.00' }],
      keep: [{ account: 'Example Taxable', security_id: 12 }],
    }
    setSnapshot('portfolio:all', 1)
    let spy = stubFetch(200, { ready: true })
    await previewPortfolioLink(9, body)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/accounts/9/portfolio/preview', method: 'POST', body })
    // The preview writes nothing: every page keeps its instant paint.
    expect(getSnapshot('portfolio:all')).toBe(1)

    spy = stubFetch(200, { id: 9 })
    await putPortfolioLink(9, body)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/accounts/9/portfolio', method: 'PUT', body })

    spy = stubFetch(200, { id: 9 })
    await deletePortfolioLink(9, 'restore')
    expect(call(spy)).toEqual({ url: '/api/v1/connections/accounts/9/portfolio?rows=restore', method: 'DELETE', body: undefined })
    spy = stubFetch(200, { id: 9 })
    await deletePortfolioLink(9, 'keep')
    expect(call(spy).url).toBe('/api/v1/connections/accounts/9/portfolio?rows=keep')
  })

  it('hands a refused preview back as the server’s sentence', async () => {
    stubFetch(422, { detail: 'Example Taxable is kept by another brokerage account.' })
    const error = (await previewPortfolioLink(9, { account: 'Example Taxable' }).catch((e: unknown) => e)) as ApiError
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(422)
    expect(error.message).toBe('Example Taxable is kept by another brokerage account.')
  })

  it('puts and deletes a rule', async () => {
    let spy = stubFetch(200, { account_id: 40, kind: 'carry_forward', amount: null })
    await putAccountRule(40, { kind: 'carry_forward' })
    expect(call(spy)).toEqual({ url: '/api/v1/connections/rules/40', method: 'PUT', body: { kind: 'carry_forward' } })

    spy = stubFetch(200, { account_id: 40, kind: 'monthly_step', amount: '-50.00' })
    await putAccountRule(40, { kind: 'monthly_step', amount: '-50.00' })
    expect(call(spy).body).toEqual({ kind: 'monthly_step', amount: '-50.00' })

    spy = stubFetch(204)
    await deleteAccountRule(40)
    expect(call(spy)).toEqual({ url: '/api/v1/connections/rules/40', method: 'DELETE', body: undefined })
  })
})
