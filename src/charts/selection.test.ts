import { describe, expect, it } from 'vitest'
import { initialZoomWindow, selectionFromOption, selectionFromRow } from './selection'
import { isApplicationSource } from '../types/metrics'
import type { EChartsOption } from './echarts'

// Fixtures held in a const lose echarts' literal types; the adapter reads them as plain records anyway.
const chart = (value: object) => value as EChartsOption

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
    expect(selectionFromOption(wealth, { seriesIndex: 0, dataIndex: 1, name: 'Aug' }, 'wealth', { unit: 'USD' })?.values)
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
    const selection = selectionFromOption(vests, { seriesIndex: 0, dataIndex: 0, name: 'Mar' }, 'vests', { unit: { Shares: 'count', default: 'USD' } })
    expect(selection?.values.map((value) => [value.label, value.unit])).toEqual([['Shares', 'count'], ['Value', 'USD'], ['toString', 'USD']])
  })

  it('never turns a helper series into a row — the silent placeholder, a wash the tooltip hides', () => {
    const waterfall = chart({ xAxis: { type: 'category', data: ['Gross', 'Federal', 'Take-home'] }, series: [
      { name: 'placeholder', type: 'bar', stack: 'w', silent: true, tooltip: { show: false }, data: [0, 900, 0] },
      { name: 'Amount', type: 'bar', stack: 'w', data: [1000, 100, 900] },
      { name: 'wash-above-base', type: 'line', tooltip: { show: false }, data: [1, 2, 3] },
    ] })
    expect(selectionFromOption(waterfall, { seriesIndex: 1, dataIndex: 1, name: 'Federal' }, 'tax-waterfall', { unit: 'USD' }))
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
    expect(selectionFromOption(multiples, { seriesIndex: 1, dataIndex: 1, name: 'Aug' }, 'trends', { unit: 'USD' }))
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
      expect(selectionFromOption(history, { seriesIndex: 1, dataIndex: 1 }, 'performance', { unit: 'USD' }))
        .toMatchObject({ label: 'Jan 19', date: 'Jan 19', index: 2, values: [{ label: 'Market value', value: 120, unit: 'USD' }] })
      expect(selectionFromOption(history, { seriesIndex: 1, dataIndex: 1 }, 'performance')?.values).toHaveLength(1)
    })

    it("carries a marker's own lines — what its tooltip says happened — as the notes", () => {
      expect(selectionFromOption(history, { seriesIndex: 1, dataIndex: 0 }, 'performance')?.explain).toEqual({ notes: ['Bought 1 VOO'] })
      expect(selectionFromOption(history, { seriesIndex: 0, dataIndex: 1, name: 'Jan 12' }, 'performance')?.explain).toBeUndefined()
    })

    it("lists a data point's own value first — the live ping, a projection dot", () => {
      expect(selectionFromOption(history, { seriesIndex: 2, dataIndex: 0 }, 'performance', { unit: 'USD' }))
        .toMatchObject({ label: 'Jan 26', values: [{ label: 'Live', value: 125, unit: 'USD' }, { label: 'Market value', value: null, unit: 'USD' }] })
      const projection = chart({ xAxis: { type: 'category', data: ['Jan', 'Feb', 'Mar'] }, series: [
        // Shorter than the axis: snapshots end where the fitted trend carries on.
        { name: 'Net worth', type: 'scatter', data: [500, { value: 520, itemStyle: { color: '#3987e5' } }] },
        { name: 'Quadratic trend', type: 'line', data: [505, 515, 525] },
      ] })
      expect(selectionFromOption(projection, { seriesIndex: 0, dataIndex: 1, name: 'Feb' }, 'net-worth-trend', { unit: 'USD' })?.values)
        .toEqual([{ label: 'Net worth', value: 520, unit: 'USD' }, { label: 'Quadratic trend', value: 515, unit: 'USD' }])
    })
  })

  it("reads a datum's figure before the geometry it draws, and a horizontal pair's x — never the category beside it", () => {
    // Movers draw magnitudes (a loss is a positive, hollow bar); the tooltip reports the signed figure.
    const movers = chart({ xAxis: { type: 'value' }, yAxis: { type: 'category', data: ['Taxable', 'Liabilities'] }, series: [
      { name: 'Change', type: 'bar', data: [{ value: 100, figure: 100 }, { value: 40, figure: -40 }] },
    ] })
    expect(selectionFromOption(movers, { seriesIndex: 0, dataIndex: 1, name: 'Liabilities' }, 'net-worth-movers', { unit: 'USD' }))
      .toMatchObject({ label: 'Liabilities', values: [{ label: 'Change', value: -40, unit: 'USD' }] })
    // The ladder's income diamonds are [income, lane]: the value is the income, not "State".
    const ladder = chart({ xAxis: { type: 'value' }, yAxis: { type: 'category', data: ['Federal', 'State'] }, series: [
      { name: 'Taxable income', type: 'scatter', data: [[50000, 'Federal'], [60000, 'State']] },
    ] })
    expect(selectionFromOption(ladder, { seriesIndex: 0, dataIndex: 1, name: 'State' }, 'marginal-ladder', { unit: 'USD' }))
      .toMatchObject({ label: 'State', values: [{ label: 'Taxable income', value: 60000, unit: 'USD' }] })
  })

  it('gives a pie slice its share of its own ring and labels its value with the slice', () => {
    const donut = chart({ series: [
      { type: 'pie', data: [{ name: 'Rent', value: 300 }, { name: 'Food', value: 100 }, { name: 'Fun', value: 100 }] },
      { type: 'pie', data: [{ name: 'Inner', value: 1 }] },
    ] })
    expect(selectionFromOption(donut, { seriesIndex: 0, dataIndex: 1, name: 'Food' }, 'month-pie', { unit: 'USD' }))
      .toMatchObject({ label: 'Food', values: [{ label: 'Food', value: 100, unit: 'USD' }], explain: { share: { value: 0.2, of: 'the total' } } })
  })

  it("reads the slice's share the way echarts' percent does — largest remainder at two decimals — so it matches the tooltip", () => {
    // 23.046% exactly; echarts seats it at 23.05 (the largest remainder takes the spare hundredth),
    // and the tooltip prints 23.05.toFixed(1). A bare value / sum would print 23.0.
    const pie = chart({ series: [{ type: 'pie', data: [{ name: 'Rent', value: 23046 }, { name: 'Rest', value: 76954 }] }] })
    expect(selectionFromOption(pie, { seriesIndex: 0, dataIndex: 0, name: 'Rent' }, 'pie')?.explain?.share?.value).toBeCloseTo(0.2305, 12)
    expect(selectionFromOption(pie, { seriesIndex: 0, dataIndex: 1, name: 'Rest' }, 'pie')?.explain?.share?.value).toBeCloseTo(0.7695, 12)
    // Nothing to share out: no share line.
    const empty = chart({ series: [{ type: 'pie', data: [{ name: 'Rent', value: 0 }] }] })
    expect(selectionFromOption(empty, { seriesIndex: 0, dataIndex: 0, name: 'Rent' }, 'pie')?.explain).toBeUndefined()
  })

  it('falls through an empty element name to the next label source', () => {
    const fees = chart({ series: [{ name: 'Fees', type: 'bar', data: [5, 7] }] })
    expect(selectionFromOption(fees, { seriesIndex: 0, dataIndex: 1, name: '' }, 'fees')?.label).toBe('Fees 2')
  })
})
