import { describe, expect, it } from 'vitest'
import type { ConnectionAccountOut, ConnectionOut, CoverageRowOut } from '../../../api/connections'
import type { AccountGroup, AccountOut } from '../../../types/api'
import { coverageGroups, directTargets, splitTargets } from './targets'

const account = (id: number, name: string, group: AccountGroup, extra: Partial<AccountOut> = {}): AccountOut => ({
  id, name, slug: name.toLowerCase().replace(/\W+/g, '-'), group, sort_order: id, is_active: true,
  is_component: false, parent_account_id: null, person_id: null, ...extra,
})

// An invented roster: a checking account, a plan whose parent is derived from two components, a
// brokerage, a card, and a retired savings account (absent from coverage, which lists active ones).
const ACCOUNTS: AccountOut[] = [
  account(1, 'Everyday Checking', 'cash'),
  account(2, 'Old Savings', 'cash', { is_active: false }),
  account(10, 'Example Plan', 'pre_tax'),
  account(11, 'Plan Traditional', 'pre_tax', { is_component: true, parent_account_id: 10 }),
  account(12, 'Plan Match', 'pre_tax', { is_component: true, parent_account_id: 10 }),
  account(20, 'Example Brokerage', 'taxable'),
  account(30, 'Example Card', 'liability'),
]
const COVERAGE: CoverageRowOut[] = [
  { account_id: 1, mechanism: 'synced', detail: 'Example Bank', rule: null },
  { account_id: 10, mechanism: 'derived', detail: 'Sum of its components', rule: null },
  { account_id: 11, mechanism: 'manual', detail: null, rule: null },
  { account_id: 12, mechanism: 'manual', detail: null, rule: null },
  { account_id: 20, mechanism: 'manual', detail: null, rule: null },
  { account_id: 30, mechanism: 'rule', detail: null, rule: { kind: 'carry_forward', amount: null } },
]

function external(id: number, mapping: Partial<ConnectionAccountOut['mapping']>): ConnectionAccountOut {
  return {
    id, name: `External ${id}`, official_name: null, mask: null, kind: 'depository', subtype: null, currency: 'USD',
    is_gone: false, last_balance: null, last_balance_at: null,
    mapping: { mode: 'unmapped', account_id: null, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [], ...mapping },
    shares: null, portfolio_eligible: false, portfolio_holdings: null, portfolio: null,
  }
}

function logins(...accounts: ConnectionAccountOut[]): ConnectionOut[] {
  return [{
    id: 1, provider: 'plaid', environment: 'production', institution_name: 'Example Bank', person_id: null,
    status: 'active', status_detail: null, consent_expires_at: null, last_synced_at: null,
    created_at: '2026-12-18T02:11:00+00:00', accounts,
  }]
}

const ids = (groups: { accounts: AccountOut[] }[]) => groups.flatMap((g) => g.accounts.map((a) => a.id))

describe('directTargets', () => {
  it('lists active accounts in roster order and grouping, derived parents and retired accounts left out', () => {
    const groups = directTargets(ACCOUNTS, COVERAGE, logins(external(7, {})), 7)
    expect(groups.map((g) => g.label)).toEqual(['Cash', 'Pre-tax', 'Taxable', 'Liabilities'])
    expect(ids(groups)).toEqual([1, 11, 12, 20, 30])
  })

  it('leaves out a member of another account’s split', () => {
    const split = external(8, { mode: 'split', members: [{ account_id: 11, kind: 'pre_tax' }, { account_id: 12, kind: 'employer_match' }] })
    expect(ids(directTargets(ACCOUNTS, COVERAGE, logins(external(7, {}), split), 7))).toEqual([1, 20, 30])
  })

  it('lets several external accounts fill one dashboard account', () => {
    const other = external(8, { mode: 'direct', account_id: 1 })
    expect(ids(directTargets(ACCOUNTS, COVERAGE, logins(external(7, {}), other), 7))).toContain(1)
  })
})

describe('splitTargets', () => {
  it('leaves out derived parents, another account’s direct target and another split’s members', () => {
    const direct = external(8, { mode: 'direct', account_id: 20 })
    const split = external(9, { mode: 'split', members: [{ account_id: 1, kind: 'none' }, { account_id: 30, kind: 'none' }] })
    expect(ids(splitTargets(ACCOUNTS, COVERAGE, logins(external(7, {}), direct, split), 7))).toEqual([11, 12])
  })

  it('keeps this account’s own members', () => {
    const own = external(7, { mode: 'split', members: [{ account_id: 11, kind: 'pre_tax' }, { account_id: 12, kind: 'employer_match' }] })
    expect(ids(splitTargets(ACCOUNTS, COVERAGE, logins(own), 7))).toEqual([1, 11, 12, 20, 30])
  })
})

describe('coverageGroups', () => {
  it('walks coverage in the roster’s order and grouping, derived parents included', () => {
    const groups = coverageGroups(ACCOUNTS, COVERAGE)
    expect(groups.map((g) => g.label)).toEqual(['Cash', 'Pre-tax', 'Taxable', 'Liabilities'])
    expect(groups.flatMap((g) => g.rows.map((r) => [r.account.id, r.coverage.mechanism, r.nested]))).toEqual([
      [1, 'synced', false],
      [10, 'derived', false],
      [11, 'manual', true],
      [12, 'manual', true],
      [20, 'manual', false],
      [30, 'rule', false],
    ])
  })
})
