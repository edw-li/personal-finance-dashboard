import { rememberReturnTo } from '../components/shell/returnTo'
import { setServerToday } from '../utils/productToday'
import { clearAssistantSession } from './assistantSession'
import { clearSnapshots, clearSnapshotsWhere } from './snapshotCache'

const TOKEN_KEY = 'finance_token'
// The server's product day, on every /api response (2026-09-23 spec §K1; backend/app/main.py).
const PRODUCT_TODAY_HEADER = 'X-Product-Today'

// 15s: generous for a self-hosted API; without it a hung backend left token-bearing
// users on a permanently blank page (Plan 1 forward note).
const DEFAULT_TIMEOUT_MS = 15_000
const pendingReads = new Map<string, Promise<unknown>>()
let readGeneration = 0

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token)
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY)
}

/** The one way a session ends against the user's will (2026-09-03 shell spec §10): the
 *  token and everything that belongs to it go, the page they were reading is remembered,
 *  and the login says why. Exported because the assistant's stream answers its own 401 —
 *  it bypasses request() entirely — and the two must not drift apart. */
export function expireSession(): void {
  clearToken()
  clearSnapshots() // snapshots are session data — they must not outlive the token
  clearAssistantSession() // and a financial chat transcript must not outlive it either
  rememberReturnTo(window.location.pathname + window.location.search)
  window.location.assign('/login?reason=expired')
}

// Called after every successful authenticated response (the session renewer registers
// itself here from AuthContext — a direct import would be a cycle, since session.ts uses
// this module's token helpers).
let afterResponse: (() => void) | null = null
export function setAfterResponseHook(hook: (() => void) | null): void {
  afterResponse = hook
}

export class ApiError extends Error {
  status: number
  /** A coded refusal's code — `{"detail": {"code", "message", …}}` — for the caller that answers it. */
  code?: string
  /** The coded detail's other keys (a duplicate's `connection_id`); empty otherwise. */
  info: Record<string, unknown>

  constructor(message: string, status: number, code?: string, info: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.info = info
  }
}

/** The detail half of the house's error sentence, in words this app owns. A 5xx body is the
 *  server talking to itself; status 0 is this module's own network/timeout signal (see
 *  requestWithHeaders). Everything else is already a sentence the API wrote for a human and
 *  passes through — it names the row or field that failed, which no paraphrase can. */
export function errorDetail(err: unknown, fallback = 'something went wrong'): string {
  if (err instanceof ApiError) {
    if (err.status >= 500) return `the server had a problem (HTTP ${err.status})`
    if (err.status === 0)
      return err.message === 'Request timed out'
        ? 'the request timed out'
        : "you're offline or the server is unreachable"
    return err.message === '' ? `HTTP ${err.status}` : err.message
  }
  return err instanceof Error && err.message !== '' ? err.message : fallback
}

/** One grammar for every load failure in the app (2026-09-05 motion spec §9): the noun the
 *  user was waiting for, then why. `noun` carries its own article — "the lots". */
export function describeError(err: unknown, noun: string, fallback?: string): string {
  return `Couldn't load ${noun} — ${errorDetail(err, fallback)}`
}

/** One part of a page that loads several in parallel: `detail` is an `errorDetail` string
 *  (null = it answered, and the page keeps it for its own prose), `stale` = still on screen. */
export interface LoadFailure {
  noun: string
  detail: string | null
  stale?: boolean
}

/** …and one banner for all of them: which parts failed, why, and what is now stale. Three
 *  alerts stacked down a page read as three outages; they are almost always one. */
export function describeLoadFailures(parts: LoadFailure[]): string | null {
  const failed = parts.filter((p): p is LoadFailure & { detail: string } => p.detail !== null)
  if (failed.length === 0) return null
  const reasons = [...new Set(failed.map((p) => p.detail))]
  const why =
    reasons.length === 1 ? reasons[0] : failed.map((p) => `${p.noun}: ${p.detail}`).join('; ')
  const head = `Couldn't load ${joinNouns(failed.map((p) => p.noun))} — ${why}`
  const stale = failed.filter((p) => p.stale === true).map((p) => p.noun)
  if (stale.length === 0) return head
  // The reason may end in a stop of its own (the server does); absorbing it stops "gone.. Showing".
  return `${head.replace(/[.\s]+$/, '')}. Showing earlier data for ${joinNouns(stale)}.`
}

