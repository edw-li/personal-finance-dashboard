import type { SelectionUnit, SelectionUnits } from './selection'

// What each generic-adapter card's series data IS, as its tooltip prints it (2026-12-09 dialog surfaces
// spec §10.2, review C3), so the explain dialog prints every value exactly as the chart's own tooltip
// does. One entry per chart builder; a page passes its card's entry as `selectionUnit`, never a literal,
// and selectionUnits.test.tsx holds every entry — and every page's use of it — to the chart's tooltip.
// Keyed by the builder's fixture name (src/charts/fixtures/).
//
// The same unit reads the card's Table twin (review minor 2): a pinned row prints each number in the
// unit of its column, so a map's keys name the table's columns as well as the chart's series — an entry
// names a column whose numbers are not its chart's unit (a vest's shares, a bracket's money bounds). A
// card whose clicks a page adapter explains passes an entry for its table alone (mounts.audit.test.ts).

/** formatCurrency: the tooltip grammar's 'money' (axisTooltip / itemTooltip default) and the sankey
 *  tooltips' figure. */
const MONEY: SelectionUnit = { unit: 'USD' }
/** A number of things — shares — as the receipt prints a count: grouped, its own decimals. */
const COUNT: SelectionUnit = { unit: 'count' }

export const SELECTION_UNITS = {
  /** Comp › Vesting schedule; its table's Shares column counts. */
  vestingCalendar: { Shares: COUNT, default: MONEY },
  /** Credit cards › Credit line history, and a card's own Credit line. */
  creditLine: MONEY,
  /** ESPP › {ticker} vs your purchases: the close and both rules (the markers annotate); its table's
   *  purchase and sale columns count shares. */
  esppPrice: { 'Purchase (shares)': COUNT, 'Sale (shares)': COUNT, default: MONEY },
  /** Overview › Money flow. */
  moneyFlow: MONEY,
  /** Portfolio › Dividends. */
  dividendIncome: MONEY,
  /** A holding's price history. */
  priceHistory: MONEY,
  /** Projection › Net worth trend: the snapshots and the fitted curve. */
  netWorthProjection: MONEY,
  /** Taxes › Marginal ladder: a bracket cell leads with its rate (a fraction the tooltip prints at one
   *  decimal, the cell's `explainValue`), the taxable-income diamond with money; its table numbers each
   *  bracket and bounds it in money. */
  marginalLadder: { 'Taxable income': MONEY, Bracket: COUNT, From: MONEY, To: MONEY, default: { unit: 'ratio', precision: 1 } },
  /** Taxes › the year's waterfall: each step's signed amount (`explainValue`). */
  taxWaterfall: MONEY,
  /** Taxes › What-if: the signed change per line. */
  whatIfDeltaBar: MONEY,
  /** Comp › Total compensation. */
  tcTrajectory: MONEY,
  /** Credit cards › Is each card worth keeping? */
  cardValue: MONEY,
  /** Net worth › What moved: the signed change (`explainValue`), never the bar's magnitude. */
  netWorthMovers: MONEY,
  /** Net worth › Accounts. */
  netWorthDrill: MONEY,
  /** Overview and Portfolio › Performance: every line and the live ping (the rugs annotate). */
  portfolioHistory: MONEY,
  /** Paycheck › where the check goes. */
  paycheckSankey: MONEY,
  /** Spending › where the month (or year) went. */
  spendingSankey: MONEY,
  /** Spending › Category trends, compared and as small multiples. */
  spendingTrends: MONEY,
  /** Spending › a month's breakdown donut. */
  spendingMonthPie: MONEY,
  /** Taxes › a year's breakdown donut. */
  taxYearPie: MONEY,
  /** Overview › Recent spending's table (its clicks are the page's own adapter). */
  overviewRecentSpend: MONEY,
  /** Overview › Net worth trend's table (its clicks are the page's own adapter). */
  overviewNetWorthTrend: MONEY,
  /** Spending › the month × category heatmap's table (its clicks are the page's own adapter). */
  spendingHeatmap: MONEY,
} as const satisfies Record<string, SelectionUnits>

/** A pie's whole, worded as its tooltip's sub-line words it (review I12): "41.0% of the month". */
export const SHARE_OF = {
  spendingMonthPie: 'the month',
  taxYearPie: 'tax',
} as const
