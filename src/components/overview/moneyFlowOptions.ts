// Pure option builder for the Overview annual money-flow card (2026-08-25 spec §5) — no
// React, no fetching (spendingSankeyOptions' posture). Every node value is the SERVER's
// own 2dp figure parsed once for display, and the tooltip echoes those figures verbatim
// through the shared factory — never a layout-derived link sum (the ±$0.01
// reconciliation drift the paycheck sankey documents is invisible at link-width scale).
//
// ONE WINDOW ON THE RIGHT (2026-09-23 spec §C1): income, taxes and the middle column are the
// full year; the spending fan and Saved cover only the MATCHED months (take-home and spending
// both entered), so Saved is the Overview YTD card's cash saved. Take-home of months with no
// spending ends on a named terminal; take-home of months nobody entered is the named estimate.
//
// COLOURS (spec §C2) come from charts/entities.ts: income entities on their registry hues,
// the tax hue, the kept greens, the structural grey for everything that is money in transit
// or a residual, and every spending category on the SPENDING PAGE'S fold — the same colour
// it wears on the bars — whatever this year's own ranking says.
import type { EChartsOption } from '../../charts/echarts'
import { ENTITY, SALARY_TINTS, foldCategories, foldColor } from '../../charts/entities'
import type { CategoryFold } from '../../charts/entities'
import { DEFICIT_DECAL, fanCents } from '../../charts/grammar'
import {
  MATCHED_DRAWDOWN_DESCRIPTION,
  MATCHED_MONTHS,
  REFUNDS_DESCRIPTION,
  matchedCategoryDescription,
  matchedOtherDescription,
  monthOrdinal as ordinal,
  monthRuns,
  monthWords,
  runWords,
} from '../../charts/windowWords'
import {
  SANKEY_MARKS,
  claimNodeName,
  describeLinks,
  makeSankeyTooltipFormatter,
  sankeyCsv,
  shareOf,
  wholeName,
} from '../../charts/sankey'
import type { DescribedSankeyNode, SankeyLink, SankeyNode } from '../../charts/sankey'
import { brandTooltip } from '../../charts/tooltip'
import type { MoneyFlowCategoryTotal, MoneyFlowOut } from '../../types/api'
import { toCents } from '../../utils/cents'
import type { ExportTable } from '../../utils/download'
import { escapeHtml, formatCurrency, formatMonth } from '../../utils/format'

// Fixed node names. Sankey nodes key on NAME, so a user category spelling one of these
// exactly would either duplicate a node (echarts 6 drops it, then CRASHES wiring its
// links — the 2026-08-25 Overview incident, a real category named 'Taxes') or, for
// upstream names, close a cycle (the "Sankey is a DAG" throw). Every category name is
// therefore claimed through claimNodeName against these constants — a colliding category
// draws under a visible ' (spending)' suffix instead of taking the route down.
const GROSS = 'Gross income'
const TAXES = 'Taxes'
const PRE_TAX = 'Pre-tax savings'
const RETAINED = 'Retained equity & other'
const TAKE_HOME = 'Take-home cash'
const REFUNDS = 'Refunds & credits'
const SAVED = 'Saved'
const DRAWDOWN = 'Drawdown'
const OTHER_SPEND = 'Other'

// The salary node's two spellings. One earner keeps the label the card has always drawn;
// a split names each earner (spec §4.3), and `people.name` is UNIQUE in the database, so
// two source nodes can never collide with each other.
const SALARY = 'Salary & bonus'
const SALARY_PREFIX = 'Salary — '

