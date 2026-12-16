import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CalendarClock, ChartNoAxesCombined, CircleAlert, ClipboardCheck, DatabaseBackup, FileText, RefreshCw } from 'lucide-react'
import CalendarSourceIcon from '../components/calendar/CalendarSourceIcon'
import { Link, NavLink } from 'react-router-dom'
import { fetchCalendar } from '../api/calendar'
import { fetchCoverage } from '../api/coverage'
import { fetchLots } from '../api/espp'
import { fetchSummary, fetchTimeseries } from '../api/netWorth'
import type { OwnerScope } from '../api/netWorth'
import type { ChartSelection } from '../types/metrics'
import { fetchMoneyFlow } from '../api/overview'
import { fetchDividends, fetchHistory, fetchHoldings } from '../api/portfolio'
import { fetchMatrix, fetchYearly } from '../api/spending'
import { fetchSystemStatus } from '../api/system'
import { fetchAllTaxSummaries, fetchTaxYears } from '../api/taxes'
import { getSnapshot, setSnapshot } from '../api/snapshotCache'
import { seedNetWorth, seedSpending } from '../api/pageSnapshots'
import { categoryFold } from '../charts/entities'
import { partialFootnote, partlyEnteredMonths } from '../charts/partlyEntered'
import ChartCard from '../components/ChartCard'
import { SELECTION_UNITS } from '../charts/selectionUnits'
import InfoHint from '../components/InfoHint'
import { chipAmount, eventKey } from '../components/calendar/calendarView'
import { attentionItems, reviewAttentionItems, type AttentionItem } from '../components/overview/attention'
import DataStatusCard from '../components/overview/DataStatusCard'
import { netWorthComponents } from '../components/overview/netWorthReceipt'
import { netWorthHeadline, receiptAsOf, recordedSentence } from '../components/networth/headline'
import { currentSnapshotMonth } from '../components/networth/snapshotStates'
import { useTaxDrift } from '../components/overview/taxDrift'
import { GhostTile, SkeletonCard } from '../components/PageSkeleton'
import MoneyFlowCard from '../components/overview/MoneyFlowCard'
import {
  UP_NEXT_WINDOW_DAYS,
  type UpNextMoney,
  rankUpNext,
  upNextMoney,
  upNextWindow,
} from '../components/overview/upNext'
import { windowWords, ytdStats } from '../components/overview/ytd'
import {
  netWorthTrendCsv,
  netWorthTrendNotes,
  netWorthTrendOption,
  notEnteredMonths,
  pickTaxSummary,
  RECENT_SPEND_MONTHS,
  recentSpendCsv,
  recentSpendNotes,
  recentSpendOption,
  spendStats,
} from '../components/overview/overviewChartOptions'
import { performanceLede } from '../components/portfolio/benchmarkLede'
import PerformanceLede from '../components/portfolio/PerformanceLede'
import {
  liveFromHoldings,
  portfolioHistoryCsv,
  portfolioHistoryOption,
  weeklyLabelCapacity,
} from '../components/portfolio/historyChartOptions'
import PageFrame from '../components/shell/PageFrame'
import ScopeBar, { HOUSEHOLD_SNAPSHOT } from '../components/shell/ScopeBar'
import { useFigureTravel } from '../components/shell/figureTravel'
import { useScope } from '../components/shell/useScope'
import { useChartLink } from '../components/useChartLink'
import type { EChartEventParams } from '../components/EChart'
import { useChartDecals } from '../components/useChartDecals'
import StatTile from '../components/StatTile'
import { balanceTrend, portfolioTrend, spendTrend, taxSplit } from '../components/tileTrends'
import useOverviewResource from '../components/overview/useOverviewResource'
import useSpendingEvidence from '../components/metrics/useSpendingEvidence'
import { FeedBanner } from '../components/shell/Feed'
import { metricReceipt } from '../utils/metricReceipt'
import { REVIEW_LABELS } from '../api/monthReview'
import OverviewFocus, { ChartFacts, type OverviewChart } from '../components/overview/OverviewFocus'
import type { OverviewView } from '../components/overview/customizeReflow'
import OverviewChanges from '../components/overview/OverviewChanges'
import OverviewCustomize from '../components/overview/OverviewCustomize'
import { childRects, deeperSpans, flipChildren } from '../components/overview/customizeReflow'
import { useAssistantView } from '../components/assistant/viewState'
import { DEFAULT_OVERVIEW_LAYOUT } from '../prefs/overviewLayout'
import type { OverviewLayout } from '../prefs/overviewLayout'
import { getLocal, setLocal, subscribe } from '../prefs/prefsStore'
import type {
  CalendarEvent,
  CalendarLiving,
  CoverageOut,
  DividendOut,
  EsppLotsResponse,
  HoldingsResponse,
  HouseholdOut,
  MoneyFlowOut,
  NetWorthSummary,
  NetWorthTimeseries,
  PortfolioHistory,
  SpendingMatrix,
  SpendingYearly,
  SystemStatus,
  TaxSummariesOut,
  TaxYearOut,
} from '../types/api'
import { formatCurrency, formatCurrencyWhole, formatDate, formatMonth, formatPct } from '../utils/format'
import { dayChangeLabel } from '../utils/staleness'
import { currentYear, todayIso } from '../utils/months'
import { toneOf } from '../utils/tone'
import '../components/panels.css'
import '../theme/refined.css'
import './OverviewPage.css'

// The complete data shape is assembled from four independent coherent groups:
// wealth, investments, spending/review, and planning. Each group updates its related
// figures together; the render uses Partial<OverviewData> as other groups arrive or fail.
interface OverviewData {
  summary: NetWorthSummary
  ts: NetWorthTimeseries
  holdings: HoldingsResponse
  history: PortfolioHistory
  matrix: SpendingMatrix
  taxes: TaxSummariesOut
  // Planning sources feed attention checks. The YTD rollup joins the independently
  // loaded wealth, spending and investment groups only when its inputs are present.
  lots: EsppLotsResponse
  taxYears: TaxYearOut[]
  yearly: SpendingYearly
  dividends: DividendOut[]
  system: SystemStatus
  // Coverage updates with the spending matrix and yearly rollup, so spending figures
  // and their completeness/window labels come from the same group refresh.
  coverage: CoverageOut
}

/** StatTile's delta grammar for a savings rate: above zero the household kept money,
 *  below it the household overspent. Shared by the two branches of the Saved row. */
function rateTone(rate: string): string {
  const value = Number(rate)
  return value > 0 ? 'delta-positive' : value < 0 ? 'delta-negative' : ''
}

// Keyed by the fetch parameters, like every other page's: an owner scope is a DIFFERENT
// snapshot, and one key for all of them would paint the wrong person's numbers.
// The spending group's matrix and rollup are Spending's own pair, asked for the same way, so a
// fresh answer seeds that page too (api/pageSnapshots): its first visit paints at once.
const loadSpending = async () => {
  const [matrix, yearly, coverage] = await Promise.all([fetchMatrix(), fetchYearly(), fetchCoverage()])
  seedSpending({ matrix, yearly })
  return { matrix, yearly, coverage }
}
const loadPlanning = async () => { const [taxes, lots, taxYears, system] = await Promise.all([fetchAllTaxSummaries(), fetchLots(), fetchTaxYears(), fetchSystemStatus()]); return { taxes, lots, taxYears, system } }

