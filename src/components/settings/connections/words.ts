import type {
  AccountRuleOut,
  ConnectionOut,
  ConnectionsOverviewOut,
  CoverageRowOut,
  PlaidProviderOut,
  SyncRunOut,
} from '../../../api/connections'
import { ApiError, errorDetail } from '../../../api/client'
import { formatCurrency, formatInstantDate, localDateKey } from '../../../utils/format'
import { todayIso } from '../../../utils/months'

// The Connections page's sentences (2026-12-17 spec §11), pure so each one is pinned alone.
// Nothing here works out money: every figure is the server's, only worded.

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The calendar day `offset` days from `iso` (a 'YYYY-MM-DD'), counted in UTC so no zone moves it. */
function shiftDay(iso: string, offset: number): string {
  const [year, month, day] = iso.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10)
}

/** Whole days from `from` to `to`, both 'YYYY-MM-DD'. */
function daysBetween(from: string, to: string): number {
  const utc = (iso: string) => {
    const [year, month, day] = iso.split('-').map(Number)
    return Date.UTC(year, month - 1, day)
  }
  return Math.round((utc(to) - utc(from)) / 86_400_000)
}

/** "today at 6:00 AM", "tomorrow at …", "yesterday at …", else "on Jan 20 at …" (the year only when
 *  it is not this one). The reader's own clock, as formatDateTime's: these are "when did it happen". */
export function whenWords(iso: string): string {
  const key = localDateKey(iso)
  const time = new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (key === null) return '—'
  const today = todayIso()
  if (key === today) return `today at ${time}`
  if (key === shiftDay(today, 1)) return `tomorrow at ${time}`
  if (key === shiftDay(today, -1)) return `yesterday at ${time}`
  const [year, month, day] = key.split('-')
  const date = `${MONTH_NAMES[Number(month) - 1]} ${Number(day)}${year === today.slice(0, 4) ? '' : `, ${year}`}`
  return `on ${date} at ${time}`
}

/** The same three mechanisms count in the summary and the roster. The server excludes derived parents. */
export function automaticCount(counts: ConnectionsOverviewOut['counts']): number {
  return counts.synced + counts.estimated + counts.rule
}

/** A login's status in words (§11.2). Text always carries it; colour only repeats it. */
export function statusWords(login: ConnectionOut): { text: string; attention: boolean } {
  if (login.status === 'needs_reconnect') return { text: 'Needs you to sign in again', attention: true }
  if (login.status === 'error') {
    return {
      text: login.status_detail ? `Could not be read: ${login.status_detail}` : 'Could not be read',
      attention: true,
    }
  }
  return { text: 'Reading daily', attention: false }
}

/** "Consent ends {date}" when the bank's consent ends within 30 days, "Consent ended {date}" once that
 *  day is past, else null. */
export function consentWords(login: ConnectionOut): string | null {
  const ends = localDateKey(login.consent_expires_at)
  if (ends === null) return null
  const days = daysBetween(todayIso(), ends)
  if (days > 30) return null
  return `${days < 0 ? 'Consent ended' : 'Consent ends'} ${formatInstantDate(login.consent_expires_at)}`
}

/** "+$75.00" / "−$50.00": a monthly change, signed with a real minus. */
export function signedCurrency(amount: string): string {
  const negative = amount.trim().startsWith('-')
  const magnitude = formatCurrency(negative ? amount.trim().slice(1) : amount)
  return `${negative ? '−' : '+'}${magnitude}`
}

export function ruleWords(rule: AccountRuleOut): string {
  if (rule.kind === 'carry_forward' || rule.amount === null) return 'Stays the same'
  return `Changes by ${signedCurrency(rule.amount)} each month`
}

/** How a dashboard account updates (§11.4). */
export function mechanismWords(row: CoverageRowOut): string {
  switch (row.mechanism) {
    case 'synced':
      return row.detail ?? 'Read from a linked account'
    case 'estimated':
      return row.detail ? `Estimated from ${row.detail}` : 'Estimated'
    case 'rule':
      return row.rule === null ? (row.detail ?? 'Follows a rule') : ruleWords(row.rule)
    case 'derived':
      return 'Sum of its components'
    case 'manual':
      return 'Typed each month'
  }
}

/** What a new Plaid login costs, said before the reader commits to one (§11.3). The server always
 *  sends both counts; there is no default to fall back on that could open a slot it does not have. */
export function slotSentence(plaid: PlaidProviderOut): string {
  const limit = plaid.items_limit
  const used = plaid.items_used
  if (used >= limit) return `All ${limit} lifetime Plaid logins are used.`
  return `Uses 1 of your ${limit} lifetime Plaid logins. ${limit - used} left.`
}