// What each node is, in plain words (2026-12-09 dialog surfaces spec §5.1): written once, here
// and in SOURCES below, beside the code that computes the node. The explain dialog reads them,
// and so does this card's tooltip for the four nodes it has always explained. No figure in a
// description — the dialog prints the figures; a note may carry the chart's own (the Taxes
// lines, the estimate's counts). Plain text: a name goes in as typed, and the reader escapes.
// Income and taxes are the server's money_flow.py over the year's tax inputs; the right-hand
// side is its matched months (the card hint), which the Spending year draws too: the words both
// charts say of that window are written once, in charts/windowWords.
const WORDS = {
  // SALARY_KEYS: latest_w2_income, w2_bonuses, w2_salary_checkpoint.
  salary: "The year's salary and bonuses, from its tax inputs on Taxes → Inputs.",
  // overview._salary_by_person: the same keys, per person.
  salaryOf: (name: string) => `${name}'s salary and bonuses for the year, from their tax inputs on Taxes → Inputs.`,
  // breakdown.totals.gross_income — the balancing Other income makes the sources sum to it.
  gross:
    "The year's gross income — the full figure from its tax inputs (Taxes → Inputs) through the tax engine. " +
    'The income sources add up to it.',
  taxes:
    "The year's total tax, every jurisdiction together — the full figure from its tax inputs (Taxes → Inputs) " +
    'through the tax engine.',
  // PRETAX_KEYS, in the Taxes → Inputs card's own note (inputGroups 'Retirement & HSA').
  preTax:
    "Pre-tax payroll contributions for the whole year — Traditional 401(k) and HSA, the employer's HSA share " +
    'included — entered on Taxes → Inputs.',
  // gross − taxes − pre-tax − take-home cash − the estimate; the card hint's residual words.
  retained:
    'The residual: what is left of gross income after taxes, pre-tax savings and take-home, entered or estimated — ' +
    '≈ vest shares kept + ESPP contributions + timing between W-2 income and cash.',
  // net_pay_sum: every entered month of the year.
  takeHome: "The take-home entered for the year's months on Monthly update → Spending — actual received pay.",
  // The mean of the entered months × the missing ones; the note says how, with its counts.
  pending:
    "Take-home for the year's months without it entered: an estimate, drawn dashed because it was computed rather " +
    'than entered. Entering their take-home on Monthly update → Spending replaces it.',
  // −Σ the net-negative category totals over the window.
  refunds: REFUNDS_DESCRIPTION,
  // −saved: spending beyond the window's take-home and refunds; fanCents splits it pro-rata.
  drawdown: MATCHED_DRAWDOWN_DESCRIPTION,
  // category_totals: the window's living and tax categories.
  category: matchedCategoryDescription,
  // fanSlices adds only positive totals outside the fold; a net refund is in Refunds & credits.
  other: matchedOtherDescription('Every living or tax category without a node of its own'),
  // window.cash_savings — the YTD card's figure; the hint's words, the glossary's cash saved.
  saved: `Cash saved over ${MATCHED_MONTHS} — take-home minus living spend and tax paid — so Saved matches the Year-to-date card's cash saved.`,
  unmatched: 'Take-home entered for months with no spending entered — it joins the spending fan once their spending is entered.',
} as const

/** Each node's `kind`: the payload field it draws where there is one (the fixed sources' keys
 *  among them), else one earner's `salary_person` and the fan's `category` / `other_spend`. A closed
 *  set, so a misspelt kind does not compile. */
export type MoneyFlowKind =
  | 'salary_and_bonus'
  | 'salary_person'
  | 'rsu_vests'
  | 'espp'
  | 'investment_income'
  | 'other_income'
  | 'gross_income'
  | 'taxes'
  | 'pre_tax_savings'
  | 'retained_equity'
  | 'take_home_cash'
  | 'take_home_pending'
  | 'refunds'
  | 'drawdown'
  | 'category'
  | 'other_spend'
  | 'saved'
  | 'take_home_unmatched'
/** A node as this chart emits it: one of its own kinds, and its words. */
type FlowNode = DescribedSankeyNode<MoneyFlowKind>

// The four FIXED sources on their registry ENTITY colours: an omitted zero source never
// reshuffles its neighbours' hues. Salary is not here because it is one node or many; it is
// always emitted FIRST, on the salary hue family (SALARY_TINTS). Each source's kind is its key.
const SOURCES: {
  key: keyof Omit<MoneyFlowOut['sources'], 'salary_and_bonus' | 'salary_people'>
  label: string
  color: string
  description: string
}[] = [
  {
    key: 'rsu_vests',
    label: 'RSU vests',
    color: ENTITY.rsu,
    // RSU_KEY: w2_stock_rsus_sold, shown "Stock/RSUs Sold" in the Other W2 Income card.
    description: "The year's RSU income — the Stock/RSUs Sold line of its W-2 income, entered on Taxes → Inputs.",
  },
  {
    key: 'espp',
    label: 'ESPP',
    color: ENTITY.espp,
    // ESPP_KEY: w2_espp_sale_component. The STCG/LTCG ESPP components are in the engine's gross
    // and in neither named source, so the balancing Other income carries them.
    description:
      "The year's ESPP income — the ESPP Sale Component line of its W-2 income, entered on Taxes → Inputs. " +
      'Capital gains on ESPP shares are not in it; they count in Other income.',
  },
  {
    key: 'investment_income',
    label: 'Investment income',
    color: ENTITY.investmentIncome,
    // INVESTMENT_KEYS: the engine's gross-income components, the ESPP gain components aside.
    description:
      "The year's dividends, interest and capital gains, from its tax inputs on Taxes → Inputs. " +
      'Capital gains on ESPP shares are not in it; they count in Other income.',
  },
  // The BALANCING remainder of income (gross minus the named four): the Other gray.
  {
    key: 'other_income',
    label: 'Other income',
    color: ENTITY.otherIncome,
    // money_flow.py: it carries other_income_1099, the W-2's employer HSA, w2_other and the
    // ESPP gain components.
    description:
      'What is left of gross income once salary and bonus, RSU vests, ESPP and investment income are taken out — ' +
      "such as other 1099 income, the employer's HSA contribution and capital gains on ESPP shares.",
  },
]

