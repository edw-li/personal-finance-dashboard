import { isPartialMonth } from '../../charts/partial'
import type { CategoryOut, FlowsPartOut, SpendingMatrix } from '../../types/api'
import { budgetProgress, type BudgetProgress } from '../../utils/spending'
import { budgetSinceIndex, budgetsOpeningIndex } from './budgetMonth'

// The Budget card's month, rows and over-count (spec §4.2, 2026-09-23 spec §B5, §T12), pure.
// BudgetPanel draws them; the Spending page reads the same answer for its Budgets tab's "N over"
// (2026-12-16 secondary tabs §5) before the card has ever mounted.

/** The meters show ACTIVE categories only, so the month rules read the same set: an archived
 *  category's budget neither opens a month nor keeps the seed away. */
export function activeBudgetBook(matrix: SpendingMatrix): Pick<SpendingMatrix, 'months' | 'series'> {
  const activeIds = new Set(matrix.categories.filter((c) => c.is_active).map((c) => c.id))
  return {
    months: matrix.months,
    series: matrix.series.filter((s) => activeIds.has(s.category_id)),
  }
}

/** Where the card opens with nothing picked: the pin after a write (it lives only while nothing
 *  is picked — a pick drops it, and so does Back), else where the budgets are, else the page's
 *  focus month. */
export function budgetsOpeningMonthIndex(matrix: SpendingMatrix, { monthIndex, pinned, defaultIndex, currentMonth }: {
  monthIndex: number | null
  pinned: string | null
  defaultIndex: number
  currentMonth: string
}): number {
  const pinnedIndex = pinned === null ? -1 : matrix.months.indexOf(pinned)
  return monthIndex === null && pinnedIndex >= 0
    ? pinnedIndex
    : (budgetsOpeningIndex(activeBudgetBook(matrix), currentMonth) ?? defaultIndex)
}

export interface BudgetEntryState {
  /** Rent entered on the 1st and nothing else yet must read as partial, not as under budget. */
  inProgress: boolean
  /** The ended month's flows entry, when it is listed. */
  flows: FlowsPartOut | undefined
  partlyEntered: boolean
  notEntered: boolean
}

/** …and after the month has ended too, while its spending is only partly entered or not entered
 *  at all (2026-09-23 spec §T12): September's rent saved on Sep 7 read "0 of 13 over" on Oct 3. */
export function budgetEntryState(month: string, today: string, flowsDue: readonly FlowsPartOut[] | undefined): BudgetEntryState {
  const inProgress = isPartialMonth(month, today)
  const flows = inProgress ? undefined : flowsDue?.find((part) => part.month === `${month.slice(0, 7)}-01`)
  return { inProgress, flows, partlyEntered: flows?.spending === 'partial', notEntered: flows?.spending === 'missing' }
}

export interface BudgetMonthRow {
  category: CategoryOut
  budget: string | null
  since: string | null
  spent: string | null
  progress: BudgetProgress | null
}

/** One row per active category at month `index`: its spend, the budget in force and since when. */
export function budgetMonthRows(matrix: SpendingMatrix, index: number): BudgetMonthRow[] {
  const seriesById = new Map(matrix.series.map((s) => [s.category_id, s]))
  return matrix.categories
    .filter((c) => c.is_active)
    .map((category) => {
      const series = seriesById.get(category.id)
      const spent = series?.values[index] ?? null
      const budget = series?.budgets[index] ?? null
      const since = series === undefined ? null : budgetSinceIndex(series.budgets, index)
      return {
        category,
        budget,
        since: since === null ? null : matrix.months[since],
        spent, progress: budgetProgress(spent, budget),
      }
    })
}

/** How many of a month's rows are over their budget — the card's "N of M over" and the tab's "N over". */
export function countOver(rows: readonly BudgetMonthRow[]): number {
  return rows.filter((row) => row.progress?.over === true).length
}

/** How many budgeted categories are over in a month, which month, and whether its spending is
 *  entered at all ("not entered yet" reads only what is on file, so it counts nothing aloud). */
export interface BudgetsOver {
  over: number
  month: string
  entered: boolean
}

/** The card's own sentence's count for the month it shows — the same month rule over the same
 *  inputs, its pin included; null when it shows none. */
export function budgetsOver(matrix: SpendingMatrix, { monthIndex, pinned, defaultIndex, flowsDue, currentMonth, today }: {
  monthIndex: number | null
  pinned: string | null
  defaultIndex: number
  flowsDue?: readonly FlowsPartOut[]
  currentMonth: string
  today: string
}): BudgetsOver | null {
  const index = monthIndex ?? budgetsOpeningMonthIndex(matrix, { monthIndex, pinned, defaultIndex, currentMonth })
  if (index < 0 || index >= matrix.months.length) return null
  const month = matrix.months[index]
  const over = countOver(budgetMonthRows(matrix, index))
  return { over, month, entered: !budgetEntryState(month, today, flowsDue).notEntered }
}
