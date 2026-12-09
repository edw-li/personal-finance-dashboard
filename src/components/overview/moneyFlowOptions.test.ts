import { describe, expect, it } from 'vitest'
import type { EChartsOption } from '../../charts/echarts'
import { CATEGORY_HUES, ENTITY, SALARY_TINTS } from '../../charts/entities'
import type { CategoryFold } from '../../charts/entities'
import { DEFICIT_DECAL } from '../../charts/grammar'
import { SANKEY_MARKS } from '../../charts/sankey'
import { NORMAL_VISION_FLOOR, deltaEBothThemes, distinguishable } from '../../testing/perceptual'
import { NODE_COPY_KEYS, figuresIn, geometry } from '../../testing/sankeyCopy'
import { MUTED, NEGATIVE, OTHER_SERIES_COLOR, PALETTE, POSITIVE, SEQUENTIAL_BLUE } from '../../charts/theme'
import type { MoneyFlowCategoryTotal, MoneyFlowOut } from '../../types/api'
import {
  estimateNodeName,
  estimateSentence,
  monthRuns,
  monthWords,
  moneyFlowCsv,
  moneyFlowOption,
  runWords,
} from './moneyFlowOptions'
import type { MoneyFlowKind } from './moneyFlowOptions'

// Nine categories over a fully matched year. FIXTURE figures shaped like the server's (the
// engine truth is pinned backend-side): sources sum to gross, the mid column sums back to
// gross, and take_home_matched + refunds − total_spend == saved.
const TOTALS: MoneyFlowCategoryTotal[] = [
  { category_id: 1, name: 'Rent', kind: 'living', amount: '24000.00' },
  { category_id: 2, name: 'Food', kind: 'living', amount: '6000.00' },
  { category_id: 3, name: 'Travel', kind: 'living', amount: '4200.00' },
  { category_id: 4, name: 'Utilities', kind: 'living', amount: '3000.00' },
  { category_id: 5, name: 'Insurance', kind: 'living', amount: '2400.00' },
  { category_id: 6, name: 'Fun', kind: 'living', amount: '1800.00' },
  { category_id: 7, name: 'Fitness', kind: 'living', amount: '1200.00' },
  { category_id: 8, name: 'Gifts', kind: 'living', amount: '900.00' },
  { category_id: 9, name: 'Misc', kind: 'living', amount: '500.00' },
]
const YEAR = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}-01`)

function flowOut(over: Partial<MoneyFlowOut> = {}): MoneyFlowOut {
  return {
    year: 2026,
    available_years: [2024, 2025, 2026],
    renderable: true,
    reason: null,
    warnings: [],
    sources: {
      salary_and_bonus: '220000.00',
      rsu_vests: '80000.00',
      espp: '4000.00',
      investment_income: '2500.00',
      other_income: '1000.00',
      salary_people: [],
    },
    gross_income: '307500.00',
    taxes: {
      total: '67016.05',
      federal: '26520.00',
      state: '14225.00',
      medicare: '4345.65',
      social_security: '18581.40',
      disability: '3344.00',
      capital_gains: '0.00',
      niit: '123.45',
    },
    pre_tax_savings: '27300.00',
    take_home_cash: '120000.00',
    take_home_pending: '0.00',
    take_home_months_entered: 12,
    retained_equity: '93183.95',
    categories: [],
    other_spend: null,
    total_spend: '44000.00',
    saved: '76000.00',
    take_home_matched: '120000.00',
    refunds: '0.00',
    matched_months: YEAR,
    take_home_pending_months: [],
    take_home_unmatched: '0.00',
    take_home_unmatched_months: [],
    spending_unmatched_months: [],
    spending_unmatched_total: '0.00',
    category_totals: TOTALS,
    tracking_start: '2023-08-01',
    ...over,
  }
}

/** The Spending page's fold (charts/entities.ts): the all-time top five on the chain. */
const FOLD: CategoryFold = {
  ids: [1, 2, 3, 4, 5],
  colors: new Map([1, 2, 3, 4, 5].map((id, i) => [id, CATEGORY_HUES[i]])),
}

// Option readers (spendingSankeyOptions.test.ts posture).
interface NodeLike {
  name?: string
  value?: number
  depth?: number
  itemStyle?: { color?: string; borderColor?: string; borderWidth?: number; borderType?: string }
}
interface LinkLike {
  source?: string
  target?: string
  value?: number
}
interface SankeyLike {
  type?: string
  nodeWidth?: number
  layoutIterations?: number
  data?: NodeLike[]
  links?: LinkLike[]
}
/** The series as DRAWN: the explain copy on each node and link (testing/sankeyCopy) stripped, so
 *  every geometry pin below is a deep-equal of what echarts renders. */
function sankeyOf(option: EChartsOption): SankeyLike {
  return geometry((option as unknown as { series: SankeyLike[] }).series[0])
}
function tooltipOf(option: EChartsOption): (params: unknown) => string {
  return (option as unknown as { tooltip: { formatter: (params: unknown) => string } })
    .tooltip.formatter
}
const draw = (flow: MoneyFlowOut, fold: CategoryFold | null = FOLD, todayIso = '2026-09-23') =>
  sankeyOf(moneyFlowOption(flow, { fold, todayIso })!)
/** A node as a reader sees it (testing/perceptual): its colour and any texture. */
const markOf = (node: NodeLike) => ({ color: node.itemStyle?.color ?? '', decal: (node.itemStyle as { decal?: unknown } | undefined)?.decal })
const colorOf = (series: SankeyLike, name: string) =>
  series.data?.find((n) => n.name === name)?.itemStyle?.color
const sumLinks = (series: SankeyLike, pick: (link: LinkLike) => boolean) =>
  Math.round((series.links ?? []).filter(pick).reduce((acc, l) => acc + (l.value ?? 0), 0) * 100) / 100

describe('moneyFlowOption — the four pinned columns', () => {
  it('emits sources, gross, the middle column and the spend fan in data order with pinned depths', () => {
    const option = moneyFlowOption(flowOut(), { fold: FOLD })
    expect(option).not.toBeNull()
    const series = sankeyOf(option!)
    // The shared mark spec rides every option (charts/sankey.ts owns the numbers).
    expect(series.type).toBe('sankey')
    expect(series.nodeWidth).toBe(12)
    expect(series.layoutIterations).toBe(0)
    expect(series.data?.map((n) => [n.name, n.depth])).toEqual([
      ['Salary & bonus', 0],
      ['RSU vests', 0],
      ['ESPP', 0],
      ['Investment income', 0],
      ['Other income', 0],
      ['Gross income', 1],
      ['Taxes', 2],
      ['Pre-tax savings', 2],
      ['Retained equity & other', 2],
      ['Take-home cash', 2],
      // The Spending page's fold, in ITS order and colours — not this year's own ranking.
      ['Rent', 3],
      ['Food', 3],
      ['Travel', 3],
      ['Utilities', 3],
      ['Insurance', 3],
      ['Other', 3],
      ['Saved', 3],
    ])
  })

  it('wears the entity registry: income hues, the tax hue, kept greens, structural grey (spec §C2)', () => {
    const series = draw(flowOut())
    expect(series.data?.map((n) => n.itemStyle?.color)).toEqual([
      ENTITY.salary,
      ENTITY.rsu,
      ENTITY.espp,
      ENTITY.investmentIncome,
      ENTITY.otherIncome, // the balancing remainder of income: the Other grey
      ENTITY.structural, // Gross restates money in transit
      ENTITY.tax,
      ENTITY.preTaxSavings,
      ENTITY.structural, // Retained equity is the RESIDUAL, not an entity — grey (was PALETTE[6])
      ENTITY.structural, // Take-home: money still in transit toward the fan
      ...CATEGORY_HUES,
      OTHER_SERIES_COLOR,
      POSITIVE, // Saved: kept money is green
    ])
    // The two collisions the audit found inside this one chart are gone: no category shares
    // the pre-tax green or the residual's hue.
    expect(colorOf(series, 'Pre-tax savings')).toBe(PALETTE[5])
    expect(CATEGORY_HUES).not.toContain(PALETTE[5])
  })

  it('never lets two entities share a colour within a column or across linked columns', () => {
    const series = draw(
      flowOut({
        sources: {
          salary_and_bonus: '220000.00',
          rsu_vests: '80000.00',
          espp: '4000.00',
          investment_income: '2500.00',
          other_income: '1000.00',
          salary_people: [
            { name: 'Me', amount: '132000.00' },
            { name: 'Sam', amount: '88000.00' },
          ],
        },
        category_totals: [...TOTALS, { category_id: 10, name: 'Taxes', kind: 'tax', amount: '500.00' }],
        total_spend: '44500.00',
        saved: '75500.00',
      }),
      { ids: [10, 1, 2, 3, 4, 5], colors: new Map([[10, ENTITY.tax], ...[1, 2, 3, 4, 5].map((id, i) => [id, CATEGORY_HUES[i]] as [number, string])]) },
    )
    const column = (depth: number) =>
      (series.data ?? []).filter((n) => n.depth === depth).map((n) => n.itemStyle?.color ?? '')
    // The greys are sanctioned repeats: the structural grey (gross, take-home, residual,
    // estimates) and the Other grey (folds and the balancing income remainder).
    const hues = (colors: string[]) => colors.filter((c) => c !== MUTED && c !== OTHER_SERIES_COLOR)
    for (const depth of [0, 1, 2, 3]) {
      const own = hues(column(depth))
      expect(new Set(own).size, `column ${depth}`).toBe(own.length)
    }
    // Linked neighbours: the only shared hue between the middle column and the fan is the
    // ONE tax hue (spec §C2.3 — the liability node and the tax-kind category are one entity
    // family); everything else is disjoint.
    const middle = new Set(hues(column(2)))
    const shared = hues(column(3)).filter((c) => middle.has(c))
    expect(shared).toEqual([ENTITY.tax])
    expect(colorOf(series, 'Taxes (spending)')).toBe(ENTITY.tax)
    // The documented exemption (charts/entities.ts): the income column and the fan are never
    // adjacent and never linked, and eleven identities do not fit eight validated hues.
    expect(column(0)).toContain(CATEGORY_HUES[0])
    // Perceptually (2026-09-23 review): hex identity passes two different hexes that read as
    // one. Neighbours in a column clear the normal-vision floor in BOTH themes; the sanctioned
    // repeats stay exempt (the greys, the per-earner salary tints).
    const greys = new Set([MUTED, OTHER_SERIES_COLOR])
    const tints = SALARY_TINTS as readonly string[]
    for (const depth of [0, 1, 2, 3]) {
      const nodes = (series.data ?? []).filter((n) => n.depth === depth)
      for (let i = 0; i + 1 < nodes.length; i += 1) {
        const [a, b] = [nodes[i], nodes[i + 1]]
        const [ca, cb] = [a.itemStyle?.color ?? '', b.itemStyle?.color ?? '']
        if ((greys.has(ca) && greys.has(cb)) || (tints.includes(ca) && tints.includes(cb))) continue
        expect(distinguishable(markOf(a), markOf(b)), `${a.name} / ${b.name}`).toBe(true)
      }
    }
  })

  // 2026-09-23 review: the deficit red is 2.5 (light) / 4.4 (dark) from the tax hue and under
  // the floor from PALETTE[1] and [4] too, and a deficit year draws them all at once. The
  // texture is what keeps Drawdown from reading as Taxes.
  it('keeps Drawdown apart from every other node: textured where its colour alone is under the floor', () => {
    const series = draw(
      flowOut({
        take_home_cash: '22000.00',
        take_home_matched: '22000.00',
        retained_equity: '191183.95',
        category_totals: [...TOTALS, { category_id: 10, name: 'Taxes', kind: 'tax', amount: '500.00' }],
        total_spend: '44500.00',
        saved: '-22500.00',
      }),
      { ids: [10, 1, 2, 3, 4, 5], colors: new Map([[10, ENTITY.tax], ...[1, 2, 3, 4, 5].map((id, i) => [id, CATEGORY_HUES[i]] as [number, string])]) },
    )
    const tax = deltaEBothThemes(ENTITY.tax, ENTITY.deficit)
    expect(Math.min(tax.dark, tax.light)).toBeLessThan(NORMAL_VISION_FLOOR) // colour alone fails
    const drawdown = series.data!.find((n) => n.name === 'Drawdown')!
    for (const node of series.data ?? []) {
      if (node === drawdown) continue
      expect(distinguishable(markOf(drawdown), markOf(node)), node.name).toBe(true)
    }
  })

  it('keeps each category on its fold colour whatever this year ranks it (stability)', () => {
    // Food is the all-time leader in this fold; Rent leads THIS year. Food still wears the
    // first hue and leads the fan — the year's own ranking never recolours anything.
    const fold: CategoryFold = { ids: [2, 1], colors: new Map([[2, CATEGORY_HUES[0]], [1, CATEGORY_HUES[1]]]) }
    const series = draw(flowOut(), fold)
    const fan = (series.data ?? []).filter((n) => n.depth === 3).map((n) => [n.name, n.itemStyle?.color])
    expect(fan.slice(0, 3)).toEqual([
      ['Food', CATEGORY_HUES[0]],
      ['Rent', CATEGORY_HUES[1]],
      ['Other', OTHER_SERIES_COLOR],
    ])
    // Everything outside the fold lands in Other, at its server figures.
    expect(series.data?.find((n) => n.name === 'Other')?.value).toBe(14000)
  })

  // Pinned BEFORE the explain copy landed (2026-12-09 dialog surfaces spec §5.1, §7): the whole
  // drawing — the marks and every node's figure, column and colour (the links are pinned whole just
  // below) — so the copy fields that ride beside them can never move a pixel.
  it('draws exactly this series: the marks and every node', () => {
    const series = draw(flowOut())
    expect({ ...series, links: undefined }).toEqual({
      ...SANKEY_MARKS,
      data: [
        { name: 'Salary & bonus', value: 220000, depth: 0, itemStyle: { color: ENTITY.salary } },
        { name: 'RSU vests', value: 80000, depth: 0, itemStyle: { color: ENTITY.rsu } },
        { name: 'ESPP', value: 4000, depth: 0, itemStyle: { color: ENTITY.espp } },
        { name: 'Investment income', value: 2500, depth: 0, itemStyle: { color: ENTITY.investmentIncome } },
        { name: 'Other income', value: 1000, depth: 0, itemStyle: { color: ENTITY.otherIncome } },
        { name: 'Gross income', value: 307500, depth: 1, itemStyle: { color: ENTITY.structural } },
        { name: 'Taxes', value: 67016.05, depth: 2, itemStyle: { color: ENTITY.tax } },
        { name: 'Pre-tax savings', value: 27300, depth: 2, itemStyle: { color: ENTITY.preTaxSavings } },
        { name: 'Retained equity & other', value: 93183.95, depth: 2, itemStyle: { color: ENTITY.structural } },
        { name: 'Take-home cash', value: 120000, depth: 2, itemStyle: { color: ENTITY.structural } },
        { name: 'Rent', value: 24000, depth: 3, itemStyle: { color: CATEGORY_HUES[0] } },
        { name: 'Food', value: 6000, depth: 3, itemStyle: { color: CATEGORY_HUES[1] } },
        { name: 'Travel', value: 4200, depth: 3, itemStyle: { color: CATEGORY_HUES[2] } },
        { name: 'Utilities', value: 3000, depth: 3, itemStyle: { color: CATEGORY_HUES[3] } },
        { name: 'Insurance', value: 2400, depth: 3, itemStyle: { color: CATEGORY_HUES[4] } },
        { name: 'Other', value: 4400, depth: 3, itemStyle: { color: ENTITY.other } },
        { name: 'Saved', value: 76000, depth: 3, itemStyle: { color: ENTITY.saved } },
      ],
    })
  })

  it('carries every link at its server figure and conserves the take-home fan', () => {
    const series = draw(flowOut())
    expect(series.links).toEqual([
      { source: 'Salary & bonus', target: 'Gross income', value: 220000 },
      { source: 'RSU vests', target: 'Gross income', value: 80000 },
      { source: 'ESPP', target: 'Gross income', value: 4000 },
      { source: 'Investment income', target: 'Gross income', value: 2500 },
      { source: 'Other income', target: 'Gross income', value: 1000 },
      { source: 'Gross income', target: 'Taxes', value: 67016.05 },
      { source: 'Gross income', target: 'Pre-tax savings', value: 27300 },
      { source: 'Gross income', target: 'Retained equity & other', value: 93183.95 },
      { source: 'Gross income', target: 'Take-home cash', value: 120000 },
      { source: 'Take-home cash', target: 'Rent', value: 24000 },
      { source: 'Take-home cash', target: 'Food', value: 6000 },
      { source: 'Take-home cash', target: 'Travel', value: 4200 },
      { source: 'Take-home cash', target: 'Utilities', value: 3000 },
      { source: 'Take-home cash', target: 'Insurance', value: 2400 },
      { source: 'Take-home cash', target: 'Other', value: 4400 },
      { source: 'Take-home cash', target: 'Saved', value: 76000 },
    ])
  })

  it('omits a zero source without reshuffling its neighbours', () => {
    // espp zeroed, the freed 4000 moved into other_income — conservation intact.
    const series = draw(
      flowOut({
        sources: {
          salary_and_bonus: '220000.00',
          rsu_vests: '80000.00',
          espp: '0.00',
          investment_income: '2500.00',
          other_income: '5000.00',
          salary_people: [],
        },
      }),
    )
    expect(series.data?.map((n) => n.name)).not.toContain('ESPP')
    expect(colorOf(series, 'RSU vests')).toBe(ENTITY.rsu) // fixed per ENTITY, not per index
    expect(colorOf(series, 'Investment income')).toBe(ENTITY.investmentIncome)
  })

  it('draws a deficit as a red Drawdown source splitting each category pro-rata', () => {
    const series = draw(
      flowOut({ take_home_cash: '22000.00', take_home_matched: '22000.00', retained_equity: '191183.95', saved: '-22000.00' }),
    )
    const drawdown = series.data?.find((n) => n.name === 'Drawdown')
    expect(drawdown).toEqual({ name: 'Drawdown', value: 22000, depth: 2, itemStyle: { color: NEGATIVE, decal: DEFICIT_DECAL } })
    expect(series.data?.map((n) => n.name)).not.toContain('Saved')
    // 22000 take-home over 44000 spend: exactly half of every category from each source.
    expect(series.links).toContainEqual({ source: 'Take-home cash', target: 'Rent', value: 12000 })
    expect(series.links).toContainEqual({ source: 'Drawdown', target: 'Rent', value: 12000 })
    expect(series.links).toContainEqual({ source: 'Take-home cash', target: 'Other', value: 2200 })
    expect(series.links).toContainEqual({ source: 'Drawdown', target: 'Other', value: 2200 })
  })

  it('refuses a non-renderable payload and backstops a negative figure', () => {
    expect(moneyFlowOption(flowOut({ renderable: false, reason: 'nope' }))).toBeNull()
    // The server refuses negatives itself; a payload that slipped through must not draw.
    expect(moneyFlowOption(flowOut({ retained_equity: '-0.01' }))).toBeNull()
    expect(moneyFlowOption(flowOut({ take_home_unmatched: '-1.00' }))).toBeNull()
    expect(moneyFlowOption(flowOut({ refunds: '-1.00' }))).toBeNull()
    // Matched take-home that cannot fund what it says was saved is a torn payload.
    expect(moneyFlowOption(flowOut({ take_home_matched: '1000.00', saved: '76000.00' }))).toBeNull()
  })

  it('renames colliding categories — a duplicate node name is a CRASH, not a merge', () => {
    // echarts sankey keys nodes on NAME. A user category spelling one of the chart's own
    // nodes is not a benign merge: echarts 6 drops the duplicate node ("Graph nodes have
    // duplicate name or id") and then crashes wiring its links (TypeError: Cannot set
    // properties of undefined (setting 'dataIndex')) inside setOption, where the route
    // boundary blanks the WHOLE Overview — the 2026-08-25 prod incident, triggered by the
    // user's real 'Taxes' spending category. Upstream names ('Gross income', a source
    // label) would additionally close a cycle. Both die at the source: colliding
    // categories wear a visible ' (spending)' suffix and everything still draws.
    const totals: MoneyFlowCategoryTotal[] = [
      { category_id: 1, name: 'Taxes', kind: 'tax', amount: '24000.00' },
      { category_id: 2, name: 'Gross income', kind: 'living', amount: '6000.00' },
      { category_id: 3, name: 'RSU vests', kind: 'living', amount: '4200.00' },
    ]
    const option = moneyFlowOption(
      flowOut({ category_totals: totals, total_spend: '34200.00', saved: '85800.00' }),
      { fold: null },
    )
    expect(option).not.toBeNull()
    const series = sankeyOf(option!)
    const names = (series.data ?? []).map((n) => n.name)
    expect(new Set(names).size).toBe(names.length) // the invariant that keeps echarts alive
    expect(names.filter((name) => name === 'Taxes')).toHaveLength(1) // the structural node
    expect(names).toContain('Taxes (spending)')
    expect(names).toContain('Gross income (spending)')
    expect(names).toContain('RSU vests (spending)')
    expect(series.links).toContainEqual({ source: 'Take-home cash', target: 'Taxes (spending)', value: 24000 })
    // The jurisdiction tooltip stays pinned to the STRUCTURAL Taxes node alone.
    const format = tooltipOf(option!)
    expect(format({ dataType: 'node', name: 'Taxes' })).toContain('Federal')
    expect(format({ dataType: 'node', name: 'Taxes (spending)' })).not.toContain('Federal')
  })

  it('keeps a real category named Other distinct from the fold node', () => {
    const totals: MoneyFlowCategoryTotal[] = [
      { category_id: 1, name: 'Other', kind: 'living', amount: '24000.00' },
      { category_id: 2, name: 'Tiny', kind: 'living', amount: '1000.00' },
    ]
    const fold: CategoryFold = { ids: [1], colors: new Map([[1, CATEGORY_HUES[0]]]) }
    const option = moneyFlowOption(flowOut({ category_totals: totals, total_spend: '25000.00', saved: '95000.00' }), { fold })
    const names = (sankeyOf(option!).data ?? []).map((n) => n.name)
    expect(new Set(names).size).toBe(names.length)
    // Emission order claims first: the REAL category keeps its name, the fold renames.
    expect(names).toContain('Other')
    expect(names).toContain('Other (spending)')
  })

  it('lists the seven jurisdictions on the Taxes node and delegates everything else', () => {
    const format = tooltipOf(moneyFlowOption(flowOut(), { fold: FOLD })!)
    const taxes = format({ dataType: 'node', name: 'Taxes' })
    expect(taxes).toContain('<strong>$67,016.05</strong>')
    expect(taxes).toContain('Federal $26,520.00')
    expect(taxes).toContain('State $14,225.00')
    expect(taxes).toContain('Medicare $4,345.65')
    expect(taxes).toContain('Social Security $18,581.40')
    expect(taxes).toContain('Disability $3,344.00')
    expect(taxes).toContain('Capital gains $0.00')
    // The NIIT split (2026-08-31): without its own line the enumeration under-sums the
    // total it sits beneath on every year the surcharge applies.
    expect(taxes).toContain('NIIT $123.45')
    // Every other node/edge reads the shared factory's server-figure echo.
    expect(format({ dataType: 'node', name: 'Rent' })).toContain('$24,000.00')
    expect(format({ dataType: 'edge', data: { source: 'Take-home cash', target: 'Saved' } })).toContain('$76,000.00')
  })

  it('stays silent about NIIT on a payload that predates the field', () => {
    // Stored/older payloads carry six keys. An absent value must not draw "NIIT $NaN" or
    // an empty row — the line is simply not there.
    const format = tooltipOf(
      moneyFlowOption(
        flowOut({
          taxes: {
            total: '66892.60',
            federal: '26520.00',
            state: '14225.00',
            medicare: '4345.65',
            social_security: '18581.40',
            disability: '3344.00',
            capital_gains: '0.00',
          },
        }),
        { fold: FOLD },
      )!,
    )
    const taxes = format({ dataType: 'node', name: 'Taxes' })
    expect(taxes).toContain('Capital gains $0.00')
    expect(taxes).not.toContain('NIIT')
  })

  it('splits the salary node per earner, sharing the salary hue family', () => {
    const series = draw(
      flowOut({
        sources: {
          salary_and_bonus: '220000.00',
          rsu_vests: '80000.00',
          espp: '4000.00',
          investment_income: '2500.00',
          other_income: '1000.00',
          salary_people: [
            { name: 'Me', amount: '132000.00' },
            { name: 'Sam', amount: '88000.00' },
          ],
        },
      }),
    )
    const names = series.data?.map((n) => n.name)
    expect(names?.slice(0, 6)).toEqual(['Salary — Me', 'Salary — Sam', 'RSU vests', 'ESPP', 'Investment income', 'Other income'])
    expect(names).not.toContain('Salary & bonus')
    // The primary keeps the salary hue; the partner takes a lightness step of the theme's
    // validated blue ramp (index 6 of which IS PALETTE[0]).
    expect(colorOf(series, 'Salary — Me')).toBe(SALARY_TINTS[0])
    expect(colorOf(series, 'Salary — Sam')).toBe(SEQUENTIAL_BLUE[9])
    // The neighbours keep their fixed ENTITY colours — a split never reshuffles hues.
    expect(colorOf(series, 'RSU vests')).toBe(ENTITY.rsu)
    expect(colorOf(series, 'Other income')).toBe(ENTITY.otherIncome)
    expect(series.links?.slice(0, 2)).toEqual([
      { source: 'Salary — Me', target: 'Gross income', value: 132000 },
      { source: 'Salary — Sam', target: 'Gross income', value: 88000 },
    ])
  })

  it('claims the split node names so a same-named category cannot duplicate one', () => {
    // The 2026-08-25 Overview crash, one door further in: echarts keys nodes on NAME, and
    // a spending category spelled exactly like a salary node would drop it and then throw
    // inside setOption.
    const series = draw(
      flowOut({
        sources: {
          salary_and_bonus: '220000.00',
          rsu_vests: '80000.00',
          espp: '4000.00',
          investment_income: '2500.00',
          other_income: '1000.00',
          salary_people: [
            { name: 'Me', amount: '132000.00' },
            { name: 'Sam', amount: '88000.00' },
          ],
        },
        category_totals: [
          { category_id: 1, name: 'Salary — Sam', kind: 'living', amount: '24000.00' },
          { category_id: 2, name: 'Food', kind: 'living', amount: '6000.00' },
        ],
        total_spend: '30000.00',
        saved: '90000.00',
      }),
    )
    const names = series.data?.map((n) => n.name) ?? []
    expect(names).toContain('Salary — Sam')
    expect(names).toContain('Salary — Sam (spending)')
    expect(new Set(names).size).toBe(names.length)
  })

  it('draws ONE salary node when the split is empty', () => {
    const series = draw(flowOut())
    expect(series.data?.[0]).toMatchObject({ name: 'Salary & bonus', value: 220000, depth: 0, itemStyle: { color: PALETTE[0] } })
  })
})

// 2026-09-23 spec §C1: the fan and Saved cover the MATCHED months only.
describe('moneyFlowOption — one window on the right', () => {
  // Production's 2026 shape: take-home and spending entered Jan–Aug, September's rent-only
  // spending waiting for its take-home, the Sep–Dec take-home estimated.
  const partial = () =>
    flowOut({
      take_home_cash: '52000.00',
      take_home_matched: '52000.00',
      take_home_pending: '26000.00',
      take_home_months_entered: 8,
      retained_equity: '135183.95',
      matched_months: YEAR.slice(0, 8),
      take_home_pending_months: YEAR.slice(8),
      spending_unmatched_months: ['2026-09-01'],
      spending_unmatched_total: '2072.23',
      category_totals: [
        { category_id: 1, name: 'Rent', kind: 'living', amount: '16000.00' },
        { category_id: 10, name: 'Taxes', kind: 'tax', amount: '800.00' },
      ],
      total_spend: '16800.00',
      saved: '35200.00',
    })

  it('saves exactly the payload figure — the YTD card’s — and conserves take-home to the cent', () => {
    const series = draw(partial())
    expect(series.data?.find((n) => n.name === 'Saved')?.value).toBe(35200)
    const out = sumLinks(series, (l) => l.source === 'Take-home cash')
    expect(out).toBe(52000)
  })

  it('names the estimate by its months: not yet earned, and before tracking', () => {
    const series = draw(partial())
    const estimate = series.data?.find((n) => n.name?.startsWith('Est. take-home'))
    expect(estimate?.name).toBe('Est. take-home, Sep–Dec')
    expect(estimate?.value).toBe(26000)
    expect(estimate?.itemStyle).toEqual({ color: MUTED, borderColor: MUTED, borderWidth: 1, borderType: 'dashed' })
    // Straight off gross, and nothing flows OUT of it: an estimate is never "spent".
    expect(series.links?.filter((l) => l.target === estimate?.name)).toEqual([
      { source: 'Gross income', target: 'Est. take-home, Sep–Dec', value: 26000 },
    ])
    expect(series.links?.filter((l) => l.source === estimate?.name)).toEqual([])
    const first = draw(
      flowOut({
        year: 2023,
        take_home_cash: '30886.02',
        take_home_matched: '30886.02',
        take_home_pending: '43240.43',
        take_home_months_entered: 5,
        retained_equity: '139057.50',
        take_home_pending_months: ['2023-01-01', '2023-02-01', '2023-03-01', '2023-04-01', '2023-05-01', '2023-06-01', '2023-07-01'],
        matched_months: ['2023-08-01', '2023-09-01', '2023-10-01', '2023-11-01', '2023-12-01'],
        saved: '-13113.98',
      }),
    )
    expect(first.data?.some((n) => n.name === 'Est. take-home, Jan–Jul (before tracking)')).toBe(true)
  })

  it('explains the estimate in its tooltip: how it was computed and why the months are missing', () => {
    const option = moneyFlowOption(partial(), { fold: FOLD, todayIso: '2026-09-23' })!
    const text = tooltipOf(option)({ dataType: 'node', name: 'Est. take-home, Sep–Dec' })
    expect(text).toContain('$26,000.00')
    expect(text).toContain('the average take-home of the 8 entered months × 4')
    expect(text).toContain('Sep is still in progress')
    expect(text).toContain('Oct–Dec are not earned yet')
  })

  it('sends pay-without-spending to a named terminal instead of Saved', () => {
    const series = draw(
      flowOut({
        take_home_cash: '15100.00',
        take_home_matched: '5000.00',
        take_home_unmatched: '10100.00',
        take_home_unmatched_months: ['2026-02-01', '2026-03-01'],
        matched_months: ['2026-01-01'],
        category_totals: [{ category_id: 1, name: 'Rent', kind: 'living', amount: '2000.00' }],
        total_spend: '2000.00',
        saved: '3000.00',
      }),
    )
    const terminal = series.data?.find((n) => n.name === 'Take-home, spending not entered (Feb–Mar)')
    expect(terminal).toEqual({
      name: 'Take-home, spending not entered (Feb–Mar)',
      value: 10100,
      depth: 3,
      itemStyle: { color: MUTED },
    })
    expect(series.data?.find((n) => n.name === 'Saved')?.value).toBe(3000)
    expect(sumLinks(series, (l) => l.source === 'Take-home cash')).toBe(15100)
  })

  // Review nit (duplicate-name crash class): the terminal's name is claimed BEFORE the
  // categories, so a category spelled exactly like it wears the suffix instead of taking the
  // name and leaving two nodes called the same (echarts drops one, then crashes wiring links).
  it('claims the terminal name before the categories, so a same-named category wears the suffix', () => {
    const terminal = 'Take-home, spending not entered (Feb–Mar)'
    const series = draw(
      flowOut({
        take_home_cash: '15100.00',
        take_home_matched: '5000.00',
        take_home_unmatched: '10100.00',
        take_home_unmatched_months: ['2026-02-01', '2026-03-01'],
        matched_months: ['2026-01-01'],
        category_totals: [{ category_id: 1, name: terminal, kind: 'living', amount: '2000.00' }],
        total_spend: '2000.00',
        saved: '3000.00',
      }),
    )
    const names = (series.data ?? []).map((n) => n.name)
    expect(new Set(names).size).toBe(names.length)
    expect(series.data?.find((n) => n.name === terminal)).toMatchObject({ value: 10100, itemStyle: { color: MUTED } })
    expect(series.data?.find((n) => n.name === `${terminal} (spending)`)?.value).toBe(2000)
  })

  it('draws refunds as an explicit inflow so the fan conserves with Saved netted', () => {
    const series = draw(
      flowOut({
        take_home_cash: '52000.00',
        take_home_matched: '52000.00',
        refunds: '300.00',
        category_totals: [
          { category_id: 1, name: 'Rent', kind: 'living', amount: '16000.00' },
          { category_id: 9, name: 'Returns', kind: 'living', amount: '-300.00' },
        ],
        total_spend: '16000.00',
        saved: '36300.00',
      }),
    )
    expect(colorOf(series, 'Refunds & credits')).toBe(MUTED)
    expect(series.links).toContainEqual({ source: 'Refunds & credits', target: 'Rent', value: 300 })
    expect(series.links).toContainEqual({ source: 'Take-home cash', target: 'Rent', value: 15700 })
    // A net-refund category draws no node — its money is the inflow.
    expect(series.data?.some((n) => n.name === 'Returns')).toBe(false)
    expect(sumLinks(series, (l) => l.source === 'Take-home cash')).toBe(52000)
  })

  it('splits a deficit with refunds across all three sources, each category to the cent', () => {
    const series = draw(
      flowOut({
        take_home_cash: '10000.00',
        take_home_matched: '10000.00',
        retained_equity: '203183.95',
        refunds: '300.00',
        category_totals: [
          { category_id: 1, name: 'Rent', kind: 'living', amount: '16000.00' },
          { category_id: 9, name: 'Returns', kind: 'living', amount: '-300.00' },
        ],
        total_spend: '16000.00',
        saved: '-5700.00',
      }),
    )
    expect(series.links?.filter((l) => l.target === 'Rent')).toEqual([
      { source: 'Take-home cash', target: 'Rent', value: 10000 },
      { source: 'Refunds & credits', target: 'Rent', value: 300 },
      { source: 'Drawdown', target: 'Rent', value: 5700 },
    ])
  })

  // Review nit: slices rounded one by one can leave a source node a cent away from the sum of
  // its links. Non-divisible figures: 7 cents of refunds and $100.00 of drawdown across three
  // near-equal categories must still leave every node equal to its links, on both sides.
  it('splits the sources in whole cents so every node equals the sum of its links, both sides', () => {
    const series = draw(
      flowOut({
        take_home_cash: '199.94',
        take_home_matched: '199.94',
        retained_equity: '93183.95',
        refunds: '0.07',
        category_totals: [
          { category_id: 1, name: 'Rent', kind: 'living', amount: '100.00' },
          { category_id: 2, name: 'Food', kind: 'living', amount: '100.00' },
          { category_id: 3, name: 'Travel', kind: 'living', amount: '100.01' },
          { category_id: 9, name: 'Returns', kind: 'living', amount: '-0.07' },
        ],
        total_spend: '300.01',
        saved: '-100.00',
      }),
    )
    const cents = (value: number | undefined) => Math.round((value ?? 0) * 100)
    const node = (name: string) => cents(series.data?.find((n) => n.name === name)?.value)
    const out = (name: string) => (series.links ?? []).filter((l) => l.source === name).reduce((acc, l) => acc + cents(l.value), 0)
    const into = (name: string) => (series.links ?? []).filter((l) => l.target === name).reduce((acc, l) => acc + cents(l.value), 0)
    expect(out('Refunds & credits')).toBe(node('Refunds & credits'))
    expect(out('Drawdown')).toBe(node('Drawdown'))
    for (const category of ['Rent', 'Food', 'Travel']) expect(into(category), category).toBe(node(category))
    // Take-home also feeds nothing else in a deficit window, so its fan is exactly its value.
    expect(out('Take-home cash')).toBe(node('Take-home cash'))
    // Every link is a whole number of cents.
    for (const link of series.links ?? []) expect(Number.isInteger(Math.round((link.value ?? 0) * 1e6) / 1e4)).toBe(true)
  })

  it('folds by the payload’s own ranking when no Spending fold is at hand', () => {
    // A tax-kind category still takes the tax hue and leads; the others take the chain.
    const series = draw(partial(), null)
    expect((series.data ?? []).filter((n) => n.depth === 3).map((n) => [n.name, n.itemStyle?.color])).toEqual([
      ['Taxes (spending)', ENTITY.tax],
      ['Rent', CATEGORY_HUES[0]],
      ['Saved', POSITIVE],
    ])
  })

  it('still draws a payload from before the window (no category totals)', () => {
    const legacy = flowOut({
      category_totals: undefined,
      take_home_matched: undefined,
      refunds: undefined,
      categories: [
        { name: 'Rent', amount: '24000.00' },
        { name: 'Food', amount: '6000.00' },
      ],
      other_spend: '14000.00',
    })
    const series = draw(legacy, null)
    expect((series.data ?? []).filter((n) => n.depth === 3).map((n) => [n.name, n.value])).toEqual([
      ['Rent', 24000],
      ['Food', 6000],
      ['Other', 14000],
      ['Saved', 76000],
    ])
    expect(sumLinks(series, (l) => l.source === 'Take-home cash')).toBe(120000)
    // Code review 4: the page hands the Spending fold whenever the matrix has loaded, and its
    // ids cannot name a payload that carries no category ids — so a pre-window payload folds by
    // its own ranking even then, instead of pouring every category into Other.
    const withFold = draw(legacy, FOLD)
    expect((withFold.data ?? []).filter((n) => n.depth === 3).map((n) => [n.name, n.value, n.itemStyle?.color])).toEqual([
      ['Rent', 24000, CATEGORY_HUES[0]],
      ['Food', 6000, CATEGORY_HUES[1]],
      ['Other', 14000, ENTITY.other],
      ['Saved', 76000, POSITIVE],
    ])
  })
})

// The tooltip's output for every node it explains, captured from the builder BEFORE its words moved
// onto the nodes (2026-12-09 dialog surfaces spec §3.5, §5.1): the tooltip and the explain dialog now
// read one copy, and these strings prove the tooltip still says exactly what it said, byte for byte.
describe('moneyFlowOption — the tooltip text it always printed', () => {
  const at = (flow: MoneyFlowOut, todayIso: string | null = '2026-09-23') => {
    const format = tooltipOf(moneyFlowOption(flow, { fold: null, todayIso })!)
    return (name: string) => format({ dataType: 'node', name })
  }
  // Jan–Aug entered and matched; Sep–Dec estimated (September in progress on 2026-09-23).
  const partialYear = () =>
    flowOut({
      take_home_cash: '52000.00',
      take_home_matched: '52000.00',
      take_home_pending: '26000.00',
      take_home_months_entered: 8,
      retained_equity: '135183.95',
      matched_months: YEAR.slice(0, 8),
      take_home_pending_months: YEAR.slice(8),
      category_totals: [{ category_id: 1, name: 'Rent', kind: 'living', amount: '16000.00' }],
      total_spend: '16000.00',
      saved: '36000.00',
    })

  it('Taxes: the total, then one line per jurisdiction — NIIT only when the payload carries it', () => {
    expect(at(flowOut())('Taxes')).toBe(
      '<strong>$67,016.05</strong><br/>Taxes<br/>Federal $26,520.00<br/>State $14,225.00<br/>Medicare $4,345.65<br/>' +
        'Social Security $18,581.40<br/>Disability $3,344.00<br/>Capital gains $0.00<br/>NIIT $123.45',
    )
    const sixKeys = flowOut({
      taxes: {
        total: '66892.60',
        federal: '26520.00',
        state: '14225.00',
        medicare: '4345.65',
        social_security: '18581.40',
        disability: '3344.00',
        capital_gains: '0.00',
      },
    })
    expect(at(sixKeys)('Taxes')).toBe(
      '<strong>$66,892.60</strong><br/>Taxes<br/>Federal $26,520.00<br/>State $14,225.00<br/>Medicare $4,345.65<br/>' +
        'Social Security $18,581.40<br/>Disability $3,344.00<br/>Capital gains $0.00',
    )
  })

  it('the estimate: how it was computed, why the months are missing, and what replaces it', () => {
    expect(at(partialYear())('Est. take-home, Sep–Dec')).toBe(
      '<strong>$26,000.00</strong><br/>Est. take-home, Sep–Dec<br/>Estimated: the average take-home of the 8 entered ' +
        'months × 4. Sep is still in progress; Oct–Dec are not earned yet. Entering them replaces the estimate.',
    )
    // No clock: nothing is called unearned.
    expect(at(partialYear(), null)('Est. take-home, Sep–Dec')).toBe(
      '<strong>$26,000.00</strong><br/>Est. take-home, Sep–Dec<br/>Estimated: the average take-home of the 8 entered ' +
        'months × 4. Sep–Dec have no take-home entered. Entering them replaces the estimate.',
    )
    // Months before the book began (a reason that carries a year).
    const before = flowOut({
      year: 2025,
      take_home_cash: '50000.00',
      take_home_matched: '50000.00',
      take_home_pending: '10000.00',
      take_home_months_entered: 10,
      retained_equity: '153183.95',
      matched_months: Array.from({ length: 10 }, (_, i) => `2025-${String(i + 3).padStart(2, '0')}-01`),
      take_home_pending_months: ['2025-01-01', '2025-02-01'],
      tracking_start: '2025-03-01',
      category_totals: [{ category_id: 1, name: 'Rent', kind: 'living', amount: '20000.00' }],
      total_spend: '20000.00',
      saved: '30000.00',
    })
    expect(at(before)('Est. take-home, Jan–Feb (before tracking)')).toBe(
      '<strong>$10,000.00</strong><br/>Est. take-home, Jan–Feb (before tracking)<br/>Estimated: the average take-home ' +
        'of the 10 entered months × 2. Jan–Feb predate tracking (it began Mar 2025). Entering them replaces the estimate.',
    )
    // A payload from before the month names: the count-named node, and no reasons.
    const legacy = { ...partialYear(), take_home_pending_months: undefined }
    expect(at(legacy)('Est. take-home (4 months)')).toBe(
      '<strong>$26,000.00</strong><br/>Est. take-home (4 months)<br/>Estimated: the average take-home of the 8 entered ' +
        'months × 4. Entering them replaces the estimate.',
    )
    // One month entered: the singular.
    const one = flowOut({
      take_home_cash: '6500.00',
      take_home_matched: '6500.00',
      take_home_pending: '71500.00',
      take_home_months_entered: 1,
      retained_equity: '135183.95',
      matched_months: ['2026-01-01'],
      take_home_pending_months: YEAR.slice(1),
      category_totals: [{ category_id: 1, name: 'Rent', kind: 'living', amount: '2000.00' }],
      total_spend: '2000.00',
      saved: '4500.00',
    })
    expect(at(one)('Est. take-home, Feb–Dec')).toBe(
      '<strong>$71,500.00</strong><br/>Est. take-home, Feb–Dec<br/>Estimated: the average take-home of the 1 entered ' +
        'month × 11. Feb–Aug have no take-home entered; Sep is still in progress; Oct–Dec are not earned yet. Entering ' +
        'them replaces the estimate.',
    )
  })

  it('the pay-without-spending terminal and the refunds say what they are', () => {
    const unmatched = flowOut({
      take_home_cash: '15100.00',
      take_home_matched: '5000.00',
      take_home_unmatched: '10100.00',
      take_home_unmatched_months: ['2026-02-01', '2026-03-01'],
      matched_months: ['2026-01-01'],
      retained_equity: '198083.95',
      category_totals: [{ category_id: 1, name: 'Rent', kind: 'living', amount: '2000.00' }],
      total_spend: '2000.00',
      saved: '3000.00',
    })
    expect(at(unmatched)('Take-home, spending not entered (Feb–Mar)')).toBe(
      '<strong>$10,100.00</strong><br/>Take-home, spending not entered (Feb–Mar)<br/>Take-home entered for months with ' +
        'no spending entered — it joins the spending fan once their spending is entered.',
    )
    const refunds = flowOut({
      take_home_cash: '52000.00',
      take_home_matched: '52000.00',
      refunds: '300.00',
      retained_equity: '161183.95',
      category_totals: [
        { category_id: 1, name: 'Rent', kind: 'living', amount: '16000.00' },
        { category_id: 9, name: 'Returns', kind: 'living', amount: '-300.00' },
      ],
      total_spend: '16000.00',
      saved: '36300.00',
    })
    // The node's name has always printed raw here (no entity for the ampersand) — byte for byte.
    expect(at(refunds)('Refunds & credits')).toBe(
      '<strong>$300.00</strong><br/>Refunds & credits<br/>Categories whose refunds outweighed their spending over ' +
        'these months — money that came back, so it helps fund the rest.',
    )
  })

  it('every other node and every edge: the figure and the name, nothing more', () => {
    const format = tooltipOf(moneyFlowOption(flowOut(), { fold: FOLD, todayIso: '2026-09-23' })!)
    expect(format({ dataType: 'node', name: 'Rent' })).toBe('<strong>$24,000.00</strong><br/>Rent')
    expect(format({ dataType: 'node', name: 'Gross income' })).toBe('<strong>$307,500.00</strong><br/>Gross income')
    expect(format({ dataType: 'edge', data: { source: 'Take-home cash', target: 'Saved' } })).toBe(
      '<strong>$76,000.00</strong><br/>Take-home cash → Saved',
    )
  })
})

// --- the explain copy (2026-12-09 dialog surfaces spec §5.1) ------------------------------
describe('moneyFlowOption — the explain copy', () => {
  interface CopyNode {
    name: string
    value: number
    depth?: number
    kind?: string
    description?: string
    notes?: string[]
    share?: { value: number; of: string }
  }
  interface CopyLink {
    source: string
    target: string
    value: number
    description?: string
  }
  /** The raw series — the copy included — as the explain dialog's adapter reads it. */
  const rawOf = (option: EChartsOption) =>
    (option as unknown as { series: { data: CopyNode[]; links: CopyLink[] }[] }).series[0]
  const optionOf = (flow: MoneyFlowOut, fold: CategoryFold | null = FOLD, todayIso: string | null = '2026-09-23') =>
    moneyFlowOption(flow, { fold, todayIso })!
  const wordsOf = (flow: MoneyFlowOut, fold: CategoryFold | null = FOLD, todayIso: string | null = '2026-09-23') =>
    rawOf(optionOf(flow, fold, todayIso)).data.map(({ name, kind, description, notes }) => ({ name, kind, description, notes }))
  const wordsFor = (flow: MoneyFlowOut, name: string, fold: CategoryFold | null = FOLD, todayIso: string | null = '2026-09-23') =>
    wordsOf(flow, fold, todayIso).find((node) => node.name === name)

  const MATCHED = 'the months with both take-home and spending entered'
  const PENDING =
    "Take-home for the year's months without it entered: an estimate, drawn dashed because it was computed rather than " +
    'entered. Entering their take-home on Monthly update → Spending replaces it.'
  const REFUNDS =
    'Categories whose refunds outweighed their spending over these months — money that came back, so it helps fund the rest.'
  const DRAWDOWN = `Covers the overspend: what ${MATCHED} spent beyond their take-home and refunds. Each category draws on it in proportion to its size.`
  const UNMATCHED = 'Take-home entered for months with no spending entered — it joins the spending fan once their spending is entered.'
  const category = (name: string) => `What went to ${name} over ${MATCHED}, as entered on Monthly update → Spending.`
  // Other adds only the categories with spending; a net refund flows in as Refunds & credits.
  const OTHER =
    `Every living or tax category without a node of its own, added together over ${MATCHED} — ` +
    'except one whose refunds outweighed its spending, which flows in as Refunds & credits.'

  // Every branch the builder draws, on the shapes the tests above already pin.
  const split = () =>
    flowOut({
      sources: {
        salary_and_bonus: '220000.00',
        rsu_vests: '80000.00',
        espp: '4000.00',
        investment_income: '2500.00',
        other_income: '1000.00',
        salary_people: [
          { name: 'Me', amount: '132000.00' },
          { name: 'Sam', amount: '88000.00' },
        ],
      },
    })
  const partial = () =>
    flowOut({
      take_home_cash: '52000.00',
      take_home_matched: '52000.00',
      take_home_pending: '26000.00',
      take_home_months_entered: 8,
      retained_equity: '135183.95',
      matched_months: YEAR.slice(0, 8),
      take_home_pending_months: YEAR.slice(8),
      category_totals: [{ category_id: 1, name: 'Rent', kind: 'living', amount: '16000.00' }],
      total_spend: '16000.00',
      saved: '36000.00',
    })
  const beforeTracking = () =>
    flowOut({
      year: 2025,
      take_home_cash: '50000.00',
      take_home_matched: '50000.00',
      take_home_pending: '10000.00',
      take_home_months_entered: 10,
      retained_equity: '153183.95',
      matched_months: Array.from({ length: 10 }, (_, i) => `2025-${String(i + 3).padStart(2, '0')}-01`),
      take_home_pending_months: ['2025-01-01', '2025-02-01'],
      tracking_start: '2025-03-01',
      category_totals: [{ category_id: 1, name: 'Rent', kind: 'living', amount: '20000.00' }],
      total_spend: '20000.00',
      saved: '30000.00',
    })
  const unmatched = () =>
    flowOut({
      take_home_cash: '15100.00',
      take_home_matched: '5000.00',
      take_home_unmatched: '10100.00',
      take_home_unmatched_months: ['2026-02-01', '2026-03-01'],
      matched_months: ['2026-01-01'],
      retained_equity: '198083.95',
      category_totals: [{ category_id: 1, name: 'Rent', kind: 'living', amount: '2000.00' }],
      total_spend: '2000.00',
      saved: '3000.00',
    })
  const refunds = () =>
    flowOut({
      take_home_cash: '52000.00',
      take_home_matched: '52000.00',
      refunds: '300.00',
      retained_equity: '161183.95',
      category_totals: [
        { category_id: 1, name: 'Rent', kind: 'living', amount: '16000.00' },
        { category_id: 9, name: 'Returns', kind: 'living', amount: '-300.00' },
      ],
      total_spend: '16000.00',
      saved: '36300.00',
    })
  const deficit = () =>
    flowOut({
      take_home_cash: '10000.00',
      take_home_matched: '10000.00',
      retained_equity: '203183.95',
      refunds: '300.00',
      category_totals: [
        { category_id: 1, name: 'Rent', kind: 'living', amount: '16000.00' },
        { category_id: 9, name: 'Returns', kind: 'living', amount: '-300.00' },
      ],
      total_spend: '16000.00',
      saved: '-5700.00',
    })
  const collisions = () =>
    flowOut({
      category_totals: [
        { category_id: 1, name: 'Taxes', kind: 'tax', amount: '24000.00' },
        { category_id: 2, name: 'Gross income', kind: 'living', amount: '6000.00' },
        { category_id: 3, name: 'RSU vests', kind: 'living', amount: '4200.00' },
      ],
      total_spend: '34200.00',
      saved: '85800.00',
    })
  const realOther = () =>
    flowOut({
      category_totals: [
        { category_id: 1, name: 'Other', kind: 'living', amount: '24000.00' },
        { category_id: 2, name: 'Tiny', kind: 'living', amount: '1000.00' },
      ],
      total_spend: '25000.00',
      saved: '95000.00',
    })
  const OTHER_FOLD: CategoryFold = { ids: [1], colors: new Map([[1, CATEGORY_HUES[0]]]) }
  const preWindow = () =>
    flowOut({
      category_totals: undefined,
      take_home_matched: undefined,
      refunds: undefined,
      categories: [
        { name: 'Rent', amount: '24000.00' },
        { name: 'Food', amount: '6000.00' },
      ],
      other_spend: '14000.00',
    })
  const everyFlow = (): [string, MoneyFlowOut, CategoryFold | null, string | null][] => [
    ['complete year', flowOut(), FOLD, '2026-09-23'],
    ['complete year, its own fold', flowOut(), null, '2026-09-23'],
    ['split salary', split(), FOLD, '2026-09-23'],
    ['partial year', partial(), null, '2026-09-23'],
    ['partial year, no clock', partial(), null, null],
    ['before tracking', beforeTracking(), null, '2026-09-23'],
    ['count-named estimate', { ...partial(), take_home_pending_months: undefined }, null, '2026-09-23'],
    ['pay without spending', unmatched(), null, '2026-09-23'],
    ['refunds', refunds(), null, '2026-09-23'],
    ['deficit with refunds', deficit(), null, '2026-09-23'],
    ['collisions', collisions(), null, '2026-09-23'],
    ['a real Other', realOther(), OTHER_FOLD, '2026-09-23'],
    ['before the window', preWindow(), null, '2026-09-23'],
  ]

  // The @ts-expect-error lines ARE the assertions (EChart.test.tsx's posture): should the kinds widen
  // back to any string, tsc fails on the now-unused directive. Every branch draws only these.
  it('types each kind as one of the chart’s own, so a misspelt kind does not compile', () => {
    const own: MoneyFlowKind[] = [
      'salary_and_bonus',
      'salary_person',
      'rsu_vests',
      'espp',
      'investment_income',
      'other_income',
      'gross_income',
      'taxes',
      'pre_tax_savings',
      'retained_equity',
      'take_home_cash',
      'take_home_pending',
      'refunds',
      'drawdown',
      'category',
      'other_spend',
      'saved',
      'take_home_unmatched',
    ]
    // @ts-expect-error take-home is take_home_cash
    const takeHome: MoneyFlowKind = 'take_home'
    // @ts-expect-error the estimate is take_home_pending
    const estimate: MoneyFlowKind = 'estimate'
    const drawn = everyFlow().flatMap(([, flow, fold, todayIso]) => wordsOf(flow, fold, todayIso).map((node) => node.kind))
    expect([...new Set(drawn)].sort()).toEqual([...own].sort())
    expect([takeHome, estimate]).toEqual(['take_home', 'estimate'])
  })

  it('a complete year says what every node is, the Taxes node listing its jurisdictions', () => {
    const fromInputs = 'Taxes → Inputs'
    expect(wordsOf(flowOut())).toEqual([
      { name: 'Salary & bonus', kind: 'salary_and_bonus', description: `The year's salary and bonuses, from its tax inputs on ${fromInputs}.` },
      {
        name: 'RSU vests',
        kind: 'rsu_vests',
        description: `The year's RSU income — the Stock/RSUs Sold line of its W-2 income, entered on ${fromInputs}.`,
      },
      {
        name: 'ESPP',
        kind: 'espp',
        description:
          `The year's ESPP income — the ESPP Sale Component line of its W-2 income, entered on ${fromInputs}. ` +
          'Capital gains on ESPP shares are not in it; they count in Other income.',
      },
      {
        name: 'Investment income',
        kind: 'investment_income',
        description:
          `The year's dividends, interest and capital gains, from its tax inputs on ${fromInputs}. ` +
          'Capital gains on ESPP shares are not in it; they count in Other income.',
      },
      {
        name: 'Other income',
        kind: 'other_income',
        description:
          'What is left of gross income once salary and bonus, RSU vests, ESPP and investment income are taken out — ' +
          "such as other 1099 income, the employer's HSA contribution and capital gains on ESPP shares.",
      },
      {
        name: 'Gross income',
        kind: 'gross_income',
        description: `The year's gross income — the full figure from its tax inputs (${fromInputs}) through the tax engine. The income sources add up to it.`,
      },
      {
        name: 'Taxes',
        kind: 'taxes',
        description: `The year's total tax, every jurisdiction together — the full figure from its tax inputs (${fromInputs}) through the tax engine.`,
        notes: [
          'Federal $26,520.00',
          'State $14,225.00',
          'Medicare $4,345.65',
          'Social Security $18,581.40',
          'Disability $3,344.00',
          'Capital gains $0.00',
          'NIIT $123.45',
        ],
      },
      {
        name: 'Pre-tax savings',
        kind: 'pre_tax_savings',
        // The Taxes → Inputs card's own note, then the card's three lines.
        description: `Pre-tax payroll contributions for the whole year — Traditional 401(k) and HSA, the employer's HSA share included — entered on ${fromInputs}.`,
      },
      {
        name: 'Retained equity & other',
        kind: 'retained_equity',
        // The card hint's residual sentence.
        description:
          'The residual: what is left of gross income after taxes, pre-tax savings and take-home, entered or estimated — ' +
          '≈ vest shares kept + ESPP contributions + timing between W-2 income and cash.',
      },
      {
        name: 'Take-home cash',
        kind: 'take_home_cash',
        description: "The take-home entered for the year's months on Monthly update → Spending — actual received pay.",
      },
      ...['Rent', 'Food', 'Travel', 'Utilities', 'Insurance'].map((name) => ({ name, kind: 'category', description: category(name) })),
      { name: 'Other', kind: 'other_spend', description: OTHER },
      {
        name: 'Saved',
        kind: 'saved',
        // The card hint's words, the glossary's cash saved between them.
        description: `Cash saved over ${MATCHED} — take-home minus living spend and tax paid — so Saved matches the Year-to-date card's cash saved.`,
      },
    ])
    // A payload from before NIIT: six lines, as the tooltip prints.
    const sixKeys = flowOut({
      taxes: {
        total: '66892.60',
        federal: '26520.00',
        state: '14225.00',
        medicare: '4345.65',
        social_security: '18581.40',
        disability: '3344.00',
        capital_gains: '0.00',
      },
    })
    expect(wordsFor(sixKeys, 'Taxes')?.notes).toEqual([
      'Federal $26,520.00',
      'State $14,225.00',
      'Medicare $4,345.65',
      'Social Security $18,581.40',
      'Disability $3,344.00',
      'Capital gains $0.00',
    ])
  })

  it('a split names each earner in their own words', () => {
    expect(wordsOf(split()).slice(0, 2)).toEqual([
      { name: 'Salary — Me', kind: 'salary_person', description: "Me's salary and bonuses for the year, from their tax inputs on Taxes → Inputs." },
      { name: 'Salary — Sam', kind: 'salary_person', description: "Sam's salary and bonuses for the year, from their tax inputs on Taxes → Inputs." },
    ])
  })

  it('the estimate, the terminal, refunds and drawdown say what they are — the estimate’s figures in its note', () => {
    expect(wordsFor(partial(), 'Est. take-home, Sep–Dec')).toEqual({
      name: 'Est. take-home, Sep–Dec',
      kind: 'take_home_pending',
      description: PENDING,
      notes: [
        'Estimated: the average take-home of the 8 entered months × 4. Sep is still in progress; Oct–Dec are not earned yet. ' +
          'Entering them replaces the estimate.',
      ],
    })
    expect(wordsFor(partial(), 'Est. take-home, Sep–Dec', null, null)?.notes).toEqual([
      'Estimated: the average take-home of the 8 entered months × 4. Sep–Dec have no take-home entered. Entering them replaces the estimate.',
    ])
    expect(wordsFor({ ...partial(), take_home_pending_months: undefined }, 'Est. take-home (4 months)', null)).toEqual({
      name: 'Est. take-home (4 months)',
      kind: 'take_home_pending',
      description: PENDING,
      notes: ['Estimated: the average take-home of the 8 entered months × 4. Entering them replaces the estimate.'],
    })
    expect(wordsFor(unmatched(), 'Take-home, spending not entered (Feb–Mar)', null)).toEqual({
      name: 'Take-home, spending not entered (Feb–Mar)',
      kind: 'take_home_unmatched',
      description: UNMATCHED,
    })
    expect(wordsFor(deficit(), 'Refunds & credits', null)).toEqual({ name: 'Refunds & credits', kind: 'refunds', description: REFUNDS })
    expect(wordsFor(deficit(), 'Drawdown', null)).toEqual({ name: 'Drawdown', kind: 'drawdown', description: DRAWDOWN })
  })

  it('names a category by its own name, and tells the fold’s Other from a real one', () => {
    const renamed = wordsOf(collisions(), null).filter((node) => node.name.endsWith(' (spending)'))
    expect(renamed).toEqual([
      { name: 'Taxes (spending)', kind: 'category', description: category('Taxes') },
      { name: 'Gross income (spending)', kind: 'category', description: category('Gross income') },
      { name: 'RSU vests (spending)', kind: 'category', description: category('RSU vests') },
    ])
    expect(wordsFor(realOther(), 'Other', OTHER_FOLD)).toEqual({ name: 'Other', kind: 'category', description: category('Other') })
    expect(wordsFor(realOther(), 'Other (spending)', OTHER_FOLD)).toEqual({ name: 'Other (spending)', kind: 'other_spend', description: OTHER })
    expect(wordsOf(preWindow(), null).filter((node) => node.kind === 'category' || node.kind === 'other_spend')).toEqual([
      { name: 'Rent', kind: 'category', description: category('Rent') },
      { name: 'Food', kind: 'category', description: category('Food') },
      { name: 'Other', kind: 'other_spend', description: OTHER },
    ])
  })

  // The adding-up sentences, held against what the builder adds. Other adds only the categories with
  // spending: a net refund outside the fold flows in as Refunds & credits instead. Take-home cash is
  // every entered month's take-home, with spending beside it or not — the estimate is drawn apart.
  it('says of Other, Refunds & credits and Take-home cash exactly what the builder adds up', () => {
    const totals: MoneyFlowCategoryTotal[] = [...TOTALS, { category_id: 10, name: 'Returns', kind: 'living', amount: '-300.00' }]
    const flow = flowOut({ category_totals: totals, refunds: '300.00', saved: '76300.00' })
    const { data } = rawOf(optionOf(flow))
    const valueOf = (kind: string) => data.find((node) => node.kind === kind)!.value
    const outside = totals.filter((total) => !FOLD.ids.includes(total.category_id)).map((total) => Number(total.amount))
    expect(valueOf('other_spend')).toBe(outside.filter((amount) => amount > 0).reduce((acc, amount) => acc + amount, 0))
    expect(valueOf('other_spend')).toBe(4400)
    expect(valueOf('refunds')).toBe(-totals.filter((total) => Number(total.amount) < 0).reduce((acc, total) => acc + Number(total.amount), 0))

    const paired = rawOf(optionOf(unmatched(), null))
    const takeHome = paired.data.find((node) => node.kind === 'take_home_cash')!.value
    expect(takeHome).toBe(5000 + 10100) // the matched month's take-home, and the two months' without spending
    expect(paired.links.filter((link) => link.source === 'Take-home cash').reduce((acc, link) => acc + link.value, 0)).toBe(takeHome)
    const estimated = rawOf(optionOf(partial(), null)).data
    expect(estimated.find((node) => node.kind === 'take_home_cash')!.value).toBe(52000)
    expect(estimated.find((node) => node.kind === 'take_home_pending')!.value).toBe(26000)
  })

  // One copy: the tooltip prints the node's own words, so the dialog and the tooltip cannot drift.
  it('the tooltip prints the node’s own notes and words — change them and the tooltip follows', () => {
    const option = optionOf(flowOut())
    const format = tooltipOf(option)
    const taxes = rawOf(option).data.find((node) => node.name === 'Taxes')!
    expect(format({ dataType: 'node', name: 'Taxes' })).toBe(`<strong>$67,016.05</strong><br/>Taxes<br/>${taxes.notes!.join('<br/>')}`)
    taxes.notes = ['Federal <b>1</b>']
    expect(format({ dataType: 'node', name: 'Taxes' })).toBe('<strong>$67,016.05</strong><br/>Taxes<br/>Federal &lt;b&gt;1&lt;/b&gt;')

    const estimated = optionOf(partial(), null)
    const estimate = rawOf(estimated).data.find((node) => node.kind === 'take_home_pending')!
    expect(tooltipOf(estimated)({ dataType: 'node', name: estimate.name })).toBe(
      `<strong>$26,000.00</strong><br/>${estimate.name}<br/>${estimate.notes![0]}`,
    )
    estimate.notes = ['Changed.']
    expect(tooltipOf(estimated)({ dataType: 'node', name: estimate.name })).toBe(`<strong>$26,000.00</strong><br/>${estimate.name}<br/>Changed.`)

    for (const [flow, name, figure] of [
      [unmatched(), 'Take-home, spending not entered (Feb–Mar)', '$10,100.00'],
      [refunds(), 'Refunds & credits', '$300.00'],
    ] as const) {
      const drawn = optionOf(flow, null)
      const node = rawOf(drawn).data.find((candidate) => candidate.name === name)!
      expect(tooltipOf(drawn)({ dataType: 'node', name })).toBe(`<strong>${figure}</strong><br/>${name}<br/>${node.description}`)
      node.description = 'Changed & said once.'
      expect(tooltipOf(drawn)({ dataType: 'node', name })).toBe(`<strong>${figure}</strong><br/>${name}<br/>Changed &amp; said once.`)
    }
  })

  it('gives every node of every branch a kind and words, and every link its lead and then its target’s words', () => {
    for (const [label, flow, fold, todayIso] of everyFlow()) {
      const { data, links } = rawOf(optionOf(flow, fold, todayIso))
      const words = new Map(data.map((node) => [node.name, node.description]))
      for (const node of data) {
        expect(node.kind, `${label}: ${node.name}`).toMatch(/^[a-z0-9_]+$/)
        expect(node.description, `${label}: ${node.name}`).toMatch(/\S/)
      }
      for (const link of links) {
        expect(link.description, label).toBe(`Part of ${link.source} that goes to ${link.target}. ${words.get(link.target)}`)
      }
    }
  })

  // Spec review C5, never across the two windows (the builder's header): the income column and the
  // middle are the full year, each a share of Gross income; the fan and Saved are the matched months,
  // each a share of what funds the fan, and so are the fan's sources beside take-home. The estimate
  // and the pay-without-spending terminal carry none.
  it('gives the year a share of Gross income, the fan a share of what funds it, and the estimate and terminal none', () => {
    const shares = (flow: MoneyFlowOut, fold: CategoryFold | null = FOLD) =>
      new Map(rawOf(optionOf(flow, fold)).data.map((node) => [node.name, node.share]))
    const year = shares(flowOut())
    expect(year.get('Gross income')).toBeUndefined()
    expect(year.get('Salary & bonus')).toEqual({ value: 22000000 / 30750000, of: 'Gross income' })
    expect(year.get('Taxes')).toEqual({ value: 6701605 / 30750000, of: 'Gross income' })
    expect(year.get('Take-home cash')).toEqual({ value: 12000000 / 30750000, of: 'Gross income' })
    expect(year.get('Rent')).toEqual({ value: 2400000 / 12000000, of: 'Take-home cash' })
    expect(year.get('Saved')).toEqual({ value: 7600000 / 12000000, of: 'Take-home cash' })
    expect(shares(split()).get('Salary — Sam')).toEqual({ value: 8800000 / 30750000, of: 'Gross income' })

    const estimated = shares(partial(), null)
    expect(estimated.get('Est. take-home, Sep–Dec')).toBeUndefined()
    expect(estimated.get('Rent')).toEqual({ value: 1600000 / 5200000, of: 'Take-home cash' })

    // Take-home cash also feeds the terminal, so only its matched months fund the fan: the whole is
    // named as the card's lede names those months.
    const unpaired = shares(unmatched(), null)
    expect(unpaired.get('Take-home, spending not entered (Feb–Mar)')).toBeUndefined()
    expect(unpaired.get('Take-home cash')).toEqual({ value: 1510000 / 30750000, of: 'Gross income' })
    expect(unpaired.get('Rent')).toEqual({ value: 200000 / 500000, of: 'Take-home cash (Jan)' })
    expect(unpaired.get('Saved')).toEqual({ value: 300000 / 500000, of: 'Take-home cash (Jan)' })
    // Matched months in two runs: parenthesised like the terminal's own name, so the runs never read
    // as two more sources after a ' + '.
    const gapped = shares(
      flowOut({
        take_home_cash: '48000.00',
        take_home_matched: '42000.00',
        take_home_unmatched: '6000.00',
        take_home_unmatched_months: ['2026-06-01'],
        matched_months: [...YEAR.slice(0, 5), ...YEAR.slice(6, 8)],
        category_totals: [{ category_id: 1, name: 'Rent', kind: 'living', amount: '14000.00' }],
        total_spend: '14000.00',
        saved: '28000.00',
      }),
      null,
    )
    expect(gapped.get('Take-home, spending not entered (Jun)')).toBeUndefined()
    expect(gapped.get('Rent')).toEqual({ value: 1400000 / 4200000, of: 'Take-home cash (Jan–May, Jul–Aug)' })

    const short = shares(deficit(), null)
    const funding = 'Take-home cash + Refunds & credits + Drawdown'
    expect(short.get('Refunds & credits')).toEqual({ value: 30000 / 1600000, of: funding })
    expect(short.get('Drawdown')).toEqual({ value: 570000 / 1600000, of: funding })
    expect(short.get('Rent')).toEqual({ value: 1, of: funding })
  })

  it('shares partition their wholes in every branch, each named by what the chart draws', () => {
    const YEAR_SOURCES = ['salary_and_bonus', 'salary_person', 'rsu_vests', 'espp', 'investment_income', 'other_income']
    const MIDDLE = ['taxes', 'pre_tax_savings', 'retained_equity', 'take_home_cash']
    const FAN = ['category', 'other_spend', 'saved']
    const total = (nodes: CopyNode[]) => nodes.reduce((acc, node) => acc + node.share!.value, 0)
    for (const [label, flow, fold, todayIso] of everyFlow()) {
      const { data } = rawOf(optionOf(flow, fold, todayIso))
      const names = new Set(data.map((node) => node.name))
      const ofKind = (kinds: string[]) => data.filter((node) => kinds.includes(node.kind ?? ''))
      for (const node of data) {
        if (node.share === undefined) continue
        expect(node.share.value, `${label}: ${node.name}`).toBeGreaterThanOrEqual(0)
        expect(node.share.value, `${label}: ${node.name}`).toBeLessThanOrEqual(1)
      }
      // None on Gross income, the whole itself; none on the estimate, the take-home computed for the
      // unentered months; none on the terminal, take-home entered for months with no spending.
      for (const kind of ['gross_income', 'take_home_pending', 'take_home_unmatched']) {
        for (const node of ofKind([kind])) expect(node.share, `${label}: ${node.name}`).toBeUndefined()
      }
      // The year: the sources share all of Gross income, and so does the middle with the estimate.
      const gross = data.find((node) => node.kind === 'gross_income')!.value
      for (const node of ofKind([...YEAR_SOURCES, ...MIDDLE])) expect(node.share?.of, `${label}: ${node.name}`).toBe('Gross income')
      expect(Math.abs(total(ofKind(YEAR_SOURCES)) - 1), label).toBeLessThan(0.001)
      const estimate = ofKind(['take_home_pending']).reduce((acc, node) => acc + node.value, 0)
      expect(Math.abs(total(ofKind(MIDDLE)) + estimate / gross - 1), label).toBeLessThan(0.001)
      // The matched months: the fan shares all of its funding, and its sources beside take-home
      // share it too; the whole is named by drawn nodes — Take-home cash by its matched months when
      // part of it went to the terminal instead.
      const fan = ofKind(FAN)
      const of = fan[0].share!.of
      for (const node of [...fan, ...ofKind(['refunds', 'drawdown'])]) expect(node.share?.of, `${label}: ${node.name}`).toBe(of)
      expect(Math.abs(total(fan) - 1), label).toBeLessThan(0.001)
      const matched = `Take-home cash (${monthWords(flow.matched_months ?? [])})`
      for (const part of of.split(' + ')) expect(names.has(part) || part === matched, `${label}: ${part}`).toBe(true)
    }
  })

  it('puts no figure in a description — the figures are the dialog’s, and the notes’ own', () => {
    for (const [label, flow, fold, todayIso] of everyFlow()) {
      const { data, links } = rawOf(optionOf(flow, fold, todayIso))
      for (const node of data) expect(figuresIn(node.description ?? '', [node.name]), `${label}: ${node.name}`).toEqual([])
      for (const link of links) expect(figuresIn(link.description ?? '', [link.source, link.target]), label).toEqual([])
    }
  })

  it('adds the copy beside the drawing and nothing else', () => {
    const drawn = ['name', 'value', 'depth', 'itemStyle']
    for (const [label, flow, fold, todayIso] of everyFlow()) {
      const { data, links } = (optionOf(flow, fold, todayIso) as unknown as { series: { data: object[]; links: object[] }[] }).series[0]
      for (const node of data) {
        expect(Object.keys(node).filter((key) => !drawn.includes(key) && !NODE_COPY_KEYS.includes(key)), label).toEqual([])
      }
      for (const link of links) expect(Object.keys(link).sort(), label).toEqual(['description', 'source', 'target', 'value'])
    }
  })
})

