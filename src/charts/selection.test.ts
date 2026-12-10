import { describe, expect, it } from 'vitest'
import { getPercentSeats } from 'echarts/lib/util/number.js'
import { anchorFromEvent, colorAt, colorOf, explainNotes, initialZoomWindow, plainColor, selectionFromOption, selectionFromRow, stepFromOption, withChartAbout, withColorOf } from './selection'
import type { EChartsInstance } from '../components/EChart'
import { DARK, LIGHT } from '../theme/tokens'
import { isApplicationSource } from '../types/metrics'
import type { ChartSelection } from '../types/metrics'
import type { EChartsOption } from './echarts'

// Fixtures held in a const lose echarts' literal types; the adapter reads them as plain records anyway.
const chart = (value: object) => value as EChartsOption
// The card's unit: money, as the tooltip's formatCurrency prints it.
const MONEY = { unit: { unit: 'USD' } } as const

describe('source-based chart selection', () => {
  it('pins all series at a category period without parsing tooltip text', () => {
    const selection = selectionFromOption({ xAxis: { type: 'category', data: ['2026-07', '2026-08'] }, series: [
      { name: 'Assets', type: 'line', data: [100, 130] },
      { name: 'Debt', type: 'bar', data: [-10, -20] },
    ] }, { seriesIndex: 0, dataIndex: 1, name: '2026-08', value: 'THIS IS NOT A SOURCE VALUE' }, 'wealth')
    expect(selection).toMatchObject({ label: '2026-08', values: [{ label: 'Assets', value: 130 }, { label: 'Debt', value: -20 }] })
    expect(selection?.source).toBeUndefined()
  })
  it('resolves nested treemap records and Sankey links from the correct source data', () => {
    expect(selectionFromOption({ series: [{ type: 'treemap', data: [{ name: 'Stocks', children: [{ name: 'ABC', value: 42 }] }] }] }, { name: 'ABC', dataIndex: 4 }, 'allocation')?.values[0].value).toBe(42)
    expect(selectionFromOption({ series: [{ type: 'sankey', data: [{ name: 'Pay' }, { name: 'Cash' }], links: [{ source: 'Pay', target: 'Cash', value: 90 }] }] }, { dataType: 'edge', dataIndex: 0 }, 'cashflow')).toMatchObject({ kind: 'flow', sourceId: 'Pay', targetId: 'Cash', values: [{ label: 'Flow', value: 90 }] })
  })
  it('retains missing cells as unavailable and explicit zero as zero in keyboard readouts', () => {
    const table = { headers: ['Month', 'Income', 'Saved'], rows: [['2026-08', '', 0]] }
    expect(selectionFromRow(table, table.rows[0], 0, 'spending').values).toEqual([{ label: 'Month', value: '2026-08' }, { label: 'Income', value: null }, { label: 'Saved', value: 0 }])
  })
  // Review minor 2: a row of the Table twin prints each number in its column's unit — the unit of the
  // series its header names, else the card's default — so a row never shows a raw number. The row's
  // label cell and its text stay as they are.
  it("prints a table row's numbers in their columns' units: the series a header names, else the default", () => {
    const table = { headers: ['Vest date', 'Grant', 'Shares', 'Value', 'Estimate'], rows: [['2030-09-18', 'FY29 new hire', 25, '1430.55', 'yes']] }
    const units = { default: { unit: 'USD' }, Shares: { unit: 'count' } } as const
    expect(selectionFromRow(table, table.rows[0], 0, 'vesting', units).values).toEqual([
      { label: 'Vest date', value: '2030-09-18' },
      { label: 'Grant', value: 'FY29 new hire' },
      { label: 'Shares', value: 25, unit: 'count' },
      { label: 'Value', value: '1430.55', unit: 'USD' },
      { label: 'Estimate', value: 'yes' },
    ])
    // The label column never takes a unit, a gap stays unavailable, a pre-formatted cell stays text.
    const trend = { headers: ['Year', 'Dining', 'Rate', 'Share'], rows: [[2026, '', '0.25', '12.5%']] }
    expect(selectionFromRow(trend, trend.rows[0], 0, 'trends', { Rate: { unit: 'ratio', precision: 1 }, default: { unit: 'USD' } }).values).toEqual([
      { label: 'Year', value: 2026 },
      { label: 'Dining', value: null },
      { label: 'Rate', value: '0.25', unit: 'ratio', precision: 1 },
      { label: 'Share', value: '12.5%' },
    ])
    // A card without units (a custom adapter's table): the plain receipt, as before.
    expect(selectionFromRow(table, table.rows[0], 0, 'vesting').values[3]).toEqual({ label: 'Value', value: '1430.55' })
  })
  it('uses the actual initial category end for Reset zoom', () => {
    expect(initialZoomWindow({ xAxis: { data: ['a', 'b', 'c'] }, dataZoom: [{ type: 'inside', startValue: 1 }] })).toEqual({ startValue: 1, endValue: 2 })
  })
  it('only links to known app routes', () => {
    expect(isApplicationSource('/portfolio?section=holdings&owner=2')).toBe(true)
    for (const bad of ['//evil.example', 'javascript:alert(1)', '/api/auth', '/settings\\evil', '/settings\n']) expect(isApplicationSource(bad)).toBe(false)
  })
})

