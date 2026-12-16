import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ApiError } from '../api/client'
import { clearSnapshots, getSnapshot, isSeeded, setSnapshot } from '../api/snapshotCache'
import { setServerToday } from '../utils/productToday'
import { fetchSpendingEvidence, REVIEW_LABELS } from '../api/monthReview'
import type { MonthReview } from '../api/monthReview'
import { getLocal, resetPrefsStoreForTests, STORAGE_KEYS, syncFromServer } from '../prefs/prefsStore'
import { DEFAULT_OVERVIEW_LAYOUT } from '../prefs/overviewLayout'
import type {
  CalendarEvent,
  CalendarLiving,
  CalendarEventType,
  CoverageOut,
  DividendOut,
  EsppLotOut,
  EsppLotsResponse,
  HoldingsResponse,
  MoneyFlowOut,
  NetWorthSummary,
  NetWorthTimeseries,
  PortfolioHistory,
  SpendingMatrix,
  SpendingYearly,
  SystemStatus,
  TaxSummariesOut,
  TaxSummaryOut,
  TaxYearOut,
  WithholdingOut,
} from '../types/api'
import { calendarEvent } from '../testing/calendarFixtures'
import { formatCompactCents, proratedLivingCents } from '../components/calendar/cashflow'
import { upNextWindow } from '../components/overview/upNext'
import { formatDate, formatMonth } from '../utils/format'
import { addDays, addMonths, currentMonthIso, todayIso } from '../utils/months'
import { dayName } from '../utils/timeWords'
import OverviewPage from './OverviewPage'

// Six modules, eleven clients, one snapshot: the page's whole contract is that these
// resolve TOGETHER (the strip's and the YTD card's feeds ride along like the rest).
vi.mock('../api/netWorth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/netWorth')>()),
  fetchSummary: vi.fn(),
  fetchTimeseries: vi.fn(),
}))
vi.mock('../api/portfolio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/portfolio')>()),
  fetchHoldings: vi.fn(),
  fetchHistory: vi.fn(),
  fetchDividends: vi.fn(),
}))
vi.mock('../api/spending', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/spending')>()),
  fetchMatrix: vi.fn(),
  fetchYearly: vi.fn(),
}))
vi.mock('../api/taxes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/taxes')>()),
  fetchAllTaxSummaries: vi.fn(),
  fetchTaxYears: vi.fn(),
  // The tax-drift line's read (2026-09-23 spec §W4): the current year's withholding GET.
  fetchWithholding: vi.fn(),
}))
vi.mock('../api/espp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/espp')>()),
  fetchLots: vi.fn(),
}))
vi.mock('../api/system', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/system')>()),
  fetchSystemStatus: vi.fn(),
}))
// The seventh module is deliberately NOT one of those eleven: the Up-next strip fetches
// the calendar on its own, so a hiccup there dents the strip and nothing else.
vi.mock('../api/calendar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/calendar')>()),
  fetchCalendar: vi.fn(),
}))
// The money-flow card is the page's second isolated fetch (spec §5): its failure must
// dent one card, never the snapshot — and vice versa.
vi.mock('../api/overview', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/overview')>()),
  fetchMoneyFlow: vi.fn(),
}))
// The scope row's own two fetches (Plan 1b): the household behind the owner chips, and
// coverage — which this page's ScopeBar never asks for, but which must not reach the
// network if a later scope key does.
vi.mock('../api/household', () => ({ fetchHousehold: vi.fn() }))
vi.mock('../api/coverage', () => ({ fetchCoverage: vi.fn() }))
vi.mock('../api/monthReview', async importOriginal => ({
  ...await importOriginal<typeof import('../api/monthReview')>(), fetchSpendingEvidence: vi.fn(),
}))
// The account's preferences, as prefsStore's session sync reads them: one Customize test lands
// an adopted layout through syncFromServer (a PATCH never leaves here — there is no token).
vi.mock('../api/prefs', () => ({ fetchPrefs: vi.fn(), patchPrefs: vi.fn(), deletePref: vi.fn() }))
// echarts needs a real canvas and is NEVER rendered in jsdom (house law). What the three
// charts DRAW is pinned elsewhere — the net-worth trend and the bars in
// src/components/overview/overviewChartOptions.test.ts, the performance lines in
// src/components/portfolio/historyChartOptions.test.ts; this file asks only whether a chart
// is on screen and — via the categories the marker carries — WHICH feed drew it. The async
// factory keeps the JSX runtime out of the hoisted scope.
vi.mock('../components/EChart', async () => {
  const { createElement } = await import('react')
  // Which option OBJECT a chart was handed: the real EChart repaints on a new one, already-drawn,
  // even when it is byte-identical — and a repaint mid-entrance cuts it (code re-review 2).
  const optionIds = new WeakMap<object, number>()
  let handed = 0
  const optionId = (option: object) => {
    if (!optionIds.has(option)) optionIds.set(option, ++handed)
    return optionIds.get(option)
  }
  return {
    default: ({
      option,
      ariaLabel,
      onClick,
      animateEntrance = true,
      independentLines = false,
      onWidth,
    }: {
      option: { xAxis?: { data?: unknown[]; axisLabel?: { customValues?: unknown[] } }; series?: { type?: string; name?: string; data?: unknown[] }[] } | null
      ariaLabel?: string
      onClick?: (params: { dataIndex?: number }) => void
      animateEntrance?: boolean
      independentLines?: boolean
      onWidth?: (width: number) => void
    }) =>
      createElement('div', {
        'data-testid': 'echart',
        // Whether each line is drawn along its own length rather than behind one shared front.
        'data-independent': String(independentLines),
        // ChartCard hands every mount its house sentence (F11) — the page test reads it.
        'aria-label': ariaLabel,
        'data-categories': (option?.xAxis?.data ?? []).map(d => typeof d === 'object' && d && 'value' in d ? d.value : d).join(','),
        'data-spending-points': JSON.stringify(option?.series?.find(series => series.type === 'bar')?.data ?? []),
        // The series a chart draws, by name (PortfolioPage.test's marker) — 2026-09-23 spec §C8.
        'data-series': (option?.series ?? []).map((series) => series.name ?? '').join('|'),
        // The money-flow sankey's nodes as name:colour — which fold coloured the fan.
        'data-sankey': ((option?.series?.find((series) => series.type === 'sankey')?.data ?? []) as { name?: string; depth?: number; itemStyle?: { color?: string } }[])
          .filter((node) => node.depth === 3)
          .map((node) => `${node.name}:${node.itemStyle?.color}`)
          .join(','),
        // A cached paint must render still (2026-08-27 spec §1).
        'data-animate': String(animateEntrance),
        // A click stands in for a click on the chart's FIRST point (dataIndex 0) —
        // enough to walk the click-through door without a canvas (SpendingPage.test's
        // idiom). Charts given no handler stay inert, like the real thing.
        onClick: () => onClick?.({ dataIndex: 0 }),
        // A double-click stands in for a click on its LAST point (review round 3): the newest
        // snapshot, the month under way.
        onDoubleClick: () => onClick?.({ dataIndex: Math.max(0, (option?.xAxis?.data?.length ?? 1) - 1) }),
        // The weekly axis's label set, counted; a right-click stands in for a 630px measurement.
        'data-xlabels': String(option?.xAxis?.axisLabel?.customValues?.length ?? ''),
        'data-option': option === null ? '' : String(optionId(option)),
        onContextMenu: () => onWidth?.(630),
      }),
  }
})
import { fetchCalendar } from '../api/calendar'
import { balancesPart, flowsPart, timeStatus } from '../testing/timeFixtures'
import { CATEGORY_HUES } from '../charts/entities'
import { POSITIVE } from '../charts/theme'
import { fetchCoverage } from '../api/coverage'
import { fetchLots } from '../api/espp'
import { fetchHousehold } from '../api/household'
import { fetchSummary, fetchTimeseries } from '../api/netWorth'
import { fetchMoneyFlow } from '../api/overview'
import { fetchDividends, fetchHistory, fetchHoldings } from '../api/portfolio'
import { fetchPrefs, patchPrefs } from '../api/prefs'
import { fetchMatrix, fetchYearly } from '../api/spending'
import { fetchSystemStatus } from '../api/system'
import { fetchAllTaxSummaries, fetchTaxYears, fetchWithholding } from '../api/taxes'

// --- fixtures ---------------------------------------------------------------------------
// Money and percents are decimal STRINGS on the wire (pydantic v2) — every fixture below
// carries the digits the server would actually send, so the assertions read the formatter's
// real output rather than a rounded stand-in.

// The tax tile and the staleness cue are both wall-clock relative (`new Date()` inside the
// page, `isStaleQuote` against today's DATE), so their fixtures are computed from the run's
// own today. A hard-coded 2026 quote date would quietly go stale the day after it was
// written and take this file down with it.
const CURRENT_YEAR = new Date().getFullYear()

