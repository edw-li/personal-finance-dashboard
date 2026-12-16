import { useMemo, useState } from 'react'
import { lightFromDark } from '../../charts/recolor'
import Disclosure from '../Disclosure'
import Segmented from '../shell/Segmented'
import { useTheme } from '../shell/ThemeProvider'
import ChartCard from '../ChartCard'
import { SELECTION_UNITS } from '../../charts/selectionUnits'
import StatTile from '../StatTile'
import { useChartDecals } from '../useChartDecals'
import type { VestDayOut, VestingScheduleOut, VestOut } from '../../types/api'
import { formatCurrency, formatCurrencyWhole, formatDate, formatShares } from '../../utils/format'
import { todayIso } from '../../utils/months'
import { vestGrantColor, vestingChartOption, vestingCsv, vestingTotals } from './vestingChartOptions'

/**
 * One vest date's rows: the summary row (the server's `vest_days` grouping, rendered
 * verbatim) and, while expanded, its per-grant tranche rows filtered from the flat feed.
 * The date cell is a real button (the accounts-table `.row-toggle` recipe) so the keyboard
 * reaches the expansion; the whole row stays clickable for the mouse.
 */
function DayRows({
  day,
  isNext,
  expanded,
  selected,
  onToggle,
  tranches,
  latestPrice,
}: {
  day: VestDayOut
  isNext: boolean
  expanded: boolean
  selected: boolean
  onToggle: () => void
  tranches: VestOut[]
  latestPrice: string | null
}) {
  return (
    <>
      <tr
        className={day.is_past ? 'vest-past row-click' : 'row-click'}
        onClick={onToggle}
        aria-current={selected || undefined}
      >
        <td>
          <button
            type="button"
            className="row-toggle"
            aria-expanded={expanded}
            aria-label={`Toggle the ${formatDate(day.vest_date)} tranches`}
            onClick={(e) => {
              e.stopPropagation()
              onToggle()
            }}
          >
            {formatDate(day.vest_date)}
          </button>
          {/* A company vest-date exception moved this day (spec §2.4): it is dated by when it
              really vested, and says which grid day it left — the one a broker statement or an
              older schedule may still show. */}
          {day.moved_from !== null && <span className="sub"> moved from {formatDate(day.moved_from)}</span>}
          {isNext && <span className="badge">next</span>}
        </td>
        <td className="num">{day.tranche_count}</td>
        <td className="num">{formatShares(day.shares)}</td>
        {/* Both money cells are the server's own grouping: a past day's close (every tranche
            on one day priced at the SAME bar, so this is exact), a future day's quote — with
            the est. marker carrying the difference. Null renders as the em dash either way. */}
        <td className="num">
          {formatCurrency(day.fmv)}
          {day.value_is_estimate && <span className="sub"> est.</span>}
        </td>
        <td className="num">
          {formatCurrency(day.value)}
          {day.value_is_estimate && <span className="sub"> est.</span>}
        </td>
      </tr>
      {tranches.map((vest) => (
        <tr
          key={`${vest.grant_id}-${vest.vest_date}`}
          className={vest.is_past ? 'vest-tranche vest-past' : 'vest-tranche'}
        >
          {/* The grant's name sits where the date would repeat — the expansion is the
              breakdown OF the date above it, and repeating the date four times is exactly
              the clutter the grouping retired. */}
          <td className="vest-tranche-label">{vest.label}</td>
          <td className="num" />
          <td className="num">{formatShares(vest.shares)}</td>
          {/* A past tranche's price is the PRIOR trading day's close (spec §2.5 — the employer's
              taxable value), so its title names that day: the figure is never the vest day's
              own. A future one is the quote, which is no one day's close. */}
          <td
            className="num"
            title={vest.is_past && vest.fmv_date !== null ? `${formatDate(vest.fmv_date)} close` : undefined}
          >
            {vest.is_past ? (
              formatCurrency(vest.fmv)
            ) : latestPrice === null ? (
              '—'
            ) : (
              <>
                {formatCurrency(latestPrice)} <span className="sub">est.</span>
              </>
            )}
          </td>
          {/* A past tranche's value is the server's; a future one's estimate lives on the
              day row above, where the server computed it — never multiplied out here. */}
          <td className="num">{vest.is_past ? formatCurrency(vest.value) : '—'}</td>
        </tr>
      ))}
    </>
  )
}