function joinNouns(nouns: string[]): string {
  if (nouns.length <= 1) return nouns[0] ?? ''
  return `${nouns.slice(0, -1).join(', ')} and ${nouns[nouns.length - 1]}`
}

// Which snapshot-key FAMILIES a mutation can have moved (2026-09-03 shell spec §13). Keys
// are `<family>` or `<family>:…`, so the map is read as a prefix on the PATH and a family
// prefix on the KEY. `shell` rides /spending and /net-worth because the scope ribbon caches
// household + month coverage under it, and both move when a month is saved.
//
// Every family below is one a page actually writes: an entry that matches no live key reads
// as coverage that isn't there. The cross-page rows are the ones that bite — the spending
// matrix's four_pct_rule is computed from the net-worth investable bases; the credit-cards
// page keeps ONE snapshot that embeds the spending categories, the spending matrix and
// /net-worth/accounts; and both the ESPP lots and the comp vesting schedule are valued at the
// portfolio's latest quote, so a price refresh moves them.
//
// A prefix may also be a pattern, for a route whose distinguishing part follows an id.
const MUTATION_FAMILIES: [prefix: string | RegExp, families: string[]][] = [
  ['/month-review', ['net-worth', 'spending', 'overview', 'projection', 'shell', 'credit-cards']],
  ['/spending', ['spending', 'overview', 'projection', 'shell', 'credit-cards']],
  ['/net-worth', ['net-worth', 'overview', 'projection', 'shell', 'spending', 'credit-cards']],
  // A position's settings (2026-12-18 portfolio positions spec §8) move what /portfolio moves and
  // what the Connections page says needs the reader (a holding that needs a choice). Before
  // '/portfolio': the first prefix that matches wins.
  ['/portfolio/positions', ['portfolio', 'overview', 'calendar', 'espp', 'comp', 'connections']],
  ['/portfolio', ['portfolio', 'overview', 'calendar', 'espp', 'comp']],
  ['/prices', ['portfolio', 'overview', 'calendar', 'espp', 'comp']],
  ['/calendar', ['calendar', 'overview']],
  ['/credit-cards', ['credit-cards']],
  ['/taxes', ['taxes', 'overview']],
  // Pay, equity and the limits that govern them are ONE dependency web: a comp edit moves
  // the paycheck, the ESPP contribution, the tax estimate, the projection and the calendar.
  ['/paycheck', ['paycheck', 'comp', 'espp', 'taxes', 'projection', 'calendar', 'overview']],
  ['/comp', ['paycheck', 'comp', 'espp', 'taxes', 'projection', 'calendar', 'overview']],
  // A lot added or marked sold also moves a split by ESPP shares (account connections spec §8.5)
  // and what the Connections page says needs the reader, which the sidebar counts.
  ['/espp', ['paycheck', 'comp', 'espp', 'taxes', 'projection', 'calendar', 'overview', 'connections']],
  ['/limits', ['paycheck', 'comp', 'espp', 'taxes', 'projection', 'calendar', 'overview']],
  // Preferences (2026-09-03 data-lifecycle spec §10): the shell caches its prefs GET under
  // shell:prefs; a PATCH must not cost every page its instant paint.
  ['/prefs', ['shell']],
  // Placing a transaction, a rule, the category list and the "counts as spending" switch move
  // no stored dashboard figure (spending-from-transactions spec §9.8), and the reader may place
  // twenty in a row: only the spending family goes, and the connections family with it — the
  // sidebar's count of what needs the reader (shell/navTasks) can move with a switch or the last
  // row placed, and dropping it is what has the shell read it again. Every OTHER /connections
  // write still wipes.
  ['/connections/transactions', ['spending', 'connections']],
  ['/connections/spending', ['spending', 'connections']],
  // Linking a brokerage account to Portfolio, or unlinking it (portfolio positions spec §7.2–§7.4),
  // rewrites that account's Portfolio rows as a /portfolio write does, and the overview names the
  // link. The preview writes nothing and goes through apiReadOnly. A mapping save on the same
  // account (…/mapping) still wipes everything.
  [/^\/connections\/accounts\/\d+\/portfolio(?:[/?]|$)/, ['portfolio', 'overview', 'calendar', 'espp', 'comp', 'connections']],
]