// LOCAL getters, exactly like utils/months.ts's todayIso() — the clock the page itself reads.
// toISOString() would answer in UTC, so after 17:00 Pacific `daysAgo(1)` named the page's own
// "today" and the quote line read "today" where the fixture expected a date (P2 review).
function daysAgo(days: number): string {
  const date = new Date(Date.now() - days * 86_400_000)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`
}

function monthsFrom(start: string, count: number): string[] {
  const [year, month] = start.split('-').map(Number)
  return Array.from({ length: count }, (_, i) => {
    const m = month + i
    const y = year + Math.floor((m - 1) / 12)
    return `${y}-${String(((m - 1) % 12) + 1).padStart(2, '0')}-01`
  })
}

const SPEND_MONTHS = monthsFrom('2025-08-01', 12) // …through Jul 2026

// The footer and the YTD windows read /coverage, and both are compared against the RUN's
// own year (the CURRENT_YEAR rule above) — a hard-coded 2026 fixture would start failing on
// the next New Year's Day, the stale-fixture class this file already guards against.
const YEAR_MONTHS = monthsFrom(`${CURRENT_YEAR}-01-01`, 7) // Jan … Jul
const AUG = `${CURRENT_YEAR}-08-01`
const SEP = `${CURRENT_YEAR}-09-01`

function coverageOut(over: Partial<CoverageOut> = {}): CoverageOut {
  return {
    balances: [...YEAR_MONTHS],
    spending: [...YEAR_MONTHS],
    net_pay: [...YEAR_MONTHS],
    spending_empty: [],
    spending_missing: [],
    net_pay_missing: [],
    latest: { balances: YEAR_MONTHS[6], spending: YEAR_MONTHS[6], net_pay: YEAR_MONTHS[6] },
    ...over,
  }
}

// Production on 2026-09-04: balances through September, spending entered through July,
// August never entered, September saved as all $0.00.
const LAGGING = coverageOut({
  balances: [...YEAR_MONTHS, AUG, SEP],
  spending_empty: [SEP],
  spending_missing: [AUG],
  net_pay_missing: [AUG, SEP],
  latest: { balances: SEP, spending: YEAR_MONTHS[6], net_pay: YEAR_MONTHS[6] },
})

// The summary as the server sends it since 2026-09-24 (2026-09-23 spec §K2): Aug 1 balances,
// recorded on their 1st, compared with Jul 1's.
function summaryOut(over: Partial<NetWorthSummary> = {}): NetWorthSummary {
  return {
    month: '2026-08-01',
    net_worth: '1234567.00',
    mom_delta: '10000.00',
    mom_pct: '0.008',
    groups: [],
    owner_totals: [],
    as_of: '2026-08-01',
    recorded_on: '2026-08-01',
    provisional: false,
    previous: { month: '2026-07-01', as_of: '2026-07-01', recorded_on: '2026-07-01', provisional: false },
    days_since_previous: 31,
    ...over,
  }
}

// The hero's label for that summary (2026-09-23 spec §T1). Through dayName so the year rule
// ("Aug 1, 2026" once the server's year has moved on) holds on any real date; the exact words
// are pinned on a fixed day in 'OverviewPage — the net-worth tile by date'.
const HERO = `Net worth — as of ${dayName('2026-08-01')}`

// The last three months ENDING ON THE REAL CURRENT MONTH: the attention strip reads this
// list against the wall clock, and a hard-coded trio would start flagging "update not
// entered" in every test here the month after it was written (the stale-fixture class the
// tax-tile fixtures already guard against with CURRENT_YEAR).
const NW_MONTHS = [-2, -1, 0].map((delta) => addMonths(currentMonthIso(), delta))

// One account, because a scope the chips can reach HAS one: an empty `accounts` list is
// the audit item 11 case (a person with nothing on file), and the tests about it say so
// explicitly rather than inheriting it from the default fixture.
const ONE_ACCOUNT = {
  id: 1, name: 'Checking', slug: 'checking', group: 'cash' as const,
  sort_order: 1, is_active: true, is_component: false,
  parent_account_id: null, person_id: null,
}

function timeseriesOut(over: Partial<NetWorthTimeseries> = {}): NetWorthTimeseries {
  return {
    months: [...NW_MONTHS],
    accounts: [ONE_ACCOUNT],
    series: [],
    group_totals: {
      cash: [], pre_tax: [], post_tax: [], taxable: [], equity: [], other: [], liability: [],
    },
    net_worth: ['1200000.00', '1224567.00', '1234567.00'],
    mom_pct: [null, '0.020466', '0.008163'],
    notes: [null, null, null],
    owner_series: [],
    ...over,
  }
}

function holdingsOut(over: Partial<HoldingsResponse> = {}): HoldingsResponse {
  const quoted = daysAgo(1) // captured once — two calls could straddle UTC midnight
  return {
    as_of: quoted,
    latest_quote_at: quoted,
    totals: {
      market_value: '812345.67',
      cost_basis: '600000.00',
      unrealized_gl: '212345.67',
      unrealized_gl_pct: '0.353909',
      // A down day: the tile has to wear the negative tone even though the position is up.
      day_change_amount: '-2500.00',
      day_change_pct: '-0.0030',
      realized_gl: '0.00',
      dividends_collected: '1200.00',
      annual_income: '3600.00',
      unpriced_count: 0,
    },
    holdings: [],
    ...over,
  }
}

function historyOut(over: Partial<PortfolioHistory> = {}): PortfolioHistory {
  return {
    dates: ['2026-07-27', '2026-08-03', '2026-08-10'],
    market_value: ['700000.00', '710000.50', '718422.07'],
    cost_basis: ['395000.00', '399542.36', '400243.74'],
    sp500: ['96000.00', '97000.00', '98636.70'],
    benchmark: ['96000.00', '97250.00', '99001.13'],
    ...over,
  }
}

function matrixOut(over: Partial<SpendingMatrix> = {}): SpendingMatrix {
  const months = over.months ?? [...SPEND_MONTHS]
  const totals = over.totals ?? [...Array<string>(11).fill('5000.00'), '6000.00']
  return {
    months,
    categories: [],
    series: [],
    // Eleven quiet months at 5,000 then a 6,000 July: the average to beat is exactly 5,000.
    totals,
    living_total: totals,
    comparison_average: months.map((_, index) => index === 0 ? null : '5000.00'),
    default_month: months.at(-1) ?? null,
    net_pay: [],
    savings_rate: [],
    four_pct_rule: [],
    total_budget: [],
    ...over,
  }
}

function moneyFlowOut(over: Partial<MoneyFlowOut> = {}): MoneyFlowOut {
  return {
    year: CURRENT_YEAR,
    available_years: [CURRENT_YEAR - 1, CURRENT_YEAR],
    renderable: true,
    reason: null,
    warnings: [],
    sources: {
      salary_and_bonus: '220000.00', rsu_vests: '80000.00', espp: '4000.00',
      investment_income: '2500.00', other_income: '1000.00',
      salary_people: [],
    },
    gross_income: '307500.00',
    taxes: {
      total: '67016.05', federal: '26520.00', state: '14225.00', medicare: '4345.65',
      social_security: '18581.40', disability: '3344.00', capital_gains: '0.00',
    },
    pre_tax_savings: '27300.00',
    take_home_cash: '120000.00',
    retained_equity: '93183.95',
    categories: [
      { name: 'Rent', amount: '24000.00' },
      { name: 'Food', amount: '6000.00' },
    ],
    other_spend: null,
    total_spend: '30000.00',
    saved: '90000.00',
    ...over,
  }
}

function taxSummaryOut(year: number, effectiveRate: string | null = '0.246914'): TaxSummaryOut {
  const income = { agi: '0.00', taxable_income: '0.00', tax: '0.00', effective_rate: null }
  const wage = { w2_income: '0.00', taxable_wages: '0.00', tax: '0.00', effective_rate: null }
  return {
    year,
    federal: income,
    state: income,
    medicare: wage,
    social_security: wage,
    disability: wage,
    capital_gains: {
      taxable_income: '0.00', gains_amount: '0.00', tax: '0.00', effective_rate: null,
    },
    totals: {
      gross_income: '500000.00',
      total_income: '500000.00',
      total_tax: '123456.78',
      take_home: '376543.22',
      effective_rate: effectiveRate,
    },
    warnings: [],
  }
}

function lotOut(days: number | null, over: Partial<EsppLotOut> = {}): EsppLotOut {
  return {
    id: 1, purchase_date: '2026-02-27', qualifying_date: '2026-09-01', shares: '10.0000',
    subscription_price: '100.00000', purchase_fmv: '120.00000', purchase_price: '85.00000',
    sold_date: null, sold_price: null, notes: null, cost_basis: '850.00',
    market_value: null, gain_amount: null, gain_pct: null,
    qualified: false, days_until_qualified: days, is_sold: false,
    ...over,
  }
}

function lotsOut(lots: EsppLotOut[] = []): EsppLotsResponse {
  return { espp_ticker: null, current_price: null, quoted_at: null, lots }
}

// Strip-quiet system default: environment 'dev' suppresses the backup nag (its logic is
// pinned in attention.test.ts, where today is injectable) and no refresh is recorded —
// the same quiet the old { last: null, next_run_at: null } fixture bought.
function systemOut(over: Partial<SystemStatus> = {}): SystemStatus {
  return {
    prices: { last: null, next_run_at: null, scheduler_running: false },
    database: { size_bytes: 123_456_789, alembic_head: 'e7c5a9f4b2d8' },
    backup: null,
    environment: 'dev',
    ...over,
  }
}

// Two people, so the scope row really renders its owner chips (one person hides them).
// The primary is the LOWER id here, which is the order the chips must survive.
const HOUSEHOLD = {
  people: [
    { id: 1, name: 'Edward', is_primary: true },
    { id: 2, name: 'Grace', is_primary: false },
  ],
  marriage_date: null,
}

// DISTINCT types on purpose: Up next allows only ONE payday (2026-09-03 calendar spec
// §14), so six paydays would legitimately rank down to a single row. None of them is a
// deadline, so the strip's order stays plain date order.
const UP_NEXT_TYPES: CalendarEventType[] = [
  'payday',
  'rsu_vest',
  'ex_dividend',
  'espp_purchase',
  'espp_qualify',
  'offering_start',
]

function upNextEvents(count = 6): CalendarEvent[] {
  return Array.from({ length: count }, (_, i) =>
    calendarEvent({
      date: daysAgo(-(i + 1)),
      type: UP_NEXT_TYPES[i % UP_NEXT_TYPES.length],
      label: `Upcoming event ${i + 1}`,
      amount: '6812.44',
      direction: 'in',
    }),
  )
}

interface Payload {
  summary: NetWorthSummary
  ts: NetWorthTimeseries
  holdings: HoldingsResponse
  history: PortfolioHistory
  matrix: SpendingMatrix
  taxes: TaxSummariesOut
  lots: EsppLotsResponse
  taxYears: TaxYearOut[]
  yearly: SpendingYearly
  dividends: DividendOut[]
  system: SystemStatus
  coverage: CoverageOut
  flow: MoneyFlowOut
  /** The current year's withholding GET — only its reconciliation's flag count is read. */
  withholding: WithholdingOut
}

/** A withholding payload carrying just what the Overview reads (contract §0.4(f)). */
function withholdingOut(flagged = 0): WithholdingOut {
  return {
    reconciliation: {
      rows: [],
      flagged_count: flagged,
      liability_if_matched: '0.00',
      balance_if_matched: '0.00',
      flag_above: '250.00',
      notes: [],
    },
  } as unknown as WithholdingOut
}

// Arms all eleven clients at once — the page never renders a partial snapshot, so neither
// does the harness. The strip-quiet defaults (no lots, a filled current tax year, no
// recorded refresh) keep the attention strip out of the tests that are not about it; the
// wall-clock-relative cases (monthly-update nudges) live in attention.test.ts, where
// today is injectable.
function serve(over: Partial<Payload> = {}): Payload {
  const payload: Payload = {
    summary: summaryOut(),
    ts: timeseriesOut(),
    holdings: holdingsOut(),
    history: historyOut(),
    matrix: matrixOut(),
    taxes: { years: [taxSummaryOut(CURRENT_YEAR)] },
    lots: lotsOut(),
    taxYears: [
      { year: CURRENT_YEAR, notes: null, input_count: 21, bracket_count: 42, filing_status: 'single' },
    ],
    yearly: { years: [] },
    dividends: [],
    system: systemOut(),
    coverage: coverageOut(),
    flow: moneyFlowOut(),
    // Strip-quiet: the current year's inputs match the records.
    withholding: withholdingOut(0),
    ...over,
  }
  vi.mocked(fetchSummary).mockResolvedValue(payload.summary)
  vi.mocked(fetchTimeseries).mockResolvedValue(payload.ts)
  vi.mocked(fetchHoldings).mockResolvedValue(payload.holdings)
  vi.mocked(fetchHistory).mockResolvedValue(payload.history)
  vi.mocked(fetchMatrix).mockResolvedValue(payload.matrix)
  vi.mocked(fetchAllTaxSummaries).mockResolvedValue(payload.taxes)
  vi.mocked(fetchLots).mockResolvedValue(payload.lots)
  vi.mocked(fetchTaxYears).mockResolvedValue(payload.taxYears)
  vi.mocked(fetchYearly).mockResolvedValue(payload.yearly)
  vi.mocked(fetchDividends).mockResolvedValue(payload.dividends)
  vi.mocked(fetchSystemStatus).mockResolvedValue(payload.system)
  vi.mocked(fetchCoverage).mockResolvedValue(payload.coverage)
  vi.mocked(fetchCalendar).mockResolvedValue({
    events: upNextEvents(),
    sources: [],
    quote_as_of: null,
  })
  vi.mocked(fetchMoneyFlow).mockResolvedValue(payload.flow)
  vi.mocked(fetchWithholding).mockResolvedValue(payload.withholding)
  return payload
}

function failAll(message = 'overview unavailable'): void {
  const boom = () => Promise.reject(new ApiError(message, 500))
  vi.mocked(fetchSummary).mockImplementation(boom)
  vi.mocked(fetchTimeseries).mockImplementation(boom)
  vi.mocked(fetchHoldings).mockImplementation(boom)
  vi.mocked(fetchHistory).mockImplementation(boom)
  vi.mocked(fetchMatrix).mockImplementation(boom)
  vi.mocked(fetchAllTaxSummaries).mockImplementation(boom)
  vi.mocked(fetchLots).mockImplementation(boom)
  vi.mocked(fetchTaxYears).mockImplementation(boom)
  vi.mocked(fetchYearly).mockImplementation(boom)
  vi.mocked(fetchDividends).mockImplementation(boom)
  vi.mocked(fetchSystemStatus).mockImplementation(boom)
  vi.mocked(fetchCoverage).mockImplementation(boom)
  vi.mocked(fetchCalendar).mockImplementation(boom)
  vi.mocked(fetchMoneyFlow).mockImplementation(boom)
  vi.mocked(fetchWithholding).mockImplementation(boom)
}

function LocationProbe() {
  const location = useLocation()
  return <span data-testid="location">{`${location.pathname}${location.search}`}</span>
}

// Routed, not bare: a click-through has to really UNMOUNT this page the way the app's
// router does. Rendered unconditionally, the page's own scope normalization would re-stamp
// ?owner= onto whatever URL the click navigated to.
function renderPage(entry = '/') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="*" element={null} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  )
}

// The multi-chart and reordering tests exercise the expanded view explicitly.
function renderAllCharts(entry = '/') {
  const view = renderPage(entry)
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
  return view
}

// A promise this file settles by hand — the only way to hold two loads in flight at once
// and choose which one answers first (TaxesPage.test's helper).
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

// The tiles are addressed through their labels: a tile is a label, a value and (sometimes)
// a delta, and "sometimes" is the point of half these tests.
function tileFor(label: string | RegExp): HTMLElement {
  const tile = within(document.querySelector('.kpi-row') as HTMLElement).getByText(label).closest('.stat-tile')
  expect(tile).not.toBeNull()
  return tile as HTMLElement
}

// A hint's SENTENCE lives in its bubble, not its accessible name (motion spec §8: the button
// is named by its first four words so a reader hears the sentence once). Open it, read it,
// then Escape — leaving one pinned would make the next `getByRole('tooltip')` ambiguous.
function hintText(name: RegExp): string {
  fireEvent.click(screen.getByRole('button', { name }))
  const text = screen.getByRole('tooltip').textContent ?? ''
  fireEvent.keyDown(window, { key: 'Escape' })
  return text
}

// The Data status card's rows are <dt>label</dt><dd>value</dd>; this reads the value beside a label.
function statusValue(label: string): HTMLElement {
  const card = document.querySelector('.overview-data-status') as HTMLElement
  return within(card).getByText(label).nextElementSibling as HTMLElement
}

// The spending tile's label no longer carries the month (W2); wait for its VALUE instead.
async function spendingTileShowing(value: string): Promise<HTMLElement> {
  await waitFor(() => expect(valueOf(tileFor('Living spending'))).toBe(value))
  return tileFor('Living spending')
}

function valueOf(tile: HTMLElement): string {
  return tile.querySelector('.stat-value')?.textContent ?? ''
}

function deltaOf(tile: HTMLElement): HTMLElement | null {
  return tile.querySelector('.stat-delta')
}

function categoriesOf(chart: Element): string {
  return chart.getAttribute('data-categories') ?? ''
}

beforeEach(() => {
  vi.clearAllMocks()
  resetPrefsStoreForTests()
  clearSnapshots()
  // useScope falls back to localStorage for keys the URL leaves empty — a scope one test
  // picks would otherwise be the next test's default.
  localStorage.clear()
  vi.mocked(fetchHousehold).mockResolvedValue(HOUSEHOLD)
  vi.mocked(fetchCoverage).mockResolvedValue({ balances: [], spending: [], net_pay: [] })
  vi.mocked(fetchSpendingEvidence).mockResolvedValue({ month: '2026-07-01', review: null, metrics: [],
    comparison: { id: 'living_spending_comparison_average', definition_version: 'spending-v1', label: 'Previous 12 months', definition: 'Eligible previous calendar months', value: '5000', unit: 'USD', scope: 'household', completeness: 'complete', components: [], source_link: '/spending', source_label: 'Entries', as_of: '2026-09-12', warnings: [] },
    rolling: { id: 'living_spending_rolling_average', definition_version: 'spending-v1', label: 'Rolling average', definition: 'Inclusive eligible months', value: '5083.33', unit: 'USD', scope: 'household', completeness: 'complete', components: [], source_link: '/spending', source_label: 'Entries', as_of: '2026-09-12', warnings: [] },
  })
})

/** The eleven-client snapshot exactly as the page stores it (the `flow` leg is its own
 *  isolated track, so it never rides the 'overview' key). */
function snapshotOf(payload: Payload) {
  return {
    summary: payload.summary,
    ts: payload.ts,
    holdings: payload.holdings,
    history: payload.history,
    matrix: payload.matrix,
    taxes: payload.taxes,
    lots: payload.lots,
    taxYears: payload.taxYears,
    yearly: payload.yearly,
    dividends: payload.dividends,
    system: payload.system,
    coverage: payload.coverage,
  }
}

function seedOverview(payload: ReturnType<typeof snapshotOf>, owner: number | 'joint' | 'all' = 'all') {
  setSnapshot(`overview:wealth:${owner}`, { summary: payload.summary, ts: payload.ts })
  setSnapshot(`overview:investments:${owner}`, { holdings: payload.holdings, history: payload.history, dividends: payload.dividends })
  setSnapshot('overview:spending', { matrix: payload.matrix, yearly: payload.yearly, coverage: payload.coverage })
  setSnapshot('overview:planning', { taxes: payload.taxes, lots: payload.lots, taxYears: payload.taxYears, system: payload.system })
}

/** The three PAGE-level charts (net-worth trend, performance, recent spending) in render
 *  order. MoneyFlowCard's sankey trails them and is a documented scope cut for the
 *  entrance-stillness rule — its chart lives inside a child component. */
function pageCharts(): HTMLElement[] {
  return screen.getAllByTestId('echart').slice(0, 3)
}

/** Holds every one of the eleven snapshot clients pending, so anything on screen came
 *  from the seed alone. The two isolated tracks keep their own resolutions. */
function pendAllSnapshotFetches(): void {
  const pending = () => new Promise<never>(() => {})
  vi.mocked(fetchSummary).mockImplementation(pending)
  vi.mocked(fetchTimeseries).mockImplementation(pending)
  vi.mocked(fetchHoldings).mockImplementation(pending)
  vi.mocked(fetchHistory).mockImplementation(pending)
  vi.mocked(fetchMatrix).mockImplementation(pending)
  vi.mocked(fetchAllTaxSummaries).mockImplementation(pending)
  vi.mocked(fetchLots).mockImplementation(pending)
  vi.mocked(fetchTaxYears).mockImplementation(pending)
  vi.mocked(fetchYearly).mockImplementation(pending)
  vi.mocked(fetchDividends).mockImplementation(pending)
  vi.mocked(fetchSystemStatus).mockImplementation(pending)
  vi.mocked(fetchCoverage).mockImplementation(pending)
}

afterEach(() => {
  cleanup()
})

describe('OverviewPage tiles', () => {
  // 2026-09-25 polish spec §4.3/§4.6 (OU-01): the row reserves its badge and delta lines, and while a
  // group loads its slot is a ghost set in the real lines — the hero's in the hero's size — so the
  // row stands at its landed height from the first paint (76px ghosts under 145px tiles before).
  it('stands a steady row of ghosts at the landed geometry while the groups load', () => {
    serve()
    vi.mocked(fetchSummary).mockReturnValue(new Promise(() => {}))
    renderPage()
    const row = document.querySelector('.kpi-row') as HTMLElement
    expect(row.className).toBe('kpi-row kpi-row-steady metric-strip')
    const ghost = row.querySelector('.stat-tile.skeleton-tile') as HTMLElement
    expect(ghost.classList.contains('stat-tile-hero')).toBe(true)
    expect(ghost.querySelector('.skeleton-delta')).not.toBeNull()
  })

  it('renders the four tiles from one snapshot', async () => {
    // Seeded so the paint is a CACHED one: the hero's count-up (spec §8) runs on fresh
    // paints only, and a settling number is not a string this test can pin. The revalidation
    // still goes out and lands the same payload, so every figure below is the snapshot's.
    const payload = serve()
    seedOverview(snapshotOf(payload))
    renderPage()
    await screen.findByText(HERO)

    const hero = tileFor(HERO)
    expect(valueOf(hero)).toBe('$1,234,567.00')
    // formatCurrency does not sign a positive (Intl currency has no plus); the ▲ glyph and
    // the tone class carry direction, and formatPct signs the percent.
    // What the change spans, in the user's own words — never "MoM" (2026-09-23 spec §T1).
    expect(deltaOf(hero)?.textContent).toBe(
      '▲ $10,000 (+0.8%) · Jul 1 → Aug 1',
    )
    expect(deltaOf(hero)?.className).toContain('stat-delta-positive')
    expect(hero.className).toContain('stat-tile-hero')

    // Down day on an up position: the tone is negative even though unrealized gain is
    // large. Both figures are the server's own totals fields — and the day they belong to
    // is the NEWEST quote's, which in this fixture is yesterday's, so the delta is dated
    // rather than called "today" (audit item 15).
    const portfolio = tileFor('Portfolio')
    expect(valueOf(portfolio)).toBe('$812,345.67')
    expect(deltaOf(portfolio)?.textContent).toBe(
      `▼ -$2,500 (-0.3%) on ${formatDate(daysAgo(1))}`,
    )
    expect(deltaOf(portfolio)?.className).toContain('stat-delta-negative')

    // Spending up is BAD, and glyph and tone are DECOUPLED so that both can be true at once:
    // 6,000 against a 5,000 average went UP (▲, honest about the number) and that is BAD
    // (red, plus the word "over"). A tone-derived glyph would have printed ▼ on a month that
    // rose. Direction × whether-up-is-good is the caller's job — StatTile.
    const spending = tileFor('Living spending')
    expect(valueOf(spending)).toBe('$6,000.00')
    expect(deltaOf(spending)?.textContent).toBe('▲ over $5,000 12-mo avg · Jul 2026')
    expect(deltaOf(spending)?.className).toContain('stat-delta-negative')

    const tax = tileFor(`Estimated tax — ${CURRENT_YEAR} (est.)`)
    expect(valueOf(tax)).toBe('$123,456.78')
    expect(deltaOf(tax)?.textContent).toBe('24.7% effective rate · Household')
    expect(deltaOf(tax)?.textContent).not.toMatch(/[▲▼]/)
  })

  // RATIFIED (spec review): both halves of a delta or neither. A bare amount with no rate
  // beside it reads as a total rather than as a change, so a half-served delta is dropped
  // whole rather than printed half-dressed. The two tiles that pair an amount with a
  // percent each get a pin, because "one field is null" is a shape the server really sends.
  it('drops the hero delta when the server sends an amount with no rate', async () => {
    // Cached paint (see above): the hero VALUE is pinned here too, so the count-up stays off.
    const payload = serve({ summary: summaryOut({ mom_delta: '100.00', mom_pct: null }) })
    seedOverview(snapshotOf(payload))
    renderPage()
    await screen.findByText(HERO)

    const hero = tileFor(HERO)
    expect(valueOf(hero)).toBe('$1,234,567.00')
    expect(deltaOf(hero)?.textContent).toBe('')
    // Not the amount alone, either — the whole delta node is gone.
    expect(screen.queryByText(/\$100\.00/)).toBeNull()
  })

  // Audit item 15: "today" is a claim about the quote, not about the tile.
  it('says "today" only when the newest quote really is today’s', async () => {
    const fresh = todayIso()
    serve({ holdings: holdingsOut({ as_of: fresh, latest_quote_at: fresh }) })
    renderPage()
    await screen.findByText(HERO)
    expect(deltaOf(tileFor('Portfolio'))?.textContent).toBe('▼ -$2,500 (-0.3%) today')
  })

  it('dates the portfolio delta from the NEWEST quote, not the oldest', async () => {
    // as_of is the OLDEST quote across holdings (one manual-priced straggler pins it);
    // latest_quote_at is the newest, and the day change belongs to that one.
    serve({ holdings: holdingsOut({ as_of: daysAgo(30), latest_quote_at: daysAgo(3) }) })
    renderPage()
    await screen.findByText(HERO)
    expect(deltaOf(tileFor('Portfolio'))?.textContent).toBe(
      `▼ -$2,500 (-0.3%) on ${formatDate(daysAgo(3))}`,
    )
  })

  it('names no day at all when there is no quote to date the change from', async () => {
    serve({ holdings: holdingsOut({ as_of: null, latest_quote_at: null }) })
    renderPage()
    await screen.findByText(HERO)
    // Not "today": with nothing quoted there is no day to name, so the word is omitted
    // rather than guessed (review round).
    expect(deltaOf(tileFor('Portfolio'))?.textContent).toBe('▼ -$2,500 (-0.3%)')
  })

  it('drops the portfolio delta when the day change has an amount but no rate', async () => {
    const totals = { ...holdingsOut().totals, day_change_amount: '-5.00', day_change_pct: null }
    serve({ holdings: holdingsOut({ totals }) })
    renderPage()
    await screen.findByText(HERO)

    const portfolio = tileFor('Portfolio')
    expect(valueOf(portfolio)).toBe('$812,345.67')
    expect(deltaOf(portfolio)?.textContent).toBe('')
    expect(screen.queryByText(/today/)).toBeNull()
  })

  it('tones the spending tile positive when the month came in under the average', async () => {
    serve({ matrix: matrixOut({ totals: [...Array<string>(11).fill('5000.00'), '4000.00'] }) })
    renderPage()

    const tile = await spendingTileShowing('$4,000.00')
    // The mirror of the case above: the number went DOWN (▼) and that is GOOD (green,
    // "under"). Same decoupling, opposite signs — here glyph and tone happen to agree.
    expect(deltaOf(tile)?.textContent).toBe('▼ under $5,000 12-mo avg · Jul 2026')
    expect(deltaOf(tile)?.className).toContain('stat-delta-positive')
  })

  // Audit item 14: the matrix months are a UNION of spending rows and net-pay rows, so a
  // month nobody entered comes back as an explicit "0.00" and used to drag the tile's own
  // comparison average down. /coverage names those months, and the page already has it.
  it('leaves a month nobody entered out of the tile’s 12-month average', async () => {
    // Jun 2026 saved with every category $0.00; the ten months before it are 5,000 each.
    const blank = SPEND_MONTHS[10]
    serve({
      matrix: matrixOut({ totals: [...Array<string>(10).fill('5000.00'), '0.00', '6000.00'] }),
      coverage: coverageOut({ spending_empty: [blank] }),
    })
    renderPage()

    const tile = await spendingTileShowing('$6,000.00')
    // Counted at full weight the eleven priors average $4,545.45; with June out they are
    // the ten real months, and the comparison is the $5,000.00 the household actually spends.
    expect(deltaOf(tile)?.textContent).toBe('▲ over $5,000 12-mo avg · Jul 2026')
  })

  it('says nothing about a cashflow-only trailing month', async () => {
    // The matrix months are a UNION of spending rows and net-pay rows, so a month whose
    // paycheck is entered but whose spending is not comes back with an explicit "0.00".
    // A green "▼ under $5,000.00 avg" would congratulate the user for an unentered month.
    serve({ matrix: matrixOut({ totals: [...Array<string>(11).fill('5000.00'), '0.00'],
      default_month: null, living_total: [...Array<string>(11).fill('5000.00'), '0.00'],
      comparison_average: [...Array<null>(11).fill(null), '5000.00'],
    }) })
    renderPage()
    await screen.findByText(HERO)

    const tile = tileFor('Living spending')
    expect(valueOf(tile)).toBe('—')
    expect(deltaOf(tile)?.textContent).toBe('')
    expect(screen.queryByText(/12-mo avg/)).toBeNull()
  })

  // The two edges of that guard, pinned so a later widening of it cannot swallow a real
  // month. The guard fires only when there is an average ABOVE zero to be measured against
  // — that is what makes a $0.00 month suspicious rather than merely quiet.
  it('shows a first-ever month of zero rather than swallowing it', async () => {
    // Month one: nothing before it, so avg12 is null and there is nothing to compare to.
    // The tile is not suppressed — the user entered this month, it really was $0.00, and a
    // dash here would look like a load failure.
    serve({ matrix: matrixOut({ months: [SPEND_MONTHS[0]], totals: ['0.00'] }) })
    renderPage()
    const tile = await spendingTileShowing('$0.00')
    // The month still has a home: the delta line, neutral, no glyph.
    expect(deltaOf(tile)?.textContent).toBe('Aug 2025')
    expect(deltaOf(tile)?.className).toContain('stat-delta-neutral')
  })

  it('describes equal spending and comparison values neutrally, including zero', async () => {
    serve({ matrix: matrixOut({ totals: Array<string>(12).fill('0.00'), comparison_average: Array<string>(12).fill('0.00') }) })
    renderPage()
    const tile = await spendingTileShowing('$0.00')
    expect(deltaOf(tile)?.textContent).toBe('at $0 12-mo avg · Jul 2026')
    expect(deltaOf(tile)?.className).toContain('stat-delta-neutral')
  })

  it('marks a past tax year as the latest one on file', async () => {
    serve({ taxes: { years: [taxSummaryOut(CURRENT_YEAR - 1)] } })
    renderPage()
    await screen.findByText(`Estimated tax — ${CURRENT_YEAR - 1} (latest)`)

    expect(valueOf(tileFor(`Estimated tax — ${CURRENT_YEAR - 1} (latest)`))).toBe('$123,456.78')
    expect(deltaOf(tileFor(`Estimated tax — ${CURRENT_YEAR - 1} (latest)`))?.textContent).toContain('24.7% effective rate')
  })

  it('marks a future-only tax year as planned', async () => {
    // A year row exists the moment anything is entered for it — a forward-planning year can
    // sit in the feed alone, and the tile must not call next year's projection an estimate
    // of this one.
    serve({ taxes: { years: [taxSummaryOut(CURRENT_YEAR + 1)] } })
    renderPage()

    expect(await screen.findByText(`Estimated tax — ${CURRENT_YEAR + 1} (planned)`)).toBeTruthy()
  })

  it('leaves the tax tile blank when no year has been touched', async () => {
    serve({ taxes: { years: [] } })
    renderPage()
    await screen.findByText(HERO)

    const tile = tileFor('Estimated tax')
    expect(valueOf(tile)).toBe('—')
    // No year in the label, no crash reaching into a summary that is not there.
    expect(screen.queryByText(/Estimated tax — /)).toBeNull()
  })

  it('keeps the estimated tax amount while showing an unavailable effective rate', async () => {
    // A year row exists the moment anything is entered against it, and the server sends a
    // null effective_rate until there is income to divide by. The label still names the
    // year (there IS a year on file) while the value admits it cannot state a rate — the
    // formatter's dash, not a 0.0% that would read as a tax-free year.
    serve({ taxes: { years: [taxSummaryOut(CURRENT_YEAR, null)] } })
    renderPage()
    await screen.findByText(`Estimated tax — ${CURRENT_YEAR} (est.)`)

    const tile = tileFor(`Estimated tax — ${CURRENT_YEAR} (est.)`)
    expect(valueOf(tile)).toBe('$123,456.78')
    expect(deltaOf(tile)?.textContent).toBe('— effective rate · Household')
  })

  // T1/C4 (2026-09-13 audit): the review state rides the tile as a badge; the comparison
  // sentence lives in the Data status card.
  it('badges the spending tile with a non-closed review state and states the comparison in Data status', async () => {
    serve()
    const base = await fetchSpendingEvidence()
    const review: MonthReview = { month: '2026-07-01', state: 'unreviewed_history', input_revision: 'r', reviewed: { balances: false, spending: false, take_home: false }, coverage: { balances: true, spending: true, take_home: true, spending_nonzero: true, missing_account_ids: [], missing_category_ids: [] }, can_close: false, blockers: [], eligible_spending: true, eligible_savings: true, legacy_eligible: true, closed_at: null, closed_by: null, source_link: '/update?month=2026-07-01' }
    vi.mocked(fetchSpendingEvidence).mockResolvedValue({ ...base, review })
    renderPage()
    const tile = await spendingTileShowing('$6,000.00')
    await waitFor(() => expect(tile.querySelector('.stat-badge')?.textContent).toBe(REVIEW_LABELS.unreviewed_history))
    expect(within(document.querySelector('.overview-data-status') as HTMLElement).getByText('Living spending compares Jul 2026 with 0 eligible months.')).toBeTruthy()
    cleanup()
    vi.mocked(fetchSpendingEvidence).mockResolvedValue({ ...base, review: { ...review, state: 'closed' } })
    renderPage()
    const closed = await spendingTileShowing('$6,000.00')
    await waitFor(() => expect(screen.getByText('Living spending compares Jul 2026 with 0 eligible months.')).toBeTruthy())
    expect(closed.querySelector('.stat-badge')).toBeNull()
  })
})

describe('OverviewPage snapshot fan-out', () => {
  it('asks each client for the shape the page actually draws', async () => {
    // The mocked EChart cannot tell a monthly series from a quarterly one, so the one
    // request that carries an argument — the timeseries granularity — is pinned here: a
    // silent swap would still render three charts and pass every other test in this file.
    serve()
    renderPage()
    await screen.findByText(HERO)

    expect(fetchTimeseries).toHaveBeenCalledWith('monthly', null)
  })

  // The pages it links into ask for some of the same things (2026-12-15 design idea 5): a fresh
  // answer seeds exactly those, under the destination's own key, and nothing else.
  it('seeds Net worth and Spending from the same requests, and never Portfolio', async () => {
    const payload = serve()
    renderPage()
    await screen.findByText(HERO)
    await waitFor(() => expect(getSnapshot('spending')).toBeDefined())
    expect(getSnapshot('net-worth:monthly:all:latest')).toEqual({ ts: payload.ts, summary: payload.summary })
    expect(isSeeded('net-worth:monthly:all:latest')).toBe(true)
    // The matrix and rollup pair only: coverage is the scope row's, not Spending's snapshot.
    expect(getSnapshot('spending')).toEqual({ matrix: payload.matrix, yearly: payload.yearly })
    expect(isSeeded('spending')).toBe(true)
    // Portfolio paints thirteen feeds as one; Overview holds three.
    expect(getSnapshot('portfolio:all')).toBeUndefined()
  })

  it("seeds Net worth under the scope's own owner, never the household's key", async () => {
    serve()
    renderPage('/?owner=2')
    await waitFor(() => expect(getSnapshot('net-worth:monthly:2:latest')).toBeDefined())
    expect(getSnapshot('net-worth:monthly:all:latest')).toBeUndefined()
  })

  // The travelling figure (shell/figureTravel): each headline tile marks its figure once, so the
  // one figure a link carries is never ambiguous.
  it('marks each travelling figure on exactly one element', async () => {
    // Painted from Overview's own cache, so no tile is mid count-up (a counting figure is unmarked).
    seedOverview(snapshotOf(serve()))
    const { container } = renderPage()
    await screen.findByText(HERO)
    for (const id of ['net-worth', 'portfolio', 'spending']) {
      const marked = container.querySelectorAll(`[data-figure-travel="${id}"]`)
      expect(marked).toHaveLength(1)
      expect(marked[0].classList.contains('stat-value-figure')).toBe(true)
    }
    // The name itself is set only for a capture, never at rest.
    expect(container.querySelector('[data-figure-travelling]')).toBeNull()
  })

  it("leaves a destination's own snapshot alone", async () => {
    const own = { ts: timeseriesOut(), summary: summaryOut() }
    setSnapshot('net-worth:monthly:all:latest', own)
    serve()
    renderPage()
    await screen.findByText(HERO)
    await waitFor(() => expect(getSnapshot('spending')).toBeDefined())
    expect(getSnapshot('net-worth:monthly:all:latest')).toBe(own)
    expect(isSeeded('net-worth:monthly:all:latest')).toBe(false)
  })

  it('refetches all eleven clients on Refresh', async () => {
    // One snapshot, one round trip per client: Refresh re-reads the WHOLE page rather than
    // topping up a tile, which is what keeps the tiles and the charts on the same instant.
    serve()
    renderPage()
    await screen.findByText(HERO)

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(fetchSummary).toHaveBeenCalledTimes(2))

    for (const client of [
      fetchSummary, fetchTimeseries, fetchHoldings, fetchHistory, fetchMatrix,
      fetchAllTaxSummaries, fetchLots, fetchTaxYears, fetchYearly, fetchDividends,
      fetchSystemStatus,
    ]) {
      expect(client).toHaveBeenCalledTimes(2)
    }
  })
})

describe('OverviewPage charts', () => {
  it('feeds the net-worth trend, the performance lines and the bars', async () => {
    // Captured once: daysAgo(1) called twice could straddle UTC midnight and disagree.
    const quoted = daysAgo(1)
    // Regression: as_of is the OLDEST quote — here a stale manual-priced straggler. The
    // live category must come from latest_quote_at, or the ping retires the moment the
    // weekly series' last row is newer than the stalest holding.
    serve({ holdings: holdingsOut({ as_of: daysAgo(30), latest_quote_at: quoted }) })
    renderAllCharts()

    await screen.findByText(HERO)
    const charts = screen.getAllByTestId('echart')
    expect(charts).toHaveLength(4)
    // Spark first (net-worth months), performance second (weekly dates + the live
    // category derived from the quote bar date), bars last.
    expect(categoriesOf(charts[0])).toBe(NW_MONTHS.map(formatMonth).join(','))
    expect(categoriesOf(charts[1])).toBe(
      ['Jul 27, 2026', 'Aug 3, 2026', 'Aug 10, 2026', formatDate(quoted)].join(','),
    )
    expect(categoriesOf(charts[2])).toBe(
      'Aug 2025,Sep 2025,Oct 2025,Nov 2025,Dec 2025,Jan 2026,Feb 2026,Mar 2026,Apr 2026,May 2026,Jun 2026,Jul 2026',
    )
    expect(categoriesOf(charts[3])).toBe('') // the money-flow sankey has no category axis
    // Each card drills into the page that owns the numbers.
    expect(screen.getByRole('link', { name: /Open net worth/ }).getAttribute('href')).toBe('/net-worth')
    expect(screen.getByRole('link', { name: /Open portfolio/ }).getAttribute('href')).toBe('/portfolio')
    expect(screen.getByRole('link', { name: /Open spending/ }).getAttribute('href')).toBe('/spending')
  })
})

describe('OverviewPage data status card', () => {
  it('dates the quotes and stands each hand-entered feed on its own month, inside the agenda column', async () => {
    const quoted = daysAgo(1)
    serve({ holdings: holdingsOut({ as_of: quoted }) })
    renderPage()

    await waitFor(() => expect(statusValue('Prices as of').textContent).toBe(formatDate(quoted)))
    // Yesterday's bar is not stale — no amber.
    expect(statusValue('Prices as of').className).not.toContain('stale')
    expect(statusValue('Balances through').textContent).toBe(formatMonth(YEAR_MONTHS[6]))
    expect(statusValue('Spending through').textContent).toBe(formatMonth(YEAR_MONTHS[6]))
    expect(statusValue('Net pay through').textContent).toBe(formatMonth(YEAR_MONTHS[6]))
    // Level feeds: nothing ambers.
    expect(document.querySelectorAll('.overview-data-status .stale')).toHaveLength(0)
    // It is a card in the agenda column — no bare footer row, no orphan sentence (T1, T2).
    expect(document.querySelector('.overview-agenda-column .overview-data-status')).not.toBeNull()
    expect(document.querySelector('.overview-freshness')).toBeNull()
    expect(screen.queryByText(/^Living spending: /)).toBeNull()
  })

  it('dates the balances, names what is still to come and ambers only an overdue feed', async () => {
    // The server's day and answer for that day (2026-09-23 spec §T4): Sep 1 balances final,
    // August's flows overdue — the fixtures' own year, so the words hold on any real date.
    const today = `${CURRENT_YEAR}-09-20`
    setServerToday(today)
    serve({ coverage: { ...LAGGING, time: timeStatus(today, { flows_due: [flowsPart(AUG, { overdue: true })] }) } })
    renderPage()

    await waitFor(() =>
      expect(statusValue('Spending through').textContent).toBe(`${formatMonth(YEAR_MONTHS[6])} · Aug overdue`),
    )
    expect(statusValue('Spending through').className).toContain('stale')
    expect(statusValue('Balances as of').textContent).toBe('Sep 1')
    expect(statusValue('Balances as of').className).not.toContain('stale')
    expect(statusValue('Net pay through').textContent).toBe(`${formatMonth(YEAR_MONTHS[6])} · Aug overdue`)
    expect(statusValue('Net pay through').className).toContain('stale')
  })

  it('ambers a quote date that has gone stale — and the strip says the same thing', async () => {
    const quoted = daysAgo(9)
    serve({ holdings: holdingsOut({ as_of: quoted }) })
    renderPage()

    await waitFor(() => expect(statusValue('Prices as of').className).toContain('stale'))
    // Two registers for one fact: the card states it, the strip makes it a task.
    expect(screen.getByRole('link', { name: /Quotes are stale/ }).getAttribute('href')).toBe('/portfolio')
  })
})

describe('OverviewPage year to date', () => {
  it('leads with the total rate, names every window, and reads living spend', async () => {
    // The server's day and a Jan 1 snapshot in the fixtures' own year: the net-worth words
    // hold on any real date (2026-09-23 spec §T2).
    setServerToday(`${CURRENT_YEAR}-09-20`)
    serve({
      ts: timeseriesOut({ months: [`${CURRENT_YEAR}-01-01`, AUG, SEP] }),
      yearly: {
        years: [
          {
            year: CURRENT_YEAR,
            by_category: [],
            total: '32000.00',
            net_pay_total: '90000.00',
            savings_rate: '0.644444',
            living_total: '27000.00',
            tax_total: '4000.00',
            transfer_total: '1000.00',
            cash_savings: '58000.00',
            payroll_savings: '12000.00',
            total_savings: '70000.00',
            total_savings_rate: '0.686274',
            months_matched: 7,
          },
        ],
      },
      dividends: [
        {
          id: 1, security_id: 1, account: null, pay_date: `${CURRENT_YEAR}-03-15`,
          amount: '120.50', source: 'manual', ex_date: null, per_share: null,
          shares_held: null, notes: null,
        },
        // Last year's payout must stay OUT of this year's sum.
        {
          id: 2, security_id: 1, account: null, pay_date: `${CURRENT_YEAR - 1}-12-15`,
          amount: '999.00', source: 'manual', ex_date: null, per_share: null,
          shares_held: null, notes: null,
        },
      ],
    })
    renderPage()

    await screen.findByText(`Year to date — ${CURRENT_YEAR}`)
    // Living spend, not the raw total that carries April's tax bill.
    expect(screen.getByText('$27,000.00')).toBeTruthy()
    expect(screen.queryByText('$32,000.00')).toBeNull()
    expect(screen.getByText('$90,000.00')).toBeTruthy()
    // The headline rate is the TOTAL one; cash rides beside it.
    expect(screen.getByText('68.6% total')).toBeTruthy()
    expect(screen.getByText(/\$70,000\.00 · cash 64\.4% \(\$58,000\.00\)/)).toBeTruthy()
    // Every figure names its window (spec §3) — net worth from the Jan 1 balances to the
    // current ones, both ends named (2026-09-23 spec §T2).
    expect(screen.getAllByText('Jan–Jul')).toHaveLength(3)
    expect(screen.getByText('since Jan 1 (to Sep 1)')).toBeTruthy()
    // The dividend sum is this year's payments only.
    expect(screen.getByText('$120.50')).toBeTruthy()
    expect(screen.queryByText('$999.00')).toBeNull()
  })

  it('states the cash rate alone on a backend older than the savings service', async () => {
    serve({
      yearly: {
        years: [
          {
            year: CURRENT_YEAR, by_category: [], total: '32000.00',
            net_pay_total: '90000.00', savings_rate: '0.644444',
          },
        ],
      },
    })
    renderPage()

    await screen.findByText(`Year to date — ${CURRENT_YEAR}`)
    // The word "cash" is what keeps it from being read as the total rate; a dash here
    // would hide a figure the user's own data still supports.
    expect(screen.getByText('64.4% cash')).toBeTruthy()
    expect(screen.queryByText(/total/)).toBeNull()
    const saved = screen.getByText('Saved').closest('.ytd-fact')
    expect(saved?.querySelector('dd')?.textContent).not.toBe('—')
  })

  it('dashes the savings row in a year nothing matched, rather than printing a zero', async () => {
    serve({
      coverage: coverageOut({ net_pay: [], latest: { balances: YEAR_MONTHS[6], spending: YEAR_MONTHS[6], net_pay: null } }),
      yearly: {
        years: [
          {
            // With nothing matched the server's matched sums are ZERO and its rates null
            // (services/savings.py's `rollup`) — the shape this row must dash on.
            year: CURRENT_YEAR, by_category: [], total: '32000.00', net_pay_total: null,
            savings_rate: null, living_total: '0.00', total_savings: null,
            total_savings_rate: null, cash_savings: null, months_matched: 0,
          },
        ],
      },
    })
    renderPage()

    await screen.findByText(`Year to date — ${CURRENT_YEAR}`)
    const saved = screen.getByText('Saved').closest('.ytd-fact')
    expect(saved?.querySelector('dd')?.textContent).toBe('—')
  })

  it('stays off a fresh database — the empty states already carry the message', async () => {
    serve({
      ts: timeseriesOut({ months: [], net_worth: [], mom_pct: [], notes: [] }),
      yearly: { years: [] },
      dividends: [],
    })
    renderPage()
    await screen.findByText(HERO)

    expect(screen.queryByRole('heading', { name: /Year to date/ })).toBeNull()
  })

  it('reads "Dividends" with the ex-date note as a sub-label, and keeps the net-worth amount whole', async () => {
    setServerToday(`${CURRENT_YEAR}-09-20`)
    serve({
      ts: timeseriesOut({ months: [`${CURRENT_YEAR}-01-01`, AUG, SEP] }),
      yearly: { years: [{ year: CURRENT_YEAR, by_category: [], total: '1.00', net_pay_total: '2.00', savings_rate: '0.5' }] },
    })
    renderPage()
    await screen.findByText(`Year to date — ${CURRENT_YEAR}`)
    const dividends = screen.getByText('Dividends').closest('dt') as HTMLElement
    expect(dividends.querySelector('.ytd-sub')?.textContent).toContain('ex-date for automatic records')
    const netWorth = screen.getByText('Net worth', { selector: 'dt' }).closest('.ytd-fact') as HTMLElement
    expect(netWorth.querySelector('dd .ytd-value')?.textContent).toContain('$34,567.00')
    expect(netWorth.querySelector('dd .ytd-sub')?.textContent).toBe('since Jan 1 (to Sep 1)')
  })

  it('reserves the year-to-date slot with a ghost while its feeds are pending', async () => {
    const payload = serve({ yearly: { years: [{ year: CURRENT_YEAR, by_category: [], total: '1.00', net_pay_total: '2.00', savings_rate: '0.5' }] } })
    const dividends = deferred<DividendOut[]>()
    vi.mocked(fetchDividends).mockImplementation(() => dividends.promise)
    renderPage()
    await screen.findByText(HERO)
    expect(document.querySelector('.overview-deeper .span-12 .loading-fallback')).not.toBeNull()
    expect(screen.queryByRole('heading', { name: /Year to date/ })).toBeNull()
    await act(async () => { dividends.resolve(payload.dividends) })
    expect(await screen.findByRole('heading', { name: /Year to date/ })).toBeTruthy()
    expect(document.querySelector('.overview-deeper .loading-fallback')).toBeNull()
  })
})

// 2026-09-23 spec §T1 on a fixed product day: the real-data copy on Sep 23 — Oct 1 balances typed
// early on Sep 22 — and the same balances confirmed on Oct 1.
describe('OverviewPage — the net-worth tile by date (2026-09-23 spec §T1)', () => {
  const EARLY = summaryOut({
    month: '2026-10-01',
    net_worth: '933250.90',
    mom_delta: '126583.02',
    mom_pct: '0.156920',
    as_of: '2026-09-22',
    recorded_on: '2026-09-22',
    provisional: true,
    previous: { month: '2026-09-01', as_of: '2026-09-01', recorded_on: '2026-09-01', provisional: false },
    days_since_previous: 21,
  })

  it('reads "as of Sep 22 · Provisional · since Sep 1 · 21 days" — never MoM', async () => {
    setServerToday('2026-09-23')
    seedOverview(snapshotOf(serve({ summary: EARLY })))
    renderPage()
    await screen.findByText('Net worth — as of Sep 22')
    const hero = tileFor('Net worth — as of Sep 22')
    expect(hero.textContent).toContain('Provisional')
    expect(deltaOf(hero)?.textContent).toBe('▲ $126,583 (+15.7%) since Sep 1 · 21 days')
    expect(screen.queryByText(/MoM/)).toBeNull()
  })

  it('names the month the change covers between two final 1sts, and its story while it is due', async () => {
    setServerToday('2026-10-03')
    const final = summaryOut({ ...EARLY, as_of: '2026-10-01', recorded_on: '2026-10-01', provisional: false, days_since_previous: 30 })
    const coverage = coverageOut({
      time: timeStatus('2026-10-03', { flows_due: [flowsPart('2026-09-01', { spending: 'partial' })] }),
    })
    seedOverview(snapshotOf(serve({ summary: final, coverage })))
    renderPage()
    await screen.findByText('Net worth — as of Oct 1')
    const hero = tileFor('Net worth — as of Oct 1')
    expect(hero.textContent).not.toContain('Provisional')
    await waitFor(() =>
      expect(deltaOf(hero)?.textContent).toBe(
        '▲ $126,583 (+15.7%) · Sep 1 → Oct 1 · spending not complete yet',
      ),
    )
  })

  // Spec review M8: the T1 gap case on the page itself — Oct 1 against Aug 1, September's
  // balances never recorded: the change says what it is since and how long, not whose story it is.
  it('names a gap in months: "since Aug 1 · 2 months"', async () => {
    setServerToday('2026-10-03')
    const gap = summaryOut({
      ...EARLY,
      as_of: '2026-10-01',
      recorded_on: '2026-10-01',
      provisional: false,
      previous: { month: '2026-08-01', as_of: '2026-08-01', recorded_on: '2026-08-01', provisional: false },
      days_since_previous: 61,
    })
    seedOverview(snapshotOf(serve({ summary: gap })))
    renderPage()
    await screen.findByText('Net worth — as of Oct 1')
    const hero = tileFor('Net worth — as of Oct 1')
    expect(hero.textContent).not.toContain('Provisional')
    expect(deltaOf(hero)?.textContent).toBe('▲ $126,583 (+15.7%) since Aug 1 · 2 months')
  })

  it('carries the as-of date, the provisional completeness and the reason on its receipt', async () => {
    setServerToday('2026-09-23')
    seedOverview(snapshotOf(serve({ summary: EARLY })))
    renderPage()
    await screen.findByText('Net worth — as of Sep 22')
    fireEvent.click(screen.getByRole('button', { name: /^About this number: Net worth/ }))
    const receipt = await screen.findByText(/in your latest balances\. Recorded Sep 22\. Balances recorded before their date stay provisional until saved again on or after it\./)
    expect(receipt).toBeTruthy()
    expect(screen.getAllByText('Provisional — recorded before its date').length).toBeGreaterThan(0)
    expect(screen.getAllByText('2026-09-22').length).toBeGreaterThan(0)
  })

  it('reads a snapshot with no recorded date as final, and an owner scope the same way', async () => {
    setServerToday('2026-09-23')
    const undated = summaryOut({ recorded_on: null })
    seedOverview(snapshotOf(serve({ summary: undated })))
    renderPage()
    await screen.findByText('Net worth — as of Aug 1')
    expect(tileFor('Net worth — as of Aug 1').textContent).not.toContain('Provisional')
    cleanup()
    seedOverview(snapshotOf(serve({ summary: EARLY })), 1)
    renderPage('/?owner=1')
    await screen.findByText('Net worth — as of Sep 22')
    expect(deltaOf(tileFor('Net worth — as of Sep 22'))?.textContent).toBe('▲ $126,583 (+15.7%) since Sep 1 · 21 days')
  })
})

describe('OverviewPage attention strip', () => {
  it('stays absent when nothing needs doing', async () => {
    // Strip-quiet defaults: current month covered (NW_MONTHS), fresh quote, no lots, a
    // filled current tax year. No "all clear" badge either — silence IS the all-clear.
    serve()
    renderPage()
    await screen.findByText(HERO)

    expect(screen.queryByRole('navigation', { name: 'Needs attention' })).toBeNull()
  })

  it('keeps actionable data checks separate from the dated calendar agenda', async () => {
    const current = currentMonthIso()
    serve({
      // The server says this month's balances are missing and late (2026-09-23 spec §T3) — its
      // answer is data, so the line is pinnable on a real clock; the rules behind it are
      // pinned in attention.test.ts, where the day is injected.
      coverage: coverageOut({
        time: timeStatus(todayIso(), { balances: balancesPart(current, null, true) }),
      }),
      lots: lotsOut([lotOut(5)]),
      taxYears: [
        { year: CURRENT_YEAR, notes: null, input_count: 0, bracket_count: 42, filing_status: 'single' },
      ],
      system: systemOut({ environment: 'prod' }),
    })
    renderPage()

    const strip = await screen.findByRole('navigation', { name: 'Needs attention' })
    const update = screen.getByRole('link', { name: /balances are overdue — due / })
    expect(update.getAttribute('href')).toBe(`/update?month=${current}&step=balances`)
    // Late is a warning: the amber accent, not the to-do's neutral one.
    expect(update.className).not.toContain('is-todo')
    expect(screen.queryByRole('link', { name: /An ESPP lot qualifies in 5 days/ })).toBeNull()
    expect(screen.getByRole('heading', { name: /Up next/ })).toBeTruthy()
    expect(
      screen
        .getByRole('link', { name: new RegExp(`${CURRENT_YEAR}'s tax inputs are empty`) })
        .getAttribute('href'),
      // The year is named: a bare /taxes opens the newest year that HAS inputs, never this one.
    ).toBe(`/taxes?year=${CURRENT_YEAR}`)
    expect(
      screen
        .getByRole('link', { name: /Nightly backup hasn't run recently/ })
        .getAttribute('href'),
    ).toBe('/settings#backups')
    expect(strip.querySelectorAll('a')).toHaveLength(3)
  })

  it('turns what is due into wizard links for those months, a to-do until it is late', async () => {
    serve({
      coverage: {
        ...LAGGING,
        time: timeStatus(todayIso(), { flows_due: [flowsPart(AUG, { spending: 'partial' })] }),
      },
    })
    renderPage()

    await screen.findByRole('navigation', { name: 'Needs attention' })
    // The strip appends its own arrow glyph, so the accessible name is matched, not equalled.
    const flows = screen.getByRole('link', { name: /^Finish August spending and enter take-home/ })
    expect(flows.getAttribute('href')).toBe(`/update?month=${AUG}&step=spending`)
    expect(flows.className).toContain('is-todo')
    expect(
      screen
        .getByRole('link', { name: new RegExp(`^${formatMonth(SEP)} was saved with no spending`) })
        .getAttribute('href'),
    ).toBe(`/update?month=${SEP}&step=spending`)
  })

  // C1 (2026-09-13 audit): a past open month is a to-do with a verb; a closed one is silence.
  it('lists past review months as actions in the strip and never a closed one', async () => {
    const reviewOut = (month: string, state: MonthReview['state']): MonthReview => ({ month, state, input_revision: 'r', reviewed: { balances: true, spending: true, take_home: true }, coverage: { balances: true, spending: true, take_home: true, spending_nonzero: true, missing_account_ids: [], missing_category_ids: [] }, can_close: true, blockers: [], eligible_spending: true, eligible_savings: true, legacy_eligible: false, closed_at: null, closed_by: null, source_link: `/update?month=${month}` })
    const past = addMonths(currentMonthIso(), -2)
    const closed = addMonths(currentMonthIso(), -3)
    serve({ coverage: coverageOut({ review_months: [reviewOut(past, 'ready_to_review'), reviewOut(closed, 'closed')] }) })
    renderPage()
    const strip = await screen.findByRole('navigation', { name: 'Needs attention' })
    const row = within(strip).getByRole('link', { name: `${formatMonth(past)} is ready to close Review` })
    expect(row.getAttribute('href')).toBe(`/update?month=${past}&step=review`)
    expect(within(strip).queryByRole('link', { name: new RegExp(formatMonth(closed)) })).toBeNull()
    expect(strip.querySelectorAll('a')).toHaveLength(1)
  })
})

