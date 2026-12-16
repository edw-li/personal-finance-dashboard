import { describe, expect, it, vi } from 'vitest'
import { netWorthStackOption } from '../components/networth/netWorthChartOptions'
import { spendingBarsOption } from '../components/spending/spendingChartOptions'
import type { NetWorthTimeseries, SpendingMatrix } from '../types/api'
import { CATEGORY_HUES } from './entities'
import type { CategoryFold } from './entities'
import type { EChartsOption } from './echarts'
import { BAR_MARKS, LINE, grid, monthAxis } from './grammar'
import { legendFor } from './legend'
import { LEGEND_ROOM, READOUT_BAND, READOUT_DECALS, READOUT_MAX_SERIES, READOUT_NAME_CAP, legendGridTop, readoutAt, readoutPlotOption, readoutSpec, withCanvasLegend } from './readout'
import type { ReadoutSpec } from './readout'
import { referenceLine } from './reference'
import { PALETTE } from './theme'
import { axisTooltip } from './tooltip'
import type { AxisTooltipParam } from './tooltip'

// Made-up figures throughout.
const MONTHS = ['Jun 2026', 'Jul 2026', 'Aug 2026', 'Sep 2026']
const stackOption = (over: Partial<Record<string, unknown>> = {}) => ({
  grid: grid(),
  legend: legendFor(5, { Budget: false }),
  tooltip: axisTooltip({ groups: ['Rent', 'Food', 'Other'], shareOf: true, references: ['Budget'], absentText: 'nothing entered', pointer: 'shadow' }),
  xAxis: monthAxis(MONTHS, { gap: true }),
  yAxis: { type: 'value' },
  series: [
    { ...BAR_MARKS, type: 'bar', stack: 's', name: 'Rent', color: PALETTE[0], data: [1500, 1500, 1550.5, null] },
    { ...BAR_MARKS, type: 'bar', stack: 's', name: 'Food', color: PALETTE[1], data: [420.25, { value: 380, itemStyle: { opacity: 0.5 } }, 12345.67, null] },
    { ...BAR_MARKS, type: 'bar', stack: 's', name: 'Other', color: PALETTE[2], data: [80, 120.4, -30, null] },
    { ...LINE, name: 'Net pay', color: PALETTE[3], data: [5000, 5100, 5100, null] },
    referenceLine('Budget', [2000, 2000, 2100, 2100]),
  ],
  ...over,
}) as unknown as EChartsOption

const specOf = (option: EChartsOption): ReadoutSpec => {
  const spec = readoutSpec(option)
  if (spec === null) throw new Error('no readout')
  return spec
}

/** The params echarts hands the axis formatter for `index`: one per SHOWN series. */
function paramsAt(option: EChartsOption, index: number, selected: Record<string, boolean> = {}): AxisTooltipParam[] {
  const series = (option as { series: { name: string; type: string; data: unknown[] }[] }).series
  const label = ((option as { xAxis: { data: string[] } }).xAxis.data)[index]
  return series.flatMap((s, seriesIndex) => {
    if (selected[s.name] === false) return []
    if (s.type === 'scatter') {
      return s.data.flatMap((item, dataIndex) => {
        const value = (item as { value: unknown[] }).value
        return value[0] === label ? [{ seriesIndex, seriesName: s.name, seriesType: s.type, dataIndex, value, data: item, axisValueLabel: label }] : []
      })
    }
    const item = s.data[index]
    const value = item !== null && typeof item === 'object' ? (item as { value: unknown }).value : item
    return [{ seriesIndex, seriesName: s.name, seriesType: s.type, dataIndex: index, value, data: item, axisValueLabel: label }]
  })
}

const tooltipHtml = (option: EChartsOption, index: number, selected: Record<string, boolean> = {}) =>
  ((option as { tooltip: { formatter: (p: unknown) => string } }).tooltip.formatter)(paramsAt(option, index, selected))