// Whose share is of which whole (spec review C5), never across the two windows above: the income
// column and the middle are the full year, each a share of Gross income; the fan and Saved are the
// matched months, each a share of what funds the fan, as are the fan's sources beside take-home.
// The estimate and the pay-without-spending terminal carry none.
const SHARE_OF_GROSS: ReadonlySet<MoneyFlowKind> = new Set<MoneyFlowKind>([
  'salary_and_bonus',
  'salary_person',
  ...SOURCES.map((source) => source.key),
  'taxes',
  'pre_tax_savings',
  'retained_equity',
  'take_home_cash',
])
const FAN_KINDS: ReadonlySet<MoneyFlowKind> = new Set<MoneyFlowKind>(['category', 'other_spend', 'saved'])
const SHARE_OF_FAN: ReadonlySet<MoneyFlowKind> = new Set<MoneyFlowKind>([...FAN_KINDS, 'refunds', 'drawdown'])

// The claim seed: every structural node this builder can emit, seeded UNCONDITIONALLY
// (a zero-omitted source or a surplus year's absent Drawdown must not change how a
// colliding category renders from one year to the next). OTHER_SPEND is deliberately NOT
// seeded — the fold entry claims through the same set in emission order, so a real
// category named 'Other' keeps its name and the fold wears the suffix. The SPLIT labels and
// the month-named estimate/terminal labels are dynamic and join the set per payload below.
const STRUCTURAL_NAMES = [
  GROSS,
  TAXES,
  PRE_TAX,
  RETAINED,
  TAKE_HOME,
  REFUNDS,
  SAVED,
  DRAWDOWN,
  SALARY,
  ...SOURCES.map((source) => source.label),
]

/** A depth-0 node before it is drawn: its label, figure, colour and words. */
interface SourceNode {
  label: string
  value: number
  color: string
  kind: MoneyFlowKind
  description: string
}

/** The depth-0 salary node(s): one per earner on a split payload, else the single node. */
function salaryNodes(flow: MoneyFlowOut): SourceNode[] {
  const people = flow.sources.salary_people
  if (people.length < 2) {
    return [
      {
        label: SALARY,
        value: Number(flow.sources.salary_and_bonus),
        color: ENTITY.salary,
        kind: 'salary_and_bonus',
        description: WORDS.salary,
      },
    ]
  }
  return people.map((person, index) => ({
    label: `${SALARY_PREFIX}${person.name}`,
    value: Number(person.amount),
    color: SALARY_TINTS[Math.min(index, SALARY_TINTS.length - 1)],
    kind: 'salary_person',
    description: WORDS.salaryOf(person.name),
  }))
}

// The Taxes node's per-jurisdiction lines (seven since the NIIT split), in the engine's
// own order (tax_keys): its notes, which the tooltip prints and the explain dialog lists.
const JURISDICTION_LINES: { key: keyof MoneyFlowOut['taxes']; label: string }[] = [
  { key: 'federal', label: 'Federal' },
  { key: 'state', label: 'State' },
  { key: 'medicare', label: 'Medicare' },
  { key: 'social_security', label: 'Social Security' },
  { key: 'disability', label: 'Disability' },
  { key: 'capital_gains', label: 'Capital gains' },
  { key: 'niit', label: 'NIIT' },
]

// Cent arithmetic on display floats (the spending sankey's constants): float dust must
// neither invent a node nor leak into a link, and sub-cent slivers are dropped — a
// zero-width link is tooltip noise (the vesting-tooltip lesson).
const A_CENT = 0.005
const cents = (value: number) => Math.round(value * 100) / 100