describe('OverviewPage — the server’s year (2026-09-23 spec §W11)', () => {
  afterEach(() => vi.useRealTimers())

  it('reads the tax year the server is in, not the browser’s', async () => {
    // New Year's Eve evening in Pacific time: the browser still says Dec 31 while the product
    // clock has turned. setup.ts forgets the server day after every test.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(CURRENT_YEAR, 11, 31, 23, 30))
    setServerToday(`${CURRENT_YEAR + 1}-01-01`)
    serve({
      taxes: { years: [taxSummaryOut(CURRENT_YEAR), taxSummaryOut(CURRENT_YEAR + 1)] },
      taxYears: [CURRENT_YEAR, CURRENT_YEAR + 1].map((year) => ({
        year, notes: null, input_count: 21, bracket_count: 42, filing_status: 'single' as const,
      })),
    })
    renderPage()
    expect(await screen.findByText(`Estimated tax — ${CURRENT_YEAR + 1} (est.)`)).toBeTruthy()
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledWith(CURRENT_YEAR + 1))
    expect(vi.mocked(fetchWithholding)).not.toHaveBeenCalledWith(CURRENT_YEAR)
  })
})

describe('OverviewPage tax drift (2026-09-23 spec §W4)', () => {
  it('names the tax inputs that differ from your records, and links to the card', async () => {
    serve({ withholding: withholdingOut(5) })
    renderPage()
    const strip = await screen.findByRole('navigation', { name: 'Needs attention' })
    const line = within(strip).getByRole('link', {
      name: `5 of ${CURRENT_YEAR}’s tax inputs differ from your records Review`,
    })
    // On the year it is about: the comparison card exists on the current year's Summary only.
    expect(line.getAttribute('href')).toBe(`/taxes?section=summary&year=${CURRENT_YEAR}`)
    expect(vi.mocked(fetchWithholding)).toHaveBeenCalledWith(CURRENT_YEAR)
  })

  it('stays silent when every input matches', async () => {
    serve({ withholding: withholdingOut(0) })
    renderPage()
    await waitFor(() => expect(vi.mocked(fetchWithholding)).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('link', { name: /tax inputs differ from your records/ })).toBeNull()
  })

  it('never asks for the withholding of a tax year that does not exist', async () => {
    serve({ taxYears: [] })
    renderPage()
    // The planning group has landed once the Estimated tax tile names the year.
    await screen.findByText(new RegExp(`Estimated tax — ${CURRENT_YEAR}`))
    expect(vi.mocked(fetchWithholding)).not.toHaveBeenCalled()
  })
})

