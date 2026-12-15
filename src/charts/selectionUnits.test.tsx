import { readFileSync } from 'node:fs'
import path from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { vestingCsv } from '../components/comp/vestingChartOptions'
import SelectionDetail from '../components/details/SelectionDetail'
import type { EChartEventParams } from '../components/EChart'
import { esppPriceCsv } from '../components/espp/esppChartOptions'
import { ladderCsv } from '../components/taxes/taxChartOptions'
import { anatomyLots, bars, septOffering } from '../testing/esppFixtures'
import { everyOpeningTag, topLevelProps } from '../testing/sourceTags'
import { tooltipRows } from '../testing/tooltipRows'
import type { ChartSelection } from '../types/metrics'
import type { RsuGrantOut, VestOut } from '../types/api'
import { escapeHtml } from '../utils/format'
import { formatSelectionValue } from '../utils/metricReceipt'
import type { EChartsOption } from './echarts'
import type { ChartFixture } from './fixtures/_types'
import { selectionFromOption, selectionFromRow } from './selection'
import { SELECTION_UNITS, SHARE_OF } from './selectionUnits'

// Review C3 (2026-12-09 dialog surfaces spec §10.2): for every card the generic adapter explains, the
// explain dialog prints a clicked element's figure as the SAME string the chart's own tooltip prints for
// it. Each case builds the card's chart from its fixture (the builder over synthetic data), clicks one
// element as echarts would, renders the dialog's SelectionDetail with the page's unit, and reads the
// tooltip's figure for that element from the chart's own formatter. And the page's card passes exactly
// that unit: an inline literal there would escape this test.

const modules = import.meta.glob<{ default: ChartFixture }>('./fixtures/*.fixture.ts', { eager: true })
const fixtures = new Map(Object.values(modules).map(({ default: fixture }) => [fixture.name, fixture]))
const SRC = path.resolve(__dirname, '..')

type Datum = unknown
type Record_ = Record<string, unknown>
interface Series { name?: string; type?: string; data?: Datum[]; links?: Record_[]; xAxisIndex?: number; yAxisIndex?: number; color?: unknown; tooltip?: { formatter?: (params: unknown) => string } }
interface Axis { type?: string; data?: unknown[] }