/** Every figure the readout prints for a column, checked against the tooltip's own html. */
function expectSameFigures(option: EChartsOption, index: number, selected: Record<string, boolean> = {}) {
  const html = tooltipHtml(option, index, selected)
  const column = readoutAt(specOf(option), index, selected)
  for (const row of column.rows) {
    if (row.value === null) continue
    // The tooltip prints "value (share)" in one cell; the readout splits the two.
    expect(html).toContain(`<span class="chart-tip-value">${row.value}${row.share ? ` (${row.share})` : ''}</span>`)
  }
  if (column.total) expect(html).toContain(`${column.total.label}</span><span class="chart-tip-value">${column.total.value}</span>`)
  return column
}

describe('readoutSpec — which charts can read in their legend', () => {
  it('takes a category time axis with a grammar axis tooltip and a legend', () => {
    const spec = specOf(stackOption())
    expect(spec.categories).toEqual(MONTHS)
    expect(spec.items.map((i) => [i.name, i.kind, i.shape])).toEqual([
      ['Rent', 'group', 'square'], ['Food', 'group', 'square'], ['Other', 'group', 'square'], ['Net pay', 'data', 'line'], ['Budget', 'ref', 'line'],
    ])
    expect(spec.items[0].paint).toBe('var(--chart-1)')
  })

  it('leaves a chart its tooltip where the row has nothing to line up with', () => {
    expect(readoutSpec(null)).toBeNull()
    expect(readoutSpec(stackOption({ xAxis: { type: 'time' } }))).toBeNull()
    expect(readoutSpec(stackOption({ legend: undefined }))).toBeNull()
    expect(readoutSpec(stackOption({ tooltip: { trigger: 'axis', formatter: () => '' } }))).toBeNull()
    expect(readoutSpec(stackOption({ tooltip: axisTooltip({ footer: () => ['a band'] }) }))).toBeNull()
    expect(readoutSpec(stackOption({ series: [{ type: 'pie', name: 'x', data: [] }] }))).toBeNull()
  })

  it(`lists at most ${READOUT_MAX_SERIES} value series; references do not count`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...LINE, name: `S${i}`, data: [1, 2, 3, 4] }))
    expect(readoutSpec(stackOption({ series: [...many(READOUT_MAX_SERIES), referenceLine('Budget', [1, 1, 1, 1])] }))).not.toBeNull()
    expect(readoutSpec(stackOption({ series: many(READOUT_MAX_SERIES + 1) }))).toBeNull()
  })
})