/** "A", "A and B", "A, B and C". */
function listWords(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** The Add dialog's warning when a Plaid choice is picked (§11.3): the institutions that already have a
 *  live Plaid login, each once, and the way to mend one that costs no login. Null when there are none. */
export function plaidHoldersNote(logins: readonly ConnectionOut[]): string | null {
  const names: string[] = []
  for (const login of logins) {
    if (login.provider !== 'plaid' || login.status === 'removed') continue
    if (!names.some((name) => name.toLowerCase() === login.institution_name.toLowerCase())) names.push(login.institution_name)
  }
  if (names.length === 0) return null
  const have = names.length === 1 ? 'a Plaid login' : 'Plaid logins'
  return `You already have ${have} at ${listWords(names)}. To fix one that stopped reading, use Reconnect on its row instead: that does not use a Plaid login.`
}

/** True when no new Plaid login can be made. */
export function plaidAtLimit(plaid: PlaidProviderOut): boolean {
  return plaid.items_used >= plaid.items_limit
}

/** The toast after **Read balances now** (§11.1). `logins` is the overview read after the run, so a
 *  failure can say whether the login now needs the reader. */
export function syncResult(run: SyncRunOut, logins: readonly ConnectionOut[]): { ok: boolean; text: string } {
  if (run.error) return { ok: false, text: run.error }
  const attempted = run.connections
  if (attempted.length === 0) return { ok: true, text: 'No logins to read yet' }
  const read = attempted.filter((entry) => entry.ok).length
  const total = attempted.length
  if (read === total) return { ok: true, text: `Read ${total} login${total === 1 ? '' : 's'}` }
  const failures = attempted
    .filter((entry) => !entry.ok)
    .map((entry) => {
      const now = logins.find((candidate) => candidate.id === entry.connection_id)
      return now?.status === 'needs_reconnect'
        ? `${entry.institution_name} needs you to sign in again`
        : `${entry.institution_name} could not be read`
    })
  return { ok: false, text: `Read ${read} of ${total} logins: ${failures.join('; ')}` }
}

/** `text` as a sentence of its own: a capital first, and one full stop at the end — never a second
 *  after a sentence that already has one. */
export function asSentence(text: string): string {
  const trimmed = text.trim()
  if (trimmed === '') return trimmed
  const capital = trimmed[0].toUpperCase() + trimmed.slice(1)
  return /[.!?…]$/.test(capital) ? capital : `${capital}.`
}

/** A failure in words. The connections routes answer a provider's failure with a coded sentence
 *  written for the reader ("Example Bank could not be reached. The login was kept."), and it is said
 *  as it is — even on a 502, where the app's usual wording would hide it behind "the server had a
 *  problem". Anything uncoded (a proxy's own 502, a dropped connection) keeps the app's wording. */
export function failureWords(err: unknown): string {
  if (err instanceof ApiError && err.code !== undefined && err.message !== '') return err.message
  return errorDetail(err)
}

// SnapTrade's own codes for a sign-in that failed (its connection portal's Common Error Codes), in
// words for the reader.
const PORTAL_REASONS = new Map([
  ['1006', 'the sign-in had expired or was already finished'],
  ['1012', 'it did not accept the sign-in link'],
  ['1023', 'the sign-in was for a different account than the login being reconnected'],
  ['1066', 'the brokerage did not accept the sign-in'],
  ['1086', 'the verification code was not accepted'],
  ['3000', 'it could not reach the brokerage'],
])

/** A trip to SnapTrade's portal that ended on an error: why, where the code is one of those above,
 *  and the code itself either way, so it can be looked up. */
export function portalErrorWords(code: string | null): string {
  const reason = code === null ? undefined : PORTAL_REASONS.get(code)
  const coded = code === null ? '' : ` (code ${code})`
  return reason === undefined
    ? `SnapTrade came back without signing in${coded}. Try again.`
    : `SnapTrade came back without signing in: ${reason}${coded}. Try again.`
}

/** A new sign-in that ended at a login the dashboard already had. SnapTrade keeps one connection for
 *  each set of credentials, and a brokerage the browser is still signed in to approves as that
 *  person without asking who is there: signing out of it first is what lets another person in. */
export function signedInAgainWords(institution: string): string {
  return `SnapTrade signed in to the ${institution} login you already have, so nothing new was added. To add a different ${institution} login, sign out of ${institution} in this browser first, then add the login again.`
}