// The two feeds with no owner dimension server-side. Under an owner scope their cards say
// so, rather than letting the chip imply a filter that never ran.
const SPENDING_HINT =
  "Living spending for the latest eligible month, compared with eligible months within the previous 12 calendar months. Tax paid from take-home and transfers are separate."
const PERFORMANCE_HINT =
  "Portfolio value vs cost basis, checkpointed weekly after Monday's close; the pinging dot is live. Same deposits in VOO invests every inferred contribution in VOO as it lands — the fair comparison, and the line above the chart states the gap since the first checkpoint."

// The up-next window slides with the calendar day — key it by today so a date rollover
// misses cleanly instead of painting yesterday's window.
function upNextKey(): string {
  return `overview:upnext:${todayIso()}`
}

// The up-next card's one read (2026-09-23 spec §B2): the window's events and its living-cost
// estimates are ONE response, cached together under the day key so they are never two instants.
interface UpNextData {
  events: CalendarEvent[]
  living: CalendarLiving[]
}

function flowKey(year: number | null): string {
  return `overview:flow:${year ?? 'auto'}`
}

/** The money the window actually moves — the list is capped, this is not. Each piece is one
 *  unbroken span, the "·" glued to the clause before it, so a narrow card wraps between clauses
 *  and never inside a figure (2026-09-23 spec §B2). */
function UpNextMoneyLine({ money }: { money: UpNextMoney }) {
  return (
    <p className="drill-hint up-next-line">
      <span className="up-next-clause">{money.lead}</span>
      {money.clauses.map((clause, index) => (
        <Fragment key={index}>
          {index === 0 ? ' ' : <>&nbsp;&middot; </>}
          <span className="up-next-clause">{clause}</span>
        </Fragment>
      ))}
    </p>
  )
}

/** Whose view this is, in words (audit item 11). The scope row fetched the household for
 *  its own chips and published it under the shell key, so the name costs no thirteenth
 *  request — and a miss (the row still in flight, or a household fetch that failed) falls
 *  back to words that are true of every person. */
function scopeName(owner: Exclude<OwnerScope, null>): string {
  if (owner === 'joint') return 'Joint'
  const household = getSnapshot<HouseholdOut>(HOUSEHOLD_SNAPSHOT)
  return household?.people.find((person) => person.id === owner)?.name ?? 'this person'
}

function AttentionLink({ item }: { item: AttentionItem }) {
  const review = item.key.startsWith('review-')
  const scheduled = item.tone === 'todo' || item.key === 'espp-reset'
  const Icon = review ? ClipboardCheck : scheduled ? CalendarClock : item.key.startsWith('backup-')
    ? DatabaseBackup : item.to.startsWith('/taxes') ? FileText : item.to === '/portfolio' ? ChartNoAxesCombined : CircleAlert
  const action = item.key.startsWith('update-') ? 'Update' : item.key.startsWith('backup-') ? 'Check' : 'Review'
  const tone = review ? 'is-review' : scheduled ? 'is-todo' : 'is-warning'
  return (
    <NavLink className={`attention-item ${tone}`} to={item.to}>
      <Icon size={16} aria-hidden="true" />
      <span>{item.text}</span>
      <span className="attention-action">{action}</span>
    </NavLink>
  )
}

