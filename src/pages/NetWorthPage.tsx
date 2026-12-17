import { LocalSectionNav, LocalSectionPanel, useLocalSections } from '../components/shell/LocalSections'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { PencilLine } from 'lucide-react'
import { fetchSummary, fetchTimeseries } from '../api/netWorth'
import type { OwnerScope } from '../api/netWorth'
import { fetchHousehold } from '../api/household'
import { describeError } from '../api/client'
import { getSnapshot, markSeen, paintedBefore, setSnapshot } from '../api/snapshotCache'
import { netWorthKey, type NetWorthSnapshot } from '../api/pageSnapshots'
import { useAssistantView } from '../components/assistant/viewState'
import ChartCard from '../components/ChartCard'
import type { ChartCardHandle } from '../components/ChartCard'
import { useChartLink } from '../components/useChartLink'
import { SELECTION_UNITS } from '../charts/selectionUnits'
import InfoHint from '../components/InfoHint'
import { FeedBanner } from '../components/shell/Feed'
import PageFrame from '../components/shell/PageFrame'
import ScopeBar from '../components/shell/ScopeBar'
import { useScopeCoverage } from '../components/shell/useScopeCoverage'
import Segmented from '../components/shell/Segmented'
import { useScope } from '../components/shell/useScope'
import StatTile from '../components/StatTile'
import { balanceTrend } from '../components/tileTrends'
import ComparisonPicker from '../components/ComparisonPicker'
import ComparisonReadout from '../components/networth/ComparisonReadout'
import type { ReadoutRow } from '../components/networth/ComparisonReadout'
import TableScroll from '../components/TableScroll'
import { metricReceipt } from '../utils/metricReceipt'
import { COMPARE_READOUT, chartCardBox, ghostCardBody } from '../components/skeletonMetrics'
import { useArrivalValue } from '../components/useArrivalParam'
import { useRoomyHeight } from '../components/useRoomyHeight'
import {
  MOVERS_MODES,
  STACK_MODES,
  moversHeight,
  netWorthCsv,
  netWorthDrillCsv,
  netWorthDrillOption,
  netWorthMovers,
  netWorthMoversCsv,
  netWorthMoversLede,
  netWorthMoversOption,
  netWorthStackOption,
  liabilitiesMaterial,
  provisionalHead,
} from '../components/networth/netWorthChartOptions'
import type { MoversMode, StackMode } from '../components/networth/netWorthChartOptions'
import { netWorthHeadline, receiptAsOf, recordedSentence } from '../components/networth/headline'
import { currentColumn, currentSnapshotMonth, rangeDates, snapshotAt } from '../components/networth/snapshotStates'
import type { ChartSelection } from '../types/metrics'
import { resolvedWindow } from '../charts/timeZoom'
import type { RangeState, ZoomWindow } from '../charts/timeZoom'
import { GROUP_LABELS, GROUP_ORDER, PALETTE } from '../charts/theme'
import type {
  AccountOut,
  AccountGroup,
  HouseholdOut,
  NetWorthSummary,
  NetWorthTimeseries,
} from '../types/api'
import { nestComponents } from '../utils/accounts'
import { asOfPhrase, changePhrase, formatAsOf } from '../utils/asOf'
import { formatCurrency, formatCurrencyWhole, formatMonth, formatPct } from '../utils/format'
import { toneOf } from '../utils/tone'
import '../components/panels.css'
import '../theme/refined.css'
import './NetWorthPage.css'

// One slot per validated palette hue (theme.ts: never cycle past 8).
const MAX_DRILL = PALETTE.length

// The three group tiles are one map over one shape, so they share one hint — three copies
// of the same sentence would be three chances to edit only two of them.
const GROUP_TILE_HINT = "This group's total in this snapshot and its change since the snapshot before it."

// The By-group card's owner lede is one .chart-lede line: 0.82rem × 1.5 line height (19.7px)
// plus its −0.25rem/0.6rem margins (5.6px) ≈ 25. Reserved here because skeletonMetrics'
// chartCardBox knows no lede and shared files belong to lane F2 (2026-09-13 polish §1).
const LEDE_ROW = 25
// The stack is this page's first chart row: 360px, and taller on a window with room to spare
// (useRoomyHeight). The reserve is what the rest of the Overview section needs around that plot at
// 1280px wide, where the card is at its narrowest beside What moved and its legend row takes the
// most lines: header, scope row, tiles and the card's own rows, with the page's bottom margin.
const STACK_HEIGHT = 360
const STACK_RESERVE = 680

function DrillSwatch({ slot }: { slot: number }) {
  // One-based theme slots follow the palette when the user switches themes.
  return <span className="networth-drill-swatch" aria-hidden="true" style={{ background: `var(--chart-${slot + 1})` }} />
}

function movement(values: (string | null)[], index: number) {
  const curr = values[index], prev = values[index - 1]
  return curr == null || prev == null ? null : Math.round((Number(curr) - Number(prev)) * 100) / 100
}

function signed(value: number | null) {
  return value === null ? '—' : (value > 0 ? '+' : '') + formatCurrency(value || 0)
}

function BalanceTrend({ values }: { values: (string | null)[] }) {
  const numbers = values.filter(v => v != null).map(Number)
  if (numbers.length < 2) return <>—</>
  const low = Math.min(...numbers), span = Math.max(...numbers) - low
  return <svg viewBox="0 0 92 26" width="92" height="26" aria-hidden="true">
    {values.map((value, i) => {
      if (value === null) return null
      const x = (n: number) => 2 + 88 * n / (values.length - 1)
      const y = (v: string) => span ? 23 - 20 * (Number(v) - low) / span : 13
      const prior = values[i - 1]
      return <g key={i}>
        {prior != null && <line x1={x(i - 1)} x2={x(i)} y1={y(prior)} y2={y(value)} stroke="currentColor" strokeWidth="1.6" />}
        <circle cx={x(i)} cy={y(value)} r={i === values.length - 1 ? 2 : 1} fill="currentColor" />
      </g>
    })}
  </svg>
}

function pctChange(curr: string | null, prev: string | null): number | null {
  if (curr === null || prev === null || Number(prev) === 0) return null
  return (Number(curr) - Number(prev)) / Math.abs(Number(prev))
}

// The change-percent cell, one drawing for the accounts table and the comparison read-out (2026-12-16
// secondary tabs spec §2), so the two can never print an account's change differently.
function PctCell({ pct }: { pct: number | null }) {
  return pct === null ? <>—</> : <span className={pct >= 0 ? 'delta-positive' : 'delta-negative'}>{formatPct(pct)}</span>
}

// Keyed by the fetch parameters (netWorthKey, in api/pageSnapshots so Overview can seed the very
// same key): flipping granularity, owner or the VIEWED month is a different snapshot.

// The quarterly axis carries only quarter ends (timeseries drops every other month), so a
// ribbon pick on any other month reads as "as OF that month": it snaps back to the last
// quarter end at or before it — the column the charts and the table actually draw, and the
// snapshot the server answers for at that grain (2026-09-09 audit item 23).
function quarterEndOnOrBefore(month: string | null): string | null {
  if (month === null) return null
  const [year, index] = month.split('-').map(Number)
  const end = Math.floor(index / 3) * 3
  return end === 0 ? `${year - 1}-12-01` : `${year}-${String(end).padStart(2, '0')}-01`
}

