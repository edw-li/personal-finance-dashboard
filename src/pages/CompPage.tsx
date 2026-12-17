import { useEffect, useMemo, useRef, useState } from 'react'
import { describeLoadFailures, errorDetail } from '../api/client'
import { fetchEvents, fetchVestingSchedule } from '../api/comp'
import { getSnapshot, setSnapshot } from '../api/snapshotCache'
import ChartCard from '../components/ChartCard'
import { entityCssVar } from '../charts/entities'
import { formatCurrencyWhole, formatDate, formatShares } from '../utils/format'
import { dayName } from '../utils/timeWords'
import { sortReviews } from '../components/comp/reviewFormat'
import { SELECTION_UNITS } from '../charts/selectionUnits'
import CompReviewsPanel from '../components/comp/CompReviewsPanel'
import RsuGrantsPanel from '../components/comp/RsuGrantsPanel'
import VestExceptionsPanel from '../components/comp/VestExceptionsPanel'
import VestingSchedulePanel, { VestingTiles } from '../components/comp/VestingSchedulePanel'
import {
  TC_CHART_LABEL,
  TC_COLORS,
  tcTrajectoryCsv,
  tcTrajectoryOption,
} from '../components/comp/compChartOptions'
import Feed, { FeedBanner } from '../components/shell/Feed'
import { LocalSectionNav, LocalSectionPanel, useLocalSections } from '../components/shell/LocalSections'
import PageFrame from '../components/shell/PageFrame'
import { useRoomyHeight } from '../components/useRoomyHeight'
import { FEED_SKELETON } from '../components/skeletonMetrics'
import type { CompEventOut, VestingScheduleOut } from '../types/api'
import '../components/panels.css'
import '../theme/refined.css'
import './CompPage.css'

// ── Page ────────────────────────────────────────────────────────────────────────────────

const PAGE_SECTIONS = [{"id":"summary","label":"Summary"},{"id":"vesting","label":"Vesting"},{"id":"manage","label":"Manage"}] as const

function ReviewAndVests({ events, schedule, openVesting }: {
  events: CompEventOut[] | null
  schedule: VestingScheduleOut | null
  openVesting: () => void
}) {
  const review = events && sortReviews(events).at(-1)
  const days = schedule?.vest_days.filter(day => !day.is_past).slice(0, 3) ?? []
  if (!review && !days.length) return null
  return (
    <aside className="card comp-highlights" aria-label="Review and vesting highlights">
      {review && (
        <section>
          <h2 className="eyebrow">Latest review</h2>
          <p className="drill-hint">{review.label} · {review.base_effective_date ? formatDate(review.base_effective_date) : review.focal_year}</p>
          <dl>
            <div>
              <dt><span aria-hidden="true" className="metric-key" style={{ background: entityCssVar(TC_COLORS[0]) }} />Base salary</dt>
              <dd>{formatCurrencyWhole(review.new_base ?? review.current_base)}</dd>
            </div>
            <div>
              <dt><span aria-hidden="true" className="metric-key" style={{ background: entityCssVar(TC_COLORS[1]) }} />Unvested equity</dt>
              <dd>{formatCurrencyWhole(review.unvested_equity)}</dd>
            </div>
            <div className="comp-total"><dt>Total comp</dt><dd>{formatCurrencyWhole(review.tc_after)}</dd></div>
          </dl>
        </section>
      )}
      {days.length > 0 && (
        <section>
          <h2 className="eyebrow">Upcoming vests</h2>
          <dl>
            {days.map(day => (
              <div key={day.vest_date}>
                <dt>{formatDate(day.vest_date)} · {formatShares(day.shares)} sh</dt>
                <dd>{day.value_is_estimate && day.value !== null && 'Est. '}{formatCurrencyWhole(day.value)}</dd>
              </div>
            ))}
          </dl>
          <button className="button" type="button" onClick={openVesting}>View vesting schedule</button>
        </section>
      )}
    </aside>
  )
}

// The total-comp chart is this page's first chart row: 320px, and taller on a window with room to
// spare (useRoomyHeight). The reserve is what the rest of the Summary section needs around that plot:
// header, tabs, the vesting tiles and the card's own rows, with the page's bottom margin. The review
// card beside it is in the same grid row, so it grows with the chart.
const TC_HEIGHT = 320
const TC_RESERVE = 380