// One wording for one quote: the strip's tile hints and the schedule card's own hint
// describe the same figure, so both read this instead of keeping two copies in sync.
function quoteSourceOf(ticker: string | null): string {
  return ticker === null ? 'the latest employer quote' : `the latest ${ticker} quote`
}

/**
 * The schedule's three headline tiles, hoisted to the page top (2026-08-31 audit: the
 * next-vest figures sat below the fold). Same payload, same figures, rendered once — the
 * panel below keeps the quote line, the calendar and the table.
 */
export function VestingTiles({ schedule }: { schedule: VestingScheduleOut }) {
  const { tiles, ticker } = schedule
  // The no-grants branch lives HERE, beside the panel's own empty state that renders the
  // message (2026-08-31 review round): one owner for one condition, so the page gate and
  // the panel's empty branch can never drift apart.
  if (schedule.grants.length === 0) return null
  const quoteSource = quoteSourceOf(ticker)
  const nextVest = tiles.next_vest
  return (
    <div className="kpi-row metric-strip">
      <StatTile
        label="Next vest"
        // formatDate's own null branch renders the em dash, so a schedule with nothing
        // ahead of it says so rather than showing a blank tile.
        value={formatDate(nextVest?.vest_date)}
        delta={
          nextVest === null
            ? undefined
            : `${formatShares(nextVest.shares)} sh · ${formatCurrencyWhole(nextVest.est_value)}`
        }
        hint={`The next vest date across every grant, all of its tranches summed and valued at ${quoteSource} — the same row the table badges.`}
      />
      <StatTile
        label="Unvested"
        value={`${formatShares(tiles.unvested_shares)} sh`}
        delta={formatCurrencyWhole(tiles.unvested_value)}
        hint={`Every share not yet vested, valued at ${quoteSource}.`}
      />
      <StatTile
        label="Vested this year"
        value={`${formatShares(tiles.vested_this_year_shares)} sh`}
        // No delta at all when nothing this year could be priced: an em dash under a
        // real share count would read as "worth nothing" rather than "not known".
        delta={
          tiles.vested_this_year_income === null
            ? undefined
            : formatCurrencyWhole(tiles.vested_this_year_income)
        }
        hint="This year's vests, each valued at the prior trading day's close — the taxable value. The priced subset only."
      />
    </div>
  )
}

/**
 * The computed half of the Comp page: the vesting calendar and the vest table grouped one row
 * per date (2026-08-21 revision), each date expandable into its per-grant tranches. Its three
 * headline tiles moved to the page-top strip (`VestingTiles`, 2026-08-31 audit) — the card
 * order around this one is untouched. Pure display — it writes nothing and derives nothing,
 * because the whole payload is recomputed server-side on each read against the SERVER's day
 * (the vested split moves on its own between reads, so a figure re-derived here would disagree
 * with the one beside it).
 */
