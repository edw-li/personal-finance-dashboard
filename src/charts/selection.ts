import type { EChartsOption } from './echarts'
import type { EChartEventParams, EChartsInstance } from '../components/EChart'
import { DARK, LIGHT } from '../theme/tokens'
import type { ChartSelection, SelectionExplain, SelectionValue } from '../types/metrics'
import type { ExportTable } from '../utils/download'
import type { ZoomWindow } from './timeZoom'

type DatumRecord = {
  name?: string
  value?: unknown
  /** The number the tooltip reports where the builder draws geometry (review C4). */
  explainValue?: unknown
  /** The words the tooltip prints about this datum — "(est.)", a provisional month's note (review minor 3). */
  explainNote?: unknown
  events?: unknown
  children?: Datum[]
  description?: unknown
  notes?: unknown
  share?: unknown
}
type Datum = string | number | null | DatumRecord | unknown[]
/** A sankey link as echarts takes it: its ends by node name or by node index. */
type LinkDatum = { source?: unknown; target?: unknown; value?: unknown; description?: unknown }
type Series = {
  name?: string
  type?: string
  data?: Datum[]
  links?: LinkDatum[]
  silent?: boolean
  tooltip?: { show?: boolean }
  xAxisIndex?: number
  yAxisIndex?: number
  percentPrecision?: number
}
type Axis = { type?: string; data?: unknown[] }

/** What a series' DATA is, as its card's tooltip prints it (2026-12-09 dialog surfaces spec §3.5,
 *  review C3): money ('USD', formatCurrency), a fraction the tooltip shows as a percent ('ratio',
 *  formatPct), 0–100 data shown as formatPct(v / 100) ('percent'), shares ('count'). `precision` is
 *  the tooltip's fixed decimals; formatSelectionValue prints the tooltip's exact string from both. */
export interface SelectionUnit {
  unit: 'USD' | 'ratio' | 'percent' | 'count'
  precision?: number
}
/** One unit for every series, or a per-series map whose `default` covers the series it does not name. A
 *  map's keys name the card's Table twin columns as well (selectionFromRow, review minor 2). */
export type SelectionUnits = SelectionUnit | Readonly<Record<string, SelectionUnit>>
export interface SelectionOptions {
  unit?: SelectionUnits
  /** A pie's whole, worded as the chart's tooltip words it: "tax", "the month" (review I12). */
  shareOf?: string
}
export interface StepOptions extends SelectionOptions {
  /** The category window on screen (the chart's dataZoom): a step never leaves it (review M10). */
  window?: ZoomWindow | null
}

function list<T>(value: T | T[] | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}
function isRecord(datum: unknown): datum is DatumRecord {
  return datum !== null && typeof datum === 'object' && !Array.isArray(datum)
}
function isCategory(axis: Axis | undefined): boolean {
  return axis !== undefined && (axis.type === 'category' || axis.data !== undefined)
}
/** Where a cartesian series' `[x, y]` pair keeps its number (review minor 4): on the axis that holds the
 *  value — y on an upright chart, x on a horizontal one, whose categories run down its y axis. Undefined
 *  for any other series: a heatmap cell keeps its value last. */
type PairAt = 0 | 1
const CARTESIAN = ['line', 'bar', 'scatter', 'effectScatter', 'pictorialBar']
function pairAt(option: EChartsOption, item: Series): PairAt | undefined {
  if (!CARTESIAN.includes(item.type ?? '')) return undefined
  const x = list((option as { xAxis?: Axis | Axis[] }).xAxis)[item.xAxisIndex ?? 0]
  const y = list((option as { yAxis?: Axis | Axis[] }).yAxis)[item.yAxisIndex ?? 0]
  return isCategory(y) && !isCategory(x) ? 0 : 1
}
/** A datum's figure: its `explainValue` where the builder draws geometry rather than the number its
 *  tooltip reports (a loss drawn as a positive bar, a bracket's span under its rate — review C4),
 *  else its value. A cartesian pair reads the element `at` names, never the category beside it; any
 *  other array its last number. */