// Default drill pick — the single biggest account by latest balance (signed, so
// liabilities never win; components skipped — their aggregate represents them).
// Extracted from load()'s .then so a cache-seeded mount derives the same default.
function defaultDrill(ts: NetWorthTimeseries): { accountId: number; slot: number }[] {
  if (ts.months.length === 0) return []
  const last = ts.months.length - 1
  const valueById = new Map(ts.series.map((s) => [s.account_id, s.values[last]]))
  const best = ts.accounts
    .filter((a) => !a.is_component)
    .map((a) => ({ id: a.id, value: Number(valueById.get(a.id) ?? 0) }))
    .filter((c) => Number.isFinite(c.value))
    .sort((a, b) => b.value - a.value)[0]
  return best ? [{ accountId: best.id, slot: 0 }] : []
}

const PAGE_SECTIONS = [{"id":"overview","label":"Overview"},{"id":"accounts","label":"Accounts"}] as const

export default function NetWorthPage() {
  const views = useLocalSections(PAGE_SECTIONS, 'overview', { resolveLegacy: ({ searchParams }) => searchParams.has('drill') ? 'accounts' : null })
  const [granularity, setGranularity] = useState<'monthly' | 'quarterly'>('monthly')
  const stackHeight = useRoomyHeight(STACK_HEIGHT, STACK_RESERVE)
  // The URL owns owner, range and the viewed month (2026-09-03 shell spec §6); the scope
  // row writes them and this page ADOPTS them below.
  const { scope, setScope } = useScope({ owner: true, range: true, month: true })
  // The month this page is actually VIEWING: the URL's, snapped to its quarter end under the
  // quarterly grain. Everything downstream reads this one value — the summary request, the
  // accounts table's column and the movers pair — so the tiles can no longer name a month
  // the charts beside them do not carry (2026-09-09 audit item 23).
  const viewedMonth =
    granularity === 'quarterly' ? quarterEndOnOrBefore(scope.month) : scope.month
  // The page's ownership scope: null = the whole household (and NO owner param at all, so
  // the request is byte-identical to the pre-ownership one). It scopes the tiles, both
  // charts and the accounts table. Local state, mirroring the URL, exists only so the
  // peek-and-reset sequence below runs exactly once per change.
  const [owner, setOwner] = useState<OwnerScope>(scope.owner)
  // Same job for the VIEWED month: a ribbon click swaps the table to that column instantly
  // while the summary is still in flight, so the dim is what admits the tiles are behind.
  const [seenMonth, setSeenMonth] = useState<string | null>(viewedMonth)
  // What the assistant must answer against: the scope and grain ON SCREEN (2026-09-01
  // spec §6). `owner` is stringified because the scope is a person id OR the literal
  // 'joint' — one type on the wire beats a union.
  useAssistantView({ owner: owner === null ? null : String(owner), granularity })
  // Fetched on its own, never inside the page's Promise.all: the chips are an affordance,
  // and a household hiccup must not blank the net worth (OverviewPage's isolated-fetch
  // posture). null covers both "not loaded yet" and "failed".
  const [household, setHousehold] = useState<HouseholdOut | null>(null)
  // The scope row's own coverage answer (2026-09-23 spec §T1, §T7): the hero calls a month's
  // story incomplete while its spending is still listed as due, and the default column follows
  // the server's current snapshot — handed over by the ScopeBar, never a second request.
  const { coverage, onCoverage, flowsDue } = useScopeCoverage()
  // Group stacking stays the default (spec §6): "how is it invested" is the question this
  // chart has always answered; "whose is it" and "what share" are the other two readings
  // of the same total.
  const [stackBy, setStackBy] = useState<StackMode>('group')
  // Groups is the default reading (spec §4.2): "which part of the portfolio moved" comes
  // before "which account did it". Local state like stackBy — one payload feeds both.
  const [moversBy, setMoversBy] = useState<MoversMode>('group')
  // The initial fetch parameters are monthly + whatever the URL says, so the mount seed
  // reads exactly the key that mount's load() will write.
  const mountKey = netWorthKey('monthly', scope.owner, scope.month)
  const cached = getSnapshot<NetWorthSnapshot>(mountKey)
  const [data, setData] = useState<NetWorthTimeseries | null>(cached?.ts ?? null)
  const [summary, setSummary] = useState<NetWorthSummary | null>(cached?.summary ?? null)
  // What the charts are actually SHOWING. The revalidation skip in load() is judged
  // against this, never against the snapshot cache: render and cache diverge across
  // owner/granularity switches (the previous scope's charts are still up while the next
  // scope's key is warm), and skipping on the cache stranded the page on the previous
  // scope forever (2026-08-28 bug).
  const shown = useRef<NetWorthSnapshot | null>(cached ?? null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // The SECOND feed's own failure (2026-09-09 audit item 10): the timeseries owns the frame,
  // so a summary that 500s banners itself over charts and a table that are perfectly fine.
  const [summaryError, setSummaryError] = useState<string | null>(null)
  // false once a revalidation actually CHANGES the data — charts may animate again. A seed from
  // Overview that this page has not painted yet counts as an arrival (paintedBefore), so the
  // seeded first visit plays the entrance once and shows no skeleton.
  const [fromCache, setFromCache] = useState(() => paintedBefore(mountKey))
  // Drill-down: selection order assigns the lowest free palette slot; removing one
  // never repaints the survivors (dataviz: color follows the entity, not its rank).
  const [drill, setDrill] = useState<{ accountId: number; slot: number }[]>(() =>
    cached ? defaultDrill(cached.ts) : [],
  )
  // Seed the drill-down once per visit so the card is never an empty box by default;
  // a deliberate clear-all afterwards must stay cleared across refetches.
  const seededDrillRef = useRef(cached !== undefined && cached.ts.months.length > 0)
  // The scope the drill seed was last armed for — a new one re-arms it (see load()).
  const lastOwnerRef = useRef<OwnerScope>(scope.owner)
  // ?drill=<slug> — the palette's account entries pick that account's series (spec §9).
  // Matched on the SLUG the API also hands the palette, never on a name: a rename must
  // not break a deep link. An account outside the current scope simply finds nothing and
  // the drill is left alone, rather than showing an empty chart.
  const [missingDrill, setMissingDrill] = useState<string | null>(null)
  const [replacement, setReplacement] = useState<number | null>(null)
  const [order, setOrder] = useState('default')
  const [grouping, setGrouping] = useState('none')
  const arriveOnDrill = useCallback(
    (slug: string) => {
      // Nothing to resolve the slug against yet — hold the param and answer again when
      // the payload lands (useArrivalValue's "not yet" contract).
      if (!data) return false
      const account = data.accounts.find((a) => a.slug === slug)
      setMissingDrill(account ? null : slug)
      if (account) setDrill([{ accountId: account.id, slot: 0 }])
      return true
    },
    [data],
  )
  useArrivalValue('drill', arriveOnDrill)
  // The page's time window, applied to BOTH time charts (they share one month axis, and
  // two range controls answering one question would drift). An OBJECT, not a bare preset:
  // it also carries any manual window mirrored back from a chart's datazoom event
  // (2026-08-25 spec §2e), which the scope row's next preset then snaps away. The preset
  // itself is the URL's — a re-click is no longer expressible, so a wander now ends by
  // choosing a DIFFERENT preset (or by zooming back out).
  const [range, setRange] = useState<RangeState>({ preset: scope.range })
  // Mirrors of the charts' own events (2026-08-25 spec §2e), fed back through the
  // memoized options so a granularity refetch or notMerge rebuild no longer resets them.
  // The ZOOM window stays shared — both charts ride one month axis and one set of chips.
  // Legend picks are one map PER CHART (2026-08-31 tier-1 A2): one merged map let a drill
  // toggle silently hide the same-named GROUP in the stacked chart (and shrink the
  // tooltip's Assets subtotal). Each chart feeds and reads only its own.
  // Split maps alone do NOT close that collision, though — both cards ride one
  // `group="net-worth"` connect group and echarts 6 relays every action across it,
  // legendselectchanged included, matching series BY NAME. So the drill also CLAIMS its
  // account names against the stack's reserved set (netWorthChartOptions.stackSeriesNames):
  // an account literally named "Cash"/"Other"/"Net worth"/a person's name draws as
  // "Cash (account)" and has nothing on the other chart to toggle.
  // Still MERGED within a chart: echarts hands over the firing chart's whole name→shown
  // map, and a stale key is inert in legend.selected (echarts ignores unclaimed names) —
  // which is also what happens to a pick made under a name a rename has since freed.
  const [stackedLegend, setStackedLegend] = useState<Record<string, boolean>>({})
  const [drillLegend, setDrillLegend] = useState<Record<string, boolean>>({})
  const onStackedLegendChange = (selected: Record<string, boolean>) =>
    setStackedLegend((current) => ({ ...current, ...selected }))
  const onDrillLegendChange = (selected: Record<string, boolean>) =>
    setDrillLegend((current) => ({ ...current, ...selected }))
  const onZoomWindow = (nextWindow: ZoomWindow) =>
    setRange((current) => ({ preset: current.preset, window: nextWindow }))

  // The URL is the source of truth; this page ADOPTS a change with the adjust-during-render
  // pattern (CategoriesPanel's precedent) — never a setState inside an effect body
  // (react-hooks/set-state-in-effect).
  if (scope.owner !== owner) {
    // The drill-down holds ACCOUNT ids, and the next scope may not contain them — clear it
    // and let load()'s seed pick this scope's biggest account instead of empty series.
    setDrill([])
    setReplacement(null)
    setMissingDrill(null)
    setLoading(true)
    setError(null)
    setSummaryError(null)
    // Already-seen scope: paint it instantly and revalidate underneath (Overview's
    // showFlowYear seed). `shown` is deliberately NOT written here — a ref write belongs in
    // a promise continuation, and leaving it on the previous scope costs one extra repaint
    // when the live payload lands, nothing more.
    const peeked = getSnapshot<NetWorthSnapshot>(
      netWorthKey(granularity, scope.owner, viewedMonth),
    )
    if (peeked !== undefined) {
      setFromCache(true)
      setData(peeked.ts)
      setSummary(peeked.summary)
      if (peeked.ts.months.length > 0) setDrill(defaultDrill(peeked.ts))
    }
    setOwner(scope.owner)
  }

  if (viewedMonth !== seenMonth) {
    // Month only: the drill holds account ids, and those do not change with the month. Keyed
    // on the SNAPPED month: under quarterly two picks inside one quarter are the same view,
    // and dimming for them would leave the dim up with no refetch coming to lower it.
    setSeenMonth(viewedMonth)
    setLoading(true)
    setError(null)
    setSummaryError(null)
  }

  if (scope.range !== range.preset) {
    // A new preset from the scope row snaps any ctrl+wheel wander (the chips' old contract).
    setRange({ preset: scope.range })
  }

  // Promise callbacks rather than async/await, and no setState before the fetch starts:
  // every state update has to land in an async continuation, never in the synchronous
  // body of the effect below (react-hooks/set-state-in-effect — the same constraint
  // AuthContext documents; the rule reads `await` continuations as synchronous).
  const load = useCallback(() => {
    // Whatever this key held has now been on screen: a seed the revalidation fails to replace
    // must not replay the arrival on the next visit.
    markSeen(netWorthKey(granularity, owner, viewedMonth))
    // allSettled, never all: the two feeds answer INDEPENDENTLY (2026-09-09 audit item 10).
    // One rejection used to reject the pair, so a 500 on the summary blanked charts and a
    // table the server had already sent — and printed its own detail where the page belonged.
    Promise.allSettled([
      fetchTimeseries(granularity, owner),
      // The viewed month, or undefined for "the latest" — the ribbon's click-to-view.
      fetchSummary(owner, viewedMonth ?? undefined, granularity),
    ])
      .then(([tsResult, sumResult]) => {
        // Both nouns are the page's own words: `errorDetail` keeps a 5xx body out of the UI.
        setError(
          tsResult.status === 'rejected' ? describeError(tsResult.reason, 'net worth') : null,
        )
        setSummaryError(
          sumResult.status === 'rejected'
            ? describeError(sumResult.reason, 'the month summary')
            : null,
        )
        if (sumResult.status === 'rejected') {
          // The tiles, the owner strip and the movers lede all speak FOR a summary the page
          // no longer has, so they go quiet rather than stale beside fresh charts. `shown`
          // goes with them: it records what is RENDERED, and half a snapshot is not — left
          // standing, the identical-payload skip below would strand them hidden the next
          // time the pair answers with exactly what the failed load never got to show.
          setSummary(null)
          shown.current = null
        }
        if (tsResult.status === 'rejected') return
        const ts = tsResult.value
        // A new owner scope re-arms the drill seed: the previous scope's pick was cleared
        // during render, and this payload's biggest account is the right default. Ahead of
        // the skip below, so two scopes that happen to answer identically still re-arm.
        if (lastOwnerRef.current !== owner) {
          lastOwnerRef.current = owner
          seededDrillRef.current = false
        }
        // Ahead of the skip for the same reason: the render that adopted the new scope
        // CLEARED the drill, so a scope whose payload happens to equal what is on screen
        // would otherwise return below and leave the card reading "No accounts selected."
        // until a manual pick. The functional form is what keeps a deliberate clear-all
        // cleared — it only fills a selection that is already empty.
        if (!seededDrillRef.current && ts.months.length > 0) {
          seededDrillRef.current = true
          const seed = defaultDrill(ts)
          if (seed.length > 0) {
            setDrill((current) => (current.length > 0 ? current : seed))
          }
        }
        if (sumResult.status === 'rejected') {
          // Charts and table only — and nothing is cached, because half a pair is not a
          // snapshot anything may be painted from later.
          setFromCache(false)
          setData(ts)
          return
        }
        const sum = sumResult.value
        const key = netWorthKey(granularity, owner, viewedMonth)
        const snapshot: NetWorthSnapshot = { ts, summary: sum }
        setSnapshot(key, snapshot)
        // Identical payload: nothing re-renders, the charts stay still (spec §1) — judged
        // against the RENDERED snapshot, never the cache (see `shown`).
        if (shown.current !== null && JSON.stringify(shown.current) === JSON.stringify(snapshot))
          return
        shown.current = snapshot
        setFromCache(false)
        setData(ts)
        setSummary(sum)
      })
      .finally(() => setLoading(false))
  }, [granularity, owner, viewedMonth])

  // The BANNER's retry, and deliberately not `load`: the timeseries on screen answered, and
  // re-fetching it would repaint charts that never failed (its payload is a fresh object, and
  // `shown` is null while the pair is broken, so the identical-payload skip cannot catch it).
  // On success the pair is whole again, so the cache and `shown` are written from the
  // timeseries already in hand.
  const retrySummary = useCallback(() => {
    setLoading(true)
    setSummaryError(null)
    fetchSummary(owner, viewedMonth ?? undefined, granularity)
      .then((sum) => {
        setSummary(sum)
        if (data === null) return // nothing on screen to pair it with
        const snapshot: NetWorthSnapshot = { ts: data, summary: sum }
        setSnapshot(netWorthKey(granularity, owner, viewedMonth), snapshot)
        shown.current = snapshot
      })
      .catch((err: unknown) => setSummaryError(describeError(err, 'the month summary')))
      .finally(() => setLoading(false))
  }, [data, granularity, owner, viewedMonth])

  useEffect(() => {
    load()
  }, [load])

  // …and the ribbon follows the snap. A pick under quarterly is a pick of the quarter that
  // month closes into, so the URL is rewritten to it rather than left highlighting a chip
  // the page is not showing (2026-09-09 audit item 23). Idempotent — a quarter end snaps to
  // itself — and `replace`, like every other scope write (useScope's drill-param convention).
  useEffect(() => {
    if (viewedMonth !== null && viewedMonth !== scope.month) setScope({ month: viewedMonth })
  }, [viewedMonth, scope.month, setScope])

  // Once per visit, and deliberately not part of `load`: setState lives in the promise
  // continuations, never in the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    fetchHousehold()
      .then(setHousehold)
      .catch(() => setHousehold(null))
  }, [])

  // Primary first, then everyone else by id — the same order the server uses for
  // owner_series/owner_totals, so chips and stack read left-to-right the same way. The
  // `?? []` lives INSIDE the memo: a fresh literal in the dep list would re-sort on every
  // render (react-hooks/exhaustive-deps), which is the memo doing nothing.
  const orderedPeople = useMemo(
    () =>
      [...(household?.people ?? [])].sort(
        (a, b) => Number(b.is_primary) - Number(a.is_primary) || a.id - b.id,
      ),
    [household],
  )
  // One person means there is nothing to choose between: no chips, no stack toggle.
  // The field is `ownerScope`, not `scope`: the page's URL scope is already called that,
  // and a destructured `{ scope }` below would shadow it.
  const ownerScopes: { ownerScope: OwnerScope; label: string }[] =
    orderedPeople.length > 1
      ? [
        { ownerScope: null, label: 'All' },
        ...orderedPeople.map((p) => ({ ownerScope: p.id as OwnerScope, label: p.name })),
        { ownerScope: 'joint' as OwnerScope, label: 'Joint' },
      ]
      : []

  // The ribbon prints that month's net worth in its chip label (spec §7) — the figure the
  // page already has, rather than a second round trip per chip.
  // A scope with no accounts has no figure to print: every chip would carry a fabricated
  // "$0.00" in its label and its aria-label (2026-09-09 audit item 11).
  const ribbonFigures = useMemo(
    () =>
      data === null || data.accounts.length === 0
        ? undefined
        : Object.fromEntries(data.months.map((m, i) => [m, formatCurrency(data.net_worth[i])])),
    [data],
  )

  // Resolved target for EChart's animated zoom path — memoized so the wrapper's
  // fingerprint compare runs only when the window can actually have moved. On the as-of dates,
  // like the charts' own dataZoom (2026-09-23 spec §T7): early Jan 1 balances typed in December
  // stay in the old year's YTD.
  const zoomWindow = useMemo(
    () => (data === null ? undefined : resolvedWindow(rangeDates(data), range)),
    [data, range],
  )

  const months = data?.months ?? []
  // The accounts table follows the VIEWED month (a ribbon click writes ?month=), and the
  // latest column when nothing is selected — or when the selection has no column in this
  // scope at all (a quarterly grain, a series that starts later).
  // Under quarterly the client snaps by the CALENDAR and the server by the DATA, so a
  // quarter with no snapshot behind it (a pick in August with no June row) would leave
  // indexOf empty and drop the table back to the latest column while the tiles read March.
  // Same rule as the server instead: the last column at or before the viewed month. `months`
  // is ascending, so the count of columns that qualify IS the index of the last one — this
  // lib target has no findLastIndex.
  const selectedIndex =
    viewedMonth === null
      ? -1
      : granularity === 'quarterly'
        ? months.filter((m) => m <= viewedMonth).length - 1
        : months.indexOf(viewedMonth)
  // Nothing picked (or a pick with no column here): the CURRENT snapshot's column — the server's
  // answer, never a rule of this page's own (2026-09-23 spec §0.4(b), §K2, §T7): the scope row's
  // coverage names it, and before that lands the summary does when no month is asked for (its
  // default IS the current snapshot). So balances filed for December by mistake are never the
  // default beside tiles that read August; a book holding only such filings has no current
  // snapshot and shows its last column.
  const fromCoverage = currentSnapshotMonth(coverage)
  const currentIndex = currentColumn(
    months,
    fromCoverage !== undefined ? fromCoverage : viewedMonth === null && summary !== null ? summary.month : undefined,
  )
  const viewedIndex =
    selectedIndex >= 0 ? selectedIndex : currentIndex >= 0 ? currentIndex : months.length - 1
  // The month the page shows with nothing picked: the ribbon's Edit target and what "Back to
  // latest balances" returns to (§T8).
  // undefined until the timeseries lands (the scope row stands in its newest covered month); null
  // when the book has no current snapshot at all.
  const defaultMonth = data === null ? undefined : currentIndex >= 0 ? months[currentIndex] : null
  const editMonth = viewedMonth ?? defaultMonth
  // The viewed snapshot and the one before it, by the dates their balances describe (§T7).
  const viewed = data !== null && months[viewedIndex] !== undefined ? snapshotAt(data, viewedIndex) : null
  const before = data !== null && viewedIndex >= 1 ? snapshotAt(data, viewedIndex - 1) : null
  // …so the card heading names the day it shows — "as of Aug 1", "as of Sep 22 · provisional"
  // (2026-09-13 polish §14, C2; 2026-09-23 spec §T7) — never "latest" over a dated table.
  const viewedLabel =
    viewed !== null ? asOfPhrase(viewed) : `latest ${granularity === 'quarterly' ? 'quarter' : 'month'}`
  // The % column keeps its values; its header names what they compare with (§T7).
  const changeHeader = before === null ? 'Change' : `Change since ${formatAsOf(before)}`
  // …and as a column head: "since Jul 1" keeps together, so a narrow numeric column wraps it under
  // "Change" rather than splitting the date (2026-12-16 secondary tabs spec §2: numeric headers wrap).
  const changeHead = before === null ? changeHeader : <>Change <span className="networth-keep">since {formatAsOf(before)}</span></>
  // What moved names the change by what it covers (§T7): "July: Jul 1 → Aug 1" between two final
  // 1sts, "since Sep 1 · 21 days (provisional)" into early balances, "since Mar 1" by quarter.
  const movedPhrase =
    viewed === null || before === null
      ? null
      : changePhrase(before, viewed, { period: granularity === 'quarterly' ? 'quarter' : 'month' })
  const movedTitle =
    movedPhrase === null
      ? 'What moved'
      : `What moved — ${movedPhrase}${viewed?.provisional ? ' (provisional)' : ''}`
  // The two snapshots the movers card compares are whatever the grain on screen draws, so
  // its aria sentence and its empty state have to say which (2026-09-09 audit item 23).
  const priorNoun = granularity === 'quarterly' ? 'quarter' : 'month'

  const stackedOption = useMemo(
    () =>
      data === null
        ? null
        : netWorthStackOption({
          ts: data,
          mode: stackBy,
          people: orderedPeople,
          marriageDate: household?.marriage_date ?? null,
          range,
          selected: stackedLegend,
        }),
    [data, stackBy, orderedPeople, household, range, stackedLegend],
  )
  const groupLink = useChartLink<string>(stackedOption)
  const groups = stackBy === 'owner' ? [] : GROUP_ORDER.filter(group =>
    group !== 'liability' || (stackBy === 'group' && data && liabilitiesMaterial(data)),
  )
  function groupMark(name: string) {
    const index = groups.findIndex(group => GROUP_LABELS[group] === name)
    return index === -1 || stackedLegend[name] === false ? undefined : { seriesIndex: index }
  }
  function previewGroup(name: string) {
    const mark = groupMark(name)
    return mark && groupLink.row(name, mark)
  }
  const drillOption = useMemo(
    () => (data === null ? null : netWorthDrillOption({ ts: data, drill, range, selected: drillLegend })),
    [data, drill, range, drillLegend],
  )
  const accountLink = useChartLink<number>(drillOption)
  // The viewed month against the one before it — null on the first snapshot, where there is
  // nothing to compare WITH, and on a month where nothing moved.
  const movers = useMemo(() => (data === null ? [] : netWorthMovers(data, viewedIndex, moversBy)), [data, viewedIndex, moversBy])
  const moversOption = useMemo(() => (data === null ? null : netWorthMoversOption(data, viewedIndex, moversBy, stackHeight - STACK_HEIGHT)), [data, viewedIndex, moversBy, stackHeight])
  const moversLede = useMemo(() => (data === null ? null : netWorthMoversLede(data, viewedIndex)), [data, viewedIndex])

  const updateDrill = (ids: number[]) => {
    const slots = new Set(drill.filter(d => ids.includes(d.accountId)).map(d => d.slot))
    setDrill(ids.map(accountId => {
      const existing = drill.find(d => d.accountId === accountId)
      if (existing) return existing
      const slot = PALETTE.findIndex((_, i) => !slots.has(i))
      slots.add(slot)
      return { accountId, slot }
    }))
  }
  const picks = drill.map(d => d.accountId)
  const toggleDrill = (id: number) => {
    if (picks.includes(id)) updateDrill(picks.filter(v => v !== id))
    else if (picks.length < MAX_DRILL) updateDrill([...picks, id])
    else setReplacement(id)
  }
  // The search lives in the accounts card's toolbar now (2026-12-16 secondary tabs spec §2), beside
  // this button: "View comparison ↑" goes back up to the chart and its read-out instead — Spending's
  // reveal (ChartCard's handle: the card's heading takes the caret, the card scrolls into view). Only
  // the narrow layout shows the button; wide, the chart never leaves the screen.
  const drillCard = useRef<ChartCardHandle>(null)
  const viewComparison = () => drillCard.current?.reveal()

  // Quarterly, a month is picked, and the server answered empty: nothing had closed by then.
  // Read off the SUMMARY, never guessed from the months on screen — the server owns which
  // quarters exist, and a failed summary (null) leaves the banner to do the talking.
  const noClosedQuarter =
    granularity === 'quarterly' &&
    viewedMonth !== null &&
    summary !== null &&
    summary.month === null

  // D5's per-owner split of the viewed snapshot, now the lede of the By-group card (2026-09-13
  // polish §10, W4): it explains that chart, and Accounts already answers ownership row by row.
  // Ordered BY the chips (primary, others, Joint) so the two can never disagree; an owner with no
  // owner_totals row is SKIPPED, never a fabricated $0.00. Under a person scope the server narrows
  // owner_totals to that person + Joint, and the lede honestly narrows with it.
  const ownerLede =
    ownerScopes.length > 0 && summary !== null && summary.month && summary.owner_totals.length > 0
      ? ownerScopes
        .filter(({ ownerScope }) => ownerScope !== null)
        .flatMap(({ ownerScope, label }) => {
          const entry = summary.owner_totals.find((total) =>
            ownerScope === 'joint' ? total.person_id === null : total.person_id === ownerScope,
          )
          return entry === undefined ? [] : [{ ownerScope, label, total: entry.total }]
        })
      : []

  // The hero's words (2026-09-23 spec §T1, §T7) and the group tiles' "since Jul 1" — from the
  // summary's own dates; an older payload without them reads "vs prior", as it always did.
  const headline = summary === null ? null : netWorthHeadline(summary, flowsDue)
  const groupSince = summary?.previous ? `since ${formatAsOf(summary.previous)}` : 'vs prior'
  // The tiles' year (TileTrend): the timeseries up to the summary's own snapshot, in this scope and
  // grain, so each line ends at the figure above it. Group totals stay signed — more debt draws lower.
  const tileIndex = data === null || !summary?.month ? -1 : data.months.indexOf(summary.month)
  const tileTrend = (values: readonly (string | null)[] | undefined) =>
    data === null || values === undefined || tileIndex < 0 ? undefined : balanceTrend(data.months, values, tileIndex)

  // A scope that owns nothing (2026-09-09 audit item 11). Judged on the TIMESERIES, which
  // lists the accounts in scope, never on the summary's totals — those are zeros either way,
  // and zeros are exactly what this page must stop drawing.
  const emptyScope = data !== null && data.accounts.length === 0
  // Whose emptiness it is, in the words the chips above use. The household payload is
  // fetched on its own and may not have landed (or may have failed), hence the fallback.
  const scopeName =
    owner === null
      ? 'this household'
      : owner === 'joint'
        ? 'Joint'
        : (orderedPeople.find((person) => person.id === owner)?.name ?? 'this person')

  // Components sit under their parent aggregate (table indent + chip adjacency),
  // not at their raw sheet-column sort position.
  const balances = new Map(data?.series.map(s => [s.account_id, s.values]))
  const ownerOf = (a: AccountOut) => a.person_id == null ? 'Joint' :
    orderedPeople.find(p => p.id === a.person_id)?.name ?? `Owner ${a.person_id}`
  const accountName = (a: AccountOut) => {
    const duplicates = data?.accounts.filter(other => other.name === a.name) ?? []
    if (duplicates.length < 2) return a.name
    const extra = [ownerOf(a), GROUP_LABELS[a.group]]
    if (duplicates.some(d => d.id !== a.id && d.person_id === a.person_id && d.group === a.group)) extra.push(a.slug)
    return [a.name, ...extra].join(' · ')
  }
  const groupFor = (a: AccountOut) => grouping === 'owner' ? ownerOf(a) : grouping === 'group' ? GROUP_LABELS[a.group] : ''
  const keyOf = (a: AccountOut) => {
    const values = balances.get(a.id) ?? []
    return order.startsWith('change') ? movement(values, viewedIndex) : values[viewedIndex] == null ? null : Number(values[viewedIndex])
  }
  const orderedAccounts = nestComponents([...(data?.accounts ?? [])].sort((a, b) => {
    const group = groupFor(a).localeCompare(groupFor(b))
    if (group || order === 'default') return group
    const x = keyOf(a), y = keyOf(b)
    return x === null || y === null ? Number(x === null) - Number(y === null) : order.endsWith('asc') ? x - y : y - x
  }))
  // One account's figures at the viewed column — the table's row and the read-out's both print these.
  const figuresOf = (account: AccountOut) => {
    const values = balances.get(account.id) ?? []
    const curr = viewedIndex >= 0 ? values[viewedIndex] : null
    const prev = viewedIndex >= 1 ? values[viewedIndex - 1] : null
    return { values, balance: formatCurrency(curr), change: signed(movement(values, viewedIndex)), pct: pctChange(curr, prev) }
  }
  const readoutRows: ReadoutRow[] = drill.flatMap((d) => {
    const account = data?.accounts.find((a) => a.id === d.accountId)
    if (account === undefined) return []
    const { balance, change, pct } = figuresOf(account)
    return [{ id: account.id, name: accountName(account), color: `var(--chart-${d.slot + 1})`, balance, change, pct: <PctCell pct={pct} /> }]
  })
  const accountOptions = orderedAccounts.map(a => {
    const pick = drill.find(d => d.accountId === a.id)
    return { id: a.id, name: accountName(a), search: `${ownerOf(a)} ${GROUP_LABELS[a.group]}`,
      color: pick && `var(--chart-${pick.slot + 1})` }
  })

  // The stack's own month adapter. A provisional month's note is its tooltip head's, in every mode
  // (2026-12-09 dialog surfaces, review minor 3).
  const inspectMonth = (index: number | undefined): ChartSelection | null => {
    const month = index === undefined ? undefined : months[index]
    if (month === undefined || index === undefined || data === null) return null
    const provisional = provisionalHead(data)(index)
    return {
      kind: 'period', id: `net-worth:${owner ?? 'all'}:${month}`, period: month, label: formatMonth(month), scope: owner,
      values: [{ label: 'Net worth', value: data.net_worth[index] ?? null, unit: 'USD' }, { label: 'Change from prior snapshot', value: data.mom_pct[index] ?? null, unit: 'ratio' }],
      source: { href: `/net-worth?section=accounts&month=${month.slice(0, 7)}&owner=${owner ?? 'all'}`, label: 'Open this snapshot’s accounts' },
      context: { granularity },
      ...(provisional === null ? {} : { explain: { notes: [provisional] } }),
    }
  }


  return (
    <div className="page networth-page refined-page">
      <PageFrame
        title="Net worth"
        sections={
          <LocalSectionNav
            state={views}
            label="Net worth views"
            trailing={
              <Segmented
                variant="toggle"
                size="sm"
                ariaLabel="Granularity"
                options={[
                  { value: 'monthly', label: 'Monthly' },
                  { value: 'quarterly', label: 'Quarterly' },
                ]}
                value={granularity}
                onChange={(g) => {
                  // A press on the ACTIVE chip is a no-op, not a refetch: setGranularity
                  // would bail out and leave the dim raised with nothing coming to lower it.
                  if (g === granularity) return
                  setLoading(true)
                  setError(null)
                  setSummaryError(null)
                  // Same handler-side seed as the owner adoption above: a warm grain paints
                  // instantly, and the rendered-state guard in load() stays truthful. The
                  // ref write is fine HERE — an event handler, never a render.
                  // The TARGET grain's key, so the month is snapped the way that
                  // grain will read it — a quarterly peek must not look up a monthly one.
                  const peeked = getSnapshot<NetWorthSnapshot>(
                    netWorthKey(
                      g,
                      owner,
                      g === 'quarterly' ? quarterEndOnOrBefore(scope.month) : scope.month,
                    ),
                  )
                  if (peeked !== undefined) {
                    shown.current = peeked
                    setFromCache(true)
                    setData(peeked.ts)
                    setSummary(peeked.summary)
                  }
                  setGranularity(g)
                }}
              />
            }
          />
        }
        actions={
          <Link className="button button-primary" to={editMonth ? `/update?month=${editMonth}&step=balances` : '/update'}>
            <PencilLine size={15} aria-hidden="true" /> {editMonth ? `Enter ${formatMonth(editMonth)} balances` : 'Enter month'}
          </Link>
        }
        scopeRow={
          <ScopeBar
            owner
            range
            month={{
              mode: 'view',
              viewedMonth,
              figures: ribbonFigures,
              // The balances step: this page is about the balances (2026-09-23 spec §T8).
              editHref: (m) => `/update?month=${m}&step=balances`,
              // With nothing picked the page shows the current snapshot — what Edit opens and
              // "Back to latest balances" returns to.
              defaultMonth,
              backLabel: 'Back to latest balances',
            }}
            onCoverage={onCoverage}
          />
        }
        resource={{
          status: data === null ? (error !== null ? 'error' : 'loading') : 'ready',
          error,
          busy: loading,
          fromCache,
          retry: () => {
            setLoading(true)
            setError(null)
            setSummaryError(null)
            load()
          },
        }}
        skeleton={views.section === 'accounts' ? {
          cards: [
            // The drill card (2026-12-16 secondary tabs spec §2): frame 40 + header margin 12 + the tools
            // row its eyebrow sits in 34 + the plot 280, the lede 25, the read-out 146 = 537 (538 measured
            // stacked at 1280). Wide, NetWorthPage.css stands both ghosts at the accounts card's height.
            { span: 12, height: ghostCardBody(chartCardBox(280, { inlineTools: true }) + LEDE_ROW + COMPARE_READOUT) },
            { span: 12, height: 280 },
          ],
        } : {
          tiles: { count: 4, hero: true, steady: true, className: 'metric-strip' },
          cards: [
            { span: 12, height: ghostCardBody(chartCardBox(stackHeight, { controls: true, readout: true }) + LEDE_ROW) },
            { span: 12, height: ghostCardBody(chartCardBox(255, { controls: true })) },
          ],
        }}
      >
        {/* The secondary feed's own alert (2026-09-09 audit item 10). Above the charts it
            failed beside, because the tiles it feeds are what is missing from up here. */}
        <FeedBanner error={summaryError} retry={retrySummary} retryLabel="Retry the month summary" />
        {/* The pick is older than every quarter end in the book, so the server's as-of answer
            is empty and there are no tiles to show. Saying so beats a page that just drops
            them (2026-09-09 audit item 23). */}
        {noClosedQuarter && (
          <p className="drill-hint" role="status">
            No quarter has closed by {formatMonth(viewedMonth)} yet.
          </p>
        )}
        {/* A scope that owns nothing has no honest chart to draw: the summary answers zeros,
            the series is flat, and ECharts picks a 0..1 axis over it (2026-09-09 audit item
            11). One sentence and the verb that fixes it, in place of tiles, charts and table. */}
        {missingDrill && owner !== null && <p role="status">This account is unavailable for the selected owner.{' '}
          <Link to={`/net-worth?section=accounts&owner=all&drill=${encodeURIComponent(missingDrill)}${viewedMonth ? '&month=' + viewedMonth.slice(0, 7) : ''}`}>Try all owners</Link>
        </p>}
        {emptyScope ? (
          <div className="card-grid">
            <div className="card span-12">
              <p className="drill-hint">
                No accounts for {scopeName} yet — add one in{' '}
                <Link to="/settings#accounts">Settings → Accounts</Link>
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Tiles belong to a view's summary (2026-09-13 polish §12): Overview only — the
                Accounts table carries its own month column. Steady (2026-09-25 polish spec §4.3):
                the badge line and one delta line are reserved, so the row keeps one height across
                every month the ribbon offers (88 → 145px before). */}
            {views.section === 'overview' && summary && summary.month && (
              <div className="kpi-row kpi-row-steady metric-strip">
                <StatTile
                  hero
                  // The figure Overview's net-worth tile carries here (shell/figureTravel).
                  travel="net-worth"
                  // Named by the day its balances describe, the change by what it covers, and a
                  // Provisional badge on balances typed before their date — the Overview's words
                  // exactly (2026-09-23 spec §T1, §T7).
                  label={headline?.label ?? 'Net worth'}
                  badge={headline?.badge}
                  value={formatCurrency(summary.net_worth)}
                  evidence={metricReceipt({ id: 'net_worth', label: 'Net worth', value: summary.net_worth,
                    definition: `Sum of non-component account balances, including signed liabilities, at this recorded snapshot.${recordedSentence(summary)} Changes compare recorded balances and do not isolate investment return.`,
                    scope: owner ?? 'Household', as_of: receiptAsOf(summary),
                    ...(summary.provisional ? { completeness: 'provisional' as const } : {}),
                    source_link: `/net-worth?section=accounts&month=${summary.month}${owner === null ? '' : `&owner=${owner}`}`,
                    components: summary.groups.map(group => ({ label: GROUP_LABELS[group.group], value: group.total, unit: 'USD' })) })}
                  // Fresh paints only (spec §8); a decimal-string amount, so Number() for the ease.
                  countUp={
                    !fromCache && summary.net_worth !== null
                      ? { value: Number(summary.net_worth), format: formatCurrency }
                      : undefined
                  }
                  delta={headline?.delta}
                  // Shared rule (src/utils/tone.ts): a flat month is NEUTRAL. This tile used to
                  // fold zero into positive; ratified Plan 6 Task 8 review — a green "▲ $0.00"
                  // congratulates the user for standing still.
                  tone={toneOf(summary.mom_delta)}
                  trend={tileTrend(data?.net_worth)}
                  hint="Assets minus liabilities for this snapshot; liabilities are entered as negatives."
                />
                {(['taxable', 'pre_tax', 'liability'] as AccountGroup[]).map((group) => {
                  const entry = summary.groups.find((g) => g.group === group)
                  if (!entry) return null
                  const delta = entry.mom_delta
                  return (
                    <StatTile
                      key={group}
                      preview={previewGroup(GROUP_LABELS[group])}
                      label={GROUP_LABELS[group]}
                      value={formatCurrency(entry.total)}
                      evidence={metricReceipt({ id: `net_worth_${group}`, label: GROUP_LABELS[group], value: entry.total,
                        definition: 'Total of the accounts in this group at the selected monthly snapshot. Derived parent balances include their components once; liabilities remain signed.',
                        scope: owner ?? 'Household', as_of: receiptAsOf(summary),
                        ...(summary.provisional ? { completeness: 'provisional' as const } : {}),
                        source_link: `/net-worth?section=accounts&month=${summary.month}${owner === null ? '' : `&owner=${owner}`}`,
                        components: [{ label: 'Change from preceding snapshot', value: entry.mom_delta, unit: 'USD' }] })}
                      // "since Jul 1": the day the balances it compares with describe (§T7).
                      delta={delta === null ? undefined : `${formatCurrencyWhole(delta)} ${groupSince}`}
                      tone={toneOf(delta)}
                      trend={tileTrend(data?.group_totals[group])}
                      hint={GROUP_TILE_HINT}
                    />
                  )
                })}
              </div>
            )}

            <div className="card-grid">
              <LocalSectionPanel state={views} section="overview" className="span-12 card-grid networth-overview">
                <ChartCard
                  title={stackBy === 'owner' ? 'By owner over time' : stackBy === 'share' ? 'Share of assets over time' : 'By group over time'}
                  inlineTools
                  scrollLegend
                  hint={
                    stackBy === 'share'
                      ? 'Each asset group as a share of that month’s assets — composition, not size.'
                      : 'Asset groups stacked to their combined total, with liabilities and net worth as their own lines. Diamonds mark months with a saved note. Liabilities under 1% of assets stay in the tooltip but are not drawn.'
                  }
                  ariaLabel={
                    stackBy === 'owner'
                      ? 'Stacked area chart of net worth by owner over time'
                      : stackBy === 'share'
                        ? 'Stacked area chart of each asset group as a share of assets per month'
                        : 'Stacked area chart of asset groups over time with liabilities and net worth as lines'
                  }
                  option={stackedOption}
                  // Group ↔ owner share the axes and the net-worth line, which hold still while the
                  // bands change; share % changes the scale, and the whole plot dissolves.
                  view={stackBy}
                  instanceRef={groupLink.instanceRef}
                  onHover={({ seriesName }) => groupLink.fromChart(stackBy === 'owner' ? undefined : seriesName)}
                  onHoverEnd={groupLink.clearChart}
                  empty="No snapshots yet — enter your first month to start the chart."
                  exportName="net-worth"
                  selectionAdapter={({ dataIndex, event }) => {
                    if (dataIndex !== undefined) return inspectMonth(dataIndex)
                    // A filled area carries a series, but no point. Use the live
                    // category axis so a zoomed window still opens the right month.
                    if (event?.offsetX === undefined) return null
                    const column = groupLink.instanceRef.current?.convertFromPixel({ xAxisIndex: 0 }, event.offsetX)
                    return typeof column === 'number' ? inspectMonth(Math.round(column)) : null
                  }}
                  rowSelection={(_row, index) => inspectMonth(index)}
                  selectionScopeKey={`${owner ?? 'all'}:${granularity}`}
                  csv={data === null ? undefined : () => netWorthCsv(data)}
                  height={stackHeight}
                  zoomable
                  group="net-worth"
                  onLegendChange={onStackedLegendChange}
                  // The legend row reads the stack; at rest it reads the month the page shows (the
                  // chips' month, or the current snapshot), which is the latest column unless one is picked.
                  readout={{ rest: data !== null && viewedIndex >= 0 && viewedIndex !== months.length - 1 ? viewedIndex : null }}
                  onDataZoom={onZoomWindow}
                  zoomWindow={zoomWindow}
                  lede={
                    ownerLede.length > 0 ? (
                      <span className="networth-owner-lede">
                        {ownerLede.map((entry, index) => (
                          <Fragment key={entry.ownerScope}>
                            {index > 0 && ' · '}
                            <span>{entry.label} <b className="num">{formatCurrency(entry.total)}</b></span>
                          </Fragment>
                        ))}
                      </span>
                    ) : undefined
                  }
                  controls={
                    <>
                      <Segmented
                        variant="toggle"
                        size="sm"
                        ariaLabel="Stack by"
                        // One person means "whose" has nothing to choose between — By owner hides.
                        options={ownerScopes.length > 0 ? STACK_MODES : STACK_MODES.filter((m) => m.value !== 'owner')}
                        value={stackBy}
                        onChange={setStackBy}
                      />

                    </>
                  }
                />

                {data !== null && viewedIndex >= 1 && (
                  <ChartCard
                    title={movedTitle}
                    inlineTools
                    fill
                    hint="How each account group — or account — moved net worth from the prior snapshot to this one, largest first. Decreases extend left from zero and increases extend right. The signed amount is on the right. Groups that did not move are left out."
                    // The aria follows the TOGGLE: a sentence saying "group" over a chart of
                    // accounts is the one reading a screen-reader user cannot check.
                    ariaLabel={`Horizontal bar chart of how each ${moversBy === 'account' ? 'account' : 'account group'} moved net worth from the prior ${priorNoun} to this one`}
                    option={moversOption}
                    // Groups and accounts are different bars: one set dissolves into the other.
                    view={moversBy}
                    onHover={({ dataIndex }) => {
                      const name = dataIndex === undefined ? undefined : movers[dataIndex]?.groupLabel
                      if (name) groupLink.fromChart(name, groupMark(name))
                    }}
                    onHoverEnd={groupLink.clearChart}
                    empty={`Nothing moved between these two ${priorNoun}s.`}
                    exportName="net-worth-movers"
                    selectionUnit={SELECTION_UNITS.netWorthMovers}
                    csv={() => netWorthMoversCsv(data, viewedIndex, moversBy)}
                    height={moversHeight(movers.length)}
                    controls={
                      <Segmented variant="toggle" size="sm" ariaLabel="Break down by" options={MOVERS_MODES} value={moversBy} onChange={setMoversBy} />
                    }
                    lede={
                      moversLede === null || summary === null ? undefined : (
                        <>
                          {`${moversLede.fromLabel} `}<b>{moversLede.fromValue}</b>{` → ${moversLede.toLabel} `}
                          <b>{moversLede.toValue}</b>{' · '}
                          <span className={`stat-delta-${moversLede.tone}`}>{moversLede.delta}</span>
                          {moversLede.pct !== null && (
                            <>{' · '}<span className={`stat-delta-${moversLede.tone}`}>{moversLede.pct}</span></>
                          )}
                        </>
                      )
                    }
                  />
                )}


              </LocalSectionPanel>
              <LocalSectionPanel state={views} section="accounts" className="span-12 card-grid networth-accounts-tab">
                <ChartCard
                  ref={drillCard}
                  title="Account drill-down"
                  // Wide, the row stretches this card to the accounts card's height and the plot takes
                  // what the read-out leaves (NetWorthPage.css, spec §2); stacked, nothing stretches it
                  // and the plot stands at its 280px floor.
                  fill
                  inlineTools
                  scrollLegend
                  hint="Search or select a row to compare balances. Each color stays with its account."
                  lede={`${viewedLabel} · ${changeHeader}`}
                  ariaLabel="Line chart of the selected accounts’ balances over time"
                  option={drillOption}
                  instanceRef={accountLink.instanceRef}
                  onHover={({ seriesIndex }) => accountLink.fromChart(seriesIndex === undefined ? undefined : drill[seriesIndex]?.accountId)}
                  onHoverEnd={accountLink.clearChart}
                  empty="No accounts selected."
                  exportName="net-worth-accounts"
                  independentLines
                  selectionUnit={SELECTION_UNITS.netWorthDrill}
                  csv={data === null ? undefined : () => netWorthDrillCsv(data, drill)}
                  height={280}
                  zoomable
                  group="net-worth"
                  onLegendChange={onDrillLegendChange}
                  onDataZoom={onZoomWindow}
                  zoomWindow={zoomWindow}
                  // The selection, read out under the chart (2026-12-16 secondary tabs spec §2): the
                  // table's own figures, a Remove per account, and the line a row's hover lights.
                  footer={
                    <ComparisonReadout
                      rows={readoutRows}
                      limit={MAX_DRILL}
                      changeHeader={changeHead}
                      onRemove={(id) => updateDrill(picks.filter((v) => v !== id))}
                      onClear={() => updateDrill([])}
                      rowLink={(id) => accountLink.row(id, { seriesIndex: picks.indexOf(id) })}
                    />
                  }
                />

                <div className="card span-12 networth-accounts">
                  <h2 className="eyebrow">
                    Accounts — {viewedLabel}
                    <InfoHint text="Each account's balance on the date named above and its change since the snapshot before it. Component accounts live inside a parent aggregate and are excluded from totals." />
                  </h2>
                  {/* The picker's toolbar: search · order · grouping (spec §2). The finder and the replace
                      dialog only — the selection reads out under the chart. */}
                  <div className="account-tools">
                    <ComparisonPicker noun="account" options={accountOptions} selected={picks} chips={false}
                      limit={MAX_DRILL} onChange={updateDrill} replacement={replacement} onCancel={() => setReplacement(null)} />
                    <select className="field-input" aria-label="Order accounts" value={order} onChange={e => setOrder(e.target.value)}>
                      <option value="default">Account order</option>
                      <option value="balance-desc">Highest balance</option><option value="balance-asc">Lowest balance</option>
                      <option value="change-desc">Largest increase</option><option value="change-asc">Largest decrease</option>
                    </select>
                    <select className="field-input" aria-label="Group accounts" value={grouping} onChange={e => setGrouping(e.target.value)}>
                      <option value="none">No grouping</option><option value="owner">By owner</option><option value="group">By group</option>
                    </select>
                    <button type="button" className="button networth-jump" onClick={viewComparison}>View comparison ↑</button>
                  </div>
                  <TableScroll label="Accounts table">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th className="col-identity">Account</th>
                        <th className="num">Balance</th>
                        <th className="num">Change ($)</th>
                        <th className="num">{changeHead}</th>
                        <th>Group</th><th>Last 12 {granularity === 'monthly' ? 'months' : 'quarters'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orderedAccounts.map((account, index) => {
                        const group = groupFor(account)
                        const header = grouping !== 'none' && (!account.is_component || !orderedAccounts.some(a => a.id === account.parent_account_id))
                          && (index === 0 || groupFor(orderedAccounts[index - 1]) !== group)
                        const { values, balance, change, pct } = figuresOf(account)
                        const active = drill.find((d) => d.accountId === account.id)
                        return (
                          <Fragment key={account.id}>
                          {header && <tr><th className="account-band" colSpan={6}>{group}</th></tr>}
                          <tr
                            className={account.is_component ? 'component-row row-click' : 'row-click'}
                            onClick={() => toggleDrill(account.id)}
                            data-selected={active !== undefined || undefined}
                            {...(active && accountLink.row(account.id, { seriesIndex: drill.indexOf(active) }))}
                          >
                            <td className="col-identity">
                              <button
                                type="button"
                                className="row-toggle"
                                aria-label={accountName(account)}
                                aria-pressed={active !== undefined}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  toggleDrill(account.id)
                                }}
                              >
                                {active && <DrillSwatch slot={active.slot} />}
                                {active && <span aria-hidden="true">✓ </span>}{accountName(account)}
                              </button>
                              {account.is_component && <span className="badge">component</span>}
                              {!account.is_active && <span className="badge">inactive</span>}
                            </td>
                            <td className="num" data-caption="Balance">{balance}</td>
                            <td className="num" data-caption="Change">{change}</td>
                            <td className="num"><PctCell pct={pct} /></td>
                            <td>{GROUP_LABELS[account.group]}</td>
                            <td className="account-trend" data-caption={granularity === 'monthly' ? '12 months' : '12 quarters'} style={{ color: active && `var(--chart-${active.slot + 1})` }}>
                              <BalanceTrend values={values.slice(Math.max(0, viewedIndex - 11), viewedIndex + 1)} />
                            </td>
                          </tr></Fragment>
                        )
                      })}
                    </tbody>
                    {data && months.length > 0 && (
                      <tfoot>
                        <tr>
                          <td className="col-identity" style={{ fontWeight: 600 }}>Net worth</td>
                          <td className="num" data-caption="Balance" style={{ fontWeight: 600 }}>
                            {formatCurrency(data.net_worth[viewedIndex])}
                          </td>
                          <td className="num" data-caption="Change">{signed(movement(data.net_worth, viewedIndex))}</td>
                          <td className="num">{formatPct(data.mom_pct[viewedIndex])}</td><td colSpan={2} />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                  </TableScroll>
                  {orderedAccounts.length > 8 && <button type="button" className="button networth-jump" onClick={viewComparison}>View comparison ↑</button>}
                  <p className="drill-hint" style={{ marginTop: '0.5rem' }}>
                    Component accounts are tracked inside an aggregate account and are excluded
                    from group totals and net worth.
                  </p>
                </div>

              </LocalSectionPanel></div>
          </>
        )}

      </PageFrame>
    </div>
  )
}
