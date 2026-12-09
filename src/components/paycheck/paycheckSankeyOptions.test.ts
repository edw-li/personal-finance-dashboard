import { describe, expect, it } from 'vitest'
import type { EChartsOption } from '../../charts/echarts'
import { ENTITY } from '../../charts/entities'
import { SANKEY_MARKS } from '../../charts/sankey'
import { MUTED, POSITIVE } from '../../charts/theme'
import { NORMAL_VISION_FLOOR, separation } from '../../testing/perceptual'
import { NODE_COPY_KEYS, figuresIn, geometry } from '../../testing/sankeyCopy'
import type { PaycheckBreakdownOut, PaycheckProfileOut } from '../../types/api'
import { paycheckSankeyCsv, paycheckSankeyOption } from './paycheckSankeyOptions'
import type { PaycheckLine } from './paycheckSankeyOptions'

// The Workbook reference profile (PaycheckPage.test.tsx's golden fixture). Its display-
// rounded lines deliberately do NOT reconcile (post_tax 4486.26 vs 236.16 + 865.93 +
// 3384.16 = 4486.25) — exactly the drift the tooltip rule below exists for.
const profile: PaycheckProfileOut = {
  id: 1,
  person_id: 1,
  effective_date: '2026-01-01',
  annual_salary: '188930.00',
  pay_periods_per_year: 24,
  trad_401k_pct: '0.130000000',
  roth_401k_pct: '0.000000000',
  after_tax_401k_pct: '0.030000000',
  espp_pct: '0.110000000',
  withholding_pct: '0.334009167',
  dental_vision_per_check: '12.50',
  hsa_per_check: '100.00',
  hsa_coverage: 'self',
  match_rate_1: '1.000000000',
  match_band_1: '6000.00',
  match_rate_2: '0.500000000',
  match_band_2: '11000.00',
  hsa_employer_annual: '2000.00',
  hsa_employer_per_dependent: '500.00',
  hsa_dependents: 0,
  fed_withholding_pct: null,
  state_withholding_pct: null,
  notes: null,
}

function breakdown(over: Partial<PaycheckBreakdownOut> = {}): PaycheckBreakdownOut {
  return {
    profile,
    gross: '7872.08',
    trad_401k: '1023.37',
    dental_vision: '12.50',
    hsa: '100.00',
    taxable: '6736.21',
    withholding: '2249.96',
    post_tax: '4486.26',
    roth_401k: '0.00',
    after_tax_401k: '236.16',
    espp: '865.93',
    net_pay: '3384.16',
    monthly_net: '6768.33',
    employer_match: '479.17',
    warnings: [],
    // The sankey reads none of it — the pace strip is a sibling card, not a flow node.
    pace: [],
    ...over,
  }
}

