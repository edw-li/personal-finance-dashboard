import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import PayDetails from '../components/spending/PayDetails'
import CategoryHistory from '../components/spending/CategoryHistory'
import { isPartialMonth } from '../charts/partial'
import { PencilLine } from 'lucide-react'
import { describeError } from '../api/client'
import { fetchMatrix, fetchYearly } from '../api/spending'
import { getSnapshot, markSeen, paintedBefore, setSnapshot } from '../api/snapshotCache'
import { SPENDING_SNAPSHOT, type SpendingSnapshot } from '../api/pageSnapshots'
import ChartCard, { type ChartCardHandle } from '../components/ChartCard'
import { useChartLink } from '../components/useChartLink'
import { SELECTION_UNITS, SHARE_OF } from '../charts/selectionUnits'
import ComparisonPicker from '../components/ComparisonPicker'
import CategoryChanges from '../components/spending/CategoryChanges'
import BreakdownLegend from '../components/spending/BreakdownLegend'
import type { EChartEventParams } from '../components/EChart'
import InfoHint from '../components/InfoHint'
import { FeedBanner } from '../components/shell/Feed'
import PageFrame from '../components/shell/PageFrame'
import { READOUT_BLOCK } from '../components/skeletonMetrics'
import TableScroll from '../components/TableScroll'
import ScopeBar from '../components/shell/ScopeBar'
import { useScopeCoverage } from '../components/shell/useScopeCoverage'
import { useScope } from '../components/shell/useScope'
import StatTile from '../components/StatTile'
import { flowTrend } from '../components/tileTrends'
import useSpendingEvidence from '../components/metrics/useSpendingEvidence'
import { REVIEW_LABELS } from '../api/monthReview'
import { LocalSectionNav, LocalSectionPanel, useLocalSections } from '../components/shell/LocalSections'
import type { ChartSelection } from '../types/metrics'
import SelectionDetail from '../components/details/SelectionDetail'
import { useArrivalValue } from '../components/useArrivalParam'
import { useChartDecals } from '../components/useChartDecals'
import Segmented from '../components/shell/Segmented'
import BudgetPanel from '../components/spending/BudgetPanel'
import TransactionsView from '../components/banktransactions/TransactionsView'
import type { TransactionState } from '../api/bankTransactions'
import { budgetsOver } from '../components/spending/budgetOver'
import {
  HEATMAP_MODES,
  categorySmallMultiplesOption,
  categoryTrendCsv,
  categoryTrendOption,
  heatmapCsv,
  heatmapOption,
  heatmapRows,
  monthPieCsv,
  monthPieLegend,
  monthPieOption,
  savingsRateCsv,
  savingsRateOption,
  smallMultiplesHeight,
  spendingBarsNotes,
  spendingBarsOption,
  spendingCsv,
} from '../components/spending/spendingChartOptions'
import type { HeatmapMode } from '../components/spending/spendingChartOptions'
import {
  spendingFlowPeriod,
  spendingSankeyCsv,
  spendingSankeyOption,
} from '../components/spending/spendingSankeyOptions'
import { EMPTY_FOLD, entityCssVar, foldCategories, foldColor, pickColors, rankCategories } from '../charts/entities'
import { partialFootnote, partlyEnteredMonths } from '../charts/partlyEntered'
import { resolvedWindow } from '../charts/timeZoom'
import type { RangeState, ZoomWindow } from '../charts/timeZoom'
import type { SpendingMatrix, SpendingYearly } from '../types/api'
import { formatCurrency, formatCurrencyWhole, formatMonth, formatPct, formatPoints, outflowsLine } from '../utils/format'
import { addMonths, currentMonthIso, todayIso } from '../utils/months'
import { categoryDeltas, hasVsBudget, monthMovers } from '../utils/spending'
import '../components/panels.css'
import '../theme/refined.css'
import './SpendingPage.css'

const MAX_TREND = 3
const TREND_HEIGHT = 260
const MOVERS_TOP = 5
// The body of the ghost that stands in for Overview's first card, "Monthly entries vs take-home",
// measured in Edge on production data (2026-12-16): the card is 425 tall without its legend readout
// row, less the 60 a ghost card draws around its body, plus that row. It was a bare 390, which stood
// 61px short of the card once the readout joined it, so the cards under it dropped as the page landed.
const MONTHLY_GHOST = 365 + READOUT_BLOCK
// The body of the Budgets view's one ghost card, measured in Edge on production data (2026-12-17): the
// loaded view is ONE card, 589 tall at 1600 (side by side, the five-row capped list, the meters' key on
// one line, "No budget yet" closed), less the 60 a ghost card draws around its body. It shared History's
// two ghosts before (390 + 260), which stood 786px where one 589px card lands (secondary tabs §0.6).
const BUDGETS_GHOST = 529
// The ghost of the Transactions view: its one card, the list's own skeleton height plus its head.
const TRANSACTIONS_GHOST = 380
const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'trends', label: 'Trends' },
  { id: 'budgets', label: 'Budgets' },
  { id: 'history', label: 'History' },
  { id: 'transactions', label: 'Transactions' },
] as const
const TRANSACTION_STATES: readonly TransactionState[] = ['all', 'unplaced', 'counted', 'not_counted']

// Spending UP is BAD: the glyph carries which way the number moved, the colour whether
// that is good — StatTile's decoupled delta grammar, table-cell sized. Null (no month to
// compare against) and a flat cent both read as a dash.
function moverCell(delta: number | null) {
  if (delta === null || Math.abs(delta) < 0.005) return '—'
  const up = delta > 0
  return (
    <span className={up ? 'delta-negative' : 'delta-positive'}>
      <span role="img" aria-label={up ? 'Increase' : 'Decrease'}>{up ? '▲ ' : '▼ '}</span>
      {formatCurrency(Math.abs(delta))}
    </span>
  )
}

// One key for the page (api/pageSnapshots, where Overview seeds the very same pair from its own).
const SNAPSHOT_KEY = SPENDING_SNAPSHOT

// Default trend pick — the single biggest all-time category (the fold's own ranking,
// charts/entities.ts). Extracted from load()'s .then so a cache-seeded mount derives the
// same default (spec §1).
function defaultTrend(m: SpendingMatrix): { categoryId: number }[] {
  if (m.categories.length === 0) return []
  const [biggest] = rankCategories(m)
  return biggest === undefined ? [] : [{ categoryId: biggest.id }]
}

/** A tile's second line against the month before (2026-09-25 polish spec §4.4): "▲ 2.8 pts vs Jun",
 *  "▼ $859 vs Jun" — the glyph carries the direction, so `change` words the difference unsigned; up is
 *  good for both, so the tone follows it — "same as Jun" under `flat`, "No Jun to compare" when that month
 *  has no comparable figure, and `missing` when this month has none of its own. */
function versusMonthBefore(
  current: string | null,
  previous: string | null,
  previousMonth: string,
  change: (difference: number) => string,
  flat: number,
  missing: string,
): { text: string; tone: 'positive' | 'negative' | 'neutral' } {
  const name = formatMonth(previousMonth).slice(0, 3)
  if (current === null) return { text: missing, tone: 'neutral' }
  if (previous === null) return { text: `No ${name} to compare`, tone: 'neutral' }
  const difference = Number(current) - Number(previous)
  if (Math.abs(difference) < flat) return { text: `same as ${name}`, tone: 'neutral' }
  return { text: `${change(Math.abs(difference))} vs ${name}`, tone: difference > 0 ? 'positive' : 'negative' }
}

/** The comparison's count — "1 eligible month" for the history's first month, never "1 … months". */
function eligibleMonths(count: number): string {
  return `${count} eligible ${count === 1 ? 'month' : 'months'}`
}

