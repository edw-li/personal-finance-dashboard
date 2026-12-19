import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  api,
  ApiError,
  apiDeleteLogged,
  apiLogged,
  apiReadOnly,
  apiWithHeaders,
  describeError,
  describeLoadFailures,
  errorDetail,
  expireSession,
  setAfterResponseHook,
  setToken,
} from './client'
import { clearSnapshots, getSnapshot, setSnapshot } from './snapshotCache'
import { getServerToday, resetServerTodayForTests } from '../utils/productToday'

function mockFetchOk(body: unknown = {}) {
  const spy = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body })
  vi.stubGlobal('fetch', spy)
  return spy
}

function mockFetchFailure(status: number, body: unknown, jsonThrows = false, statusText = 'Boom') {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: false,
      status,
      statusText,
      json: jsonThrows ? () => Promise.reject(new Error('not json')) : async () => body,
    })
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
  // Module state, not per-test state: a hook left installed by a failing test would fire
  // (and its assertions would count) inside every test that ran after it.
  setAfterResponseHook(null)
})

it('joins FastAPI 422 validation arrays into one message', async () => {
  mockFetchFailure(422, { detail: [{ msg: 'field a is bad' }, { msg: 'field b is bad' }] })
  const error = await api('/anything').catch((e: unknown) => e)
  expect(error).toBeInstanceOf(ApiError)
  expect((error as ApiError).status).toBe(422)
  expect((error as ApiError).message).toBe('field a is bad; field b is bad')
})

// A coded refusal (2026-12-17 account connections spec §10): the sentence is the message, and the
// code and the rest of the object ride along so a caller can answer the one it knows.
it('reads a coded detail object into the message, its code and its other keys', async () => {
  mockFetchFailure(409, {
    detail: { code: 'duplicate_institution', message: 'You already have a login there.', connection_id: 4 },
  })
  const error = (await api('/anything').catch((e: unknown) => e)) as ApiError
  expect(error.status).toBe(409)
  expect(error.message).toBe('You already have a login there.')
  expect(error.code).toBe('duplicate_institution')
  expect(error.info).toEqual({ connection_id: 4 })
})

it('leaves code and info unset for a plain string detail', async () => {
  mockFetchFailure(422, { detail: 'Name is required' })
  const error = (await api('/anything').catch((e: unknown) => e)) as ApiError
  expect(error.code).toBeUndefined()
  expect(error.info).toEqual({})
})

it('reads slowapi 429 bodies from the error key', async () => {
  mockFetchFailure(429, { error: 'Rate limit exceeded: 10 per 1 minute' })
  const error = (await api('/anything').catch((e: unknown) => e)) as ApiError
  expect(error.status).toBe(429)
  expect(error.message).toBe('Rate limit exceeded: 10 per 1 minute')
})

it('falls back to statusText on non-JSON error bodies', async () => {
  mockFetchFailure(500, null, true)
  const error = (await api('/anything').catch((e: unknown) => e)) as ApiError
  expect(error.message).toBe('Boom')
})

// HTTP/2 (and HTTP/3) carry no reason phrase, so `res.statusText` is the EMPTY STRING on
// every response the production nginx serves — a non-JSON 502 there used to surface as a
// toast with no words in it at all.
it('names the status when statusText is empty, as it always is over HTTP/2', async () => {
  mockFetchFailure(502, null, true, '')
  const error = (await api('/anything').catch((e: unknown) => e)) as ApiError
  expect(error.message).toBe('HTTP 502')
})

it('maps fetch rejections to ApiError instead of raw TypeError', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
  const error = (await api('/anything').catch((e: unknown) => e)) as ApiError
  expect(error).toBeInstanceOf(ApiError)
  expect(error.status).toBe(0)
  expect(error.message).toBe('Network error — is the server reachable?')
})

it('maps timeout aborts to a timed-out ApiError', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'))
  )
  const error = (await api('/anything').catch((e: unknown) => e)) as ApiError
  expect(error).toBeInstanceOf(ApiError)
  expect(error.status).toBe(0)
  expect(error.message).toBe('Request timed out')
})

