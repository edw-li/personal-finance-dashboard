import { api, apiReadOnly } from './client'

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
 *  source; `espp` and `rest` are the two halves of a split by ESPP shares, and `holding` and `rest` the
 *  two halves of a split by a holding. */
export type SplitKind = 'pre_tax' | 'roth' | 'after_tax' | 'employer_match' | 'none' | 'espp' | 'holding' | 'rest'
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
  /** The symbol a split by a holding divides by; null for every other mapping. */
  holding_symbol: string | null
  /** A split by a holding takes what is borrowed on margin out of the holding's row; false for every
   *  other mapping. */
  holding_less_loan: boolean
}

/** One symbol of the newest reading that carries holdings, divided as a split by a holding would
 *  divide it: every figure is the server's, with the account's sign applied. */
export interface HoldingOut {
  symbol: string
  name: string | null
  /** Shares held, a plain decimal string. */
  units: string
  /** Per share, a decimal string. */
  price: string
  /** Money, two places: what the holding's account would be given. */
  value: string
  /** Money, two places: what the other account would be given. */
  rest: string
  /** The two figures with what is borrowed on margin taken out of the holding; null when the reading
   *  has no cash figure. */
  value_less_loan: string | null
  rest_less_loan: string | null
}

/** What a split by a holding's dialog shows (spec §8.6). `read_on` is null and `holdings` empty when no
 *  reading carries holdings yet; `loan` is null when the reading has no cash figure. Only symbols that
 *  divide are listed, largest value first; `unvalued` names the symbols the reading holds that could
 *  not be divided (no count, or no usable price), so "held, not valued" is told from "not held". */
export interface AccountHoldingsOut {
  read_on: string | null
  loan: string | null
  holdings: HoldingOut[]
  unvalued: string[]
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
  /** A SnapTrade account that is not a card or loan kind: it can keep Portfolio accounts up to date
   *  (portfolio positions spec §7.5). */
  portfolio_eligible: boolean
  /** Holdings in its newest reading, cash positions left out; null when none was read. */
  portfolio_holdings: number | null
  /** The Portfolio link, or null when the account keeps none. */
  portfolio: PortfolioLinkOut | null
}

export type PortfolioLinkStatus = 'active' | 'paused'
export type AwardCost = 'close' | 'none'
/** `all`, or the two parts the employer's stock in an awards account is divided into (spec §5.4). */
export type PositionPart = 'all' | 'espp' | 'rest'
export type CostSource = 'reported' | 'lots' | 'carried' | 'none'

/** What the overview says about an account's Portfolio link (spec §7.5). */
export interface PortfolioLinkOut {
  /** The Portfolio account label it keeps. */
  account: string
  /** An awards link's second label, for the shares that are not ESPP; null otherwise. */
  rest_account: string | null
  award_cost: AwardCost
  status: PortfolioLinkStatus
  paused_reason: string | null
  /** Set when the last read could not be applied. */
  problem: string | null
  positions: number
  /** The tickers shown in place of a fund with no public quote. */
  stand_ins: string[]
  needs_choice: number
  applied_at: string | null
}

/** One holding the reader chose something for; every field but the two keys is optional. */
export interface PortfolioPositionIn {
  part: PositionPart
  symbol: string
  /** '' means "itself". */
  shown_as?: string
  left_off?: boolean
  /** A carried cost in dollars, a decimal string. */
  cost?: string
}

/** A typed position no longer held that stays as a typed row. */
export interface PortfolioKeepIn {
  account: string
  security_id: number
}

/** The body of the preview and of the save (spec §7.1): the same body saves what it previewed. */
export interface PortfolioLinkIn {
  account: string
  rest_account?: string | null
  award_cost?: AwardCost
  positions?: PortfolioPositionIn[]
  /** Null (or left out) is the default: none on a first link, all of them on a linked account. */
  keep?: PortfolioKeepIn[] | null
}

export type PreviewRowStatus =
  | 'same'
  | 'shares'
  | 'cost'
  | 'added'
  | 'removed'
  | 'left_off'
  | 'needs_choice'
  | 'unvalued'

/** A row's figures before or after: shares, average cost per share and the cost basis, decimals. */
export interface PreviewFiguresOut {
  shares: string
  avg_cost: string | null
  cost: string
}

/** A holding shown as another ticker: the plan's units and price, their value, and the stand-in's quote. */
export interface PreviewStandInOut {
  units: string
  price: string | null
  value: string | null
  quote: string | null
  /** Chosen by the preview, not by the reader (first link only). */
  suggested: boolean
}

/** A deposit a carried cost used; `on` null for units no deposit explains. */
export interface PreviewCarriedPartOut {
  on: string | null
  units: string
  of: string | null
  close: string | null
  cost: string
}