function scalar(datum: unknown, at?: PairAt): string | number | null {
  if (datum === null || datum === undefined) return null
  if (typeof datum === 'string' || typeof datum === 'number') return datum
  if (Array.isArray(datum)) {
    if (at !== undefined && datum.length > at) return scalar(datum[at])
    const last: unknown = datum.at(-1)
    if (typeof last === 'string' && !Number.isFinite(Number(last))) {
      for (let i = datum.length - 2; i >= 0; i -= 1) if (typeof datum[i] === 'number') return datum[i] as number
    }
    return scalar(last)
  }
  if (isRecord(datum)) {
    if (typeof datum.explainValue === 'number' && Number.isFinite(datum.explainValue)) return datum.explainValue
    if ('value' in datum) return scalar(datum.value, at)
  }
  return null
}
function named(data: Datum[], name: string): Datum | undefined {
  for (const datum of data) {
    if (!isRecord(datum)) continue
    if (datum.name === name) return datum
    const child = named(datum.children ?? [], name)
    if (child !== undefined) return child
  }
  return undefined
}
function isUnit(units: SelectionUnits): units is SelectionUnit {
  // A map is told from a unit by its values' shape: even a series called "unit" maps to an object.
  return typeof (units as { unit?: unknown }).unit === 'string'
}
function unitFor(units: SelectionUnits | undefined, series: string | undefined): SelectionUnit | undefined {
  if (units === undefined || isUnit(units)) return units
  // Own keys only: a series name is user text, and an account called "toString" must not read
  // Object.prototype's member.
  if (series !== undefined && Object.hasOwn(units, series)) return units[series]
  return Object.hasOwn(units, 'default') ? units.default : undefined
}
function row(label: string, value: string | number | null, unit: SelectionUnit | undefined): SelectionValue {
  if (unit === undefined) return { label, value }
  return unit.precision === undefined ? { label, value, unit: unit.unit } : { label, value, unit: unit.unit, precision: unit.precision }
}
/** A series drawn for another's sake — the waterfall's silent placeholder, a stacked wash, a cap
 *  label's carrier — is no figure: the tooltip never shows it, so the dialog never lists it. */
function isHelper(item: Series): boolean {
  return item.silent === true || item.tooltip?.show === false
}
function pairOf(datum: Datum | undefined): unknown[] | undefined {
  if (Array.isArray(datum)) return datum
  return isRecord(datum) && Array.isArray(datum.value) ? datum.value : undefined
}
/** echarts' own pie percent, for a slice no click described (a ‹ › step): its getPercentSeats —
 *  largest remainder at the series' percentPrecision, 2 by default — over the values it draws, as a
 *  fraction. A click carries echarts' `percent` itself, and that is what the adapter reads then. */
function pieShare(item: Series, index: number): number | null {
  const values = (item.data ?? []).map((datum) => {
    const value = Number(scalar(isRecord(datum) ? datum.value : datum))
    return Number.isNaN(value) ? 0 : value
  })
  const sum = values.reduce((total, value) => total + value, 0)
  if (sum === 0 || index >= values.length) return null
  const digits = 10 ** (item.percentPrecision ?? 2)
  const quotas = values.map((value) => (value / sum) * digits * 100)
  const seats = quotas.map((quota) => Math.floor(quota))
  const remainders = quotas.map((quota, i) => quota - seats[i])
  let seated = seats.reduce((total, seat) => total + seat, 0)
  while (seated < digits * 100) {
    let largest = Number.NEGATIVE_INFINITY
    let at = -1
    for (let i = 0; i < remainders.length; i += 1) if (remainders[i] > largest) { largest = remainders[i]; at = i }
    if (at < 0) break
    seats[at] += 1
    remainders[at] = 0
    seated += 1
  }
  return seats[index] / digits / 100
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}
/** The builder's own share of a whole on a sankey node (review C5), or nothing. */
function builderShare(value: unknown): { value: number; of: string } | undefined {
  if (!isRecord(value)) return undefined
  const { value: share, of } = value as { value?: unknown; of?: unknown }
  return typeof share === 'number' && Number.isFinite(share) && typeof of === 'string' && of.trim() !== '' ? { value: share, of } : undefined
}

/** A sankey read from its own nodes and links (2026-12-09 dialog surfaces spec §3.4–3.5).
 *
 * - A node's figure is its drawn `value` — the page's own figure, the one the builders' tooltip
 *   echoes — and, for a node without one, echarts' own size: the larger of its inflow and outflow.
 * - Its share of a whole is the builder's own `share`, copied (review C5): the adapter sums no
 *   column into a whole (the Spending sankey pins no depths; Money flow mixes full-year and
 *   matched-month windows).
 * - Its flows are its links, largest first, each with its share of the node's own value.
 * - A link's share is of its source node's value; its From / To ends carry each end's value and
 *   this flow's share of it.
 * - The builder's `description` becomes the element's About and a node's `notes` its notes, as given. */