describe('the window’s words', () => {
  it('groups months into runs and says them inside one year', () => {
    expect(monthRuns(['2026-03-01', '2026-01-01', '2026-02-01', '2026-06-01'])).toEqual([
      ['2026-01-01', '2026-02-01', '2026-03-01'],
      ['2026-06-01'],
    ])
    expect(monthRuns([])).toEqual([])
    expect(runWords(['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01'])).toBe('Sep–Dec')
    expect(runWords(['2026-09-01'])).toBe('Sep')
  })

  it('names the estimate node by its runs, flagging the ones before tracking', () => {
    expect(estimateNodeName(YEAR.slice(8), '2023-08-01')).toBe('Est. take-home, Sep–Dec')
    expect(estimateNodeName(['2023-01-01', '2023-02-01', '2023-03-01'], '2023-08-01')).toBe(
      'Est. take-home, Jan–Mar (before tracking)',
    )
    expect(estimateNodeName(['2025-01-01', '2025-02-01', '2025-11-01', '2025-12-01'], '2025-03-01')).toBe(
      'Est. take-home, Jan–Feb (before tracking), Nov–Dec',
    )
    expect(estimateNodeName(['2026-06-01'], null)).toBe('Est. take-home, Jun')
  })

  it('says why each run is missing: before tracking, in progress, not earned, or not entered', () => {
    expect(estimateSentence(YEAR.slice(8), '2023-08-01', '2026-09-23')).toBe(
      'Sep is still in progress; Oct–Dec are not earned yet',
    )
    expect(estimateSentence(['2023-01-01', '2023-02-01'], '2023-08-01', '2026-09-23')).toBe(
      'Jan–Feb predate tracking (it began Aug 2023)',
    )
    // Code review 5: one month agrees in the singular.
    expect(estimateSentence(['2023-07-01'], '2023-08-01', '2026-09-23')).toBe('Jul predates tracking (it began Aug 2023)')
    expect(estimateSentence(['2026-03-01', '2026-06-01', '2026-07-01'], '2023-08-01', '2026-09-23')).toBe(
      'Mar has no take-home entered; Jun–Jul have no take-home entered',
    )
    // Without a clock nothing is called unearned — past or future, it is simply not entered.
    expect(estimateSentence(['2026-11-01'], '2023-08-01', null)).toBe('Nov has no take-home entered')
  })
})