it('passes a default timeout signal to fetch but honors a caller signal', async () => {
  const spy = mockFetchOk()
  await api('/x')
  expect(spy.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  const own = new AbortController().signal
  await api('/y', { signal: own })
  expect(spy.mock.calls[1][1].signal).toBe(own)
})

// A FormData body must reach fetch with NO Content-Type: the browser writes
// multipart/form-data plus its own boundary, and a hand-set value omits that boundary,
// so the server sees an unparseable part. Auth must still ride along.
it('omits the JSON content type for FormData bodies', async () => {
  const fetchMock = mockFetchOk()
  setToken('tok') // afterEach's localStorage.clear() unsets it
  await api('/import/xlsx?dry_run=true', { method: 'POST', body: new FormData() })
  const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>
  expect('Content-Type' in headers).toBe(false)
  expect(headers.Authorization).toBe('Bearer tok')
})

it('still sends the JSON content type for plain bodies', async () => {
  const fetchMock = mockFetchOk()
  await api('/settings', { method: 'PUT', body: JSON.stringify({}) })
  const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>
  expect(headers['Content-Type']).toBe('application/json')
})

it('rethrows caller-initiated aborts untouched', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError'))
  )
  const error = (await api('/anything').catch((e: unknown) => e)) as DOMException
  expect(error).toBeInstanceOf(DOMException)
  expect(error.name).toBe('AbortError')
})

