// Pure option builder for the /paycheck flow card (2026-08-24 spec §4) — no React, no
// fetching. It draws the SAME display-rounded strings the waterfall table shows
// (paycheck_calc's rule: net is authoritative, lines are display-rounded) — never
// re-derived from full precision, so the two surfaces can never disagree. The ±$0.01
// reconciliation drift between a node's table figure and its links' sum is invisible at
// link-width scale; the tooltip reads the table figure (charts/sankey.ts factory).
import type { EChartsOption } from '../../charts/echarts'
import { ENTITY, entityCssVar } from '../../charts/entities'
import { SANKEY_MARKS, describeLinks, makeSankeyTooltipFormatter, sankeyCsv, shareOf } from '../../charts/sankey'
import type { DescribedSankeyNode, SankeyLink, SankeyNode } from '../../charts/sankey'
import { MUTED } from '../../charts/theme'
import type { PaycheckBreakdownOut } from '../../types/api'
import type { ExportTable } from '../../utils/download'

/** The eleven lines, by their payload keys: what the chart draws, and each node's `kind`. A closed
 *  set, so a misspelt line does not compile — and the builder indexes the payload by it, so every
 *  member is checked to be a payload field. */
export type PaycheckLine =
  | 'gross'
  | 'taxable'
  | 'post_tax'
  | 'trad_401k'
  | 'dental_vision'
  | 'hsa'
  | 'withholding'
  | 'roth_401k'
  | 'after_tax_401k'
  | 'espp'
  | 'net_pay'

// The eleven lines in the table's own order and vocabulary (PaycheckPage's WATERFALL).
// depth pins the column: intermediates restate money in transit at 0/1/2; every terminal
// sits at its NATURAL column — the one right after the stage it leaves — so every link
// connects adjacent columns (spec §4, revised 2026-08-28). The original "all terminals
// right-aligned at depth 3" pin let links span columns, and with SANKEY_MARKS'
// layoutIterations:0 each lone intermediate (Taxable, Post-tax) sits flush at y=0, so
// the spanning Gross→401(k)/Dental/HSA ribbons drew straight across those bars —
// probe-verified overlap, user-revoked. Adjacent-only links are the money-flow sankey's
// grammar and can never cross a node. Colors (2026-09-23 spec §C2 — charts/entities.ts is the
// one registry): intermediates MUTED (restatements, not destinations — Gross included); Net
// pay is take-home, the STRUCTURAL grey it wears on the money flow (it is not kept money yet,
// so POSITIVE — Saved's — stays off it and the old "two greens" beside After-tax 401(k) are
// gone); Withholding is tax, on the one tax hue; ESPP on its registry hue; Traditional 401(k)
// on the pre-tax-savings green. The other four lines wear their own registry entries (entities.ts
// PAYCHECK LINES: reused slots, picked so no two touching lines collapse for a colour-blind
// reader), fixed per LINE so an omitted zero branch never reshuffles its neighbours' hues, and
// no two lines share one.
//
// THE EXPLAIN COPY (2026-12-09 dialog surfaces spec §5.1): each line's `description` says what the
// server's chain (paycheck_calc.breakdown) does to make it — gross = annual salary ÷ pay periods;
// Traditional 401(k), dental & vision and HSA come off gross before tax (taxable); withholding is its
// percent of taxable; Roth, after-tax 401(k) and ESPP are percents OF GROSS taken out of post-tax pay;
// net pay is what is left — and names Paycheck → Profiles wherever the line is an input. The kind is
// the line's payload key. The three stages whose flows out are other display-rounded lines carry the
// breakdown card's own rounding sentence as a note.
const ROUNDING_NOTE =
  'Each line is rounded for display out of a full-precision chain, so they can disagree with the net by a cent — the net is the authoritative figure.'
const FLOW_NODES: {
  key: PaycheckLine
  label: string
  depth: 0 | 1 | 2 | 3
  color: string
  description: string
  notes?: string[]
}[] = [
  {
    key: 'gross',
    label: 'Gross',
    depth: 0,
    color: MUTED,
    description:
      "The check itself before anything comes out: the profile's annual salary divided by its pay periods per year, both entered on Paycheck → Profiles.",
    notes: [ROUNDING_NOTE],
  },
  {
    key: 'taxable',
    label: 'Taxable',
    depth: 1,
    color: MUTED,
    description:
      'Gross less the pre-tax deductions — Traditional 401(k), dental & vision and HSA. Withholding is figured on it, and the rest is post-tax pay.',
    notes: [ROUNDING_NOTE],
  },
  {
    key: 'post_tax',
    label: 'Post-tax',
    depth: 2,
    color: MUTED,
    description:
      'Taxable pay less withholding. The post-tax contributions — Roth 401(k), after-tax 401(k) and ESPP — come out of it, and the rest is net pay.',
    notes: [ROUNDING_NOTE],
  },
  {
    key: 'trad_401k',
    label: 'Traditional 401(k)',
    depth: 1,
    color: ENTITY.preTaxSavings,
    description:
      "Pre-tax retirement savings: the profile's Traditional 401(k) % of gross, entered on Paycheck → Profiles. It comes out before withholding, so it lowers taxable pay.",
  },
  {
    key: 'dental_vision',
    label: 'Dental & vision',
    depth: 1,
    color: ENTITY.dentalVision,
    description:
      "The profile's dental & vision deduction per check, entered on Paycheck → Profiles. It comes out before withholding, so it lowers taxable pay.",
  },
  {
    key: 'hsa',
    label: 'HSA',
    depth: 1,
    color: ENTITY.hsa,
    description:
      "The profile's HSA contribution per check, entered on Paycheck → Profiles. It comes out before withholding, so it lowers taxable pay.",
  },
  {
    key: 'withholding',
    label: 'Withholding',
    depth: 2,
    color: ENTITY.tax,
    description: "Tax withheld from the check: the profile's Withholding % of taxable pay, entered on Paycheck → Profiles.",
  },
  {
    key: 'roth_401k',
    label: 'Roth 401(k)',
    depth: 3,
    color: ENTITY.roth401k,
    description:
      "Roth retirement savings: the profile's Roth 401(k) % of gross, entered on Paycheck → Profiles. It comes out of post-tax pay.",
  },
  {
    key: 'after_tax_401k',
    label: 'After-tax 401(k)',
    depth: 3,
    color: ENTITY.afterTax401k,
    description:
      "After-tax retirement savings: the profile's After-tax 401(k) % of gross, entered on Paycheck → Profiles. It comes out of post-tax pay.",
  },
  {
    key: 'espp',
    label: 'ESPP',
    depth: 3,
    color: ENTITY.espp,
    description:
      "Savings toward ESPP share purchases: the profile's ESPP % of gross, entered on Paycheck → Profiles. It comes out of post-tax pay.",
  },
  {
    key: 'net_pay',
    label: 'Net pay',
    depth: 3,
    color: ENTITY.structural,
    // The Summary's "Net pay per check" tile hint, verbatim, then the chain's last step.
    description:
      "What lands in the account from one check — the breakdown's authoritative last line. It is post-tax pay less the post-tax contributions.",
  },
]

