import { afterEach, describe, expect, it, vi } from 'vitest'
import { RETURNING_KEY, RETURNING_TTL_MS, markReturning, snaptradeReturnUrl, takeReturning } from './returning'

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