function sankeySelection(
  selected: Series,
  event: EChartEventParams,
  index: number,
  chartId: string,
  units: SelectionUnits | undefined,
): ChartSelection | null {
  const nodes = (selected.data ?? []).map((datum) => (isRecord(datum) ? datum : {}))
  const end = (value: unknown) => (typeof value === 'number' ? nodes[value]?.name : typeof value === 'string' ? value : undefined)
  // Kept at their own indices: an edge click's dataIndex is the link's index in the option.
  const links = (selected.links ?? []).map((link) => {
    const source = end(link.source)
    const target = end(link.target)
    const value = Number(link.value)
    if (source === undefined || target === undefined) return null
    return { source, target, value: Number.isFinite(value) ? value : 0, description: text(link.description) }
  })
  const drawn = links.filter((link) => link !== null)
  const sum = (pick: (link: (typeof drawn)[number]) => boolean) =>
    drawn.reduce((total, link) => (pick(link) ? total + link.value : total), 0)
  const size = (name: string) => {
    const own = nodes.find((datum) => datum.name === name)?.value
    if (typeof own === 'number' && Number.isFinite(own)) return own
    return Math.max(sum((link) => link.target === name), sum((link) => link.source === name))
  }
  const shareOf = (part: number, whole: number) => (whole !== 0 ? part / whole : null)
  const unit = unitFor(units, selected.name)

  if (event.dataType === 'edge') {
    const link = links[index]
    if (!link) return null
    const source = size(link.source)
    const target = size(link.target)
    const share = shareOf(link.value, source)
    const explain: SelectionExplain = {
      ...(share !== null ? { share: { value: share, of: link.source } } : {}),
      ...(link.description !== undefined ? { about: link.description, aboutScope: 'element' as const } : {}),
      flows: {
        incoming: [{ label: link.source, value: source, share }],
        outgoing: [{ label: link.target, value: target, share: shareOf(link.value, target) }],
      },
    }
    return {
      kind: 'flow', id: `${chartId}:flow:${link.source}:${link.target}`, label: `${link.source} → ${link.target}`,
      sourceId: link.source, targetId: link.target, values: [row('Flow', link.value, unit)], explain,
    }
  }

  const node = (event.name ? nodes.find((datum) => datum.name === event.name) : undefined) ?? nodes[index]
  const label = node?.name
  if (label === undefined) return null
  const value = size(label)
  const largestFirst = (a: { value: number }, b: { value: number }) => b.value - a.value
  const flow = (across: string, amount: number) => ({ label: across, value: amount, share: shareOf(amount, value) })
  const incoming = drawn.filter((link) => link.target === label).map((link) => flow(link.source, link.value)).sort(largestFirst)
  const outgoing = drawn.filter((link) => link.source === label).map((link) => flow(link.target, link.value)).sort(largestFirst)
  const share = builderShare(node.share)
  const about = text(node.description)
  const notes = (Array.isArray(node.notes) ? node.notes : [node.notes]).flatMap((note) => text(note) ?? [])
  const explain: SelectionExplain = {
    ...(about !== undefined ? { about, aboutScope: 'element' as const } : {}),
    ...(share !== undefined ? { share } : {}),
    ...(incoming.length > 0 || outgoing.length > 0 ? { flows: { incoming, outgoing } } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  }
  return {
    kind: 'point', id: `${chartId}:${selected.name ?? ''}:${index}:${label}`, label, series: selected.name, index, values: [row(label, value, unit)],
    ...(Object.keys(explain).length > 0 ? { explain } : {}),
  }
}

/** The clicked series' own x axis, when it is a category axis: a small multiple's grid has its own. */
function categoryAxis(option: EChartsOption, selected: Series): Axis | undefined {
  const axis = list((option as { xAxis?: Axis | Axis[] }).xAxis)[selected.xAxisIndex ?? 0]
  return isCategory(axis) ? axis : undefined
}
/** The category a datum sits at: a `[category, y]` marker at its category, not at its own index. */
function categoryAt(axis: Axis | undefined, datum: Datum | undefined, index: number): number {
  const pair = pairOf(datum)
  if (axis === undefined) return index
  if (typeof pair?.[0] === 'string') return axis.data?.indexOf(pair[0]) ?? -1
  if (typeof pair?.[0] === 'number' && Number.isInteger(pair[0])) return pair[0]
  return index
}

/** Conservative adapter for old, read-only charts. It reads actual series records and
 * creates no source URL; domain pages supply adapters when identifiers have meaning.
 *
 * For the explain dialog (2026-12-09 dialog surfaces spec §3.4–3.5) every value carries the card's
 * unit; the clicked series comes first (the dialog's figure), then the other series on the same x
 * axis; helper series never list; a marker riding a category reads that category; a pie slice
 * carries echarts' own percent as its share; the words a tooltip prints about a datum are its notes.
 * Every figure is the option's own. */
export function selectionFromOption(
  option: EChartsOption,
  event: EChartEventParams,
  chartId: string,
  { unit, shareOf }: SelectionOptions = {},
): ChartSelection | null {
  const series = seriesOf(option)
  const selected = event.seriesIndex === undefined
    ? series.find((item) => item.name === event.seriesName) ?? series[0]
    : series[event.seriesIndex]
  const index = event.dataIndex
  if (!selected || index === undefined || index < 0 || isHelper(selected)) return null
  if (selected.type === 'sankey') return sankeySelection(selected, event, index, chartId, unit)
  const raw = event.name ? named(selected.data ?? [], event.name) ?? selected.data?.[index] : selected.data?.[index]
  if (raw === undefined) return null
  const axis = categoryAxis(option, selected)
  const at = categoryAt(axis, raw, index)
  const axisDatum = at >= 0 ? axis?.data?.[at] : undefined
  const date = typeof axisDatum === 'string' ? axisDatum : undefined
  const label = (isRecord(raw) ? raw.name : undefined) || date || event.name || `${selected.name || 'Point'} ${index + 1}`
  const lines = ['line', 'bar']
  // What the tooltip says about a listed datum (review minor 3): once each, in the order they list.
  const qualifiers: string[] = []
  const qualify = (datum: Datum | undefined) => {
    const words = isRecord(datum) ? text(datum.explainNote) : undefined
    if (words !== undefined && !qualifiers.includes(words)) qualifiers.push(words)
  }
  // A marker carrying `events` annotates its category: its y is where it rides the line, no figure of its own.
  const events = isRecord(raw) && Array.isArray(raw.events) ? raw.events : undefined
  const values: SelectionValue[] = []
  if (events === undefined) {
    const name = selected.name || (lines.includes(selected.type ?? '') ? 'Value' : label)
    values.push(row(name, scalar(raw, pairAt(option, selected)), unitFor(unit, selected.name)))
    qualify(raw)
  }
  if (axis !== undefined && at >= 0 && ['line', 'bar', 'scatter', 'effectScatter'].includes(selected.type ?? '')) {
    for (const item of series) {
      const sameAxis = (item.xAxisIndex ?? 0) === (selected.xAxisIndex ?? 0)
      if (item === selected || isHelper(item) || !lines.includes(item.type ?? '') || !sameAxis) continue
      if (item.data?.length !== axis.data?.length) continue
      values.push(row(item.name || 'Value', scalar(item.data?.[at], pairAt(option, item)), unitFor(unit, item.name)))
      qualify(item.data?.[at])
    }
  }
  if (values.every((value) => value.value === null)) return null
  const explain: SelectionExplain = {}
  if (selected.type === 'pie') {
    // Review I12: the click's own percent, which the tooltip prints with toFixed(1).
    const percent = (event as { percent?: unknown }).percent
    const share = typeof percent === 'number' && Number.isFinite(percent) ? percent / 100 : pieShare(selected, index)
    if (share !== null) explain.share = { value: share, of: shareOf ?? 'the total' }
  }
  // A marker's own lines first — what its tooltip says happened — then the qualifiers it does not repeat.
  const happened = (events ?? []).flatMap((line) => text((line as { text?: unknown } | null)?.text) ?? [])
  const notes = [...happened, ...qualifiers.filter((words) => !happened.includes(words))]
  if (notes.length > 0) explain.notes = notes
  return {
    kind: 'point', id: `${chartId}:${selected.name ?? ''}:${index}:${label}`, label, series: selected.name,
    index: at >= 0 ? at : index, date, values,
    ...(Object.keys(explain).length > 0 ? { explain } : {}),
  }
}

/** Where a generic selection sits in its chart: the series and element a click named, so ‹ › can
 *  step to the neighbour (2026-12-09 dialog surfaces spec §3.4). */
export interface SelectionAnchor {
  seriesIndex: number
  dataIndex: number
  dataType?: 'node' | 'edge'
}

function seriesOf(option: EChartsOption): Series[] { return list((option as { series?: Series | Series[] }).series) }

export function anchorFromEvent(option: EChartsOption, event: EChartEventParams): SelectionAnchor | null {
  const series = seriesOf(option)
  // The series selectionFromOption reads: by index, else by name, else the first.
  const seriesIndex = event.seriesIndex ?? Math.max(0, series.findIndex((item) => item.name === event.seriesName))
  if (series[seriesIndex] === undefined || event.dataIndex === undefined || event.dataIndex < 0) return null
  return event.dataType === 'node' || event.dataType === 'edge'
    ? { seriesIndex, dataIndex: event.dataIndex, dataType: event.dataType }
    : { seriesIndex, dataIndex: event.dataIndex }
}

/** The series whose data is a sequence: a treemap's is a tree, so it offers no step. */
const STEPPED = ['line', 'bar', 'scatter', 'effectScatter', 'pie', 'sankey']

/** The click echarts would send for element `i`: the name it would carry is the datum's own, else
 *  its pair's category, else the x category at `i`, else a horizontal chart's y category. */
function clickAt(option: EChartsOption, selected: Series, seriesIndex: number, i: number, edge: boolean): EChartEventParams {
  if (selected.type === 'sankey') {
    if (edge) return { seriesIndex, dataIndex: i, dataType: 'edge' }
    const node = selected.data?.[i]
    return { seriesIndex, dataIndex: i, dataType: 'node', name: isRecord(node) ? node.name : undefined }
  }
  const datum = selected.data?.[i]
  const category = (axes: Axis[], at: number | undefined) => {
    const axis = axes[at ?? 0]
    const value = isCategory(axis) ? axis?.data?.[i] : undefined
    return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
  }
  const name = (isRecord(datum) ? datum.name : undefined)
    || pairOf(datum)?.find((part): part is string => typeof part === 'string')
    || category(list((option as { xAxis?: Axis | Axis[] }).xAxis), selected.xAxisIndex)
    || category(list((option as { yAxis?: Axis | Axis[] }).yAxis), selected.yAxisIndex)
  return name ? { seriesIndex, dataIndex: i, name } : { seriesIndex, dataIndex: i }
}

/** The neighbour of an anchored selection, `direction` steps along its series — selected exactly as
 *  a click on it would be — or null at either end. A generic series skips its gaps and never leaves
 *  the zoomed window; a sankey steps its nodes in data order, or its links in link order. */
export function stepFromOption(
  option: EChartsOption,
  anchor: SelectionAnchor,
  direction: -1 | 1,
  chartId: string,
  { window, ...options }: StepOptions = {},
): { selection: ChartSelection; anchor: SelectionAnchor } | null {
  const selected = seriesOf(option)[anchor.seriesIndex]
  if (selected === undefined || !STEPPED.includes(selected.type ?? '')) return null
  const sankey = selected.type === 'sankey'
  const edge = sankey && anchor.dataType === 'edge'
  const axis = sankey || selected.type === 'pie' ? undefined : categoryAxis(option, selected)
  const count = edge ? selected.links?.length ?? 0 : selected.data?.length ?? 0
  const at = pairAt(option, selected)
  for (let i = anchor.dataIndex + direction; i >= 0 && i < count; i += direction) {
    if (!sankey && scalar(selected.data?.[i], at) === null) continue
    if (window && axis !== undefined) {
      const at = categoryAt(axis, selected.data?.[i], i)
      if (at < window.startValue || at > window.endValue) continue
    }
    const click = clickAt(option, selected, anchor.seriesIndex, i, edge)
    const selection = selectionFromOption(option, click, chartId, options)
    if (selection !== null) return { selection, anchor: anchorFromEvent(option, click) ?? { seriesIndex: anchor.seriesIndex, dataIndex: i } }
  }
  return null
}

// The colour a selection's element is drawn in (2026-12-09 dialog polish spec §8.1, D42): the explain dialog's
// title dot. It is the colour echarts DREW — never the option's, which holds the dark theme's hexes that EChart
// swaps under the light theme — and it is paint only: never computed with, never exported, never sent on.

const HEX_COLOR = /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i
/** rgb(), rgba() and hsl(), comma- or space-separated, an alpha after a slash: numbers, percents and one angle unit. */
const FUNCTION_COLOR = /^(?:rgba?|hsl)\(\s*[\d.+-]+(?:%|deg|rad|grad|turn)?(?:\s*[\s,/]\s*[\d.+-]+%?){2,3}\s*\)$/i

/** A plain CSS colour the dot can paint: `#rgb`, `#rrggbb`, `#rrggbbaa` with its alpha trimmed (a token at an
 *  alpha dots as its token, as tooltip.ts's swatch reads it), `rgb(…)`, `rgba(…)` or `hsl(…)`. Anything else — a
 *  gradient or pattern object, `transparent`, a colour word — is no colour, and so no dot. */
export function plainColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const color = value.trim()
  if (HEX_COLOR.test(color)) return color.length === 9 ? color.slice(0, 7) : color
  return FUNCTION_COLOR.test(color) ? color : undefined
}

