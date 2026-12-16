// The chart readout (2026-12-15 design review, idea 4): the legend row of a time-series card that
// also reads the column under the pointer — each series' value and, in a stack, its share of the
// column — so no floating box covers the data. It prints what the axis tooltip prints: it reads the
// options the card's own axisTooltip was built from (tooltip.ts axisTooltipOptions) and runs the
// same unit formatter, share rule and total over the same visible series. A card opts in through
// ChartCard's `readout`; readoutSpec says whether its option can carry one at all.
// Depends on: charts/tooltip.ts, charts/grammar.ts (the named grids), charts/partial.ts, charts/theme.ts.
import type { EChartsOption } from './echarts'
import { GRID_VARIANTS } from './grammar'
import { withAlpha } from './partial'
import { INK, PALETTE } from './theme'
import { axisTooltipOptions, finiteValue, formatUnit, swatchPaint } from './tooltip'
import type { AxisTooltipOptions, AxisTooltipParam, TooltipUnit } from './tooltip'

/** The most series a readout lists as values — references and annotations aside. Past this the
 *  row stops reading as one glance, and the card keeps its tooltip. */
export const READOUT_MAX_SERIES = 8

/** The soft band that marks the column on the plot, in place of the floating box: the ink at a
 *  whisper, so it reads on both themes (recolor.ts swaps the token and keeps the alpha). */
export const READOUT_BAND = withAlpha(INK, 0.08)

/** What a plain legend row takes off the top of the named grids: the default grid's top less the
 *  legend-free one. The readout is that row now, above the canvas. */
export const LEGEND_ROOM = GRID_VARIANTS.default.top - GRID_VARIANTS.noLegend.top

/** echarts' own decal list (globalDefault aria.decal.decals), in its order: the readout pins these
 *  on the fill series in legend order under Chart patterns, so each swatch can wear its series'
 *  texture (index.css `.chart-readout-swatch[data-decal]`). Every key is spelled: echarts merges a
 *  series' decal over its palette one, and a key left out would leak in from another texture. */
const DECAL_INK = 'rgba(0, 0, 0, 0.2)'
export const READOUT_DECALS = [
  { symbol: 'rect', symbolSize: 1, dashArrayX: [1, 0], dashArrayY: [2, 5], rotation: Math.PI / 6 },
  { symbol: 'circle', symbolSize: 0.8, dashArrayX: [[8, 8], [0, 8, 8, 0]], dashArrayY: [6, 0], rotation: 0 },
  { symbol: 'rect', symbolSize: 1, dashArrayX: [1, 0], dashArrayY: [4, 3], rotation: -Math.PI / 4 },
  { symbol: 'rect', symbolSize: 1, dashArrayX: [[6, 6], [0, 6, 6, 0]], dashArrayY: [6, 0], rotation: 0 },
  { symbol: 'rect', symbolSize: 1, dashArrayX: [[1, 0], [1, 6]], dashArrayY: [1, 0, 6, 0], rotation: Math.PI / 4 },
  { symbol: 'triangle', symbolSize: 0.75, dashArrayX: [[9, 9], [0, 9, 9, 0]], dashArrayY: [7, 2], rotation: 0 },
].map((decal) => ({ color: DECAL_INK, ...decal }))

interface SeriesLike {
  name?: unknown
  type?: unknown
  color?: unknown
  itemStyle?: { color?: unknown; decal?: unknown }
  lineStyle?: { color?: unknown }
  areaStyle?: unknown
  data?: unknown
}

export type ReadoutKind = 'group' | 'data' | 'ref' | 'note'

export interface ReadoutItem {
  name: string
  kind: ReadoutKind
  /** The swatch's CSS paint (a token variable, so it follows the theme). */
  paint: string
  /** square: bars, areas, stack members · line: data and reference lines · mark: annotations. */
  shape: 'square' | 'line' | 'mark'
  /** Under Chart patterns, the texture its fill wears (an index into READOUT_DECALS); null when it
   *  draws no fill or wears a texture of its own. */
  decal: number | null
  /** False for a series the canvas legend leaves out (net worth's immaterial liabilities): its value
   *  still reads, as it does in the tooltip, but there is no legend item to toggle. */
  inLegend: boolean
}

export interface ReadoutSpec {
  categories: string[]
  items: ReadoutItem[]
  unit: TooltipUnit
  /** Whether group rows carry their share of the column's total. */
  shares: boolean
  hasNotes: boolean
  /** Reserved widths, in characters, for the longest text each slot holds in ANY column. */
  widths: { head: number; note: number; name: number; value: number; share: number; total: number }
  /** Internal: the tooltip's options and the option's series, which readoutAt reads. */
  tooltip: AxisTooltipOptions
  series: SeriesLike[]
}

