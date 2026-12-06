// Pure option builder for the comp page's TC trajectory — no React, no fetching, no theme
// decisions of its own. Reduced motion and the dark theme are the EChart wrapper's job
// (it forces `animation: false` after the spread), so everything here is data.
//
// Number() at this boundary is deliberate and display-only: comp_calc is pure-Decimal and
// the server already quantized every figure to cents, so the chart parses the strings ONCE
// here and never hands a float back to the API (src/utils/format.ts's rule, and the same
// posture as src/components/taxes/taxChartOptions.ts).
import type { EChartsOption } from '../../charts/echarts'
import { ENTITY } from '../../charts/entities'
import { BAR_MARKS, grid, moneyAxis, monthAxis, roundTo, stagger } from '../../charts/grammar'
import { FOCUS, legendFor } from '../../charts/legend'
import { INK } from '../../charts/theme'
import { axisTooltip } from '../../charts/tooltip'
import type { CompEventOut } from '../../types/api'
import type { ExportTable } from '../../utils/download'
import { formatMonth } from '../../utils/format'

// Base and unvested equity are two KINDS of money, not two positions in an order, so they
// wear identity hues rather than a sequential ramp (the ramp in taxChartOptions encodes
// the fixed jurisdiction order; there is no order to encode here). Two slots, well inside
// the <=3-hue law, and the line takes INK — the same three roles as SpendingPage's stacked
// months under its net-pay line. Base IS salary and the equity segment IS the RSU entity, so
// both come from the registry (2026-09-23 spec §C2) — the calendar's paydays and vests and
// the money flow's nodes wear the same two hues.
export const TC_COLORS = [ENTITY.salary, ENTITY.rsu] as const

// Series names, in series order: the two stack segments then the line over them.
//
// The middle one names its source. A review statement's "total unvested" value already holds
// the grants the review made (2026-12-06 spec §4.2), and tc_after is the base plus exactly that
// figure, so the segment IS the statement's number — the same one the reviews table prints as
// unvested equity. "(as stated)" says it was read off the document, not priced here. (Until
// 2026-12 the segment was "incl. refresh": it added the review's refresh on top of a figure that
// already held it, and counted the new grant twice.)
export const TC_LABELS = ['Base', 'Unvested equity (as stated)', 'Total comp'] as const

// The one sentence the chart is titled with, wherever it is mounted: TC here is a proxy
// (the sheet has no TC column), and saying which proxy is the whole honesty of the chart.
export const TC_CHART_LABEL = 'Base + unvested equity value'

// Undated reviews sort as January 1 of their focal year: before that year's first dated one,
// which is where a review the statement gave no date for most plausibly sat.
const orderKey = (e: CompEventOut) => e.base_effective_date ?? `${e.focal_year}-01-01`

/** The chart's rows — one computation for the option and the CSV. */
function trajectoryRows(events: CompEventOut[]) {
  // One row per REVIEW, not per year: two reviews can share a calendar year (an accelerated
  // focal in December beside March's standard one), so the year stopped being a key. The
  // router orders the feed too, but the chart owns its own x-axis order rather than trusting
  // it (trendOption's reasoning); ISO dates order as strings, and id breaks a same-day tie.
  const ordered = [...events].sort((a, b) => {
    const [ka, kb] = [orderKey(a), orderKey(b)]
    return ka < kb ? -1 : ka > kb ? 1 : a.id - b.id
  })
  return ordered.map((e) => {
    const base = Number(e.new_base ?? e.current_base)
    const total = Number(e.tc_after)
    return {
      label: e.label,
      effective: e.base_effective_date,
      // The month the review took effect names its bar ("Mar 2030"); one recorded without a
      // date falls back to its focal year rather than to a month nobody stated.
      category: e.base_effective_date === null ? String(e.focal_year) : formatMonth(e.base_effective_date),
      base,
      total,
      // Display-only rounding: the subtraction is float arithmetic (150000.46 - 110000 =
      // 40000.45999999999) and a stack segment is chart GEOMETRY, not a reported figure.
      equity: roundTo(total - base, 2),
    }
  })
}

/**
 * One stacked bar per comp review — base at the floor, the statement's unvested value above
 * it — with the server's `tc_after` drawn as a line across the tops. The axis names the month
 * a review took effect; the tooltip's head adds the review's own name, because two bars can
 * sit in one year and the month alone does not say which review a bar is.
 *
 * The floor is `new_base ?? current_base`, which is the SAME selection `tc_after` was
 * built from (see CompEventOut's note): taking `current_base` instead would report a
 * raise as extra equity, because the difference has to land somewhere.
 *
 * Equity is `tc_after - base` rather than `unvested_equity` read directly: the server owns the
 * total (global rule 9), so the stack is the total minus its own floor and it closes on the
 * line by construction. Since 2026-12 that difference IS the stated unvested value — the
 * statement's figure already holds the review's grants, so nothing is added on top. A review
 * with no stated value charts base-only, with a zero segment — `tc_after` is never null, so
 * nothing can go missing.
 *
 * Returns null for an empty feed — the caller renders an empty note, the house pattern for
 * a builder with nothing to draw (taxChartOptions' `trendOption`).
 */
export function tcTrajectoryOption(
  events: CompEventOut[],
  { selected }: { selected?: Record<string, boolean> } = {},
): EChartsOption | null {
  if (events.length === 0) return null
  const rows = trajectoryRows(events)
  const stack = (name: string, index: number, data: number[]) => ({
    name,
    type: 'bar' as const,
    stack: 'tc',
    ...BAR_MARKS,
    barMaxWidth: 24,
    ...stagger(index),
    color: TC_COLORS[index],
    data,
  })
  return {
    grid: grid(),
    legend: legendFor(3, selected),
    // The two segments sum to the line, so a Total row would print the line twice. The head
    // reads "Dec 2030 — FY32 Accelerated Focal": the month is the axis, the name is the bar.
    tooltip: axisTooltip({
      unit: 'money',
      groups: [TC_LABELS[0], TC_LABELS[1]],
      totalLabel: false,
      pointer: 'shadow',
      headNote: (index) => rows[index]?.label ?? null,
    }),
    xAxis: monthAxis(
      rows.map((r) => r.category),
      { gap: true },
    ),
    yAxis: moneyAxis(),
    series: [
      stack(
        TC_LABELS[0],
        0,
        rows.map((r) => r.base),
      ),
      stack(
        TC_LABELS[1],
        1,
        rows.map((r) => r.equity),
      ),
      {
        name: TC_LABELS[2],
        type: 'line',
        color: INK,
        symbolSize: 6,
        lineStyle: { width: 2 },
        z: 10,
        ...FOCUS,
        // tc_after is never null (current_base is NOT NULL and every missing side
        // contributes 0), so this only guards a feed that lost a row on the way here.
        connectNulls: false,
        data: rows.map((r) => r.total),
      },
    ],
  }
}

/** The trajectory as a table (F12): one row per review, the stack and its total. An undated
 *  review's Effective cell is blank — a guessed January 1 would read as a stated date. */
export function tcTrajectoryCsv(events: CompEventOut[]): ExportTable {
  return {
    headers: ['Review', 'Effective', ...TC_LABELS],
    rows: trajectoryRows(events).map((r) => [
      r.label,
      r.effective ?? '',
      r.base.toFixed(2),
      r.equity.toFixed(2),
      r.total.toFixed(2),
    ]),
  }
}