describe('OverviewPage on an empty database', () => {
  it('renders dashes and per-slot empty notes rather than a page of zeros', async () => {
    serve({
      summary: summaryOut({ month: null, net_worth: null, mom_delta: null, mom_pct: null }),
      ts: timeseriesOut({ months: [], net_worth: [], mom_pct: [], notes: [] }),
      holdings: holdingsOut({
        as_of: null,
        latest_quote_at: null,
        totals: {
          market_value: '0.00',
          cost_basis: '0.00',
          unrealized_gl: '0.00',
          unrealized_gl_pct: null,
          day_change_amount: null,
          day_change_pct: null,
          realized_gl: '0.00',
          dividends_collected: '0.00',
          annual_income: '0.00',
          unpriced_count: 0,
        },
      }),
      history: historyOut({ dates: [], market_value: [], cost_basis: [], sp500: [], benchmark: [] }),
      matrix: matrixOut({ months: [], totals: [] }),
      taxes: { years: [] },
      coverage: coverageOut({
        balances: [], spending: [], net_pay: [],
        latest: { balances: null, spending: null, net_pay: null },
      }),
      flow: moneyFlowOut({
        renderable: false,
        reason:
          'No tax inputs are stored for 2031 — enter the year on the Taxes page to draw its money flow.',
        available_years: [],
        warnings: ['no tax inputs stored for 2031'],
      }),
    })
    renderAllCharts()

    await screen.findByText(/No tax inputs are stored for 2031/)
    const hero = within(document.querySelector('.kpi-row') as HTMLElement).getByText('Net worth')
    expect(valueOf(hero.closest('.stat-tile') as HTMLElement)).toBe('—')
    expect(deltaOf(hero.closest('.stat-tile') as HTMLElement)?.textContent).toBe('')
    // Pre-first-refresh: a price has never been fetched, so there is no day change to show.
    expect(deltaOf(tileFor('Portfolio'))?.textContent).toBe('')
    expect(valueOf(tileFor('Living spending'))).toBe('—')
    expect(valueOf(tileFor('Estimated tax'))).toBe('—')

    expect(screen.queryAllByTestId('echart')).toHaveLength(0)
    expect(screen.getByText('No snapshots yet.')).toBeTruthy()
    expect(screen.getByText('No performance history yet.')).toBeTruthy()
    expect(screen.getByText('No spending months yet.')).toBeTruthy()
    // The money-flow card refuses with the SERVER's sentence — no fourth chart.
    expect(screen.getByText(/No tax inputs are stored for 2031/)).toBeTruthy()

    // A feed that never started says so — a fresh database is not a late one, so none of these
    // wears the amber.
    expect(statusValue('Prices').textContent).toBe('never refreshed')
    expect(statusValue('Balances').textContent).toBe('no months')
    expect(statusValue('Spending').textContent).toBe('no months')
    expect(statusValue('Net pay').textContent).toBe('no months')
    expect(document.querySelectorAll('.overview-data-status .stale')).toHaveLength(0)
  })
})