describe('api — snapshot invalidation', () => {
  beforeEach(() => clearSnapshots())

  it('a successful POST to an unmapped path wipes the snapshot cache', async () => {
    setSnapshot('overview', { stale: true })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) })
    )
    await api('/things', { method: 'POST', body: JSON.stringify({}) })
    expect(getSnapshot('overview')).toBeUndefined()
  })

  it('a FAILED POST wipes too — a 500 may still have written', async () => {
    setSnapshot('overview', { stale: true })
    mockFetchFailure(500, { detail: 'boom' })
    await expect(api('/things', { method: 'POST' })).rejects.toThrow()
    expect(getSnapshot('overview')).toBeUndefined()
  })

  // Family-scoped invalidation (2026-09-03 shell spec §13). The coarse wipe cost every
  // OTHER page its instant paint on every save — a spending edit cannot move holdings.
  it('a PUT to /spending drops spending, overview and projection but keeps portfolio', async () => {
    setSnapshot('spending', 1)
    setSnapshot('overview', 1)
    setSnapshot('projection:default', 1)
    setSnapshot('shell:coverage', 1)
    setSnapshot('portfolio:all', 1)
    mockFetchOk()
    await api('/spending/months/2026-09-01', { method: 'PUT', body: '{}' })
    expect(getSnapshot('spending')).toBeUndefined()
    expect(getSnapshot('overview')).toBeUndefined()
    expect(getSnapshot('projection:default')).toBeUndefined()
    // The scope ribbon reads month coverage — a saved month changes it.
    expect(getSnapshot('shell:coverage')).toBeUndefined()
    expect(getSnapshot('portfolio:all')).toBe(1)
  })

  // The credit-cards page keeps ONE snapshot that embeds the spending categories, the
  // spending matrix AND /net-worth/accounts, and the matrix's four_pct_rule is computed from
  // the net-worth investable bases — so a saved month moves both pages, not just its own.
  it('a PUT to /net-worth drops spending and credit-cards too, but keeps portfolio', async () => {
    setSnapshot('net-worth:monthly:all', 1)
    setSnapshot('spending', 1)
    setSnapshot('credit-cards', 1)
    setSnapshot('overview', 1)
    setSnapshot('portfolio:all', 1)
    mockFetchOk()
    await api('/net-worth/months/2026-09-01', { method: 'PUT', body: '{}' })
    expect(getSnapshot('net-worth:monthly:all')).toBeUndefined()
    expect(getSnapshot('spending')).toBeUndefined()
    expect(getSnapshot('credit-cards')).toBeUndefined()
    expect(getSnapshot('overview')).toBeUndefined()
    // Balances cannot move holdings — the portfolio page keeps its instant paint.
    expect(getSnapshot('portfolio:all')).toBe(1)
  })

  // ESPP lots and the comp vesting schedule are both VALUED at the portfolio's latest quote,
  // so a refresh restates them; nothing it does touches a tax year's stored inputs.
  it('a POST to /prices/refresh drops the espp and comp families but keeps taxes', async () => {
    setSnapshot('espp:lots', 1)
    setSnapshot('comp:schedule', 1)
    setSnapshot('portfolio:all', 1)
    setSnapshot('taxes:years', 1)
    mockFetchOk()
    await api('/prices/refresh', { method: 'POST', body: '{}' })
    expect(getSnapshot('espp:lots')).toBeUndefined()
    expect(getSnapshot('comp:schedule')).toBeUndefined()
    expect(getSnapshot('portfolio:all')).toBeUndefined()
    expect(getSnapshot('taxes:years')).toBe(1)
  })

  // Prefix matching is on the FAMILY, not on a substring: 'portfolio' must not take
  // 'projection:default' with it, and 'net-worth' must not spare 'net-worth:monthly:all'.
  it('a POST to /portfolio drops the portfolio, overview and calendar families only', async () => {
    setSnapshot('portfolio:all', 1)
    setSnapshot('overview:flow:auto', 1)
    setSnapshot('calendar:2026-09-01', 1)
    setSnapshot('projection:default', 1)
    setSnapshot('taxes:years', 1)
    mockFetchOk()
    await api('/portfolio/transactions', { method: 'POST', body: '{}' })
    expect(getSnapshot('portfolio:all')).toBeUndefined()
    expect(getSnapshot('overview:flow:auto')).toBeUndefined()
    expect(getSnapshot('calendar:2026-09-01')).toBeUndefined()
    expect(getSnapshot('projection:default')).toBe(1)
    expect(getSnapshot('taxes:years')).toBe(1)
  })

  // Account connections spec §8.5: a lot added or marked sold moves a split by ESPP shares and
  // what the Connections page says needs the reader, so the sidebar's count is read again.
  it('a write to an ESPP lot drops the connections family with the pay and equity ones', async () => {
    setSnapshot('connections:attention', { count: 1 })
    setSnapshot('espp:lots', 1)
    setSnapshot('net-worth:monthly:all', 1)
    mockFetchOk()
    await api('/espp/lots/3', { method: 'PUT', body: '{}' })
    expect(getSnapshot('connections:attention')).toBeUndefined()
    expect(getSnapshot('espp:lots')).toBeUndefined()
    expect(getSnapshot('net-worth:monthly:all')).toBe(1)
  })

  // spending-from-transactions spec §9.8: a placement changes no stored figure, so the other
  // pages keep their instant paint; the rest of /connections is still an unknown path. It can
  // move what needs the reader (an account switched off, the last row placed), so the sidebar's
  // connections count, cached in the connections family, goes too and is read again.
  it.each(['/connections/transactions/7', '/connections/spending/rules', '/connections/spending/accounts/7'])(
    'a write to %s drops the spending and connections families only',
    async (path) => {
      setSnapshot('spending:overview', 1)
      setSnapshot('connections:attention', { count: 2 })
      setSnapshot('overview', 1)
      setSnapshot('net-worth:monthly:all', 1)
      setSnapshot('shell:prefs', 1)
      mockFetchOk()
      await api(path, { method: 'POST', body: '{}' })
      expect(getSnapshot('spending:overview')).toBeUndefined()
      expect(getSnapshot('connections:attention')).toBeUndefined()
      expect(getSnapshot('overview')).toBe(1)
      expect(getSnapshot('net-worth:monthly:all')).toBe(1)
      expect(getSnapshot('shell:prefs')).toBe(1)
    },
  )

  // Portfolio positions spec §7.2–§7.4: linking or unlinking a brokerage account rewrites that
  // account's Portfolio rows, so it drops what a /portfolio write drops, and the connections family
  // with it (the overview names the link). Everything else keeps its instant paint.
  it.each(['/connections/accounts/9/portfolio', '/connections/accounts/9/portfolio?rows=restore'])(
    'a write to %s drops the portfolio and connections families, not everything',
    async (path) => {
      setSnapshot('portfolio:all', 1)
      setSnapshot('overview:flow:auto', 1)
      setSnapshot('connections:attention', { count: 1 })
      setSnapshot('spending:overview', 1)
      setSnapshot('net-worth:monthly:all', 1)
      mockFetchOk()
      await api(path, { method: 'PUT', body: '{}' })
      expect(getSnapshot('portfolio:all')).toBeUndefined()
      expect(getSnapshot('overview:flow:auto')).toBeUndefined()
      expect(getSnapshot('connections:attention')).toBeUndefined()
      expect(getSnapshot('spending:overview')).toBe(1)
      expect(getSnapshot('net-worth:monthly:all')).toBe(1)
    },
  )

  it('a mapping save under /connections/accounts still wipes everything', async () => {
    setSnapshot('net-worth:monthly:all', 1)
    mockFetchOk()
    await api('/connections/accounts/9/mapping', { method: 'PUT', body: '{}' })
    expect(getSnapshot('net-worth:monthly:all')).toBeUndefined()
  })

  it('a write to another /connections path still wipes everything', async () => {
    setSnapshot('spending:overview', 1)
    setSnapshot('overview', 1)
    mockFetchOk()
    await api('/connections/settings', { method: 'PUT', body: '{}' })
    expect(getSnapshot('spending:overview')).toBeUndefined()
    expect(getSnapshot('overview')).toBeUndefined()
  })

  it('an unknown mutation path still wipes everything', async () => {
    setSnapshot('portfolio:all', 1)
    setSnapshot('overview', 1)
    mockFetchOk()
    // /household, /settings, /import, anything new: correct beats clever.
    await api('/household/people', { method: 'POST', body: '{}' })
    expect(getSnapshot('portfolio:all')).toBeUndefined()
    expect(getSnapshot('overview')).toBeUndefined()
  })

  it('a GET leaves the cache alone', async () => {
    setSnapshot('overview', { fresh: true })
    mockFetchOk()
    await api('/things')
    expect(getSnapshot('overview')).toEqual({ fresh: true })
  })

  it('a 401 wipes (snapshots are session data)', async () => {
    setSnapshot('overview', { stale: true })
    // The assistant transcript is session data of the same kind: an expired token must
    // not leave the next person through this tab reading the last one's questions.
    sessionStorage.setItem('assistant:transcript', '[]')
    sessionStorage.setItem('assistant:model', 'kimi-k3')
    // jsdom refuses real navigation, so the redirect is stubbed for this case.
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
    mockFetchFailure(401, { detail: 'Not authenticated' })
    await expect(api('/things')).rejects.toThrow('Session expired')
    expect(assign).toHaveBeenCalledWith('/login?reason=expired')
    expect(getSnapshot('overview')).toBeUndefined()
    expect(sessionStorage.getItem('assistant:transcript')).toBeNull()
    expect(sessionStorage.getItem('assistant:model')).toBeNull()
  })
})

