import { api } from './client'

// What a month's transactions come to, category by category, beside what the month's books hold
// (spending-from-transactions spec §7, §9.5). The Monthly update reads it after its own load and
// treats any failure, a 404 from an older backend included, as "nothing to add" (spec §11).

export interface SpendingProposalLine {
  category_id: number
  /** A decimal string; may be negative when refunds outweigh purchases. */
  value: string
  /** How many transactions it comes from. */
  count: number
  /** The month's stored amount for the category; null when there is none. */
  stored: string | null
}

export interface PersonValue {
  person_id: number
  value: string
}

export interface SpendingProposalTakeHome {
  /** Every pay deposit of the month. */
  value: string
  count: number
  /** The deposits that have a person. */
  by_person: PersonValue[]
  /** The deposits that have none yet. */
  unassigned_value: string
  unassigned_count: number
  /** The month's stored take-home; null with no cashflow row. */
  stored: string | null
  stored_by_person: PersonValue[]
}

export interface SpendingProposalSummary {
  transactions: number
  accounts: number
  unplaced: number
  unplaced_value: string
  not_counted: number
  /** Lines whose value is not the stored amount (spec §7). */
  differs: number
}

export interface SpendingProposal {
  month: string
  /** False when no linked login carries transactions: the wizard then shows nothing new. */
  active: boolean
  /** The job wrote the month's spending and nobody has saved or confirmed it since. */
  recorded_automatically: boolean
  /** The product day the job recorded it on; null when it did not. */
  recorded_on: string | null
  /** The 5th of the month after: the first day the job records it. */
  ready_on: string
  lines: SpendingProposalLine[]
  take_home: SpendingProposalTakeHome
  summary: SpendingProposalSummary
  /** Why the month is not yet whole, one sentence each. */
  waiting: string[]
}

export const getSpendingProposal = (month: string) =>
  api<SpendingProposal>(`/connections/months/${month}/spending`)
