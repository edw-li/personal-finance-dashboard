import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './client'
import { getSnapshot, setSnapshot } from './snapshotCache'
import { deletePosition, fetchPositions, patchPosition } from './positions'

// The Positions routes (2026-12-18 portfolio positions spec §8), path for path and key for key: the
// backend is written against the same sentences.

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

describe('the positions client', () => {
  it('reads the household with no owner parameter, and a scope with one', async () => {
    let spy = stubFetch(200, { groups: [], changes: [] })
    expect(await fetchPositions()).toEqual({ groups: [], changes: [] })
    expect(call(spy)).toEqual({ url: '/api/v1/portfolio/positions', method: 'GET', body: undefined })
    spy = stubFetch(200, { groups: [], changes: [] })
    await fetchPositions(2)
    expect(call(spy).url).toBe('/api/v1/portfolio/positions?owner=2')
    spy = stubFetch(200, { groups: [], changes: [] })
    await fetchPositions('joint')
    expect(call(spy).url).toBe('/api/v1/portfolio/positions?owner=joint')
  })

  it('patches a position with the figures named, and deletes a missing one', async () => {
    let spy = stubFetch(200, { key: 'p12' })
    await patchPosition(12, { shares: { mode: 'own', value: '15', keep: false }, cost: { mode: 'follow' } })
    expect(call(spy)).toEqual({
      url: '/api/v1/portfolio/positions/12',
      method: 'PATCH',
      body: { shares: { mode: 'own', value: '15', keep: false }, cost: { mode: 'follow' } },
    })
    spy = stubFetch(204)
    await deletePosition(12)
    expect(call(spy)).toEqual({ url: '/api/v1/portfolio/positions/12', method: 'DELETE', body: undefined })
  })

  it('carries a busy read’s code and sentence', async () => {
    stubFetch(409, { detail: { code: 'sync_busy', message: 'A read is running; try again in a minute.' } })
    const err = await patchPosition(12, { left_off: true }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).code).toBe('sync_busy')
    expect((err as ApiError).message).toBe('A read is running; try again in a minute.')
  })

  // A position's settings move the portfolio's holdings and what the Connections page says needs the
  // reader; nothing else.
  it('a write drops the portfolio and connections families, and keeps the rest', async () => {
    setSnapshot('portfolio:all', 1)
    setSnapshot('connections:attention', { count: 1 })
    setSnapshot('overview', 1)
    setSnapshot('spending:overview', 1)
    setSnapshot('net-worth:monthly:all', 1)
    stubFetch(204)
    await deletePosition(3)
    expect(getSnapshot('portfolio:all')).toBeUndefined()
    expect(getSnapshot('connections:attention')).toBeUndefined()
    expect(getSnapshot('overview')).toBeUndefined()
    expect(getSnapshot('spending:overview')).toBe(1)
    expect(getSnapshot('net-worth:monthly:all')).toBe(1)
  })
})