/** `#rgb` spelled out as `#rrggbb`, in lower case: two hexes compare as colours, never as spellings. */
function longHex(color: string): string {
  const hex = color.toLowerCase()
  return /^#[\da-f]{3}$/.test(hex) ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex
}

/** The chart's surface in either theme (tokens.ts `surface`; EChart swaps the dark one for the light one). A fill in
 *  it is a HOLLOW marker's — ESPP's sold lots — drawn by its border; a border in it is the gap between elements (a
 *  treemap's tiles, a donut's slices). Neither is the element's colour. */
const SURFACES: ReadonlySet<string> = new Set([DARK.surface, LIGHT.surface].map(longHex))

/** A plain colour (plainColor) that paints the element: never the chart's surface. */
function drawnColor(value: unknown): string | undefined {
  const color = plainColor(value)
  return color === undefined || SURFACES.has(longHex(color)) ? undefined : color
}

/** The colour a click's element was drawn in: the params' `color`, else their `borderColor` where the fill is
 *  transparent, no plain colour, or the chart's surface — net worth's loss bars are the hue as a border round a
 *  transparent fill, and ESPP's sold lots are hollow, a border round a surface fill. A sankey link has none — its
 *  colour exists only while echarts draws it. */
export function colorOf(params: Pick<EChartEventParams, 'color' | 'borderColor' | 'dataType'>): string | undefined {
  if (params.dataType === 'edge') return undefined
  return drawnColor(params.color) ?? drawnColor(params.borderColor)
}