const LABELS = new Map<PaycheckLine, string>(FLOW_NODES.map((node) => [node.key, node.label]))

// Share the flow's deduction colors, leaving the running balances unmarked.
export const DEDUCTION_COLORS = new Map<PaycheckLine, string>(
  FLOW_NODES.filter(({ color, key }) => color !== MUTED && key !== 'net_pay')
    .map(({ key, color }) => [key, entityCssVar(color)]),
)

// Each link carries its TARGET's table figure: gross splits into the pre-tax lines and
// taxable; taxable into withholding and post-tax; post-tax into the post-tax lines and
// net pay (spec §4's table).
const FLOW_LINKS: { source: PaycheckLine; target: PaycheckLine }[] = [
  { source: 'gross', target: 'trad_401k' },
  { source: 'gross', target: 'dental_vision' },
  { source: 'gross', target: 'hsa' },
  { source: 'gross', target: 'taxable' },
  { source: 'taxable', target: 'withholding' },
  { source: 'taxable', target: 'post_tax' },
  { source: 'post_tax', target: 'roth_401k' },
  { source: 'post_tax', target: 'after_tax_401k' },
  { source: 'post_tax', target: 'espp' },
  { source: 'post_tax', target: 'net_pay' },
]

export function paycheckSankeyOption(data: PaycheckBreakdownOut): EChartsOption | null {
  const values = new Map<PaycheckLine, number>()
  for (const node of FLOW_NODES) {
    const value = Number(data[node.key])
    // Negative guard (spec §4): net_pay — and in pathological profiles taxable /
    // post_tax — is genuinely negative-capable, and a sankey cannot draw a negative
    // flow. Null here = the page's empty-note; the table remains the always-correct
    // surface.
    if (!Number.isFinite(value) || value < 0) return null
    values.set(node.key, value)
  }
  // Zero branches are OMITTED, not drawn at zero width (the vesting-tooltip lesson): a
  // link exists only when its target line is positive, a node only when a link touches
  // it — so a zeroed intermediate takes its whole downstream out with it.
  const links: SankeyLink[] = []
  const linked = new Set<PaycheckLine>()
  for (const { source, target } of FLOW_LINKS) {
    const value = values.get(target) ?? 0
    if (value > 0) {
      links.push({
        source: LABELS.get(source) ?? source,
        target: LABELS.get(target) ?? target,
        value,
      })
      linked.add(source)
      linked.add(target)
    }
  }
  // Only an all-zero check lands here — same empty-note as the guard.
  if (links.length === 0) return null
  const nodes: DescribedSankeyNode<PaycheckLine>[] = FLOW_NODES.filter((node) => linked.has(node.key)).map((node) => ({
    name: node.label,
    // The table's own display-rounded figure rides the node; the tooltip factory closes
    // over it, so a node can never show the link sum that drifts a cent off the table.
    value: values.get(node.key) ?? 0,
    depth: node.depth,
    itemStyle: { color: node.color },
    kind: node.key,
    description: node.description,
    ...(node.notes === undefined ? {} : { notes: [...node.notes] }),
  }))
  // Each line's share of the check (spec review C5): the whole is Gross as drawn, each line its
  // own drawn figure — so Gross's split, and the lines nothing flows on from, share all of it.
  const gross = nodes.find((node) => node.kind === 'gross')
  if (gross !== undefined) {
    for (const node of nodes) {
      if (node === gross) continue
      const share = shareOf(node.value, gross.value, gross.name)
      if (share !== undefined) node.share = share
    }
  }
  // Every link's sentence, read off the line it reaches (charts/sankey.ts describeLinks).
  const described = describeLinks(nodes, links)
  return {
    tooltip: { trigger: 'item', formatter: makeSankeyTooltipFormatter(nodes, described) },
    series: [{ ...SANKEY_MARKS, data: nodes, links: described }],
  }
}

/** The flow as a table (F12): the same nodes and links the chart draws — null option → no rows. */
export function paycheckSankeyCsv(data: PaycheckBreakdownOut): ExportTable {
  const option = paycheckSankeyOption(data) as {
    series?: { data: SankeyNode[]; links: SankeyLink[] }[]
  } | null
  const series = option?.series?.[0]
  return series === undefined
    ? { headers: ['Kind', 'Source', 'Target', 'Value'], rows: [] }
    : sankeyCsv(series.data, series.links)
}