describe('readoutAt — the tooltip’s figures, in the legend', () => {
  it('prints every value, share and total exactly as the tooltip formatter does for the same column', () => {
    const option = stackOption()
    for (let index = 0; index < MONTHS.length - 1; index += 1) expectSameFigures(option, index)
    const column = expectSameFigures(option, 1)
    expect(column.head).toBe('Jul 2026')
    expect(column.rows.find((r) => r.name === 'Food')).toEqual({ name: 'Food', value: '$380.00', share: '19.0%', off: false })
    expect(column.total).toEqual({ label: 'Total', value: '$2,000.40' })
  })

  it('reads a column with no group value as the tooltip does: its absent line, no total, dashes kept for the row', () => {
    const column = readoutAt(specOf(stackOption()), 3, {})
    expect(column.total).toBeNull()
    expect(column.absent).toBe('nothing entered')
    expect(column.rows.find((r) => r.name === 'Rent')?.value).toBeNull()
    expect(column.rows.find((r) => r.name === 'Budget')?.value).toBe('$2,100.00')
  })

  it('shares sum to the whole, and a hidden series stays in the row, off, out of the shares and the total', () => {
    const option = stackOption()
    const spec = specOf(option)
    const sum = (rows: { share: string | null }[]) => rows.reduce((total, r) => total + (r.share === null ? 0 : Number.parseFloat(r.share)), 0)
    expect(sum(readoutAt(spec, 0, {}).rows)).toBeCloseTo(100, 0)
    const hidden = expectSameFigures(option, 0, { Food: false })
    expect(hidden.rows.find((r) => r.name === 'Food')).toMatchObject({ off: true, value: null, share: null })
    expect(sum(hidden.rows)).toBeCloseTo(100, 0)
    expect(hidden.total?.value).toBe('$1,580.00')
  })

  it("reads a real Spending bars option as its tooltip does, the deselected budget included once it is shown", () => {
    const matrix = {
      months: ['2026-06-01', '2026-07-01'],
      categories: [],
      series: [
        { category_id: 1, values: ['1800.00', '1800.00'], budgets: [null, null] },
        { category_id: 2, values: ['512.34', null], budgets: [null, null] },
        { category_id: 3, values: ['99.99', '45.50'], budgets: [null, null] },
      ],
      totals: ['2412.33', '1845.50'],
      net_pay: ['5400.00', '5400.00'],
      four_pct_rule: ['3000.00', '3000.00'],
      total_budget: ['2500.00', '2500.00'],
    } as unknown as SpendingMatrix
    const fold: CategoryFold = { ids: [1, 2], colors: new Map([[1, CATEGORY_HUES[0]], [2, CATEGORY_HUES[1]]]) }
    const option = spendingBarsOption({
      matrix, fold, nameById: new Map([[1, 'Rent'], [2, 'Food'], [3, 'Fun']]), monthLabels: ['Jun 2026', 'Jul 2026'],
      range: { preset: 'all' }, selected: {},
    }) as EChartsOption
    const spec = specOf(option)
    expect(spec.items.map((i) => i.name)).toEqual(['Rent', 'Food', 'Other', 'Net pay', 'Sustainable spend', 'Total budget'])
    expectSameFigures(option, 0, { 'Total budget': false })
    expectSameFigures(option, 1, { 'Total budget': true })
  })

  it('reads a real Net worth stack in each of its three modes, a saved note as plain text', () => {
    const ts = {
      months: ['2026-06-01', '2026-07-01', '2026-08-01'],
      accounts: [],
      series: [],
      group_totals: {
        cash: ['100.00', '110.00', '120.00'], pre_tax: ['200.00', '210.00', '220.00'], post_tax: ['0.00', '0.00', '0.00'],
        taxable: ['300.00', '310.00', '320.00'], equity: ['0.00', '0.00', '0.00'], other: ['0.00', '0.00', '0.00'],
        liability: ['-50.00', '-40.00', '-30.00'],
      },
      net_worth: ['550.00', '590.00', '630.00'],
      mom_pct: [null, '0.072727', '0.067797'],
      notes: [null, 'sold <em>car</em>', null],
      owner_series: [
        { person_id: 1, name: 'Me', values: ['400.00', '430.00', '460.00'] },
        { person_id: null, name: null, values: ['150.00', '160.00', '170.00'] },
      ],
    } as unknown as NetWorthTimeseries
    const people = [{ id: 1, name: 'Me', is_primary: true }]
    for (const mode of ['group', 'owner', 'share'] as const) {
      const option = netWorthStackOption({ ts, mode, people, marriageDate: null, range: { preset: 'all' }, selected: {} }) as EChartsOption
      for (let index = 0; index < 3; index += 1) expectSameFigures(option, index)
    }
    const group = netWorthStackOption({ ts, mode: 'group', people, marriageDate: null, range: { preset: 'all' }, selected: {} }) as EChartsOption
    const spec = specOf(group)
    expect(spec.hasNotes).toBe(true)
    expect(readoutAt(spec, 1, {}).annotations).toEqual(['sold <em>car</em>'])
    expect(readoutAt(spec, 0, {}).annotations).toEqual([])
    // Its tooltip prints no shares, so neither does its readout: no figure the tooltip does not print.
    expect(readoutAt(spec, 0, {}).rows.every((r) => r.share === null)).toBe(true)
    expect(readoutAt(spec, 0, {}).total).toEqual({ label: 'Assets', value: '$600.00' })
  })
})