describe('OverviewPage Start here (2026-09-14 guide spec §7.1)', () => {
  const emptyBook = () =>
    serve({
      ts: timeseriesOut({ months: [], net_worth: [], mom_pct: [], notes: [] }),
      yearly: { years: [] },
      dividends: [],
    })

  it('shows the Start here card with its three doors when no month exists', async () => {
    emptyBook()
    renderPage()
    const card = (await screen.findByRole('heading', { name: 'Start here' })).closest('section') as HTMLElement
    expect(card.className).toContain('overview-start')
    const hrefs = Array.from(card.querySelectorAll('a')).map((a) => a.getAttribute('href'))
    expect(hrefs).toEqual([
      '/settings?section=household#accounts',
      '/settings?section=data#import',
      '/update',
      '/guide',
      '/guide?section=routines#routine-monthly',
    ])
    // The rhythm after setup is the two-part monthly update (2026-09-23 spec §T11).
    expect(card.textContent).toContain(
      'After that: one monthly update each month — balances on the 1st; last month’s spending once it has posted.',
    )
  })

  it('is absent once a month exists', async () => {
    serve()
    renderPage()
    await screen.findByText('Up next')
    expect(screen.queryByRole('heading', { name: 'Start here' })).toBeNull()
  })

  it('is absent under a person scope — the empty-scope note owns that case', async () => {
    emptyBook()
    renderPage('/?owner=2')
    await screen.findByText('Up next')
    expect(screen.queryByRole('heading', { name: 'Start here' })).toBeNull()
  })
})

