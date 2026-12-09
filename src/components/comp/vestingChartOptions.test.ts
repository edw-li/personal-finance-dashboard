import { describe, expect, it } from 'vitest'
import type { EChartsOption } from '../../charts/echarts'
import { ESTIMATE_DECAL } from '../../charts/partial'
import { INK, OTHER_SERIES_COLOR, PALETTE, SURFACE } from '../../charts/theme'
import { tooltipRows } from '../../testing/tooltipRows'
import type { RsuGrantOut, VestOut } from '../../types/api'
import {
  ESTIMATE_HATCH,
  OTHER_GRANT_LABEL,
  vestingChartOption,
  vestingCsv,
  vestingTotals,
} from './vestingChartOptions'

// --- the golden schedule ----------------------------------------------------------------
// Wire shape of GET /comp/vesting-schedule's `grants` / `vests` halves. Two grants, four
// tranches: two already vested and priced at the stored closes before their days, two still
// ahead and valued only by the latest quote. Every figure is invented (the repository is
// public); the labels and dates are the ones the comp page's own fixtures carry.

function grant(over: Partial<RsuGrantOut> & Pick<RsuGrantOut, 'id' | 'label'>): RsuGrantOut {
  return {
    kind: 'refresh',
    focal_year: null,
    shares: 100,
    grant_price: '62.5000',
    first_vest_date: '2029-03-21',
    cliff_pct: '0.0625',
    step_pct: '0.0625',
    vest_quantum: 1,
    notes: null,
    grant_date: null,
    grant_value: null,
    award_id: null,
    comp_event_id: null,
    vest_count: 16,
    vested_shares: 0,
    unvested_shares: 100,
    pending: false,
    value_at_grant: '6250.00',
    warnings: [],
    ...over,
  }
}

function vest(over: Partial<VestOut> & Pick<VestOut, 'vest_date' | 'grant_id' | 'label'>): VestOut {
  return { shares: 0, fmv: null, value: null, fmv_date: null, is_past: false, moved_from: null, ...over }
}

const NEW_HIRE = grant({ id: 1, label: 'FY29 new hire', kind: 'new_hire', cliff_pct: '0.25' })
const REFRESH = grant({ id: 2, label: 'FY31 Focal grant', focal_year: 2030 })

// Two past tranches of the new-hire grant, then a day both grants vest on.
const PAST_MARCH = vest({
  vest_date: '2029-03-21', grant_id: 1, label: 'FY29 new hire',
  shares: 100, fmv: '48.0000', value: '4800.00', fmv_date: '2029-03-20', is_past: true,
})
// 25 x 52.1234 = 1303.085, which the server's Decimal rounds half up to 1303.09.
const PAST_JUNE = vest({
  vest_date: '2029-06-20', grant_id: 1, label: 'FY29 new hire',
  shares: 25, fmv: '52.1234', value: '1303.09', fmv_date: '2029-06-19', is_past: true,
})
const FUTURE_NEW_HIRE = vest({
  vest_date: '2030-09-18', grant_id: 1, label: 'FY29 new hire', shares: 25,
})
const FUTURE_REFRESH = vest({
  vest_date: '2030-09-18', grant_id: 2, label: 'FY31 Focal grant', shares: 38,
})

const GOLDEN_VESTS = [PAST_MARCH, PAST_JUNE, FUTURE_NEW_HIRE, FUTURE_REFRESH]
const GOLDEN_GRANTS = [NEW_HIRE, REFRESH]
const QUOTE = '57.2208'
// Sep 18, 2030 is the one date in the golden schedule still ahead of this day.
const TODAY = '2030-08-21'

// --- option readers ---------------------------------------------------------------------
// EChartsOption is a wide union; these narrow it once so the assertions stay about the
// numbers (compChartOptions.test.ts's posture).
interface SeriesLike {
  name?: string
  type?: string
  stack?: string
  color?: string
  barMaxWidth?: number
  itemStyle?: { borderColor?: string; borderWidth?: number }
  data?: unknown[]
}

function seriesOf(option: EChartsOption | null): SeriesLike[] {
  expect(option).not.toBeNull()
  return (option as unknown as { series: SeriesLike[] }).series
}