describe('moneyFlowCsv (F12)', () => {
  it('exports nodes then links at the server figures', () => {
    const csv = moneyFlowCsv(flowOut(), { fold: FOLD })
    expect(csv.headers).toEqual(['Kind', 'Source', 'Target', 'Value'])
    expect(csv.rows).toContainEqual(['node', 'Gross income', '', '307500.00'])
    expect(csv.rows).toContainEqual(['link', 'Take-home cash', 'Saved', '76000.00'])
    expect(moneyFlowCsv(flowOut({ renderable: false, reason: 'nope' })).rows).toEqual([])
  })
})

// The 2026-09-23 code review (3, 6): a category total always names its category (the service's
// id-less shorthand is gone), and only the kinds cash saved subtracts are listed (transfers stay
// yours). The wire type says both — pinned for tsc by the expect-error lines — so the builder
// needs no fallback id and no reader has to guess a kind.
describe('the category totals type', () => {
  it('names the category and lists living and tax only', () => {
    const rent: MoneyFlowCategoryTotal = { category_id: 1, name: 'Rent', kind: 'living', amount: '1.00' }
    // @ts-expect-error: no id-less total on the wire
    const idless: MoneyFlowCategoryTotal = { category_id: null, name: 'Rent', kind: 'living', amount: '1.00' }
    // @ts-expect-error: transfers are never listed
    const transfer: MoneyFlowCategoryTotal = { category_id: 2, name: 'Brokerage', kind: 'transfer', amount: '1.00' }
    expect([rent, idless, transfer].map((total) => total.category_id)).toEqual([1, null, 2])
  })
})
