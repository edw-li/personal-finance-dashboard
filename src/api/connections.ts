import { api } from './client'

// Account connections (2026-12-17 spec §10): the types and one function per route, key for key with
// the contract — the backend is written against the same sentences. Money is a decimal string, dates
// are ISO, timestamps ISO with an offset. Nothing here is a secret: link tokens are short-lived and
// single use, live only in the call that asked for them, and are never stored.

// The calls that wait on a provider (the exchange, SnapTrade's reconcile, a refresh, a remove and a
// read of every login): the server gives each provider call 30 s and some make several, so the caller's
// signal REPLACES the client's 15 s default, as prices.ts does for its refresh.
const PROVIDER_TIMEOUT_MS = 120_000

const providerCall = () => ({ signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) })

export type ConnectionProvider = 'plaid' | 'snaptrade'
export type ConnectionEnvironment = 'production' | 'sandbox'
export type ConnectionStatus = 'active' | 'needs_reconnect' | 'error' | 'removed'
export type MappingMode = 'unmapped' | 'direct' | 'split' | 'ignored'
/** What goes into a split member. The first five divide a retirement plan's total by contribution
 *  source; `espp` and `rest` are the two halves of a split by ESPP shares. */
export type SplitKind = 'pre_tax' | 'roth' | 'after_tax' | 'employer_match' | 'none' | 'espp' | 'rest'
export type CoverageMechanism = 'synced' | 'estimated' | 'rule' | 'manual' | 'derived'
export type RuleKind = 'carry_forward' | 'monthly_step'

export interface PlaidProviderOut {
  configured: boolean
  environment: ConnectionEnvironment
  /** Plaid logins of the production environment ever created here, removed ones included. Always sent. */
  items_used: number
  items_limit: number
  missing: string[]
}

export interface SnaptradeProviderOut {
  configured: boolean
  missing: string[]
}

export interface SplitMember {
  account_id: number
  kind: SplitKind
}

export interface AccountMappingOut {
  mode: MappingMode
  account_id: number | null
  invert_sign: boolean
  members: SplitMember[]
}

/** The last reading's arithmetic for a split by ESPP shares: every figure is the server's. */
export interface SharesPreviewOut {
  /** The employer's ticker the count is of. */
  symbol: string
  /** ISO date of the reading. */
  read_on: string
  /** Shares of `symbol` the account held, a plain decimal string. */
  units: string
  /** Per share, a decimal string; null when the account holds none. */
  price: string | null
  /** The reader's unsold ESPP lot shares as of `read_on`. */
  lot_units: string
  /** The shares counted as ESPP: the smaller of `units` and `lot_units`. */
  espp_units: string
  /** Money, two places: what the ESPP account would be given. */
  espp_value: string
  /** Money, two places: what the other account would be given. */
  rest_value: string
  /** The lots say more shares than the account holds. */
  short: boolean
}

/** One account the provider lists under a login. `last_balance` is the raw provider value. */
export interface ConnectionAccountOut {
  id: number
  name: string
  official_name: string | null
  mask: string | null
  kind: string
  subtype: string | null
  currency: string | null
  is_gone: boolean
  last_balance: string | null
  last_balance_at: string | null
  mapping: AccountMappingOut
  /** Null unless this is a brokerage (snaptrade) account whose newest reading carries a share count
   *  of the employer's stock. Present whether or not the account is split yet, so the dialog can show
   *  the arithmetic before anything is saved. */
  shares: SharesPreviewOut | null
}

export interface ConnectionOut {
  id: number
  provider: ConnectionProvider
  environment: ConnectionEnvironment
  institution_name: string
  person_id: number | null
  status: ConnectionStatus
  status_detail: string | null
  consent_expires_at: string | null
  last_synced_at: string | null
  created_at: string
  accounts: ConnectionAccountOut[]
}

export interface AccountRuleOut {
  kind: RuleKind
  amount: string | null
}

export interface CoverageRowOut {
  account_id: number
  mechanism: CoverageMechanism
  detail: string | null
  rule: AccountRuleOut | null
}

export interface CoverageCountsOut {
  /** Active accounts, derived parents left out. */
  accounts: number
  synced: number
  estimated: number
  rule: number
  manual: number
}

export interface SyncRunConnectionOut {
  connection_id: number
  provider: ConnectionProvider
  institution_name: string
  ok: boolean
  accounts: number
  error: string | null
  /** What the login's transactions read did (spending-from-transactions spec §9.7): null for a login
   *  whose transactions are not read (SnapTrade, or a read from before the feed existed). */
  transactions: SyncRunTransactionsOut | null
}

export interface SyncRunTransactionsOut {
  added: number
  changed: number
  removed: number
  error: string | null
}

export interface SyncRunMonthOut {
  month: string
  action: string
  detail: string | null
  batch_id: string | null
}

/** One run of the daily read (spec §7 step 9). */
export interface SyncRunOut {
  at: string
  trigger: string
  ok: boolean
  duration_ms: number
  connections: SyncRunConnectionOut[]
  month: SyncRunMonthOut | null
  /** What the spending recorder did (spending-from-transactions spec §8): null when it is off or had
   *  nothing to say. */
  spending: SyncRunSpendingOut | null
  error: string | null
}