export default function VestingSchedulePanel({
  schedule,
  goTo,
}: {
  schedule: VestingScheduleOut
  /** The page's view switch: the empty state's "add one in Manage" gets a real door
   *  (2026-09-13 polish spec §14). Absent → the sentence alone. */
  goTo?: (section: 'manage') => void
}) {
  // The legend picks the panel mirrors back into the option (§9), and the calendar itself.
  // Memoized: EChart keys its effect on [option] with notMerge, so a fresh object every render
  // would replay the chart on unrelated state flips (AllocationPanel's note).
  const [legend, setLegend] = useState<Record<string, boolean>>({})
  // Appearance › Chart patterns textures every series, so the estimate marker switches
  // from a hatch to a fade with it (and so does the footnote below).
  const patterns = useChartDecals()
  const calendar = useMemo(
    () =>
      vestingChartOption(schedule.vests, schedule.grants, schedule.latest_price, {
        todayIso: todayIso(),
        selected: legend,
        patterns,
      }),
    [schedule, legend, patterns],
  )

  const { ticker, latest_price: latestPrice } = schedule
  // The strip's two figures (F6): what has vested, summed from its own stored closes, and
  // the server's own unvested total — never re-derived here (it is judged against the
  // SERVER's day, so a client copy would disagree with the tile above).
  const totals = vestingTotals(schedule.vests)
  // The heading's hint says what the strip's tiles say — quoteSourceOf is the one wording.
  const quoteSource = quoteSourceOf(ticker)
  // Group only the exact repeated missing-close notice. Keep every server sentence
  // and leave drift, malformed grants and any future warnings out in the open.
  const missing = schedule.warnings.filter(w => /^vest on \d{4}-\d{2}-\d{2} has no stored price — value unknown$/.test(w))
  const grouped = new Set(missing.length > 1 ? missing : [])

  // Rendered in BOTH branches below: a grant too broken to schedule is dropped from `grants`
  // with a warning naming it, so the zero-grant empty state is exactly where a warning is most
  // likely to be the only evidence that the grant exists at all. Drift first — it is
  // informational (a review's statement disagreeing with its grants is a hint, never an
  // error) and the two lists stay apart so they can be toned apart later.
  const warningNotes = (
    <>
      {schedule.drift_warnings.map((warning) => (
        <p className="hint" key={warning}>
          {warning}
        </p>
      ))}
      {grouped.size > 0 && (
        <Disclosure className="vest-missing" summary={`${grouped.size} vest dates have no stored price · Values unknown`}>
          {missing.map(warning => <p className="hint" key={warning}>{warning}</p>)}
        </Disclosure>
      )}
      {schedule.warnings.filter(warning => !grouped.has(warning)).map((warning) => (
        <p className="hint" key={warning}>
          {warning}
        </p>
      ))}
    </>
  )

  return (
    <ChartCard inlineTools scrollLegend
      title="Vesting schedule"
      // The company's grid (spec §2.1) and the employer's taxable value (§2.5), in one sentence.
      // The estimate's mark is named the way the footnote names it: a fade under Chart patterns.
      hint={`Every vest from your grants — the 3rd Wednesday of March, June and September, and the 2nd Wednesday of December. Past vests at the prior trading day's close (the taxable value), future vests at ${quoteSource} (${patterns ? 'faded' : 'hatched'}, marked est.); the dashed rule is today.`}
      ariaLabel="Stacked bar chart of vest value per vest date by grant, future dates at today’s quote"
      option={schedule.grants.length === 0 ? null : calendar}
      empty={
        schedule.grants.length === 0
          ? 'No grants yet — add one in Manage to see the schedule.'
          : 'Nothing priced to draw yet — see the notes below.'
      }
      exportName="vesting-calendar"
      selectionUnit={SELECTION_UNITS.vestingCalendar}
      csv={() => vestingCsv(schedule.vests, schedule.grants, latestPrice)}
      height={260}
      onLegendChange={(selected) => setLegend((current) => ({ ...current, ...selected }))}
      footer={
        <>
          {/* The quote the future half of this card was priced against. The date is rendered,
              not judged: freshness math on an instant flags a Friday bar early on Monday
              (Plan 4's "the UI compares dates only"), and nothing here has a staleness rule. */}
          <div className="vest-quote">
            {ticker === null ? (
              <p className="drill-hint">
                No employer ticker configured — set the espp_ticker setting to value these vests.
              </p>
            ) : latestPrice === null ? (
              <p className="drill-hint">
                {`${ticker} — no live quote; the future half of this card is unvalued.`}
              </p>
            ) : (
              <p className="drill-hint">
                {`${ticker} · ${formatCurrency(latestPrice)} · as of ${formatDate(schedule.quoted_at)}`}
              </p>
            )}
            {schedule.grants.length === 0 && goTo !== undefined && (
              <button type="button" className="button" onClick={() => goTo('manage')}>
                Add a grant in Manage
              </button>
            )}
            {schedule.grants.length > 0 && (
              <p className="drill-hint">
                Vested {formatCurrency(totals.vested)} · Unvested{' '}
                {formatCurrency(schedule.tiles.unvested_value)} (est.)
                {' · '}
                <span>{patterns ? 'Faded' : 'Hatched'} = at today’s quote</span>
              </p>
            )}
          </div>
          {warningNotes}
          {schedule.grants.length > 0 && (
            <>
              <VestingDates schedule={schedule} />
              <Disclosure className="vest-guide" summary="How vest dates are valued">
                <p className="drill-hint">
                  One row per vest date, every grant summed (past days at the prior trading
                  day&apos;s close, future days at today&apos;s quote, marked est.). Click a date to
                  expand its per-grant tranches. Opening another date folds the first.
                </p>
              </Disclosure>
            </>
          )}
        </>
      }
    />
  )
}