describe('apiReadOnly — POST-for-read', () => {
  beforeEach(() => clearSnapshots())

  it('POSTs the body but leaves the snapshot cache standing', async () => {
    setSnapshot('overview', { kept: true })
    const fetchMock = mockFetchOk({ ok: true })
    const result = await apiReadOnly<{ ok: boolean }>('/assistant/context-preview', { context: {} })
    expect(result.ok).toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/assistant/context-preview')
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"context":{}}')
    // The whole point: a compute-read must not cost every page its instant paint.
    expect(getSnapshot('overview')).toEqual({ kept: true })
  })
})

describe('session plumbing', () => {
  // Return-to-page (2026-09-03 shell spec §10): an expiry must not also cost the user the
  // page they were reading — the login sends them back to it.
  it('a 401 remembers the current path and sends the user to /login?reason=expired', async () => {
    const assign = vi.fn()
    // jsdom refuses real navigation, so the redirect (and the location it reads) is stubbed.
    vi.stubGlobal('location', {
      ...window.location,
      pathname: '/taxes',
      search: '?year=2026',
      assign,
    })
    setToken('x')
    mockFetchFailure(401, { detail: 'Not authenticated' })
    await expect(api('/net-worth/summary')).rejects.toMatchObject({ status: 401 })
    expect(sessionStorage.getItem('finance.returnTo')).toBe('/taxes?year=2026')
    expect(assign).toHaveBeenCalledWith('/login?reason=expired')
  })

  // One helper, shared with the assistant's stream (which bypasses request() entirely).
  it('expireSession clears the session, remembers the page and names the reason', () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, pathname: '/portfolio', search: '', assign })
    setToken('x')
    setSnapshot('overview', { stale: true })
    sessionStorage.setItem('assistant:transcript', '[]')
    expireSession()
    expect(localStorage.getItem('finance_token')).toBeNull()
    expect(getSnapshot('overview')).toBeUndefined()
    expect(sessionStorage.getItem('assistant:transcript')).toBeNull()
    expect(sessionStorage.getItem('finance.returnTo')).toBe('/portfolio')
    expect(assign).toHaveBeenCalledWith('/login?reason=expired')
  })

  it('runs the after-response hook on successful authenticated calls, not on auth routes', async () => {
    setToken('x')
    const hook = vi.fn()
    setAfterResponseHook(hook)
    mockFetchOk()
    await api('/net-worth/summary')
    expect(hook).toHaveBeenCalledTimes(1)
    // /auth/renew is itself an authenticated response; hooking it would recurse.
    await api('/auth/me')
    expect(hook).toHaveBeenCalledTimes(1)
  })

  // A renewal is a reward for a working session. A 500 or a 429 proves nothing about the
  // token, and hanging a renew off one would retry the failure on every response.
  it('leaves the hook alone on a failed response', async () => {
    setToken('x')
    const hook = vi.fn()
    setAfterResponseHook(hook)
    mockFetchFailure(500, { detail: 'boom' })
    await expect(api('/net-worth/summary')).rejects.toThrow('boom')
    expect(hook).not.toHaveBeenCalled()
  })

  it('leaves the hook alone when there is no token', async () => {
    const hook = vi.fn()
    setAfterResponseHook(hook)
    mockFetchOk()
    await api('/net-worth/summary')
    expect(hook).not.toHaveBeenCalled()
  })
})