// --- the window's words (charts/windowWords.ts, shared with the Spending "Where … went" year;
// re-exported for the card's lede/footer and for tests) ------------------------------------

export { monthRuns, monthWords, runWords }
const firstOfMonth = (iso: string) => `${iso.slice(0, 7)}-01`

/** The estimate node's name (spec §C1): "Est. take-home, Sep–Dec" · "Est. take-home, Jan–Jul
 *  (before tracking)" — a run that ends before the book's first take-home month predates the
 *  book, so it is not "not entered" (nobody could have entered it). */
export function estimateNodeName(pending: readonly string[], trackingStart: string | null): string {
  const parts = monthRuns(pending).map(
    (run) =>
      `${runWords(run)}${trackingStart !== null && run[run.length - 1] < trackingStart ? ' (before tracking)' : ''}`,
  )
  return `Est. take-home, ${parts.join(', ')}`
}

type Nature = 'before' | 'current' | 'future' | 'missing'

/** Why each pending month has no take-home, grouped by run and nature. `todayIso` null = no
 *  clock: nothing is called unearned. */
export function estimateSentence(
  pending: readonly string[],
  trackingStart: string | null,
  todayIso: string | null,
): string {
  const current = todayIso === null ? null : firstOfMonth(todayIso)
  const natureOf = (month: string): Nature =>
    trackingStart !== null && month < trackingStart
      ? 'before'
      : current !== null && month === current
        ? 'current'
        : current !== null && month > current
          ? 'future'
          : 'missing'
  const groups: { nature: Nature; months: string[] }[] = []
  for (const run of monthRuns(pending)) {
    for (const month of run) {
      const nature = natureOf(month)
      const last = groups[groups.length - 1]
      const lastMonth = last?.months[last.months.length - 1]
      if (last !== undefined && last.nature === nature && lastMonth !== undefined && ordinal(month) === ordinal(lastMonth) + 1) {
        last.months.push(month)
      } else {
        groups.push({ nature, months: [month] })
      }
    }
  }
  return groups
    .map(({ nature, months }) => {
      const words = runWords(months)
      const plural = months.length > 1
      if (nature === 'before') {
        return `${words} ${plural ? 'predate' : 'predates'} tracking (it began ${trackingStart === null ? '' : formatMonth(trackingStart)})`
      }
      if (nature === 'current') return `${words} is still in progress`
      if (nature === 'future') return `${words} ${plural ? 'are' : 'is'} not earned yet`
      return `${words} ${plural ? 'have' : 'has'} no take-home entered`
    })
    .join('; ')
}

/** The pay-without-spending terminal: "Take-home, spending not entered (Feb–Mar)". */
export function unmatchedNodeName(months: readonly string[]): string {
  return `Take-home, spending not entered (${monthWords(months)})`
}

// --- the right-hand side -----------------------------------------------------------------

interface Slice {
  name: string
  value: number
  color: string
  kind: 'category' | 'other_spend'
  description: string
}

/** The fan's category slices: the fold's categories in fold order (positive totals only — a
 *  link cannot be negative; net refunds come back through the Refunds node), then the Other
 *  bucket of everything outside the fold. A payload from before the window carries no
 *  per-category totals: its own top-7 stands in, with `other_spend` added to Other — and it is
 *  folded by its own ranking even when the Spending fold is at hand, because that fold's
 *  category ids cannot name categories the payload never identified (the 2026-09-23 code
 *  review, 4: every category poured into Other). */
function fanSlices(flow: MoneyFlowOut, fold: CategoryFold | null, taken: Set<string>): Slice[] {
  const totals: MoneyFlowCategoryTotal[] =
    flow.category_totals ??
    flow.categories.map((category, index) => ({
      category_id: -(index + 1),
      name: category.name,
      kind: 'living',
      amount: category.amount,
    }))
  const byId = new Map(totals.map((total) => [total.category_id, total]))
  // Without the Spending page's fold (it loads beside this card), or with a payload whose
  // categories carry no ids, fold by the payload's own ranking through the SAME function —
  // biggest cents first, ties by name.
  const effective =
    fold !== null && flow.category_totals !== undefined
      ? fold
      : foldCategories(
          [...byId.entries()]
            .map(([id, total]) => ({ id, kind: total.kind, totalCents: toCents(total.amount), name: total.name }))
            .sort((a, b) => b.totalCents - a.totalCents || a.name.localeCompare(b.name)),
        )
  const slices: Slice[] = []
  const inFold = new Set<number>()
  for (const id of effective.ids) {
    const total = byId.get(id)
    if (total === undefined) continue
    inFold.add(id)
    const value = Number(total.amount)
    if (!(value >= A_CENT)) continue
    slices.push({
      name: claimNodeName(total.name, taken),
      value,
      color: foldColor(effective, id),
      kind: 'category',
      // Named as the user named it, not by its claimed node name.
      description: WORDS.category(total.name),
    })
  }
  let other = flow.category_totals === undefined && flow.other_spend !== null ? Number(flow.other_spend) : 0
  for (const [id, total] of byId) {
    if (inFold.has(id)) continue
    const value = Number(total.amount)
    if (value > 0) other += value
  }
  other = cents(other)
  if (other >= A_CENT) {
    slices.push({
      name: claimNodeName(OTHER_SPEND, taken),
      value: other,
      color: ENTITY.other,
      kind: 'other_spend',
      description: WORDS.other,
    })
  }
  return slices
}