/** `selection`, dotted in the colour its clicked element was drawn in (colorOf) — or as it is, where that is no plain
 *  colour. Only for a selection that IS the element clicked: the generic pin, and a page adapter whose selection is
 *  that one element (the Allocation donut's slice, the holdings heat treemap's tile). An adapter whose selection is
 *  something else passes none: the month one segment of a stacked chart opens is not that segment's colour. */
export function withColorOf<T extends ChartSelection>(selection: T, params: Pick<EChartEventParams, 'color' | 'borderColor' | 'dataType'>): T {
  const color = colorOf(params)
  return color === undefined ? selection : { ...selection, color }
}

/** The few echarts internals the read-back needs (echarts 6.1 `ECharts#getModel`, a series model's `getData` and
 *  `getDataParams` — the very params a click carries), typed where they are read and nowhere else. */
interface DrawnSeries {
  getData(dataType?: string): { indexOfRawIndex(rawIndex: number): number }
  getDataParams(dataIndex: number, dataType?: string): Pick<EChartEventParams, 'color' | 'borderColor' | 'dataType'>
}
interface DrawnChart {
  getVisual(finder: { seriesIndex: number; dataIndex: number }, visualType: 'color'): unknown
  getModel(): { getSeriesByIndex(seriesIndex: number): DrawnSeries | null | undefined } | null | undefined
}