describe('OverviewPage failures', () => {
  it('names each failed resource group and refetches all groups on Refresh', async () => {
    failAll()
    renderPage()

    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(4))
    const banners = screen.getAllByRole('alert')
    for (const noun of ['wealth', 'investments', 'spending and review', 'planning']) {
      expect(banners.some(banner => banner.textContent?.includes(`Couldn't load ${noun}`))).toBe(true)
    }
    expect(banners.every(banner => !banner.textContent?.includes('earlier data'))).toBe(true)
    expect(Array.from(document.querySelectorAll('.kpi-row .stat-value')).every(value => value.textContent === '—')).toBe(true)

    serve()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await screen.findByText(HERO)
    expect(screen.queryByRole('alert')).toBeNull()
    // One snapshot means one round trip per client, twice over: the failed mount and Retry.
    for (const client of [
      fetchSummary, fetchTimeseries, fetchHoldings, fetchHistory, fetchMatrix,
      fetchAllTaxSummaries, fetchLots, fetchTaxYears, fetchYearly, fetchDividends,
      fetchSystemStatus,
    ]) {
      expect(client).toHaveBeenCalledTimes(2)
    }
  })

  it('keeps the tiles up and cues the staleness when a reload fails', async () => {
    // Seeded so the first paint is cached and the hero settles nowhere (spec §8) — the
    // successful load this test needs before the failure still happens, as the revalidation.
    const payload = serve()
    seedOverview(snapshotOf(payload))
    renderAllCharts()
    await screen.findByText(HERO)

    failAll('overview unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(4))
    expect(screen.getAllByRole('alert').every(banner => banner.textContent?.includes('Showing earlier data for this section.'))).toBe(true)
    // The previous snapshot survives the failure — a dashboard that blanks itself on a
    // dropped connection is worse than one that admits the numbers are a minute old.
    expect(valueOf(tileFor(HERO))).toBe('$1,234,567.00')
    // failAll fails the money-flow fetch too, and that card dents ITSELF: on ChartCard's
    // grammar a failure with data already on screen keeps the sankey up and adds the
    // card-local advisory + Retry (the frame's "ready + error" rule), so all four charts
    // stay while only the money-flow card admits it is behind.
    expect(screen.getAllByTestId('echart')).toHaveLength(4)
    expect(screen.getByText(/Couldn't load the money flow/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry loading the money flow' })).toBeTruthy()
  })

  it('lets the newest snapshot win when two loads overlap', async () => {
    // Slow first refresh, fast second: the stale answer must not repaint the page.
    // Seeded so the hero is static from the first paint (spec §8) — the two refreshes whose
    // ordering this test is about are unchanged.
    const payload = serve()
    seedOverview(snapshotOf(payload))
    renderPage()
    await screen.findByText(HERO)

    const slow = deferred<NetWorthSummary>()
    vi.mocked(fetchSummary).mockReturnValueOnce(slow.promise)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    serve({ summary: summaryOut({ net_worth: '2000000.00' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(valueOf(tileFor(HERO))).toBe('$2,000,000.00'))

    slow.resolve(summaryOut({ net_worth: '999.00' }))
    await act(async () => {
      await slow.promise
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    // The overtaken snapshot is dropped whole — seqRef, not per-field merging.
    expect(valueOf(tileFor(HERO))).toBe('$2,000,000.00')
  })
})

it('renders the next five calendar events as links, and only five', async () => {
  serve()
  renderPage()
  await screen.findByText('Upcoming event 1')
  screen.getByText('Upcoming event 5')
  expect(screen.queryByText('Upcoming event 6')).toBeNull()
  const link = screen.getByText(/Upcoming event 1/).closest('a')
  expect(link?.getAttribute('href')).toBe('/paycheck')
  // A SEPARATE fetch — exactly one calendar call, never a twelfth Promise.all member.
  expect(vi.mocked(fetchCalendar)).toHaveBeenCalledTimes(1)
})

it('renders a custom event as a plain row — no page to open (spec §9.2)', async () => {
  serve()
  vi.mocked(fetchCalendar).mockResolvedValue({
    sources: [],
    quote_as_of: null,
    events: [
      calendarEvent({ date: daysAgo(-1), type: 'custom', label: 'Car insurance', id: 41 }),
      ...upNextEvents(2),
    ],
  })
  renderPage()
  await screen.findByText(/Car insurance/)
  expect(screen.getByText(/Car insurance/).closest('a')).toBeNull()
  // Computed neighbors keep their links.
  expect(screen.getByText(/Upcoming event 1/).closest('a')?.getAttribute('href')).toBe('/paycheck')
})

/** The 45-day line as a reader sees it: its spans' text, whitespace as spaces. */
const upNextText = () =>
  document.querySelector('.up-next-line')?.textContent?.replace(/\s+/g, ' ') ?? null

// The ranking and the 45-day line (2026-09-03 calendar spec §14): a deadline that is close
// leads, a second payday is dropped from the LIST, and the line still sums the whole window.
it('ranks Up next with one payday and prints the 45-day line with amounts', async () => {
  serve()
  const today = todayIso()
  vi.mocked(fetchCalendar).mockResolvedValue({
    sources: [],
    quote_as_of: null,
    events: [
      calendarEvent({ date: addDays(today, 3), type: 'payday', label: 'Payday', amount: '6812.44', direction: 'in' }),
      calendarEvent({ date: addDays(today, 18), type: 'payday', label: 'Payday', amount: '6812.44', direction: 'in' }),
      calendarEvent({ date: addDays(today, 10), type: 'tax_deadline', label: 'Tax deadline — Q3', amount: '1200.00', direction: 'out', basis: 'estimated' }),
    ],
  })
  renderPage()
  await screen.findByText(/Tax deadline — Q3/)
  const items = Array.from(document.querySelectorAll('.up-next-list li')).map((li) => li.textContent)
  expect(items).toHaveLength(2) // the second payday is dropped from the list
  expect(items[0]).toContain('Tax deadline — Q3') // a deadline within 14 days leads
  expect(items[0]).toContain('~−$1.2k')
  // Both paydays are in the window even though only one is listed.
  expect(upNextText()).toBe('Next 45 days: +$13.6k scheduled in · ~−$1.2k scheduled out')
  // Each clause is one unbreakable span: a narrow card wraps between clauses, never inside
  // one ("≈ −" / "$8.2k living costs" was a line break inside a figure).
  expect(
    Array.from(document.querySelectorAll('.up-next-line .up-next-clause')).map((el) => el.textContent),
  ).toEqual(['Next 45 days:', '+$13.6k scheduled in', '~−$1.2k scheduled out'])
})

// 2026-09-23 spec §B2: the line also says what day-to-day living will cost over the window —
// each month's server estimate spread over its days inside the window, in integer cents.
it('adds the living costs of the next 45 days to the line', async () => {
  serve()
  const today = todayIso()
  // Exactly 45 days, today included (lane B1 review, M5): the fetch asks for that window.
  const end = addDays(today, 44)
  expect(upNextWindow(today)).toEqual({ start: today, end })
  // One budget-basis estimate for every month the window touches, whatever day this runs.
  const living: CalendarLiving[] = []
  for (let month = `${today.slice(0, 7)}-01`; month <= end; month = addMonths(month, 1)) {
    living.push({ month, amount: '3000.00', basis: 'budget', months_in_average: null })
  }
  vi.mocked(fetchCalendar).mockResolvedValue({
    sources: [],
    quote_as_of: null,
    living,
    events: [
      calendarEvent({ date: addDays(today, 3), type: 'payday', label: 'Payday', amount: '6812.44', direction: 'in' }),
    ],
  })
  renderPage()
  const spread = formatCompactCents(proratedLivingCents(living, today, end) ?? 0)
  await waitFor(() =>
    expect(upNextText()).toBe(`Next 45 days: +$6.8k scheduled in · ≈ −${spread} living costs`),
  )
  expect(vi.mocked(fetchCalendar)).toHaveBeenCalledWith(today, end)
})

// Review M5 (a): an empty agenda still costs money — the living clause stands on its own under
// "Nothing scheduled…", and only when there is an estimate to show.
it('shows the living clause under an empty agenda, and nothing more when there is no estimate', async () => {
  serve()
  const today = todayIso()
  const end = addDays(today, 44)
  const living: CalendarLiving[] = []
  for (let month = `${today.slice(0, 7)}-01`; month <= end; month = addMonths(month, 1)) {
    living.push({ month, amount: '3000.00', basis: 'budget', months_in_average: null })
  }
  vi.mocked(fetchCalendar).mockResolvedValue({ sources: [], quote_as_of: null, living, events: [] })
  const view = renderPage()
  await screen.findByText('Nothing scheduled in the next 45 days.')
  const spread = formatCompactCents(proratedLivingCents(living, today, end) ?? 0)
  await waitFor(() => expect(upNextText()).toBe(`Next 45 days: ≈ −${spread} living costs`))
  expect(document.querySelectorAll('.up-next-list li')).toHaveLength(0)
  view.unmount()
  clearSnapshots()
  vi.mocked(fetchCalendar).mockResolvedValue({ sources: [], quote_as_of: null, living: [], events: [] })
  renderPage()
  await screen.findByText('Nothing scheduled in the next 45 days.')
  expect(upNextText()).toBeNull()
})

it('a calendar failure dents only the strip, never the snapshot', async () => {
  serve()
  vi.mocked(fetchCalendar).mockRejectedValue(new ApiError('calendar down', 500))
  renderPage()
  await screen.findByText(/Couldn't load upcoming events/)
  screen.getByText(/Net worth —/) // the snapshot half rendered normally
  expect(screen.queryByRole('alert')).toBeNull() // and no page-level banner fired
  expect(screen.queryByText(/Nothing scheduled/)).toBeNull()
  expect(screen.queryByText(/Loading upcoming events/)).toBeNull()
})

it('keeps cached upcoming events after a failed refresh and replaces them only when retry succeeds', async () => {
  serve()
  setSnapshot(`overview:upnext:${todayIso()}`, { events: upNextEvents(2), living: [] })
  vi.mocked(fetchCalendar).mockRejectedValueOnce(new ApiError('calendar down', 500))
    .mockResolvedValueOnce({ events: [], sources: [], quote_as_of: null })
  renderPage()
  await screen.findByText(/Couldn't refresh upcoming events. Showing the last loaded schedule./)
  expect(screen.getByText('Upcoming event 1')).toBeTruthy()
  expect(screen.getByText('Upcoming event 2')).toBeTruthy()
  expect(screen.queryByText(/Nothing scheduled/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retry upcoming events' }))
  await screen.findByText('Nothing scheduled in the next 45 days.')
  expect(screen.queryByText('Upcoming event 1')).toBeNull()
  expect(screen.queryByText(/Showing the last loaded schedule/)).toBeNull()
  expect(fetchSummary).toHaveBeenCalledTimes(1)
})

it('labels a cached empty agenda as the last loaded schedule when refresh fails', async () => {
  serve()
  setSnapshot(`overview:upnext:${todayIso()}`, { events: [], living: [] })
  vi.mocked(fetchCalendar).mockRejectedValue(new ApiError('calendar down', 500))
  renderPage()
  await screen.findByText(/Couldn't refresh upcoming events/)
  expect(screen.getByText('The last loaded schedule had no events in the next 45 days.')).toBeTruthy()
  expect(screen.queryByText('Nothing scheduled in the next 45 days.')).toBeNull()
})

describe('OverviewPage click-through (2026-08-25 spec §2d)', () => {
  it('spending bars carry the clicked month into the /spending drill deep link', async () => {
    serve()
    renderAllCharts()
    await screen.findByText(HERO)
    fireEvent.click(screen.getAllByTestId('echart')[2]) // bars: first of the 12-month slice
    expect(screen.getByTestId('location').textContent).toBe('/?owner=all')
    expect(screen.queryByText(/^Pinned:/)).toBeNull()
    fireEvent.click(within(screen.getByRole('article', { name: 'Aug 2025 selected values' })).getByRole('link', { name: 'Open spending' }))
    expect(screen.getByTestId('location').textContent).toBe('/spending?month=2025-08-01')
  })

  it('maps the bar index through the trailing-12 slice offset', async () => {
    // 13 months on the wire, 12 drawn: dataIndex 0 is the SECOND month, not the first.
    serve({
      matrix: matrixOut({
        months: monthsFrom('2025-07-01', 13),
        totals: [...Array<string>(12).fill('5000.00'), '6000.00'],
      }),
    })
    renderAllCharts()
    await screen.findByText(HERO)
    fireEvent.click(screen.getAllByTestId('echart')[2])
    expect(screen.queryByText(/^Pinned:/)).toBeNull()
    fireEvent.click(within(screen.getByRole('article', { name: 'Aug 2025 selected values' })).getByRole('link', { name: 'Open spending' }))
    expect(screen.getByTestId('location').textContent).toBe('/spending?month=2025-08-01')
  })

  it('uses explicit navigation links after inspecting a chart', async () => {
    serve()
    renderAllCharts()
    await screen.findByText(HERO)
    fireEvent.click(screen.getAllByTestId('echart')[1])
    expect(screen.getByTestId('location').textContent).toBe('/?owner=all')
    fireEvent.click(screen.getByRole('link', { name: 'Open portfolio →' }))
    expect(screen.getByTestId('location').textContent).toBe('/portfolio')
    cleanup()
    serve()
    renderPage()
    await screen.findByText(HERO)
    fireEvent.click(screen.getAllByTestId('echart')[0])
    expect(screen.getByTestId('location').textContent).toBe('/?owner=all')
    fireEvent.click(screen.getByRole('link', { name: 'Open net worth records' }))
    expect(screen.getByTestId('location').textContent).toBe(`/net-worth?month=${NW_MONTHS[0]}`)
  })
})

// Review round 3 (2026-12-09 dialog surfaces): the page's own adapters note what each chart's tooltip
// qualifies, in the tooltip's words — an early snapshot on the trend; on the bars, the month under way
// and a month nobody entered. A whole, final point notes nothing.
describe('OverviewPage — the explain notes say what the tooltip qualifies (review round 3)', () => {
  const notesOf = (label: string) =>
    [...screen.getByRole('article', { name: `${label} selected values` }).querySelectorAll('.explain-notes li')].map(
      (note) => note.textContent,
    )

  it('notes an early snapshot on the Net worth trend in the tooltip head’s sentence', async () => {
    setServerToday('2026-09-23')
    serve({
      ts: timeseriesOut({
        months: ['2026-08-01', '2026-09-01', '2026-10-01'],
        net_worth: ['700000.00', '806667.88', '933250.90'],
        mom_pct: [null, '0.152383', '0.156920'],
        notes: [null, null, null],
        recorded_on: ['2026-08-01', '2026-09-01', '2026-09-22'],
        provisional: [false, false, true],
      }),
    })
    renderPage()
    const trend = await screen.findByLabelText('Line chart of net worth at every monthly snapshot')
    fireEvent.doubleClick(trend)
    expect(notesOf('Oct 2026')).toEqual(['Oct 1 balances recorded early, on Sep 22 — provisional'])
    fireEvent.click(trend)
    expect(notesOf('Aug 2026')).toEqual([])
  })

  it('notes the month under way and a month nobody entered on Recent spending, in the tooltip’s words', async () => {
    setServerToday('2026-09-23')
    serve({
      matrix: matrixOut({ months: monthsFrom('2026-07-01', 3), totals: ['4000.00', '4200.00', '0.00'] }),
      coverage: coverageOut({ spending_missing: ['2026-09-01'] }),
    })
    renderAllCharts()
    const bars = await screen.findByLabelText(/Bar chart of living spending/)
    fireEvent.doubleClick(bars)
    expect(notesOf('Sep 2026')).toEqual(['Month to date (in progress)', 'Not entered'])
    fireEvent.click(bars)
    expect(notesOf('Jul 2026')).toEqual([])
  })
})

it('a money-flow failure dents only its card, and its Retry refetches the flow alone', async () => {
  serve()
  vi.mocked(fetchMoneyFlow).mockRejectedValue(new ApiError('flow down', 500))
  renderAllCharts()
  await screen.findByText(/Couldn't load the money flow/)
  screen.getByText(/Net worth —/) // the snapshot half rendered normally
  expect(screen.queryByRole('alert')).toBeNull() // no page-level banner fired

  vi.mocked(fetchMoneyFlow).mockResolvedValue(moneyFlowOut())
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading the money flow' }))
  await screen.findByText(`Money flow — ${CURRENT_YEAR}`)
  expect(fetchSummary).toHaveBeenCalledTimes(1) // the snapshot was never refetched
})

it('money-flow year chips refetch the picked year and nothing else', async () => {
  serve()
  renderAllCharts()
  await screen.findByText(`Money flow — ${CURRENT_YEAR}`)
  fireEvent.click(screen.getByRole('button', { name: String(CURRENT_YEAR - 1) }))
  await waitFor(() => expect(fetchMoneyFlow).toHaveBeenLastCalledWith(CURRENT_YEAR - 1))
  expect(fetchSummary).toHaveBeenCalledTimes(1)
})

it('Refresh refetches the money flow alongside the snapshot', async () => {
  serve()
  renderAllCharts()
  await screen.findByText(`Money flow — ${CURRENT_YEAR}`)
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  await waitFor(() => expect(fetchMoneyFlow).toHaveBeenCalledTimes(2))
  // No year pinned by a chip yet, so the reload keeps the server-default call shape.
  expect(vi.mocked(fetchMoneyFlow).mock.calls[1]).toEqual([undefined])
})

it('does not repopulate isolated financial caches when requests resolve after logout unmounts the page', async () => {
  serve()
  const calendar = deferred<Awaited<ReturnType<typeof fetchCalendar>>>()
  const flow = deferred<MoneyFlowOut>()
  vi.mocked(fetchCalendar).mockReturnValue(calendar.promise)
  vi.mocked(fetchMoneyFlow).mockReturnValue(flow.promise)
  const view = renderAllCharts()
  await screen.findByText(HERO)
  // Auth logout clears snapshots before ProtectedRoute unmounts the signed-in shell.
  clearSnapshots()
  view.unmount()
  await act(async () => {
    calendar.resolve({ events: upNextEvents(2), sources: [], quote_as_of: null })
    flow.resolve(moneyFlowOut())
  })
  expect(getSnapshot(`overview:upnext:${todayIso()}`)).toBeUndefined()
  expect(getSnapshot('overview:flow:auto')).toBeUndefined()

  // A new session cannot instantly paint the previous session's late responses.
  vi.mocked(fetchCalendar).mockReturnValue(new Promise(() => {}))
  vi.mocked(fetchMoneyFlow).mockReturnValue(new Promise(() => {}))
  renderAllCharts()
  expect(screen.queryByText('Upcoming event 1')).toBeNull()
  expect(screen.queryByText(`Money flow — ${CURRENT_YEAR}`)).toBeNull()
  expect(screen.getByText('Loading upcoming events...')).toBeTruthy()
})

describe('OverviewPage — snapshot cache (2026-08-27 spec §1)', () => {
  it('paints instantly from a seeded snapshot and still revalidates', () => {
    const payload = serve()
    seedOverview(snapshotOf(payload))
    pendAllSnapshotFetches()
    const { container } = renderAllCharts()
    // The hero tile's number is up on the very first paint, with no page skeleton. (The
    // money-flow card carries its OWN status line while its isolated fetch is in flight —
    // that track has no seed here, and it is a card-level state, not the page's.)
    expect(valueOf(tileFor(HERO))).toBe('$1,234,567.00')
    expect(container.querySelector('.page-skeleton')).toBeNull()
    // Revalidating under the house dim, and the requests really went out.
    expect(container.querySelector('.loading-dim.is-loading')).not.toBeNull()
    expect(vi.mocked(fetchSummary)).toHaveBeenCalledTimes(1)
    // A cached paint renders its charts still.
    expect(
      pageCharts().every((el) => el.getAttribute('data-animate') === 'false'),
    ).toBe(true)
  })

  it('seeds the up-next strip from its own day-keyed track', () => {
    const payload = serve()
    seedOverview(snapshotOf(payload))
    pendAllSnapshotFetches()
    // todayIso() is LOCAL-date based (utils/months) — the UTC slice would miss by a day.
    setSnapshot(`overview:upnext:${todayIso()}`, { events: upNextEvents(), living: [] })
    vi.mocked(fetchCalendar).mockImplementation(() => new Promise(() => {}))
    renderPage()
    // The strip is up before the calendar answers — its own key, its own fetch.
    expect(screen.getByText('Upcoming event 1')).toBeTruthy()
  })

  it('a changed revalidation payload updates the page and re-arms the charts', async () => {
    const payload = serve()
    seedOverview(snapshotOf(payload))
    serve({ summary: summaryOut({ net_worth: '2000000.00' }) })
    const { container } = renderAllCharts()
    expect(valueOf(tileFor(HERO))).toBe('$1,234,567.00')
    await waitFor(() =>
      expect(valueOf(tileFor(HERO))).toBe('$2,000,000.00'),
    )
    await waitFor(() => expect(container.querySelector('.loading-dim.is-loading')).toBeNull())
    expect(
      pageCharts().every((el) => el.getAttribute('data-animate') === 'true'),
    ).toBe(true)
  })

  it('leaves the charts still when the revalidation payload is identical', async () => {
    const payload = serve()
    seedOverview(snapshotOf(payload))
    const { container } = renderAllCharts()
    // The dim lifting is the revalidation landing — .finally runs on every resolution.
    await waitFor(() => expect(container.querySelector('.loading-dim.is-loading')).toBeNull())
    expect(
      pageCharts().every((el) => el.getAttribute('data-animate') === 'false'),
    ).toBe(true)
  })
})

describe('OverviewPage — skeleton first paint (2026-08-27 spec §3)', () => {
  it('keeps the workspace present with unavailable headline values while its independent feeds load', () => {
    serve()
    pendAllSnapshotFetches()
    const { container } = renderPage()

    // Nothing seeded, nothing answered: the first paint is the page's own shape in
    // ghost form — four tiles and four cards — not a centered line of text.
    expect(container.querySelector('.page-skeleton')).toBeNull()
    expect(container.querySelectorAll('.kpi-row .stat-tile')).toHaveLength(4)
    // Every tile is a ghost set in the real lines (2026-09-25 polish §4.6) — no figure at all — or an
    // honest dash: never a fabricated $0.00.
    expect(Array.from(container.querySelectorAll('.kpi-row .stat-tile:not(.skeleton-tile) .stat-value')).every(value => value.textContent === '—')).toBe(true)
    expect(Array.from(container.querySelectorAll('.kpi-row .skeleton-tile .stat-value')).every(value => value.textContent === '')).toBe(true)
    expect(screen.getByRole('heading', { name: 'Net worth trend' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /Up next/ })).toBeTruthy()
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('revalidates a seeded page under the dim, never behind a skeleton', () => {
    const payload = serve()
    seedOverview(snapshotOf(payload))
    pendAllSnapshotFetches()
    const { container } = renderPage()

    // A cache HIT never regresses to a ghost: the real numbers stay up and the reload
    // shows as the house dim (spec §3 — skeletons are cache-miss only).
    expect(container.querySelector('.page-skeleton')).toBeNull()
    expect(valueOf(tileFor(HERO))).toBe('$1,234,567.00')
    expect(container.querySelector('.loading-dim.is-loading')).not.toBeNull()
  })
})

describe('OverviewPage — hero count-up (2026-08-27 spec §8)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('settles the hero up from zero on a fresh paint, and never on a cached one', async () => {
    // No frame ever fires, so what is on screen is the settle's FIRST frame rather than a
    // moment of the easing — the easing itself is StatTile's test; this one pins the
    // call-site gate, which nothing else can see (the cached-paint tests above read the
    // exact figure, and would read $0.00 if the gate were inverted). The gate only reaches
    // the tile now that a ghost precedes its mount (2026-09-13 polish §9): before, the hero
    // was already on screen holding '—' when the feed landed, and StatTile captures its
    // count-up at MOUNT, so the flourish spec §8 asks for never actually ran.
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})

    serve()
    renderPage()
    await screen.findByText(HERO)
    expect(valueOf(tileFor(HERO))).toBe('$0.00')
    // The non-hero tiles never settle — they are up whole on the same paint.
    expect(valueOf(tileFor('Portfolio'))).toBe('$812,345.67')
  })
})

describe('OverviewPage — shell frame and owner scope', () => {
  it('renders through PageFrame: one h1, actions on the right, no bespoke header', async () => {
    serve()
    renderPage()
    await screen.findByText(HERO)

    expect(document.querySelector('.page-frame-header h1')?.textContent).toBe('Overview')
    expect(document.querySelectorAll('h1')).toHaveLength(1)
    // The hand-built header is gone, not merely restyled.
    expect(document.querySelector('.page-header')).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Refresh' }).closest('.page-frame-actions'),
    ).toBeTruthy()
  })

  it('a reload failure keeps the wealth data and names its own stale group with Retry', async () => {
    serve()
    renderPage()
    await screen.findByText(HERO)

    vi.mocked(fetchSummary).mockRejectedValueOnce(new ApiError('offline', 503))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toContain("Couldn't load wealth")
    expect(banner.textContent).toContain('Showing earlier data for this section.')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(document.querySelector('.stat-tile')).toBeTruthy() // data stayed up
  })

  it('a first-load wealth failure leaves the independently loaded portfolio and spending visible', async () => {
    serve()
    vi.mocked(fetchSummary).mockRejectedValueOnce(new ApiError('boom', 500))
    renderPage()

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't load wealth — the server had a problem (HTTP 500)")
    expect(valueOf(tileFor('Net worth'))).toBe('—')
    expect(valueOf(tileFor('Portfolio'))).toBe('$812,345.67')
    expect(valueOf(tileFor('Living spending'))).toBe('$6,000.00')
  })

  it('honors the owner scope from the URL for net worth and holdings, not spending', async () => {
    serve()
    renderPage('/?owner=2')
    await screen.findByText('Overview')

    await waitFor(() => expect(vi.mocked(fetchSummary)).toHaveBeenCalledWith(2))
    expect(vi.mocked(fetchTimeseries)).toHaveBeenCalledWith('monthly', 2)
    expect(vi.mocked(fetchHoldings)).toHaveBeenCalledWith(2)
    // Spending is household-wide — no owner param, and exactly one call.
    expect(vi.mocked(fetchMatrix)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchMatrix)).toHaveBeenCalledWith()
    expect(await screen.findByRole('group', { name: 'Whose' })).toBeTruthy()
  })

  // The owner-keyed snapshot brings NetWorthPage's 2026-08-28 stranding bug within reach:
  // an identical-payload skip judged against the CACHE leaves the previous scope's numbers
  // on screen forever, because returning to a warm scope always finds its own payload there.
  it('restores the household view after visiting an owner and coming back', async () => {
    const payload = serve()
    const scoped = holdingsOut({
      totals: { ...holdingsOut().totals, market_value: '99.00' },
    })
    // The Portfolio tile, not the hero: a fresh paint settles the hero with a count-up.
    vi.mocked(fetchHoldings).mockImplementation((owner) =>
      Promise.resolve(owner === 2 ? scoped : payload.holdings),
    )
    renderPage()
    await waitFor(() => expect(valueOf(tileFor('Portfolio'))).toBe('$812,345.67'))

    fireEvent.click(await screen.findByRole('button', { name: 'Grace' }))
    await waitFor(() => expect(valueOf(tileFor('Portfolio'))).toBe('$99.00'))

    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    await waitFor(() => expect(valueOf(tileFor('Portfolio'))).toBe('$812,345.67'))
  })

  it('clears the previous owner figures while a new scope loads and keeps household feeds visible', async () => {
    serve()
    const { container } = renderAllCharts()
    await waitFor(() => expect(valueOf(tileFor('Portfolio'))).toBe('$812,345.67'))
    await waitFor(() => expect(container.querySelector('.loading-dim.is-loading')).toBeNull())

    pendAllSnapshotFetches()
    fireEvent.click(await screen.findByRole('button', { name: 'Grace' }))
    expect(container.querySelectorAll('.chart-card-skeleton')).toHaveLength(2)
    // L3: a group that is busy with nothing to show ghosts its tiles instead of printing "—".
    expect(container.querySelectorAll('.kpi-row .skeleton-tile')).toHaveLength(2)
    expect(valueOf(tileFor('Living spending'))).toBe('$6,000.00')
    expect(fetchMatrix).toHaveBeenCalledTimes(1)
  })

  it('paints an already-seen scope from the cache the moment the chip flips', async () => {
    const payload = serve()
    const { container } = renderPage()
    await waitFor(() => expect(valueOf(tileFor('Portfolio'))).toBe('$812,345.67'))

    seedOverview({
      ...snapshotOf(payload),
      holdings: holdingsOut({ totals: { ...holdingsOut().totals, market_value: '99.00' } }),
    }, 2)
    pendAllSnapshotFetches()
    fireEvent.click(await screen.findByRole('button', { name: 'Grace' }))
    // Instant, before any fetch resolves — and still revalidating underneath.
    expect(valueOf(tileFor('Portfolio'))).toBe('$99.00')
    expect(container.querySelector('.loading-dim.is-loading')).not.toBeNull()
  })

  // Audit item 11 (the Overview half): the summary returns zero totals for an owner with
  // no accounts, and a page of $0.00 tiles over a flat line reads as "you have nothing"
  // rather than "there is nothing here to show" — the chart's all-zero series also makes
  // ECharts pick a 0..1 axis and print a $0/$1 ladder.
  it('answers with a note, not zero walls, for an owner with no accounts', async () => {
    serve({
      ts: timeseriesOut({ accounts: [], net_worth: ['0.00', '0.00', '0.00'] }),
      summary: summaryOut({ net_worth: '0.00', mom_delta: '0.00', mom_pct: '0.0' }),
    })
    renderPage('/?owner=2')

    await screen.findByText(HERO)
    const hero = tileFor(HERO)
    expect(valueOf(hero)).toBe('—')
    // The person by name, from the household the scope row already fetched.
    expect(deltaOf(hero)?.textContent).toBe('No accounts for Grace yet')
    // Not a $0.00 MoM delta beside it, and no flat line under it.
    expect(screen.queryByText(/MoM/)).toBeNull()
    expect(screen.queryByLabelText('Line chart of net worth at every monthly snapshot')).toBeNull()
    expect(screen.getAllByText('No accounts for Grace yet')).toHaveLength(2)
    // Holdings hang off accounts: the Portfolio tile is the same nothing, and it does not
    // repeat the sentence its neighbour already carries.
    const portfolio = tileFor('Portfolio')
    expect(valueOf(portfolio)).toBe('—')
    expect(deltaOf(portfolio)?.textContent).toBe('')
  })

  it('keeps the household view whole when the book itself is empty', async () => {
    // Only an OWNER scope gets the note: a fresh database's own empty states already say
    // what is missing, and "No accounts for this person yet" is not what the household is.
    // Seeded so the paint is a CACHED one — the hero's count-up settles from $0.00 on a
    // fresh paint, and a settling number is not a string this test can pin.
    const payload = serve({ ts: timeseriesOut({ accounts: [] }) })
    seedOverview(snapshotOf(payload))
    renderPage()
    await screen.findByText(HERO)
    expect(valueOf(tileFor(HERO))).toBe('$1,234,567.00')
    expect(screen.queryByText(/No accounts for/)).toBeNull()
  })

  // Item 9: the ping is derived from the OWNER-FILTERED holdings, but /portfolio/history is
  // household-wide — plotting one person's total at the end of the household series drew a
  // fake cliff. PortfolioPage has guarded this since 2026-08-31; the Overview copy did not.
  it('drops the live ping under an owner scope — the checkpoints are household-wide', async () => {
    serve()
    // The default holdings fixture quotes YESTERDAY, past the last weekly checkpoint, so a
    // live point extends the axis by one category with its own date label.
    const livePoint = formatDate(daysAgo(1))
    const perfChart = () => screen.getByLabelText(/Line chart of portfolio value against cost basis/)

    renderAllCharts()
    await screen.findByText(HERO)
    expect(categoriesOf(perfChart())).toContain(livePoint)
    // As on Portfolio, its lines enter one after another, each along its own length.
    expect(perfChart().getAttribute('data-independent')).toBe('true')

    cleanup()
    renderAllCharts('/?owner=2')
    await screen.findByText(HERO)
    // Same holdings payload, same history: only the scope changed, and the ping is gone.
    expect(categoriesOf(perfChart())).not.toContain(livePoint)
  })

  // 2026-09-23 spec §C8 (shell F5): the starting-balance line invited "we beat the S&P nine-fold";
  // the home card compares only against the same deposits in VOO.
  it('states the gap to the same deposits in VOO on the performance card', async () => {
    // Both legs start level, as the server's always do (the VOO leg is seeded with the first
    // week's balance): 96,000.00 → 114,421.07 against 96,000.00 → 99,001.13 — $15,419.94 ahead.
    serve({ history: historyOut({ market_value: ['96000.00', '97500.00', '114421.07'] }) })
    renderAllCharts()
    await screen.findByText(HERO)
    const card = screen
      .getByLabelText(/Line chart of portfolio value against cost basis/)
      .closest('section') as HTMLElement
    expect(card.querySelector('.chart-lede')?.textContent).toBe(
      'Ahead of the same deposits in VOO by $15.4K',
    )
  })

  // Code review 2: the row the sentence will fill is reserved while the investments feed is in
  // flight, so the card does not grow by a line when it lands. It has to be a NO-BREAK space:
  // a plain one collapses to 0px (measured) and reserves nothing; U+00A0 keeps the line (19.69px).
  it('reserves the lede row with a no-break space while the investments load', async () => {
    serve()
    vi.mocked(fetchHistory).mockImplementation(() => new Promise<never>(() => {}))
    renderAllCharts()
    await screen.findByText(HERO)
    // No chart yet — the card is its skeleton, found by its title.
    const card = screen.getByText('Portfolio performance').closest('section') as HTMLElement
    expect(card.querySelector('.chart-lede')?.textContent).toBe('\u00a0')
  })

  // Code review 5: the card's weekly axis takes as many month labels as the card is wide for.
  it('labels its weekly axis for the width the card measures', async () => {
    const dates = Array.from({ length: 153 }, (_, i) => addDays('2023-10-23', 7 * i))
    const flat = dates.map(() => '1.00')
    serve({ history: historyOut({ dates, market_value: flat, cost_basis: flat, sp500: flat, benchmark: flat }) })
    renderAllCharts()
    await screen.findByText(HERO)
    const perf = () => screen.getByLabelText(/Line chart of portfolio value against cost basis/)
    await waitFor(() => expect(perf().getAttribute('data-xlabels')).toBe('12')) // quarter starts
    fireEvent.contextMenu(perf())
    await waitFor(() => expect(perf().getAttribute('data-xlabels')).toBe('6')) // half-years on a half card
  })

  // Code re-review 2: the page's data merges four feeds that land independently. The spending
  // feed landing after the investments used to hand the performance chart a new, byte-identical
  // option — and the chart repainted it already-drawn, cutting the entrance it had just begun.
  it('keeps the performance and net worth entrances intact when spending arrives later', async () => {
    const payload = serve()
    let landSpending: (matrix: typeof payload.matrix) => void = () => {}
    vi.mocked(fetchMatrix).mockImplementation(() => new Promise((resolve) => { landSpending = resolve }))
    renderAllCharts()
    const perf = () => screen.getByLabelText(/Line chart of portfolio value against cost basis/)
    await waitFor(() => expect(perf().getAttribute('data-series')).toContain('Portfolio value'))
    const drawn = perf().getAttribute('data-option')
    const trend = () => screen.getByLabelText(/Line chart of net worth at every monthly snapshot/)
    const trendDrawn = trend().getAttribute('data-option')
    expect(trendDrawn).toBeTruthy()
    expect(screen.queryByLabelText(/Bar chart of living spending/)).toBeNull()
    await act(async () => landSpending(payload.matrix))
    await screen.findByLabelText(/Bar chart of living spending/)
    expect(perf().getAttribute('data-option')).toBe(drawn)
    expect(trend().getAttribute('data-option')).toBe(trendDrawn)
  })

  it('keeps the spending bars intact while investment data catches up', async () => {
    const payload = serve()
    const late = deferred<HoldingsResponse>()
    vi.mocked(fetchHoldings).mockReturnValue(late.promise)
    renderAllCharts()
    const bars = () => screen.getByLabelText(/Bar chart of living spending/)
    await screen.findByLabelText(/Bar chart of living spending/)
    const first = bars().getAttribute('data-option')
    expect(first).toBeTruthy()
    await act(async () => late.resolve(payload.holdings))
    await screen.findByLabelText(/Line chart of portfolio value against cost basis/)
    expect(bars().getAttribute('data-option')).toBe(first)
  })

  it('draws the portfolio against the same deposits in VOO only — no starting-balance line', async () => {
    serve()
    renderAllCharts()
    await screen.findByText(HERO)
    const perf = screen.getByLabelText(/Line chart of portfolio value against cost basis/)
    expect(perf.getAttribute('data-series')).toBe('Portfolio value|Cost basis|Same deposits in VOO|Live')
  })

  it('says so on the two cards an owner scope cannot reach, and nothing when it is All', async () => {
    serve()
    renderAllCharts('/?owner=2')
    await screen.findByText(HERO)
    // The hint's button is named by its first four words now (motion spec §8), and this
    // caveat is APPENDED to a sentence — so the only place it can be read is the bubble.
    expect(hintText(/^About Living spending for the/)).toContain(
      'Household total — spending has no owner.',
    )
    expect(hintText(/^About Portfolio value vs cost/)).toContain(
      'Household history; owner scope does not apply to the weekly checkpoints.',
    )

    cleanup()
    renderAllCharts('/?owner=all')
    await screen.findByText(HERO)
    expect(hintText(/^About Living spending for the/)).not.toContain('spending has no owner')
    expect(hintText(/^About Portfolio value vs cost/)).not.toContain('weekly checkpoints')
  })
})

describe('OverviewPage independent groups and preferences', () => {
  it('retries only the failed spending group while wealth, investments and planning remain usable', async () => {
    serve()
    vi.mocked(fetchMatrix).mockRejectedValueOnce(new ApiError('private upstream detail', 500))
    renderPage()
    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toContain("Couldn't load spending and review")
    expect(banner.textContent).not.toContain('private upstream detail')
    // The hero is mid-settle on this fresh paint (spec §8's count-up, which §9's ghost finally
    // lets reach the tile), so its exact string is not pinnable here — what this test is about
    // is that the wealth group is UP: a real tile, no ghost, no dash.
    expect(tileFor(HERO).querySelector('.skeleton')).toBeNull()
    expect(valueOf(tileFor(HERO))).not.toBe('—')
    expect(valueOf(tileFor('Portfolio'))).toBe('$812,345.67')
    expect(valueOf(tileFor(`Estimated tax — ${CURRENT_YEAR} (est.)`))).toBe('$123,456.78')
    expect(valueOf(tileFor('Living spending'))).toBe('—')

    fireEvent.click(within(banner).getByRole('button', { name: 'Retry' }))
    await spendingTileShowing('$6,000.00')
    expect(screen.queryByRole('alert')).toBeNull()
    for (const client of [fetchMatrix, fetchYearly, fetchCoverage]) expect(client).toHaveBeenCalledTimes(2)
    for (const client of [fetchSummary, fetchTimeseries, fetchHoldings, fetchHistory, fetchDividends, fetchAllTaxSummaries, fetchLots, fetchTaxYears, fetchSystemStatus, fetchMoneyFlow, fetchCalendar]) expect(client).toHaveBeenCalledTimes(1)
  })

  it('labels a stale spending group while a successful wealth refresh advances', async () => {
    // Seeded so the first paint is a CACHED one: the hero's count-up runs on fresh paints
    // only (the tiles test above takes the same route), and a settling number is not a
    // string the refresh assertion below could pin.
    const payload = serve()
    seedOverview(snapshotOf(payload))
    renderAllCharts()
    await spendingTileShowing('$6,000.00')
    vi.mocked(fetchYearly).mockRejectedValueOnce(new ApiError('rollup offline', 503))
    vi.mocked(fetchSummary).mockResolvedValue(summaryOut({ net_worth: '2000000.00' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toContain('spending and review')
    expect(banner.textContent).toContain('Showing earlier data for this section.')
    expect(valueOf(tileFor('Living spending'))).toBe('$6,000.00')
    await waitFor(() => expect(valueOf(tileFor(HERO))).toBe('$2,000,000.00'))
    expect(screen.getByLabelText(/Line chart of net worth at every monthly snapshot/)).toBeTruthy()
    expect(screen.getByLabelText(/Bar chart of living spending/)).toBeTruthy()
  })

  it('drops a late owner response and clears a selection captured under the previous scope', async () => {
    const payload = serve()
    const grace = deferred<HoldingsResponse>()
    vi.mocked(fetchHoldings).mockImplementation(owner => owner === 2 ? grace.promise : Promise.resolve(owner === 1 ? holdingsOut({ totals: { ...payload.holdings.totals, market_value: '101.00' } }) : payload.holdings))
    renderAllCharts()
    await screen.findByText(HERO)
    fireEvent.click(screen.getByLabelText('Line chart of net worth at every monthly snapshot'))
    const selected = `${formatMonth(NW_MONTHS[0])} selected values`
    expect(screen.getByRole('article', { name: selected })).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Grace' }))
    await waitFor(() => expect(document.querySelectorAll('.kpi-row .skeleton-tile')).toHaveLength(1))
    expect(screen.queryByRole('article', { name: selected })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Edward' }))
    await waitFor(() => expect(valueOf(tileFor('Portfolio'))).toBe('$101.00'))
    await act(async () => { grace.resolve(holdingsOut({ totals: { ...payload.holdings.totals, market_value: '999.00' } })); await grace.promise })
    expect(valueOf(tileFor('Portfolio'))).toBe('$101.00')
    expect(screen.getByTestId('location').textContent).toContain('owner=1')
    expect(fetchMatrix).toHaveBeenCalledTimes(1)
  })

  it('retains a confirmed zero as measured data even when legacy coverage marks that month empty', async () => {
    const month = '2026-07-01'
    serve({ matrix: matrixOut({ months: [month], totals: ['0.00'], living_total: ['0.00'], net_pay: ['6000.00'], review_state: ['closed'], eligible_spending: [true], comparison_average: [null], default_month: month }),
      coverage: coverageOut({ spending_empty: [month] }) })
    renderAllCharts()
    await spendingTileShowing('$0.00')
    expect(screen.getByLabelText(/Bar chart of living spending/).getAttribute('data-spending-points')).toBe('[0]')
  })

  it('uses the selected eligible month and its exact server comparison rather than the latest raw entry', async () => {
    serve({ matrix: matrixOut({ months: ['2026-06-01', '2026-07-01'], totals: ['9000.00', '15000.00'], living_total: ['3000.00', '4000.00'], comparison_average: ['1234.56', '3000.00'], default_month: '2026-06-01' }) })
    renderAllCharts()
    const tile = await spendingTileShowing('$3,000.00')
    expect(deltaOf(tile)?.textContent).toContain('$1,235 12-mo avg · Jun 2026')
    await waitFor(() => expect(fetchSpendingEvidence).toHaveBeenLastCalledWith('2026-06-01'))
  })

  it('persists hidden and reordered views across remounts and resets to the supported defaults', async () => {
    // A keyboard move keeps the lifted row in view with window.scrollBy, which jsdom only logs as
    // not implemented (the drag itself is pinned in OverviewCustomize.test.tsx).
    const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    onTestFinished(() => scroll.mockRestore())
    serve()
    renderAllCharts()
    await screen.findByText(HERO)
    fireEvent.click(screen.getByText('Customize'))
    // Space · ↓ · Space on Net worth's grip (2026-09-23 drag spec §6): Portfolio now leads.
    const grip = screen.getByRole('button', { name: 'Reorder Net worth' })
    grip.focus()
    for (const key of [' ', 'ArrowDown', ' ']) fireEvent.keyDown(grip, { key })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Living spending' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Money flow' }))
    expect(document.querySelector('.kpi-row .stat-label')?.textContent?.trim()).toBe('Portfolio')
    expect(within(document.querySelector('.kpi-row') as HTMLElement).queryByText('Living spending')).toBeNull()
    expect(screen.queryByRole('heading', { name: new RegExp(`Money flow.*${CURRENT_YEAR}`) })).toBeNull()
    const saved = getLocal('overview_layout')!
    expect(saved.tiles).toEqual(['portfolio', 'net_worth', 'tax'])
    expect(saved.cards).not.toContain('money_flow')
    cleanup()
    renderAllCharts()
    expect(document.querySelector('.kpi-row .stat-label')?.textContent?.trim()).toBe('Portfolio')
    expect(screen.queryByRole('heading', { name: new RegExp(`Money flow.*${CURRENT_YEAR}`) })).toBeNull()
    fireEvent.click(screen.getByText('Customize'))
    // The popover lists the STORED order, and the hidden tile waits under its divider.
    const tiles = screen.getByRole('group', { name: 'Summary tiles' })
    expect(
      within(tiles)
        .getAllByRole('checkbox')
        .map((box) => `${(box as HTMLInputElement).checked ? '[x]' : '[ ]'} ${box.closest('label')?.textContent}`),
    ).toEqual(['[x] Portfolio', '[x] Net worth', '[x] Estimated tax', '[ ] Living spending'])
    expect(within(tiles).getByText('Hidden')).toBeTruthy()
    // Showing it again appends it: it becomes the last tile on the page.
    fireEvent.click(within(tiles).getByRole('checkbox', { name: 'Living spending' }))
    expect(getLocal('overview_layout')?.tiles).toEqual(['portfolio', 'net_worth', 'tax', 'living_spending'])
    expect(document.querySelector('.kpi-row > :last-child')?.textContent).toContain('Living spending')
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }))
    expect(getLocal('overview_layout')).toEqual(DEFAULT_OVERVIEW_LAYOUT)
    expect(document.querySelector('.kpi-row .stat-label')?.textContent?.trim()).toBe(HERO)
    expect(await screen.findByRole('heading', { name: new RegExp(`Money flow.*${CURRENT_YEAR}`) })).toBeTruthy()
  })

  it('remembers a starting chart in this browser without overwriting the household layout', async () => {
    serve()
    renderPage()
    await screen.findByText(HERO)
    const layout = getLocal('overview_layout')
    fireEvent.click(screen.getByText('Customize'))
    fireEvent.change(screen.getByLabelText('Starting chart on this browser'), { target: { value: 'spending' } })
    expect(localStorage.getItem('finance.overview.start')).toBe('spending')
    expect(getLocal('overview_layout')).toEqual(layout)
    cleanup()
    renderPage()
    await screen.findByText(HERO)
    fireEvent.click(screen.getByText('Customize'))
    expect((screen.getByLabelText('Starting chart on this browser') as HTMLSelectElement).value).toBe('spending')
  })

  it('falls back from an invalid saved layout and keeps at least one headline tile visible', async () => {
    localStorage.setItem(STORAGE_KEYS.overview_layout, JSON.stringify({ tiles: [], cards: ['not-a-card'] }))
    serve()
    renderPage()
    await screen.findByText(HERO)
    expect(document.querySelectorAll('.kpi-row .stat-tile')).toHaveLength(4)
    fireEvent.click(screen.getByText('Customize'))
    for (const name of ['Portfolio', 'Living spending', 'Estimated tax']) fireEvent.click(screen.getByRole('checkbox', { name }))
    expect((screen.getByRole('checkbox', { name: 'Net worth' }) as HTMLInputElement).disabled).toBe(true)
    // …and its grip too: a list of one has nowhere to move (2026-09-23 drag spec §9).
    expect((screen.getByRole('button', { name: 'Reorder Net worth' }) as HTMLButtonElement).disabled).toBe(true)
    expect(getLocal('overview_layout')?.tiles).toEqual(['net_worth'])
  })

  // A4 (2026-09-13 audit): a real popover — closes on Escape and outside pointer, focus returns.
  it('the Customize popover opens as a dialog, closes on Escape / outside pointer / Done, and names the spending card as titled', async () => {
    serve()
    renderPage()
    await screen.findByText(HERO)
    const trigger = screen.getByRole('button', { name: 'Customize' })
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Customize overview' })
    expect(dialog.className).toContain('popover-surface')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(within(dialog).getByRole('checkbox', { name: 'Recent spending' })).toBeTruthy()
    expect(within(dialog).queryByText('Recent living spending')).toBeNull()
    // A dialog takes the caret with it (P1 review round): the first control inside it.
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Customize overview' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog', { name: 'Customize overview' })).toBeNull()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog', { name: 'Customize overview' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  // 2026-09-23 drag spec §6/§9: an Escape while a tile is lifted cancels the lift, never the popover.
  it('Escape while a tile is lifted cancels only the drag — the popover stays open and the tiles keep their order', async () => {
    const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    onTestFinished(() => scroll.mockRestore())
    serve()
    renderPage()
    await screen.findByText(HERO)
    const trigger = screen.getByRole('button', { name: 'Customize' })
    fireEvent.click(trigger)
    const grip = screen.getByRole('button', { name: 'Reorder Portfolio' })
    grip.focus()
    for (const key of [' ', 'ArrowUp', 'Escape']) fireEvent.keyDown(grip, { key })
    expect(screen.getByRole('dialog', { name: 'Customize overview' })).toBeTruthy()
    expect(document.querySelector('.kpi-row .stat-label')?.textContent?.trim()).toBe(HERO)
    expect(getLocal('overview_layout')).toBeUndefined()
    fireEvent.keyDown(grip, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Customize overview' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  // 2026-09-23 drag spec §2.3.7: the account's layout landing under a live lift — the session's
  // server sync adopting overview_layout (prefsStore's syncFromServer → subscribe) — re-renders the
  // rows, so the lift is dropped at once, and the page shows the layout the account holds.
  it('a layout adopted from the account while a tile is lifted cancels the lift and shows the adopted layout', async () => {
    const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    onTestFinished(() => scroll.mockRestore())
    const adopted = { tiles: ['tax', 'net_worth', 'portfolio'], cards: ['ytd', 'performance', 'spending'] }
    vi.mocked(fetchPrefs).mockResolvedValue({
      prefs: { overview_layout: { value: adopted, updated_at: '2026-09-23T07:00:00+00:00' } },
    })
    vi.mocked(patchPrefs).mockResolvedValue({ prefs: {} })
    serve()
    renderPage()
    await screen.findByText(HERO)
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }))
    const tiles = screen.getByRole('group', { name: 'Summary tiles' })
    const live = () => tiles.querySelector('[aria-live="assertive"]')?.textContent
    const grip = within(tiles).getByRole('button', { name: 'Reorder Net worth' })
    grip.focus()
    for (const key of [' ', 'ArrowDown']) fireEvent.keyDown(grip, { key })
    expect(live()).toBe('Net worth, position 2 of 4.')
    // The session's one sync (SessionPrefs runs it after /auth/me) answers now.
    await act(async () => {
      await syncFromServer()
    })
    expect(live()).toBe('Cancelled — the list changed.')
    expect(within(tiles).getByRole('button', { name: 'Reorder Net worth' }).getAttribute('aria-pressed')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Customize overview' })).toBeTruthy()
    expect([...document.querySelectorAll('.kpi-row .stat-label')].map((label) => label.textContent?.trim())).toEqual([
      `Estimated tax — ${CURRENT_YEAR} (est.)`,
      HERO,
      'Portfolio',
    ])
    expect(screen.queryByRole('heading', { name: new RegExp(`Money flow.*${CURRENT_YEAR}`) })).toBeNull()
    expect(
      within(tiles)
        .getAllByRole('checkbox')
        .map((box) => `${(box as HTMLInputElement).checked ? '[x]' : '[ ]'} ${box.closest('label')?.textContent}`),
    ).toEqual(['[x] Estimated tax', '[x] Net worth', '[x] Portfolio', '[ ] Living spending'])
    // The dropped lift wrote nothing: the browser now holds the account's layout, as adopted.
    expect(getLocal('overview_layout')).toEqual(adopted)
  })
})

describe('Overview chart focus', () => {
  const tab = (name: string) => screen.getByRole('tab', { name })
  const toggle = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

  it('starts on net worth and changes chart and context with the keyboard without reloading feeds', async () => {
    serve()
    renderPage()
    await screen.findByLabelText(/Line chart of net worth/)
    expect(screen.getAllByTestId('echart')).toHaveLength(1)
    expect(tab('Net worth').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Changes worth understanding')).toBeTruthy()
    const agenda = document.querySelector('.overview-agenda-column')
    const loads = vi.mocked(fetchHistory).mock.calls.length
    fireEvent.keyDown(tab('Net worth'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tab('Portfolio'))
    const panel = screen.getByRole('tabpanel', { name: 'Portfolio' })
    expect(tab('Portfolio').getAttribute('aria-controls')).toBe(panel.id)
    expect(within(panel).getByText('Same deposits in VOO')).toBeTruthy()
    expect(screen.queryByText('Changes worth understanding')).toBeNull()
    fireEvent.click(tab('Spending'))
    expect(screen.getByLabelText(/Bar chart of living spending/)).toBeTruthy()
    expect(screen.getByText('Prior 12-month average')).toBeTruthy()
    fireEvent.click(tab('Money flow'))
    expect(screen.getByRole('heading', { name: /Money flow/ })).toBeTruthy()
    expect(screen.getAllByTestId('echart')).toHaveLength(1)
    expect(document.querySelector('.overview-agenda-column')).toBe(agenda)
    expect(vi.mocked(fetchHistory)).toHaveBeenCalledTimes(loads)
  })

  it('shows each chart once and keeps Year to date when returning to a single chart', async () => {
    serve()
    renderPage()
    await screen.findByText(HERO)
    toggle('Show all')
    for (const label of ['Portfolio', 'Spending', 'Money flow', 'Net worth']) {
      fireEvent.click(tab(label))
      const charts = screen.getAllByTestId('echart')
      expect(charts).toHaveLength(4)
      expect(new Set(charts.map(chart => chart.getAttribute('aria-label'))).size).toBe(4)
      expect(screen.getAllByText('Changes worth understanding')).toHaveLength(1)
    }
    toggle('Focus one')
    expect(screen.getAllByTestId('echart')).toHaveLength(1)
    expect(screen.getByRole('heading', { name: /Year to date/ })).toBeTruthy()
  })

  it('honors saved chart order, excludes hidden charts and falls back if the active chart is removed', async () => {
    localStorage.setItem(STORAGE_KEYS.overview_layout, JSON.stringify({
      tiles: DEFAULT_OVERVIEW_LAYOUT.tiles, cards: ['spending', 'performance'],
    }))
    serve()
    renderPage()
    await screen.findByText(HERO)
    expect(screen.getAllByRole('tab').map(el => el.textContent)).toEqual(['Net worth', 'Spending', 'Portfolio'])
    fireEvent.click(tab('Spending'))
    toggle('Show all')
    expect(screen.getAllByTestId('echart')).toHaveLength(3)
    toggle('Customize')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Recent spending' }))
    expect(tab('Net worth').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('tab', { name: 'Spending' })).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Portfolio performance' }))
    toggle('Done')
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Focus one' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Net worth trend' })).toBeTruthy()
  })
})

describe('OverviewPage chart cards (charts C2)', () => {
  it('lays the deeper cards on the card grid — performance and spending side by side, YTD and money flow full width', async () => {
    serve({ yearly: { years: [{ year: CURRENT_YEAR, by_category: [], total: '1.00', net_pay_total: '2.00', savings_rate: '0.5' }] } })
    renderAllCharts()
    // The YTD card is the last of the four to land (it waits on the dividends feed).
    await screen.findByRole('heading', { name: /Year to date/ })
    const deeper = document.querySelector('.overview-deeper') as HTMLElement
    expect(deeper.classList.contains('card-grid')).toBe(true)
    const cardOf = (name: RegExp) => screen.getByRole('heading', { name }).closest('.card') as HTMLElement
    expect(cardOf(/Portfolio performance/).classList.contains('span-6')).toBe(true)
    expect(cardOf(/Recent spending/).classList.contains('span-6')).toBe(true)
    expect(cardOf(/Year to date/).classList.contains('span-12')).toBe(true)
    expect(cardOf(new RegExp(`Money flow.*${CURRENT_YEAR}`)).classList.contains('span-12')).toBe(true)
  })

  it('mounts the three snapshot charts through ChartCard with labels, export rows and the drill links', async () => {
    serve()
    renderAllCharts()
    await screen.findByText('Net worth trend')
    // The card titles paint before their charts mount (each feed lands on its own), so the charts
    // are waited for rather than read at the title — a load-sensitive flake (2026-09-23 integration).
    await waitFor(() => {
      expect(screen.getByLabelText('Line chart of net worth at every monthly snapshot')).toBeTruthy()
      expect(screen.getByLabelText(/Line chart of portfolio value against cost basis/)).toBeTruthy()
      expect(screen.getByLabelText(/Bar chart of living spending with the previous 12-month eligible average/)).toBeTruthy()
    })
    expect(screen.getAllByRole('group', { name: /Export/ }).length).toBeGreaterThanOrEqual(3)
    expect(screen.getByRole('link', { name: 'Open net worth →' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open spending →' })).toBeTruthy()
  })

  // Code review 13 (2026-09-23 spec §C5): the '*' on a month in progress is said in words under
  // the card, and the card's table twin names the month. A month AFTER this one is in progress
  // whatever today is (this month is done on its last day), so the fixture holds on any date.
  it('footnotes the month in progress under Recent spending and names it in the data table', async () => {
    const ahead = addMonths(currentMonthIso(), 1)
    serve({ matrix: matrixOut({ months: [...SPEND_MONTHS.slice(1), ahead] }) })
    renderAllCharts()
    const card = (await screen.findByRole('heading', { name: /Recent spending/ })).closest('.card') as HTMLElement
    await waitFor(() => expect(within(card).getByText('* Month in progress')).toBeTruthy())
    // One caption line: the footnote runs inline before the drill link (the row reserves one).
    const line = within(card).getByText('* Month in progress').closest('p')
    expect(line).not.toBeNull()
    expect(within(line as HTMLElement).getByRole('link', { name: 'Open spending →' })).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: 'Table' }))
    const table = within(card).getByRole('table')
    expect(within(table).getByRole('columnheader', { name: 'Period' })).toBeTruthy()
    const last = within(table).getAllByRole('row').at(-1) as HTMLElement
    expect(within(last).getByText('Future month (in progress)')).toBeTruthy()
  })

  // 2026-09-25 polish spec §3.2: the elastic card of the wealth column is the trend, which grows its
  // plot from 260px; "Changes" under it keeps its own height.
  it('lets the Net worth trend fill the wealth column', async () => {
    serve()
    renderPage()
    const trend = (await screen.findByRole('heading', { name: /Net worth trend/ })).closest('section.chart-card') as HTMLElement
    expect(trend.classList.contains('chart-card-fill')).toBe(true)
    expect(trend.style.getPropertyValue('--chart-h')).toBe('260px')
  })

  it('has no footnote when no shown month is in progress', async () => {
    serve()
    renderAllCharts()
    const card = (await screen.findByRole('heading', { name: /Recent spending/ })).closest('.card') as HTMLElement
    await waitFor(() => expect(within(card).getByLabelText(/Bar chart of living spending/)).toBeTruthy())
    expect(within(card).queryByText('* Month in progress')).toBeNull()
  })

  // 2026-09-23 spec §T12: an ENDED month whose spending is only partly entered keeps the mark,
  // and the words say which kind — the server's day and flows, in the fixtures' own year.
  it('footnotes a partly entered month after it has ended, and names it in the data table', async () => {
    const last = SPEND_MONTHS.at(-1) as string
    const after = addMonths(last, 1)
    setServerToday(`${after.slice(0, 7)}-03`)
    serve({
      coverage: coverageOut({
        time: timeStatus(`${after.slice(0, 7)}-03`, { flows_due: [flowsPart(last, { spending: 'partial' })] }),
      }),
    })
    renderAllCharts()
    const card = (await screen.findByRole('heading', { name: /Recent spending/ })).closest('.card') as HTMLElement
    await waitFor(() => expect(within(card).getByText('* Spending partly entered')).toBeTruthy())
    expect(within(card).queryByText('* Month in progress')).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Table' }))
    const table = within(card).getByRole('table')
    const row = within(table).getAllByRole('row').at(-1) as HTMLElement
    expect(within(row).getByText(/^Spending partly entered \(due by /)).toBeTruthy()
  })
})

// 2026-09-25 polish spec §3.2 (OU-16): the half-width charts pair only when adjacent in the order the
// reader chose; a chart with no half-width neighbour runs the full row.
describe('OverviewPage deeper spans follow the chosen order', () => {
  const spanOf = (name: RegExp): number | null => {
    const card = screen.getByRole('heading', { name }).closest('section.chart-card') as HTMLElement
    return card.classList.contains('span-6') ? 6 : card.classList.contains('span-12') ? 12 : null
  }
  const saveCards = (cards: string[]) =>
    localStorage.setItem(STORAGE_KEYS.overview_layout, JSON.stringify({ tiles: [...DEFAULT_OVERVIEW_LAYOUT.tiles], cards }))

  it('runs Recent spending across the row when Portfolio performance is hidden', async () => {
    saveCards(['ytd', 'spending', 'money_flow'])
    serve()
    renderAllCharts()
    await screen.findByRole('heading', { name: /Recent spending/ })
    expect(spanOf(/Recent spending/)).toBe(12)
  })

  it('runs both charts across the row when Money flow sits between them', async () => {
    saveCards(['performance', 'money_flow', 'spending', 'ytd'])
    serve()
    renderAllCharts()
    await screen.findByRole('heading', { name: /Recent spending/ })
    expect(spanOf(/Portfolio performance/)).toBe(12)
    expect(spanOf(/Recent spending/)).toBe(12)
  })

  it('pairs the two charts in either order when they are adjacent', async () => {
    saveCards(['spending', 'performance', 'ytd', 'money_flow'])
    serve()
    renderAllCharts()
    await screen.findByRole('heading', { name: /Recent spending/ })
    expect(spanOf(/Portfolio performance/)).toBe(6)
    expect(spanOf(/Recent spending/)).toBe(6)
  })

  // Year to date draws nothing once its feeds answer without the rollup; an absent card is no
  // neighbour, so the two charts either side of it still pair.
  it('pairs the two charts across a Year to date that draws nothing', async () => {
    saveCards(['performance', 'ytd', 'spending', 'money_flow'])
    serve()
    vi.mocked(fetchYearly).mockRejectedValue(new ApiError('rollup offline', 503))
    renderAllCharts()
    await screen.findByRole('alert')
    await screen.findByRole('heading', { name: /Recent spending/ })
    expect(screen.queryByRole('heading', { name: /Year to date/ })).toBeNull()
    expect(document.querySelector('.overview-deeper .loading-fallback')).toBeNull()
    expect(spanOf(/Portfolio performance/)).toBe(6)
    expect(spanOf(/Recent spending/)).toBe(6)
  })

  // The popover's reflow is FLIPped (spec §3.2). jsdom lays every box at 0,0, so nothing "moves" —
  // but a view shown again has no old box, and fades in.
  it('fades a view shown again from the Customize popover in', async () => {
    const animate = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true, writable: true })
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'animate')
    })
    serve()
    renderAllCharts()
    await screen.findByRole('heading', { name: new RegExp(`Money flow.*${CURRENT_YEAR}`) })
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Money flow' }))
    animate.mockClear()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Money flow' }))
    const flow = screen.getByRole('heading', { name: new RegExp(`Money flow.*${CURRENT_YEAR}`) }).closest('.chart-card-slot')
    const fades = animate.mock.instances.filter((_, i) => JSON.stringify(animate.mock.calls[i][0]) === JSON.stringify([{ opacity: 0 }, { opacity: 1 }]))
    expect(fades).toEqual([flow])
  })
})

