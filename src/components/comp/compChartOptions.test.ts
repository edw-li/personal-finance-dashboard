import { describe, expect, it } from 'vitest'
import type { EChartsOption } from '../../charts/echarts'
import { TC_EVENTS } from '../../charts/fixtures/tcTrajectory.fixture'
import { GRID_VARIANTS, fitMonthAxes } from '../../charts/grammar'
import { ENTITY } from '../../charts/entities'
import { INK, PALETTE } from '../../charts/theme'
import { compReview } from '../../testing/compFixtures'
import { tooltipRows } from '../../testing/tooltipRows'
import {
  TC_CHART_LABEL,
  TC_COLORS,
  TC_LABELS,
  tcTrajectoryCsv,
  tcTrajectoryOption,
} from './compChartOptions'

// --- the golden reviews ---------------------------------------------------------------
// TC_EVENTS (the conformance fixture's own rows, all figures invented): FY30 Focal in Mar 2029,
// then two reviews in 2030 — the standard focal in March and an accelerated one in December,
// the case one-bar-per-focal-year could not draw. Each tc_after is its base after the review
// plus the STATED unvested value, which already holds the review's grants.
const [FY30, FY31, FY32] = TC_EVENTS

// --- option readers -------------------------------------------------------------------
// EChartsOption is a wide union; these narrow it once so the assertions stay about the
// numbers (taxChartOptions.test.ts's posture).
interface SeriesLike {
  name?: string
  type?: string
  stack?: string
  color?: string
  data?: unknown[]
}

function seriesOf(option: EChartsOption | null): SeriesLike[] {
  expect(option).not.toBeNull()
  return (option as unknown as { series: SeriesLike[] }).series
}

function categoriesOf(option: EChartsOption | null): string[] {
  return (option as unknown as { xAxis: { data: string[] } }).xAxis.data
}

interface CategoryAxis {
  data: string[]
  axisLabel: { formatter: (value: string, index: number) => string; interval?: unknown }
}

/** What the x axis PRINTS once EChart has fitted the option to a card `width` pixels wide. */
function printedLabels(option: EChartsOption | null, width: number): { labels: string[]; axis: CategoryAxis } {
  const fitted = fitMonthAxes(option as object, width).option as unknown as { xAxis: CategoryAxis }
  const axis = fitted.xAxis
  return { labels: axis.data.map((value, index) => axis.axisLabel.formatter(value, index)), axis }
}

function moneyAxisLabelOf(option: EChartsOption | null): (value: number) => string {
  return (option as unknown as { yAxis: { axisLabel: { formatter: (v: number) => string } } })
    .yAxis.axisLabel.formatter
}

function tooltipOf(option: EChartsOption | null) {
  return (option as unknown as { tooltip: { axisPointer: unknown; formatter: (p: unknown) => string } })
    .tooltip
}