describe('apiWithHeaders — the 204 + header reader', () => {
  beforeEach(() => clearSnapshots())

  it('returns the parsed body AND the response headers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'X-Change-Batch': 'b-1' }),
        json: async () => ({ month: '2026-09-01' }),
      }),
    )
    const { data, headers } = await apiWithHeaders<{ month: string }>(
      '/net-worth/months/2026-09-01',
    )
    expect(data.month).toBe('2026-09-01')
    expect(headers.get('x-change-batch')).toBe('b-1')
  })

  it('hands back undefined data for a 204 but still the headers, and invalidates like api()', async () => {
    setSnapshot('net-worth:all', 1)
    setSnapshot('portfolio:all', 1)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 204,
        headers: new Headers({ 'X-Change-Batch': 'b-2' }),
        json: async () => {
          throw new Error('no body')
        },
      }),
    )
    const { data, headers } = await apiWithHeaders<void>('/net-worth/months/2026-09-01', {
      method: 'DELETE',
    })
    expect(data).toBeUndefined()
    expect(headers.get('x-change-batch')).toBe('b-2')
    expect(getSnapshot('net-worth:all')).toBeUndefined()
    expect(getSnapshot('portfolio:all')).toBe(1)
  })

  it('tolerates a response object without headers (older fetch mocks)', async () => {
    mockFetchOk({ ok: true })
    const { headers } = await apiWithHeaders('/x')
    expect(headers.get('x-change-batch')).toBeNull()
  })
})