export default function CompPage() {
  const tcHeight = useRoomyHeight(TC_HEIGHT, TC_RESERVE)
  const views = useLocalSections(PAGE_SECTIONS, 'summary', { resolveLegacy: ({ searchParams, hash }) => searchParams.has('grant') || hash.includes('vesting') ? 'vesting' : hash.includes('focal') || hash.includes('grant') ? 'manage' : null })
  const cachedEvents = getSnapshot<CompEventOut[]>('comp:events')
  const [events, setEvents] = useState<CompEventOut[] | null>(cachedEvents ?? null)
  // Both *Error slots hold an `errorDetail` DETAIL, not a sentence: the page composes one
  // banner from them below (2026-09-05 motion spec §9). Named for its feed, too — with two
  // of them a bare `error` no longer says which.
  const [eventsError, setEventsError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  // false once a revalidation actually CHANGES the data — the chart may animate again.
  const [fromCache, setFromCache] = useState(cachedEvents !== undefined)
  // Two writes in a row are two feeds in flight; only the newest may land or complain
  // (the seqRef recipe — NetWorthPage/PortfolioPage).
  const seqRef = useRef(0)

  // The SECOND, independent feed (EsppPage's multi-section pattern): grants and their computed
  // schedule are a different entity from the comp reviews, so a 503 on one must not blank the
  // other. Its own sequence guard, its own banner, its own busy flag.
  const [schedule, setSchedule] = useState<VestingScheduleOut | null>(
    () => getSnapshot<VestingScheduleOut>('comp:schedule') ?? null,
  )
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  const [scheduleBusy, setScheduleBusy] = useState(true)
  const scheduleSeq = useRef(0)

  // Promise callbacks only — no setState in an effect's synchronous body (react-hooks 7).
  // The mount fetch is covered by the initial busy value; the handlers below flip it.
  const load = () => {
    const seq = ++seqRef.current
    return fetchEvents()
      .then((data) => {
        if (seq !== seqRef.current) return
        const previous = getSnapshot<CompEventOut[]>('comp:events')
        setSnapshot('comp:events', data)
        setEventsError(null)
        // Identical payload: nothing re-renders, the chart stays still (spec §1).
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data)) return
        setFromCache(false)
        setEvents(data)
      })
      .catch((err: unknown) => {
        if (seq !== seqRef.current) return
        // The previous payload is KEPT: a failed reload here describes the same events,
        // and dropping them would also destroy a half-typed row in the panel's form
        // (EsppPage's same-entity rule). The banner appends the stale cue only when a
        // table is actually still on screen.
        setEventsError(errorDetail(err))
      })
      .finally(() => {
        if (seq === seqRef.current) setBusy(false)
      })
  }

  const loadSchedule = () => {
    const seq = ++scheduleSeq.current
    return fetchVestingSchedule()
      .then((data) => {
        if (seq !== scheduleSeq.current) return
        const previous = getSnapshot<VestingScheduleOut>('comp:schedule')
        setSnapshot('comp:schedule', data)
        setScheduleError(null)
        if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(data)) return
        setSchedule(data)
      })
      .catch((err: unknown) => {
        if (seq !== scheduleSeq.current) return
        // The previous payload is KEPT, like the events feed: a failed reload describes the
        // same grants, and dropping them would destroy a half-typed row in the grants form.
        setScheduleError(errorDetail(err))
      })
      .finally(() => {
        if (seq === scheduleSeq.current) setScheduleBusy(false)
      })
  }

  useEffect(() => {
    load()
    loadSchedule()
  }, [])

  // "We are fetching" flips live in the handlers that cause a fetch, never in the effect.
  const reload = () => {
    setBusy(true)
    setEventsError(null)
    return load()
  }

  const reloadSchedule = () => {
    setScheduleBusy(true)
    setScheduleError(null)
    return loadSchedule()
  }

  // The two feeds move together on every comp write. A review moves the schedule card even when
  // it moves no grant: the seed chips are built from reviews with focal RSUs and no linked grant,
  // the drift notes compare a review with its grants, and recording a review writes its grants
  // too. A grant moves the reviews table just as surely: a review's equity, annual pay and checks
  // are computed from the grants linked to it.
  const onCompChanged = () => {
    return Promise.all([reload(), reloadSchedule()]).then(() => {})
  }

  // The legend picks the page mirrors back into the option (§9).
  const [tcLegend, setTcLegend] = useState<Record<string, boolean>>({})
  // Memoized: EChart keys its effect on [option] with notMerge, so a fresh object every
  // render would replay the chart on unrelated state flips (AllocationPanel's note).
  const trajectory = useMemo(
    () => (events === null ? null : tcTrajectoryOption(events, { selected: tcLegend })),
    [events, tcLegend],
  )

  // The schedule leads: its tiles are the page's most prominent stale surface (2026-08-31 review).
  const loadBanner = describeLoadFailures([
    { noun: 'the vesting schedule', detail: scheduleError, stale: schedule !== null },
    { noun: 'the comp reviews', detail: eventsError, stale: events !== null },
  ])
  const retryFailedLoads = () => {
    if (scheduleError !== null) reloadSchedule()
    if (eventsError !== null) reload()
  }

  // The Vesting tab's "next Mar 17" (2026-12-16 secondary tabs §5): the schedule's own next vest,
  // spelled by the app's one day label. Nothing while it loads or when no vest is ahead.
  const nextVest = schedule?.tiles.next_vest?.vest_date
  const nextDay = nextVest === undefined ? null : dayName(nextVest)
  const tabBadges = nextDay === null ? undefined : { vesting: { text: `next ${nextDay}`, description: `Next vest ${nextDay}` } }

  return (
    <div className="page comp-page refined-page">
      {/* Nothing is loaded page-wide: the two feeds below own their own lifecycles, so the
          frame is only the title row. */}
      <PageFrame title="Comp" sections={<LocalSectionNav state={views} label="Comp views" badges={tabBadges} />} resource={{ status: 'ready', fromCache }}>
        <FeedBanner error={loadBanner} retry={retryFailedLoads} />
        {/* The headline strip belongs to the views that read the schedule (2026-09-13 polish
            spec §12): on Manage the tiles have no bearing on the two forms, so the strip is not
            drawn there. The tab strip above is sticky, so nothing else moves when it goes. */}
        {views.section !== 'manage' && (
          <Feed
            data={schedule}
            busy={scheduleBusy}
            staleNoun="the schedule"
            // Its own sentence, not the schedule card's: two identical hidden labels would
            // read out one after the other while the one feed behind them loads.
            skeleton={{ height: FEED_SKELETON.compVesting, label: 'Loading vesting totals…' }}
          >
            {(s) => <VestingTiles schedule={s} />}
          </Feed>
        )}
        <LocalSectionPanel state={views} section="summary">

          <div className="comp-summary">
            <ChartCard inlineTools scrollLegend
              title={TC_CHART_LABEL}
              hint="Base salary stacked under the unvested equity value each review statement gives — this app's total-comp proxy: the base each review landed on, under an equity value that already includes that review's new grants. The sheet has no TC column, so the proxy stands in for one; the line is the server's own total."
              ariaLabel="Stacked bar chart of base salary and the stated unvested equity value per comp review, with total comp as a line"
              option={trajectory}
              empty="No comp reviews yet — record one in Manage."
              exportName="total-comp"
              selectionUnit={SELECTION_UNITS.tcTrajectory}
              csv={events === null ? undefined : () => tcTrajectoryCsv(events)}
              height={tcHeight}
              // Dimmed by the SAME flag as the table above it: both are drawn from one payload,
              // and a chart left bright while the table beside it says "may be showing earlier
              // data" would be the one thing the eye is on claiming to be current.
              busy={busy || events === null}
              onLegendChange={(selected) => setTcLegend((current) => ({ ...current, ...selected }))}
              // How the proxy is built is standing copy, in the hint (2026-12-15 calmer chart cards).
              footer={
                events !== null && events.length === 0 ? (
                  // The empty sentence names Manage; this is the door (2026-09-13 polish spec §14).
                  <button type="button" className="button" onClick={() => views.setSection('manage')}>
                    Record a comp review in Manage
                  </button>
                ) : undefined
              }
            />
            <ReviewAndVests events={events} schedule={schedule} openVesting={() => views.setSection('vesting')} />
          </div>
        </LocalSectionPanel>
        <LocalSectionPanel state={views} section="vesting">
          <Feed
            data={schedule}
            busy={scheduleBusy}
            staleNoun="the schedule"
            skeleton={{ height: 280, label: 'Loading the vesting schedule…' }}
          >
            {(s) => (
              <>

                <VestingSchedulePanel schedule={s} goTo={(section) => views.setSection(section)} />
              </>
            )}
          </Feed>
        </LocalSectionPanel>
        <LocalSectionPanel state={views} section="manage">
          <Feed
            data={events}
            busy={busy}
            staleNoun="the table"
            skeleton={{ height: FEED_SKELETON.compEvents, label: 'Loading comp reviews…' }}
          >
            {/* The grants come from the OTHER feed (null until it lands): the reviews table reads
                them for its expansion and its special-grant note, never to draw a row. */}
            {(rows) => (
              <CompReviewsPanel events={rows} grants={schedule?.grants ?? null} onChanged={onCompChanged} />
            )}
          </Feed>
          <Feed
            data={schedule}
            busy={scheduleBusy}
            staleNoun="the schedule"
            skeleton={{ height: FEED_SKELETON.compGrants, label: 'Loading the vesting schedule…' }}
          >
            {(s) => (
              <>
                {/* The reviews come from the OTHER feed (null until it lands): the Review
                    select names them, and a grant saved to one moves its checks. */}
                <RsuGrantsPanel
                  grants={s.grants}
                  seedCandidates={s.seed_candidates}
                  events={events}
                  onChanged={onCompChanged}
                />
              </>
            )}
          </Feed>
          {/* Its own list, its own load — so beside the schedule's feed, not inside it: a schedule
              that failed to load must not take this card down with it. A moved vest day moves
              every grant's tranche on it — and the unvested count a review is checked against —
              so its writes reload both feeds as well. */}
          <VestExceptionsPanel onChanged={onCompChanged} />
        </LocalSectionPanel>
      </PageFrame>
    </div>
  )
}