// 2026-12-09 dialog surfaces spec §3.5: what the generic adapter hands the explain dialog. Every
// figure is read from the series the chart draws — no tooltip text, no other data.
describe('the generic adapter for the explain dialog', () => {
  const wealth = chart({ xAxis: { type: 'category', data: ['Jul', 'Aug', 'Sep'] }, series: [
    { name: 'Value', type: 'line', data: [100, 130, 160] },
    { name: 'Cost', type: 'line', data: [90, 95, 99] },
  ] })

  it("puts the card's unit on every value it builds", () => {
    expect(selectionFromOption(wealth, { seriesIndex: 0, dataIndex: 1, name: 'Aug' }, 'wealth', MONEY)?.values)
      .toEqual([{ label: 'Value', value: 130, unit: 'USD' }, { label: 'Cost', value: 95, unit: 'USD' }])
    // No unit asked for: the values stay as bare as they always were.
    const bare = selectionFromOption(wealth, { seriesIndex: 0, dataIndex: 1, name: 'Aug' }, 'wealth')
    expect(bare?.values.every((value) => !('unit' in value))).toBe(true)
  })

  it('reads a per-series map, falling back to its default — never to an Object.prototype member', () => {
    const vests = chart({ xAxis: { type: 'category', data: ['Mar', 'Jun'] }, series: [
      { name: 'Shares', type: 'bar', data: [3, 4] },
      { name: 'Value', type: 'line', data: [30, 40] },
      // Series names are user text: an account may be called this.
      { name: 'toString', type: 'line', data: [1, 2] },
    ] })
    const selection = selectionFromOption(vests, { seriesIndex: 0, dataIndex: 0, name: 'Mar' }, 'vests', { unit: { Shares: { unit: 'count' }, default: { unit: 'USD' } } })
    expect(selection?.values.map((value) => [value.label, value.unit])).toEqual([['Shares', 'count'], ['Value', 'USD'], ['toString', 'USD']])
    // A series may even be called "unit": a map is told from a single unit by its values' shape.
    const named = chart({ xAxis: { type: 'category', data: ['Mar'] }, series: [{ name: 'unit', type: 'bar', data: [3] }] })
    expect(selectionFromOption(named, { seriesIndex: 0, dataIndex: 0, name: 'Mar' }, 'vests', { unit: { unit: { unit: 'count' }, default: { unit: 'USD' } } })?.values)
      .toEqual([{ label: 'unit', value: 3, unit: 'count' }])
  })

  it("carries the tooltip's precision with the unit — a fraction the tooltip prints as a percent", () => {
    const rates = chart({ xAxis: { type: 'category', data: ['Jul', 'Aug'] }, series: [{ name: 'Savings rate', type: 'line', data: [0.25, 0.3] }] })
    expect(selectionFromOption(rates, { seriesIndex: 0, dataIndex: 1, name: 'Aug' }, 'rates', { unit: { unit: 'ratio', precision: 1 } })?.values)
      .toEqual([{ label: 'Savings rate', value: 0.3, unit: 'ratio', precision: 1 }])
  })

  it('never turns a helper series into a row — the silent placeholder, a wash the tooltip hides', () => {
    const waterfall = chart({ xAxis: { type: 'category', data: ['Gross', 'Federal', 'Take-home'] }, series: [
      { name: 'placeholder', type: 'bar', stack: 'w', silent: true, tooltip: { show: false }, data: [0, 900, 0] },
      { name: 'Amount', type: 'bar', stack: 'w', data: [1000, 100, 900] },
      { name: 'wash-above-base', type: 'line', tooltip: { show: false }, data: [1, 2, 3] },
    ] })
    expect(selectionFromOption(waterfall, { seriesIndex: 1, dataIndex: 1, name: 'Federal' }, 'tax-waterfall', MONEY))
      .toMatchObject({ label: 'Federal', values: [{ label: 'Amount', value: 100, unit: 'USD' }] })
    expect(selectionFromOption(waterfall, { seriesIndex: 1, dataIndex: 1, name: 'Federal' }, 'tax-waterfall')?.values).toHaveLength(1)
  })

  it('lists the clicked series first — the figure is what was clicked — then the rest in series order', () => {
    expect(selectionFromOption(wealth, { seriesIndex: 1, dataIndex: 2, name: 'Sep' }, 'wealth')?.values.map((value) => value.label))
      .toEqual(['Cost', 'Value'])
  })

  it("reads only the clicked series' own axis: one small multiple, not every grid's", () => {
    const multiples = chart({
      xAxis: [{ type: 'category', gridIndex: 0, data: ['Jul', 'Aug'] }, { type: 'category', gridIndex: 1, data: ['Jul', 'Aug'] }],
      series: [
        { name: 'Groceries', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: [10, 20] },
        { name: 'Dining', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: [5, 6] },
      ],
    })
    expect(selectionFromOption(multiples, { seriesIndex: 1, dataIndex: 1, name: 'Aug' }, 'trends', MONEY))
      .toMatchObject({ label: 'Aug', values: [{ label: 'Dining', value: 6, unit: 'USD' }] })
    expect(selectionFromOption(multiples, { seriesIndex: 1, dataIndex: 1, name: 'Aug' }, 'trends')?.values).toHaveLength(1)
  })

  describe('scatter points on a category axis', () => {
    const history = chart({ xAxis: { type: 'category', data: ['Jan 5', 'Jan 12', 'Jan 19', 'Jan 26'] }, series: [
      { name: 'Market value', type: 'line', data: [100, 110, 120, null] },
      { name: 'Buys', type: 'scatter', data: [{ value: ['Jan 12', 110], events: [{ text: 'Bought 1 VOO' }] }, { value: ['Jan 19', 120], events: [{ text: 'Bought 2 VOO' }] }] },
      { name: 'Live', type: 'effectScatter', data: [['Jan 26', 125]] },
    ] })

    it("pins an annotating marker's own week (it read the marker's index as a week) and lists no row for where it rides", () => {
      expect(selectionFromOption(history, { seriesIndex: 1, dataIndex: 1 }, 'performance', MONEY))
        .toMatchObject({ label: 'Jan 19', date: 'Jan 19', index: 2, values: [{ label: 'Market value', value: 120, unit: 'USD' }] })
      expect(selectionFromOption(history, { seriesIndex: 1, dataIndex: 1 }, 'performance')?.values).toHaveLength(1)
    })

    it("carries a marker's own lines — what its tooltip says happened — as the notes", () => {
      expect(selectionFromOption(history, { seriesIndex: 1, dataIndex: 0 }, 'performance')?.explain).toEqual({ notes: ['Bought 1 VOO'] })
      expect(selectionFromOption(history, { seriesIndex: 0, dataIndex: 1, name: 'Jan 12' }, 'performance')?.explain).toBeUndefined()
    })

    it("lists a data point's own value first — the live ping, a projection dot", () => {
      expect(selectionFromOption(history, { seriesIndex: 2, dataIndex: 0 }, 'performance', MONEY))
        .toMatchObject({ label: 'Jan 26', values: [{ label: 'Live', value: 125, unit: 'USD' }, { label: 'Market value', value: null, unit: 'USD' }] })
      const projection = chart({ xAxis: { type: 'category', data: ['Jan', 'Feb', 'Mar'] }, series: [
        // Shorter than the axis: snapshots end where the fitted trend carries on.
        { name: 'Net worth', type: 'scatter', data: [500, { value: 520, itemStyle: { color: '#3987e5' } }] },
        { name: 'Quadratic trend', type: 'line', data: [505, 515, 525] },
      ] })
      expect(selectionFromOption(projection, { seriesIndex: 0, dataIndex: 1, name: 'Feb' }, 'net-worth-trend', MONEY)?.values)
        .toEqual([{ label: 'Net worth', value: 520, unit: 'USD' }, { label: 'Quadratic trend', value: 515, unit: 'USD' }])
    })
  })

  it("reads a datum's explainValue before the geometry it draws, and a horizontal pair's x — never the category beside it", () => {
    // Movers draw magnitudes (a loss is a positive, hollow bar); the tooltip reports the signed change.
    const movers = chart({ xAxis: { type: 'value' }, yAxis: { type: 'category', data: ['Taxable', 'Liabilities'] }, series: [
      { name: 'Change', type: 'bar', data: [{ value: 100, explainValue: 100 }, { value: 40, explainValue: -40 }] },
    ] })
    expect(selectionFromOption(movers, { seriesIndex: 0, dataIndex: 1, name: 'Liabilities' }, 'net-worth-movers', MONEY))
      .toMatchObject({ label: 'Liabilities', values: [{ label: 'Change', value: -40, unit: 'USD' }] })
    // The ladder's income diamonds are [income, lane]: the value is the income, not "State".
    const ladder = chart({ xAxis: { type: 'value' }, yAxis: { type: 'category', data: ['Federal', 'State'] }, series: [
      { name: 'Taxable income', type: 'scatter', data: [[50000, 'Federal'], [60000, 'State']] },
    ] })
    expect(selectionFromOption(ladder, { seriesIndex: 0, dataIndex: 1, name: 'State' }, 'marginal-ladder', MONEY))
      .toMatchObject({ label: 'State', values: [{ label: 'Taxable income', value: 60000, unit: 'USD' }] })
  })

  // Review I12: the share is echarts' own — the click's `percent`, which the tooltips print with
  // toFixed(1) — worded as the card's tooltip words its whole ("of tax", "of the month").
  it("gives a pie slice the click's own percent as its share, worded by the card, and labels its value with the slice", () => {
    const donut = chart({ series: [
      { type: 'pie', data: [{ name: 'Rent', value: 300 }, { name: 'Food', value: 100 }, { name: 'Fun', value: 100 }] },
      { type: 'pie', data: [{ name: 'Inner', value: 1 }] },
    ] })
    // echarts' pie click params carry `percent` beside the fields EChartEventParams names.
    const click = { seriesIndex: 0, dataIndex: 1, name: 'Food', percent: 20 }
    expect(selectionFromOption(donut, click, 'month-pie', { ...MONEY, shareOf: 'the month' }))
      .toMatchObject({ label: 'Food', values: [{ label: 'Food', value: 100, unit: 'USD' }], explain: { share: { value: 0.2, of: 'the month' } } })
    expect(selectionFromOption(donut, click, 'month-pie')?.explain?.share?.of).toBe('the total')
  })

  it("seats a slice the way echarts' percent does when there is no click to read it from — a ‹ › step", () => {
    // 23.046% exactly; echarts seats it at 23.05 (the largest remainder takes the spare hundredth),
    // and the tooltip prints 23.05.toFixed(1). A bare value / sum would print 23.0.
    const pie = chart({ series: [{ type: 'pie', data: [{ name: 'Rent', value: 23046 }, { name: 'Rest', value: 76954 }] }] })
    expect(selectionFromOption(pie, { seriesIndex: 0, dataIndex: 0, name: 'Rent' }, 'pie')?.explain?.share?.value).toBeCloseTo(0.2305, 12)
    expect(selectionFromOption(pie, { seriesIndex: 0, dataIndex: 1, name: 'Rest' }, 'pie')?.explain?.share?.value).toBeCloseTo(0.7695, 12)
    // Nothing to share out: no share line.
    const empty = chart({ series: [{ type: 'pie', data: [{ name: 'Rent', value: 0 }] }] })
    expect(selectionFromOption(empty, { seriesIndex: 0, dataIndex: 0, name: 'Rent' }, 'pie')?.explain).toBeUndefined()
  })

  // Review P2 minor 5: a stepped slice's share is echarts' own seat. Pinned to the function echarts' pie
  // runs for a click's `percent` (getPercentSeats, echarts/lib/util/number.js) over many slice sets —
  // zeros, cents, every precision — so the dialog can never print a tenth its tooltip does not.
  it("seats every slice exactly as echarts' getPercentSeats does, at the series' own precision", () => {
    let seed = 20261209
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed / 2147483648
    }
    let compared = 0
    for (let round = 0; round < 240; round += 1) {
      const count = 2 + Math.floor(random() * 7)
      const values = Array.from({ length: count }, () => (random() < 0.15 ? 0 : Math.round(random() * 1e6) / 100))
      if (values.every((value) => value === 0)) continue
      const percentPrecision = round % 4
      const pie = chart({ series: [{ type: 'pie', percentPrecision, data: values.map((value, i) => ({ name: `Slice ${i}`, value })) }] })
      const seats = getPercentSeats(values, percentPrecision)
      for (let i = 0; i < count; i += 1) {
        expect(selectionFromOption(pie, { seriesIndex: 0, dataIndex: i, name: `Slice ${i}` }, 'pie')?.explain?.share?.value).toBe(seats[i] / 100)
        compared += 1
      }
      // A ‹ › step reads the same seat as a direct selection.
      expect(stepFromOption(pie, { seriesIndex: 0, dataIndex: 0 }, 1, 'pie')?.selection.explain?.share?.value).toBe(seats[1] / 100)
    }
    expect(compared).toBeGreaterThan(800)
  })

  it('falls through an empty element name to the next label source', () => {
    const fees = chart({ series: [{ name: 'Fees', type: 'bar', data: [5, 7] }] })
    expect(selectionFromOption(fees, { seriesIndex: 0, dataIndex: 1, name: '' }, 'fees')?.label).toBe('Fees 2')
  })

  // Review minor 4: a pair's number sits on the axis that holds the value. A horizontal chart runs its
  // categories down y, so its `[x, y]` keeps the value first — even where the category is an index,
  // which used to print as money. A heatmap cell keeps its value last.
  it("reads a horizontal pair's value on x even when its category is an index, and a heatmap cell's last", () => {
    const bars = chart({ xAxis: { type: 'value' }, yAxis: { type: 'category', data: ['Card A', 'Card B'] }, series: [
      { name: 'Net', type: 'bar', data: [[310, 0], [-45, 1]] },
    ] })
    expect(selectionFromOption(bars, { seriesIndex: 0, dataIndex: 1, name: 'Card B' }, 'card-value', MONEY)?.values)
      .toEqual([{ label: 'Net', value: -45, unit: 'USD' }])
    const upright = chart({ xAxis: { type: 'category', data: ['Jul', 'Aug'] }, yAxis: { type: 'value' }, series: [
      { name: 'Net worth', type: 'line', data: [[0, 100], [1, 200]] },
    ] })
    expect(selectionFromOption(upright, { seriesIndex: 0, dataIndex: 1 }, 'net-worth', MONEY))
      .toMatchObject({ label: 'Aug', values: [{ label: 'Net worth', value: 200, unit: 'USD' }] })
    const heat = chart({ xAxis: { type: 'category', data: ['Jul', 'Aug'] }, yAxis: { type: 'category', data: ['Food', 'Rent'] }, series: [
      { name: 'Spend', type: 'heatmap', data: [[0, 0, 12], [1, 1, 34]] },
    ] })
    expect(selectionFromOption(heat, { seriesIndex: 0, dataIndex: 1 }, 'heat', MONEY)?.values).toEqual([{ label: 'Spend', value: 34, unit: 'USD' }])
    // Stepping skips a horizontal chart's gaps by the same reading.
    const gappy = chart({ xAxis: { type: 'value' }, yAxis: { type: 'category', data: ['A', 'B', 'C'] }, series: [
      { name: 'Net', type: 'bar', data: [[10, 0], [null, 1], [30, 2]] },
    ] })
    expect(stepFromOption(gappy, { seriesIndex: 0, dataIndex: 0 }, 1, 'card-value', MONEY)?.selection.values).toEqual([{ label: 'Net', value: 30, unit: 'USD' }])
  })

  // Review minor 3: the words a tooltip prints about a datum — an estimate's mark, a provisional month's
  // note — travel with it as `explainNote` (its builder sets it beside the datum; nothing drawn changes),
  // and the dialog lists them as notes, once each, the column's other series' words included.
  it("carries a datum's qualifier as a note — and those of the other series it lists — once each", () => {
    const vests = chart({ xAxis: { type: 'category', data: ['Mar 2029', 'Sep 2030'] }, series: [
      { name: 'Grant A', type: 'bar', data: [4800, { value: 1430.55, estimate: true, explainNote: 'Estimated (est.)' }] },
      { name: 'Grant B', type: 'bar', data: [0, { value: 2174.39, estimate: true, explainNote: 'Estimated (est.)' }] },
    ] })
    expect(selectionFromOption(vests, { seriesIndex: 1, dataIndex: 1, name: 'Sep 2030' }, 'vesting', MONEY)).toMatchObject({
      values: [{ label: 'Grant B', value: 2174.39 }, { label: 'Grant A', value: 1430.55 }],
      explain: { notes: ['Estimated (est.)'] },
    })
    expect(selectionFromOption(vests, { seriesIndex: 0, dataIndex: 0, name: 'Mar 2029' }, 'vesting', MONEY)?.explain).toBeUndefined()
    // The note rides one drill line's datum; a click on another line at that month reads it too.
    const drill = chart({ xAxis: { type: 'category', data: ['Jul', 'Aug'] }, series: [
      { name: 'Checking', type: 'line', data: [100, { value: 120, explainNote: 'Aug 1 balances recorded early, on Jul 24 — provisional' }] },
      { name: 'Savings', type: 'line', data: [50, 60] },
    ] })
    expect(selectionFromOption(drill, { seriesIndex: 1, dataIndex: 1 }, 'drill', MONEY)?.explain)
      .toEqual({ notes: ['Aug 1 balances recorded early, on Jul 24 — provisional'] })
    // A marker's own lines come first; a qualifier it repeats is not listed twice.
    const marked = chart({ xAxis: { type: 'category', data: ['Jan 5', 'Jan 12'] }, series: [
      { name: 'Market value', type: 'line', data: [100, { value: 110, explainNote: 'Bought 1 VOO' }] },
      { name: 'Buys', type: 'scatter', data: [{ value: ['Jan 12', 110], events: [{ text: 'Bought 1 VOO' }, { text: 'Sold 1 VTI' }] }] },
    ] })
    expect(selectionFromOption(marked, { seriesIndex: 1, dataIndex: 0 }, 'performance', MONEY)?.explain).toEqual({ notes: ['Bought 1 VOO', 'Sold 1 VTI'] })
  })
})

