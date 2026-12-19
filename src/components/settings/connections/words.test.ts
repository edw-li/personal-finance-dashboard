import { afterEach, describe, expect, it } from 'vitest'
import type { ConnectionOut, CoverageRowOut, SyncRunOut } from '../../../api/connections'
import { ApiError } from '../../../api/client'
import { resetServerTodayForTests, setServerToday } from '../../../utils/productToday'
import {
  consentWords,
  failureWords,
  portalErrorWords,
  signedInAgainWords,
  automaticCount,
  mechanismWords,
  ruleWords,
  signedCurrency,
  slotSentence,
  statusWords,
  syncResult,
  whenWords,
} from './words'

// Local wall-clock instants, so the words do not depend on the zone the suite runs in.
const at = (y: number, m: number, d: number, h = 6, min = 0) => new Date(y, m - 1, d, h, min).toISOString()

afterEach(() => resetServerTodayForTests())

function login(overrides: Partial<ConnectionOut> = {}): ConnectionOut {
  return {
    id: 1,
    provider: 'plaid',
    environment: 'production',
    institution_name: 'Example Bank',
    person_id: null,
    status: 'active',
    status_detail: null,
    consent_expires_at: null,
    last_synced_at: null,
    created_at: '2026-12-18T02:11:00+00:00',
    accounts: [],
    ...overrides,
  }
}

function run(connections: SyncRunOut['connections'], overrides: Partial<SyncRunOut> = {}): SyncRunOut {
  return { at: at(2027, 1, 1), trigger: 'manual', ok: true, duration_ms: 900, connections, month: null, spending: null, error: null, ...overrides }
}

describe('whenWords', () => {
  it('says today, tomorrow and yesterday, else the date', () => {
    setServerToday('2027-01-01')
    expect(whenWords(at(2027, 1, 1))).toBe('today at 6:00 AM')
    expect(whenWords(at(2027, 1, 2, 18, 30))).toBe('tomorrow at 6:30 PM')
    expect(whenWords(at(2026, 12, 31))).toBe('yesterday at 6:00 AM')
    expect(whenWords(at(2026, 12, 15))).toBe('on Dec 15, 2026 at 6:00 AM')
    expect(whenWords(at(2027, 1, 20))).toBe('on Jan 20 at 6:00 AM')
  })
})

describe('automaticCount', () => {
  it('counts synced, estimated and rule accounts', () => {
    expect(automaticCount({ accounts: 38, synced: 27, estimated: 7, rule: 2, manual: 2 })).toBe(36)
  })
})

describe('statusWords and consentWords', () => {
  it('words each status, the error with its sentence', () => {
    expect(statusWords(login())).toEqual({ text: 'Reading daily', attention: false })
    expect(statusWords(login({ status: 'needs_reconnect' }))).toEqual({ text: 'Needs you to sign in again', attention: true })
    expect(statusWords(login({ status: 'error', status_detail: 'The bank did not answer.' }))).toEqual({
      text: 'Could not be read: The bank did not answer.',
      attention: true,
    })
    expect(statusWords(login({ status: 'error' }))).toEqual({ text: 'Could not be read', attention: true })
  })

  it('names the consent end only within 30 days', () => {
    setServerToday('2027-01-01')
    expect(consentWords(login({ consent_expires_at: at(2027, 1, 20, 12) }))).toBe('Consent ends Jan 20, 2027')
    expect(consentWords(login({ consent_expires_at: at(2027, 1, 31, 12) }))).toBe('Consent ends Jan 31, 2027')
    expect(consentWords(login({ consent_expires_at: at(2027, 2, 1, 12) }))).toBeNull()
    expect(consentWords(login())).toBeNull()
  })

  it('says a consent end already past as ended, not as one to come', () => {
    setServerToday('2027-01-10')
    expect(consentWords(login({ consent_expires_at: at(2027, 1, 5, 12) }))).toBe('Consent ended Jan 5, 2027')
    expect(consentWords(login({ consent_expires_at: at(2027, 1, 10, 12) }))).toBe('Consent ends Jan 10, 2027')
  })
})

describe('mechanism and rule words', () => {
  const row = (overrides: Partial<CoverageRowOut>): CoverageRowOut => ({
    account_id: 1, mechanism: 'manual', detail: null, rule: null, ...overrides,
  })

  it('words each mechanism', () => {
    expect(mechanismWords(row({ mechanism: 'synced', detail: 'Example Bank' }))).toBe('Example Bank')
    expect(mechanismWords(row({ mechanism: 'estimated', detail: 'Example Plan' }))).toBe('Estimated from Example Plan')
    expect(mechanismWords(row({ mechanism: 'derived', detail: 'Sum of its components' }))).toBe('Sum of its components')
    expect(mechanismWords(row({ mechanism: 'manual' }))).toBe('Typed each month')
    expect(mechanismWords(row({ mechanism: 'rule', rule: { kind: 'carry_forward', amount: null } }))).toBe('Stays the same')
    expect(mechanismWords(row({ mechanism: 'rule', rule: { kind: 'monthly_step', amount: '-50.00' } }))).toBe(
      'Changes by −$50.00 each month',
    )
  })

  it('signs an amount with a real minus or a plus', () => {
    expect(signedCurrency('-50.00')).toBe('−$50.00')
    expect(signedCurrency('125.5')).toBe('+$125.50')
    expect(ruleWords({ kind: 'monthly_step', amount: '75.00' })).toBe('Changes by +$75.00 each month')
  })
})

