import type {
  CategoryMapRow,
  CompareMonth,
  SpendingFeed,
  SpendingFeedAccount,
  SpendingFeedOverview,
  SpendingRule,
} from '../../../../api/spendingFeed'
import type { CategoryOut } from '../../../../types/api'

// Invented institutions, accounts, categories and figures for the Spending card's suites
// (spending-from-transactions spec §3.6): no real name, merchant, number or amount appears here.

const category = (id: number, name: string, sort_order: number, is_active = true): CategoryOut => ({
  id, name, slug: name.toLowerCase().replace(/\W+/g, '-'), sort_order, is_active, kind: 'living',
})

/** The reader's categories in their list order; Old Hobbies is retired. */
export const CATEGORIES: CategoryOut[] = [
  category(4, 'Groceries', 1),
  category(5, 'Dining', 2),
  category(6, 'Bills', 3),
  category(8, 'Old Hobbies', 4, false),
]

export function feedAccount(id: number, overrides: Partial<SpendingFeedAccount> = {}): SpendingFeedAccount {
  return {
    connection_account_id: id,
    connection_id: 2,
    institution_name: 'Example Bank',
    name: 'Everyday Checking',
    mask: '1234',
    kind: 'depository',
    subtype: 'checking',
    counts: true,
    by_default: true,
    default_counts: true,
    same_as: null,
    transactions: 412,
    oldest_on: '2025-01-03',
    newest_on: '2026-12-16',
    ...overrides,
  }
}

export function feed(overrides: Partial<SpendingFeed> = {}): SpendingFeed {
  return {
    connection_id: 2,
    institution_name: 'Example Bank',
    status: 'complete',
    read_at: '2026-12-17T14:00:00+00:00',
    detail: null,
    ...overrides,
  }
}

export function mapRow(overrides: Partial<CategoryMapRow> = {}): CategoryMapRow {
  return {
    pfc: 'FOOD_AND_DRINK_GROCERIES',
    primary: 'FOOD_AND_DRINK',
    primary_label: 'Food and drink',
    label: 'Food and drink · Groceries',
    target: 'category',
    category_id: 4,
    chosen_by: 'suggested',
    transactions: 96,
    ...overrides,
  }
}

export function rule(overrides: Partial<SpendingRule> = {}): SpendingRule {
  return {
    id: 3,
    match: 'merchant',
    pattern: 'example market',
    label: 'Example Market',
    target: 'category',
    category_id: 4,
    person_id: null,
    transactions: 31,
    ...overrides,
  }
}

/** A card with two counting accounts at one bank, a savings account that does not count, a list of
 *  three codes and two rules. */
export function spending(overrides: Partial<SpendingFeedOverview> = {}): SpendingFeedOverview {
  return {
    active: true,
    accounts: [
      feedAccount(7),
      feedAccount(8, { name: 'Example Card', mask: '9876', kind: 'credit', subtype: 'credit_card', transactions: 230, oldest_on: '2025-02-11' }),
      feedAccount(9, {
        name: 'Rainy Day Savings', mask: '5555', subtype: 'savings', counts: false, default_counts: false, transactions: 12, oldest_on: '2024-12-30',
      }),
    ],
    feeds: [feed()],
    category_map: [
      mapRow(),
      mapRow({ pfc: 'FOOD_AND_DRINK_RESTAURANT', label: 'Food and drink · Restaurant', category_id: 5, chosen_by: 'you', transactions: 40 }),
      mapRow({
        pfc: 'RENT_AND_UTILITIES_WATER', primary: 'RENT_AND_UTILITIES', primary_label: 'Rent and utilities',
        label: 'Rent and utilities · Water', target: null, category_id: null, transactions: 3,
      }),
    ],
    rules: [
      rule(),
      rule({ id: 4, match: 'text', pattern: 'city water', label: 'city water', category_id: 6, transactions: 2 }),
    ],
    counts: { transactions: 654, unplaced: 12, unplaced_months: ['2026-11-01', '2026-10-01'] },
    ...overrides,
  }
}

export function compareMonth(overrides: Partial<CompareMonth> = {}): CompareMonth {
  return {
    month: '2026-11-01',
    covered_from: '2025-01-03',
    transactions: 143,
    unplaced: 4,
    entered_total: '1252.00',
    feed_total: '1224.90',
    rows: [
      { category_id: 4, entered: '640.00', feed: '612.40' },
      { category_id: 5, entered: '212.00', feed: '212.50' },
      { category_id: 6, entered: '400.00', feed: '400.00' },
    ],
    ...overrides,
  }
}