/** Targeted invalidation for a mutation's path. A path NOT in the map above — /household,
 *  /settings, /import, /auth, and anything added later — deliberately falls through to the
 *  old posture and wipes the whole cache: a new endpoint is stale-by-default, never
 *  silently wrong, and gets listed here only once someone reasons about its blast radius. */
export function invalidateForMutation(path: string): void {
  readGeneration += 1
  const hit = MUTATION_FAMILIES.find(([prefix]) =>
    typeof prefix === 'string' ? path.startsWith(prefix) : prefix.test(path),
  )
  if (hit === undefined) {
    clearSnapshots() // unknown path: correct beats clever
    return
  }
  const families = hit[1]
  clearSnapshotsWhere((key) =>
    families.some((family) => key === family || key.startsWith(`${family}:`)),
  )
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase()
  // Only identical default GETs share work. Caller-owned abort signals and headers keep
  // their own request; auth and mutation generations prevent cross-session/stale joins.
  if (method === 'GET' && Object.keys(options).length === 0) {
    const key = `${getToken() ?? ''}:${readGeneration}:${path}`
    const existing = pendingReads.get(key)
    if (existing) return existing as Promise<T>
    const pending = request<T>(path, options)
    pendingReads.set(key, pending)
    try { return await pending }
    finally { if (pendingReads.get(key) === pending) pendingReads.delete(key) }
  }
  try {
    return await request<T>(path, options)
  } finally {
    // ANY non-GET — success or failure, a 500 may still have written — drops the families
    // its path can have moved (2026-08-27 spec §1, narrowed by 2026-09-03 spec §13). The
    // wipe used to be total, which cost every OTHER page its instant paint on every save.
    if (method !== 'GET') invalidateForMutation(path)
  }
}

// POST-for-read: a POST whose body is only the question, answered from a computation that
// writes nothing — the shape the tax what-if endpoint established server-side. For those,
// api()'s coarse non-GET invalidation must NOT fire; the assistant's context preview runs
// on every drawer open and would otherwise cost every page its instant paint. Anything that
// CAN write keeps going through api(). (Callers: the assistant's context preview and the tax
// what-if sandbox — the latter loads a year's stored inputs, runs the engine twice and stores
// nothing.)
export async function apiReadOnly<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(body) })
}

/** api() plus the response headers — for the two month DELETEs, whose 204 carries the
 *  change batch in `X-Change-Batch` (2026-09-03 data-lifecycle spec §9). Same invalidation
 *  rule as api(): any non-GET drops the families its path can have moved. */
export async function apiWithHeaders<T>(
  path: string,
  options: RequestInit = {},
): Promise<{ data: T; headers: Headers }> {
  const method = (options.method ?? 'GET').toUpperCase()
  try {
    return await requestWithHeaders<T>(path, options)
  } finally {
    if (method !== 'GET') invalidateForMutation(path)
  }
}

// The change batch a logged write recorded (2026-09-25 polish spec §6.1–6.2, contracts C1/C2): the
// backend names it in this header and leaves the header off when the write recorded nothing. Read
// lower-case — Headers are case-insensitive, and the house has always read it this way.
const CHANGE_BATCH_HEADER = 'x-change-batch'

/** A logged write's answer: its body and the change batch it recorded (null when nothing changed). */
export interface Logged<T> {
  data: T
  batchId: string | null
}