// 2026-12-09 dialog surfaces spec §3.4–3.5: a sankey's node and link explain themselves from the
// chart's own data and links. Review C5: a node's share of a whole is the BUILDER's (`share` on the
// node, beside lane F3's kind / description / notes) — the adapter copies it and computes no whole.
// Every other share divides by a node's own drawn `value`. These options carry F3's fields.
describe('sankey nodes and links in the explain dialog', () => {
  const check = chart({ series: [{ type: 'sankey', data: [
    { name: 'Gross', value: 4000, depth: 0, description: 'The whole check before anything comes out.' },
    { name: 'Taxable', value: 3000, depth: 1, share: { value: 0.75, of: 'Gross pay' } },
    { name: 'Traditional 401(k)', value: 1000, depth: 1, notes: ['Entered on Paycheck → Profiles.'] },
    { name: 'Withholding', value: 940, depth: 2, notes: ['Federal and state together.', 'Withheld from each check.'] },
    // A builder figure a cent off its links' sum: the node's own value is the whole for its flows.
    { name: 'Net pay', value: 2060.01, depth: 3 },
  ], links: [
    { source: 'Gross', target: 'Taxable', value: 3000, description: 'Part of Gross that goes to Taxable.' },
    { source: 'Gross', target: 'Traditional 401(k)', value: 1000 },
    { source: 'Taxable', target: 'Withholding', value: 940 },
    { source: 'Taxable', target: 'Net pay', value: 2060 },
  ] }] })
  const node = (name: string, dataIndex: number) => ({ seriesIndex: 0, dataIndex, dataType: 'node', name })

  it("gives a node its figure, the builder's share, and its flows — largest first, each of the node's own value", () => {
    const selection = selectionFromOption(check, node('Taxable', 1), 'paycheck-sankey', MONEY)
    expect(selection).toMatchObject({ label: 'Taxable', values: [{ label: 'Taxable', value: 3000, unit: 'USD' }] })
    expect(selection?.explain).toEqual({
      share: { value: 0.75, of: 'Gross pay' },
      flows: {
        incoming: [{ label: 'Gross', value: 3000, share: 1 }],
        outgoing: [{ label: 'Net pay', value: 2060, share: 2060 / 3000 }, { label: 'Withholding', value: 940, share: 940 / 3000 }],
      },
    })
    expect(selectionFromOption(check, node('Net pay', 4), 'paycheck-sankey')?.explain?.flows?.incoming).toEqual([{ label: 'Taxable', value: 2060, share: 2060 / 2060.01 }])
  })

  it('computes no share where the builder gave none — no whole is ever summed from the columns', () => {
    expect(selectionFromOption(check, node('Withholding', 3), 'paycheck-sankey')?.explain?.share).toBeUndefined()
    expect(selectionFromOption(check, node('Gross', 0), 'paycheck-sankey')?.explain?.share).toBeUndefined()
    // A malformed share is no share.
    const odd = chart({ series: [{ type: 'sankey', data: [{ name: 'A', value: 1, share: { value: 'half', of: 'B' } }, { name: 'B', value: 2, share: { value: 0.5 } }], links: [{ source: 'A', target: 'B', value: 1 }] }] })
    expect(selectionFromOption(odd, node('A', 0), 'flow')?.explain?.share).toBeUndefined()
    expect(selectionFromOption(odd, node('B', 1), 'flow')?.explain?.share).toBeUndefined()
  })

  it("copies the builder's description and notes", () => {
    expect(selectionFromOption(check, node('Gross', 0), 'paycheck-sankey')?.explain).toEqual({
      about: 'The whole check before anything comes out.',
      aboutScope: 'element',
      flows: { incoming: [], outgoing: [{ label: 'Taxable', value: 3000, share: 0.75 }, { label: 'Traditional 401(k)', value: 1000, share: 0.25 }] },
    })
    expect(selectionFromOption(check, node('Traditional 401(k)', 2), 'paycheck-sankey')?.explain?.notes).toEqual(['Entered on Paycheck → Profiles.'])
    expect(selectionFromOption(check, node('Withholding', 3), 'paycheck-sankey')?.explain?.notes).toEqual(['Federal and state together.', 'Withheld from each check.'])
  })

  it("selects a node that carries no figure of its own, at echarts' own size: the larger of in and out", () => {
    const bare = chart({ series: [{ type: 'sankey', data: [{ name: 'Pay' }, { name: 'Cash' }, { name: 'Rent' }], links: [
      { source: 'Pay', target: 'Cash', value: 90 }, { source: 'Cash', target: 'Rent', value: 60 },
    ] }] })
    expect(selectionFromOption(bare, node('Cash', 1), 'cashflow')).toMatchObject({
      label: 'Cash', values: [{ label: 'Cash', value: 90 }],
      explain: { flows: { incoming: [{ label: 'Pay', value: 90, share: 1 }], outgoing: [{ label: 'Rent', value: 60, share: 60 / 90 }] } },
    })
  })

  it("gives a link its share of its source node's value and the From / To ends", () => {
    expect(selectionFromOption(check, { seriesIndex: 0, dataIndex: 0, dataType: 'edge' }, 'paycheck-sankey', MONEY)).toMatchObject({
      kind: 'flow', label: 'Gross → Taxable', sourceId: 'Gross', targetId: 'Taxable',
      values: [{ label: 'Flow', value: 3000, unit: 'USD' }],
      explain: {
        share: { value: 0.75, of: 'Gross' },
        about: 'Part of Gross that goes to Taxable.',
        aboutScope: 'element',
        flows: { incoming: [{ label: 'Gross', value: 4000, share: 0.75 }], outgoing: [{ label: 'Taxable', value: 3000, share: 1 }] },
      },
    })
    const plain = selectionFromOption(check, { seriesIndex: 0, dataIndex: 3, dataType: 'edge' }, 'paycheck-sankey')
    expect(plain?.explain?.about).toBeUndefined()
    expect(plain?.explain?.share).toEqual({ value: 2060 / 3000, of: 'Taxable' })
    expect(plain?.explain?.flows?.outgoing).toEqual([{ label: 'Net pay', value: 2060.01, share: 2060 / 2060.01 }])
  })

  it('resolves links that name their nodes by index', () => {
    const indexed = chart({ series: [{ type: 'sankey', data: [{ name: 'Pay', value: 90 }, { name: 'Cash', value: 90 }], links: [{ source: 0, target: 1, value: 90 }] }] })
    expect(selectionFromOption(indexed, { seriesIndex: 0, dataIndex: 0, dataType: 'edge' }, 'cashflow'))
      .toMatchObject({ kind: 'flow', label: 'Pay → Cash', sourceId: 'Pay', targetId: 'Cash' })
    expect(selectionFromOption(indexed, node('Cash', 1), 'cashflow')?.explain?.flows?.incoming).toEqual([{ label: 'Pay', value: 90, share: 1 }])
  })
})

