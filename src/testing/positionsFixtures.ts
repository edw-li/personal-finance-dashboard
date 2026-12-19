import type {
  PositionGroupOut,
  PositionLinkOut,
  PositionRowOut,
  PositionsOut,
} from '../api/positions'
import type { SecurityOut, TransactionOut } from '../types/api'

// Portfolio › Manage › Positions fixtures (2026-12-18 portfolio positions spec §8.1). Invented names
// and figures only (spec §2.6): "Example Brokerage", the employer's stock ACME, plan funds PLN1/PLN2,
// public tickers ACMT/ACMX. Every row variant §10.1 describes appears once.

export const SECURITIES: SecurityOut[] = [
  { id: 1, ticker: 'ACME', name: 'Acme Corp', industry: null, holding_type: 'stock', is_manual_priced: false, is_active: true, annual_dividend: null, ex_div_date: null },
  { id: 7, ticker: 'ACMT', name: 'Acme Total Market', industry: null, holding_type: 'etf', is_manual_priced: false, is_active: true, annual_dividend: null, ex_div_date: null },
  { id: 8, ticker: 'ACMX', name: 'Acme Extended Market', industry: null, holding_type: 'etf', is_manual_priced: false, is_active: true, annual_dividend: null, ex_div_date: null },
]

/** A linked row with every optional part empty; each fixture below states what it adds. */
export function linkedRow(over: Partial<PositionRowOut> = {}): PositionRowOut {
  return {
    key: 'p12',
    kind: 'linked',
    position_id: 12,
    security_id: 7,
    ticker: 'ACMT',
    name: 'Acme Total Market',
    shares: '12.000000',
    avg_cost: '20.5000',
    cost_basis: '246.00',
    source: 'reported',
    cost_source: 'reported',
    left_off: false,
    needs_choice: false,
    missing_since: null,
    priced_by_read: false,
    follows: { shares: '12.000000', avg_cost: '20.5000', cost: '246.00' },
    own_shares: null,
    own_cost: null,
    stands_for: null,
    held: null,
    lot_units: null,
    last_change: { at: '2026-12-17T14:00:00Z', text: 'Shares 10 → 12', detail: 'Example Brokerage reported' },
    transactions: [],
    ...over,
  }
}

export function link(over: Partial<PositionLinkOut> = {}): PositionLinkOut {
  return {
    connection_account_id: 9,
    institution: 'Example Brokerage',
    account_name: 'Individual',
    role: 'account',
    status: 'current',
    read_at: '2026-12-18T14:00:00Z',
    detail: null,
    ...over,
  }
}

/** Reported by the brokerage, shares and cost. */
export const REPORTED = linkedRow()

/** Both figures the reader's own: the shares until the 1st, the cost kept. Priced from the read. */
export const OWN = linkedRow({
  key: 'p13',
  position_id: 13,
  security_id: 8,
  ticker: 'ACMX',
  name: 'Acme Extended Market',
  shares: '15.000000',
  avg_cost: '30.0000',
  cost_basis: '450.00',
  priced_by_read: true,
  follows: { shares: '12.000000', avg_cost: '25.0000', cost: '300.00' },
  own_shares: { value: '15.000000', on: '2026-12-10', keep: false, until: '2027-01-01' },
  own_cost: { value: '30.0000000000', on: '2026-12-10', keep: true, until: null },
  last_change: null,
})

/** Left off the page: it has no ledger row, so no figures of its own, only what it would hold. */
export const LEFT_OFF = linkedRow({
  key: 'p14',
  position_id: 14,
  security_id: 1,
  ticker: 'ACME',
  name: 'Acme Corp',
  shares: null,
  avg_cost: null,
  cost_basis: null,
  left_off: true,
  follows: { shares: '3.000000', avg_cost: '40.0000', cost: '120.00' },
  last_change: null,
})

/** A plan fund shown as a public one: 100 units × $15 ÷ $50 = 30 shares, its cost carried. */
export const STAND_IN = linkedRow({
  key: 'p20',
  position_id: 20,
  security_id: 8,
  ticker: 'ACMX',
  name: 'Acme Extended Market',
  shares: '30.000000',
  avg_cost: '45.0000',
  cost_basis: '1350.00',
  source: 'stand_in',
  cost_source: 'carried',
  follows: { shares: '30.000000', avg_cost: '45.0000', cost: '1350.00' },
  stands_for: { symbol: 'PLN1', name: 'Example Plan Fund One', units: '100.000000', price: '15.0000', quote: '50.0000' },
  last_change: { at: '2026-12-16T14:00:00Z', text: 'Cost $1,300.00 → $1,350.00', detail: 'A contribution of 3.333 units at $15.00' },
})

/** A plan fund with no usable ticker: no row until the reader chooses what to show it as. */
export const NEEDS_CHOICE = linkedRow({
  key: 'p21',
  position_id: 21,
  security_id: null,
  ticker: null,
  name: 'Example Plan Fund Two',
  shares: null,
  avg_cost: null,
  cost_basis: null,
  source: 'reported',
  cost_source: 'carried',
  needs_choice: true,
  follows: null,
  last_change: null,
})

/** The employer's stock divided by the ESPP lots: 80 of the 120 held, at what was paid. */
export const ESPP_PART = linkedRow({
  key: 'p30',
  position_id: 30,
  security_id: 1,
  ticker: 'ACME',
  name: 'Acme Corp',
  shares: '80.000000',
  avg_cost: '42.5000',
  cost_basis: '3400.00',
  source: 'espp',
  cost_source: 'lots',
  follows: { shares: '80.000000', avg_cost: '42.5000', cost: '3400.00' },
  held: '120.000000',
  lot_units: '80.000000',
  last_change: null,
})