// --- option readers (historyChartOptions.test.ts posture) -------------------------------
interface NodeLike {
  name?: string
  value?: number
  depth?: number
  itemStyle?: { color?: string }
}
interface LinkLike {
  source?: string
  target?: string
  value?: number
}
interface SankeyLike {
  type?: string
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

describe('paycheckSankeyOption', () => {
  it('draws the waterfall as a 4-column flow, zero branches omitted', () => {
    const option = paycheckSankeyOption(breakdown())
    expect(option).not.toBeNull()
    const series = sankeyOf(option!)
    expect(series.type).toBe('sankey')
    // roth_401k is 0.00: the branch is OMITTED, not drawn at zero width (spec §4).
    expect(series.data?.map((n) => n.name)).toEqual([
      'Gross',
      'Taxable',
      'Post-tax',
      'Traditional 401(k)',
      'Dental & vision',
      'HSA',
      'Withholding',
      'After-tax 401(k)',
      'ESPP',
      'Net pay',
    ])
    // Explicit columns: intermediates 0/1/2; every terminal sits at its NATURAL column —
    // the one right after the stage it leaves (pre-tax beside Taxable, Withholding beside
    // Post-tax) — so no link ever spans a column (2026-08-28 revision: the old right-
    // aligned depth-3 pin drew Gross→401(k) ribbons straight across the top-aligned
    // Taxable/Post-tax bars).
    expect(series.data?.map((n) => n.depth)).toEqual([0, 1, 2, 1, 1, 1, 2, 3, 3, 3])
    expect(series.links).toEqual([
      { source: 'Gross', target: 'Traditional 401(k)', value: 1023.37 },
      { source: 'Gross', target: 'Dental & vision', value: 12.5 },
      { source: 'Gross', target: 'HSA', value: 100 },
      { source: 'Gross', target: 'Taxable', value: 6736.21 },
      { source: 'Taxable', target: 'Withholding', value: 2249.96 },
      { source: 'Taxable', target: 'Post-tax', value: 4486.26 },
      { source: 'Post-tax', target: 'After-tax 401(k)', value: 236.16 },
      { source: 'Post-tax', target: 'ESPP', value: 865.93 },
      { source: 'Post-tax', target: 'Net pay', value: 3384.16 },
    ])
  })

  // Pinned BEFORE the explain copy landed (2026-12-09 dialog surfaces spec §5.1, §7): the whole
  // drawing — the marks, every node's figure, column and colour, every link — so the copy fields
  // that ride beside them can never move a pixel.
  it('draws exactly this series: the marks, every node and every link', () => {
    const series = sankeyOf(paycheckSankeyOption(breakdown({ roth_401k: '150.00' }))!)
    expect(series).toEqual({
      ...SANKEY_MARKS,
      data: [
        { name: 'Gross', value: 7872.08, depth: 0, itemStyle: { color: MUTED } },
        { name: 'Taxable', value: 6736.21, depth: 1, itemStyle: { color: MUTED } },
        { name: 'Post-tax', value: 4486.26, depth: 2, itemStyle: { color: MUTED } },
        { name: 'Traditional 401(k)', value: 1023.37, depth: 1, itemStyle: { color: ENTITY.preTaxSavings } },
        { name: 'Dental & vision', value: 12.5, depth: 1, itemStyle: { color: ENTITY.dentalVision } },
        { name: 'HSA', value: 100, depth: 1, itemStyle: { color: ENTITY.hsa } },
        { name: 'Withholding', value: 2249.96, depth: 2, itemStyle: { color: ENTITY.tax } },
        { name: 'Roth 401(k)', value: 150, depth: 3, itemStyle: { color: ENTITY.roth401k } },
        { name: 'After-tax 401(k)', value: 236.16, depth: 3, itemStyle: { color: ENTITY.afterTax401k } },
        { name: 'ESPP', value: 865.93, depth: 3, itemStyle: { color: ENTITY.espp } },
        { name: 'Net pay', value: 3384.16, depth: 3, itemStyle: { color: ENTITY.structural } },
      ],
      links: [
        { source: 'Gross', target: 'Traditional 401(k)', value: 1023.37 },
        { source: 'Gross', target: 'Dental & vision', value: 12.5 },
        { source: 'Gross', target: 'HSA', value: 100 },
        { source: 'Gross', target: 'Taxable', value: 6736.21 },
        { source: 'Taxable', target: 'Withholding', value: 2249.96 },
        { source: 'Taxable', target: 'Post-tax', value: 4486.26 },
        { source: 'Post-tax', target: 'Roth 401(k)', value: 150 },
        { source: 'Post-tax', target: 'After-tax 401(k)', value: 236.16 },
        { source: 'Post-tax', target: 'ESPP', value: 865.93 },
        { source: 'Post-tax', target: 'Net pay', value: 3384.16 },
      ],
    })
  })

  it('keeps intermediates and take-home gray, terminals on their FIXED registry colours', () => {
    const colorOf = (option: EChartsOption, name: string) =>
      sankeyOf(option).data?.find((n) => n.name === name)?.itemStyle?.color
    const option = paycheckSankeyOption(breakdown())!
    expect(colorOf(option, 'Gross')).toBe(MUTED)
    expect(colorOf(option, 'Taxable')).toBe(MUTED)
    expect(colorOf(option, 'Post-tax')).toBe(MUTED)
    // 2026-09-23 spec §C2: pre-tax savings wears the kept green, withholding the one tax hue,
    // ESPP its registry hue and take-home the structural grey — no two greens, no two
    // entities on one colour.
    expect(colorOf(option, 'Traditional 401(k)')).toBe(ENTITY.preTaxSavings)
    expect(colorOf(option, 'Dental & vision')).toBe(ENTITY.dentalVision)
    expect(colorOf(option, 'HSA')).toBe(ENTITY.hsa)
    expect(colorOf(option, 'Withholding')).toBe(ENTITY.tax)
    // Roth is omitted this check — After-tax keeps ITS registry hue: hues are fixed per LINE,
    // so an omitted zero branch never reshuffles its neighbours' hues.
    expect(colorOf(option, 'After-tax 401(k)')).toBe(ENTITY.afterTax401k)
    expect(colorOf(option, 'ESPP')).toBe(ENTITY.espp)
    expect(colorOf(option, 'Net pay')).toBe(ENTITY.structural)
    // POSITIVE is Saved's (cash kept) — take-home is not kept yet, so it never wears it here.
    expect(sankeyOf(option).data?.some((n) => n.itemStyle?.color === POSITIVE)).toBe(false)
    const withRoth = paycheckSankeyOption(breakdown({ roth_401k: '150.00' }))!
    expect(colorOf(withRoth, 'Roth 401(k)')).toBe(ENTITY.roth401k)
    // Within the chart, only the structural grey repeats (Gross, Taxable, Post-tax, Net pay).
    const hues = (sankeyOf(withRoth).data ?? []).map((n) => n.itemStyle?.color).filter((c) => c !== MUTED)
    expect(new Set(hues).size).toBe(hues.length)
  })

  // The 2026-09-23 code review (11): the four deduction lines reuse registry slots, picked by
  // measurement. With layoutIterations 0 a column stacks its nodes in data order, so these are
  // the pairs a reader sees touching — Traditional 401(k) over Dental & vision over HSA, Roth over
  // After-tax over ESPP — plus the two a zero line leaves touching. Each clears the normal-vision
  // floor and the validator's CVD target (OKLab ΔE × 100, protan/deutan) in both themes; the old
  // Dental-on-orange sat under the 401(k) green at CVD 3.
  it('stacks no two lines a colour-blind reader would take for one (normal/CVD, both themes)', () => {
    const CVD_TARGET = 8
    const touching: [string, string, string][] = [
      ['Traditional 401(k) / Dental & vision', ENTITY.preTaxSavings, ENTITY.dentalVision],
      ['Dental & vision / HSA', ENTITY.dentalVision, ENTITY.hsa],
      ['Roth 401(k) / After-tax 401(k)', ENTITY.roth401k, ENTITY.afterTax401k],
      ['After-tax 401(k) / ESPP', ENTITY.afterTax401k, ENTITY.espp],
      ['Traditional 401(k) / HSA (no dental)', ENTITY.preTaxSavings, ENTITY.hsa],
      ['Roth 401(k) / ESPP (no after-tax)', ENTITY.roth401k, ENTITY.espp],
    ]
    for (const [pair, a, b] of touching) {
      const { dark, light } = separation(a, b)
      expect(Math.min(dark.normal, light.normal), pair).toBeGreaterThanOrEqual(NORMAL_VISION_FLOOR)
      expect(Math.min(dark.cvd, light.cvd), pair).toBeGreaterThanOrEqual(CVD_TARGET)
    }
    // The column order those pairs assume: data order, top to bottom.
    const names = (sankeyOf(paycheckSankeyOption(breakdown({ roth_401k: '150.00' }))!).data ?? []).map((n) => n.name)
    expect(names.filter((name) => ['Taxable', 'Traditional 401(k)', 'Dental & vision', 'HSA'].includes(name as string))).toEqual([
      'Taxable', 'Traditional 401(k)', 'Dental & vision', 'HSA',
    ])
    expect(names.filter((name) => ['Roth 401(k)', 'After-tax 401(k)', 'ESPP', 'Net pay'].includes(name as string))).toEqual([
      'Roth 401(k)', 'After-tax 401(k)', 'ESPP', 'Net pay',
    ])
  })

  it('tooltips echo the TABLE figures, never link sums (rounding honesty, spec §4)', () => {
    const format = tooltipOf(paycheckSankeyOption(breakdown())!)
    // Post-tax's outgoing links sum to 4486.25 — a cent off its own table line. The
    // tooltip must say what the table says.
    expect(format({ dataType: 'node', name: 'Post-tax' })).toContain('$4,486.26')
    expect(
      format({ dataType: 'edge', data: { source: 'Post-tax', target: 'Net pay' } }),
    ).toContain('$3,384.16')
  })

  it('skips the chart when any figure is negative — the table stays the correct surface', () => {
    expect(paycheckSankeyOption(breakdown({ net_pay: '-120.00' }))).toBeNull()
    expect(
      paycheckSankeyOption(
        breakdown({ taxable: '-1.00', post_tax: '-2251.00', net_pay: '-5000.00' }),
      ),
    ).toBeNull()
  })

  it('is null on an all-zero check (nothing to draw)', () => {
    const zeros: Partial<PaycheckBreakdownOut> = {
      gross: '0.00',
      trad_401k: '0.00',
      dental_vision: '0.00',
      hsa: '0.00',
      taxable: '0.00',
      withholding: '0.00',
      post_tax: '0.00',
      roth_401k: '0.00',
      after_tax_401k: '0.00',
      espp: '0.00',
      net_pay: '0.00',
    }
    expect(paycheckSankeyOption(breakdown(zeros))).toBeNull()
  })
})

// --- the explain copy (2026-12-09 dialog surfaces spec §5.1) ------------------------------
interface CopyNode {
  name: string
  value: number
  kind?: string
  description?: string
  notes?: string[]
  share?: { value: number; of: string }
}
interface CopyLink {
  source: string
  target: string
  description?: string
}
/** The raw series — the copy included — as the explain dialog's adapter reads it. */
function rawOf(option: EChartsOption): { data: CopyNode[]; links: CopyLink[] } {
  return (option as unknown as { series: { data: CopyNode[]; links: CopyLink[] }[] }).series[0]
}

// The breakdown card's own sentence (PaycheckPage), on the three stages whose flows out are other
// display-rounded lines — the dialog's flow table can sum a cent off them.
const ROUNDING =
  'Each line is rounded for display out of a full-precision chain, so they can disagree with the net by a cent — the net is the authoritative figure.'

describe('paycheckSankeyOption — the explain copy', () => {
  const withRoth = () => paycheckSankeyOption(breakdown({ roth_401k: '150.00' }))!

  it('says what each line is and where it is entered (paycheck_calc.breakdown’s own chain)', () => {
    expect(rawOf(withRoth()).data.map(({ name, kind, description, notes }) => ({ name, kind, description, notes }))).toEqual([
      {
        name: 'Gross',
        kind: 'gross',
        description:
          "The check itself before anything comes out: the profile's annual salary divided by its pay periods per year, both entered on Paycheck → Profiles.",
        notes: [ROUNDING],
      },
      {
        name: 'Taxable',
        kind: 'taxable',
        description:
          'Gross less the pre-tax deductions — Traditional 401(k), dental & vision and HSA. Withholding is figured on it, and the rest is post-tax pay.',
        notes: [ROUNDING],
      },
      {
        name: 'Post-tax',
        kind: 'post_tax',
        description:
          'Taxable pay less withholding. The post-tax contributions — Roth 401(k), after-tax 401(k) and ESPP — come out of it, and the rest is net pay.',
        notes: [ROUNDING],
      },
      {
        name: 'Traditional 401(k)',
        kind: 'trad_401k',
        description:
          "Pre-tax retirement savings: the profile's Traditional 401(k) % of gross, entered on Paycheck → Profiles. It comes out before withholding, so it lowers taxable pay.",
      },
      {
        name: 'Dental & vision',
        kind: 'dental_vision',
        description:
          "The profile's dental & vision deduction per check, entered on Paycheck → Profiles. It comes out before withholding, so it lowers taxable pay.",
      },
      {
        name: 'HSA',
        kind: 'hsa',
        description:
          "The profile's HSA contribution per check, entered on Paycheck → Profiles. It comes out before withholding, so it lowers taxable pay.",
      },
      {
        name: 'Withholding',
        kind: 'withholding',
        description: "Tax withheld from the check: the profile's Withholding % of taxable pay, entered on Paycheck → Profiles.",
      },
      {
        name: 'Roth 401(k)',
        kind: 'roth_401k',
        description:
          "Roth retirement savings: the profile's Roth 401(k) % of gross, entered on Paycheck → Profiles. It comes out of post-tax pay.",
      },
      {
        name: 'After-tax 401(k)',
        kind: 'after_tax_401k',
        description:
          "After-tax retirement savings: the profile's After-tax 401(k) % of gross, entered on Paycheck → Profiles. It comes out of post-tax pay.",
      },
      {
        name: 'ESPP',
        kind: 'espp',
        description:
          "Savings toward ESPP share purchases: the profile's ESPP % of gross, entered on Paycheck → Profiles. It comes out of post-tax pay.",
      },
      {
        name: 'Net pay',
        kind: 'net_pay',
        description:
          "What lands in the account from one check — the breakdown's authoritative last line. It is post-tax pay less the post-tax contributions.",
      },
    ])
  })

  // The @ts-expect-error lines ARE the assertions (EChart.test.tsx's posture): should the kinds widen
  // back to any string, tsc fails on the now-unused directive.
  it('types each kind as one of the eleven lines, so a misspelt kind does not compile', () => {
    const eleven: PaycheckLine[] = [
      'gross',
      'taxable',
      'post_tax',
      'trad_401k',
      'dental_vision',
      'hsa',
      'withholding',
      'roth_401k',
      'after_tax_401k',
      'espp',
      'net_pay',
    ]
    // @ts-expect-error a misspelt line
    const misspelt: PaycheckLine = 'net_pya'
    // @ts-expect-error a payload field that is not a line: the match is not part of the pay
    const match: PaycheckLine = 'employer_match'
    expect(rawOf(withRoth()).data.map((node) => node.kind)).toEqual(eleven)
    expect([misspelt, match]).toEqual(['net_pya', 'employer_match'])
  })

  // The sentences' claims, held against the builder's own links: what Gross sends beside Taxable
  // comes out before withholding; what Post-tax sends beside Net pay comes out of post-tax pay; the
  // rounding note rides exactly the nodes that send flows on; and only an input names its page.
  it('says each claim of exactly the lines the flow makes it true of', () => {
    const { data, links } = rawOf(withRoth())
    const said = (phrase: string) => data.filter((node) => node.description?.includes(phrase)).map((node) => node.name)
    const fed = (source: string, besides: string) =>
      links.filter((link) => link.source === source && link.target !== besides).map((link) => link.target)
    expect(said('It comes out before withholding')).toEqual(fed('Gross', 'Taxable'))
    expect(said('It comes out of post-tax pay')).toEqual(fed('Post-tax', 'Net pay'))
    expect(data.filter((node) => node.notes !== undefined).map((node) => node.name)).toEqual([...new Set(links.map((link) => link.source))])
    expect(data.filter((node) => !node.description?.includes('entered on Paycheck → Profiles')).map((node) => node.name)).toEqual([
      'Taxable',
      'Post-tax',
      'Net pay',
    ])
  })

  it('gives every node a kind and words, and every link its lead and then its target’s words', () => {
    for (const option of [paycheckSankeyOption(breakdown())!, withRoth()]) {
      const { data, links } = rawOf(option)
      const words = new Map(data.map((node) => [node.name, node.description]))
      for (const node of data) {
        expect(node.kind, node.name).toMatch(/^[a-z0-9_]+$/)
        expect(node.description, node.name).toMatch(/\S/)
      }
      expect(links.length).toBeGreaterThan(0)
      for (const link of links) {
        expect(link.description).toBe(`Part of ${link.source} that goes to ${link.target}. ${words.get(link.target)}`)
      }
    }
  })

  // Spec review C5: a line's share of the check, from the figures the chart draws — the whole is
  // Gross as drawn, and Gross itself carries none.
  it('gives every line its share of Gross, and the lines that split Gross share all of it', () => {
    const { data, links } = rawOf(paycheckSankeyOption(breakdown())!)
    const node = (name: string) => data.find((candidate) => candidate.name === name)!
    expect(node('Gross').share).toBeUndefined()
    expect(node('Net pay').share).toEqual({ value: 338416 / 787208, of: 'Gross' })
    expect(node('Taxable').share).toEqual({ value: 673621 / 787208, of: 'Gross' })
    for (const line of data.filter((candidate) => candidate.name !== 'Gross')) {
      expect(line.share?.of, line.name).toBe('Gross')
      expect(line.share?.value, line.name).toBeGreaterThanOrEqual(0)
      expect(line.share?.value, line.name).toBeLessThanOrEqual(1)
    }
    // Gross's own split, and the lines nothing flows on from, each partition the check: their
    // shares sum to one (a display-rounded cent apart at most).
    const total = (names: string[]) => names.reduce((acc, name) => acc + node(name).share!.value, 0)
    expect(Math.abs(total(links.filter((link) => link.source === 'Gross').map((link) => link.target)) - 1)).toBeLessThan(0.001)
    const ends = data.filter((line) => !links.some((link) => link.source === line.name)).map((line) => line.name)
    expect(ends).toEqual(['Traditional 401(k)', 'Dental & vision', 'HSA', 'Withholding', 'After-tax 401(k)', 'ESPP', 'Net pay'])
    expect(Math.abs(total(ends) - 1)).toBeLessThan(0.001)
  })

  it('puts no figure in a sentence — the dialog shows the figures', () => {
    const { data, links } = rawOf(withRoth())
    for (const node of data) expect(figuresIn(node.description ?? '', [node.name]), node.name).toEqual([])
    for (const link of links) expect(figuresIn(link.description ?? '', [link.source, link.target]), link.target).toEqual([])
  })

  it('adds the copy beside the drawing and nothing else, and leaves the tooltip as it was', () => {
    const option = withRoth()
    const series = (option as unknown as { series: { data: object[]; links: object[] }[] }).series[0]
    const drawn = ['name', 'value', 'depth', 'itemStyle']
    for (const node of series.data) expect(Object.keys(node).filter((key) => !drawn.includes(key) && !NODE_COPY_KEYS.includes(key))).toEqual([])
    for (const link of series.links) expect(Object.keys(link).sort()).toEqual(['description', 'source', 'target', 'value'])
    // The tooltip never explained a node here: still the figure and the name, nothing more.
    const format = tooltipOf(option)
    expect(format({ dataType: 'node', name: 'Withholding' })).toBe('<strong>$2,249.96</strong><br/>Withholding')
    expect(format({ dataType: 'edge', data: { source: 'Gross', target: 'Taxable' } })).toBe('<strong>$6,736.21</strong><br/>Gross → Taxable')
  })
})

it('exports nodes then links, the TABLE figures (never link sums)', () => {
  const csv = paycheckSankeyCsv(breakdown())
  expect(csv.headers).toEqual(['Kind', 'Source', 'Target', 'Value'])
  expect(csv.rows).toContainEqual(['node', 'Post-tax', '', '4486.26'])
  expect(csv.rows).toContainEqual(['link', 'Post-tax', 'Net pay', '3384.16'])
  expect(paycheckSankeyCsv(breakdown({ net_pay: '-1.00' })).rows).toEqual([])
})