export interface PreviewCarriedOut {
  /** The typed cost it starts from, or null. */
  before: string | null
  added: string
  estimate: boolean
  parts: PreviewCarriedPartOut[]
}

export interface PreviewRowOut {
  /** `{part}:{symbol}`. */
  key: string
  part: PositionPart
  account: string
  symbol: string
  name: string | null
  /** Null when the holding needs a choice. */
  ticker: string | null
  security_id: number | null
  new_security: boolean
  public: boolean
  status: PreviewRowStatus
  /** The fold of every row under that ticker in that account; null when none. */
  before: PreviewFiguresOut | null
  after: PreviewFiguresOut | null
  cost_source: CostSource | null
  stand_in: PreviewStandInOut | null
  carried: PreviewCarriedOut | null
  /** A removed row kept as a typed row. */
  kept: boolean
  /** The realized gain a removed row carries, when it is not zero. */
  realized: string | null
}

export interface PreviewLotOut {
  purchase_date: string
  units: string
  price: string
  cost: string
}

export interface PreviewAwardsOut {
  ticker: string
  held: string
  lot_units: string
  lots: PreviewLotOut[]
  /** Whether the vests were read from the brokerage's activity list. */
  deposits_read: boolean
}

export interface PreviewTilesOut {
  same: number
  shares: number
  cost: number
  removed: number
  added: number
}

export interface PreviewLeftOutOut {
  symbol: string
  name: string | null
  value: string | null
}

/** What a link would change today (spec §7.1). With `ready` false, `reason` says why and every
 *  other field is empty or null. */
export interface PortfolioLinkPreviewOut {
  ready: boolean
  reason: string | null
  read_on: string | null
  read_at: string | null
  institution: string | null
  account_name: string | null
  account: string | null
  rest_account: string | null
  award_cost: AwardCost | null
  linked: boolean
  /** Labels the save would create. */
  new_accounts: string[]
  awards: PreviewAwardsOut | null
  tiles: PreviewTilesOut | null
  cost_before: string | null
  cost_after: string | null
  value_before: string | null
  value_after: string | null
  rows: PreviewRowOut[]
  left_out: PreviewLeftOutOut[]
  dividends_removed: number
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
  | {
      mode: 'split'
      invert_sign?: boolean
      members: readonly SplitMember[]
      /** A split by a holding only: the symbol it divides by, and whether the loan comes out of it. */
      holding_symbol?: string
      holding_less_loan?: boolean
    }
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

/** Read SnapTrade's logins now. `named` is the connection its portal named in the return address,
 *  when the page has just come back: `already_linked` then says which of the reader's logins that
 *  was, when it is one they had before (SnapTrade signs in to it again instead of making a new one). */
export function reconcileSnaptrade(
  named?: string | null,
): Promise<{ added: number; already_linked: number | null; connections: ConnectionOut[] }> {
  return api('/connections/snaptrade/reconcile', {
    method: 'POST',
    ...(named == null ? {} : { body: JSON.stringify({ connection_id: named }) }),
    ...providerCall(),
  })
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

/** The newest reading's holdings, each divided as a split by a holding would divide it; 404 for an
 *  unknown account. Read each time the dialog opens: nothing keeps it. */
export function fetchAccountHoldings(externalAccountId: number): Promise<AccountHoldingsOut> {
  return api<AccountHoldingsOut>(`/connections/accounts/${externalAccountId}/holdings`)
}

/** What linking the account with these choices would change today (portfolio positions spec §7.1).
 *  It writes nothing, so it goes through apiReadOnly: a preview runs on every choice in the dialog
 *  and must not cost every page its instant paint. 422 with a sentence for a refused choice. */
export function previewPortfolioLink(externalAccountId: number, body: PortfolioLinkIn): Promise<PortfolioLinkPreviewOut> {
  return apiReadOnly<PortfolioLinkPreviewOut>(`/connections/accounts/${externalAccountId}/portfolio/preview`, body)
}

/** Links (or re-reviews) the account with the body last previewed; the account as the overview lists
 *  it. 409 `sync_busy` while a read runs, 409 when not ready, 422 with a sentence. */
export function putPortfolioLink(externalAccountId: number, body: PortfolioLinkIn): Promise<ConnectionAccountOut> {
  return api<ConnectionAccountOut>(`/connections/accounts/${externalAccountId}/portfolio`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

/** Stops keeping the account's Portfolio accounts up to date (spec §7.4): `keep` leaves the rows as
 *  typed rows, `restore` puts back the rows from before the link. */
export function deletePortfolioLink(externalAccountId: number, rows: 'keep' | 'restore'): Promise<ConnectionAccountOut> {
  return api<ConnectionAccountOut>(`/connections/accounts/${externalAccountId}/portfolio?rows=${rows}`, {
    method: 'DELETE',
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