describe('the reserved widths', () => {
  it('hold the longest text of every column, so no column is wider than the slot it is shown in', () => {
    const spec = specOf(stackOption())
    expect(spec.widths.value).toBe('$12,345.67'.length)
    for (let index = 0; index < MONTHS.length; index += 1) {
      for (const selected of [{}, { Food: false }, { Rent: false, Food: false }] as Record<string, boolean>[]) {
        const column = readoutAt(spec, index, selected)
        expect(column.head.length).toBeLessThanOrEqual(spec.widths.head)
        for (const row of column.rows) {
          expect(row.value?.length ?? 0).toBeLessThanOrEqual(spec.widths.value)
          expect(row.share?.length ?? 0).toBeLessThanOrEqual(spec.widths.share)
        }
        expect((column.total?.value ?? column.absent ?? '').length).toBeLessThanOrEqual(spec.widths.total)
      }
    }
  })

  it('do not depend on the column being read: they are the spec’s, worked out once', () => {
    const spec = specOf(stackOption())
    const before = { ...spec.widths }
    readoutAt(spec, 0, {})
    readoutAt(spec, 3, { Rent: false })
    expect(spec.widths).toEqual(before)
  })

  it('hold room for the longest series name, up to a cap, so the row does not cut a name it has room for', () => {
    const spec = specOf(stackOption())
    expect(spec.widths.name).toBe(Math.max(...spec.items.map((item) => item.name.length)))
    expect(spec.widths.name).toBeLessThanOrEqual(READOUT_NAME_CAP)
    const long = stackOption()
    const series = (long as { series: { name?: string }[] }).series
    series[0].name = 'An account with a very long name indeed'
    // One long name cannot spread every item across the card: past the cap the name is cut.
    expect(readoutSpec(long)?.widths.name).toBe(READOUT_NAME_CAP)
  })
})

describe('readoutPlotOption — the canvas of a readout card', () => {
  it('turns the floating box off, marks the column with the soft band, hides the canvas legend and gives its room to the plot', () => {
    const option = stackOption()
    const plot = readoutPlotOption(option, specOf(option), { patterns: false }) as Record<string, unknown> & {
      tooltip: Record<string, unknown>; legend: Record<string, unknown>; grid: { top: number }
    }
    expect(plot.tooltip).toMatchObject({ trigger: 'axis', showContent: false, axisPointer: { type: 'shadow', shadowStyle: { color: READOUT_BAND } } })
    expect(plot.tooltip.formatter).toBe((option as { tooltip: { formatter: unknown } }).tooltip.formatter)
    expect(plot.legend).toMatchObject({ show: false, selected: { Budget: false } })
    expect(plot.grid.top).toBe(grid().top - LEGEND_ROOM)
    expect(legendGridTop(option)).toBe(grid().top)
    expect((plot.series as { itemStyle?: { decal?: unknown } }[]).some((s) => s.itemStyle?.decal !== undefined)).toBe(false)
  })

  it("under Chart patterns pins echarts' textures on the fills in legend order, so each swatch can wear its own", () => {
    const option = stackOption()
    const spec = specOf(option)
    const series = (readoutPlotOption(option, spec, { patterns: true }) as { series: { name: string; itemStyle?: { decal?: unknown; borderWidth?: number } }[] }).series
    expect(spec.items.map((i) => i.decal)).toEqual([0, 1, 2, null, null])
    expect(series[0].itemStyle).toMatchObject({ decal: READOUT_DECALS[0], borderWidth: 1 })
    expect(series[2].itemStyle?.decal).toBe(READOUT_DECALS[2])
    expect(series[3].itemStyle?.decal).toBeUndefined()
  })
})

describe('withCanvasLegend — an export keeps its legend', () => {
  it('shows the canvas legend in its own room for the snapshot, then puts it away and the animation back, all still', () => {
    const calls: unknown[] = []
    const chart = {
      getOption: vi.fn(() => ({ animation: 'auto' })),
      setOption: vi.fn((o: unknown) => { calls.push(o) }),
      getDataURL: vi.fn(() => { calls.push('snapshot'); return 'data:image/png;base64,X' }),
    }
    const url = withCanvasLegend(chart, 40).getDataURL({ pixelRatio: 2, backgroundColor: '#000' })
    expect(url).toBe('data:image/png;base64,X')
    expect(calls).toEqual([
      { animation: false, legend: { show: true }, grid: { top: 40 } },
      'snapshot',
      { animation: false, legend: { show: false }, grid: { top: 40 - LEGEND_ROOM } },
      { animation: 'auto' },
    ])
  })
})
