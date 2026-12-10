/** Source receipts are application data, not numbers reconstructed from a tooltip. */
export interface MetricEvidence {
  id: string
  definition_version: string
  label: string
  definition: string
  value: string | number | null
  unit: string
  /** Fractional digits in the displayed unit; preserve precise election rates. */
  display_precision?: number | null
  scope: string | number | null
  window?: {
    from: string | null
    to: string | null
    included: string[]
    excluded: { month: string; reason: string }[]
    unreviewed_history_count?: number
  } | null
  completeness: string
  components: { label: string; value: string | number | null; unit?: string; included?: boolean; description?: string }[]
  source_link: string
  source_label: string
  as_of: string | null
  warnings: string[]
  description?: string
}

export type SelectionValue = {
  label: string
  value: string | number | null
  unit?: string
  /** The fixed decimals the chart's tooltip prints this value with (2026-12-09 dialog surfaces spec
   *  §3.5): with it, `formatSelectionValue` prints the tooltip's exact string. */
  precision?: number
}

export type SelectionContextValue = string | number | boolean | null | SelectionContextValue[] | { [key: string]: SelectionContextValue }

/** One connected element of a sankey node: the node across the link, the link's amount, and that
 *  amount's share of the selected node's total (0..1; null when the total is zero). Read from the
 *  chart's own links (2026-12-09 dialog surfaces spec §3.4–3.5). */
export interface SelectionFlow {
  label: string
  value: number
  share: number | null
}

/** What an explain dialog says about a selection beyond its values (2026-12-09 dialog surfaces spec
 *  §3.5). Every figure here comes from the chart's own option data; the text comes from the chart's
 *  builder (an element) or its hint (the chart). */
export interface SelectionExplain {
  /** One or two plain sentences: what the element is. */
  about?: string
  /** 'chart' when `about` describes the chart rather than the element ("About this chart"). */
  aboutScope?: 'element' | 'chart'
  /** The element's share of a whole (0..1), and the whole's name: "23.5% of Gross pay". */
  share?: { value: number; of: string }
  /** A sankey node's links in and out, largest first. */
  flows?: { incoming: SelectionFlow[]; outgoing: SelectionFlow[] }
  notes?: string[]
}

interface SelectionBase {
  /** Stable within this chart and scope; never a display label used as a database id. */
  id: string
  label: string
  values: SelectionValue[]
  scope?: string | number | null
  source?: { href: string; label: string }
  evidence?: MetricEvidence[]
  context?: Record<string, SelectionContextValue>
  explain?: SelectionExplain
  /** The colour the chart drew the element in (2026-12-09 dialog polish spec §8.1, D42): a plain CSS colour
   *  (charts/selection.ts plainColor) for the explain dialog's title dot. Paint only — it carries no meaning, is
   *  never computed with, never exported and never sent to the assistant: explainSelection drops it, as it drops
   *  `explain`. */
  color?: string
}

export type ChartSelection = SelectionBase & (
  | { kind: 'period'; period: string }
  | { kind: 'entity'; entityType: 'security' | 'category' | 'account' | 'allocation' | string; entityId: string | number }
  | { kind: 'heatmap'; period: string; categoryId: string | number }
  | { kind: 'flow'; sourceId: string; targetId?: string }
  | { kind: 'projection'; date: string; scenario?: Record<string, SelectionContextValue> }
  | { kind: 'point'; series?: string; date?: string; index?: number }
)

export interface ExplainSelectionRequest {
  selection: ChartSelection
  /** Captured at send time; a later page navigation cannot change the question. */
  sourceRoute: string
  chartTitle: string
  capturedAt: string
}

/** Only app destinations can be presented as source-record navigation. */
export function isApplicationSource(href: string): boolean {
  return /^\/(?:$|[?#]|(?:update|net-worth|portfolio|spending|credit-cards|paycheck|comp|espp|taxes|projection|calendar|settings)(?:[/?#]|$))/.test(href)
    && !href.includes('\\') && !Array.from(href).some((character) => character.charCodeAt(0) < 32)
}