// 2026-09-23 spec §C2: the money flow folds by the SPENDING PAGE's category set, in the same
// colours — so a category is one colour on the Overview and on /spending, whatever this year's
// own ranking says.
it('folds the money flow by the Spending page\u2019s all-time categories, in their colours', async () => {
  const categories = [
    { id: 1, name: 'Rent', slug: 'rent', sort_order: 1, is_active: true, kind: 'living' as const },
    { id: 2, name: 'Food', slug: 'food', sort_order: 2, is_active: true, kind: 'living' as const },
  ]
  serve({
    // Food is the ALL-TIME leader; Rent leads the flow's own year.
    matrix: matrixOut({
      categories,
      series: [
        { category_id: 1, values: Array<string>(12).fill('100.00'), budgets: Array<null>(12).fill(null) },
        { category_id: 2, values: Array<string>(12).fill('900.00'), budgets: Array<null>(12).fill(null) },
      ],
    }),
    flow: moneyFlowOut({
      category_totals: [
        { category_id: 1, name: 'Rent', kind: 'living', amount: '24000.00' },
        { category_id: 2, name: 'Food', kind: 'living', amount: '6000.00' },
      ],
    }),
  })
  renderAllCharts()
  await waitFor(() => {
    const flow = screen.getAllByTestId('echart').find((chart) => (chart.getAttribute('data-sankey') ?? '') !== '')
    expect(flow?.getAttribute('data-sankey')).toBe(
      `Food:${CATEGORY_HUES[0]},Rent:${CATEGORY_HUES[1]},Saved:${POSITIVE}`,
    )
  })
})