/** Each node's share (spec review C5), in place; SHARE_OF_GROSS / SHARE_OF_FAN say whose whole is
 *  which. The year's nodes share Gross income as drawn. The fan's whole is the sum of the links into
 *  it, named by the nodes those links come from, in drawn order. Take-home cash funds the fan whole
 *  unless it also feeds the terminal; then only its matched months' part does, named by those months
 *  in the lede's words and parenthesised like the terminal's own name — "Take-home cash (Jan–May,
 *  Jul–Aug)" — so the runs never read as more sources after a ' + '. With no matched months to name
 *  that part by, the fan carries none. */
function assignShares(
  nodes: FlowNode[],
  links: readonly SankeyLink[],
  gross: number,
  takeHome: number,
  matchedMonths: readonly string[],
): void {
  for (const node of nodes) {
    if (!SHARE_OF_GROSS.has(node.kind)) continue
    const share = shareOf(node.value, gross, GROSS)
    if (share !== undefined) node.share = share
  }
  const fan = new Set(nodes.filter((node) => FAN_KINDS.has(node.kind)).map((node) => node.name))
  const centsIntoFan = (from?: string) =>
    links
      .filter((link) => fan.has(link.target) && (from === undefined || link.source === from))
      .reduce((acc, link) => acc + Math.round(link.value * 100), 0)
  const matchedWords = monthWords(matchedMonths)
  const takeHomePart =
    centsIntoFan(TAKE_HOME) === Math.round(takeHome * 100) ? TAKE_HOME : matchedWords === '' ? null : `${TAKE_HOME} (${matchedWords})`
  const funders = nodes
    .filter((node) => centsIntoFan(node.name) > 0)
    .map((node) => (node.name === TAKE_HOME ? takeHomePart : node.name))
  if (!funders.every((name): name is string => name !== null)) return
  const fanOf = wholeName(funders)
  const fanWhole = centsIntoFan() / 100
  for (const node of nodes) {
    if (!SHARE_OF_FAN.has(node.kind)) continue
    const share = shareOf(node.value, fanWhole, fanOf)
    if (share !== undefined) node.share = share
  }
}

export interface MoneyFlowOptions {
  /** The Spending page's category fold (charts/entities.ts categoryFold over the matrix);
   *  null = fold by the payload's own ranking. */
  fold?: CategoryFold | null
  /** The page's today, for the estimate's tooltip (in progress vs not yet earned). */
  todayIso?: string | null
}

/**
 * "Where the year's money went", 4 pinned columns (spec §5): sources → Gross income →
 * {Taxes, Pre-tax savings, Retained equity & other, Take-home cash, the estimate} → the
 * matched months' categories + Saved/Drawdown (+ the pay-without-spending terminal).
 * layoutIterations 0 makes data order the vertical order, so nodes are emitted column by
 * column. Null = the card renders the payload's reason (or its generic note) instead.
 */