function categoriesOf(option: EChartsOption | null): string[] {
  return (option as unknown as { xAxis: { data: string[] } }).xAxis.data
}

/** Nine grants, each vesting on the same two days — the fold's whole subject. */
function manyGrants(count: number): { grants: RsuGrantOut[]; vests: VestOut[] } {
  const grants: RsuGrantOut[] = []
  const vests: VestOut[] = []
  for (let i = 1; i <= count; i += 1) {
    const label = `Grant ${i}`
    grants.push(grant({ id: i, label }))
    vests.push(
      vest({ vest_date: '2026-02-18', grant_id: i, label, shares: 10, fmv: '100.0000',
        value: `${i * 100}.00`, is_past: true }),
      vest({ vest_date: '2026-05-20', grant_id: i, label, shares: 10, fmv: '100.0000',
        value: `${i * 10}.00`, is_past: true }),
    )
  }
  return { grants, vests }
}

describe('vestingChartOption', () => {
  it('stacks one bar series per grant, in the feed’s order, on the validated slots', () => {
    const option = vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE, { todayIso: TODAY })
    const series = seriesOf(option)

    expect(series).toHaveLength(2)
    expect(series.map((s) => s.name)).toEqual(['FY29 new hire', 'FY31 Focal grant'])
    // "Index IS the slot" (theme.ts): the fixed order is the CVD-safety mechanism, so the
    // first grant takes the first validated hue and no hue is invented here.
    expect(series.map((s) => s.color)).toEqual([PALETTE[0], PALETTE[1]])
    expect(series.every((s) => s.type === 'bar')).toBe(true)
    expect(series[0].stack).toBe(series[1].stack)
    // Stack-gap law: a hairline of the card surface between adjacent segments.
    expect(series[0].itemStyle).toEqual({ borderColor: SURFACE, borderWidth: 1 })
    expect(series[0].barMaxWidth).toBe(22)
    expect(series[1].barMaxWidth).toBe(22)
    // Hover borrows the ink the rest of the app's stacks use.
    expect((series[0] as { emphasis?: unknown }).emphasis).toEqual({
      focus: 'series',
      itemStyle: { borderColor: INK },
    })
  })

  it('gives each distinct vest date one column, however many grants land on it', () => {
    const option = vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE, { todayIso: TODAY })
    // Three columns for four tranches: the last two share a day, and a shared day is one
    // bar with two segments — that IS the question the chart answers.
    expect(categoriesOf(option)).toEqual(['Mar 21, 2029', 'Jun 20, 2029', 'Sep 18, 2030'])
    const [newHire, refresh] = seriesOf(option)
    // A grant with nothing on a column contributes a real 0, so the stack stays aligned.
    expect(refresh.data).toEqual([0, 0, expect.objectContaining({ value: 2174.39 })])
    expect(newHire.data?.length).toBe(3)
  })

  it('values a past vest at its stored close and a future one at the latest quote', () => {
    const [newHire] = seriesOf(vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE, { todayIso: TODAY }))
    // The first two are the server's own `value` (fmv x shares at the time), verbatim.
    // The third is 25 x 57.2208 = 1430.52 — the only figure this file computes, and it is
    // chart geometry, not a reported number.
    expect(newHire.data).toEqual([4800, 1303.09, expect.objectContaining({ value: 1430.52 })])
  })

  it('rounds a future bar back to cents rather than shipping float dust', () => {
    // 38 x 57.2208 is 2174.3903999999998 in binary; an axis label must not carry it.
    const [, refresh] = seriesOf(vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE, { todayIso: TODAY }))
    expect(String((refresh.data![2] as { value: number }).value)).toBe('2174.39')
  })

  it('omits the FUTURE columns entirely when there is no quote to value them at', () => {
    const option = vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, null, { todayIso: TODAY })
    // A zero-height bar over Sep 2030 would say "this vest is worth nothing", which is a
    // different claim from "we do not know what it is worth" — so the day is not drawn.
    expect(categoriesOf(option)).toEqual(['Mar 21, 2029', 'Jun 20, 2029'])
    const [newHire, refresh] = seriesOf(option)
    expect(newHire.data).toEqual([4800, 1303.09])
    // The refresh grant is entirely in the future, so it keeps its legend slot and draws
    // nothing — its colour must not shift onto a grant that IS drawn.
    expect(refresh.color).toBe(PALETTE[1])
    expect(refresh.data).toEqual([0, 0])
  })

  it('contributes nothing for a past vest with no stored close behind it', () => {
    // A vest that happened on a day the price history has no bar for: it is real, its value
    // is unknown, and the payload's `warnings` is where that is said. Here it is a 0.
    const unpriced = vest({
      vest_date: '2029-09-19', grant_id: 1, label: 'FY29 new hire', shares: 25, is_past: true,
    })
    const [newHire] = seriesOf(
      vestingChartOption([PAST_MARCH, PAST_JUNE, unpriced], [NEW_HIRE], QUOTE, { todayIso: TODAY }),
    )
    expect(newHire.data).toEqual([4800, 1303.09, 0])
  })

  it('keeps a zero-share tranche as a real, zero-height column', () => {
    const empty = vest({
      vest_date: '2029-09-19', grant_id: 1, label: 'FY29 new hire', shares: 0,
      fmv: '55.0000', value: '0.00', fmv_date: '2029-09-18', is_past: true,
    })
    const option = vestingChartOption([PAST_MARCH, PAST_JUNE, empty], [NEW_HIRE], QUOTE, { todayIso: TODAY })
    expect(categoriesOf(option)).toEqual(['Mar 21, 2029', 'Jun 20, 2029', 'Sep 19, 2029'])
    expect(seriesOf(option)[0].data).toEqual([4800, 1303.09, 0])
  })

  it('returns null when every past tranche is unpriced and nothing else draws', () => {
    // Two vests that happened, neither with a bar behind it: both contribute 0, so the chart
    // would be an axis of flat zeros — and a flat zero says "worth nothing", which is not what
    // "no stored close" means. The caller's empty note (with the payload's warnings beside it)
    // is the honest answer instead.
    const first = vest({
      vest_date: '2029-06-20', grant_id: 1, label: 'FY29 new hire', shares: 25, is_past: true,
    })
    const second = vest({
      vest_date: '2029-09-19', grant_id: 1, label: 'FY29 new hire', shares: 25, is_past: true,
    })
    expect(vestingChartOption([first, second], [NEW_HIRE], QUOTE, { todayIso: TODAY })).toBeNull()

    // One PRICED zero among them is a figure the server actually computed, so the chart is
    // drawn — the zero-share-tranche rule above, seen from the other side.
    const priced = vest({
      vest_date: '2029-12-12', grant_id: 1, label: 'FY29 new hire', shares: 0,
      fmv: '55.0000', value: '0.00', fmv_date: '2029-12-11', is_past: true,
    })
    const option = vestingChartOption([first, second, priced], [NEW_HIRE], QUOTE, { todayIso: TODAY })
    expect(categoriesOf(option)).toEqual(['Jun 20, 2029', 'Sep 19, 2029', 'Dec 12, 2029'])
    expect(seriesOf(option)[0].data).toEqual([0, 0, 0])
  })

  it('folds the ninth grant and beyond into one Other series', () => {
    const { grants, vests } = manyGrants(9)
    const series = seriesOf(vestingChartOption(vests, grants, QUOTE, { todayIso: TODAY }))

    // Eight validated slots and never a ninth: the palette's order is the CVD mechanism and
    // cycling back to slot 1 would put two grants in one hue.
    expect(series).toHaveLength(9)
    expect(series.map((s) => s.color)).toEqual([...PALETTE, OTHER_SERIES_COLOR])
    expect(series[8].name).toBe(OTHER_GRANT_LABEL)
    expect(series[7].name).toBe('Grant 8')
    // The fold is a SUM, not a truncation — grant 9's 900/90 is all that is in it here.
    expect(series[8].data).toEqual([900, 90])
    expect(series[0].data).toEqual([100, 10])
  })

  it('sums every folded grant into the one Other stack', () => {
    const { grants, vests } = manyGrants(10)
    const series = seriesOf(vestingChartOption(vests, grants, QUOTE, { todayIso: TODAY }))
    expect(series).toHaveLength(9)
    // Grants 9 and 10: 900 + 1000, then 90 + 100.
    expect(series[8].data).toEqual([1900, 190])
  })

  it('does not fold at exactly eight grants — every slot is still its own', () => {
    const { grants, vests } = manyGrants(8)
    const series = seriesOf(vestingChartOption(vests, grants, QUOTE, { todayIso: TODAY }))
    expect(series).toHaveLength(8)
    expect(series.map((s) => s.name)).toEqual(grants.map((g) => g.label))
    expect(series.map((s) => s.color)).toEqual([...PALETTE])
  })

  it('returns null under two vests so the caller can render an empty note', () => {
    expect(vestingChartOption([], [], QUOTE, { todayIso: TODAY })).toBeNull()
    expect(vestingChartOption([PAST_MARCH], [NEW_HIRE], QUOTE, { todayIso: TODAY })).toBeNull()
  })

  it('returns null when the quote leaves nothing at all to draw', () => {
    // Every tranche still ahead and no price to value them at: two vests on the wire, zero
    // columns after the omission — an axis with no categories is not a chart.
    expect(vestingChartOption([FUTURE_NEW_HIRE, FUTURE_REFRESH], GOLDEN_GRANTS, null, { todayIso: TODAY })).toBeNull()
  })

  it('ignores a vest whose grant is not in the echo', () => {
    // The router drops an unschedulable grant from BOTH lists, so this is a torn feed only —
    // but a series-less vest must not open a column no bar can reach.
    const orphan = vest({ vest_date: '2030-12-11', grant_id: 99, label: 'gone', shares: 10 })
    const option = vestingChartOption([...GOLDEN_VESTS, orphan], GOLDEN_GRANTS, QUOTE, { todayIso: TODAY })
    expect(categoriesOf(option)).toEqual(['Mar 21, 2029', 'Jun 20, 2029', 'Sep 18, 2030'])
  })

  it('F7: grant rows by value, a Total, "(est.)" on future rows; shadow pointer', () => {
    const option = vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE, { todayIso: TODAY })! as unknown as {
      tooltip: { axisPointer: unknown; formatter: (p: unknown) => string }
    }
    expect(option.tooltip.axisPointer).toEqual({ type: 'shadow' })
    const parsed = tooltipRows(
      option.tooltip.formatter([
        { seriesName: 'FY29 new hire', seriesType: 'bar', axisValueLabel: 'Sep 18, 2030', value: 1430.52, color: PALETTE[0], data: { value: 1430.52, estimate: true } },
        { seriesName: 'FY31 Focal grant', seriesType: 'bar', value: 2174.39, color: PALETTE[1], data: { value: 2174.39, estimate: true } },
      ]),
    )
    expect(parsed.rows.map((r) => [r.kind, r.label, r.value])).toEqual([
      ['row', 'FY31 Focal grant (est.)', '$2,174.39'],
      ['row', 'FY29 new hire (est.)', '$1,430.52'],
      ['total', 'Total', '$3,604.91'],
    ])
    const past = tooltipRows(
      option.tooltip.formatter([
        { seriesName: 'FY29 new hire', seriesType: 'bar', axisValueLabel: 'Mar 21, 2029', value: 4800, data: 4800 },
      ]),
    )
    expect(past.rows[0].label).toBe('FY29 new hire')
  })
})