// 2026-12-09 dialog surfaces spec §3.4: ‹ › step through the chart's elements — a sankey's nodes in
// data order or its links in link order, a generic chart's points in the clicked series (dataIndex
// ± 1, skipping gaps) — each neighbour selected exactly the way a click on it would select it.
describe('stepping through a chart', () => {
  const wealth = chart({ xAxis: { type: 'category', data: ['Jun', 'Jul', 'Aug', 'Sep'] }, series: [
    { name: 'Value', type: 'line', data: [90, null, 130, 160] },
    { name: 'Cost', type: 'line', data: [80, 90, 95, 99] },
  ] })

  it('anchors a click on its series and element, by index or by series name', () => {
    expect(anchorFromEvent(wealth, { seriesIndex: 1, dataIndex: 2 })).toEqual({ seriesIndex: 1, dataIndex: 2 })
    expect(anchorFromEvent(wealth, { seriesName: 'Cost', dataIndex: 0 })).toEqual({ seriesIndex: 1, dataIndex: 0 })
    expect(anchorFromEvent(wealth, { seriesIndex: 0 })).toBeNull()
    expect(anchorFromEvent(chart({ series: [{ type: 'sankey', data: [], links: [] }] }), { seriesIndex: 0, dataIndex: 3, dataType: 'edge' }))
      .toEqual({ seriesIndex: 0, dataIndex: 3, dataType: 'edge' })
  })

  it("steps the clicked series' points, skipping its gaps, and stops at either end", () => {
    const next = stepFromOption(wealth, { seriesIndex: 0, dataIndex: 2 }, 1, 'wealth', MONEY)
    expect(next?.anchor).toEqual({ seriesIndex: 0, dataIndex: 3 })
    expect(next?.selection).toEqual(selectionFromOption(wealth, { seriesIndex: 0, dataIndex: 3, name: 'Sep' }, 'wealth', MONEY))
    // Jul is a gap in Value: the step lands on Jun.
    expect(stepFromOption(wealth, { seriesIndex: 0, dataIndex: 2 }, -1, 'wealth')).toMatchObject({ anchor: { dataIndex: 0 }, selection: { label: 'Jun' } })
    expect(stepFromOption(wealth, { seriesIndex: 0, dataIndex: 3 }, 1, 'wealth')).toBeNull()
    expect(stepFromOption(wealth, { seriesIndex: 0, dataIndex: 0 }, -1, 'wealth')).toBeNull()
    // Cost has no gap.
    expect(stepFromOption(wealth, { seriesIndex: 1, dataIndex: 2 }, -1, 'wealth')?.selection.label).toBe('Jul')
  })

  // Review M10: a step never leaves the window the reader zoomed to.
  it('stays inside the dataZoom window', () => {
    const window = { startValue: 1, endValue: 2 }
    expect(stepFromOption(wealth, { seriesIndex: 1, dataIndex: 1 }, 1, 'wealth', { window })?.selection.label).toBe('Aug')
    expect(stepFromOption(wealth, { seriesIndex: 1, dataIndex: 2 }, 1, 'wealth', { window })).toBeNull()
    expect(stepFromOption(wealth, { seriesIndex: 1, dataIndex: 1 }, -1, 'wealth', { window })).toBeNull()
    // A marker steps by the category it sits at.
    const markers = chart({ xAxis: { type: 'category', data: ['Jan 5', 'Jan 12', 'Jan 19'] }, series: [
      { name: 'Market value', type: 'line', data: [100, 110, 120] },
      { name: 'Buys', type: 'scatter', data: [{ value: ['Jan 5', 100], events: [{ text: 'Bought 1 VOO' }] }, { value: ['Jan 19', 120], events: [{ text: 'Bought 2 VOO' }] }] },
    ] })
    expect(stepFromOption(markers, { seriesIndex: 1, dataIndex: 0 }, 1, 'performance', { window: { startValue: 0, endValue: 1 } })).toBeNull()
  })

  it('names a neighbour the way a click would: its own name, its category, or the y category of a horizontal chart', () => {
    const movers = chart({ xAxis: { type: 'value' }, yAxis: { type: 'category', data: ['Taxable', 'Cash', 'Liabilities'] }, series: [
      { name: 'Change', type: 'bar', data: [{ value: 100, explainValue: 100 }, { value: 30, explainValue: 30 }, { value: 40, explainValue: -40 }] },
    ] })
    expect(stepFromOption(movers, { seriesIndex: 0, dataIndex: 1 }, 1, 'movers')?.selection).toMatchObject({ label: 'Liabilities', values: [{ value: -40 }] })
    const ladder = chart({ xAxis: { type: 'value' }, yAxis: { type: 'category', data: ['Federal', 'State'] }, series: [
      { name: 'Taxable income', type: 'scatter', data: [[50000, 'Federal'], [60000, 'State']] },
    ] })
    expect(stepFromOption(ladder, { seriesIndex: 0, dataIndex: 0 }, 1, 'ladder')?.selection).toMatchObject({ label: 'State', values: [{ value: 60000 }] })
    const markers = chart({ xAxis: { type: 'category', data: ['Jan 5', 'Jan 12', 'Jan 19'] }, series: [
      { name: 'Market value', type: 'line', data: [100, 110, 120] },
      { name: 'Buys', type: 'scatter', data: [{ value: ['Jan 5', 100], events: [{ text: 'Bought 1 VOO' }] }, { value: ['Jan 19', 120], events: [{ text: 'Bought 2 VOO' }] }] },
    ] })
    expect(stepFromOption(markers, { seriesIndex: 1, dataIndex: 0 }, 1, 'performance')?.selection)
      .toMatchObject({ label: 'Jan 19', values: [{ label: 'Market value', value: 120 }], explain: { notes: ['Bought 2 VOO'] } })
    const pie = chart({ series: [{ type: 'pie', data: [{ name: 'Rent', value: 300 }, { name: 'Food', value: 100 }] }] })
    expect(stepFromOption(pie, { seriesIndex: 0, dataIndex: 0 }, 1, 'pie', { shareOf: 'tax' })?.selection).toMatchObject({ label: 'Food', explain: { share: { value: 0.25, of: 'tax' } } })
    expect(stepFromOption(pie, { seriesIndex: 0, dataIndex: 1 }, 1, 'pie')).toBeNull()
  })

  it('steps a sankey through its nodes in data order, and its links in link order', () => {
    const flow = chart({ series: [{ type: 'sankey', data: [{ name: 'Gross', value: 100 }, { name: 'Tax', value: 30 }, { name: 'Net', value: 70 }], links: [
      { source: 'Gross', target: 'Tax', value: 30 }, { source: 'Gross', target: 'Net', value: 70 },
    ] }] })
    expect(stepFromOption(flow, { seriesIndex: 0, dataIndex: 0, dataType: 'node' }, 1, 'flow'))
      .toMatchObject({ anchor: { seriesIndex: 0, dataIndex: 1, dataType: 'node' }, selection: { label: 'Tax' } })
    expect(stepFromOption(flow, { seriesIndex: 0, dataIndex: 2, dataType: 'node' }, 1, 'flow')).toBeNull()
    expect(stepFromOption(flow, { seriesIndex: 0, dataIndex: 0, dataType: 'edge' }, 1, 'flow'))
      .toMatchObject({ anchor: { dataIndex: 1, dataType: 'edge' }, selection: { kind: 'flow', label: 'Gross → Net' } })
    expect(stepFromOption(flow, { seriesIndex: 0, dataIndex: 0, dataType: 'edge' }, -1, 'flow')).toBeNull()
  })

  it('offers no step where the data is not a sequence (a treemap is a tree)', () => {
    const tree = chart({ series: [{ type: 'treemap', data: [{ name: 'Stocks', children: [{ name: 'ABC', value: 42 }] }, { name: 'Bonds', value: 8 }] }] })
    expect(stepFromOption(tree, { seriesIndex: 0, dataIndex: 0 }, 1, 'allocation')).toBeNull()
  })
})