/** apiWithHeaders + the X-Change-Batch header, lower-cased read (contract C2) — the one reader every
 *  logged client goes through, so an absent or blank header can only ever mean "nothing to undo".
 *  Same invalidation as api(): any non-GET drops the families its path can have moved. */
export async function apiLogged<T>(path: string, options: RequestInit = {}): Promise<Logged<T>> {
  const { data, headers } = await apiWithHeaders<T>(path, options)
  const batch = headers.get(CHANGE_BATCH_HEADER)?.trim() ?? ''
  return { data, batchId: batch === '' ? null : batch }
}

/** A logged DELETE (contract C2). A 204 has no body, so the answer is the batch alone — the id the
 *  row's Undo toast hands to POST /activity/batches/{id}/undo, null when nothing was recorded. */
export async function apiDeleteLogged(path: string): Promise<{ batchId: string | null }> {
  const { batchId } = await apiLogged<void>(path, { method: 'DELETE' })
  return { batchId }
}

async function request<T>(path: string, options: RequestInit): Promise<T> {
  return (await requestWithHeaders<T>(path, options)).data
}

async function requestWithHeaders<T>(
  path: string,
  options: RequestInit,
): Promise<{ data: T; headers: Headers }> {
  const headers: Record<string, string> = {
    // FormData bodies must NOT get a manual Content-Type: the browser writes
    // multipart/form-data with its boundary; a hand-set value breaks the upload.
    ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers as Record<string, string> | undefined),
  }
  const token = getToken()
  if (token) headers.Authorization = `Bearer ${token}`

  const signal = options.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(`/api/v1${path}`, { ...options, headers, signal })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new ApiError('Request timed out', 0)
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err // caller-initiated abort — not an API failure
    }
    throw new ApiError('Network error — is the server reachable?', 0)
  }

  // Older fetch stubs in this repo's tests build plain objects with no `headers`; a real
  // Response always has one. (Named resHeaders because `headers` above is the REQUEST's.)
  const resHeaders = res.headers ?? new Headers()
  // One "today" (2026-09-23 spec §K1): every /api response names the server's product day —
  // errors too, a 401 included — so it is read here, before anything else looks at the response.
  setServerToday(resHeaders.get(PRODUCT_TODAY_HEADER))

  if (res.status === 401 && !path.startsWith('/auth/login')) {
    expireSession()
    throw new ApiError('Session expired', 401)
  }
  if (!res.ok) {
    // HTTP/2 and /3 carry no reason phrase, so `statusText` is '' on every response the
    // production nginx serves — the status itself is the last-resort message.
    let detail = res.statusText || `HTTP ${res.status}`
    let code: string | undefined
    let info: Record<string, unknown> = {}
    try {
      // FastAPI errors use {detail} (a string, or an ARRAY for 422 validation errors, or a
      // coded object {code, message, …}); slowapi's 429 rate-limit body uses {error}
      const body = (await res.json()) as { detail?: unknown; error?: unknown }
      const raw = body.detail ?? body.error
      if (typeof raw === 'string') {
        detail = raw
      } else if (Array.isArray(raw)) {
        detail = raw.map((d) => (d as { msg?: string }).msg ?? 'Invalid input').join('; ')
      } else if (raw !== null && typeof raw === 'object' && typeof (raw as { code?: unknown }).code === 'string') {
        const { code: rawCode, message, ...rest } = raw as { code: string; message?: unknown }
        code = rawCode
        info = rest
        if (typeof message === 'string') detail = message
      }
    } catch {
      // non-JSON error body
    }
    throw new ApiError(detail, res.status, code, info)
  }
  // Sliding renewal (spec §10) hangs off any successful authenticated response. /auth/* is
  // excluded so the renew call cannot re-enter itself, and that covers /auth/me BY DESIGN,
  // not by accident: the mount-time identity check would otherwise renew on a bare page
  // load, and the first data fetch behind it renews anyway.
  if (token !== null && !path.startsWith('/auth/')) afterResponse?.()
  if (res.status === 204) return { data: undefined as T, headers: resHeaders }
  return { data: (await res.json()) as T, headers: resHeaders }
}