const list = <T,>(value: T | T[] | undefined): T[] => value === undefined ? [] : Array.isArray(value) ? value : [value]
const isRecord = (value: unknown): value is Record_ => value !== null && typeof value === 'object' && !Array.isArray(value)
const seriesOf = (option: EChartsOption) => list((option as { series?: Series | Series[] }).series)
/** The number a datum carries, as the tooltip and the adapter both read it: a pair's number, else its value. */
function numberOf(datum: Datum): number | null {
  const raw = isRecord(datum) ? (datum.explainValue ?? datum.value) : datum
  const value = Array.isArray(raw) ? raw.find((part) => typeof part === 'number') : raw
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** The click echarts sends for element `index`: the datum's name, else its pair's category, else the x
 *  category, else (a horizontal chart) the y category. */
function clickOn(option: EChartsOption, seriesIndex: number, index: number, dataType?: 'node' | 'edge'): EChartEventParams & { percent?: number } {
  const series = seriesOf(option)[seriesIndex]
  if (dataType === 'edge') return { seriesIndex, dataIndex: index, dataType }
  const datum = series.data?.[index]
  if (dataType === 'node') return { seriesIndex, dataIndex: index, dataType, name: String((datum as Record_).name) }
  const category = (axes: Axis[], at: number | undefined) => {
    const value = axes[at ?? 0]?.type === 'category' ? axes[at ?? 0]?.data?.[index] : undefined
    return value === undefined ? undefined : String(value)
  }
  const name = (isRecord(datum) && typeof datum.name === 'string' ? datum.name : undefined)
    ?? (Array.isArray(datum) ? datum.find((part): part is string => typeof part === 'string') : undefined)
    ?? category(list((option as { xAxis?: Axis | Axis[] }).xAxis), series.xAxisIndex)
    ?? category(list((option as { yAxis?: Axis | Axis[] }).yAxis), series.yAxisIndex)
  const click: EChartEventParams & { percent?: number } = { seriesIndex, dataIndex: index, seriesName: series.name, seriesType: series.type, name }
  if (series.type === 'pie') {
    // echarts' own percent for the slice (percentPrecision 2): the tooltip's sub-line and the dialog's
    // share line both read this one number.
    const total = (series.data ?? []).reduce<number>((sum, slice) => sum + (numberOf(slice) ?? 0), 0)
    click.percent = Number((((numberOf(datum) ?? 0) / total) * 100).toFixed(2))
  }
  return click
}

/** The figure the chart's own tooltip prints for the clicked element. */
function tooltipFigure(option: EChartsOption, click: EChartEventParams & { percent?: number }): { figure: string; sub?: string } {
  const series = seriesOf(option)[click.seriesIndex ?? 0]
  const formatter = series.tooltip?.formatter ?? (option as { tooltip: { formatter: (params: unknown) => string } }).tooltip.formatter
  if (series.type === 'sankey') {
    const html = click.dataType === 'edge'
      ? formatter({ dataType: 'edge', data: series.links?.[click.dataIndex ?? 0] })
      : formatter({ dataType: 'node', name: click.name })
    return { figure: /<strong>(.*?)<\/strong>/.exec(html)?.[1] ?? html }
  }
  const datum = series.data?.[click.dataIndex ?? 0]
  const param = {
    seriesName: series.name, seriesType: series.type, seriesIndex: click.seriesIndex, dataIndex: click.dataIndex,
    name: click.name, data: datum, value: isRecord(datum) ? datum.value : datum, percent: click.percent, color: series.color,
  }
  const trigger = (option as { tooltip?: { trigger?: string } }).tooltip?.trigger
  if (series.tooltip?.formatter !== undefined || trigger === 'item') {
    const parsed = tooltipRows(formatter(param))
    return { figure: parsed.lead ?? '', sub: parsed.sub }
  }
  // An axis tooltip, asked for the clicked series' own row: its value, less a group row's "(xx.x%)".
  const rows = tooltipRows(formatter([param])).rows
  const own = escapeHtml(series.name ?? '')
  const row = rows.find(({ label }) => label === own || label.startsWith(`${own} `))
  return { figure: row?.value.replace(/ \(\d+\.\d%\)$/, '') ?? '' }
}

interface Case {
  /** The card as its page shows it. */
  card: string
  /** Its mount: the file under src/ and a piece of its tag no other card there carries. */
  file: string
  mark: string
  unit: keyof typeof SELECTION_UNITS
  fixture: string
  series: number
  /** The element: a node or a link of a sankey, else a datum (by default the first that is not zero). */
  index?: number
  dataType?: 'node' | 'edge'
  shareOf?: keyof typeof SHARE_OF
}

const CASES: Case[] = [
  { card: 'Vesting schedule', file: 'components/comp/VestingSchedulePanel.tsx', mark: 'exportName="vesting-calendar"', unit: 'vestingCalendar', fixture: 'vestingCalendar', series: 0 },
  { card: "A card's credit line", file: 'components/creditcards/CardDetail.tsx', mark: '-credit-line`', unit: 'creditLine', fixture: 'creditLine', series: 0 },
  { card: 'ESPP price vs your purchases', file: 'components/espp/EsppPriceCard.tsx', mark: 'exportName="espp-price-history"', unit: 'esppPrice', fixture: 'esppPrice', series: 4 },
  { card: 'Money flow (a node)', file: 'components/overview/MoneyFlowCard.tsx', mark: '`money-flow-', unit: 'moneyFlow', fixture: 'moneyFlow', series: 0, index: 0, dataType: 'node' },
  { card: 'Dividends', file: 'components/portfolio/DividendsPanel.tsx', mark: 'exportName="dividends"', unit: 'dividendIncome', fixture: 'dividendIncome', series: 0 },
  { card: "A holding's price history", file: 'components/portfolio/HoldingDetailPanel.tsx', mark: '-price-history`', unit: 'priceHistory', fixture: 'priceHistory', series: 4 },
  { card: 'Net worth trend (a snapshot)', file: 'components/projection/ProjectionTrendPanel.tsx', mark: 'exportName="net-worth-trend"', unit: 'netWorthProjection', fixture: 'netWorthProjection', series: 0 },
  { card: 'Marginal ladder (a bracket)', file: 'components/taxes/MarginalPanel.tsx', mark: '`marginal-ladder-', unit: 'marginalLadder', fixture: 'marginalLadder', series: 2 },
  { card: 'Tax waterfall', file: 'components/taxes/SummaryPanel.tsx', mark: '`tax-waterfall-', unit: 'taxWaterfall', fixture: 'taxWaterfall', series: 1, index: 2 },
  { card: 'What-if change (less tax: a negative figure)', file: 'components/taxes/WhatIfPanel.tsx', mark: 'exportName="whatif-delta"', unit: 'whatIfDeltaBar', fixture: 'whatIfDeltaBar', series: 0, index: 0 },
  { card: 'Total compensation', file: 'pages/CompPage.tsx', mark: 'exportName="total-comp"', unit: 'tcTrajectory', fixture: 'tcTrajectory', series: 0, index: 1 },
  { card: 'Is each card worth keeping?', file: 'pages/CreditCardsPage.tsx', mark: 'exportName="card-value"', unit: 'cardValue', fixture: 'cardValue', series: 0, index: 1 },
  { card: 'Credit line history (the total line)', file: 'components/creditcards/CreditLines.tsx', mark: 'exportName="credit-lines"', unit: 'creditLine', fixture: 'creditLine', series: 2, index: 2 },
  { card: 'What moved', file: 'pages/NetWorthPage.tsx', mark: 'exportName="net-worth-movers"', unit: 'netWorthMovers', fixture: 'netWorthMovers', series: 0, index: 1 },
  { card: 'Accounts', file: 'pages/NetWorthPage.tsx', mark: 'exportName="net-worth-accounts"', unit: 'netWorthDrill', fixture: 'netWorthDrill', series: 0, index: 2 },
  { card: 'Overview › Performance', file: 'pages/OverviewPage.tsx', mark: 'exportName="portfolio-performance"', unit: 'portfolioHistory', fixture: 'portfolioHistory', series: 0 },
  { card: 'Paycheck flow (a node)', file: 'pages/PaycheckPage.tsx', mark: 'exportName="paycheck-flow"', unit: 'paycheckSankey', fixture: 'paycheckSankey', series: 0, index: 0, dataType: 'node' },
  { card: 'Portfolio › Performance (the live ping)', file: 'pages/PortfolioPage.tsx', mark: 'exportName="portfolio-performance"', unit: 'portfolioHistory', fixture: 'portfolioHistory', series: 7, index: 0 },
  { card: 'Where the money went (a link)', file: 'pages/SpendingPage.tsx', mark: '`spending-flow-', unit: 'spendingSankey', fixture: 'spendingSankey', series: 0, index: 1, dataType: 'edge' },
  { card: 'All categories', file: 'pages/SpendingPage.tsx', mark: 'exportName="all-categories"', unit: 'spendingTrends', fixture: 'spendingSmallMultiples', series: 2, index: 1 },
  { card: 'Compare categories', file: 'pages/SpendingPage.tsx', mark: 'exportName="category-trends"', unit: 'spendingTrends', fixture: 'spendingTrends', series: 1, index: 1 },
  { card: "A month's breakdown", file: 'pages/SpendingPage.tsx', mark: '`spending-breakdown-', unit: 'spendingMonthPie', fixture: 'spendingMonthPie', series: 0, index: 1, shareOf: 'spendingMonthPie' },
  { card: "A year's tax breakdown", file: 'components/taxes/CompositionPanel.tsx', mark: '`tax-breakdown-', unit: 'taxYearPie', fixture: 'taxYearPie', series: 0, index: 1, shareOf: 'taxYearPie' },
]

// The same builders' other elements and modes: the ladder's money diamond,
// the movers by account, the paycheck's links, a sankey node beside a link. The
// fixtures hold no loss and no credit-driven step: the signed `explainValue` of those (a loss never
// reads as a gain) is pinned beside each builder — waterfall.test.ts, netWorthChartOptions.test.ts,
// taxChartOptions.test.ts — against the same tooltips.
const MORE: Omit<Case, 'file' | 'mark'>[] = [
  { card: 'Marginal ladder (the taxable-income diamond)', unit: 'marginalLadder', fixture: 'marginalLadder', series: 4, index: 0 },
  { card: 'What moved, by account', unit: 'netWorthMovers', fixture: 'netWorthMoversAccounts', series: 0, index: 2 },
  { card: 'Paycheck flow (a link)', unit: 'paycheckSankey', fixture: 'paycheckSankey', series: 0, index: 1, dataType: 'edge' },
  { card: 'Where the money went (a node)', unit: 'spendingSankey', fixture: 'spendingSankey', series: 0, index: 0, dataType: 'node' },
  { card: 'Money flow (a link)', unit: 'moneyFlow', fixture: 'moneyFlow', series: 0, index: 0, dataType: 'edge' },
]

function element(option: EChartsOption, kase: Omit<Case, 'file' | 'mark'>): number {
  if (kase.index !== undefined) return kase.index
  const data = seriesOf(option)[kase.series].data ?? []
  const found = data.findIndex((datum) => (numberOf(datum) ?? 0) !== 0)
  if (found === -1) throw new Error(`${kase.fixture}: no non-zero datum in series ${kase.series}`)
  return found
}

function explained(kase: Omit<Case, 'file' | 'mark'>) {
  const fixture = fixtures.get(kase.fixture)
  if (fixture === undefined) throw new Error(`no fixture ${kase.fixture}`)
  const option = fixture.build()
  if (option === null) throw new Error(`${kase.fixture} built null`)
  const click = clickOn(option, kase.series, element(option, kase), kase.dataType)
  const shareOf = kase.shareOf === undefined ? undefined : SHARE_OF[kase.shareOf]
  const selection = selectionFromOption(option, click, kase.fixture, { unit: SELECTION_UNITS[kase.unit], shareOf })
  if (selection === null) throw new Error(`${kase.fixture}: the click selected nothing`)
  const { container } = render(<SelectionDetail selection={selection} chartTitle={kase.card} />)
  return {
    option,
    click,
    tooltip: tooltipFigure(option, click),
    figure: container.querySelector('.explain-figure-value')?.textContent,
    share: container.querySelector('.explain-share')?.textContent,
    notes: [...container.querySelectorAll('.explain-notes li')].map((note) => note.textContent ?? ''),
  }
}

/** The words an axis tooltip qualifies the clicked element with: its own row's mark after the series
 *  name ("FY29 new hire (est.)" → "(est.)"), or the note its head carries after the category. */
function tooltipQualifier(option: EChartsOption, click: EChartEventParams, where: 'row' | 'head'): string {
  const series = seriesOf(option)[click.seriesIndex ?? 0]
  const formatter = (option as { tooltip: { formatter: (params: unknown) => string } }).tooltip.formatter
  const datum = series.data?.[click.dataIndex ?? 0]
  const parsed = tooltipRows(formatter([{
    seriesName: series.name, seriesType: series.type, seriesIndex: click.seriesIndex, dataIndex: click.dataIndex, axisValueLabel: click.name,
    name: click.name, data: datum, value: isRecord(datum) ? datum.value : datum, color: series.color,
  }]))
  const decoded = (html: string) => Object.assign(document.createElement('div'), { innerHTML: html }).textContent ?? ''
  if (where === 'head') {
    const head = decoded(parsed.head)
    return head.startsWith(`${click.name} — `) ? head.slice(`${click.name} — `.length) : ''
  }
  const own = series.name ?? ''
  const row = parsed.rows.map(({ label }) => decoded(label)).find((label) => label.startsWith(`${own} `))
  return row === undefined ? '' : row.slice(own.length + 1)
}

afterEach(cleanup)

describe('every generic card explains a figure as its tooltip prints it (review C3)', () => {
  it('covers the 23 cards', () => {
    expect(CASES).toHaveLength(23)
  })

  for (const kase of [...CASES, ...MORE]) {
    it(`${kase.card}: the dialog's figure is the tooltip's`, () => {
      const { tooltip, figure, share } = explained(kase)
      expect(tooltip.figure).toMatch(/\d/)
      expect(figure).toBe(tooltip.figure)
      // A pie's share line and its tooltip's sub-line read one percent, worded alike (review I12).
      if (kase.shareOf !== undefined) expect(share).toBe(tooltip.sub)
    })
  }

  for (const kase of CASES) {
    it(`${kase.card}: its page passes this unit`, () => {
      const text = readFileSync(path.join(SRC, kase.file), 'utf8')
      // The card's own tag: a custom card whose renderSelection draws this one holds its text too.
      const tags = everyOpeningTag(text, 'ChartCard').filter((tag) => tag.includes(kase.mark) && !tag.slice(1).includes('<ChartCard'))
      expect(tags).toHaveLength(1)
      const [tag] = tags
      expect(topLevelProps(tag)).toMatch(/\bselectionUnit=\{\}/)
      expect(tag).toContain(`selectionUnit={SELECTION_UNITS.${kase.unit}}`)
      if (kase.shareOf !== undefined) expect(tag).toContain(`shareOf={SHARE_OF.${kase.shareOf}}`)
    })
  }
})

// Review minor 3 (data fidelity): where a chart's tooltip qualifies an element — a future vest's "(est.)"
// on its row, a provisional snapshot's note on the head — the dialog's Notes say so in those words. The
// tooltip is read from the chart's own formatter, as above; the same chart's plain element has no note.
const QUALIFIED: (Omit<Case, 'file' | 'mark'> & { where: 'row' | 'head'; plain: number })[] = [
  { card: 'Vesting schedule (a future vest)', unit: 'vestingCalendar', fixture: 'vestingCalendar', series: 0, index: 1, where: 'row', plain: 0 },
  { card: 'Accounts (a provisional snapshot)', unit: 'netWorthDrill', fixture: 'netWorthDrillProvisional', series: 0, index: 2, where: 'head', plain: 1 },
  { card: 'Net worth trend (a provisional snapshot)', unit: 'netWorthProjection', fixture: 'netWorthProjection', series: 0, index: 2, where: 'head', plain: 1 },
]

describe('every qualifier a tooltip prints reaches the dialog (review minor 3)', () => {
  for (const kase of QUALIFIED) {
    it(`${kase.card}: the dialog's note is the tooltip's`, () => {
      const { option, click, figure, tooltip, notes } = explained(kase)
      const qualifier = tooltipQualifier(option, click, kase.where)
      expect(qualifier).toMatch(/est\.|provisional/)
      expect(notes).toHaveLength(1)
      expect(notes[0].endsWith(qualifier)).toBe(true)
      if (kase.where === 'head') expect(notes[0]).toBe(qualifier)
      // The figure is the tooltip's still: the note rides beside the value, never in it.
      expect(figure).toBe(tooltip.figure)
      cleanup()
      expect(explained({ ...kase, index: kase.plain }).notes).toEqual([])
    })
  }
})

// Review minor 2: a Table twin's row is read by selectionFromRow in the card's own selectionUnit, so no
// row prints a raw number. A map's keys name the table's columns as well as the chart's series: where a
// card's table holds a column that is not its chart's unit — a vest's or a lot's shares, a bracket's
// number, its money bounds — the entry names it. Built with each card's own CSV builder.
describe('every table twin prints its numbers as its card says (review minor 2)', () => {
  const printed = (selection: ChartSelection) => selection.values.map((value) => [value.label, formatSelectionValue(value)])

  it('Vesting schedule: the shares as a count, the value as money, the rest as written', () => {
    const vest = (over: Partial<VestOut>): VestOut => ({
      vest_date: '2030-09-18', grant_id: 1, label: 'FY29 new hire', shares: 25, fmv: null, value: null,
      fmv_date: null, is_past: false, moved_from: null, ...over,
    })
    const grant = { id: 1, label: 'FY29 new hire' } as RsuGrantOut
    const table = vestingCsv([vest({ vest_date: '2029-03-21', shares: 1200, value: '57600.00', is_past: true }), vest({})], [grant], '57.2208')
    expect(printed(selectionFromRow(table, table.rows[0], 0, 'vesting-calendar', SELECTION_UNITS.vestingCalendar))).toEqual([
      ['Vest date', '2029-03-21'], ['Grant', 'FY29 new hire'], ['Shares', '1,200'], ['Value', '$57,600.00'], ['Estimate', 'no'],
    ])
    expect(printed(selectionFromRow(table, table.rows[1], 1, 'vesting-calendar', SELECTION_UNITS.vestingCalendar))).toEqual([
      ['Vest date', '2030-09-18'], ['Grant', 'FY29 new hire'], ['Shares', '25'], ['Value', '$1,430.52'], ['Estimate', 'yes'],
    ])
  })

  it('ESPP price vs your purchases: the prices as money, a purchase in shares', () => {
    const table = esppPriceCsv(bars, [septOffering], anatomyLots)
    const purchase = table.rows.findIndex((row) => row[0] === '2024-02-29')
    expect(printed(selectionFromRow(table, table.rows[purchase], purchase, 'espp-price-history', SELECTION_UNITS.esppPrice))).toEqual([
      ['Date', '2024-02-29'], ['Close', '$79.11'], ['Subscription price', '$48.51'], ['Avg paid to date', '$41.23'],
      ['Purchase (shares)', '260'], ['Sale (shares)', 'Unavailable'],
    ])
  })

  it('Marginal ladder: the bracket by number, its rate as the tooltip prints it, its bounds as money', () => {
    const table = ladderCsv([{
      label: 'Federal', taxableIncome: 50000,
      segments: [{ rate: 0.12, floor: 11600, ceiling: 47150, current: false }, { rate: 0.22, floor: 47150, ceiling: 100525, current: true }],
    }])
    expect(printed(selectionFromRow(table, table.rows[1], 1, 'marginal-ladder', SELECTION_UNITS.marginalLadder))).toEqual([
      ['Jurisdiction', 'Federal'], ['Bracket', '2'], ['Rate', '22.0%'], ['From', '$47,150.00'], ['To', '$100,525.00'],
    ])
  })
})

// The cards whose clicks a page adapter explains, and whose Table twin the generic row reader reads
// (mounts.audit.test.ts fences that each passes a unit): the unit is the registry's, not a literal.
const TABLE_ONLY: { card: string; file: string; mark: string; unit: keyof typeof SELECTION_UNITS }[] = [
  { card: 'Overview › Recent spending', file: 'pages/OverviewPage.tsx', mark: 'exportName="recent-spending"', unit: 'overviewRecentSpend' },
  { card: 'Overview › Net worth trend', file: 'pages/OverviewPage.tsx', mark: 'exportName="net-worth-trend"', unit: 'overviewNetWorthTrend' },
  { card: 'Spending › Month × category heatmap', file: 'pages/SpendingPage.tsx', mark: 'exportName="spending-heatmap"', unit: 'spendingHeatmap' },
]

describe('a page adapter’s card reads its table in the registry’s unit (review minor 2)', () => {
  for (const kase of TABLE_ONLY) {
    it(`${kase.card}: its page passes this unit`, () => {
      const text = readFileSync(path.join(SRC, kase.file), 'utf8')
      const tags = everyOpeningTag(text, 'ChartCard').filter((tag) => tag.includes(kase.mark) && !tag.slice(1).includes('<ChartCard'))
      expect(tags).toHaveLength(1)
      expect(tags[0]).toContain(`selectionUnit={SELECTION_UNITS.${kase.unit}}`)
    })
  }
})