// Spec §3.4 item 3: where a selection says nothing about itself, its dialog says what the CHART is —
// the card's own hint, headed "About this chart".
describe('withChartAbout', () => {
  const point: ChartSelection = { kind: 'point', id: 'nw:1', label: 'Aug', values: [{ label: 'Net worth', value: 200, unit: 'USD' }] }

  it("adds the card's hint as the chart's About, keeping every other explanation", () => {
    const shared = { ...point, explain: { share: { value: 0.25, of: 'tax' }, notes: ['Estimated.'] } }
    expect(withChartAbout(shared, 'What it shows.')).toEqual({
      ...shared, explain: { share: { value: 0.25, of: 'tax' }, notes: ['Estimated.'], about: 'What it shows.', aboutScope: 'chart' },
    })
    expect(withChartAbout(point, 'What it shows.').explain).toEqual({ about: 'What it shows.', aboutScope: 'chart' })
  })

  it('keeps the words a builder or an adapter gave the element itself', () => {
    const described = { ...point, explain: { about: 'Pay before anything comes out.', aboutScope: 'element' as const } }
    expect(withChartAbout(described, 'What it shows.')).toBe(described)
  })

  it('adds nothing for a card without a hint', () => {
    expect(withChartAbout(point, '')).toBe(point)
    expect(withChartAbout(point, '   ')).toBe(point)
  })
})

