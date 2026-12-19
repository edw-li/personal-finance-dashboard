// The SnapTrade round trip (2026-12-17 account connections spec §11.3): its portal is a full-page
// redirect, so the page that comes back is a fresh load that remembers nothing. One session flag says
// "we went to SnapTrade", for a new login or to reconnect login N, and when; the Connections page
// takes it on arrival and asks the server what arrived. The flag holds no token and no address: a
// word, a login's id and a time.

export const RETURNING_KEY = 'connections:returning'

/** A flag older than this is a trip abandoned long ago, not a return. */
export const RETURNING_TTL_MS = 30 * 60 * 1000

/** What the reader went to SnapTrade for. */
export type Returning = { kind: 'add' } | { kind: 'reconnect'; connectionId: number }

interface StoredFlag {
  kind: 'add' | 'reconnect'
  connection_id?: number
  at: number
}

/** Set just before the page leaves for SnapTrade's portal: a new login, or the reconnect of
 *  `connectionId`. */
export function markReturning(connectionId?: number): void {
  const flag: StoredFlag =
    connectionId === undefined
      ? { kind: 'add', at: Date.now() }
      : { kind: 'reconnect', connection_id: connectionId, at: Date.now() }
  sessionStorage.setItem(RETURNING_KEY, JSON.stringify(flag))
}

function readFlag(value: string): Returning | null {
  let flag: unknown
  try {
    flag = JSON.parse(value)
  } catch {
    return null
  }
  if (typeof flag !== 'object' || flag === null) return null
  const { kind, connection_id: id, at } = flag as Partial<StoredFlag>
  if (typeof at !== 'number' || !Number.isFinite(at)) return null
  const age = Date.now() - at
  if (age < 0 || age > RETURNING_TTL_MS) return null
  if (kind === 'add') return { kind: 'add' }
  if (kind === 'reconnect' && typeof id === 'number') return { kind: 'reconnect', connectionId: id }
  return null
}

/** Once per return: the flag is cleared as it is read, so a reload does not ask again. A flag it does
 *  not know, or one older than 30 minutes, is cleared and answers null. */
export function takeReturning(): Returning | null {
  const value = sessionStorage.getItem(RETURNING_KEY)
  if (value === null) return null
  sessionStorage.removeItem(RETURNING_KEY)
  return readFlag(value)
}

/** Where SnapTrade sends the reader back to: this server's own Connections page. */
export function snaptradeReturnUrl(): string {
  return `${window.location.origin}/connections`
}

/** What SnapTrade's portal says in the address it sends the reader back to: `status`, with
 *  `connection_id` after a sign-in that finished, or `error_code` after one that failed. */
export type PortalAnswer =
  | { status: 'success'; connection: string | null }
  | { status: 'error'; code: string | null }

/** The parameters the portal adds to the return address. */
export const PORTAL_PARAMS = ['status', 'connection_id', 'error_code', 'status_code'] as const

const PORTAL_STATUSES = ['SUCCESS', 'ERROR', 'ABANDONED']

/** Whether the address carries one of the portal's three words: only then are those parameters the
 *  portal's, to be read once and dropped from the address. */
export function fromPortal(params: URLSearchParams): boolean {
  return PORTAL_STATUSES.includes(params.get('status') ?? '')
}

/** The portal's answer, or null when the address carries none the page acts on (a portal left
 *  part-way says only that). A connection or a code of a shape SnapTrade does not give is not passed
 *  on: the address is whatever the browser was sent to. */
export function portalAnswer(params: URLSearchParams): PortalAnswer | null {
  const status = params.get('status')
  if (status === 'SUCCESS') {
    const connection = params.get('connection_id') ?? ''
    return { status: 'success', connection: /^[A-Za-z0-9-]{1,64}$/.test(connection) ? connection : null }
  }
  if (status === 'ERROR') {
    const code = params.get('error_code') ?? ''
    return { status: 'error', code: /^\d{1,6}$/.test(code) ? code : null }
  }
  return null
}
