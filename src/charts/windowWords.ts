// The words a chart card uses for a window of months (2026-09-23 spec §C1). The Overview money
// flow and the Spending "Where … went" year both cover only the months with take-home AND
// spending entered, and each says which months those are and what it leaves out, in one
// vocabulary. Pure: no React, no fetching. Months arrive as the wire's ISO strings, "YYYY-MM-DD"
// or "YYYY-MM"; only the year and month digits are read.
import { formatCurrency } from '../utils/format'

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A month's position on one continuous count, so runs can be found across a year's turn. */
export const monthOrdinal = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1
const shortMonth = (iso: string) => SHORT[Number(iso.slice(5, 7)) - 1]

/** Contiguous runs of ISO months, ascending. */
export function monthRuns(months: readonly string[]): string[][] {
  const runs: string[][] = []
  for (const month of [...months].sort()) {
    const run = runs[runs.length - 1]
    if (run !== undefined && monthOrdinal(month) === monthOrdinal(run[run.length - 1]) + 1) run.push(month)
    else runs.push([month])
  }
  return runs
}

/** One run in words inside one calendar year: "Sep–Dec", "Sep". */
export function runWords(run: readonly string[]): string {
  return run.length === 1 ? shortMonth(run[0]) : `${shortMonth(run[0])}–${shortMonth(run[run.length - 1])}`
}

/** Runs in words, comma-separated: "Jan–May, Jul–Aug". */
export function monthWords(months: readonly string[]): string {
  return monthRuns(months).map(runWords).join(', ')
}

/** Spending with no take-home beside it, left out of a window and said out loud, so a rent-only
 *  September is never silently missing: "Sep 2026 spending ($2,072.23) is shown once its
 *  take-home is entered." Null when nothing is left out. */
export function spendingLeftOut(months: readonly string[], year: number, total: string | number): string | null {
  if (months.length === 0) return null
  const whose = months.length === 1 ? 'its' : 'their'
  return `${monthWords(months)} ${year} spending (${formatCurrency(total)}) is shown once ${whose} take-home is entered.`
}

/** Take-home with no spending beside it, left out the same way: "Apr 2026 take-home ($6,100.00)
 *  is shown once its spending is entered." Null when nothing is left out. */
export function takeHomeLeftOut(months: readonly string[], year: number, total: string | number): string | null {
  if (months.length === 0) return null
  const whose = months.length === 1 ? 'its' : 'their'
  return `${monthWords(months)} ${year} take-home (${formatCurrency(total)}) is shown once ${whose} spending is entered.`
}

// --- the window's explain copy (2026-12-09 dialog surfaces spec §5.1) ----------------------
// The nodes both flow charts draw over this window — the Spending "Where … went" year and the
// Overview money flow's fan — by the same rule, so they say the same thing in the same words,
// written once here. Plain text, no figure: the explain dialog prints the figures.

/** The window, in words. */
export const MATCHED_MONTHS = 'the months with both take-home and spending entered'

/** Refunds & credits: the categories' net refunds over the window. */
export const REFUNDS_DESCRIPTION =
  'Categories whose refunds outweighed their spending over these months — money that came back, so it helps fund the rest.'

/** Drawdown: the window's spending beyond its take-home and refunds, split pro-rata. */
export const MATCHED_DRAWDOWN_DESCRIPTION =
  `Covers the overspend: what ${MATCHED_MONTHS} spent beyond their take-home and refunds. ` +
  'Each category draws on it in proportion to its size.'

/** A category over the window, named as the user typed it. */
export function matchedCategoryDescription(name: string): string {
  return `What went to ${name} over ${MATCHED_MONTHS}, as entered on Monthly update → Spending.`
}

/** The window's Other, after the chart's own `head` naming the categories it gathers. It adds only
 *  those with spending: a category whose window total is a net refund flows in as Refunds & credits
 *  instead — which is why it is not the stacked chart's Other, which nets a refund in. */
export function matchedOtherDescription(head: string): string {
  return (
    `${head}, added together over ${MATCHED_MONTHS} — ` +
    'except one whose refunds outweighed its spending, which flows in as Refunds & credits.'
  )
}