export function moneyFlowOption(
  flow: MoneyFlowOut,
  { fold = null, todayIso = null }: MoneyFlowOptions = {},
): EChartsOption | null {
  if (!flow.renderable) return null
  const salary = salaryNodes(flow)
  const takeHome = Number(flow.take_home_cash)
  const saved = Number(flow.saved)
  // The fan's funding (spec §C1): the matched months' take-home. A payload from before the
  // window matched every entered month.
  const matched = Number(flow.take_home_matched ?? flow.take_home_cash)
  const refunds = Number(flow.refunds ?? '0')
  const unmatched = Number(flow.take_home_unmatched ?? '0')
  // Negative backstop (the paycheck sankey's refusal): the server refuses these itself,
  // but a negative ribbon must never be drawable from a payload that slipped through.
  // `saved` is exempt — it is signed by design and drawn as Drawdown below; so are the
  // category totals, whose negatives are the refunds. The salary TOTAL is checked alongside
  // the per-earner slices: the split can only reconcile to a number that is itself drawable.
  const structural = [
    flow.gross_income,
    flow.taxes.total,
    flow.pre_tax_savings,
    flow.take_home_cash,
    flow.retained_equity,
    flow.sources.salary_and_bonus,
    ...SOURCES.map((source) => flow.sources[source.key]),
    ...(flow.take_home_pending === undefined ? [] : [flow.take_home_pending]),
    ...(flow.take_home_matched === undefined ? [] : [flow.take_home_matched]),
    ...(flow.take_home_unmatched === undefined ? [] : [flow.take_home_unmatched]),
    ...(flow.refunds === undefined ? [] : [flow.refunds]),
    ...(flow.category_totals === undefined ? flow.categories.map((category) => category.amount) : []),
    ...(flow.other_spend === null ? [] : [flow.other_spend]),
  ].map(Number)
  if (structural.some((value) => !Number.isFinite(value) || value < 0)) return null
  if (salary.some((node) => !Number.isFinite(node.value) || node.value < 0)) return null
  // The fan's take-home share: what went to spending once Saved is set aside (all of it in a
  // deficit). Below zero the payload is torn — Saved claims money the window never had.
  const fromTakeHome = matched - Math.max(saved, 0)
  if (!Number.isFinite(saved) || fromTakeHome < -A_CENT) return null

  // The name-claim set (see STRUCTURAL_NAMES): category names pass through claimNodeName
  // so no node name can ever duplicate or cycle — echarts crashes on both, from inside
  // setOption, where the route boundary would blank the WHOLE Overview. The split labels
  // join the set because they carry USER TEXT on the left column: a spending category
  // spelled 'Salary — Sam' must wear the suffix, not take the node.
  const taken = new Set([...STRUCTURAL_NAMES, ...salary.map((node) => node.label)])

  const nodes: FlowNode[] = []
  const links: SankeyLink[] = []

  const sourceNodes: SourceNode[] = [
    ...salary,
    ...SOURCES.map((source) => ({
      label: source.label,
      value: Number(flow.sources[source.key]),
      color: source.color,
      kind: source.key,
      description: source.description,
    })),
  ]
  for (const source of sourceNodes) {
    if (source.value < A_CENT) continue
    nodes.push({
      name: source.label,
      value: source.value,
      depth: 0,
      itemStyle: { color: source.color },
      kind: source.kind,
      description: source.description,
    })
    links.push({ source: source.label, target: GROSS, value: source.value })
  }
  const gross = Number(flow.gross_income)
  if (links.length === 0 || gross < A_CENT) return null
  nodes.push({
    name: GROSS,
    value: gross,
    depth: 1,
    itemStyle: { color: ENTITY.structural },
    kind: 'gross_income',
    description: WORDS.gross,
  })

  // The middle column: tax on the one tax hue, pre-tax savings on the kept green, the
  // residual and take-home on the structural grey (neither is an entity of its own). The Taxes
  // node's notes are its per-jurisdiction lines, server figures verbatim: the tooltip prints
  // them under the total, and the explain dialog lists them.
  const taxLines = JURISDICTION_LINES.filter((line) => flow.taxes[line.key] !== undefined).map(
    (line) => `${line.label} ${formatCurrency(flow.taxes[line.key])}`,
  )
  const mid: { name: string; value: number; color: string; copy: Pick<FlowNode, 'kind' | 'description' | 'notes'> }[] = [
    {
      name: TAXES,
      value: Number(flow.taxes.total),
      color: ENTITY.tax,
      copy: { kind: 'taxes', description: WORDS.taxes, notes: taxLines },
    },
    {
      name: PRE_TAX,
      value: Number(flow.pre_tax_savings),
      color: ENTITY.preTaxSavings,
      copy: { kind: 'pre_tax_savings', description: WORDS.preTax },
    },
    {
      name: RETAINED,
      value: Number(flow.retained_equity),
      color: ENTITY.structural,
      copy: { kind: 'retained_equity', description: WORDS.retained },
    },
    { name: TAKE_HOME, value: takeHome, color: ENTITY.structural, copy: { kind: 'take_home_cash', description: WORDS.takeHome } },
  ]
  for (const { name, value, color, copy } of mid) {
    if (value < A_CENT) continue
    nodes.push({ name, value, depth: 2, itemStyle: { color }, ...copy })
    links.push({ source: GROSS, target: name, value })
  }

  // The take-home nobody has entered (honest-numbers spec §3, named by its months since
  // spec §C1): drawn beside take-home, muted like its neighbour (it IS take-home, just not
  // on record), dashed because it was computed rather than entered, and saying so on hover.
  const pending = Number(flow.take_home_pending ?? '0')
  const pendingMonths = flow.take_home_pending_months
  const entered = flow.take_home_months_entered ?? 12
  const missingCount = pendingMonths?.length ?? Math.max(0, 12 - entered)
  const pendingName =
    pendingMonths !== undefined && pendingMonths.length > 0
      ? estimateNodeName(pendingMonths, flow.tracking_start ?? null)
      : `Est. take-home (${missingCount} ${missingCount === 1 ? 'month' : 'months'})`
  const drawsPending = missingCount > 0 && pending >= A_CENT
  if (drawsPending) {
    // Claimed like any other name, but only when DRAWN: this label carries months, so it
    // changes from year to year — seeding it unconditionally would make a colliding
    // category's rendering depend on how much of the year is entered.
    taken.add(pendingName)
    // How the estimate was computed and why its months are missing, with the counts: the note
    // the tooltip prints under the figure and the explain dialog lists.
    const reasons = pendingMonths === undefined ? '' : estimateSentence(pendingMonths, flow.tracking_start ?? null, todayIso)
    const how =
      `Estimated: the average take-home of the ${entered} entered ${entered === 1 ? 'month' : 'months'} × ${missingCount}.` +
      (reasons === '' ? '' : ` ${reasons}.`) +
      ' Entering them replaces the estimate.'
    nodes.push({
      name: pendingName,
      value: cents(pending),
      depth: 2,
      itemStyle: { color: ENTITY.structural, borderColor: ENTITY.structural, borderWidth: 1, borderType: 'dashed' },
      kind: 'take_home_pending',
      description: WORDS.pending,
      notes: [how],
    })
    links.push({ source: GROSS, target: pendingName, value: cents(pending) })
  }

  // Pay without spending (spec §C1): its take-home ends on a named terminal, never inside
  // Saved. Its name carries months, so it joins the claim set only when drawn, and it joins
  // BEFORE the categories are claimed: a category spelled exactly like it must wear the suffix,
  // not take the name and leave two nodes called the same (the crash class above).
  const unmatchedMonths = flow.take_home_unmatched_months ?? []
  const unmatchedName = unmatchedNodeName(unmatchedMonths)
  const drawsUnmatched = unmatched >= A_CENT && unmatchedMonths.length > 0
  if (drawsUnmatched) taken.add(unmatchedName)

  // The fan's sources beside take-home: money that came back (a net-refund category), and
  // the Drawdown a deficit window needs. Each category is split pro-rata across all three —
  // money is fungible, and naming WHICH categories a refund or a drawdown funded would
  // fabricate causality.
  const deficit = saved <= -A_CENT
  const drawsRefunds = refunds >= A_CENT
  if (drawsRefunds) {
    nodes.push({
      name: REFUNDS,
      value: cents(refunds),
      depth: 2,
      itemStyle: { color: ENTITY.structural },
      kind: 'refunds',
      description: WORDS.refunds,
    })
  }
  // Hatched as well as red: the deficit red reads as the tax hue beside it (grammar DEFICIT_DECAL).
  if (deficit) {
    nodes.push({
      name: DRAWDOWN,
      value: cents(-saved),
      depth: 2,
      itemStyle: { color: ENTITY.deficit, decal: DEFICIT_DECAL },
      kind: 'drawdown',
      description: WORDS.drawdown,
    })
  }

  const slices = fanSlices(flow, fold, taken)
  // In whole cents and exact on both sides (grammar fanCents): every source's links sum to its
  // node and every category's to its own. Take-home goes LAST, so the biggest source absorbs
  // the rounding and the small ones are apportioned by largest remainder.
  const [viaRefunds, viaDrawdown, viaTakeHome] = fanCents(
    [
      drawsRefunds ? Math.round(refunds * 100) : 0,
      deficit ? Math.round(-saved * 100) : 0,
      Math.round(Math.max(fromTakeHome, 0) * 100),
    ],
    slices.map((slice) => Math.round(slice.value * 100)),
  )
  slices.forEach((slice, j) => {
    nodes.push({
      name: slice.name,
      value: slice.value,
      depth: 3,
      itemStyle: { color: slice.color },
      kind: slice.kind,
      description: slice.description,
    })
    // Sub-cent slivers never exist in whole cents; a zero share draws no link.
    if (viaTakeHome[j] > 0) links.push({ source: TAKE_HOME, target: slice.name, value: viaTakeHome[j] / 100 })
    if (viaRefunds[j] > 0) links.push({ source: REFUNDS, target: slice.name, value: viaRefunds[j] / 100 })
    if (viaDrawdown[j] > 0) links.push({ source: DRAWDOWN, target: slice.name, value: viaDrawdown[j] / 100 })
  })
  if (!deficit && saved >= A_CENT) {
    nodes.push({
      name: SAVED,
      value: saved,
      depth: 3,
      itemStyle: { color: ENTITY.saved },
      kind: 'saved',
      description: WORDS.saved,
    })
    links.push({ source: TAKE_HOME, target: SAVED, value: saved })
  }
  if (drawsUnmatched) {
    nodes.push({
      name: unmatchedName,
      value: cents(unmatched),
      depth: 3,
      itemStyle: { color: ENTITY.structural },
      kind: 'take_home_unmatched',
      description: WORDS.unmatched,
    })
    links.push({ source: TAKE_HOME, target: unmatchedName, value: cents(unmatched) })
  }

  // Each node's share of a whole in its own window: the year's of Gross income, the fan's of its funding.
  assignShares(nodes, links, gross, takeHome, flow.matched_months ?? [])

  // Every link says whose money it is and where it goes: the lead, then its target's words.
  const described = describeLinks(nodes, links)

  // The Taxes node alone gets an extended tooltip (spec §5: the jurisdictions, server
  // figures verbatim); the estimate, the refunds and the terminal say what they are; every
  // other node delegates to the shared factory so values can never drift from the page's
  // figures. The words are the DRAWN node's own — its notes, or its description — the same
  // fields the explain dialog reads, so the two can never say different things; plain text,
  // escaped here. (Refunds & credits prints its name raw, as it always has.)
  const base = makeSankeyTooltipFormatter(nodes, described)
  const drawn = new Map(nodes.map((node) => [node.name, node]))
  const notesOf = (name: string) => (drawn.get(name)?.notes ?? []).map(escapeHtml)
  const wordsOf = (name: string) => escapeHtml(drawn.get(name)?.description ?? '')
  // Branded like the factory it wraps: this composition IS the grammar's sankey tooltip
  // with a few nodes' extended bodies, and conformance keys on the brand (chart spec §17).
  const formatter = brandTooltip((params: unknown): string => {
    const p = (Array.isArray(params) ? params[0] : params) as { dataType?: string; name?: string } | null
    const node = p !== null && p.dataType !== 'edge' ? p.name : undefined
    if (node === TAXES) {
      return `<strong>${formatCurrency(flow.taxes.total)}</strong><br/>${TAXES}<br/>${notesOf(TAXES).join('<br/>')}`
    }
    if (drawsPending && node === pendingName) {
      return `<strong>${formatCurrency(cents(pending))}</strong><br/>${escapeHtml(pendingName)}<br/>${notesOf(pendingName).join(' ')}`
    }
    if (drawsUnmatched && node === unmatchedName) {
      return `<strong>${formatCurrency(cents(unmatched))}</strong><br/>${escapeHtml(unmatchedName)}<br/>${wordsOf(unmatchedName)}`
    }
    if (drawsRefunds && node === REFUNDS) {
      return `<strong>${formatCurrency(cents(refunds))}</strong><br/>${REFUNDS}<br/>${wordsOf(REFUNDS)}`
    }
    return base(params)
  })

  return {
    tooltip: { trigger: 'item', formatter },
    series: [{ ...SANKEY_MARKS, data: nodes, links: described }],
  }
}

/** The flow as a table (F12) — the same nodes and links the chart draws; a refused payload
 *  (or one the builder's own backstop refused) yields headers and no rows. */
export function moneyFlowCsv(flow: MoneyFlowOut, options: MoneyFlowOptions = {}): ExportTable {
  const option = moneyFlowOption(flow, options) as { series?: { data: SankeyNode[]; links: SankeyLink[] }[] } | null
  const series = option?.series?.[0]
  return series === undefined ? { headers: ['Kind', 'Source', 'Target', 'Value'], rows: [] } : sankeyCsv(series.data, series.links)
}
