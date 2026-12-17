import { api } from './client'

// What the server would record for a month's 1st, account by account, and where each figure comes
// from (account connections spec §8, §10.4). The Monthly update reads it after its own load and
// treats any failure, a 404 from an older backend included, as "nothing to add" (spec §12).

/** Where a row's value comes from (spec §8.2, first match wins). */
export type ProposalSource = 'synced' | 'estimated' | 'rule' | 'carried' | 'none'

export interface ProposalRow {
  account_id: number
  source: ProposalSource
  /** A decimal string; null for a `none` row, which has no value. */
  value: string | null
  reading_date: string | null
  /** The institution names, the plan total, or the rule in words. */
  label: string | null
  /** Why a row expected to be read was not ("No reading yet from Example Brokerage"). */
  note: string | null
  /** The month's stored balance for the account; null when there is none. */
  stored: string | null
}

export interface ProposalSummary {
  synced: number
  estimated: number
  rule: number
  carried: number
  none: number
  /** Synced, estimated or rule rows whose stored value is not the proposal's. */
  differs: number
}

export interface MonthProposal {
  month: string
  /** False when nothing is linked and no rule exists: the wizard then shows nothing new. */
  active: boolean
  recorded_automatically: boolean
  window_end: string
  rows: ProposalRow[]
  summary: ProposalSummary
}

export const getMonthProposal = (month: string) =>
  api<MonthProposal>(`/connections/months/${month}`)