describe('F6', () => {
  it('hatches future columns tone-on-tone and marks Today on the first series', () => {
    const option = vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE, { todayIso: TODAY })! as unknown as {
      series: { data: unknown[]; markLine?: { data: { xAxis: string; label: { formatter: string } }[] } }[]
    }
    const future = option.series[1].data[2] as {
      value: number
      itemStyle: { decal: { color: string; rotation: number } }
      estimate: boolean
    }
    expect(future.estimate).toBe(true)
    expect(future.itemStyle.decal).toMatchObject({
      symbol: 'rect',
      color: SURFACE,
      dashArrayX: [1, 0],
      dashArrayY: [2, 4],
    })
    expect(typeof option.series[0].data[0]).toBe('number') // past columns are plain values
    expect(option.series[0].markLine?.data).toEqual([
      { xAxis: 'Sep 18, 2030', label: { formatter: 'Today' } },
    ])
    expect(option.series[1].markLine).toBeUndefined()
    // Everything past → no rule to draw.
    const allPast = vestingChartOption([PAST_MARCH, PAST_JUNE], [NEW_HIRE], QUOTE, { todayIso: TODAY })! as unknown as {
      series: { markLine?: unknown }[]
    }
    expect(allPast.series[0].markLine).toBeUndefined()
  })

  it('vestingTotals: vested at stored closes only — the unvested figure is the server’s', () => {
    expect(vestingTotals(GOLDEN_VESTS)).toEqual({ vested: 6103.09 })
    // An unpriced past tranche contributes nothing rather than inventing a figure.
    expect(vestingTotals([PAST_MARCH])).toEqual({ vested: 4800 })
  })

  it('fades an estimate instead of hatching it when Chart patterns are on', () => {
    const patterned = vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE, {
      todayIso: TODAY,
      patterns: true,
    })! as unknown as { series: { data: unknown[] }[] }
    const future = patterned.series[1].data[2] as {
      value: number
      itemStyle: Record<string, unknown>
      estimate: boolean
    }
    // echarts' auto-texture already covers every bar under patterns, so a decal here would
    // be a hatch on a hatch; the flag (and the "(est.)" tooltip row) still carry the meaning.
    expect(future.itemStyle).toEqual({ opacity: 0.55 })
    expect(future.estimate).toBe(true)
    expect(typeof patterned.series[0].data[0]).toBe('number') // past columns stay plain
  })

  // Review minor 3 (2026-12-09 dialog surfaces): the explain dialog says what the tooltip's "(est.)"
  // says, in its words — the note rides the same future datum the flag does, the bar draws as before.
  it('carries the estimate’s note for the explain dialog on every future datum, in the tooltip’s mark', () => {
    for (const patterns of [false, true]) {
      const option = vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE, { todayIso: TODAY, patterns })! as unknown as {
        series: { data: unknown[] }[]
      }
      for (const series of option.series) {
        const future = series.data[2] as { value: number; estimate: boolean; explainNote: string }
        expect(future.explainNote).toBe('Estimated at today’s quote (est.)')
        expect(future.estimate).toBe(true)
      }
      expect(option.series[0].data[0]).toBe(4800) // a past column carries no note
    }
  })

  it('vestingCsv lists every tranche with its value and whether it is an estimate', () => {
    const csv = vestingCsv(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE)
    expect(csv.headers).toEqual(['Vest date', 'Grant', 'Shares', 'Value', 'Estimate'])
    expect(csv.rows[0]).toEqual(['2029-03-21', 'FY29 new hire', 100, '4800.00', 'no'])
    expect(csv.rows[3]).toEqual(['2030-09-18', 'FY31 Focal grant', 38, '2174.39', 'yes'])
    expect(vestingCsv(GOLDEN_VESTS, GOLDEN_GRANTS, null).rows[3][3]).toBe('')
  })

  it('feeds the panel’s legend picks back in and staggers the stack', () => {
    const option = vestingChartOption(GOLDEN_VESTS, GOLDEN_GRANTS, QUOTE, {
      todayIso: TODAY,
      selected: { 'FY31 Focal grant': false },
    })! as unknown as { legend: { selected: unknown }; series: { animationDelay: () => number }[] }
    expect(option.legend.selected).toEqual({ 'FY31 Focal grant': false })
    expect(option.series[1].animationDelay()).toBe(12)
  })
})

// The 2026-09-23 code review (7): one estimate hatch in the product. The vesting chart's quoted
// tranches and a month in progress (charts/partial.ts) wear the same texture, by identity.
describe('the estimate hatch', () => {
  it("is the grammar's own", () => {
    expect(ESTIMATE_HATCH).toBe(ESTIMATE_DECAL)
  })
})