/** The colour the chart draws an anchored element in NOW, as a click on it would carry it — for a selection no
 *  click made (‹ ›, Show details). The data's visual colour first (`getVisual`); for a fill that is transparent, no
 *  plain colour or the chart's surface (a hollow marker), the params echarts would hand a click, its border
 *  included. The instance can be mid-rebuild (a theme change) or not drawn yet (an arrival): any failure is no
 *  colour. A sankey link has none (colorOf). */
export function colorAt(chart: EChartsInstance | null, anchor: SelectionAnchor): string | undefined {
  if (chart === null || anchor.dataType === 'edge') return undefined
  try {
    const drawn = chart as unknown as DrawnChart
    const visual = drawnColor(drawn.getVisual({ seriesIndex: anchor.seriesIndex, dataIndex: anchor.dataIndex }, 'color'))
    if (visual !== undefined) return visual
    const series = drawn.getModel()?.getSeriesByIndex(anchor.seriesIndex)
    if (!series) return undefined
    // The anchor holds the raw index a click names; the params are asked by the index inside the drawn data.
    const inside = series.getData(anchor.dataType).indexOfRawIndex(anchor.dataIndex)
    return inside < 0 ? undefined : colorOf(series.getDataParams(inside, anchor.dataType))
  } catch {
    return undefined
  }
}