/** …and the 40 award shares left, at the close on each vest day. */
export const REST_PART = linkedRow({
  key: 'p31',
  position_id: 31,
  security_id: 1,
  ticker: 'ACME',
  name: 'Acme Corp',
  shares: '40.000000',
  avg_cost: '50.0000',
  cost_basis: '2000.00',
  source: 'rest',
  cost_source: 'carried',
  follows: { shares: '40.000000', avg_cost: '50.0000', cost: '2000.00' },
  held: '120.000000',
  lot_units: '80.000000',
  last_change: null,
})

/** Award shares kept at no cost (counted as income when they vested). */
export const REST_NO_COST = linkedRow({
  ...REST_PART,
  key: 'p32',
  position_id: 32,
  avg_cost: '0.0000',
  cost_basis: '0.00',
  cost_source: 'none',
  follows: { shares: '40.000000', avg_cost: '0.0000', cost: '0.00' },
})

/** No longer listed by the brokerage since an earlier day: kept until a whole read confirms it. */
export const MISSING = linkedRow({
  key: 'p33',
  position_id: 33,
  missing_since: '2026-12-16',
  last_change: null,
})

export function txn(over: Partial<TransactionOut> = {}): TransactionOut {
  return {
    id: 51,
    security_id: 7,
    account: 'Example Typed',
    type: 'buy',
    txn_date: null,
    shares: '10.000000',
    price: '20.0000',
    fees: null,
    split_factor: null,
    sort_index: 0,
    source: 'ui',
    notes: null,
    ...over,
  }
}

/** A typed line backed by one undated buy: edited here. */
export const TYPED_SINGLE: PositionRowOut = {
  ...linkedRow(),
  key: 't5-7',
  kind: 'typed',
  position_id: null,
  security_id: 7,
  ticker: 'ACMT',
  name: 'Acme Total Market',
  shares: '10.000000',
  avg_cost: '20.0000',
  cost_basis: '200.00',
  source: 'typed',
  cost_source: 'typed',
  follows: null,
  last_change: null,
  transactions: [txn()],
}

/** A typed line backed by dated trades: edited on Transactions. */
export const TYPED_MULTI: PositionRowOut = {
  ...TYPED_SINGLE,
  key: 't5-8',
  security_id: 8,
  ticker: 'ACMX',
  name: 'Acme Extended Market',
  shares: '6.000000',
  avg_cost: '25.0000',
  cost_basis: '150.00',
  transactions: [
    txn({ id: 52, security_id: 8, txn_date: '2026-03-02', shares: '8.000000', price: '25.0000' }),
    txn({ id: 53, security_id: 8, type: 'sell', txn_date: '2026-06-01', shares: '2.000000', price: '30.0000' }),
  ],
}

export function group(over: Partial<PositionGroupOut> = {}): PositionGroupOut {
  return {
    account: 'Example Taxable',
    portfolio_account_id: 3,
    link: link(),
    holdings: 2,
    left_off: 1,
    cost_basis: '696.00',
    left_out: [{ symbol: 'CASHX', name: 'Core Money Market', value: '250.00' }],
    rows: [LEFT_OFF, REPORTED, OWN],
    ...over,
  }
}

export const TAXABLE = group()

export const PLAN = group({
  account: 'Example Plan',
  portfolio_account_id: 4,
  link: link({ connection_account_id: 10, account_name: 'Retirement Plan', status: 'stale', read_at: '2026-12-12T14:00:00Z' }),
  holdings: 1,
  left_off: 0,
  cost_basis: '1350.00',
  left_out: [],
  rows: [STAND_IN, NEEDS_CHOICE],
})

export const ESPP = group({
  account: 'Example ESPP',
  portfolio_account_id: 6,
  link: link({ connection_account_id: 11, account_name: 'Stock Plan', role: 'espp' }),
  holdings: 1,
  left_off: 0,
  cost_basis: '3400.00',
  left_out: [],
  rows: [ESPP_PART],
})

export const AWARDS = group({
  account: 'Example Awards',
  portfolio_account_id: 7,
  link: link({
    connection_account_id: 11,
    account_name: 'Stock Plan',
    role: 'rest',
    status: 'paused',
    detail: 'The books were restored from a snapshot. Review this link to start it again.',
  }),
  holdings: 2,
  left_off: 0,
  cost_basis: '2246.00',
  left_out: [],
  rows: [REST_PART, MISSING],
})

export const TYPED = group({
  account: 'Example Typed',
  portfolio_account_id: 5,
  link: null,
  holdings: 2,
  left_off: 0,
  cost_basis: '350.00',
  left_out: [],
  rows: [TYPED_SINGLE, TYPED_MULTI],
})

export const POSITIONS: PositionsOut = {
  groups: [AWARDS, ESPP, PLAN, TAXABLE, TYPED],
  changes: [
    { id: 41, at: '2026-12-17T14:00:00Z', account: 'Example Taxable', ticker: 'ACMT', kind: 'shares', text: 'Shares 10 → 12', detail: 'Example Brokerage reported' },
    { id: 40, at: '2026-12-01T14:00:00Z', account: 'Example Taxable', ticker: 'ACMX', kind: 'lapsed', text: 'Your share count lapsed', detail: 'Follows Example Brokerage again' },
    { id: 39, at: '2026-11-20T14:00:00Z', account: 'Example Plan', ticker: null, kind: 'linked', text: 'Linked to Example Brokerage', detail: null },
  ],
}
