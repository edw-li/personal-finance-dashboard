import { api } from './client'
import type { OwnerScope } from './netWorth'
import type { TransactionOut } from '../types/api'

// Portfolio › Manage › Positions (2026-12-18 portfolio positions spec §8): one line per holding,
// grouped by Portfolio account. A linked account's lines are kept up to date from its brokerage at
// every read; the reader's own figures, a holding left off the page and a stand-in ticker are the
// link's settings, written here. Decimals arrive as strings, as everywhere on the wire. These routes
// are not change-logged (the server's module says so): a link's settings come back through the same
// dialog that set them.

/** Which of a link's Portfolio accounts a group is: the one account, or the ESPP shares and the rest of
 *  an awards account (§5.4). */
export type PositionLinkRole = 'account' | 'espp' | 'rest'

/** `paused`; `current` when a reading was applied within 72 hours with no problem; else `stale`. */
export type PositionLinkStatus = 'current' | 'stale' | 'paused'

export interface PositionLinkOut {
  connection_account_id: number
  institution: string
  account_name: string
  role: PositionLinkRole
  status: PositionLinkStatus
  read_at: string | null
  /** The paused reason or the problem, as a sentence. */
  detail: string | null
}

export type PositionRowKind = 'linked' | 'typed'

/** Where a line's shares come from (§8.1). */
export type PositionSource = 'reported' | 'stand_in' | 'espp' | 'rest' | 'typed'

/** Where a line's cost comes from (§5.5), or `typed`. */
export type PositionCostSource = 'reported' | 'lots' | 'carried' | 'none' | 'typed'

/** What a line would hold with no figure of the reader's. */
export interface PositionFiguresOut {
  shares: string
  avg_cost: string | null
  cost: string
}

/** A figure the reader set: its value, the product day it was set, the keep tick, and the day it
 *  lapses (null when kept). */
export interface OwnFigureOut {
  value: string
  on: string
  keep: boolean
  until: string | null
}

/** The plan fund a stand-in is shown for: its units at the read's price, and the stand-in's quote. */
export interface StandsForOut {
  symbol: string
  name: string | null
  units: string
  price: string | null
  quote: string | null
}

export interface PositionLastChangeOut {
  at: string
  text: string
  detail: string | null
}

export interface PositionRowOut {
  key: string
  kind: PositionRowKind
  position_id: number | null
  security_id: number | null
  ticker: string | null
  name: string | null
  shares: string | null
  avg_cost: string | null
  cost_basis: string | null
  source: PositionSource
  cost_source: PositionCostSource
  left_off: boolean
  needs_choice: boolean
  missing_since: string | null
  priced_by_read: boolean
  follows: PositionFiguresOut | null
  own_shares: OwnFigureOut | null
  own_cost: OwnFigureOut | null
  stands_for: StandsForOut | null
  held: string | null
  lot_units: string | null
  last_change: PositionLastChangeOut | null
  /** The ledger rows behind a typed line; empty for a linked one. */
  transactions: TransactionOut[]
}

/** A holding the page leaves out: the account's cash position. */
export interface PositionLeftOutOut {
  symbol: string
  name: string | null
  value: string | null
}

export interface PositionGroupOut {
  account: string
  portfolio_account_id: number
  link: PositionLinkOut | null
  holdings: number
  left_off: number
  cost_basis: string
  left_out: PositionLeftOutOut[]
  rows: PositionRowOut[]
}

export type PositionChangeKind =
  | 'linked'
  | 'unlinked'
  | 'paused'
  | 'added'
  | 'removed'
  | 'shares'
  | 'cost'
  | 'lapsed'
  | 'set'

export interface PositionChangeOut {
  id: number
  at: string
  account: string
  ticker: string | null
  kind: PositionChangeKind
  text: string
  detail: string | null
}

export interface PositionsOut {
  groups: PositionGroupOut[]
  /** The newest 50 lines over the groups shown, newest first. */
  changes: PositionChangeOut[]
}

/** A figure to follow, or the reader's own (`value` > 0 for shares, ≥ 0 per share for a cost). */
export type SharesPatch = { mode: 'follow' } | { mode: 'own'; value: string; keep: boolean }

/** `carried` sets a carried cost as of today (a dollar total), and is the only mode a carried cost
 *  takes besides `follow`; `own` is a cost per share and is refused for a carried cost. */
export type CostPatch =
  | { mode: 'follow' }
  | { mode: 'own'; value: string; keep: boolean }
  | { mode: 'carried'; value: string }

export interface PositionPatch {
  shares?: SharesPatch
  cost?: CostPatch
  /** A security's ticker; "" shows the holding as itself. */
  shown_as?: string
  left_off?: boolean
}

export function fetchPositions(owner: OwnerScope = null): Promise<PositionsOut> {
  return api<PositionsOut>(`/portfolio/positions${owner === null ? '' : `?owner=${owner}`}`)
}

/** Answers the position as GET's row. 409 `sync_busy` while a read runs. */
export function patchPosition(id: number, body: PositionPatch): Promise<PositionRowOut> {
  return api<PositionRowOut>(`/portfolio/positions/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}

/** Removes a holding the brokerage no longer lists, at once. 204. */
export function deletePosition(id: number): Promise<void> {
  return api<void>(`/portfolio/positions/${id}`, { method: 'DELETE' })
}