export default function OverviewPage() {
  const [layout, setLayout] = useState(() => getLocal('overview_layout') ?? DEFAULT_OVERVIEW_LAYOUT)
  useEffect(() => subscribe('overview_layout', setLayout), [])
  // The URL owns the scope (2026-09-03 shell spec §6) and the scope row writes it; this
  // page only reads it, so there is no local owner state to keep in step.
  const { scope } = useScope({ owner: true })
  const owner = scope.owner
  // The "Open … →" links carry the headline figure to the page they open (shell/figureTravel).
  const travel = useFigureTravel()
  useAssistantView({ owner: owner === null ? null : String(owner) })
  const wealthLoader = useCallback(async () => {
    const [summary, ts] = await Promise.all([fetchSummary(owner), fetchTimeseries('monthly', owner)])
    // Net worth's own requests for this owner's latest monthly view, so they seed its snapshot
    // (api/pageSnapshots). Seeded here, in the loader that asked, so the owner is the one these
    // answers are for even when the scope has moved on before they land.
    seedNetWorth(owner, { ts, summary })
    return { summary, ts }
  }, [owner])
  const investmentsLoader = useCallback(async () => {
    const [holdings, history, dividends] = await Promise.all([fetchHoldings(owner), fetchHistory(), fetchDividends()])
    return { holdings, history, dividends }
  }, [owner])
  const wealth = useOverviewResource(`overview:wealth:${owner ?? 'all'}`, 'wealth', wealthLoader)
  const investments = useOverviewResource(`overview:investments:${owner ?? 'all'}`, 'investments', investmentsLoader)
  const spending = useOverviewResource('overview:spending', 'spending and review', loadSpending)
  const planning = useOverviewResource('overview:planning', 'planning', loadPlanning)
  const data = useMemo<Partial<OverviewData>>(() => ({ ...wealth.data, ...investments.data, ...spending.data, ...planning.data }), [wealth.data, investments.data, spending.data, planning.data])
  const fromCache = wealth.fromCache
  const spendingEvidence = useSpendingEvidence(data.matrix?.default_month ?? undefined, data.matrix)

  // The agenda has its own day-keyed cache and failure state, independent of the four
  // groups above. A failed refresh keeps the last loaded schedule with a notice;
  // without a previous answer, the card reports that upcoming events are unavailable.
  const [upNext, setUpNext] = useState<UpNextData | null>(
    () => getSnapshot<UpNextData>(upNextKey()) ?? null,
  )
  const [upNextFailed, setUpNextFailed] = useState(false)
  const upNextSeq = useRef(0)

  const loadUpNext = () => {
    const seq = ++upNextSeq.current
    // The line's own window (exactly 45 days, today included), so what is fetched is what is summed.
    const { start, end } = upNextWindow(todayIso())
    fetchCalendar(start, end)
      .then((data) => {
        if (seq !== upNextSeq.current) return
        const key = upNextKey()
        const next: UpNextData = { events: data.events, living: data.living ?? [] }
        const previous = getSnapshot<UpNextData>(key)
        setSnapshot(key, next)
        setUpNextFailed(false)
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(next)) return
        setUpNext(next)
      })
      .catch(() => {
        if (seq !== upNextSeq.current) return
        setUpNextFailed(true)
      })
  }

  // Money flow is independently keyed by year, with its own sequence and inline error.
  // Its failure leaves the agenda and other data groups available.
  const [flow, setFlow] = useState<MoneyFlowOut | null>(
    () => getSnapshot<MoneyFlowOut>(flowKey(null)) ?? null,
  )
  const [flowFailed, setFlowFailed] = useState(false)
  // null = let the server pick the year (the current product year); a chip click pins it.
  const [flowYear, setFlowYear] = useState<number | null>(null)
  const flowSeq = useRef(0)

  const loadFlow = (year: number | null) => {
    const seq = ++flowSeq.current
    fetchMoneyFlow(year ?? undefined)
      .then((data) => {
        if (seq !== flowSeq.current) return
        const previous = getSnapshot<MoneyFlowOut>(flowKey(year))
        setSnapshot(flowKey(year), data)
        setFlowFailed(false)
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data)) return
        setFlow(data)
      })
      .catch(() => {
        if (seq !== flowSeq.current) return
        setFlowFailed(true)
      })
  }

  // Chip flip: an already-seen year paints instantly and revalidates underneath. The peek
  // lives HERE rather than inside loadFlow because loadFlow also runs in the mount effect's
  // body, where a synchronous setState is a house react-hooks violation.
  const showFlowYear = (year: number | null) => {
    setFlowYear(year)
    const peeked = getSnapshot<MoneyFlowOut>(flowKey(year))
    setFlow(peeked ?? null)
    loadFlow(year)
  }

  useEffect(() => {
    loadUpNext()
    loadFlow(null)
    // mount-only: these two are household-wide and never re-run on a scope change; both
    // are plain functions over stable setters (house idiom).
    return () => {
      // A response after logout must not repopulate the cleared session cache.
      upNextSeq.current += 1
      flowSeq.current += 1
    }
  }, [])

  // The busy flag is raised by the CALLERS, never inside load(): load() runs in the mount
  // effect's synchronous body, where a setState is a house react-hooks violation.
  const reload = () => {
    wealth.retry()
    investments.retry()
    spending.retry()
    planning.retry()
    loadUpNext()
    loadFlow(flowYear)
  }

  // The feeds settle independently. An unrelated response must not rebuild
  // an identical option and interrupt the visible chart mid-entrance.
  const nwTrend = useMemo(() => (data.ts ? netWorthTrendOption(data.ts) : null), [data.ts])
  // The ping is derived from the OWNER-FILTERED holdings, but /portfolio/history is
  // household-wide by design (see the fetch above), so under a person scope plotting their
  // total at the end of the household series draws a fake cliff. PortfolioPage has carried
  // this guard since 2026-08-31 (A3); this copy is the same rule, one page later — null
  // also suppresses the dashed connector and the "Live" legend entry, both inside the
  // builder's livePt branch.
  // The home card compares against the same deposits in VOO only (2026-09-23 spec §C8, shell
  // F5): the starting-balance line invited "we beat the S&P nine-fold". Portfolio keeps it,
  // legend-off, for the reader who asks for it.
  // The weekly axis takes as many month labels as the card's plot fits (code review 5).
  // Keyed on the two feeds it draws, not on `data`: that merges four feeds landing on their own,
  // and the spending feed landing after the investments handed the chart a new, byte-identical
  // option — repainted already-drawn, cutting the entrance it had just begun (code re-review 2).
  const [perfLabels, setPerfLabels] = useState<number | undefined>(undefined)
  const onPerfWidth = useCallback((width: number) => setPerfLabels(weeklyLabelCapacity(width)), [])
  const perf = useMemo(
    () =>
      data.history && data.holdings
        ? portfolioHistoryOption(
            data.history,
            owner === null ? liveFromHoldings(data.holdings) : null,
            null,
            { startingBalance: 'omit', labels: perfLabels },
          )
        : null,
    [data.history, data.holdings, owner, perfLabels],
  )
  // The card states the honest benchmark's answer over the whole history it draws
  // (2026-09-23 spec §C8; shell F5): "Ahead of the same deposits in VOO by $263.7K".
  const perfLede = useMemo(
    () => (data.history ? performanceLede(data.history, { preset: 'all' }) : null),
    [data],
  )
  // The months whose "0.00" is an absence rather than a figure (audit item 14). Memoized
  // beside the options it feeds, not recomputed per render: it rides INTO the bars' memo,
  // and a fresh Set every render would redraw that chart on every keystroke elsewhere.
  const notEntered = useMemo(
    () => (data.matrix && data.coverage ? notEnteredMonths(data.matrix, data.coverage) : new Set<string>()),
    [data.matrix, data.coverage],
  )
  // The month in progress is drawn as such (2026-09-23 spec §C5): judged against the product's
  // today, hatched or faded by Appearance › Chart patterns.
  const spendToday = todayIso()
  const patterns = useChartDecals()
  // A month whose spending is only partly entered keeps that look after it has ended (2026-09-23
  // spec §T12) — `time.flows_due` from the coverage the spending group already fetched.
  const stats = data.matrix ? spendStats(data.matrix, notEntered) : null
  const [inspectedMonth, setInspectedMonth] = useState<string | null>(null)
  const inspectSpending = useCallback((selection: ChartSelection | null) => {
    setInspectedMonth(selection?.kind === 'period' ? selection.period : null)
  }, [])
  const bars = useMemo(
    () =>
      data.matrix
        ? recentSpendOption(data.matrix, RECENT_SPEND_MONTHS, notEntered, {
            todayIso: spendToday,
            selectedMonth: inspectedMonth ?? stats?.month,
            patterns,
            flowsDue: data.coverage?.time?.flows_due,
          })
        : null,
    [data.matrix, data.coverage, notEntered, spendToday, patterns, inspectedMonth, stats?.month],
  )
  // The bars' '*', said in words under the card (code review 13): which kind of partial it marks.
  const spendFootnote = data.matrix
    ? partialFootnote(
        data.matrix.months.slice(-RECENT_SPEND_MONTHS),
        spendToday,
        partlyEnteredMonths(data.coverage?.time?.flows_due),
      )
    : null
  // The money flow's category colours are the Spending page's own (2026-09-23 spec §C2): the
  // fold comes from the same all-time ranking over the matrix this page already loads.
  const matrix = data.matrix
  const flowFold = useMemo(() => (matrix ? categoryFold(matrix) : null), [matrix])

  // Audit item 11: the server answers an owner with no accounts with zero TOTALS, and a
  // page of $0.00 tiles over a flat line reads as "you have nothing" rather than "there is
  // nothing here to show" (the trend's all-zero series also makes ECharts pick a 0..1 axis
  // and print a $0/$1 ladder). An owner scope only: a fresh database's own empty states
  // already say what is missing, and the household is not "this person".
  const emptyScope = data.ts !== undefined && owner !== null && data.ts.accounts.length === 0
  const emptyScopeNote =
    emptyScope && owner !== null ? `No accounts for ${scopeName(owner)} yet` : null

  // An empty book — no snapshot at all — gets one card that says what to do first (2026-09-14
  // guide spec §7.1). Household scope only: a person or joint scope with nothing in it is the
  // empty-scope note's case above, and a book with months but no accounts cannot exist.
  const emptyBook = owner === null && data.ts !== undefined && data.ts.months.length === 0

  // The 45-day money line, one reading for both of the agenda's branches (spec §B2).
  const upNextMoneyNow =
    upNext === null ? null : upNextMoney(upNext.events, upNext.living, todayIso())

  const summary = data?.summary
  // The hero's words by date (2026-09-23 spec §T1) — the story note rides only while the month
  // the change covers is listed as due in the coverage the spending group already fetched.
  const headline = summary ? netWorthHeadline(summary, data.coverage?.time?.flows_due) : null
  // The changes card compares the tile's own snapshot — the summary's month, which IS the server's
  // current snapshot (no month is asked for here) — else coverage's answer (§0.4(b)).
  const changesCurrent = summary !== undefined ? summary.month : currentSnapshotMonth(data.coverage)
  // Rendered verbatim, never re-derived: these are the server's own totals fields (the
  // `totals.unrealized_gl` lesson).
  const totals = data.holdings?.totals
  const asOf = data.holdings?.as_of ?? null
  const dayChangeWhen = dayChangeLabel(data.holdings?.latest_quote_at, asOf)
  // The SERVER's year (2026-09-23 spec §W11): the product clock's, never the browser's.
  const taxYear = currentYear()
  const tax = data.taxes ? pickTaxSummary(data.taxes.years, taxYear) : null
  // The tax to-do (2026-09-23 spec §W4): one line when this year's typed inputs differ from the
  // records — read after first paint, only once the year is known to exist (the planning group).
  const taxDrift = useTaxDrift(taxYear, data.taxYears?.some((year) => year.year === taxYear) ?? false)
  // Plain consts like their siblings (the memo rule below covers CHART options only) —
  // the strip's and the YTD card's rules are cheap math over the snapshot.
  // Review rows lead (they are this household's own ritual), then the feed checks; both are
  // phrased as actions and rendered by the same strip (2026-09-13 polish spec §14). A month the
  // flows line already asks for is left to it (2026-09-23 spec §T3).
  const attention = [
    ...reviewAttentionItems(data.coverage?.review_months, todayIso(), data.coverage?.time?.flows_due),
    ...attentionItems({
      months: data.ts?.months, holdings: data.holdings, lots: data.lots,
      taxYears: data.taxYears, system: data.system, coverage: data.coverage,
    }, todayIso()).filter(item => item.key !== 'espp-qualifying'),
    ...(taxDrift === null ? [] : [taxDrift]),
  ]
  const ytd = data.ts && data.yearly && data.dividends && data.coverage ? ytdStats(data.ts, data.yearly, data.dividends, data.coverage, todayIso()) : null
  // Shown once ANY feed has history — on a fresh database the empty states below carry
  // the message, and a card of five dashes would just restate them.
  const showYtd =
    ytd !== null &&
    data !== null &&
    ((data.ts?.months.length ?? 0) > 0 || (data.yearly?.years.length ?? 0) > 0 || (data.dividends?.length ?? 0) > 0)

  // The deeper grid's spans follow the order the reader chose (2026-09-25 polish spec §3.2, OU-16),
  // over the views that DRAW: Year to date renders nothing once its feeds answer with no history, and
  // a card that is not there must not keep the two charts apart. Its skeleton, while those feeds are
  // out, is a card, so it counts.
  const ytdDraws = showYtd || (ytd === null && (wealth.busy || investments.busy || spending.busy))
  // This device-only preference is separate from the server's saved layout schema.
  const [start, setStart] = useState<OverviewChart>(() => {
    try {
      const saved = localStorage.getItem('finance.overview.start')
      if (saved === 'performance' || saved === 'spending' || saved === 'money_flow') return saved
    } catch { /* Browser storage may be disabled. */ }
    return 'net_worth'
  })
  const [selected, setSelected] = useState<OverviewChart>(start)
  const changeStart = (chart: OverviewChart) => {
    setStart(chart)
    setSelected(chart)
    try { localStorage.setItem('finance.overview.start', chart) } catch { /* Still works for this visit. */ }
  }
  const [showAll, setShowAll] = useState(false)
  const charts: OverviewChart[] = ['net_worth', ...layout.cards.filter(id => id !== 'ytd')]
  // A second tab can change Customize. A removed chart can never stay in focus.
  const active = charts.includes(selected) ? selected : 'net_worth'
  const shownDeeper: OverviewView[] = layout.cards
    .filter(id => id === 'ytd' ? ytdDraws : showAll)
    .map(id => id === active ? 'net_worth' : id)
  const deeperSpan = deeperSpans(shownDeeper)
  // …and the reflow glides (spec §3.2): the boxes are read in the Customize change handler, BEFORE the
  // new layout commits, and played in a layout effect after it — the page never paints in between. The
  // tile row is found from the deeper grid rather than given a ref of its own: its markup is the tile
  // lane's, and one child per tile is all this needs.
  const deeperRef = useRef<HTMLDivElement>(null)
  const reflowFrom = useRef<{ tiles: Map<string, DOMRect>; cards: Map<string, DOMRect> } | null>(null)
  const tileRow = () => deeperRef.current?.closest('.overview-page')?.querySelector('.kpi-row') ?? null
  const applyLayout = (next: OverviewLayout) => {
    reflowFrom.current = { tiles: childRects(tileRow(), layout.tiles), cards: childRects(deeperRef.current, shownDeeper) }
    if (active !== 'net_worth' && !next.cards.includes(active)) setSelected('net_worth')
    setLayout(next)
    setLocal('overview_layout', next)
  }
  // Unkeyed on purpose: it runs after every commit and does nothing unless a Customize change left
  // boxes to play from; the ids it plays to are this render's.
  useLayoutEffect(() => {
    const from = reflowFrom.current
    if (from === null) return
    reflowFrom.current = null
    flipChildren(tileRow(), layout.tiles, from.tiles)
    flipChildren(deeperRef.current, shownDeeper, from.cards)
  })

  // The matrix months are a UNION of spending rows and net-pay rows, so a month whose
  // paycheck is entered but whose spending is not comes back with an explicit "0.00". A
  // green "▼ under $5,000.00 12-mo avg" would congratulate the user for a month they have
  // not entered yet, so the tile keeps its label and says nothing else.
  const cashflowOnly =
    stats?.total === null

  // ONE object, three channels: the words, the colour and the glyph are either all present
  // or all absent, which is the invariant a comment used to assert across three separate
  // predicates. Spending up is BAD, so tone is the INVERSE of direction here — and that is
  // exactly why the tile hands StatTile an explicit direction: left to derive the glyph
  // from the tone, an over-average month would render ▼ on a number that went UP. Glyph =
  // direction, colour = good/bad, "over"/"under" = the judgment in words; the same fact
  // three ways, and none of them wrong. (avg12 and aboveAvg are null together — spendStats
  // — but both are named so the narrowing is the compiler's job, not a reader's memory.)
  // The MONTH rides the delta line too (W2, 2026-09-13 audit): the label is "Living spending"
  // at every width, and a month with no comparison still says which month it is — neutral,
  // no glyph. One tile line at 1440 (2026-09-25 polish spec §4.3): whole dollars and "12-mo avg" —
  // "under $5,417.48 previous 12-mo average · Aug 2026" ran to three lines.
  const spendMonth = stats?.month ? formatMonth(stats.month) : null
  const spendDelta =
    stats && stats.avg12 !== null && stats.aboveAvg !== null && !cashflowOnly
      ? {
          text: `${Number(stats.total) === stats.avg12 ? 'at' : stats.aboveAvg ? 'over' : 'under'} ${formatCurrencyWhole(stats.avg12)} 12-mo avg${spendMonth ? ` · ${spendMonth}` : ''}`,
          tone: Number(stats.total) === stats.avg12 ? ('neutral' as const) : stats.aboveAvg ? ('negative' as const) : ('positive' as const),
          direction: Number(stats.total) === stats.avg12 ? undefined : stats.aboveAvg ? ('up' as const) : ('down' as const),
        }
      : spendMonth !== null
        ? { text: spendMonth, tone: 'neutral' as const, direction: undefined }
        : null
  // The compared month's review state — a badge on the tile when it is not closed (T1); the
  // sentence about the comparison window lives in the Data status card.
  const reviewState = spendingEvidence.data?.review?.state

  // Two cards the owner scope cannot reach: /spending/matrix has no owner dimension, and
  // the weekly /portfolio/history checkpoints are household-wide. Saying so beats a silent
  // number that looks filtered.
  const spendingHint =
    owner === null ? SPENDING_HINT : `${SPENDING_HINT} Household total — spending has no owner.`
  const performanceHint =
    owner === null
      ? PERFORMANCE_HINT
      : `${PERFORMANCE_HINT} Household history; owner scope does not apply to the weekly checkpoints.`

  const taxLabel =
    tax === null
      ? 'Estimated tax'
      : `Estimated tax — ${tax.year}${
          tax.year < taxYear
            ? ' (latest)'
            : tax.year > taxYear
              ? ' (planned)'
              : ' (est.)'
        }`

  // Only link the points the tiles actually describe. In a person scope the
  // household performance line has no matching personal value.
  const netLink = useChartLink<number>(nwTrend)
  const spendLink = useChartLink<number>(bars)
  const valueLink = useChartLink<string>(perf)
  const netIndex = data.ts?.months.indexOf(summary?.month ?? '') ?? -1
  const spendIndex = data.matrix?.months.slice(-RECENT_SPEND_MONTHS).indexOf(stats?.month ?? '') ?? -1
  // Each tile's last twelve months, from what this page already holds (TileTrend). Net worth's
  // line is the scope's own series, ending at the tile's month. The portfolio's checkpoints are
  // household-wide, so under a person it has none (the performance card's rule above). Spending's
  // bars end at the tile's month, its absences gaps. The tax split is the tile's own estimate.
  const netTrend = emptyScopeNote === null && data.ts && netIndex >= 0 ? balanceTrend(data.ts.months, data.ts.net_worth, netIndex) : undefined
  const portfolioLine = emptyScopeNote === null && owner === null && data.history && totals?.market_value != null ? portfolioTrend(data.history, totals.market_value) : undefined
  const spendBars = data.matrix && !cashflowOnly ? spendTrend(data.matrix, stats?.month, notEntered) : undefined
  const tileElements = {
    net_worth: wealth.busy && data.summary === undefined ? <GhostTile hero /> : (
              <StatTile
                hero
                travel="net-worth"
                preview={netIndex >= 0 ? netLink.row(netIndex, { seriesIndex: 0, dataIndex: netIndex }) : undefined}
                // Named by the day the balances describe, with what the change spans (2026-09-23
                // spec §T1): "as of Sep 22" + Provisional + "since Sep 1 · 21 days", or
                // "· September: Sep 1 → Oct 1" between two final 1sts. Never "MoM".
                label={headline?.label ?? 'Net worth'}
                badge={emptyScopeNote === null ? headline?.badge : undefined}
                value={emptyScopeNote !== null ? '—' : formatCurrency(summary?.net_worth)}
                // A FRESH-paint flourish only: a cached paint is a number the user has already
                // seen, and re-counting it would fake newness. Money rides the wire as a decimal
                // string, hence Number() for the easing math — the last frame drops the override
                // and renders `value` itself, so the end state is the string above verbatim.
                countUp={
                  emptyScopeNote === null && !fromCache && summary?.net_worth != null
                    ? { value: Number(summary.net_worth), format: formatCurrency }
                    : undefined
                }
                // Both halves or neither: a bare amount with no rate reads as a total. The
                // empty scope takes the slot instead — a $0.00 change is arithmetic over two
                // numbers that were never there.
                delta={emptyScopeNote !== null ? emptyScopeNote : headline?.delta}
                tone={emptyScopeNote !== null ? 'neutral' : toneOf(summary?.mom_delta)}
                trend={netTrend}
                hint="Assets minus liabilities from your latest balances, dated by when they describe, with the change since the balances before them."
                // The receipt stands on the as-of date, and says why a provisional snapshot is one
                // (2026-09-23 spec §T1, §0.4(e)).
                evidence={summary ? metricReceipt({ id: 'net_worth', label: 'Net worth', value: summary.net_worth, definition: `Sum of non-component account balances, including signed liabilities, in your latest balances.${recordedSentence(summary)}`, scope: owner ?? 'Household', as_of: receiptAsOf(summary), ...(summary.provisional ? { completeness: 'provisional' } : {}), source_link: `/net-worth${owner === null ? '' : `?owner=${owner}`}`, components: netWorthComponents(summary.groups) }) : undefined}
              />
    ),
    portfolio: investments.busy && data.holdings === undefined ? <GhostTile /> : (
              <StatTile
                label="Portfolio"
                travel="portfolio"
                preview={owner === null && perf ? valueLink.row('value', { seriesIndex: 0 }) : undefined}
                // Holdings hang off accounts, so the scope with none has no portfolio
                // either — the hero beside it carries the sentence, and a second copy of
                // it in this row would be noise (audit item 11).
                value={emptyScopeNote !== null ? '—' : formatCurrency(totals?.market_value)}
                // Omitted before the first price refresh — there is no day to compare to.
                delta={
                  emptyScopeNote === null &&
                  totals?.day_change_amount != null &&
                  totals.day_change_pct != null
                    ? `${formatCurrencyWhole(totals.day_change_amount)} (${formatPct(
                        totals.day_change_pct,
                      )})${dayChangeWhen}`
                    : undefined
                }
                tone={emptyScopeNote !== null ? 'neutral' : toneOf(totals?.day_change_amount)}
                trend={portfolioLine}
                hint="Market value of every priced holding at the latest quotes, and the latest move vs the prior close."
                evidence={data.holdings ? metricReceipt({ id: 'portfolio_value', label: 'Portfolio value', value: totals?.market_value ?? null, definition: 'Shares held multiplied by available prices. Missing quotes are excluded from priced value; quote dates can differ from refresh time.', scope: owner ?? 'Household', as_of: asOf, source_link: `/portfolio${owner === null ? '' : `?owner=${owner}`}`, completeness: (totals?.unpriced_count ?? 0) > 0 ? 'mixed' : 'complete', warnings: (totals?.unpriced_count ?? 0) > 0 ? [`${totals!.unpriced_count} holdings have no price.`] : [], components: [{ label: 'Unpriced holdings', value: totals?.unpriced_count ?? 0, unit: 'count' }] }) : undefined}
              />
    ),
    living_spending: spending.busy && data.matrix === undefined ? <GhostTile /> : (
              <StatTile
                label="Living spending"
                travel="spending"
                preview={spendIndex >= 0 && !cashflowOnly ? spendLink.row(spendIndex, { seriesIndex: 0, dataIndex: spendIndex }) : undefined}
                badge={reviewState !== undefined && reviewState !== 'closed' ? REVIEW_LABELS[reviewState] : undefined}
                value={cashflowOnly ? '—' : formatCurrency(stats?.total)}
                delta={owner === null ? spendDelta?.text : [spendDelta?.text, 'Household'].filter(Boolean).join(' · ')}
                tone={spendDelta?.tone}
                direction={spendDelta?.direction}
                trend={spendBars}
                hint={spendingHint}
                evidence={spendingEvidence.metric('living_spending')}
              />
    ),
    tax: planning.busy && data.taxes === undefined ? <GhostTile /> : (
              <StatTile
                label={taxLabel}
                value={tax === null ? '—' : formatCurrency(tax.totals.total_tax)}
                delta={tax ? `${formatPct(tax.totals.effective_rate, { signed: false })} effective rate · Household` : undefined}
                trend={tax ? taxSplit(tax) : undefined}
                hint="Estimated tax liability from the existing tax engine, for the year named in the label."
                evidence={tax ? metricReceipt({ id: 'estimated_tax', label: `Estimated tax for ${tax.year}`, value: tax.totals.total_tax, definition: 'Tax-engine estimate using the saved income, deductions, filing status and tax tables for this year.', source_link: `/taxes?year=${tax.year}`, as_of: null, completeness: 'estimate', components: [{ label: 'Gross income', value: tax.totals.gross_income, unit: 'USD' }, { label: 'Effective tax rate', value: tax.totals.effective_rate, unit: 'ratio' }] }) : undefined}
              />
    )
  }
  const changes = <OverviewChanges owner={owner} data={data.ts} current={changesCurrent} />
  const history = data.history
  const checkpoint = history?.dates.at(-1)
  const context = {
    net_worth: changes,
    performance: checkpoint && history && perf ? (
      <ChartFacts label="Latest household checkpoint" facts={[
        [`Value · ${formatDate(checkpoint)}`, formatCurrency(history.market_value.at(-1))],
        ['Cost basis', formatCurrency(history.cost_basis.at(-1))],
        ['Same deposits in VOO', formatCurrency(history.benchmark?.[history.dates.length - 1])],
      ]} />
    ) : null,
    spending: stats && spendMonth && bars ? (
      <ChartFacts label="Household living spending" facts={[
        [`Living spending · ${spendMonth}`, formatCurrency(stats.total)],
        ['Prior 12-month average', formatCurrency(stats.avg12)],
      ]} />
    ) : null,
    money_flow: flow?.renderable && flow.matched_months?.length ? (
      <ChartFacts label="Household cash flow for the matched months" facts={[
        ['Spending · matched months', formatCurrency(flow.total_spend)],
        ['Cash saved · matched months', formatCurrency(flow.saved)],
      ]} />
    ) : null,
  }
  const cards = {
    net_worth: (
      <ChartCard
        inlineTools
        title="Net worth trend"
        hint="Net worth at every monthly snapshot — the series the Net Worth page breaks down by group."
        ariaLabel="Line chart of net worth at every monthly snapshot"
        option={emptyScopeNote !== null ? null : nwTrend}
        empty={emptyScopeNote ?? 'No snapshots yet.'}
        exportName="net-worth-trend"
        instanceRef={netLink.instanceRef}
        onHover={({ dataIndex }: EChartEventParams) => netLink.fromChart(dataIndex)}
        onHoverEnd={netLink.clearChart}
        selectionUnit={SELECTION_UNITS.overviewNetWorthTrend}
        csv={data.ts ? () => netWorthTrendCsv(data.ts!) : undefined}
        height={260}
        fill
        selectionAdapter={params => {
          const index = params.dataIndex
          if (!data.ts || typeof index !== 'number' || !data.ts.months[index]) return null
          const month = data.ts.months[index]
          return { kind: 'period', id: `net-worth:${owner}:${month}`, period: month, label: formatMonth(month), scope: owner ?? 'Household', values: [{ label: 'Net worth', value: data.ts.net_worth[index], unit: 'USD' }], source: { href: `/net-worth?month=${month}${owner === null ? '' : `&owner=${owner}`}`, label: 'Open net worth records' },
            ...netWorthTrendNotes(data.ts, index) }
        }}
        busy={wealth.busy} error={wealth.error} selectionScopeKey={String(owner)}
        footer={
          <NavLink className="drill-hint" to="/net-worth" onClick={(event) => travel(event, '/net-worth')}>
            Open net worth →
          </NavLink>
        }
      />
    ),
    ytd: showYtd && ytd ? (
              <section className="card ytd-card span-12">
                <h2 className="eyebrow">
                  Year to date — {ytd.year}
                  <InfoHint text="The year so far, each figure over the window it was measured on: net-worth change from your Jan 1 balances to your latest ones, living spend (tax payments and transfers are counted apart), net pay, savings with payroll deductions counted in, and dividend entries (automatic records use ex-date)." />
                </h2>
                <dl className="ytd-facts">
                  <div className="ytd-fact">
                    <dt>Net worth</dt>
                    <dd>
                      {/* From the Jan 1 balances to the current ones (2026-09-23 spec §T2): a
                          dash before any exist this year, "$0 so far" while they ARE the
                          current ones, else the change — the words under it name both ends. */}
                      {ytd.netWorthState === 'none' || ytd.netWorthDelta === null ? (
                        '—'
                      ) : ytd.netWorthState === 'zero' ? (
                        <span className="ytd-value">$0 so far</span>
                      ) : (
                        // Glyph + colour + the signed number — three channels, none alone
                        // (StatTile's delta grammar). Up is good here, so glyph and tone agree.
                        // The amount is one unbreakable run (W4): the sub-line wraps, it never does.
                        <span
                          className={`ytd-value ytd-change ${
                            ytd.netWorthDelta > 0 ? 'delta-positive' : ytd.netWorthDelta < 0 ? 'delta-negative' : ''
                          }`.trim()}
                        >
                          <span className="ytd-amount"><span aria-hidden="true">
                            {ytd.netWorthDelta > 0 ? '▲ ' : ytd.netWorthDelta < 0 ? '▼ ' : ''}
                          </span>
                          {formatCurrency(ytd.netWorthDelta)}</span>
                          {ytd.netWorthPct !== null && <> <span className="ytd-percent">({formatPct(ytd.netWorthPct)})</span></>}
                        </span>
                      )}
                      <span className="ytd-sub">{ytd.netWorthWords}</span>
                    </dd>
                  </div>
                  <div className="ytd-fact">
                    <dt>
                      Living spending
                      {ytd.spendWindow && (
                        <span className="ytd-sub"> {windowWords(ytd.spendWindow)}</span>
                      )}
                    </dt>
                    <dd>{formatCurrency(ytd.spend)}</dd>
                  </div>
                  <div className="ytd-fact">
                    <dt>
                      Net pay
                      {ytd.netPayWindow && (
                        <span className="ytd-sub"> {windowWords(ytd.netPayWindow)}</span>
                      )}
                    </dt>
                    <dd>{formatCurrency(ytd.netPay)}</dd>
                  </div>
                  {/* The headline is the TOTAL rate — payroll deductions are savings too
                      (spec §2) — with cash beside it, because the two answer different
                      questions: what the household kept, and what it could still spend. */}
                  <div className="ytd-fact">
                    <dt>
                      Saved
                      {ytd.savedWindow && (
                        <span className="ytd-sub"> {windowWords(ytd.savedWindow)}</span>
                      )}
                    </dt>
                    <dd>
                      {ytd.totalRate === null ? (
                        // A backend older than the savings service knows only the cash
                        // reading. Dashing the row would hide a rate the user's own data
                        // still supports; the word "cash" keeps the two from being confused.
                        ytd.cashRate === null ? (
                          '—'
                        ) : (
                          <>
                            <span className={rateTone(ytd.cashRate)}>
                              {formatPct(ytd.cashRate, { signed: false })} cash
                            </span>
                            {ytd.cashSaved !== null && (
                              <span className="ytd-sub"> {formatCurrency(ytd.cashSaved)}</span>
                            )}
                          </>
                        )
                      ) : (
                        <>
                          <span className={rateTone(ytd.totalRate)}>
                            {formatPct(ytd.totalRate, { signed: false })} total
                          </span>
                          <span className="ytd-sub">
                            {' '}
                            {formatCurrency(ytd.totalSaved)} · cash{' '}
                            {formatPct(ytd.cashRate, { signed: false })} (
                            {formatCurrency(ytd.cashSaved)})
                          </span>
                        </>
                      )}
                    </dd>
                  </div>
                  <div className="ytd-fact">
                    <dt>
                      Dividends
                      <span className="ytd-sub"> ex-date for automatic records</span>
                    </dt>
                    <dd>{ytd.dividends === null ? '—' : formatCurrency(ytd.dividends)}</dd>
                  </div>
                </dl>
              </section>
            ) : ytdDraws ? (
              // Spec §9: reserve the slot while the feeds behind it are still in flight — the card
              // used to appear out of nothing when `dividends` landed and shoved the deeper stack
              // down 212px on a slow investments feed.
              <div className="span-12">
                <SkeletonCard height={96} label="Loading year to date…" />
              </div>
            ) : null,
    performance: (
              <ChartCard
                inlineTools
                span={deeperSpan.get('performance') ?? 12}
                title="Portfolio performance"
                hint={performanceHint}
                ariaLabel="Line chart of portfolio value against cost basis and benchmark lines, weekly"
                option={perf}
                empty="No performance history yet."
                exportName="portfolio-performance"
                instanceRef={valueLink.instanceRef}
                onHover={({ seriesIndex, seriesName }: EChartEventParams) => valueLink.fromChart(seriesIndex === 0 || seriesName === 'Live' ? 'value' : undefined)}
                onHoverEnd={valueLink.clearChart}
                selectionUnit={SELECTION_UNITS.portfolioHistory}
                // As on Portfolio: each line along its own length, a beat apart.
                independentLines
                onWidth={onPerfWidth}
                csv={data.history ? () => portfolioHistoryCsv(data.history!, { startingBalance: 'omit' }) : undefined}
                height={280}
                fill={active === 'performance' || undefined}
                busy={investments.busy} error={investments.error} selectionScopeKey={String(owner)}
                // The row is reserved while the feed is in flight, so the card does not grow
                // by a line — and shove the cards below it — the moment the sentence lands. A
                // NO-BREAK space, spelled as an escape: a plain one collapses to 0px.
                lede={
                  perfLede !== null ? (
                    <PerformanceLede line={perfLede} />
                  ) : investments.busy ? (
                    '\u00a0'
                  ) : undefined
                }
                footer={
                  <NavLink className="drill-hint" to="/portfolio" onClick={(event) => travel(event, '/portfolio')}>
                    Open portfolio →
                  </NavLink>
                }
              />
    ),
    spending: (
              <ChartCard
                inlineTools
                span={deeperSpan.get('spending') ?? 12}
                title="Recent spending"
                // The dashed line is spendStats.avg12 (the twelve months BEFORE the
                // latest), which is also the figure the spend tile compares against — the
                // hint has to name that window, not "their average", or one label reads as
                // two numbers (F14).
                hint="Living spending in the recent recorded months. The reference is the previous 12-calendar-month eligible average for the latest reviewed or adopted historical month. Dots mark spending at least twice the median of four or more complete, positive months shown."
                ariaLabel="Bar chart of living spending with the previous 12-month eligible average"
                option={bars}
                empty="No spending months yet."
                exportName="recent-spending"
                instanceRef={spendLink.instanceRef}
                onHover={({ seriesIndex, dataIndex }: EChartEventParams) => spendLink.fromChart(seriesIndex === 0 ? dataIndex : undefined)}
                onHoverEnd={spendLink.clearChart}
                selectionUnit={SELECTION_UNITS.overviewRecentSpend}
                onSelectionChange={inspectSpending}
                csv={data.matrix ? () => recentSpendCsv(data.matrix!, RECENT_SPEND_MONTHS, { todayIso: spendToday, flowsDue: data.coverage?.time?.flows_due }) : undefined}
                height={260}
                fill={active === 'spending' || undefined}
                busy={spending.busy} error={spending.error}
                selectionAdapter={params => {
                  if (!data.matrix || typeof params.dataIndex !== 'number') return null
                  const index = Math.max(0, data.matrix.months.length - RECENT_SPEND_MONTHS) + params.dataIndex
                  const month = data.matrix.months[index]
                  return month ? { kind: 'period', id: `living:${month}`, period: month, label: formatMonth(month), scope: 'Household', values: [{ label: 'Living spending', value: data.matrix.living_total?.[index] ?? null, unit: 'USD' }], source: { href: `/spending?month=${month}`, label: 'Open spending' },
                    ...recentSpendNotes(month, notEntered, { todayIso: spendToday, flowsDue: data.coverage?.time?.flows_due }) } : null
                }}
                footer={
                  spendFootnote !== null ? (
                    // The '*' in words (code review 13, spec §C5, §T12): one line with the drill
                    // link, so the caption row keeps the one line it reserves in every state.
                    <p className="drill-hint chart-footnote-line">
                      <span>{spendFootnote}</span> ·{' '}
                      <NavLink className="drill-hint" to="/spending" onClick={(event) => travel(event, '/spending')}>
                        Open spending →
                      </NavLink>
                    </p>
                  ) : (
                    <NavLink className="drill-hint" to="/spending" onClick={(event) => travel(event, '/spending')}>
                      Open spending →
                    </NavLink>
                  )
                }
              />
    ),
    money_flow: (
              <MoneyFlowCard
                flow={flow}
                fill={active === 'money_flow'}
                failed={flowFailed}
                onRetry={() => loadFlow(flowYear)}
                onYearChange={showFlowYear}
                fold={flowFold}
                // Wait for the fold rather than draw once in the payload's own ranking and
                // recolour a moment later; a failed spending feed falls back to that ranking.
                foldPending={matrix === undefined && spending.busy}
              />
    ),
  }

  return (
    <div className="page overview-page refined-page">
      <PageFrame
        title="Overview"
        actions={
          /* Nothing but idempotent GETs and no mutation anywhere on this page, so the
             button stays live while a load is in flight: an impatient second click is
             harmless, the body dims to show the work, and seqRef decides which answer
             lands. */
          <>
            <ScopeBar owner />
            <OverviewCustomize value={layout} onChange={applyLayout} start={charts.includes(start) ? start : 'net_worth'} onStart={changeStart} />
            <button type="button" className="button overview-utility" onClick={reload} aria-label="Refresh" title="Refresh">
              <RefreshCw size={15} aria-hidden="true" /><span>Refresh</span>
            </button>
          </>
        }
        resource={{ status: 'ready', fromCache }}
        skeleton={{
          tiles: { count: 4, hero: true, steady: true },
          cards: [
            { span: 12, height: 220 },
            { span: 12, height: 280 },
            { span: 12, height: 240 },
            { span: 12, height: 200 },
          ],
        }}
      >
        <div className="overview-feed-notices">
          {[wealth, investments, spending, planning].map((resource, index) => <FeedBanner key={index} error={resource.error ? `${resource.error}${resource.stale ? '. Showing earlier data for this section.' : ''}` : null} retry={resource.retry} />)}
        </div>
        {data !== null && (
          <>
            {attention.length > 0 && (
              <button className="overview-attention-jump" type="button" onClick={() => {
                const section = document.getElementById('overview-attention')
                section?.focus({ preventScroll: true })
                section?.scrollIntoView({ block: 'start' })
              }}>
                <ClipboardCheck size={16} aria-hidden="true" />
                Needs attention ({attention.length})
                <span aria-hidden="true">↓</span>
              </button>
            )}
            {/* Steady (2026-09-25 polish spec §4.3): the badge line and one delta line are reserved, so a
                ghost row stands at the landed height and a scope switch never resizes the strip. */}
            <div className="kpi-row kpi-row-steady metric-strip">{layout.tiles.map(id => <Fragment key={id}>{tileElements[id]}</Fragment>)}</div>
            <div className="overview-primary">
              <OverviewFocus
                charts={charts}
                active={active}
                onSelect={setSelected}
                showAll={showAll}
                onToggle={() => setShowAll(value => !value)}
                flowFailed={flowFailed}
              >
                {/* Reset chart-local selection, zoom and table state when the measure changes. */}
                <Fragment key={active}>
                  {owner !== null && active !== 'net_worth' && (
                    <p className="overview-scope-note">Household {active === 'performance' ? 'history' : 'totals'} · owner filter does not apply</p>
                  )}
                  {cards[active]}
                  {context[active]}
                </Fragment>
              </OverviewFocus>
              <aside className="overview-agenda-column" aria-label="Upcoming events and data checks">
                {emptyBook && (
                  <section className="card overview-start" aria-labelledby="overview-start-title">
                    <h2 className="eyebrow" id="overview-start-title">Start here</h2>
                    <p>This dashboard is empty. Three steps get it going:</p>
                    <ol className="overview-start-steps">
                      <li>
                        <Link to="/settings?section=household#accounts">Add your household and accounts</Link> — every
                        balance needs an account to live in.
                      </li>
                      <li>
                        <Link to="/settings?section=data#import">Import your workbook</Link> or{' '}
                        <Link to="/update">enter your first month</Link>.
                      </li>
                      <li>
                        <Link to="/guide">Read the guide</Link> — setup order, the monthly routine, every page.
                      </li>
                    </ol>
                    <p className="drill-hint">
                      After that: one <Link to="/guide?section=routines#routine-monthly">monthly update</Link> each
                      month — balances on the 1st; last month’s spending once it has posted.
                    </p>
                  </section>
                )}
                <section id="overview-attention" tabIndex={-1} className="card overview-attention">
                  <h2 className="eyebrow">Needs attention</h2>
                  {attention.length > 0 && (
                    <nav className="attention-strip" aria-label="Needs attention">
                      {attention.map(item => <AttentionLink key={item.key} item={item} />)}
                    </nav>
                  )}
                  {attention.length === 0 && <p className="drill-hint">{wealth.data && investments.data && spending.data && planning.data ? 'No outstanding data checks.' : 'Additional checks are waiting for their data feeds.'}</p>}
                </section>
                <div className="card up-next overview-agenda">
                  <h2 className="eyebrow">
                    Up next
                    <InfoHint text="The next few dated events — vests, ESPP dates, ex-dividends, paydays, deadlines — from the calendar." />
                  </h2>
                  {upNextFailed && (
                    <p className="drill-hint" role="status">
                      {upNext === null ? "Couldn't load upcoming events." : "Couldn't refresh upcoming events. Showing the last loaded schedule."}{' '}
                      <button type="button" className="button" onClick={loadUpNext}>Retry upcoming events</button>
                    </p>
                  )}
                  {upNext === null ? !upNextFailed && <p className="drill-hint">Loading upcoming events...</p> : rankUpNext(upNext.events, todayIso()).length === 0 ? (
                    <>
                      <p className="drill-hint">
                        {upNextFailed
                          ? `The last loaded schedule had no events in the next ${UP_NEXT_WINDOW_DAYS} days.`
                          : `Nothing scheduled in the next ${UP_NEXT_WINDOW_DAYS} days.`}
                      </p>
                      {/* Nothing dated, but the days still cost money: the line stands on its own
                          whenever there is a living estimate to show (lane B1 review, M5). */}
                      {upNextMoneyNow !== null && upNextMoneyNow.living && (
                        <UpNextMoneyLine money={upNextMoneyNow} />
                      )}
                    </>
                  ) : (
                    <>
                      <ul className="up-next-list">
                        {rankUpNext(upNext.events, todayIso()).map((event) => {
                          const amount = chipAmount(event)
                          const row = (
                            <>
                              <span className="up-next-marker"><CalendarSourceIcon source={event.source} /></span>
                              <time className="up-next-date" dateTime={event.date} aria-current={event.date === todayIso() ? 'date' : undefined}>
                                {event.date === todayIso() && 'Today · '}{formatDate(event.date)}
                              </time>
                              <span className="up-next-name">{event.label}</span>
                              {amount !== null && <span className="up-next-amount num">{amount}</span>}
                            </>
                          )
                          return (
                            <li key={eventKey(event)}>
                              {event.href !== null ? (
                                <NavLink to={event.href} className="up-next-link">
                                  {row}
                                </NavLink>
                              ) : (
                                // Custom events are informational — no page to open (spec §9.2).
                                <span className="up-next-link up-next-plain">{row}</span>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                      {upNextMoneyNow !== null && <UpNextMoneyLine money={upNextMoneyNow} />}
                    </>
                  )}
                  <NavLink className="drill-hint" to="/calendar">
                    Open calendar →
                  </NavLink>
                </div>
                <DataStatusCard
                  asOf={asOf}
                  unavailable={!data.holdings || !!investments.error || !!spending.error}
                  coverage={data.coverage}
                  comparison={
                    spendingEvidence.data?.review
                      ? { month: spendingEvidence.data.review.month, included: spendingEvidence.data.comparison.window?.included.length ?? 0 }
                      : null
                  }
                />
              </aside>
            </div>
            <div ref={deeperRef} className="overview-deeper card-grid">
              {shownDeeper.map(id => id === 'net_worth' ? (
                <div key={id} className="overview-secondary-wealth span-12">
                  {cards.net_worth}
                  {changes}
                </div>
              ) : <Fragment key={id}>{cards[id]}</Fragment>)}
            </div>
          </>
        )}
      </PageFrame>
    </div>
  )
}
