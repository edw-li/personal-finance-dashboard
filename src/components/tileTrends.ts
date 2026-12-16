import type { PortfolioHistory, SpendingMatrix, TaxSummaryOut } from '../types/api'
import type { TileTrendData } from './TileTrend'

// What a headline tile's trend draws, from arrays its page already holds (TileTrend.tsx). Each one
// ENDS at the tile's own figure and is cut from the same signed series the figure and its delta
// come from, so the line or bar at the right is the number on the tile.

type Amount = string | number | null | undefined

/** A wire amount as a number; an absent one is NaN, which the trend draws as a gap, never a zero. */
const amount = (value: Amount) => (value === null || value === undefined ? NaN : Number(value))

/** The same day a year earlier, as an ISO date. ISO dates order as strings. */
function yearBefore(iso: string): string {
  return `${String(Number(iso.slice(0, 4)) - 1).padStart(4, '0')}${iso.slice(4)}`
}

/** A balance's year: every snapshot from the one a year before `end` through `end` itself, so the
 *  line runs from where the balance stood a year ago to the figure (thirteen monthly points, five
 *  quarterly ones). Undefined when `end` is not one of the dates. */
export function balanceTrend(dates: readonly string[], values: readonly Amount[], end: number): TileTrendData | undefined {
  const until = dates[end]
  if (until === undefined) return undefined
  const from = yearBefore(until)
  const points: number[] = []
  for (let i = 0; i <= end; i++) if (dates[i] >= from) points.push(amount(values[i]))
  return { kind: 'line', values: points }
}

/** Money per month: the twelve months that end at `end`, one bar each. A month in `blank` was never
 *  entered, and its zero is an absence, so it is a gap rather than a bar standing at nothing. */
export function flowTrend(
  months: readonly string[],
  values: readonly Amount[],
  end: number,
  blank: ReadonlySet<string> = new Set(),
): TileTrendData | undefined {
  const until = months[end]
  if (until === undefined) return undefined
  const from = yearBefore(until)
  const bars: number[] = []
  for (let i = 0; i <= end; i++) {
    if (months[i] > from) bars.push(blank.has(months[i]) ? NaN : amount(values[i]))
  }
  return { kind: 'bars', values: bars }
}

/** The portfolio's year: the weekly household checkpoints from a year before the latest one, ending
 *  at the live value the tile states — the performance chart's own last point. The checkpoints are
 *  household-wide, so this is for the household view only; a person's figure has no line of its own. */
export function portfolioTrend(history: PortfolioHistory, live: Amount): TileTrendData | undefined {
  const last = history.dates.length - 1
  const line = balanceTrend(history.dates, history.market_value, last)
  if (line === undefined || line.kind !== 'line') return line
  return { kind: 'line', values: Number.isFinite(amount(live)) ? [...line.values, amount(live)] : line.values }
}

/** Living spending's bars: the series the tile's figure is read from (spendStats), through the
 *  figure's own month, so the month in progress after it is never drawn. */
export function spendTrend(
  matrix: Pick<SpendingMatrix, 'months' | 'totals' | 'living_total' | 'default_month' | 'comparison_average'>,
  month: string | null | undefined,
  blank: ReadonlySet<string> = new Set(),
): TileTrendData | undefined {
  const server = matrix.default_month !== undefined || matrix.comparison_average !== undefined
  const series = server ? matrix.living_total : matrix.totals
  if (series === undefined || month == null) return undefined
  return flowTrend(matrix.months, series, matrix.months.indexOf(month), blank)
}

/** The tax estimate as its three parts. Federal carries the capital-gains tax and NIIT with the
 *  income tax, as federal taxes all three; payroll is Medicare, Social Security and disability.
 *  Together they are the engine's seven lines, which is what `totals.total_tax` sums. */
export function taxSplit(summary: TaxSummaryOut): TileTrendData {
  const tax = (value: Amount) => amount(value ?? 0)
  return {
    kind: 'split',
    parts: [
      { label: 'Federal', value: tax(summary.federal.tax) + tax(summary.capital_gains.tax) + tax(summary.niit?.tax) },
      { label: 'State', value: tax(summary.state.tax) },
      { label: 'Payroll', value: tax(summary.medicare.tax) + tax(summary.social_security.tax) + tax(summary.disability.tax) },
    ],
  }
}