describe('tcTrajectoryOption', () => {
  it('draws one category per review, by effective month, in date order', () => {
    const option = tcTrajectoryOption([...TC_EVENTS].reverse())
    expect(categoriesOf(option)).toEqual(['Mar 2029', 'Mar 2030', 'Dec 2030'])
    // The series follow the axis, not the feed's order.
    expect(seriesOf(option)[0].data).toEqual([100000, 110000, 125000])
  })

  it('stacks the stated unvested value on the base — no refresh added on top', () => {
    const [base, equity, line] = seriesOf(tcTrajectoryOption(TC_EVENTS))
    expect(equity.name).toBe('Unvested equity (as stated)')
    // base = new_base ?? current_base — the raise the review LANDED on.
    expect(base.data).toEqual([100000, 110000, 125000])
    // equity = tc_after − base, which is the statement's unvested value to the cent: the
    // review's own grants are inside that figure, so a refresh added again would count twice.
    expect(equity.data).toEqual([30000, 40000, 52000])
    expect(equity.data).toEqual(TC_EVENTS.map((e) => Number(e.unvested_value)))
    // The line is the server's tc_after, never the stack re-added...
    expect(line.data).toEqual([130000, 150000, 177000])
    // ...and the stack does sum to it, which is the invariant the chart is drawn on.
    expect(base.data?.map((b, i) => (b as number) + (equity.data?.[i] as number))).toEqual(line.data)
  })

  it('prints every review WITH its year at any width — reviews are events, not a month series', () => {
    // Six invented reviews: a March focal a year, then a December accelerated one. As a month
    // axis, the fit kept the year on the first label only: "Mar '26 | Mar | Mar | Mar | Mar | Dec".
    const reviews = [2026, 2027, 2028, 2029, 2030].map((year, i) =>
      compReview({ id: i + 1, label: `FY${year - 1999} Focal`, base_effective_date: `${year}-03-01`, focal_year: year }),
    )
    reviews.push(compReview({ id: 6, label: 'FY32 Accelerated Focal', base_effective_date: '2030-12-01', focal_year: 2030 }))
    const option = tcTrajectoryOption(reviews)
    for (const width of [360, 420, 1200]) {
      const { labels, axis } = printedLabels(option, width)
      expect(labels, `${width}px`).toEqual(["Mar '26", "Mar '27", "Mar '28", "Mar '29", "Mar '30", "Dec '30"])
      expect(labels.every((label) => /'\d{2}$/.test(label)), `${width}px`).toBe(true)
      // Every label is offered; only the overlap guard may thin them, never the year.
      expect(axis.axisLabel.interval).toBe(0)
    }
    // The category keeps the full month: the tooltip's head reads it, not the printed label.
    expect(categoriesOf(option)[5]).toBe('Dec 2030')
  })

  it('prints an undated review as its focal year, untouched', () => {
    const option = tcTrajectoryOption([{ ...FY30, base_effective_date: null }, FY31])
    expect(printedLabels(option, 360).labels).toEqual(['2029', "Mar '30"])
  })

  it('falls back to the focal year when a review has no effective date', () => {
    const option = tcTrajectoryOption([{ ...FY30, base_effective_date: null }])
    expect(categoriesOf(option)).toEqual(['2029'])
  })

  it('orders an undated review by its focal year, and same-day reviews by id', () => {
    // An undated review sorts as January 1 of its focal year: ahead of 2030's March focal.
    const undated = compReview({ id: 9, focal_year: 2030, current_base: '95000.00', tc_after: '95000.00' })
    const sameDay = { ...FY31, id: 7, label: 'FY31 Off-cycle' }
    const option = tcTrajectoryOption([FY32, sameDay, FY31, undated])
    expect(categoriesOf(option)).toEqual(['2030', 'Mar 2030', 'Mar 2030', 'Dec 2030'])
    const tip = tooltipOf(option).formatter([
      { seriesName: 'Base', seriesType: 'bar', axisValueLabel: 'Mar 2030', dataIndex: 1, value: 110000 },
    ])
    expect(tooltipRows(tip).head).toBe('Mar 2030 — FY31 Focal')
  })

  it('rounds the derived equity back to cents rather than shipping float dust', () => {
    // 150000.46 − 110000 is 40000.45999999999 in binary; a chart axis must not carry it.
    const dusty = { ...FY31, unvested_value: '40000.46', tc_after: '150000.46' }
    const [, equity] = seriesOf(tcTrajectoryOption([dusty]))
    expect(equity.data).toEqual([40000.46])
    expect(String((equity.data ?? [])[0])).toBe('40000.46')
  })

  it('never folds a raise into the equity stack', () => {
    // The trap the wire type warns about: taking current_base as the floor would report
    // FY31's 10,000 raise as 10,000 of extra unvested equity.
    const [base, equity] = seriesOf(tcTrajectoryOption([FY31]))
    expect(base.data).toEqual([110000]) // new_base, NOT the 100000 current_base
    expect(equity.data).toEqual([40000]) // == the stated unvested value
  })

  it('charts a review with no stated equity as base-only', () => {
    const bare = compReview({
      id: 9,
      base_effective_date: '2031-03-01',
      current_base: '120000.00',
      tc_before: '120000.00',
      tc_after: '120000.00',
    })
    const [base, equity, line] = seriesOf(tcTrajectoryOption([bare]))
    expect(base.data).toEqual([120000])
    expect(equity.data).toEqual([0])
    expect(line.data).toEqual([120000])
  })

  it('returns null for an empty feed so the caller can render an empty note', () => {
    expect(tcTrajectoryOption([])).toBeNull()
  })

  it('stacks the two money series and rides the line above them', () => {
    const [base, equity, line] = seriesOf(tcTrajectoryOption(TC_EVENTS))
    expect([base.name, equity.name, line.name]).toEqual([...TC_LABELS])
    expect(TC_LABELS).toEqual(['Base', 'Unvested equity (as stated)', 'Total comp'])
    expect(base.type).toBe('bar')
    expect(equity.type).toBe('bar')
    expect(base.stack).toBe(equity.stack)
    expect(line.type).toBe('line')
    expect(line.stack).toBeUndefined()
    // The chart's own title still names the proxy, unchanged.
    expect(TC_CHART_LABEL).toBe('Base + unvested equity value')
  })

  it('wears theme slots only — two stack colors and the ink line', () => {
    const [base, equity, line] = seriesOf(tcTrajectoryOption(TC_EVENTS))
    // Two identity categories, so identity hues: the first two validated palette slots
    // (SpendingPage's "index IS the slot" convention). No new hex anywhere on this page.
    expect(TC_COLORS).toEqual([PALETTE[0], PALETTE[1]])
    // Base IS salary and the equity segment IS the RSU entity (2026-09-23 spec §C2).
    expect(TC_COLORS).toEqual([ENTITY.salary, ENTITY.rsu])
    expect(base.color).toBe(PALETTE[0])
    expect(equity.color).toBe(PALETTE[1])
    expect(line.color).toBe(INK)
  })

  it('F7: the review in the head, base and equity by value, NO Total row (the line is the total), then the line; shadow pointer', () => {
    const option = tcTrajectoryOption(TC_EVENTS)
    const tooltip = tooltipOf(option)
    expect(tooltip.axisPointer).toEqual({ type: 'shadow' })
    const parsed = tooltipRows(
      tooltip.formatter([
        { seriesName: 'Base', seriesType: 'bar', axisValueLabel: 'Dec 2030', dataIndex: 2, value: 125000, color: PALETTE[0] },
        { seriesName: 'Unvested equity (as stated)', seriesType: 'bar', dataIndex: 2, value: 52000, color: PALETTE[1] },
        { seriesName: 'Total comp', seriesType: 'line', dataIndex: 2, value: 177000, color: INK },
      ]),
    )
    // The month is the axis; the review's name is what the bar IS.
    expect(parsed.head).toBe(`Dec 2030 — ${FY32.label}`)
    expect(parsed.rows.map((r) => [r.kind, r.label, r.value])).toEqual([
      ['row', 'Base', '$125,000.00'],
      ['row', 'Unvested equity (as stated)', '$52,000.00'],
      ['row', 'Total comp', '$177,000.00'],
    ])
    expect(moneyAxisLabelOf(option)(130000)).toBe('$130.0K')
  })

  it('grammar: money grid, 24px staggered stacks with focus, page legend picks', () => {
    const option = tcTrajectoryOption(TC_EVENTS, { selected: { Base: false } }) as unknown as {
      grid: unknown
      legend: { selected: unknown }
      series: { barMaxWidth?: number; emphasis?: unknown; animationDelay?: () => number }[]
    }
    expect(option.grid).toEqual(GRID_VARIANTS.default)
    expect(option.legend.selected).toEqual({ Base: false })
    expect(option.series[0].barMaxWidth).toBe(24) // F13, was 46
    expect(option.series[1].animationDelay?.()).toBe(12)
    expect(option.series[2].emphasis).toEqual({ focus: 'series' })
  })
})

describe('tcTrajectoryCsv', () => {
  it('names the review in the CSV', () => {
    expect(tcTrajectoryCsv(TC_EVENTS).headers).toEqual([
      'Review', 'Effective', 'Base', 'Unvested equity (as stated)', 'Total comp',
    ])
    expect(tcTrajectoryCsv(TC_EVENTS).rows[2]).toEqual([
      'FY32 Accelerated Focal', '2030-12-01', '125000.00', '52000.00', '177000.00',
    ])
  })

  it('exports every review in the chart order, an undated one with a blank date', () => {
    const undated = { ...FY30, base_effective_date: null }
    expect(tcTrajectoryCsv([FY32, FY31, undated]).rows).toEqual([
      ['FY30 Focal', '', '100000.00', '30000.00', '130000.00'],
      ['FY31 Focal', '2030-03-01', '110000.00', '40000.00', '150000.00'],
      ['FY32 Accelerated Focal', '2030-12-01', '125000.00', '52000.00', '177000.00'],
    ])
  })
})
