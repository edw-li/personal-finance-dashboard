import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PORTAL_PARAMS,
  RETURNING_KEY,
  RETURNING_TTL_MS,
  fromPortal,
  markReturning,
  portalAnswer,
  snaptradeReturnUrl,
  takeReturning,
} from './returning'

afterEach(() => {
  sessionStorage.clear()
  vi.useRealTimers()
})

describe('the SnapTrade return flag', () => {
  it('is taken once: read and cleared together, saying a new login', () => {
    markReturning()
    expect(takeReturning()).toEqual({ kind: 'add' })
    expect(sessionStorage.getItem(RETURNING_KEY)).toBeNull()
    expect(takeReturning()).toBeNull()
  })

  it('says a reconnect and which login, and holds nothing secret: a word, an id and a time', () => {
    vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z') })
    markReturning(4)
    expect(JSON.parse(sessionStorage.getItem(RETURNING_KEY) as string)).toEqual({
      kind: 'reconnect',
      connection_id: 4,
      at: Date.parse('2027-01-01T12:00:00Z'),
    })
    expect(takeReturning()).toEqual({ kind: 'reconnect', connectionId: 4 })
  })

  it('ignores, and clears, a flag older than 30 minutes', () => {
    vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z') })
    markReturning()
    vi.setSystemTime(Date.parse('2027-01-01T12:00:00Z') + RETURNING_TTL_MS + 1)
    expect(takeReturning()).toBeNull()
    expect(sessionStorage.getItem(RETURNING_KEY)).toBeNull()
    expect(RETURNING_TTL_MS).toBe(30 * 60 * 1000)
  })

  it('takes a flag set just under 30 minutes ago', () => {
    vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z') })
    markReturning()
    vi.setSystemTime(Date.parse('2027-01-01T12:29:00Z'))
    expect(takeReturning()).toEqual({ kind: 'add' })
  })

  it.each([['other'], ['snaptrade'], ['{"kind":"add"}'], ['{"kind":"elsewhere","at":1}'], ['not json']])(
    'clears a value it does not know without acting on it: %s',
    (value) => {
      sessionStorage.setItem(RETURNING_KEY, value)
      expect(takeReturning()).toBeNull()
      expect(sessionStorage.getItem(RETURNING_KEY)).toBeNull()
    },
  )

  it('returns to this server’s own Settings page', () => {
    expect(snaptradeReturnUrl()).toBe(`${window.location.origin}/connections`)
  })
})

describe('what SnapTrade’s portal says in the return address', () => {
  const answer = (query: string) => portalAnswer(new URLSearchParams(query))

  it('reads a sign-in that finished and the connection it ended at', () => {
    expect(answer('status=SUCCESS&connection_id=1b2c3d4e-0000-4000-8000-123456789abc')).toEqual({
      status: 'success',
      connection: '1b2c3d4e-0000-4000-8000-123456789abc',
    })
  })

  it('reads a sign-in that failed and SnapTrade’s code for why', () => {
    expect(answer('status=ERROR&status_code=400&error_code=1012')).toEqual({ status: 'error', code: '1012' })
    expect(answer('status=ERROR')).toEqual({ status: 'error', code: null })
  })

  it.each([['connection_id=', 'no id'], ['connection_id=a b', 'a space'], [`connection_id=${'x'.repeat(65)}`, 'too long'], ['connection_id=<script>', 'markup']])(
    'passes on no connection of a shape SnapTrade does not give: %s (%s)',
    (query) => {
      expect(answer(`status=SUCCESS&${query}`)).toEqual({ status: 'success', connection: null })
    },
  )

  it.each([['error_code=abc'], ['error_code=1012x'], ['error_code=1234567']])('passes on no code that is not a short number: %s', (query) => {
    expect(answer(`status=ERROR&${query}`)).toEqual({ status: 'error', code: null })
  })

  it('has nothing to act on when the portal was left part-way, or the address is not the portal’s', () => {
    expect(answer('status=ABANDONED')).toBeNull()
    expect(answer('status=success&connection_id=abc')).toBeNull()
    expect(answer('connection_id=abc')).toBeNull()
    expect(answer('')).toBeNull()
  })

  it('knows the portal’s own addresses by its three words, and which parameters are its', () => {
    for (const word of ['SUCCESS', 'ERROR', 'ABANDONED']) expect(fromPortal(new URLSearchParams(`status=${word}`))).toBe(true)
    for (const query of ['', 'status=other', 'portfolio=4', 'connection_id=abc']) expect(fromPortal(new URLSearchParams(query))).toBe(false)
    expect([...PORTAL_PARAMS]).toEqual(['status', 'connection_id', 'error_code', 'status_code'])
  })
})