describe('api — preferences invalidation', () => {
  beforeEach(() => clearSnapshots())

  // A theme toggle PATCHes /prefs (debounced) several times a sitting; wiping every page
  // snapshot for it would cost every page its instant paint. Only the shell family moves.
  it('a PATCH to /prefs drops the shell family and nothing else', async () => {
    setSnapshot('shell:prefs', 1)
    setSnapshot('shell:coverage', 1)
    setSnapshot('overview', 1)
    setSnapshot('portfolio:all', 1)
    mockFetchOk({ prefs: {} })
    await api('/prefs', { method: 'PATCH', body: '{}' })
    expect(getSnapshot('shell:prefs')).toBeUndefined()
    expect(getSnapshot('shell:coverage')).toBeUndefined()
    expect(getSnapshot('overview')).toBe(1)
    expect(getSnapshot('portfolio:all')).toBe(1)
  })

  it('an undo and a restore still wipe everything (unmapped paths)', async () => {
    setSnapshot('overview', 1)
    mockFetchOk({})
    await api('/activity/batches/b-1/undo', { method: 'POST' })
    expect(getSnapshot('overview')).toBeUndefined()
    setSnapshot('overview', 1)
    await api('/import/snapshot?dry_run=false', { method: 'POST', body: new FormData() })
    expect(getSnapshot('overview')).toBeUndefined()
  })
})

const SERVER = 'the server had a problem (HTTP 503)'
const part = (noun: string, detail: string | null, stale = false) => ({ noun, detail, stale })
describe('the error grammar (motion spec §9)', () => {
  // A 4xx body is a sentence the API wrote FOR a human — paraphrasing it would lose the one
  // thing it knows (which row collided, which field was wrong). A 5xx body is the server
  // talking to itself, and status 0 is the client's own network signal.
  it.each([
    [new ApiError('lots unavailable', 503), SERVER],
    [new ApiError('boom', 500), 'the server had a problem (HTTP 500)'],
    [new ApiError("account 'checking' exists", 409), "account 'checking' exists"],
    [new ApiError('', 404), 'HTTP 404'], // HTTP/2 carries no reason phrase
    [new ApiError('Network error — is the server reachable?', 0), "you're offline or the server is unreachable"],
    [new ApiError('Request timed out', 0), 'the request timed out'],
    [new Error('kaboom'), 'kaboom'],
    ['a string nobody threw on purpose', 'something went wrong'],
  ] as [unknown, string][])('maps %o to its detail and its sentence', (err, detail) => {
    expect(errorDetail(err)).toBe(detail)
    expect(describeError(err, 'the lots')).toBe(`Couldn't load the lots — ${detail}`)
  })

  it('takes the caller fallback only for a non-Error', () => {
    expect(errorDetail('?', 'the model refused')).toBe('the model refused')
    expect(errorDetail(new Error('kaboom'), 'the model refused')).toBe('kaboom')
  })

  it('collapses parallel load failures into one sentence', () => {
    expect(describeLoadFailures([part('the lots', null)])).toBeNull()
    expect(describeLoadFailures([part('the lots', SERVER)])).toBe(`Couldn't load the lots — ${SERVER}`)
    // One reason is said once; two are named per part (one "server problem" over a 404 lies).
    expect(
      describeLoadFailures([part('the lots', SERVER), part('the offerings', null), part('the model', SERVER)]),
    ).toBe(`Couldn't load the lots and the model — ${SERVER}`)
    expect(describeLoadFailures([part('the lots', SERVER), part('the offerings', 'gone')])).toBe(
      `Couldn't load the lots and the offerings — the lots: ${SERVER}; the offerings: gone`,
    )
    // The reason's own trailing stop is absorbed — never "gone.. Showing".
    expect(describeLoadFailures([part('the lots', 'gone.', true), part('the model', 'gone.')])).toBe(
      "Couldn't load the lots and the model — gone. Showing earlier data for the lots.",
    )
  })
})