describe('slotSentence', () => {
  it('names the slots left before the reader commits, and the limit when it is reached', () => {
    expect(slotSentence({ configured: true, environment: 'production', items_used: 3, items_limit: 10, missing: [] })).toBe(
      'Uses 1 of your 10 lifetime Plaid logins. 7 left.',
    )
    expect(slotSentence({ configured: true, environment: 'production', items_used: 9, items_limit: 10, missing: [] })).toBe(
      'Uses 1 of your 10 lifetime Plaid logins. 1 left.',
    )
    expect(slotSentence({ configured: true, environment: 'production', items_used: 10, items_limit: 10, missing: [] })).toBe(
      'All 10 lifetime Plaid logins are used.',
    )
  })
})

describe('syncResult', () => {
  const ok = (id: number, name: string) => ({ connection_id: id, provider: 'plaid' as const, institution_name: name, ok: true, accounts: 2, error: null, transactions: null })
  const failed = (id: number, name: string, error = 'x') => ({ ...ok(id, name), ok: false, error })

  it('counts the logins read', () => {
    expect(syncResult(run([ok(1, 'Example Bank'), ok(2, 'Example Card')]), [])).toEqual({ ok: true, text: 'Read 2 logins' })
    expect(syncResult(run([ok(1, 'Example Bank')]), [])).toEqual({ ok: true, text: 'Read 1 login' })
  })

  it('names each failure: a sign-in again where the login now needs it, else could not be read', () => {
    const logins = [login({ id: 2, institution_name: 'Example Card', status: 'needs_reconnect' })]
    expect(
      syncResult(run([ok(1, 'Example Bank'), failed(2, 'Example Card'), failed(3, 'Example Brokerage')], { ok: false }), logins),
    ).toEqual({
      ok: false,
      text: 'Read 1 of 3 logins: Example Card needs you to sign in again; Example Brokerage could not be read',
    })
  })

  it('says when there was nothing to read, and passes a run error through', () => {
    expect(syncResult(run([]), [])).toEqual({ ok: true, text: 'No logins to read yet' })
    expect(syncResult(run([], { ok: false, error: 'The read stopped early.' }), [])).toEqual({
      ok: false,
      text: 'The read stopped early.',
    })
  })
})

describe('failureWords', () => {
  it('says a coded failure in the server’s own sentence, even on a 502', () => {
    const coded = new ApiError('Example Bank could not be reached. The login was kept.', 502, 'provider_unavailable')
    expect(failureWords(coded)).toBe('Example Bank could not be reached. The login was kept.')
    expect(failureWords(new ApiError('A read is already running.', 409, 'sync_busy'))).toBe('A read is already running.')
  })

  it('words everything else as the rest of the app does', () => {
    // A proxy's own 502 carries no sentence written for the reader.
    expect(failureWords(new ApiError('Bad Gateway', 502))).toBe('the server had a problem (HTTP 502)')
    expect(failureWords(new ApiError('Request failed', 0))).toBe("you're offline or the server is unreachable")
    expect(failureWords(new ApiError('That account is unknown.', 422))).toBe('That account is unknown.')
    expect(failureWords(new ApiError('', 502, 'provider_unavailable'))).toBe('the server had a problem (HTTP 502)')
  })
})

describe('what a trip to SnapTrade’s portal ended on', () => {
  it('words the codes a sign-in ends on, each with its code', () => {
    expect(portalErrorWords('1012')).toBe('SnapTrade came back without signing in: it did not accept the sign-in link (code 1012). Try again.')
    expect(portalErrorWords('1066')).toBe('SnapTrade came back without signing in: the brokerage did not accept the sign-in (code 1066). Try again.')
    expect(portalErrorWords('3000')).toBe('SnapTrade came back without signing in: it could not reach the brokerage (code 3000). Try again.')
    expect(portalErrorWords('1006')).toBe('SnapTrade came back without signing in: the sign-in had expired or was already finished (code 1006). Try again.')
    expect(portalErrorWords('1086')).toBe('SnapTrade came back without signing in: the verification code was not accepted (code 1086). Try again.')
    expect(portalErrorWords('1023')).toBe(
      'SnapTrade came back without signing in: the sign-in was for a different account than the login being reconnected (code 1023). Try again.',
    )
  })

  it('gives a code it does not know as it is, and says so plainly with none', () => {
    expect(portalErrorWords('4242')).toBe('SnapTrade came back without signing in (code 4242). Try again.')
    expect(portalErrorWords(null)).toBe('SnapTrade came back without signing in. Try again.')
    // A code is looked up as a key of its own, never as a property every object has.
    expect(portalErrorWords('constructor')).toBe('SnapTrade came back without signing in (code constructor). Try again.')
  })

  it('says which login was signed in to again, and how to add a different one there', () => {
    expect(signedInAgainWords('Example Brokerage')).toBe(
      'SnapTrade signed in to the Example Brokerage login you already have, so nothing new was added. To add a different Example Brokerage login, sign out of Example Brokerage in this browser first, then add the login again.',
    )
  })
})