/** The Living spending tile's line (2026-09-25 polish review): the month's other outflows in the
 *  Review's own words (utils/format outflowsLine); nothing on a payload without the two series. */
function otherOutflows(tax: string | undefined, transfers: string | undefined): string | undefined {
  return tax === undefined && transfers === undefined ? undefined : outflowsLine(tax, transfers)
}

export default function SpendingPage() {
  const views = useLocalSections(SECTIONS, 'overview', { resolveLegacy: ({ searchParams, hash }) => searchParams.has('trend') ? 'trends' : hash.includes('budget') ? 'budgets' : undefined })
  const cached = getSnapshot<SpendingSnapshot>(SNAPSHOT_KEY)
  const [matrix, setMatrix] = useState<SpendingMatrix | null>(cached?.matrix ?? null)
  const [yearly, setYearly] = useState<SpendingYearly | null>(cached?.yearly ?? null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // The SECOND feed's own failure (2026-09-09 audit item 10): the matrix owns the frame, so
  // a yearly rollup that 500s banners itself over charts that are perfectly fine.
  const [yearlyError, setYearlyError] = useState<string | null>(null)
  // What the page is actually SHOWING — the revalidation skip in load() is judged against
  // this, never the cache, so a feed that failed cannot be stranded by an identical payload
  // (NetWorthPage's `shown` precedent).
  const shown = useRef<SpendingSnapshot | null>(cached ?? null)
  const comparisonCard = useRef<ChartCardHandle>(null)
  const historyInspector = useRef<HTMLDivElement>(null)
  const categoryGrid = useRef<ChartCardHandle>(null)
  const revealComparison = useRef(false)
  const [trend, setTrend] = useState<{ categoryId: number }[]>(() =>
    cached ? defaultTrend(cached.matrix) : [],
  )
  // ?trend=<slug> — the palette's category entries pick that category's trend (spec §9).
  // Matched on the SLUG the API also hands the palette, never on a name: a rename must not
  // break a deep link. A retired category simply finds nothing and the trend is left alone.
  const arriveOnTrend = useCallback(
    (slug: string) => {
      // Nothing to resolve the slug against yet — hold the param and answer again when
      // the matrix lands (useArrivalValue's "not yet" contract).
      if (!matrix) return false
      const category = matrix.categories.find((c) => c.slug === slug)
      if (category) {
        revealComparison.current = true
        setTrend([{ categoryId: category.id }])
      }
      return true
    },
    [matrix],
  )
  useArrivalValue('trend', arriveOnTrend)
  // Wait for the destination tab to be visible and its scroll restoration to finish.
  // Editing the comparison itself should never move focus away from the picker.
  useEffect(() => {
    if (!revealComparison.current || views.section !== 'trends') return
    const frame = requestAnimationFrame(() => {
      revealComparison.current = false
      comparisonCard.current?.reveal()
    })
    return () => cancelAnimationFrame(frame)
  }, [trend, views.section])
  // false once a revalidation actually CHANGES the data — charts may animate again. A seed from
  // Overview that this page has not painted yet counts as an arrival (paintedBefore), so the
  // seeded first visit plays the entrance once and shows no skeleton.
  const [fromCache, setFromCache] = useState(() => paintedBefore(SNAPSHOT_KEY))
  // Month drill-in and time window both live in the shared scope now (2026-09-03 shell
  // spec §6): the URL is the source of truth and the sticky ScopeBar writes it, so a drill
  // stays shareable and Overview can still link straight into one. `scope.month` is the
  // app's YYYY-MM-01 month currency (the URL carries the short YYYY-MM, and a legacy
  // YYYY-MM-DD deep link is accepted and rewritten). Month STRING, never an index: a
  // refetch that reshapes the month list cannot mis-target, and a month that vanished (or
  // a garbled param) falls back to the all-months view through the indexOf guard below.
  const { scope, setScope } = useScope({ range: true, month: true })
  const [params, setParams] = useSearchParams()
  const categoryParam = params.get('category')
  const categoryId = categoryParam === null ? undefined : Number(categoryParam)
  const inspectCategory = (id: number, month: string, section: 'budgets' | 'history' = 'history') => {
    const next = new URLSearchParams(params)
    next.set('category', String(id))
    next.set('month', month.slice(0, 7))
    next.set('section', section)
    setParams(next, { replace: section === views.section, preventScrollReset: true })
  }
  const detailMonth = scope.month
  // The Transactions view's filters (spending-from-transactions spec §12): ?state= and ?category=, the
  // latter the page's one category. All is the address without a state.
  const stateParam = params.get('state')
  const transactionState: TransactionState = TRANSACTION_STATES.find((s) => s === stateParam) ?? 'all'
  // An id as the server writes one, digits only: '', '0', '1e3' and ' 4 ' are no category.
  const transactionCategory = categoryParam !== null && /^[1-9]\d*$/.test(categoryParam) ? Number(categoryParam) : null
  const setTransactionParam = (key: 'state' | 'category', value: string | null) => {
    const next = new URLSearchParams(params)
    if (value === null) next.delete(key)
    else next.set(key, value)
    setParams(next, { replace: true, preventScrollReset: true })
  }
  // replace, not push: setScope's drill-param convention — Back should leave the page,
  // not unwind every pie the user peeked at.
  const setDetailMonth = (month: string | null) => setScope({ month })
  // The page's time window, applied to the three time charts together (bars, savings
  // rate, category trends — one month axis, one answer), PLUS any manual ctrl+wheel
  // window mirrored back from a chart's datazoom event (2026-08-25 spec §2e) — so
  // rebuilds and same-axis siblings keep the wander. A chip pick arrives through the URL
  // as a fresh {preset} with no window: the snap-back contract, unchanged. The heatmap
  // stays whole. Adopted with the adjust-during-render idiom, never a setState in an
  // effect body (CategoriesPanel's precedent).
  const [range, setRange] = useState<RangeState>({ preset: scope.range })
  if (scope.range !== range.preset) setRange({ preset: scope.range })
  // Legend picks, mirrored from legendselectchanged and fed back via legend.selected —
  // a refetch/notMerge rebuild no longer resets toggles (the budget-line reset bug).
  const [legendSelected, setLegendSelected] = useState<Record<string, boolean>>({})
  // MERGED, never replaced: echarts hands over the FIRING chart's whole name→shown map,
  // and these charts carry different series, so replacing would let a toggle on the
  // trends chart resurrect a series hidden on the bars. A stale key is inert in
  // legend.selected (echarts ignores names no series claims), so merging is the safe way.
  const onLegendChange = (selected: Record<string, boolean>) =>
    setLegendSelected((current) => ({ ...current, ...selected }))
  const onZoomWindow = (nextWindow: ZoomWindow) =>
    setRange((current) => ({ preset: current.preset, window: nextWindow }))
  // The flow card's window. Month follows the month being LOOKED AT (drill-aware, the
  // movers' rule below); Year re-slices the SAME looked-at month's year from the rollup
  // — both datasources are already on the page, so the toggle never refetches.
  const [flowMode, setFlowMode] = useState<'month' | 'year'>('month')
  // F1: the heatmap's reading of its own cells, and whether the categories that never spent
  // a cent take up rows. Card-local — neither belongs in the shared URL scope.
  const [heatmapMode, setHeatmapMode] = useState<HeatmapMode>('row')
  const [showDormant, setShowDormant] = useState(false)
  const [trendOrder, setTrendOrder] = useState('increase')
  const [plotWidth, setPlotWidth] = useState(0)
  // Instance handle for the bars chart so heatmap hover can dispatch highlights into it.

  // Promise callbacks, no setState in the effect's synchronous body
  // (react-hooks/set-state-in-effect) — same shape as NetWorthPage.
  const load = useCallback(() => {
    // Whatever the key held has now been on screen: a seed the revalidation fails to replace
    // must not replay the arrival on the next visit.
    markSeen(SNAPSHOT_KEY)
    // allSettled, never all: the two feeds answer INDEPENDENTLY (2026-09-09 audit item 10).
    // One rejection used to reject the pair, so a 500 on the yearly rollup blanked every
    // chart the matrix had already paid for — and printed the server's own detail instead.
    Promise.allSettled([fetchMatrix(), fetchYearly()])
      .then(([matrixResult, yearlyResult]) => {
        // Both nouns are the page's own words: `errorDetail` keeps a 5xx body out of the UI.
        setError(
          matrixResult.status === 'rejected'
            ? describeError(matrixResult.reason, 'spending')
            : null,
        )
        setYearlyError(
          yearlyResult.status === 'rejected'
            ? describeError(yearlyResult.reason, 'the yearly rollup')
            : null,
        )
        if (yearlyResult.status === 'rejected') {
          // The rollup card goes quiet rather than standing there with empty columns, and
          // `shown` goes with it: it records what is RENDERED, and half a snapshot is not —
          // left standing, the identical-payload skip below would strand the card hidden the
          // next time the pair answers with exactly what the failed load never got to show.
          setYearly(null)
          shown.current = null
        }
        if (matrixResult.status === 'rejected') return
        const m = matrixResult.value
        const seedTrend = () =>
          setTrend((current) =>
            current.length > 0 || m.categories.length === 0 ? current : defaultTrend(m),
          )
        if (yearlyResult.status === 'rejected') {
          // Charts only — and nothing is cached, because half a pair is not a snapshot
          // anything may be painted from later.
          setFromCache(false)
          setMatrix(m)
          seedTrend()
          return
        }
        const snapshot: SpendingSnapshot = { matrix: m, yearly: yearlyResult.value }
        setSnapshot(SNAPSHOT_KEY, snapshot)
        // Identical payload: nothing re-renders, the charts stay still (spec §1) — judged
        // against the RENDERED snapshot, never the cache (see `shown`).
        if (shown.current !== null && JSON.stringify(shown.current) === JSON.stringify(snapshot))
          return
        shown.current = snapshot
        setFromCache(false)
        setMatrix(m)
        setYearly(yearlyResult.value)
        seedTrend()
      })
      .finally(() => setLoading(false))
  }, [])

  // The BANNER's retry, and deliberately not `load`: the matrix on screen answered, and
  // re-fetching it would repaint charts that never failed (its payload is a fresh object, and
  // `shown` is null while the pair is broken, so the identical-payload skip cannot catch it).
  // On success the pair is whole again, so the cache and `shown` are written from the matrix
  // already in hand.
  const retryYearly = useCallback(() => {
    setLoading(true)
    setYearlyError(null)
    fetchYearly()
      .then((y) => {
        setYearly(y)
        if (matrix === null) return // nothing on screen to pair it with
        const snapshot: SpendingSnapshot = { matrix, yearly: y }
        setSnapshot(SNAPSHOT_KEY, snapshot)
        shown.current = snapshot
      })
      .catch((err: unknown) => setYearlyError(describeError(err, 'the yearly rollup')))
      .finally(() => setLoading(false))
  }, [matrix])

  // Mount fetch is covered by useState's initial `true`; Retry flips these itself.
  const beginLoad = () => {
    setLoading(true)
    setError(null)
    setYearlyError(null)
  }

  useEffect(() => {
    load()
  }, [load])

  const monthLabels = useMemo(() => matrix?.months.map(formatMonth) ?? [], [matrix])
  // The month in progress is drawn as such on the bars and the heatmap (2026-09-23 spec §C5):
  // judged against the product's today, hatched or faded by Appearance › Chart patterns.
  const today = todayIso()
  const patterns = useChartDecals()
  // A month whose spending is only partly entered keeps the partial look after it has ended
  // (2026-09-23 spec §T12) — `time.flows_due` from the coverage the scope row fetches and hands up,
  // never a second request (useScopeCoverage: an identical answer rebuilds no chart option).
  const { coverage, onCoverage, flowsDue } = useScopeCoverage()
  // The month the Budget card opens on with nothing picked (its own rule, a pin after a write
  // included): the scope row's default month on the Budgets view (2026-09-23 spec §T8).
  // undefined until the card has said (the scope row stands in its newest covered month).
  const [budgetsMonth, setBudgetsMonth] = useState<string | null | undefined>(undefined)
  // The month a budget write pinned the Budget card to (null when none): the one input of the
  // card's month the page does not hold, said up by the card for its Budgets tab badge.
  const [budgetsPinned, setBudgetsPinned] = useState<string | null>(null)
  // Their '*' on that month, said in words under each card (the 2026-09-23 code review, 13) —
  // in progress, partly entered, or both.
  const footnote = matrix === null ? null : partialFootnote(matrix.months, today, partlyEnteredMonths(flowsDue))

  // The all-time ranking decides the fold — every category colour on this page — AND the
  // heatmap row order (biggest at top). ONE ranking, shared with the Overview money flow
  // (charts/entities.ts, 2026-09-23 spec §C2), so a category is the same colour everywhere.
  const ranked = useMemo(() => (matrix ? rankCategories(matrix) : []), [matrix])
  const fold = useMemo(() => (matrix ? foldCategories(ranked) : EMPTY_FOLD), [matrix, ranked])

  const nameById = useMemo(
    () => new Map((matrix?.categories ?? []).map((c) => [c.id, c.name])),
    [matrix],
  )

  // Shared by the bars, the drill-in pie, and the heatmap->bars highlight mapping: index in
  // this array IS the bar seriesIndex (the fold's own order — its colours ride in `fold`).
  const topIds = fold.ids

  // Heatmap row order (biggest all-time at top); row index -> category id, needed by
  // the heatmap option and by the hover mapping onto bar segments.
  const heatmapOrder = useMemo(() => ranked.map((t) => t.id), [ranked])

  // Resolved target for EChart's animated zoom path — memoized so the wrapper's
  // fingerprint compare runs only when the window can actually have moved.
  const zoomWindow = useMemo(
    () => (matrix === null ? undefined : resolvedWindow(matrix.months, range)),
    [matrix, range],
  )

  const barsOption = useMemo(
    () =>
      matrix === null
        ? null
        : spendingBarsOption({
            matrix, fold, nameById, monthLabels, range, selected: legendSelected, todayIso: today, patterns, flowsDue,
          }),
    [matrix, fold, nameById, monthLabels, range, legendSelected, today, patterns, flowsDue],
  )

  const detailIndex = useMemo(
    () => (matrix && detailMonth ? matrix.months.indexOf(detailMonth) : -1),
    [matrix, detailMonth],
  )
  const activeDetail = detailIndex >= 0

  // The page's FOCUSED month: the drilled month when the pie is open, the latest month
  // otherwise. The movers, the flow card and the Budget card all read it, so drilling a
  // month on the top chart moves the whole page's "what happened here" together.
  // The page's month with nothing picked (its last complete month) — the Budget card's last-resort
  // opening month too, which must never be a pick (2026-09-23 spec §T8; spec re-check R1).
  const restingIndex = matrix ? (matrix.default_month !== undefined ? matrix.months.indexOf(matrix.default_month ?? '') : matrix.months.length - 1) : -1
  const focusIndex = matrix ? (activeDetail ? detailIndex : restingIndex) : -1
  const focusMonth = matrix?.months[focusIndex]
  const [payOpen, setPayOpen] = useState(false)
  const evidence = useSpendingEvidence(focusMonth, matrix)
  const movers = useMemo(
    () => (matrix ? monthMovers(matrix, focusIndex, MOVERS_TOP) : []),
    [matrix, focusIndex],
  )
  // The vs-budget column exists only when SOME mover has a budget that month — an
  // all-dashes column would be noise on an unbudgeted page.
  const showVsBudget = hasVsBudget(movers)
  const { instanceRef: barsChartRef, row: categoryRow, fromChart: previewBar, clearChart: clearBar } = useChartLink<number>(movers)
  const otherIndex = topIds.length
  function categoryPreview(id: number) {
    const index = topIds.indexOf(id)
    const seriesIndex = index < 0 ? otherIndex : index
    // Several categories can share the chart's Other series. Only the source row
    // owns the preview. The series index identifies where to draw it on the chart.
    return categoryRow(id, { seriesIndex, dataIndex: focusIndex })
  }

  const flowPeriod = useMemo(
    () => spendingFlowPeriod(matrix, yearly, fold, focusIndex, flowMode),
    [matrix, yearly, fold, focusIndex, flowMode],
  )
  const flowOption = useMemo(
    () => (flowPeriod === null ? null : spendingSankeyOption(flowPeriod)),
    [flowPeriod],
  )

  const periodSelection = useCallback((index: number): ChartSelection | null => {
    if (!matrix || index < 0 || index >= matrix.months.length) return null
    const selectedMonth = matrix.months[index]
    return { kind: 'period', id: `spending:${selectedMonth}`, period: selectedMonth, label: formatMonth(selectedMonth), scope: 'Household',
      values: [{ label: 'Living spending', value: matrix.living_total?.[index] ?? null, unit: 'USD' },
        { label: 'Tax paid from take-home', value: matrix.tax_total?.[index] ?? null, unit: 'USD' },
        { label: 'Transfers', value: matrix.transfer_total?.[index] ?? null, unit: 'USD' },
        { label: 'All category entries', value: matrix.totals[index], unit: 'USD' },
        { label: 'Take-home pay', value: matrix.net_pay[index], unit: 'USD' }],
      source: { href: `/update?month=${selectedMonth}&step=spending`, label: 'Open monthly entries' },
      context: { month: selectedMonth, definition: 'All-category chart; living, tax and transfers are identified separately.' },
    }
  }, [matrix])
  // The bars' tooltip head names a month under way or partly entered; their explain dialog notes it in the
  // same words (review round 3). Only theirs: the savings rate's tooltip draws every month whole.
  const barsSelection = useCallback((index: number) => {
    const selection = periodSelection(index)
    return selection?.kind === 'period' ? { ...selection, ...spendingBarsNotes(selection.period, { todayIso: today, flowsDue }) } : selection
  }, [periodSelection, today, flowsDue])
  const selectedPeriod = useMemo(() => activeDetail ? barsSelection(detailIndex) : null, [activeDetail, detailIndex, barsSelection])

  // The heatmap's rows: the page's all-time order minus dormant categories unless asked
  // for. `visible` is what both the option and the hover -> bar mapping index by.
  const heatRows = useMemo(
    () =>
      matrix === null
        ? { visible: [] as number[], dormant: [] as number[] }
        : heatmapRows(matrix, heatmapOrder, showDormant),
    [matrix, heatmapOrder, showDormant],
  )

  // Heatmap cell -> the EXACT bar segment it corresponds to: the category's own series
  // when it made the top fold, the "Other" stack segment when folded. seriesIndex is
  // positional in barsOption.series — kept in lockstep by both deriving from topIds.
  const handleHeatmapHover = (params: EChartEventParams) => {
    if (!matrix || params.seriesType !== 'heatmap') return
    if (!Array.isArray(params.value)) return
    const [col, row] = params.value as [number, number, number]
    const categoryId = heatRows.visible[row]
    if (categoryId === undefined) return
    const top = topIds.indexOf(categoryId)
    barsChartRef.current?.dispatchAction({
      type: 'highlight',
      seriesIndex: top >= 0 ? top : topIds.length,
      dataIndex: col,
    })
  }

  const handleHeatmapHoverEnd = () => {
    // Downplay every stack series — cheaper than tracking which one lit up, and a
    // harmless no-op when nothing is highlighted (or the pie is showing).
    barsChartRef.current?.dispatchAction({
      type: 'downplay',
      seriesIndex: Array.from({ length: topIds.length + 1 }, (_, i) => i),
    })
  }

  const historyId = categoryId !== undefined && heatRows.visible.includes(categoryId) ? categoryId : heatRows.visible[0]
  const historyMonth = matrix?.months[focusIndex]
  const hasBudget = matrix?.categories.some(c => c.id === historyId && c.is_active)
    && matrix.series.find(s => s.category_id === historyId)?.budgets[focusIndex] != null
  const historyProgress = flowsDue?.find(flow => flow.month === historyMonth)?.spending
  const historyBadge = historyMonth && isPartialMonth(historyMonth, today) ? 'Month to date'
    : historyProgress === 'partial' ? 'Partly entered' : historyProgress === 'missing' ? 'Not entered yet' : null
  const heatmapOpt = useMemo(
    () =>
      matrix === null
        ? null
        : heatmapOption({
            matrix, order: heatRows.visible, nameById, monthLabels, mode: heatmapMode, todayIso: today, patterns, flowsDue,
            selected: historyId !== undefined && historyMonth ? { categoryId: historyId, month: historyMonth } : undefined,
          }),
    [matrix, heatRows, nameById, monthLabels, heatmapMode, today, patterns, flowsDue, historyId, historyMonth],
  )

  const savingsOption = useMemo(
    () => (matrix === null ? null : savingsRateOption({ matrix, monthLabels, range })),
    [matrix, monthLabels, range],
  )

  const trendOpt = useMemo(
    () =>
      matrix === null
        ? null
        : categoryTrendOption({ matrix, trend, fold, nameById, monthLabels, range, selected: legendSelected }),
    [matrix, trend, fold, nameById, monthLabels, range, legendSelected],
  )

  const deltas = useMemo(() => matrix ? categoryDeltas(matrix, focusIndex) : [], [matrix, focusIndex])
  const details = useMemo(() => new Map(deltas.map(row => [row.categoryId, row])), [deltas])
  const miniOrder = useMemo(() => [...heatmapOrder].sort((a, b) => {
    if (trendOrder === 'name') return (nameById.get(a) ?? '').localeCompare(nameById.get(b) ?? '')
    const metric = (id: number) => trendOrder === 'amount' ? details.get(id)?.value : details.get(id)?.deltaPrior
    const x = metric(a), y = metric(b)
    return x == null || y == null ? Number(x == null) - Number(y == null) : trendOrder === 'decrease' ? x - y : y - x
  }), [details, heatmapOrder, nameById, trendOrder])
  const smallMultiples = useMemo(() => {
    if (!matrix) return null
    const captions = new Map(miniOrder.map(id => {
      const item = details.get(id), change = item?.deltaPrior
      return [id, item ? `${formatCurrencyWhole(item.value)} · ${change == null ? '—' : (change > 0 ? '+' : '') + formatCurrencyWhole(change)}` : 'No entry']
    }))
    return categorySmallMultiplesOption({ matrix, order: miniOrder, fold, nameById, monthLabels, width: plotWidth, captions })
  }, [matrix, miniOrder, fold, nameById, monthLabels, plotWidth, details])

  const compareCategory = (categoryId: number) => {
    categoryGrid.current?.collapse()
    revealComparison.current = true
    setTrend([{ categoryId }])
    const name = nameById.get(categoryId)
    if (name) onLegendChange({ [name]: true, [`${name} budget`]: true })
    if (views.section !== 'trends') views.setSection('trends')
  }
  // The picked lines' colours — the chips' borders read the SAME map the chart does.
  const trendColors = useMemo(() => pickColors(trend.map((t) => t.categoryId), fold), [trend, fold])

  // KPI row: the VIEWED month (the drilled one while the pie is open, the latest month
  // otherwise — focusIndex, the movers' and the flow card's own rule) + the trailing-12
  // average ending there. Drilling a month must move the whole page's answer together: a
  // header still reading the latest month beside cards reading June was the 2026-09-04
  // smoke's one lie.
  const kpis = useMemo(() => {
    if (!matrix || matrix.months.length === 0 || focusIndex < 0) return null
    // A6: a month no category reported (cashflow-only) is ABSENT, not a $0 month — it
    // must not dilute the average. totals[] itself carries "0.00" for such months (the
    // server sums over an empty set), so enteredness is judged on the SERIES — the same
    // rule filledMonths uses for the ribbon below.
    // The calendar month before, for the two tiles' second lines (spec §4.4) — absent from the matrix,
    // or unentered there, it has no figure to compare with. Its savings rate counts only where the
    // server calls it comparable (eligible_savings: a closed month with take-home — never a month still
    // in review, nor a pay-only month's 100%); an older payload without the list compares as before.
    const previousMonth = addMonths(matrix.months[focusIndex], -1)
    const previousIndex = matrix.months.indexOf(previousMonth)
    const previousComparable = previousIndex >= 0 && (matrix.eligible_savings?.[previousIndex] ?? true)
    return {
      month: matrix.months[focusIndex],
      total: matrix.living_total?.[focusIndex] ?? null,
      average: matrix.comparison_average?.[focusIndex] ?? null,
      savings: matrix.savings_rate[focusIndex],
      netPay: matrix.net_pay[focusIndex],
      previousMonth,
      previousSavings: previousComparable ? matrix.savings_rate[previousIndex] : null,
      previousNetPay: previousIndex < 0 ? null : matrix.net_pay[previousIndex],
    }
  }, [matrix, focusIndex])
  // The two tiles' second lines against the month before (spec §4.4): points for the rate, whole
  // dollars for the pay. The rate has no figure of its own on a month with no take-home — or on an
  // ENTERED $0, which is a figure, so it is not called missing.
  const savingsLine = kpis && versusMonthBefore(kpis.savings, kpis.previousSavings, kpis.previousMonth, (d) => formatPoints(d * 100), 0.0005,
    kpis.netPay === null ? 'no take-home entered' : '$0 take-home')
  const netPayLine = kpis && versusMonthBefore(kpis.netPay, kpis.previousNetPay, kpis.previousMonth, formatCurrencyWhole, 0.005, 'no take-home entered')
  // The compared month's review state — the tile's badge when it is not closed (T3).
  const reviewState = matrix?.review_state?.[focusIndex]

  // What each ribbon chip PRINTS. Which months are entered is the ScopeBar's own business
  // (it reads /coverage for the two-tone chips); this page contributes only the figure —
  // that month's total spend — so the ribbon answers "how much" without a second fetch.
  const ribbonFigures = useMemo(
    () =>
      matrix === null
        ? undefined
        : Object.fromEntries(matrix.months.map((m, i) => [m, `${formatCurrency(matrix.living_total?.[i])} living`])),
    [matrix],
  )

  // The non-living categories, named once for the two full-history surfaces (spec §1): the
  // heatmap draws every row while the rollup's living total leaves these out, and a
  // difference like that has to be said out loud rather than discovered.
  const nonLiving = useMemo(
    () => (matrix?.categories ?? []).filter((category) => category.kind !== 'living'),
    [matrix],
  )

  const priorName = focusMonth ? formatMonth(addMonths(focusMonth, -1)) : 'prior month'
  const comparisonStatus = [focusIndex, focusMonth && matrix ? matrix.months.indexOf(addMonths(focusMonth, -1)) : -1]
    .map(i => {
      const state = matrix?.review_state?.[i]
      return state && state !== 'closed' ? `${monthLabels[i]} · ${REVIEW_LABELS[state]}` : null
    })
  const entries = focusMonth && <Link to={`/update?month=${focusMonth}&step=spending`} target="_blank" rel="noopener">
    Open {formatMonth(focusMonth)} entries ↗<span className="visually-hidden"> in a new tab</span>
  </Link>
  const defaultMonth = views.section === 'budgets' ? budgetsMonth : matrix === null ? undefined : (matrix.default_month ?? null)
  const editMonth = detailMonth ?? defaultMonth
  // The Budgets tab's "N over" (2026-12-16 secondary tabs §5): the card's own count, by the card's
  // own rule over the same matrix (the object the card renders from) and the card's pin. Silent
  // while the matrix or the coverage that says whether the month is entered is still loading,
  // and for a month whose spending is not entered.
  const over = matrix === null || coverage === null
    ? null
    : budgetsOver(matrix, { monthIndex: activeDetail ? detailIndex : null, pinned: budgetsPinned, defaultIndex: restingIndex, flowsDue, currentMonth: currentMonthIso(), today })
  const tabBadges = over !== null && over.entered && over.over > 0 ? {
    budgets: {
      text: `${over.over} over`,
      tone: 'warn' as const,
      description: `${over.over} budgeted ${over.over === 1 ? 'category' : 'categories'} over in ${formatMonth(over.month)}`,
    },
  } : undefined
  return (
    <div className="page spending-page refined-page">
      <PageFrame
        title="Spending"
        sections={<LocalSectionNav state={views} label="Spending views" badges={tabBadges} />}
        actions={
          <Link className="button button-primary" to={editMonth ? `/update?month=${editMonth}&step=spending` : '/update?step=spending'}>
            <PencilLine size={15} aria-hidden="true" /> {editMonth ? `Enter ${formatMonth(editMonth)} spending` : 'Enter month'}
          </Link>
        }
        // The Transactions view steps its own months, bounded by the transactions it has; the ribbon and
        // the range are the other views' controls.
        scopeRow={views.section === 'transactions' ? undefined : (
          <ScopeBar
            // The window applies to the time charts on Overview and Trends only (L5): Budgets
            // reads the ribbon's month and History declares "Full recorded history".
            range={views.section === 'overview' || views.section === 'trends'}
            onCoverage={onCoverage}
            month={{
              mode: 'view',
              figures: ribbonFigures,
              editHref: (month) => `/update?month=${month}&step=spending`,
              // The month on screen with nothing picked (2026-09-23 spec §T8): the last complete
              // month, or on Budgets the card's own month — what Edit opens and Back returns to.
              defaultMonth,
              // Named only when there is one: a book with no complete month yet goes "Back to
              // latest" — the page as it opens (code review minor 2).
              backLabel:
                views.section !== 'budgets' && matrix?.default_month != null ? 'Back to last complete month' : undefined,
            }}
          />
        )}
        resource={{
          status: matrix === null ? (error !== null ? 'error' : 'loading') : 'ready',
          error,
          busy: loading,
          fromCache,
          retry: () => {
            beginLoad()
            load()
          },
        }}
        skeleton={{
          tiles: views.section === 'overview' ? { count: 4, steady: true, className: 'metric-strip' } : 0,
          cards: views.section === 'trends'
            ? [{ span: 6, height: 300 }, { span: 6, height: 300 }]
            : views.section === 'budgets'
              ? [{ span: 12, height: BUDGETS_GHOST }]
              : views.section === 'transactions'
                ? [{ span: 12, height: TRANSACTIONS_GHOST }]
                : [{ span: 12, height: views.section === 'overview' ? MONTHLY_GHOST : 390 }, { span: 12, height: 260 }],
        }}
      >
        {/* The secondary feed's own alert (2026-09-09 audit item 10) — at the top of the
            page, where the card it speaks for is missing from the bottom of it. */}
        <FeedBanner error={yearlyError} retry={retryYearly} retryLabel="Retry the yearly rollup" />
        <LocalSectionPanel state={views} section="overview">
        <FeedBanner error={evidence.error} />
        {kpis && (
          // Steady: shared title and delta dimensions keep the row's height across selected months.
          <div className="kpi-row kpi-row-steady metric-strip">
            <StatTile
              label={`Living spending — ${formatMonth(kpis.month)}`}
              // The figure Overview's living-spending tile carries here when it is the same month's
              // (shell/figureTravel compares the strings).
              travel="spending"
              value={formatCurrency(kpis.total)}
              // T3 (2026-09-13 audit): the month's other outflows are this tile's own second line — tax
              // and transfers, only the ones it had, whole dollars, one line at 1440 (2026-09-25 spec §4.3;
              // the cash total, = living + tax, ran it to two). The review state is its badge (closed =
              // nothing to flag). Neutral tone — a split, not a judgment.
              delta={otherOutflows(matrix?.tax_total?.[focusIndex], matrix?.transfer_total?.[focusIndex])}
              tone="neutral"
              // Its twelve months through the viewed one, from the series the figure is read from.
              trend={matrix?.living_total ? flowTrend(matrix.months, matrix.living_total, focusIndex) : undefined}
              badge={reviewState !== undefined && reviewState !== 'closed' ? REVIEW_LABELS[reviewState] : undefined}
              hint="Living categories only. Tax paid from take-home and transfers are shown separately."
              evidence={evidence.metric('living_spending')}
            />
            <StatTile
              label="Previous 12 months"
              value={formatCurrency(kpis.average)}
              hint="Mean living spending in eligible months within the previous 12 calendar months, excluding this month. Missing months do not pull older entries into the comparison."
              delta={eligibleMonths(matrix?.comparison_count?.[focusIndex] ?? evidence.data?.comparison.window?.included.length ?? 0)}
              evidence={evidence.data?.comparison}
            />
            <StatTile
              label="Savings rate — cash"
              value={kpis.savings === null ? '—' : formatPct(kpis.savings, { signed: false })}
              delta={savingsLine?.text}
              tone={savingsLine?.tone}
              hint="(net pay − living spend − tax paid) ÷ net pay for the viewed month. Payroll deductions are not in this one — the Savings rate chart on Trends draws both readings."
              evidence={evidence.metric('cash_savings_rate')}
            />
            <StatTile
              label="Net pay"
              value={formatCurrency(kpis.netPay)}
              delta={netPayLine?.text}
              tone={netPayLine?.tone}
              trend={matrix ? flowTrend(matrix.months, matrix.net_pay, focusIndex) : undefined}
              hint="Net pay recorded for this month. Check connected deposits or correct this month’s pay in Pay details."
              badge={<button type="button" className="pay-toggle" aria-expanded={payOpen}
                onClick={() => setPayOpen(open => !open)}>{payOpen ? 'Hide details' : 'Pay details'}</button>}
              evidence={evidence.metric('net_pay')}
            />
          </div>
        )}

        {payOpen && kpis && views.section === 'overview' && <PayDetails key={kpis.month} month={kpis.month}
          categories={matrix?.categories ?? []} onSaved={load} />}

        <div className="card-grid">
          <ChartCard
            inlineTools
            scrollLegend
            title={`Monthly entries vs take-home — top ${topIds.length} categories + other`}
            hint="All categories are stacked here, including living, tax and transfers. Select a month to open its separate totals, breakdown and source entries. Sustainable spend is based on your investable assets and withdrawal-rate setting."
            ariaLabel="Stacked bar chart of all monthly category entries under the net-pay line"
            option={barsOption}
            empty="No spending recorded yet — enter a month to begin."
            exportName="spending"
            csv={matrix === null ? undefined : () => spendingCsv(matrix, topIds, nameById, { todayIso: today, flowsDue })}
            height={340}
            zoomable
            group="spending"
            selectionAdapter={params => typeof params.dataIndex === 'number' ? barsSelection(params.dataIndex) : null}
            rowSelection={(_, index) => barsSelection(index)}
            selection={selectedPeriod}
            onSelectionChange={selected => { if (selected?.kind === 'period') setDetailMonth(selected.period); else if (selected === null) setDetailMonth(null) }}
            renderSelection={selected => {
              const index = selected.kind === 'period' && matrix ? matrix.months.indexOf(selected.period) : -1
              return <><SelectionDetail selection={selected} chartTitle="Monthly category entries" />{matrix && index >= 0 && <ChartCard
                title={`${selected.label} breakdown`} hint="Positive categories make up this donut. Refunds are included in the totals above."
                ariaLabel={`Donut chart of ${selected.label} categories`} option={monthPieOption(matrix, fold, index, { compact: true })}
                empty="No positive category amounts to draw." exportName={`spending-breakdown-${matrix.months[index]}`} selectionUnit={SELECTION_UNITS.spendingMonthPie} shareOf={SHARE_OF.spendingMonthPie}
                csv={() => monthPieCsv(matrix, fold, index)} height={240}
                // W7: names beside the chart instead of leader labels that truncate in the dock.
                aside={<BreakdownLegend rows={monthPieLegend(matrix, fold, index)} label={`${selected.label} breakdown legend`} />} />}</>
            }}
            instanceRef={barsChartRef}
            onHover={({ seriesIndex }) => previewBar(
              seriesIndex === undefined ? undefined : topIds[seriesIndex],
            )}
            onHoverEnd={clearBar}
            onLegendChange={onLegendChange}
            // The legend row reads the stack; at rest the latest month, or the month open in detail.
            readout={{ rest: activeDetail ? detailIndex : null }}
            onDataZoom={onZoomWindow}
            zoomWindow={zoomWindow}
            actions={
              /* The drill-in's way back. It stays here beside the pie it undoes, where the
                 eye already is — the scope row's "Back to latest" chip clears the same
                 selection from the other end. */
              activeDetail ? (
                <button className="button" onClick={() => setDetailMonth(null)}>
                  All months
                </button>
              ) : undefined
            }
            // "Select a month" is the hint's own sentence (2026-12-15 calmer chart cards); what stays in view
            // changes with the data: the partial-month footnote and the selected month's figures.
            footer={
              footnote !== null || (activeDetail && matrix) ? (
                <>
                  {footnote !== null && <p className="drill-hint">{footnote}</p>}
                  {activeDetail && matrix && (
                    <p className="drill-hint">
                      Total {formatCurrency(matrix.totals[detailIndex])} · Net pay{' '}
                      {formatCurrency(matrix.net_pay[detailIndex])} · Cash savings{' '}
                      {matrix.savings_rate[detailIndex] === null
                        ? '—'
                        : formatPct(matrix.savings_rate[detailIndex], { signed: false })}{' '}
                      · Selected month. Choose another bar to compare.
                    </p>
                  )}
                </>
              ) : undefined
            }
          />

          {movers.length > 0 && (
            <div className="card span-12 spending-movers">
              <h2 className="eyebrow">
                What changed — {monthLabels[focusIndex]}
                <InfoHint text="The month's biggest category moves, versus the prior calendar month where both entries exist and each category's eligible average in the previous 12 calendar months." />
              </h2>
              <TableScroll label="Category changes">
                <table className="data-table" data-linked-rows="">
                  <thead>
                    <tr>
                      <th className="col-identity">Category</th>
                      <th className="num">{monthLabels[focusIndex]}</th>
                      <th className="num">
                        vs {priorName}
                      </th>
                      <th className="num">vs 12-mo avg</th>
                      {showVsBudget && <th className="num">vs budget</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {movers.map((m) => (
                      <tr key={m.categoryId} {...categoryPreview(m.categoryId)}>
                        <td className="col-identity">
                          <span className="spending-category-key" aria-hidden="true"
                            style={{ background: entityCssVar(foldColor(fold, m.categoryId)) }} />
                          <button type="button" className="row-toggle" onClick={() => compareCategory(m.categoryId)}>
                            {nameById.get(m.categoryId) ?? String(m.categoryId)}
                          </button>
                        </td>
                        <td className="num">{formatCurrency(m.value)}</td>
                        <td className="num">{moverCell(m.deltaPrior)}</td>
                        <td className="num">{moverCell(m.deltaAvg)}</td>
                        {showVsBudget && <td className="num">{moverCell(m.deltaBudget)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
              <p className="drill-hint">
                The {MOVERS_TOP} biggest category moves for the month above — drill into a
                month on the top chart to see its movers instead. Select a category to open Trends.
              </p>
            </div>
          )}

          {flowPeriod && (
            <ChartCard
              inlineTools
              title={`Where ${flowPeriod.label} went`}
              hint="Net pay fanned out across the period's categories, wearing the stacked chart's colors; green Saved is what was left. A deficit period adds a hatched red Drawdown source covering the overspend. Hover a node to trace its flows; drill a month on the top chart and this card follows it. Year covers only the months with both take-home and spending entered, so its Saved matches the Overview's cash saved: transfers stay out, and a category whose refunds outweighed its spending flows in as Refunds & credits."
              ariaLabel={`Sankey flow of where ${flowPeriod.label} went, from net pay into categories and savings`}
              // A year short of twelve matched months says which months it is (2026-09-23 spec
              // §C1): its Saved is the Overview's cash saved over those same months.
              lede={flowPeriod.window && !flowPeriod.window.fullYear ? 'Months with take-home and spending entered' : undefined}
              option={flowOption}
              empty={
                flowPeriod.empty ??
                (flowPeriod.netPay === null
                  ? `Enter net pay for ${flowPeriod.label} to see the flow.`
                  : `No flow to draw for ${flowPeriod.label}.`)
              }
              exportName={`spending-flow-${flowPeriod.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
              selectionUnit={SELECTION_UNITS.spendingSankey}
              csv={() => spendingSankeyCsv(flowPeriod)}
              height={320}
              controls={
                <Segmented
                  variant="toggle"
                  size="sm"
                  ariaLabel="Flow window"
                  options={[
                    { value: 'month', label: 'Month' },
                    { value: 'year', label: 'Year' },
                  ]}
                  value={flowMode}
                  onChange={setFlowMode}
                />
              }
              // What the year's window leaves out, named like the Overview money flow's. How to use the
              // flow is standing copy, in the hint (2026-12-15 calmer chart cards).
              footer={
                flowPeriod.window?.spendingLeftOut || flowPeriod.window?.takeHomeLeftOut ? (
                  <>
                    {flowPeriod.window?.spendingLeftOut && <p className="drill-hint">{flowPeriod.window.spendingLeftOut}</p>}
                    {flowPeriod.window?.takeHomeLeftOut && <p className="drill-hint">{flowPeriod.window.takeHomeLeftOut}</p>}
                  </>
                ) : undefined
              }
            />
          )}

        </div>
        </LocalSectionPanel>
        <LocalSectionPanel state={views} section="budgets" className="card-grid">
          {/* onBudgetsChanged = the page's refetch: a saved budget re-draws the meters, the
              chart reference lines and the movers column together, from one matrix. The card
              reads the URL's month when there is one and otherwise opens where the budgets are
              (2026-09-23 spec §B5); the page's focus month is only its last resort. */}
          {matrix && (
            <BudgetPanel
              matrix={matrix}
              monthIndex={activeDetail ? detailIndex : null}
              defaultIndex={restingIndex}
              onViewMonth={setDetailMonth}
              selectedCategory={categoryId}
              onHistory={(id, month) => {
                if (heatRows.dormant.includes(id)) setShowDormant(true)
                inspectCategory(id, month)
              }}
              onBudgetsChanged={load}
              // A partly entered or missing month reads as such, never as a complete month under
              // budget (2026-09-23 spec §T12).
              flowsDue={flowsDue}
              onDefaultMonth={setBudgetsMonth}
              onBudgetMonthPinned={setBudgetsPinned}
            />
          )}
        </LocalSectionPanel>
        <LocalSectionPanel state={views} section="trends" className="card-grid spending-trends">

          <ChartCard
            inlineTools
            title="Savings rate"
            hint="Two readings of the same month. Total counts the payroll deductions — 401(k), ESPP, HSA — that never reach your take-home; Cash is what was left of the paycheck: (net pay − living spend − tax paid) ÷ net pay. Transfers to your own accounts are not counted as money gone; tax payments are, on both lines. Above the zero line you saved, below it you overspent."
            ariaLabel="Line chart of the monthly total and cash savings rates around a zero baseline"
            option={savingsOption}
            empty="No months entered yet."
            exportName="savings-rate"
            csv={matrix === null ? undefined : () => savingsRateCsv(matrix)}
            height={TREND_HEIGHT}
            zoomable
            group="spending"
            onDataZoom={onZoomWindow}
            zoomWindow={zoomWindow}
            selectionAdapter={params => typeof params.dataIndex === 'number' ? periodSelection(params.dataIndex) : null}
            rowSelection={(_, index) => periodSelection(index)}
          />

          <section className="card span-6 category-changes">
            <h2 className="eyebrow">Category changes</h2>
            <CategoryChanges rows={deltas} names={nameById} month={monthLabels[focusIndex] ?? 'No month selected'}
              prior={priorName} status={comparisonStatus} onPick={compareCategory} />
            {entries}
          </section>

          <ChartCard
            ref={comparisonCard}
            inlineTools
            span={6}
            title="Compare categories"
            scrollLegend
            hint="Compare up to three categories on the same scale. A dashed step line shows the budget for each category that has one."
            ariaLabel="Line chart of the selected categories’ monthly spend with their budgets"
            option={trendOpt}
            empty={`Pick up to ${MAX_TREND} categories.`}
            exportName="category-trends"
            independentLines
            selectionUnit={SELECTION_UNITS.spendingTrends}
            csv={matrix === null ? undefined : () => categoryTrendCsv(matrix, trend, nameById)}
            height={TREND_HEIGHT}
            zoomable
            group="spending"
            onLegendChange={onLegendChange}
            onDataZoom={onZoomWindow}
            zoomWindow={zoomWindow}
            lede={<ComparisonPicker noun="category" limit={MAX_TREND}
              options={(matrix?.categories ?? []).map(c => ({
                id: c.id, name: c.name, color: entityCssVar(trendColors.get(c.id) ?? foldColor(fold, c.id)),
              }))} selected={trend.map(t => t.categoryId)}
              onChange={ids => setTrend(ids.map(categoryId => ({ categoryId })))} />}
          />

          {/* This grid always covers the full history. Only the comparison above shares the savings chart's zoom. */}
          <ChartCard
            ref={categoryGrid}
            inlineTools
            title="All categories"
            hint="Each category has its own scale. Compare the shapes over time, or select a category to see its history in Compare categories."
            ariaLabel="Small multiples: every spending category’s monthly history as its own tiny line"
            option={smallMultiples}
            empty="No months entered yet."
            exportName="all-categories"
            selectionUnit={SELECTION_UNITS.spendingTrends}
            csv={matrix === null ? undefined : () => categoryTrendCsv(matrix, miniOrder.map(categoryId => ({ categoryId })), nameById)}
            height={smallMultiplesHeight(miniOrder.length, plotWidth)}
            onWidth={setPlotWidth}
            onClick={p => {
              const i = p.seriesIndex ?? (p as { componentIndex?: number }).componentIndex
              if (i !== undefined && miniOrder[i] !== undefined) compareCategory(miniOrder[i])
            }}
            controls={
              <div className="change-tools category-grid-tools">
                <select className="field-input" aria-label="Order category charts" value={trendOrder} onChange={e => setTrendOrder(e.target.value)}>
                  <option value="increase">Largest increase</option><option value="decrease">Largest decrease</option>
                  <option value="amount">Highest spending</option><option value="name">Alphabetical</option>
                </select>
                <select className="field-input" aria-label="Open category history" value="" onChange={e => compareCategory(Number(e.target.value))}>
                  <option disabled value="">Open a category…</option>
                  {miniOrder.map(id => <option key={id} value={id}>{nameById.get(id)}</option>)}
                </select>
              </div>
            }
            lede={`${monthLabels[focusIndex] ?? 'No entries'} · amount and change vs ${priorName}. Each chart has its own scale.`}
          />
        </LocalSectionPanel>
        <LocalSectionPanel state={views} section="history" className="card-grid">
          <ChartCard
            title="Month × category heatmap"
            inlineTools
            independentRangeLabel="Full recorded history"
            hint="Row: each category on its own 0 → max scale. vs average: orange = above its trailing 12-month average, blue = below (blank until six prior months exist). Absolute: one shared dollar scale. Blank cells have no entry — or, in vs average, too little history to compare. Select a colored cell to see its amount and month. Rows are ordered by all-time total; categories that never spent are hidden until asked for."
            ariaLabel="Heatmap of spend per category per month"
            option={heatmapOpt}
            empty="No months entered yet."
            exportName="spending-heatmap"
            selectionUnit={SELECTION_UNITS.spendingHeatmap}
            csv={matrix === null ? undefined : () => heatmapCsv(matrix, heatmapOrder, nameById, { todayIso: today, flowsDue })}
            height={Math.max(332, heatRows.visible.length * 24 + 142)}
            onClick={params => {
              if (!matrix || !Array.isArray(params.value)) return
              const [column, row] = params.value as number[]
              const id = heatRows.visible[row]
              if (id === undefined || !matrix.months[column]) return
              inspectCategory(id, matrix.months[column])
              requestAnimationFrame(() => {
                const detail = historyInspector.current
                if (detail && detail.getBoundingClientRect().top >= window.innerHeight) {
                  detail.scrollIntoView?.({ block: 'nearest' })
                }
              })
            }}
            aside={matrix && historyMonth && historyId !== undefined ? <div ref={historyInspector} className="history-inspector">
              <select className="field-input" aria-label="Inspect category" value={historyId}
                onChange={event => inspectCategory(Number(event.target.value), historyMonth)}>
                {heatRows.visible.map(id => <option key={id} value={id}>{nameById.get(id)}</option>)}
              </select>
              <CategoryHistory matrix={matrix} categoryId={historyId} index={focusIndex} partial={historyBadge}
                onInspect={(id, month) => inspectCategory(id, month)}>
                <Link className="button" to={`/update?month=${historyMonth}&step=spending`}>Open monthly entries</Link>
                {hasBudget &&
                  <button className="button" type="button" onClick={() => inspectCategory(historyId, historyMonth, 'budgets')}>View budget →</button>}
              </CategoryHistory>
            </div> : undefined}
            onHover={handleHeatmapHover}
            onHoverEnd={handleHeatmapHoverEnd}
            controls={
              <Segmented
                variant="toggle"
                size="sm"
                ariaLabel="Heatmap scale"
                options={HEATMAP_MODES}
                value={heatmapMode}
                onChange={setHeatmapMode}
              />
            }
            actions={
              heatRows.dormant.length > 0 ? (
                <button
                  type="button"
                  className="button"
                  aria-pressed={showDormant}
                  onClick={() => setShowDormant((open) => !open)}
                >
                  {showDormant ? 'Hide' : 'Show'} {heatRows.dormant.length} dormant
                </button>
              ) : undefined
            }
            // What a blank cell means is standing copy, in the hint (2026-12-15 calmer chart cards); the
            // partial-month footnote and the rows that are not living spend change with the data.
            footer={
              !heatmapOpt || (footnote === null && nonLiving.length === 0) ? undefined : (
                <>
                  {footnote !== null && <p className="drill-hint">{footnote}</p>}
                  {nonLiving.length > 0 && (
                    <p className="drill-hint">
                      Not living spend:{' '}
                      {nonLiving.map((category) => `${category.name} (${category.kind})`).join(' · ')} —
                      these rows are drawn here, but the savings figures and the year's living
                      total leave them out.
                    </p>
                  )}
                </>
              )
            }
          />

          {/* Absent, never empty-columned: with no rollup on hand the card would be a
              header over a table of dashes (2026-09-09 audit item 10). */}
          {yearly !== null && (
          <div className="card span-12">
            <h2 className="eyebrow">
              Yearly rollups
              <InfoHint text="Category totals per calendar year, with Total and Net pay, over every month that has anything entered. Living spend, Tax paid, Transfers and both savings rates cover only the months with BOTH spending and net pay — the Months matched row counts them, which is why those four need not add up to Total." />
            </h2>
            <TableScroll label="Yearly rollups" className="yearly-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col" className="col-identity">Category</th>
                    {yearly?.years.map((y) => (
                      <th scope="col" key={y.year} className="num">
                        {y.year}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix?.categories.map((category) => (
                    <tr key={category.id}>
                      <td className="col-identity">
                        {category.name}
                        {/* The kind is the REASON this row is missing from living spend, so
                            it belongs on the same line as the numbers (spec §1). */}
                        {category.kind !== 'living' && (
                          <>
                            {' '}
                            <span className="badge">{category.kind}</span>
                          </>
                        )}
                      </td>
                      {yearly?.years.map((y) => {
                        const cell = y.by_category.find((c) => c.category_id === category.id)
                        return (
                          <td key={y.year} className="num">
                            {formatCurrency(cell?.total ?? null)}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
                {/* Keep all eight summary rows in the scroll flow. TableScroll pins a single footer. */}
                <tbody aria-label="Annual totals and savings">
                  <tr>
                    <td className="col-identity">Living spend</td>
                    {yearly?.years.map((y) => (
                      <td key={y.year} className="num">
                        {formatCurrency(y.living_total)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="col-identity">Tax paid</td>
                    {yearly?.years.map((y) => (
                      <td key={y.year} className="num">
                        {formatCurrency(y.tax_total)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="col-identity">Transfers</td>
                    {yearly?.years.map((y) => (
                      <td key={y.year} className="num">
                        {formatCurrency(y.transfer_total)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="col-identity" style={{ fontWeight: 600 }}>Total</td>
                    {yearly?.years.map((y) => (
                      <td key={y.year} className="num" style={{ fontWeight: 600 }}>
                        {formatCurrency(y.total)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="col-identity">Net pay</td>
                    {yearly?.years.map((y) => (
                      <td key={y.year} className="num">
                        {formatCurrency(y.net_pay_total)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="col-identity">Savings rate — total</td>
                    {yearly?.years.map((y) => (
                      <td key={y.year} className="num">
                        {formatPct(y.total_savings_rate, { signed: false })}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="col-identity">Savings rate — cash</td>
                    {yearly?.years.map((y) => (
                      <td key={y.year} className="num">
                        {formatPct(y.savings_rate, { signed: false })}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="col-identity">Months matched</td>
                    {yearly?.years.map((y) => (
                      <td key={y.year} className="num">
                        {y.months_matched ?? '—'}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </TableScroll>
          </div>
          )}
        </LocalSectionPanel>
        {/* Not kept mounted: the list is read fresh on every visit (spec §9.8), and a hidden one would
            re-read for every month the other views drill into. */}
        <LocalSectionPanel state={views} section="transactions" className="card-grid" keepMounted={false}>
          <TransactionsView
            month={scope.month}
            onMonth={(month) => setScope({ month })}
            state={transactionState}
            onState={(state) => setTransactionParam('state', state === 'all' ? null : state)}
            categoryId={transactionCategory}
            onCategoryId={(id) => setTransactionParam('category', id === null ? null : String(id))}
            categories={matrix?.categories ?? []}
          />
        </LocalSectionPanel>
      </PageFrame>
    </div>
  )
}