// Review round 3: a page's own adapter notes what its chart's tooltip qualifies the element with — the
// words spread into the selection it builds, as the generic adapter lists a datum's explainNote.
describe('explainNotes', () => {
  it('lists the words given once each, in order, and drops the blanks', () => {
    expect(explainNotes('Month to date (in progress)', null, undefined, '', 'Not entered', 'Month to date (in progress)')).toEqual({
      explain: { notes: ['Month to date (in progress)', 'Not entered'] },
    })
  })

  it('adds nothing when there is nothing to note', () => {
    expect(explainNotes()).toEqual({})
    expect(explainNotes(null, undefined, '')).toEqual({})
  })
})

// 2026-12-09 dialog polish spec §8.1 (D42): the explain dialog's title dot is the colour echarts drew the element
// in — only a plain colour, from a click's params or the same params read back from the instance.
describe('the colour a selection is drawn in (D42)', () => {
  describe('plainColor', () => {
    it('accepts #rgb, #rrggbb, rgb(…), rgba(…) and hsl(…) as they are', () => {
      for (const color of ['#4af', '#3b82c4', '#3B82C4', 'rgb(59, 130, 196)', 'rgb(59 130 196)', 'rgba(59,130,196,0.4)',
        'rgb(59 130 196 / 40%)', 'hsl(208, 54%, 50%)', 'hsl(208deg 54% 50%)']) {
        expect(plainColor(color)).toBe(color)
      }
      expect(plainColor('  #3b82c4 ')).toBe('#3b82c4')
    })

    it('trims the alpha of #rrggbbaa, as the tooltip swatch reads a token at an alpha as its token', () => {
      expect(plainColor('#3b82c466')).toBe('#3b82c4')
      expect(plainColor('#3b82c400')).toBe('#3b82c4')
    })

    it('rejects gradients, patterns, transparent and anything else', () => {
      const gradient = { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: '#3b82c4' }, { offset: 1, color: '#0000' }] }
      const pattern = { image: 'data:image/png;base64,AAAA', repeat: 'repeat' }
      for (const value of [gradient, pattern, 'transparent', 'none', 'red', 'source', '', '#3b82', '#3b82c', 'hsla(208, 54%, 50%, 0.5)',
        'rgb(59, 130)', 'rgb(59, 130, 196); background: url(x)', 'var(--accent)', null, undefined, 42]) {
        expect(plainColor(value), String(value)).toBeUndefined()
      }
    })
  })

  describe('colorOf, a click', () => {
    it("reads the params' colour", () => {
      expect(colorOf({ color: '#3b82c4', borderColor: '#101010' })).toBe('#3b82c4')
      expect(colorOf({ color: 'rgba(225, 87, 89, 0.8)' })).toBe('rgba(225, 87, 89, 0.8)')
    })

    it("falls back to the border where the fill is transparent — a loss bar — or no plain colour", () => {
      expect(colorOf({ color: 'transparent', borderColor: '#e15759' })).toBe('#e15759')
      expect(colorOf({ color: { type: 'linear', colorStops: [] }, borderColor: '#59a14f' })).toBe('#59a14f')
      expect(colorOf({ color: 'transparent', borderColor: 'transparent' })).toBeUndefined()
      expect(colorOf({ color: 'transparent' })).toBeUndefined()
      expect(colorOf({})).toBeUndefined()
    })

    it('gives a sankey link none, and a sankey node its own', () => {
      expect(colorOf({ dataType: 'edge', color: '#3b82c4', borderColor: '#3b82c4' })).toBeUndefined()
      expect(colorOf({ dataType: 'node', color: '#76b7b2' })).toBe('#76b7b2')
    })

    // A hollow marker — ESPP's sold lots, `color: SURFACE, borderColor: PALETTE[1]` — is drawn by its border: its
    // fill is the chart's surface in whichever theme is on, which is no colour of the element's.
    it("reads a hollow marker's border: a fill in either theme's surface is no colour", () => {
      expect(colorOf({ color: DARK.surface, borderColor: DARK.palette[1] })).toBe(DARK.palette[1])
      expect(colorOf({ color: LIGHT.surface, borderColor: LIGHT.palette[1] })).toBe(LIGHT.palette[1])
      expect(colorOf({ color: '#FFF', borderColor: LIGHT.palette[1] })).toBe(LIGHT.palette[1])
      expect(colorOf({ color: `${DARK.surface.toUpperCase()}CC`, borderColor: DARK.palette[1] })).toBe(DARK.palette[1])
      // A border in the surface is the gap between elements (a treemap's tiles), no dot either.
      expect(colorOf({ color: 'transparent', borderColor: DARK.surface })).toBeUndefined()
      expect(colorOf({ color: LIGHT.surface })).toBeUndefined()
    })
  })

  // Spec §8.1 as amended: the generic pin, and a page adapter whose selection IS the element clicked (a donut slice,
  // a treemap tile), dot the selection in the click's colour; nothing else is coloured for them.
  describe('withColorOf, a selection that is the element clicked', () => {
    const slice: ChartSelection = { kind: 'entity', id: 'household:bonds', label: 'Bonds', entityType: 'allocation', entityId: 'bonds', values: [{ label: 'Priced market value', value: 640, unit: 'USD' }] }

    it("dots the selection in the click's colour, leaving the selection it was given as it was", () => {
      const dotted = withColorOf(slice, { color: '#59a14f', borderColor: '#2a2f3a' })
      expect(dotted).toEqual({ ...slice, color: '#59a14f' })
      expect(slice).not.toHaveProperty('color')
    })

    it('hands the very selection back where the click carries no plain colour', () => {
      expect(withColorOf(slice, { color: { type: 'radial', colorStops: [] } })).toBe(slice)
      expect(withColorOf(slice, { dataType: 'edge', color: '#59a14f' })).toBe(slice)
      expect(withColorOf(slice, {})).toBe(slice)
    })
  })

  describe('colorAt, read back from the instance', () => {
    /** A drawn chart in miniature: a visual colour, and the params a click on the element would carry. */
    function instance({ visual, params, inside = (raw: number) => raw }: {
      visual: () => unknown
      params?: (dataIndex: number, dataType?: string) => object
      inside?: (raw: number) => number
    }) {
      const asked: unknown[] = []
      const chart = {
        getVisual: (finder: unknown, type: unknown) => { asked.push([finder, type]); return visual() },
        getModel: () => ({
          getSeriesByIndex: (index: number) => index !== 1 ? undefined : {
            getData: () => ({ indexOfRawIndex: inside }),
            getDataParams: (dataIndex: number, dataType?: string) => { asked.push(['params', dataIndex, dataType]); return params?.(dataIndex, dataType) ?? {} },
          },
        }),
      }
      return { chart: chart as unknown as EChartsInstance, asked }
    }

    it("reads the element's visual colour first", () => {
      const { chart, asked } = instance({ visual: () => '#3b82c4' })
      expect(colorAt(chart, { seriesIndex: 1, dataIndex: 4 })).toBe('#3b82c4')
      expect(asked).toEqual([[{ seriesIndex: 1, dataIndex: 4 }, 'color']])
    })

    it('reads the params a click would carry for a transparent fill, by the index inside the drawn data', () => {
      const { chart, asked } = instance({ visual: () => 'transparent', params: () => ({ color: 'transparent', borderColor: '#e15759' }), inside: (raw) => raw - 2 })
      expect(colorAt(chart, { seriesIndex: 1, dataIndex: 4 })).toBe('#e15759')
      expect(asked.at(-1)).toEqual(['params', 2, undefined])
    })

    it("reads a hollow marker's params, its border, where its visual colour is the chart's surface", () => {
      const { chart, asked } = instance({ visual: () => LIGHT.surface, params: () => ({ color: LIGHT.surface, borderColor: LIGHT.palette[1] }) })
      expect(colorAt(chart, { seriesIndex: 1, dataIndex: 3 })).toBe(LIGHT.palette[1])
      expect(asked.at(-1)).toEqual(['params', 3, undefined])
    })

    it('is no colour where the element is not drawn, or the instance is not ready', () => {
      expect(colorAt(instance({ visual: () => 'transparent', params: () => ({ color: '#3b82c4' }), inside: () => -1 }).chart, { seriesIndex: 1, dataIndex: 4 })).toBeUndefined()
      expect(colorAt(instance({ visual: () => 'transparent' }).chart, { seriesIndex: 0, dataIndex: 4 })).toBeUndefined()
      expect(colorAt(instance({ visual: () => { throw new TypeError("Cannot read properties of undefined (reading 'getData')") } }).chart, { seriesIndex: 1, dataIndex: 4 })).toBeUndefined()
      const midRebuild = { getVisual: () => undefined, getModel: () => { throw new TypeError('disposed') } } as unknown as EChartsInstance
      expect(colorAt(midRebuild, { seriesIndex: 1, dataIndex: 4 })).toBeUndefined()
      expect(colorAt(null, { seriesIndex: 1, dataIndex: 4 })).toBeUndefined()
    })

    it('gives a sankey link none without asking the chart', () => {
      const { chart, asked } = instance({ visual: () => '#3b82c4' })
      expect(colorAt(chart, { seriesIndex: 1, dataIndex: 0, dataType: 'edge' })).toBeUndefined()
      expect(asked).toEqual([])
    })
  })
})
