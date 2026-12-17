import { describe, expect, it } from 'vitest'
import type { FlowsPartOut, SpendingMatrix } from '../../types/api'
import {
  activeBudgetBook,
  budgetEntryState,
  budgetMonthRows,
  budgetsOpeningMonthIndex,
  budgetsOver,
  countOver,
} from './budgetOver'

// The Budget card's month, rows and over-count, pulled out of BudgetPanel so the Spending page's
// Budgets tab can say "N over" before the card has ever mounted (2026-12-16 secondary tabs §5).
// Invented categories and figures only.

const MONTHS = ['2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01']

function category(id: number, is_active = true) {
  return { id, name: `Category ${id}`, slug: `c${id}`, sort_order: id, is_active, kind: 'living' as const }
}

function matrix(series: { values: (string | null)[]; budgets: (string | null)[]; active?: boolean }[]): SpendingMatrix {
  return {
    months: MONTHS,
    categories: series.map((s, i) => category(i + 1, s.active ?? true)),
    series: series.map((s, i) => ({ category_id: i + 1, values: s.values, budgets: s.budgets })),
    totals: MONTHS.map(() => '0'),
    net_pay: MONTHS.map(() => null),
    savings_rate: MONTHS.map(() => null),
    four_pct_rule: MONTHS.map(() => null),
    total_budget: MONTHS.map(() => null),
  }
}

function flows(month: string, spending: FlowsPartOut['spending']): FlowsPartOut {
  return {
    month, spending, spending_entered: spending !== 'missing', spending_saved_on: null,
    take_home_entered: true, due_on: '2026-10-15', overdue_from: '2026-10-16', overdue: false,
  }
}

// Sep: one category over (120 > 100), one under (40 < 50), one with no budget.
const BOOK = matrix([
  { values: ['10', '10', '10', '120'], budgets: [null, null, '100', '100'] },
  { values: ['10', '10', '10', '40'], budgets: [null, null, '50', '50'] },
  { values: ['10', '10', '10', '999'], budgets: [null, null, null, null] },
])
const AFTER_SEP = { currentMonth: '2026-10-01', today: '2026-10-20' }

describe('activeBudgetBook', () => {
  it('keeps only the active categories’ series', () => {
    const book = activeBudgetBook(matrix([
      { values: [null, null, null, null], budgets: [null, null, null, '1'] },
      { values: [null, null, null, null], budgets: [null, null, null, '1'], active: false },
    ]))
    expect(book.series.map((s) => s.category_id)).toEqual([1])
    expect(book.months).toBe(MONTHS)
  })
})

describe('budgetsOpeningMonthIndex', () => {
  it('opens where the budgets are when nothing is picked or pinned', () => {
    expect(budgetsOpeningMonthIndex(BOOK, { monthIndex: null, pinned: null, defaultIndex: 0, currentMonth: '2026-10-01' })).toBe(3)
  })

  it('prefers a pin only while no month is picked', () => {
    expect(budgetsOpeningMonthIndex(BOOK, { monthIndex: null, pinned: '2026-08-01', defaultIndex: 0, currentMonth: '2026-10-01' })).toBe(2)
    expect(budgetsOpeningMonthIndex(BOOK, { monthIndex: 1, pinned: '2026-08-01', defaultIndex: 0, currentMonth: '2026-10-01' })).toBe(3)
  })

  it('falls back to the page’s default when no month has a budget', () => {
    const none = matrix([{ values: [null, null, null, null], budgets: [null, null, null, null] }])
    expect(budgetsOpeningMonthIndex(none, { monthIndex: null, pinned: null, defaultIndex: 1, currentMonth: '2026-10-01' })).toBe(1)
  })
})

describe('budgetEntryState', () => {
  it('reads a month in progress as such, without consulting the flows', () => {
    expect(budgetEntryState('2026-10-01', '2026-10-20', [flows('2026-10-01', 'missing')])).toEqual({
      inProgress: true, flows: undefined, partlyEntered: false, notEntered: false,
    })
  })

  it('reads an ended month’s missing or partial spending from the flows', () => {
    expect(budgetEntryState('2026-09-01', '2026-10-20', [flows('2026-09-01', 'missing')])).toMatchObject({ notEntered: true, partlyEntered: false })
    expect(budgetEntryState('2026-09-01', '2026-10-20', [flows('2026-09-01', 'partial')])).toMatchObject({ notEntered: false, partlyEntered: true })
    expect(budgetEntryState('2026-09-01', '2026-10-20', undefined)).toMatchObject({ notEntered: false, partlyEntered: false })
  })
})

describe('budgetMonthRows', () => {
  it('reads each active category’s spend, budget, since and progress at the month', () => {
    const rows = budgetMonthRows(BOOK, 3)
    expect(rows.map((r) => [r.category.id, r.spent, r.budget, r.since, r.progress?.over ?? null])).toEqual([
      [1, '120', '100', '2026-08-01', true],
      [2, '40', '50', '2026-08-01', false],
      [3, '999', null, null, null],
    ])
  })

  it('leaves retired categories out', () => {
    const book = matrix([
      { values: [null, null, null, '5'], budgets: [null, null, null, '1'] },
      { values: [null, null, null, '5'], budgets: [null, null, null, '1'], active: false },
    ])
    expect(budgetMonthRows(book, 3).map((r) => r.category.id)).toEqual([1])
  })
})

describe('countOver', () => {
  it('counts the rows over their budget, never an unbudgeted one', () => {
    expect(countOver(budgetMonthRows(BOOK, 3))).toBe(1)
    expect(countOver(budgetMonthRows(BOOK, 0))).toBe(0)
  })
})

describe('budgetsOver', () => {
  it('counts the categories over budget in the month the card opens on', () => {
    expect(budgetsOver(BOOK, { monthIndex: null, pinned: null, defaultIndex: 0, ...AFTER_SEP })).toEqual({ over: 1, month: '2026-09-01', entered: true })
  })

  it('reads the picked month when there is one', () => {
    expect(budgetsOver(BOOK, { monthIndex: 2, pinned: null, defaultIndex: 0, ...AFTER_SEP })).toEqual({ over: 0, month: '2026-08-01', entered: true })
  })

  it('reads the month a write pinned, as the card does', () => {
    expect(budgetsOver(BOOK, { monthIndex: null, pinned: '2026-08-01', defaultIndex: 0, ...AFTER_SEP })).toEqual({ over: 0, month: '2026-08-01', entered: true })
  })

  it('says when the month’s spending is not entered', () => {
    expect(budgetsOver(BOOK, { monthIndex: null, pinned: null, defaultIndex: 0, flowsDue: [flows('2026-09-01', 'missing')], ...AFTER_SEP }))
      .toEqual({ over: 1, month: '2026-09-01', entered: false })
  })

  it('answers null when the card has no month to show', () => {
    const none = matrix([{ values: [null, null, null, null], budgets: [null, null, null, null] }])
    expect(budgetsOver(none, { monthIndex: null, pinned: null, defaultIndex: -1, ...AFTER_SEP })).toBeNull()
  })
})
