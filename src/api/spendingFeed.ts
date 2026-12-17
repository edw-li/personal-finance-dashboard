import { api } from './client'

// Which linked accounts count as spending, how Plaid's categories become the reader's, and the
// reader's rules: the Connections page's Spending card (spending-from-transactions spec §9.1–§9.3,
// §9.6, §10). Money is a two-decimal string; dates are ISO days.

/** Where a transaction goes: one of the reader's categories, take-home pay, or nowhere. */
export type PlacementTarget = 'category' | 'take_home' | 'not_counted'

/** A login's transaction history: not ready, about 30 days, everything asked for, or never. */
export type FeedStatus = 'waiting' | 'recent' | 'complete' | 'none'

/** `merchant`: the merchant equals the pattern. `text`: the description contains it. */
export type RuleMatch = 'merchant' | 'text'

export interface SpendingFeedAccount {
  connection_account_id: number
  connection_id: number
  institution_name: string
  name: string
  mask: string | null
  kind: string
  subtype: string | null
  counts: boolean
  /** True when nothing overrides the account type's default. */
  by_default: boolean
  /** What the account counts as when the reader has said nothing: what `counts: null` goes back to. */
  default_counts: boolean
  /** The account this one stands behind: the same real account under another login, counted there
   *  (spec §6.1). Null for an account that is nobody's double. */
  same_as: number | null
  transactions: number
  oldest_on: string | null
  newest_on: string | null
}

export interface SpendingFeed {
  connection_id: number
  institution_name: string
  status: FeedStatus
  read_at: string | null
  /** One sentence when the last try failed. */
  detail: string | null
}

export interface CategoryMapRow {
  /** Plaid's detailed code: the row's key. */
  pfc: string
  primary: string
  /** The primary in words ("Food and drink"): the group's heading. */
  primary_label: string
  /** The code in words ("Food and drink · Groceries"). */
  label: string
  /** Null = ask the reader each time. */
  target: PlacementTarget | null
  category_id: number | null
  chosen_by: 'suggested' | 'you'
  /** How many stored transactions this row currently places. */
  transactions: number
}

export interface SpendingRule {
  id: number
  match: RuleMatch
  pattern: string
  /** The merchant or description as it was written; the pattern when none was kept. */
  label: string
  target: PlacementTarget
  category_id: number | null
  person_id: number | null
  transactions: number
}

export interface SpendingFeedOverview {
  /** False when no linked login carries transactions: every screen then behaves as before. */
  active: boolean
  accounts: SpendingFeedAccount[]
  feeds: SpendingFeed[]
  category_map: CategoryMapRow[]
  rules: SpendingRule[]
  counts: {
    transactions: number
    unplaced: number
    /** The months holding a transaction that needs the reader, newest first. */
    unplaced_months: string[]
  }
}

export interface CategoryMapIn {
  target: PlacementTarget | null
  category_id: number | null
}

export interface SpendingRuleIn {
  match: RuleMatch
  pattern: string
  label?: string | null
  target: PlacementTarget
  category_id: number | null
  person_id: number | null
}

export interface CompareRow {
  category_id: number
  /** What the month's books hold; null when the category has no amount that month. */
  entered: string | null
  /** What the transactions come to; null when none is placed there. */
  feed: string | null
}

export interface CompareMonth {
  month: string
  /** The earliest transaction day among counting accounts; null when there is none. */
  covered_from: string | null
  transactions: number
  unplaced: number
  entered_total: string
  feed_total: string
  rows: CompareRow[]
}

export function fetchSpendingFeed(): Promise<SpendingFeedOverview> {
  return api<SpendingFeedOverview>('/connections/spending')
}

/** `counts: null` puts the account back on its type's default. 404 for an account that is not read. */
export function putSpendingAccount(
  connectionAccountId: number,
  counts: boolean | null,
): Promise<SpendingFeedAccount> {
  return api<SpendingFeedAccount>(`/connections/spending/accounts/${connectionAccountId}`, {
    method: 'PUT',
    body: JSON.stringify({ counts }),
  })
}

/** Sets the row and marks it the reader's own. 422 `category_required`, `category_unknown`,
 *  `category_not_allowed`. */
export function putCategoryMap(pfc: string, body: CategoryMapIn): Promise<CategoryMapRow> {
  return api<CategoryMapRow>(`/connections/spending/category-map/${encodeURIComponent(pfc)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

/** Creates the rule, or replaces the one with the same match and pattern. 422 `pattern_too_short`. */
export function saveSpendingRule(body: SpendingRuleIn): Promise<SpendingRule> {
  return api<SpendingRule>('/connections/spending/rules', { method: 'POST', body: JSON.stringify(body) })
}

/** 204. */
export function deleteSpendingRule(id: number): Promise<void> {
  return api<void>(`/connections/spending/rules/${id}`, { method: 'DELETE' })
}

/** The last `months` ended months that have entered spending, newest first: read-only. */
export function fetchSpendingCompare(months = 6): Promise<{ months: CompareMonth[] }> {
  return api<{ months: CompareMonth[] }>(`/connections/spending/compare?months=${months}`)
}