/** The longest series name the row reserves room for, in characters. */
export const READOUT_NAME_CAP = 22

export interface ReadoutRow {
  name: string
  /** The value as the tooltip prints it; null where this column has none. */
  value: string | null
  share: string | null
  off: boolean
}

export interface ReadoutColumn {
  index: number
  head: string
  note: string | null
  /** "Total $1,234.00" split in two; null when the tooltip prints no total row. */
  total: { label: string; value: string } | null
  /** The tooltip's absent line ("no spending entered") when no group has a value. */
  absent: string | null
  rows: ReadoutRow[]
  /** The column's annotation lines as plain text (a saved note). */
  annotations: string[]
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const listOf = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value])

type Obj = Record<string, unknown>
/** An option key that may be one component or several, as a list of plain objects. */
const objectsOf = (value: unknown): Obj[] => listOf<Obj>(value as Obj | Obj[] | undefined)

const nameOf = (series: SeriesLike): string => (typeof series.name === 'string' ? series.name : '')

// What echarts hands the formatter as a param's value: an object item's `value`, else the item.
const rawValue = (item: unknown): unknown => (isObject(item) ? item.value : item)

/** Whether `option` can carry a readout, and everything about it that does not change with the
 *  column: null when it cannot (no single category x-axis, no grammar axis tooltip, a tooltip footer
 *  the row has no place for, a series that is not a line, bar or annotation, more than
 *  READOUT_MAX_SERIES value series, or no legend). */
export function readoutSpec(option: EChartsOption | null): ReadoutSpec | null {
  if (option === null) return null
  const root = option as Record<string, unknown>
  const xAxes = objectsOf(root.xAxis)
  if (xAxes.length !== 1 || xAxes[0].type !== 'category' || !Array.isArray(xAxes[0].data)) return null
  const tooltip = objectsOf(root.tooltip)[0]
  const spec = tooltip?.trigger === 'axis' ? axisTooltipOptions(tooltip.formatter) : undefined
  if (spec === undefined || spec.footer !== undefined) return null
  const legend = objectsOf(root.legend)
  if (legend.length !== 1) return null
  const series = listOf<SeriesLike>(root.series as SeriesLike | SeriesLike[] | undefined)
  const notes = new Set(spec.annotationSeries ?? [])
  if (series.some((s) => !(s.type === 'line' || s.type === 'bar' || (s.type === 'scatter' && notes.has(nameOf(s)))))) return null

  const categories = (xAxes[0].data as unknown[]).map((c) => (isObject(c) ? String(c.value ?? '') : String(c)))
  const groups = new Set(spec.groups ?? [])
  const references = new Set(spec.references ?? [])
  const legendData = legend[0].data
  const seriesNames = [...new Set(series.map(nameOf))]
  const legendNames = Array.isArray(legendData)
    ? legendData.map((entry) => (isObject(entry) ? String(entry.name ?? '') : String(entry)))
    : seriesNames
  // Legend order first; then any series the legend leaves out but the tooltip still lists.
  const names = [...legendNames, ...seriesNames.filter((name) => !legendNames.includes(name))]
  const valueCount = names.filter((name) => !references.has(name) && !notes.has(name)).length
  if (valueCount === 0 || valueCount > READOUT_MAX_SERIES) return null

  let fills = 0
  const items: ReadoutItem[] = names.map((name) => {
    const index = series.findIndex((s) => nameOf(s) === name)
    const first = series[index] ?? {}
    const kind: ReadoutKind = notes.has(name) ? 'note' : references.has(name) ? 'ref' : groups.has(name) ? 'group' : 'data'
    const color = first.color ?? first.itemStyle?.color ?? first.lineStyle?.color ?? PALETTE[Math.max(index, 0) % PALETTE.length]
    // The tooltip's own swatch rule — a line that is not a stack member swatches as a line — save
    // that anything drawn as a fill swatches as one, so it has room to wear its texture.
    const fill = kind !== 'note' && (first.type === 'bar' || first.areaStyle !== undefined)
    const shape = kind === 'note' ? 'mark' : first.type === 'line' && !groups.has(name) && !fill ? 'line' : 'square'
    const decal = fill && first.itemStyle?.decal === undefined ? fills++ % READOUT_DECALS.length : null
    return { name, kind, paint: swatchPaint(color), shape, decal, inLegend: legendNames.includes(name) }
  })

  // Shares where the tooltip prints them, and only there: the readout prints no figure the tooltip
  // does not (a stack whose tooltip leaves shares out, Net worth's, reads without them).
  const shares = groups.size > 0 && spec.shareOf === true
  const draft: ReadoutSpec = {
    categories, items, unit: spec.unit ?? 'money', shares, hasNotes: notes.size > 0 && items.some((i) => i.kind === 'note'),
    // The name slot is the longest series name, so the row never cuts a name short where there is
    // room for it (a card with less room than one whole item still ends the name in an ellipsis).
    // Capped, so one very long account name cannot spread every item across the card.
    widths: { head: 0, note: 0, name: Math.min(READOUT_NAME_CAP, Math.max(0, ...items.map((i) => i.name.length))), value: 1, share: 0, total: 0 },
    tooltip: spec, series,
  }
  // Every column, every series shown: the longest text decides each slot, so nothing moves as the
  // reader scrubs. A total over fewer series can only be shorter, bar a sign: the total slot is
  // also held for the sum of every magnitude with one.
  const widths = draft.widths
  for (let index = 0; index < categories.length; index += 1) {
    const column = readoutAt(draft, index, {})
    widths.head = Math.max(widths.head, column.head.length)
    widths.note = Math.max(widths.note, column.note?.length ?? 0)
    for (const row of column.rows) {
      widths.value = Math.max(widths.value, row.value?.length ?? 0)
      widths.share = Math.max(widths.share, row.share?.length ?? 0)
    }
    if (column.total !== null) {
      const magnitude = series
        .filter((s) => groups.has(nameOf(s)))
        .reduce((sum, s) => sum + Math.abs(finiteValue(rawValue((Array.isArray(s.data) ? s.data : [])[index])) ?? 0), 0)
      widths.total = Math.max(widths.total, column.total.value.length, formatUnit(draft.unit, magnitude).length + 1)
    }
    if (column.absent !== null) widths.total = Math.max(widths.total, column.absent.length)
  }
  // A share can grow past 100% or turn negative when the reader hides series.
  if (shares) widths.share = Math.max(widths.share, '-100.0%'.length)
  return draft
}

