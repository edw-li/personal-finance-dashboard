import { afterEach, describe, expect, it } from 'vitest'
import { RETURNING_KEY, markReturning, snaptradeReturnUrl, takeReturning } from './returning'

afterEach(() => sessionStorage.clear())

describe('the SnapTrade return flag', () => {
  it('is taken once: read and cleared together', () => {
    markReturning()
    expect(sessionStorage.getItem(RETURNING_KEY)).toBe('snaptrade')
    expect(takeReturning()).toBe(true)
    expect(sessionStorage.getItem(RETURNING_KEY)).toBeNull()
    expect(takeReturning()).toBe(false)
  })

  it('clears a value it does not know without acting on it', () => {
    sessionStorage.setItem(RETURNING_KEY, 'other')
    expect(takeReturning()).toBe(false)
    expect(sessionStorage.getItem(RETURNING_KEY)).toBeNull()
  })

  it('returns to this server’s own Settings page', () => {
    expect(snaptradeReturnUrl()).toBe(`${window.location.origin}/settings`)
  })
})