describe('OverviewPage tile trends', () => {
  // Fourteen monthly snapshots ending at the summary's Aug 1, a made-up balance climbing 1,000 a
  // month: the hero's line is the year that ends at its own figure.
  const TREND_MONTHS = monthsFrom('2025-07-01', 14)
  const TREND_NET = TREND_MONTHS.map((_, i) => `${1_220_567 + i * 1_000}.00`)
  const line = (tile: HTMLElement) => tile.querySelector('.stat-trend-line')?.getAttribute('d')?.match(/L/g)?.length

  function taxWithParts(): TaxSummaryOut {
    const summary = taxSummaryOut(CURRENT_YEAR)
    const income = (tax: string) => ({ agi: '0.00', taxable_income: '0.00', tax, effective_rate: null })
    const wage = (tax: string) => ({ w2_income: '0.00', taxable_wages: '0.00', tax, effective_rate: null })
    return {
      ...summary,
      federal: income('80000.00'), state: income('25000.00'),
      medicare: wage('4000.00'), social_security: wage('12000.00'), disability: wage('2456.78'),
    }
  }

  function serveTrends() {
    return serve({
      ts: timeseriesOut({ months: TREND_MONTHS, net_worth: TREND_NET, mom_pct: TREND_MONTHS.map(() => null), notes: TREND_MONTHS.map(() => null) }),
      taxes: { years: [taxWithParts()] },
    })
  }

  it('draws each headline tile’s own series: a line for balances, bars for spending, a split for tax', async () => {
    seedOverview(snapshotOf(serveTrends()))
    renderPage()
    await screen.findByText(HERO)
    // Net worth: Aug 1 2025 through Aug 1 2026, thirteen points, the last the tile's figure.
    expect(line(tileFor(HERO))).toBe(12)
    expect(tileFor(HERO).querySelector('.stat-trend')?.getAttribute('aria-hidden')).toBe('true')
    // Portfolio: the three household checkpoints, then the live value the tile states.
    expect(line(tileFor('Portfolio'))).toBe(3)
    // Living spending: twelve complete months through the tile's July, the July bar stronger.
    const bars = tileFor('Living spending').querySelectorAll('.stat-trend-bar')
    expect(bars).toHaveLength(12)
    expect(bars[11].classList.contains('is-now')).toBe(true)
    // Tax: federal, state and payroll, which add up to the figure.
    const split = tileFor(/^Estimated tax/).querySelector<HTMLElement>('.stat-trend-split')
    expect(split?.dataset.caption).toBe('Federal · State · Payroll')
    expect([...split!.querySelectorAll<HTMLElement>('.stat-trend-part')].map((part) => part.style.flexGrow)).toEqual(['80000', '25000', '18456.78'])
    // Decorative: every figure reads exactly as it did.
    expect(valueOf(tileFor(HERO))).toBe('$1,234,567.00')
    expect(valueOf(tileFor(/^Estimated tax/))).toBe('$123,456.78')
  })

  it('draws no portfolio line under a person: its history is household-wide', async () => {
    seedOverview(snapshotOf(serveTrends()), 1)
    renderPage('/?owner=1')
    await screen.findByText(HERO)
    expect(tileFor('Portfolio').querySelector('.stat-trend')).toBeNull()
    // The person's own net worth series still draws.
    expect(line(tileFor(HERO))).toBe(12)
  })

  it('draws no net-worth line when the timeseries does not hold the tile’s month', async () => {
    // The default fixture's months end at the real current month, not the summary's Aug 1.
    seedOverview(snapshotOf(serve()))
    renderPage()
    await screen.findByText(HERO)
    expect(tileFor(HERO).querySelector('.stat-trend')).toBeNull()
  })
})
