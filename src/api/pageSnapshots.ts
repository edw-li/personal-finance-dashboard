import { seedSnapshot } from './snapshotCache'
import type { OwnerScope } from './netWorth'
import type { NetWorthSummary, NetWorthTimeseries, SpendingMatrix, SpendingYearly } from '../types/api'

// The snapshot keys and shapes of the pages Overview links into, in a module with no page in it:
// Overview seeds them from the answers it already holds (2026-12-15 design idea 5), and importing
// the keys from the pages would pull each page's whole chunk into Overview's.
//
// What is seeded, and why only this: a seed must be the destination's very own request, same
// endpoint and same parameters, or the destination would paint a number its own load can disagree
// with. Net worth: Overview's wealth group asks for the monthly timeseries and the latest summary
// for its owner, which is exactly what Net worth asks for on arrival with no month in the URL, so
// that pair seeds the key for that owner (and only paints when Net worth opens on that owner).
// Spending: Overview's spending group asks for the matrix and the yearly rollup with no
// parameters, exactly Spending's pair. Portfolio is NOT seeded: its snapshot is thirteen feeds
// painted as one, and Overview holds three of them (one, dividends, asked for without the owner),
// so a seed could only paint a page with empty ledgers and allocations that read as "nothing here".

/** Net worth's page snapshot: the timeseries and the summary, one pair. */
export interface NetWorthSnapshot {
  ts: NetWorthTimeseries
  summary: NetWorthSummary
}

/** Keyed by the fetch parameters: flipping granularity, owner or the VIEWED month is a different
 *  snapshot. `null` month is "the latest", the summary asked for without a month. The prefix is the
 *  family client.ts's invalidation map names, so a balance save drops every one of these. */
export function netWorthKey(
  granularity: 'monthly' | 'quarterly',
  owner: OwnerScope,
  month: string | null,
): string {
  return `net-worth:${granularity}:${owner ?? 'all'}:${month ?? 'latest'}`
}

/** Spending's page snapshot: the matrix and the yearly rollup, neither of which takes a parameter. */
export interface SpendingSnapshot {
  matrix: SpendingMatrix
  yearly: SpendingYearly
}

export const SPENDING_SNAPSHOT = 'spending'

/** From Overview's wealth group: `fetchTimeseries('monthly', owner)` and `fetchSummary(owner)`,
 *  byte for byte the requests Net worth makes for its monthly, latest view of that owner. */
export function seedNetWorth(owner: OwnerScope, wealth: NetWorthSnapshot): void {
  seedSnapshot(netWorthKey('monthly', owner, null), { ts: wealth.ts, summary: wealth.summary })
}

/** From Overview's spending group: `fetchMatrix()` and `fetchYearly()`, Spending's own pair. */
export function seedSpending(spending: SpendingSnapshot): void {
  seedSnapshot(SPENDING_SNAPSHOT, { matrix: spending.matrix, yearly: spending.yearly })
}