/** The recorder's result, shaped as the run's `month` key is. */
export interface SyncRunSpendingOut {
  month: string
  action: 'recorded' | 'refreshed' | 'none'
  detail: string
  batch_id: string | null
}

export interface ConnectionsOverviewOut {
  providers: { plaid: PlaidProviderOut; snaptrade: SnaptradeProviderOut }
  auto_record: boolean
  /** Whether the job records last month's spending on the 5th (spending-from-transactions spec §10.6). */
  auto_record_spending: boolean
  connections: ConnectionOut[]
  coverage: CoverageRowOut[]
  counts: CoverageCountsOut
  last_run: SyncRunOut | null
  runs: SyncRunOut[]
  next_run_at: string | null
  scheduler_running: boolean
  /** What needs the reader, one sentence each without its full stop: the list Data health says too. */
  attention: string[]
  /** The employer's ticker (Settings → Plan assumptions → ESPP ticker), or null when it is not set. */
  employer_ticker: string | null
}

export type PlaidLinkMode = 'bank' | 'investment' | 'update'

export interface PlaidExchangeIn {
  public_token: string
  institution_id: string | null
  institution_name: string | null
  person_id: number | null
  confirm_duplicate: boolean
}

export type AccountMappingIn =
  | { mode: 'direct'; account_id: number; invert_sign?: boolean }
  | { mode: 'split'; invert_sign?: boolean; members: readonly SplitMember[] }
  | { mode: 'ignored' }
  | { mode: 'unmapped' }

export type AccountRuleIn = { kind: 'carry_forward' } | { kind: 'monthly_step'; amount: string }

export function fetchConnections(): Promise<ConnectionsOverviewOut> {
  return api<ConnectionsOverviewOut>('/connections')
}

/** How many things on the Connections page need the reader: the length of the overview's
 *  `attention`, without the rest of it. The sidebar's read, made from every page. */
export function fetchConnectionsAttention(): Promise<{ count: number }> {
  return api<{ count: number }>('/connections/attention')
}

/** 409 `plaid_not_configured`, 409 `plaid_limit_reached` for a new login at the limit. */
export function createPlaidLinkToken(body: {
  mode: PlaidLinkMode
  connection_id?: number
}): Promise<{ link_token: string; expiration: string | null }> {
  return api('/connections/plaid/link-token', { method: 'POST', body: JSON.stringify(body) })
}

/** 201 with the new login; 409 `duplicate_institution` (with `connection_id`) unless confirmed. */
export function exchangePlaidToken(body: PlaidExchangeIn): Promise<ConnectionOut> {
  return api<ConnectionOut>('/connections/plaid/exchange', {
    method: 'POST',
    body: JSON.stringify(body),
    ...providerCall(),
  })
}

/** The portal URL, valid for minutes: the page goes there at once. */
export function snaptradePortal(body: { return_url: string; connection_id?: number }): Promise<{ redirect_uri: string }> {
  return api('/connections/snaptrade/portal', { method: 'POST', body: JSON.stringify(body) })
}

export function reconcileSnaptrade(): Promise<{ added: number; connections: ConnectionOut[] }> {
  return api('/connections/snaptrade/reconcile', { method: 'POST', ...providerCall() })
}

export function refreshConnection(id: number): Promise<ConnectionOut> {
  return api<ConnectionOut>(`/connections/${id}/refresh`, { method: 'POST', ...providerCall() })
}

export function patchConnection(id: number, body: { person_id: number | null }): Promise<ConnectionOut> {
  return api<ConnectionOut>(`/connections/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}

/** 204. A 502 means the provider could not be reached and the login was kept. */
export function removeConnection(id: number): Promise<void> {
  return api<void>(`/connections/${id}`, { method: 'DELETE', ...providerCall() })
}

/** The run record; 409 `sync_busy`. */
export function syncConnections(): Promise<SyncRunOut> {
  return api<SyncRunOut>('/connections/sync', { method: 'POST', ...providerCall() })
}

export interface ConnectionSettingsOut {
  auto_record: boolean
  auto_record_spending: boolean
}

/** Each switch is optional and a left-out one is untouched; the answer carries both. */
export function putConnectionSettings(body: Partial<ConnectionSettingsOut>): Promise<ConnectionSettingsOut> {
  return api('/connections/settings', { method: 'PUT', body: JSON.stringify(body) })
}

/** The external account as the overview lists it; 422 with its own sentence for a refused target. */
export function putAccountMapping(externalAccountId: number, body: AccountMappingIn): Promise<ConnectionAccountOut> {
  return api<ConnectionAccountOut>(`/connections/accounts/${externalAccountId}/mapping`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export function putAccountRule(
  accountId: number,
  body: AccountRuleIn,
): Promise<{ account_id: number; kind: RuleKind; amount: string | null }> {
  return api(`/connections/rules/${accountId}`, { method: 'PUT', body: JSON.stringify(body) })
}

/** 204, also when no rule exists. */
export function deleteAccountRule(accountId: number): Promise<void> {
  return api<void>(`/connections/rules/${accountId}`, { method: 'DELETE' })
}