/** A page adapter's notes (review round 3): what its chart's tooltip qualifies the element with, in the
 *  tooltip's words, as the explain dialog lists them — spread into the selection the adapter builds, as
 *  the generic adapter lists a datum's `explainNote`. Each once, in order; nothing when there is none. */
export function explainNotes(...notes: (string | null | undefined)[]): { explain?: SelectionExplain } {
  const listed = notes.filter((note, index): note is string => typeof note === 'string' && note !== '' && notes.indexOf(note) === index)
  return listed.length === 0 ? {} : { explain: { notes: listed } }
}

/** Spec §3.4 item 3: a selection that says nothing about itself is explained by its chart — the
 *  card's own hint, headed "About this chart". Words a builder or an adapter gave the element win. */
export function withChartAbout(selection: ChartSelection, hint: string): ChartSelection {
  if (selection.explain?.about !== undefined || hint.trim() === '') return selection
  return { ...selection, explain: { ...selection.explain, about: hint, aboutScope: 'chart' } }
}

/** A cell the table twin holds as a plain number: a number, or a CSV string of one ("1430.55", "-25.00"). */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/
function isNumberCell(cell: string | number): boolean {
  return typeof cell === 'number' ? Number.isFinite(cell) : PLAIN_NUMBER.test(cell.trim())
}

/** The exact export row is also a keyboard-accessible pinned readout. Its first cell is the row's label;
 *  every other number prints in its column's unit (review minor 2) — the unit the card's map gives its
 *  header (a series' name, or a column the registry names), else the card's default, read as the chart's
 *  own values are — so no row shows a raw number. Text, a pre-formatted cell ("12.5%") and an empty cell
 *  stay as they are. */
export function selectionFromRow(
  table: ExportTable,
  cells: (string | number)[],
  index: number,
  chartId: string,
  units?: SelectionUnits,
): ChartSelection {
  const values = table.headers.map((label, column): SelectionValue => {
    const cell = cells[column]
    if (cell === '' || cell === undefined) return { label, value: null }
    return column > 0 && isNumberCell(cell) ? row(label, cell, unitFor(units, label)) : { label, value: cell }
  })
  return { kind: 'point', id: `${chartId}:row:${index}`, label: String(cells[0] ?? `Row ${index + 1}`), index, values }
}

export function initialZoomWindow(option: EChartsOption | null, explicit?: ZoomWindow): ZoomWindow | null {
  if (!option) return null
  if (explicit) return explicit
  const zoom = list((option as { dataZoom?: { startValue?: unknown; endValue?: unknown } | { startValue?: unknown; endValue?: unknown }[] }).dataZoom)[0]
  if (!zoom || typeof zoom.startValue !== 'number') return null
  const axes = list((option as { xAxis?: { data?: unknown[] } | { data?: unknown[] }[] }).xAxis)
  const end = typeof zoom.endValue === 'number' ? zoom.endValue : Math.max(0, (axes[0]?.data?.length ?? 1) - 1)
  return { startValue: zoom.startValue, endValue: end }
}

export function sameZoom(a: ZoomWindow | null, b: ZoomWindow | null): boolean {
  return a === b || (a !== null && b !== null && a.startValue === b.startValue && a.endValue === b.endValue)
}
