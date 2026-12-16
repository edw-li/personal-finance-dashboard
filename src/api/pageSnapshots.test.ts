import { beforeEach, describe, expect, it } from 'vitest'
import { invalidateForMutation } from './client'
import { netWorthKey, SPENDING_SNAPSHOT, seedNetWorth, seedSpending } from './pageSnapshots'
import { clearSnapshots, getSnapshot, isSeeded, setSnapshot } from './snapshotCache'
import type { NetWorthSnapshot, SpendingSnapshot } from './pageSnapshots'

beforeEach(() => clearSnapshots())

// Shapes only: what the seed carries is the payload Overview already holds, by reference.
const wealth = { ts: { months: ['2026-01-01'] }, summary: { net_worth: '10.00' } } as unknown as NetWorthSnapshot
const spending = { matrix: { months: ['2026-01-01'] }, yearly: { years: [] } } as unknown as SpendingSnapshot

describe('page snapshot keys', () => {
  it('spells the net-worth key by grain, owner and viewed month', () => {
    expect(netWorthKey('monthly', null, null)).toBe('net-worth:monthly:all:latest')
    expect(netWorthKey('quarterly', 2, '2026-03-01')).toBe('net-worth:quarterly:2:2026-03-01')
    expect(netWorthKey('monthly', 'joint', null)).toBe('net-worth:monthly:joint:latest')
    expect(SPENDING_SNAPSHOT).toBe('spending')
  })

  // The key used to be spelled `networth:`, a family no save names, so a balance save left the
  // page's old snapshot standing and the next visit opened on it. A seed would have done the same.
  it('sits in the family a balance save drops, as a seed for it does', () => {
    setSnapshot(netWorthKey('monthly', null, null), wealth)
    seedNetWorth(2, wealth)
    setSnapshot(SPENDING_SNAPSHOT, spending)
    invalidateForMutation('/net-worth/snapshots')
    expect(getSnapshot(netWorthKey('monthly', null, null))).toBeUndefined()
    expect(getSnapshot(netWorthKey('monthly', 2, null))).toBeUndefined()
    expect(isSeeded(netWorthKey('monthly', 2, null))).toBe(false)
    expect(getSnapshot(SPENDING_SNAPSHOT)).toBeUndefined()
  })
})

describe('seeding from Overview', () => {
  it("seeds Net worth's monthly, latest view for the owner the answers are for, and no other", () => {
    seedNetWorth(2, wealth)
    expect(getSnapshot(netWorthKey('monthly', 2, null))).toEqual(wealth)
    expect(isSeeded(netWorthKey('monthly', 2, null))).toBe(true)
    // A different owner, a viewed month or the quarterly grain is a different request: no seed.
    expect(getSnapshot(netWorthKey('monthly', null, null))).toBeUndefined()
    expect(getSnapshot(netWorthKey('monthly', 2, '2026-01-01'))).toBeUndefined()
    expect(getSnapshot(netWorthKey('quarterly', 2, null))).toBeUndefined()
  })

  it("seeds Spending's matrix and rollup pair, without the coverage Overview fetched beside them", () => {
    seedSpending({ ...spending, coverage: { balances: [] } } as unknown as SpendingSnapshot)
    expect(getSnapshot(SPENDING_SNAPSHOT)).toEqual(spending)
    expect(isSeeded(SPENDING_SNAPSHOT)).toBe(true)
  })

  it("leaves a page's own snapshot alone", () => {
    const own = { ...wealth, summary: { net_worth: '11.00' } }
    setSnapshot(netWorthKey('monthly', null, null), own)
    seedNetWorth(null, wealth)
    expect(getSnapshot(netWorthKey('monthly', null, null))).toBe(own)
    expect(isSeeded(netWorthKey('monthly', null, null))).toBe(false)
  })
})
