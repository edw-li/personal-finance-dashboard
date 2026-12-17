import { api } from './client'
import type { PlacementTarget, RuleMatch } from './spendingFeed'

// The transactions the linked accounts report, each with where it goes and who decided that
// (spending-from-transactions spec §9.4). "Transaction" alone already means a portfolio trade in
// this codebase, so these are bank transactions in code and "transactions" on screen.

/** The list's tabs: everything, what needs the reader, what is left out, what is counted. */
export type TransactionState = 'all' | 'unplaced' | 'not_counted' | 'counted'

/** Who placed it: the reader, a rule, the category list (chosen or still suggested), the
 *  account's switch, its currency, or nobody yet. */
export type PlacementHow = 'you' | 'rule' | 'list' | 'suggested' | 'account' | 'currency' | 'none'

export interface Placement {
  /** Null = needs the reader. */
  target: PlacementTarget | null
  category_id: number | null
  person_id: number | null
  how: PlacementHow
  rule_id: number | null
  /** The placing rule in words (its merchant or description as written); null unless a rule placed it. */
  rule_label?: string | null
}

/** The rule the reader could make from a transaction. */
export interface RuleOffer {
  match: RuleMatch
  pattern: string
  label: string
}

export interface BankTransaction {
  id: number
  /** `hand`: the reader added it; it has no account and can be edited and removed. */
  source: 'feed' | 'hand'
  spent_on: string
  posted_on: string
  description: string
  merchant: string | null
  /** Positive = money out; a refund or a deposit is negative. */
  amount: string
  /** Null is read as US dollars. */
  currency: string | null
  account: {
    connection_account_id: number
    institution_name: string
    name: string
    mask: string | null
  } | null
  /** Plaid's category in words; null for one added by hand. */
  plaid_category: string | null
  placement: Placement
  /** True when the reader's own choice is stored on it. */
  decided: boolean
  rule_offer: RuleOffer | null
}

export interface BankTransactionsPage {
  month: string
  /** The months that have any transaction; both null when none is stored. */
  first_month: string | null
  last_month: string | null
  /** How many match the filters. */
  total: number
  /** The tabs' numbers: they ignore every filter but the month. */
  counts: Record<TransactionState, number>
  items: BankTransaction[]
}

export interface TransactionsQuery {
  /** A first of month; left out, the newest month that has a transaction. */
  month?: string
  state?: TransactionState
  categoryId?: number
  takeHome?: boolean
  connectionAccountId?: number
  q?: string
  limit?: number
  offset?: number
}

export interface PlaceIn {
  /** Null clears the reader's choice: the rules and the list place it again. */
  target: PlacementTarget | null
  category_id: number | null
  person_id: number | null
  /** Also make (or replace) the rule the transaction offers. */
  remember: boolean
}

export interface HandTransactionIn {
  spent_on: string
  description: string
  /** Positive for money spent; negative for a refund; never zero. */
  amount: string
  target: PlacementTarget
  category_id: number | null
  person_id: number | null
}

export function fetchBankTransactions(query: TransactionsQuery = {}): Promise<BankTransactionsPage> {
  const params = new URLSearchParams()
  if (query.month !== undefined) params.set('month', query.month)
  if (query.state !== undefined && query.state !== 'all') params.set('state', query.state)
  if (query.categoryId !== undefined) params.set('category_id', String(query.categoryId))
  if (query.takeHome === true) params.set('take_home', 'true')
  if (query.connectionAccountId !== undefined) {
    params.set('connection_account_id', String(query.connectionAccountId))
  }
  const q = query.q?.trim() ?? ''
  if (q !== '') params.set('q', q)
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  if (query.offset !== undefined && query.offset > 0) params.set('offset', String(query.offset))
  const search = params.toString()
  return api<BankTransactionsPage>(`/connections/transactions${search === '' ? '' : `?${search}`}`)
}

/** Sets or clears the reader's choice. `also_placed` is how many OTHER transactions a remembered
 *  rule now places. 409 `not_placeable`; 422 `nothing_to_remember` and the category codes. */
export function placeBankTransaction(
  id: number,
  body: PlaceIn,
): Promise<{ transaction: BankTransaction; also_placed: number }> {
  return api(`/connections/transactions/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
}

/** 201 with the transaction. 422 `amount_zero`. */
export function addBankTransaction(body: HandTransactionIn): Promise<BankTransaction> {
  return api<BankTransaction>('/connections/transactions', { method: 'POST', body: JSON.stringify(body) })
}

/** 409 `not_yours` for a transaction that came from a feed. */
export function editBankTransaction(id: number, body: HandTransactionIn): Promise<BankTransaction> {
  return api<BankTransaction>(`/connections/transactions/${id}`, { method: 'PUT', body: JSON.stringify(body) })
}

/** 204; 409 `not_yours` for a transaction that came from a feed. */
export function removeBankTransaction(id: number): Promise<void> {
  return api<void>(`/connections/transactions/${id}`, { method: 'DELETE' })
}
