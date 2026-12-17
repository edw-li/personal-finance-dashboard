import type { BankTransaction, BankTransactionsPage } from '../../api/bankTransactions'
import type { CategoryOut, PersonOut } from '../../types/api'

// Invented institutions, merchants, categories and figures for the transactions suites (spec §3.6): no
// real name, number or amount appears here.

export const PEOPLE: PersonOut[] = [
  { id: 1, name: 'Alex', is_primary: true },
  { id: 2, name: 'Sam', is_primary: false },
]

const category = (id: number, name: string, sort_order: number, extra: Partial<CategoryOut> = {}): CategoryOut => ({
  id, name, slug: name.toLowerCase().replace(/\W+/g, '-'), sort_order, is_active: true, kind: 'living', ...extra,
})

/** Out of order on purpose: the select offers them by sort_order. Hobbies is retired. */
export const CATEGORIES: CategoryOut[] = [
  category(5, 'Dining', 2),
  category(4, 'Groceries', 1),
  category(6, 'Bills', 3),
  category(9, 'Hobbies', 4, { is_active: false }),
]

export const CHECKING = {
  connection_account_id: 7,
  institution_name: 'Example Bank',
  name: 'Everyday Checking',
  mask: '1234',
}

let nextId = 9000

/** A feed transaction placed by the category list as suggested, at Example Market. */
export function txn(overrides: Partial<BankTransaction> = {}): BankTransaction {
  nextId += 1
  return {
    id: nextId,
    source: 'feed',
    spent_on: '2026-11-28',
    posted_on: '2026-11-29',
    description: 'EXAMPLE MARKET 0042',
    merchant: 'Example Market',
    amount: '54.10',
    currency: null,
    account: CHECKING,
    plaid_category: 'Food and drink · Groceries',
    placement: { target: 'category', category_id: 4, person_id: null, how: 'suggested', rule_id: null },
    decided: false,
    rule_offer: { match: 'merchant', pattern: 'example market', label: 'Example Market' },
    ...overrides,
  }
}

/** One the reader must place. */
export function unplaced(overrides: Partial<BankTransaction> = {}): BankTransaction {
  return txn({
    description: 'EXAMPLE HARDWARE 17',
    merchant: 'Example Hardware',
    plaid_category: 'Other · Other',
    placement: { target: null, category_id: null, person_id: null, how: 'none', rule_id: null },
    rule_offer: { match: 'merchant', pattern: 'example hardware', label: 'Example Hardware' },
    ...overrides,
  })
}

/** A pay deposit: money in, Plaid's sign negative. */
export function payDeposit(overrides: Partial<BankTransaction> = {}): BankTransaction {
  return txn({
    description: 'EXAMPLE CORP PAYROLL',
    merchant: 'Example Corp Payroll',
    amount: '-2600.00',
    plaid_category: 'Income · Salary',
    placement: { target: 'take_home', category_id: null, person_id: 1, how: 'suggested', rule_id: null },
    rule_offer: { match: 'merchant', pattern: 'example corp payroll', label: 'Example Corp Payroll' },
    ...overrides,
  })
}

/** One the reader added by hand. */
export function byHand(overrides: Partial<BankTransaction> = {}): BankTransaction {
  return txn({
    source: 'hand',
    spent_on: '2026-11-12',
    posted_on: '2026-11-12',
    description: 'Cash at the farmers market',
    merchant: null,
    amount: '25.00',
    account: null,
    plaid_category: null,
    placement: { target: 'category', category_id: 4, person_id: null, how: 'you', rule_id: null },
    decided: true,
    rule_offer: null,
    ...overrides,
  })
}

export function page(items: BankTransaction[], overrides: Partial<BankTransactionsPage> = {}): BankTransactionsPage {
  return {
    month: '2026-11-01',
    first_month: '2026-01-01',
    last_month: '2026-12-01',
    total: items.length,
    counts: { all: 143, unplaced: 4, not_counted: 21, counted: 118 },
    items,
    ...overrides,
  }
}