describe('the server day rides every response (2026-09-23 spec §K1)', () => {
  afterEach(() => resetServerTodayForTests())

  const withDay = (status: number, body: unknown, day: string) =>
    new Response(JSON.stringify(body), { status, headers: { 'X-Product-Today': day } })

  it('a success names it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(withDay(200, {}, '2026-10-03')))
    await api('/anything')
    expect(getServerToday()).toBe('2026-10-03')
  })

  it('an error names it too — read before the error is thrown', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(withDay(422, { detail: 'nope' }, '2026-10-04')))
    await expect(api('/anything')).rejects.toBeInstanceOf(ApiError)
    expect(getServerToday()).toBe('2026-10-04')
  })

  it('a 401 names it before the session ends', async () => {
    // jsdom refuses real navigation, so the redirect is stubbed (the session tests' pattern).
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(withDay(401, { detail: 'Not authenticated' }, '2026-10-05')))
    await expect(api('/anything')).rejects.toMatchObject({ status: 401 })
    expect(getServerToday()).toBe('2026-10-05')
  })

  it('an old stub with no headers names nothing', async () => {
    mockFetchOk({})
    await api('/anything')
    expect(getServerToday()).toBeNull()
  })
})

describe('apiLogged — a logged write and the batch it recorded (2026-09-25 contract C2)', () => {
  beforeEach(() => clearSnapshots())

  /** fetch answers `status` with `body` and these response headers — a real Response, as a browser
   *  hands one back. */
  const respond = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(status === 204 ? null : JSON.stringify(body), { status, headers }),
      ),
    )

  it('hands back the body and the batch the X-Change-Batch header names', async () => {
    respond(200, { id: 4, kind: 'transfer' }, { 'X-Change-Batch': 'b-1' })
    expect(await apiLogged('/spending/categories/4', { method: 'PATCH', body: '{}' })).toEqual({
      data: { id: 4, kind: 'transfer' },
      batchId: 'b-1',
    })
  })

  it('reads the header in any case, and answers null when it is absent or blank', async () => {
    respond(200, {}, { 'x-change-batch': 'b-2' })
    expect((await apiLogged('/spending/categories/4', { method: 'PATCH' })).batchId).toBe('b-2')
    respond(200, {})
    expect((await apiLogged('/spending/categories/4', { method: 'PATCH' })).batchId).toBeNull()
    respond(200, {}, { 'X-Change-Batch': ' ' })
    expect((await apiLogged('/spending/categories/4', { method: 'PATCH' })).batchId).toBeNull()
  })

  it('tolerates an old fetch stub with no headers at all: no batch, so no Undo', async () => {
    mockFetchOk({ ok: true })
    expect(await apiLogged('/things', { method: 'PUT' })).toEqual({ data: { ok: true }, batchId: null })
  })

  it("invalidates like api(): the families a mutation's path can have moved go, on a failure too", async () => {
    setSnapshot('portfolio:all', 1)
    setSnapshot('taxes:years', 1)
    respond(204, null, { 'X-Change-Batch': 'b-3' })
    await apiLogged('/portfolio/securities/3', { method: 'DELETE' })
    expect(getSnapshot('portfolio:all')).toBeUndefined()
    expect(getSnapshot('taxes:years')).toBe(1)
    setSnapshot('portfolio:all', 1)
    mockFetchFailure(500, { detail: 'boom' })
    await expect(apiLogged('/portfolio/securities/3', { method: 'DELETE' })).rejects.toBeInstanceOf(ApiError)
    expect(getSnapshot('portfolio:all')).toBeUndefined()
  })

  it('apiDeleteLogged DELETEs the path and answers the batch alone — a 204 has no body', async () => {
    respond(204, null, { 'X-Change-Batch': 'b-4' })
    expect(await apiDeleteLogged('/comp/events/3')).toEqual({ batchId: 'b-4' })
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/comp/events/3')
    expect(init.method).toBe('DELETE')
  })
})