const PARSER = typeof DOMParser === 'undefined' ? null : new DOMParser()

/** An annotation line arrives as ESCAPED html (the tooltip's contract); the readout prints text.
 *  Parsed inert: a DOMParser document runs no script and loads nothing. */
function plain(html: string): string {
  return PARSER === null ? html : PARSER.parseFromString(html, 'text/html').body.textContent ?? ''
}

/** The readout for column `index` under the legend selection `selected` (name → shown; a name it
 *  does not carry is shown, as in echarts). The params are the ones echarts hands the axis
 *  formatter for that column — one per shown series — and every figure comes out of them by the
 *  formatter's own rules. */
export function readoutAt(spec: ReadoutSpec, index: number, selected: Record<string, boolean>): ReadoutColumn {
  const options = spec.tooltip
  const groups = new Set(options.groups ?? [])
  const notes = new Set(options.annotationSeries ?? [])
  const head = spec.categories[index] ?? ''
  const shown = (name: string) => selected[name] !== false
  const params: AxisTooltipParam[] = []
  spec.series.forEach((series, seriesIndex) => {
    const name = nameOf(series)
    if (!shown(name)) return
    const data = Array.isArray(series.data) ? series.data : []
    if (series.type === 'scatter') {
      // An annotation sits at [category, value]: its point in this column, if it has one.
      data.forEach((item, dataIndex) => {
        const value = rawValue(item)
        const at = Array.isArray(value) ? value[0] : undefined
        if (at === head || at === index) {
          params.push({ seriesIndex, seriesName: name, seriesType: 'scatter', dataIndex, value, data: item, axisValueLabel: head })
        }
      })
      return
    }
    const item = data[index]
    params.push({ seriesIndex, seriesName: name, seriesType: String(series.type), dataIndex: index, value: rawValue(item), data: item, axisValueLabel: head })
  })
  const list = params.filter((p) => !options.omit?.(p))
  const valueOf = (name: string): number | null => {
    for (const p of list) {
      if (p.seriesName !== name || notes.has(name)) continue
      const v = finiteValue(p.value)
      if (v !== null) return v
    }
    return null
  }
  const groupValues = spec.items.filter((item) => item.kind === 'group' && shown(item.name)).map((item) => valueOf(item.name))
  const total = groupValues.reduce<number>((sum, v) => sum + (v ?? 0), 0)
  const anyGroup = groupValues.some((v) => v !== null)
  const reported = options.totalOf?.(index, list) ?? null
  const totalLabel = options.totalLabel ?? 'Total'
  const rows = spec.items.map((item): ReadoutRow => {
    const off = !shown(item.name)
    const v = off || item.kind === 'note' ? null : valueOf(item.name)
    const suffix = v === null ? null : options.rowSuffix?.(list.find((p) => p.seriesName === item.name) ?? {})
    return {
      name: suffix ? `${item.name} ${suffix}` : item.name,
      value: v === null ? null : formatUnit(spec.unit, v),
      share: v !== null && item.kind === 'group' && spec.shares && total > 0 ? `${((v / total) * 100).toFixed(1)}%` : null,
      off,
    }
  })
  const annotations = options.annotations === undefined
    ? []
    : list.filter((p) => notes.has(p.seriesName ?? '')).flatMap(options.annotations).map(plain)
  return {
    index,
    head,
    note: options.headNote?.(index) ?? null,
    total: groups.size > 0 && anyGroup && totalLabel !== false ? { label: totalLabel, value: formatUnit(spec.unit, reported ?? total) } : null,
    absent: groups.size > 0 && !anyGroup && options.absentText !== undefined ? options.absentText : null,
    rows,
    annotations,
  }
}

