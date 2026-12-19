import type {
  ConnectionAccountOut,
  ConnectionOut,
  ConnectionsOverviewOut,
  CoverageRowOut,
  PortfolioLinkOut,
  PortfolioLinkPreviewOut,
  PreviewRowOut,
} from '../../../api/connections'
import type { AccountGroup, AccountOut, PersonOut, PortfolioAccountOut, SecurityOut } from '../../../types/api'

// Invented institutions, accounts and figures for the Account connections suites (spec §3.6): no real
// name, number or balance appears here.

export const PEOPLE: PersonOut[] = [
  { id: 1, name: 'Alex', is_primary: true },
  { id: 2, name: 'Sam', is_primary: false },
]

const account = (id: number, name: string, group: AccountGroup, extra: Partial<AccountOut> = {}): AccountOut => ({
  id, name, slug: name.toLowerCase().replace(/\W+/g, '-'), group, sort_order: id, is_active: true,
  is_component: false, parent_account_id: null, person_id: null, ...extra,
})

export const ACCOUNTS: AccountOut[] = [
  account(12, 'Everyday Checking', 'cash'),
  account(13, 'Rainy Day Savings', 'cash'),
  account(30, 'Example Plan', 'pre_tax'),
  account(33, 'Plan Traditional', 'pre_tax', { is_component: true, parent_account_id: 30 }),
  account(34, 'Plan Match', 'pre_tax', { is_component: true, parent_account_id: 30 }),
  account(21, 'Example Brokerage', 'taxable'),
  account(40, 'Example Loan', 'liability'),
]

export const COVERAGE: CoverageRowOut[] = [
  { account_id: 12, mechanism: 'synced', detail: 'Example Bank', rule: null },
  { account_id: 13, mechanism: 'manual', detail: null, rule: null },
  { account_id: 30, mechanism: 'derived', detail: 'Sum of its components', rule: null },
  { account_id: 33, mechanism: 'estimated', detail: 'Example Plan Total', rule: null },
  { account_id: 34, mechanism: 'estimated', detail: 'Example Plan Total', rule: null },
  { account_id: 21, mechanism: 'manual', detail: null, rule: null },
  { account_id: 40, mechanism: 'rule', detail: 'Changes by -50.00 each month', rule: { kind: 'monthly_step', amount: '-50.00' } },
]

export function external(id: number, overrides: Partial<ConnectionAccountOut> = {}): ConnectionAccountOut {
  return {
    id,
    name: 'Everyday Checking',
    official_name: null,
    mask: '1234',
    kind: 'depository',
    subtype: 'checking',
    currency: 'USD',
    is_gone: false,
    last_balance: '1500.25',
    last_balance_at: '2027-01-01T14:00:03+00:00',
    mapping: { mode: 'unmapped', account_id: null, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] },
    shares: null,
    portfolio_eligible: false,
    portfolio_holdings: null,
    portfolio: null,
    ...overrides,
  }
}

export function login(overrides: Partial<ConnectionOut> = {}): ConnectionOut {
  return {
    id: 1,
    provider: 'plaid',
    environment: 'production',
    institution_name: 'Example Bank',
    person_id: 1,
    status: 'active',
    status_detail: null,
    consent_expires_at: null,
    last_synced_at: '2027-01-01T14:00:03+00:00',
    created_at: '2026-12-18T02:11:00+00:00',
    accounts: [external(7, { mapping: { mode: 'direct', account_id: 12, invert_sign: false, holding_symbol: null, holding_less_loan: false, members: [] } })],
    ...overrides,
  }
}

/** A Portfolio link as the overview names it (portfolio positions spec §7.5): one account, active. */
export function portfolioLink(overrides: Partial<PortfolioLinkOut> = {}): PortfolioLinkOut {
  return {
    account: 'Example Taxable',
    rest_account: null,
    award_cost: 'close',
    status: 'active',
    paused_reason: null,
    problem: null,
    positions: 3,
    stand_ins: [],
    needs_choice: 0,
    applied_at: '2026-12-18T14:00:00+00:00',
    ...overrides,
  }
}

/** One preview row (spec §7.1): a public fund whose share count changes. */
export function previewRow(overrides: Partial<PreviewRowOut> = {}): PreviewRowOut {
  return {
    key: 'all:ACMT',
    part: 'all',
    account: 'Example Taxable',
    symbol: 'ACMT',
    name: 'Acme Total Market',
    ticker: 'ACMT',
    security_id: 7,
    new_security: false,
    public: true,
    status: 'shares',
    before: { shares: '10', avg_cost: '20.0000', cost: '200.00' },
    after: { shares: '12', avg_cost: '20.0000', cost: '240.00' },
    cost_source: 'reported',
    stand_in: null,
    carried: null,
    kept: false,
    realized: null,
    ...overrides,
  }
}

/** A preview that is ready, of one plain brokerage account, with nothing to say beyond its rows. */
export function preview(overrides: Partial<PortfolioLinkPreviewOut> = {}): PortfolioLinkPreviewOut {
  return {
    ready: true,
    reason: null,
    read_on: '2026-12-18',
    read_at: null,
    institution: 'Example Brokerage',
    account_name: 'Individual',
    account: 'Example Taxable',
    rest_account: null,
    award_cost: 'close',
    linked: false,
    new_accounts: [],
    awards: null,
    tiles: { same: 0, shares: 1, cost: 0, removed: 0, added: 0 },
    cost_before: '200.00',
    cost_after: '240.00',
    value_before: '250.00',
    value_after: '300.00',
    rows: [previewRow()],
    left_out: [],
    dividends_removed: 0,
    ...overrides,
  }
}

/** The answer when the account's holdings have not been read since the update. */
export const NOT_READY: PortfolioLinkPreviewOut = {
  ...preview(),
  ready: false,
  reason: 'Read balances now first: this account’s holdings have not been read since the update.',
  read_on: null,
  institution: null,
  account_name: null,
  account: null,
  award_cost: null,
  tiles: null,
  cost_before: null,
  cost_after: null,
  value_before: null,
  value_after: null,
  rows: [],
}

/** The Portfolio accounts (labels) and securities the page loads beside the overview. */
export const PORTFOLIO_ACCOUNTS: PortfolioAccountOut[] = [
  { id: 1, label: 'Example Taxable', person_id: 1 },
  { id: 2, label: 'Example Roth', person_id: 1 },
  { id: 3, label: 'Example ESPP', person_id: 1 },
  { id: 4, label: 'Example Awards', person_id: 1 },
]

const security = (id: number, ticker: string, name: string): SecurityOut => ({
  id, ticker, name, industry: null, holding_type: 'etf', is_manual_priced: false, is_active: true,
  annual_dividend: null, ex_div_date: null,
})

export const SECURITIES: SecurityOut[] = [
  security(7, 'ACMT', 'Acme Total Market'),
  security(8, 'ACMX', 'Acme Index Fund'),
  security(9, 'ACME', 'Acme Corp'),
]

export function overview(overrides: Partial<ConnectionsOverviewOut> = {}): ConnectionsOverviewOut {
  return {
    providers: {
      plaid: { configured: true, environment: 'production', items_used: 3, items_limit: 10, missing: [] },
      snaptrade: { configured: true, missing: [] },
    },
    auto_record: true,
    auto_record_spending: true,
    connections: [login()],
    coverage: COVERAGE,
    counts: { accounts: 6, synced: 1, estimated: 2, rule: 1, manual: 2 },
    last_run: null,
    runs: [],
    next_run_at: null,
    scheduler_running: true,
    attention: [],
    employer_ticker: null,
    ...overrides,
  }
}
