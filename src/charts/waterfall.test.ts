import { describe, expect, it } from 'vitest'
import { tooltipRows } from '../testing/tooltipRows'
import { OTHER_SERIES_COLOR, POSITIVE, SEQUENTIAL_BLUE, SURFACE } from './theme'
import type { EChartsOption } from './echarts'
import { selectionFromOption } from './selection'
import { formatSelectionValue } from '../utils/metricReceipt'
import { isGrammarTooltip } from './tooltip'
import { waterfallCsv, waterfallSeries, waterfallSteps, waterfallTooltip } from './waterfall'

// The 2024 tax year (taxChartOptions.test's canonical table): gross, seven taxes, take-home.
const TAXES: [string, number][] = [
  ['Federal', 40782.88], ['State', 15901.12], ['Medicare', 3634.95], ['Soc. Sec.', 10453.2],
  ['SDI', 1950], ['Cap. gains', 26.87], ['NIIT', 75.59],
]
const steps = () =>
  waterfallSteps(
    { label: 'Gross', amount: 237973.17, color: OTHER_SERIES_COLOR },
    TAXES.map(([label, tax], i) => ({ label, amount: tax, delta: -tax, color: SEQUENTIAL_BLUE[4 + i] })),
    { label: 'Take-home', amount: 165148.56, color: POSITIVE },
  )

describe('waterfallSteps', () => {
  it('floats each step on the remainder LEFT after it, rounding the chain to cents', () => {
    const s = steps()
    expect(s.map((x) => x.base)).toEqual([0, 197190.29, 181289.17, 177654.22, 167201.02, 165251.02, 165224.15, 165148.56, 0])
    expect(s.map((x) => x.height)).toEqual([237973.17, 40782.88, 15901.12, 3634.95, 10453.2, 1950, 26.87, 75.59, 165148.56])
    expect(s[1].remaining).toBe(197190.29)
    expect(s[0].remaining).toBeNull()
    expect(s[8].remaining).toBeNull()
    // The chain lands on the closing amount to the cent — the caller's invariant to assert.
    expect(s[7].remaining).toBe(165148.56)
  })
  it('draws a positive delta (a credit, a gain) as a step UP from the lower remainder', () => {
    const s = waterfallSteps(
      { label: 'Start', amount: 100, color: OTHER_SERIES_COLOR },
      [{ label: 'Refund', amount: 25, delta: 25, color: POSITIVE }],
      { label: 'End', amount: 125, color: POSITIVE },
    )
    expect(s[1]).toMatchObject({ base: 100, height: 25, remaining: 125 })
  })
})

describe('waterfallSeries', () => {
  it('is the placeholder + Amount pair: stack all, silent transparent floor, 24px capped bars with direct labels', () => {
    const [placeholder, amount] = waterfallSeries(steps())
    expect(placeholder).toMatchObject({
      name: 'placeholder', type: 'bar', stack: 'waterfall', stackStrategy: 'all', silent: true,
      itemStyle: { color: 'transparent' }, tooltip: { show: false },
    })
    expect(placeholder.data).toEqual(steps().map((s) => s.base))
    expect(amount).toMatchObject({
      name: 'Amount', type: 'bar', stack: 'waterfall', stackStrategy: 'all', barMaxWidth: 24,
      itemStyle: { borderColor: SURFACE, borderWidth: 1 },
    })
    expect(amount.data[1]).toEqual({ value: 40782.88, explainValue: 40782.88, itemStyle: { color: SEQUENTIAL_BLUE[4] } })
    expect(amount.label.formatter({ dataIndex: 1 })).toBe('$40.8K')
  })

  // 2026-12-09 dialog surfaces spec §3.5 (review C4): a bar's height is geometry — |delta| — but the
  // step REPORTS its signed amount, and the explain dialog's figure must print the tooltip's string.
  it("carries each step's reported amount as its explainValue: the dialog prints the tooltip's lead, a credit never a gain", () => {
    const credit = waterfallSteps(
      { label: 'Start', amount: 100, color: OTHER_SERIES_COLOR },
      [{ label: 'Credit', amount: -25, delta: 25, color: POSITIVE }],
      { label: 'End', amount: 125, color: POSITIVE },
    )
    const series = waterfallSeries(credit)
    expect(series[1].data.map((d) => [d.value, d.explainValue])).toEqual([[100, 100], [25, -25], [125, 125]])
    const option = { xAxis: { type: 'category', data: credit.map((s) => s.label) }, series } as unknown as EChartsOption
    const selection = selectionFromOption(option, { seriesIndex: 1, dataIndex: 1, name: 'Credit' }, 'waterfall', { unit: { unit: 'USD' } })
    expect(selection?.values).toEqual([{ label: 'Amount', value: -25, unit: 'USD' }])
    const lead = tooltipRows(waterfallTooltip(credit).formatter({ dataIndex: 1 })).lead
    expect(formatSelectionValue(selection!.values[0])).toBe(lead)
    expect(lead).toBe('-$25.00')
  })

  // The stagger belongs to the SHARED builder, not to each caller: the net-worth bridge used
  // to re-spread `stagger(1)` over the returned series, which meant the tax waterfall's
  // cascade and the bridge's came from two places and only one of them was pinned. Both now
  // read it from here, so this is the assertion standing between either chart and a §11
  // violation — conformance's "a stacked bar without a stagger" rule catches it per fixture,
  // and this catches it at the source.
  it('carries the §11 stagger itself, at stack index 1 (both callers rely on it)', () => {
    const [placeholder, amount] = waterfallSeries(steps())
    expect(amount.animationDelay()).toBe(12)
    // The transparent floor is index 0 and enters with no delay — it is never seen, but a
    // delay on it would push the visible walk a frame further out.
    expect('animationDelay' in placeholder).toBe(false)
  })
})

describe('waterfallTooltip / waterfallCsv', () => {
  it('reads the step by index: the reported amount first, the label, what is left', () => {
    const { formatter, trigger } = waterfallTooltip(steps())
    expect(trigger).toBe('item')
    expect(isGrammarTooltip(formatter)).toBe(true)
    const federal = tooltipRows(formatter({ dataIndex: 1 }))
    expect([federal.lead, federal.label, federal.sub]).toEqual(['$40,782.88', 'Federal', 'Left: $197,190.29'])
    expect(tooltipRows(formatter({ dataIndex: 0 })).sub).toBeUndefined()
    expect(formatter({ dataIndex: 42 })).toBe('')
  })
  it('exports step, amount, remaining', () => {
    expect(waterfallCsv(steps()).headers).toEqual(['Step', 'Amount', 'Remaining'])
    expect(waterfallCsv(steps()).rows[1]).toEqual(['Federal', '40782.88', '197190.29'])
    expect(waterfallCsv(steps()).rows[8]).toEqual(['Take-home', '165148.56', ''])
  })
})