/** The option a readout card hands its canvas: the floating box off (the axis still tracks the
 *  pointer, drawn as the soft band), the canvas legend hidden — the readout is the legend now, and
 *  the hidden component still holds the selection and answers legendToggleSelect — and the room
 *  its row took given back to the plot. Under Chart patterns the fill series wear READOUT_DECALS in
 *  legend order, so the swatches can show the same textures. */
export function readoutPlotOption(option: EChartsOption, spec: ReadoutSpec, { patterns }: { patterns: boolean }): EChartsOption {
  const root = option as Record<string, unknown>
  const tooltip = objectsOf(root.tooltip)[0] ?? {}
  const pointer = isObject(tooltip.axisPointer) ? tooltip.axisPointer : {}
  const legend = objectsOf(root.legend)[0] ?? {}
  const grid = root.grid
  const roomy = isObject(grid) && typeof grid.top === 'number' && grid.top >= GRID_VARIANTS.default.top
  const decalOf = new Map(spec.items.filter((item) => item.decal !== null).map((item) => [item.name, READOUT_DECALS[item.decal ?? 0]]))
  const series = patterns
    ? listOf<SeriesLike>(root.series as SeriesLike | SeriesLike[] | undefined).map((s) => {
        const decal = decalOf.get(nameOf(s))
        return decal === undefined ? s : { ...s, itemStyle: { ...s.itemStyle, decal } }
      })
    : root.series
  return {
    ...option,
    tooltip: { ...tooltip, showContent: false, axisPointer: { ...pointer, type: 'shadow', shadowStyle: { color: READOUT_BAND } } },
    legend: { ...legend, show: false },
    ...(roomy ? { grid: { ...grid, top: (grid.top as number) - LEGEND_ROOM } } : {}),
    series,
  } as EChartsOption
}

/** The grid top a readout card's canvas legend needs back for an export, or null when the plot
 *  kept its top (readoutPlotOption gave nothing back). */
export function legendGridTop(option: EChartsOption): number | null {
  const grid = (option as Record<string, unknown>).grid
  return isObject(grid) && typeof grid.top === 'number' && grid.top >= GRID_VARIANTS.default.top ? grid.top : null
}

/** The chart-handle subset an export needs (ChartExportMenu's ExportableChart) and the merges
 *  this reads and restores through. */
interface ExportSource {
  getDataURL(opts: { pixelRatio: number; backgroundColor: string }): string
  setOption(option: Record<string, unknown>): void
  getOption(): unknown
}

/** An export of a readout card carries the legend the canvas no longer draws: for the snapshot
 *  the canvas legend is shown again in the room it had, then put away. Both merges are still —
 *  the reader never sees the plot jump — and the chart's own animation setting is put back. */
export function withCanvasLegend(chart: ExportSource, gridTop: number | null) {
  return {
    getDataURL(opts: { pixelRatio: number; backgroundColor: string }): string {
      const animation = (chart.getOption() as { animation?: unknown }).animation
      const grid = (top: number) => (gridTop === null ? {} : { grid: { top } })
      chart.setOption({ animation: false, legend: { show: true }, ...grid(gridTop ?? 0) })
      try {
        return chart.getDataURL(opts)
      } finally {
        chart.setOption({ animation: false, legend: { show: false }, ...grid((gridTop ?? 0) - LEGEND_ROOM) })
        chart.setOption({ animation: animation ?? true })
      }
    },
  }
}
