// Test-only readers around the explain copy the sankey builders put on their option data (2026-12-09
// dialog surfaces spec §3.5, §5.1): a node's kind, description, notes and share, a link's description.
// ECharts ignores those keys, so what the chart DRAWS is the series without them: `geometry` is what
// every geometry pin reads, and a copy test reads the raw series (`rawOf`).
import type { EChartsOption } from '../charts/echarts'
import type { SankeyLink, SankeyNode } from '../charts/sankey'

/** The only keys the copy may add to a node, and to a link. */
export const NODE_COPY_KEYS: readonly string[] = ['kind', 'description', 'notes', 'share']
export const LINK_COPY_KEYS: readonly string[] = ['description']

function omit<T extends object>(value: T, keys: readonly string[]): T {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))) as T
}

/** The raw series — the copy included — as the explain dialog's adapter reads it. */
export function rawOf(option: EChartsOption): { data: SankeyNode[]; links: SankeyLink[] } {
  return (option as unknown as { series: { data: SankeyNode[]; links: SankeyLink[] }[] }).series[0]
}

/** A sankey series as drawn: every node and every link without its explain copy. */
export function geometry<S extends { data?: object[]; links?: object[] }>(series: S): S {
  return {
    ...series,
    ...(series.data === undefined ? {} : { data: series.data.map((node) => omit(node, NODE_COPY_KEYS)) }),
    ...(series.links === undefined ? {} : { links: series.links.map((link) => omit(link, LINK_COPY_KEYS)) }),
  }
}

// Form names whose digits are part of the name, not a figure.
const FORM_NAMES = /401\(k\)|W-2|1099/g

/** The digit runs a sentence still carries once the given names are taken out — a node's own, or the
 *  two a link joins (user text may hold digits) — and the form names with it. A description carries
 *  none (spec D13: the dialog shows the figures). */
export function figuresIn(text: string, names: readonly string[] = []): string[] {
  let rest = text
  for (const name of names) rest = rest.replaceAll(name, ' ')
  return rest.replace(FORM_NAMES, ' ').match(/\d+/g) ?? []
}