type VestFilter = 'upcoming' | 'past' | 'all'

function VestingDates({ schedule }: { schedule: VestingScheduleOut }) {
  const { resolved } = useTheme()
  const [view, setView] = useState<VestFilter>('upcoming')
  const [selection, setSelection] = useState<{ date: string; expanded: boolean } | null>(null)
  const upcoming = schedule.vest_days.filter(day => !day.is_past)
  const past = schedule.vest_days.filter(day => day.is_past).reverse()
  const next = upcoming[0]
  // Refreshes can move the last upcoming date into the past. Never leave the
  // table on a disabled filter or point its details at a hidden date.
  const filter = view === 'upcoming' && !upcoming.length ? 'past'
    : view === 'past' && !past.length ? 'upcoming' : view
  const visible = filter === 'all' ? schedule.vest_days : filter === 'past' ? past : upcoming
  const selected = visible.find(day => day.vest_date === selection?.date) ?? visible[0]
  const expandedDate = selection?.expanded && selection.date === selected?.vest_date ? selection.date : null
  const tranches = schedule.vests.filter(vest => vest.vest_date === selected?.vest_date)
  const toggleDay = (date: string) => setSelection({ date, expanded: expandedDate !== date })
  if (!selected) return <p className="empty-note">No vest dates to display.</p>

  return (
    <div className="vest-grid">
      <div className="vest-list">
        <div className="vest-controls">
          <h3>Vest dates</h3>
          <Segmented variant="toggle" size="sm" ariaLabel="Show vest dates" value={filter}
            onChange={value => { setView(value); setSelection(null) }}
            options={[
              { value: 'upcoming', label: `Upcoming (${upcoming.length})`, disabled: upcoming.length === 0 },
              { value: 'past', label: `Past (${past.length})`, disabled: past.length === 0 },
              { value: 'all', label: 'All' },
            ]}
          />
        </div>
        <div key={filter} className="vest-scroll" role="region" aria-label="Vests by date" tabIndex={0}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th className="num">Tranches</th>
                <th className="num">Shares</th>
                <th className="num">Price</th>
                <th className="num">Value</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((day) => (
                <DayRows
                  key={day.vest_date}
                  day={day}
                  isNext={day === next}
                  selected={day === selected}
                  expanded={expandedDate === day.vest_date}
                  onToggle={() => toggleDay(day.vest_date)}
                  tranches={expandedDate === day.vest_date ? tranches : []}
                  latestPrice={schedule.latest_price}
                />
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <aside className="vest-detail" aria-live="polite" aria-label="Grants on selected date">
        <h3>{formatDate(selected.vest_date)}</h3>
        <p>
          <strong>{formatShares(selected.shares)} sh</strong>
          {selected.value === null ? 'Value unknown' : formatCurrency(selected.value)}
          {selected.value_is_estimate && ' est.'}
        </p>
        <ul>
          {tranches.map(vest => {
            const color = vestGrantColor(schedule.grants.findIndex(grant => grant.id === vest.grant_id))
            return (
              <li key={vest.grant_id}>
                <i style={{ background: resolved === 'light' ? lightFromDark.get(color) ?? color : color }} />
                <span>{vest.label}</span>
                <span className="num">{formatShares(vest.shares)} sh</span>
              </li>
            )
          })}
        </ul>
      </aside>
    </div>
  )
}
