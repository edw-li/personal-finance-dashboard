import { CalendarDays, ChartNoAxesColumn, ChevronRight, Clock3, Tags } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { ConnectionsOverviewOut } from '../../../api/connections'
import type { SpendingFeedOverview } from '../../../api/spendingFeed'
import { placeLink, unplacedSentence } from './spending/spendingWords'
import { automaticCount, whenWords } from './words'

/** Ten ticks, with a partial tick where necessary. The text always gives the exact count. */
function CoverageRing({ own, total }: { own: number; total: number }) {
  const amount = total === 0 ? 0 : (own / total) * 100
  return (
    <span className="connections-ring" aria-hidden="true">
      <svg viewBox="0 0 60 60">
        <circle cx="30" cy="30" r="24" pathLength="100" stroke="var(--border)" />
        <circle cx="30" cy="30" r="24" pathLength="100" stroke="var(--accent)" strokeDasharray={`${amount} 100`} />
      </svg>
      <ChartNoAxesColumn size={21} />
    </span>
  )
}

function spendingNote(card?: SpendingFeedOverview | null): string {
  if (card === undefined) return 'Loading spending…'
  if (card === null) return 'Could not refresh spending'
  if (!card.active && card.accounts.length === 0) return 'No transaction accounts linked'
  if (card.counts.transactions === 0) return 'No transactions read yet'
  return 'No transactions need a category'
}

function SpendingShortcut({ card }: { card?: SpendingFeedOverview | null }) {
  const unplaced = card && unplacedSentence(card.counts.unplaced)
  const place = card && unplaced ? placeLink(card) : null
  return (
    <div className="connections-shortcut connections-spending-shortcut">
      <a href="#spending">
        <strong><Tags size={17} aria-hidden="true" /> Spending</strong>
        <span>{unplaced ?? spendingNote(card)}</span>
      </a>
      {place && <Link to={place.to}>{place.text}</Link>}
    </div>
  )
}

function Schedule({ day, label, enabled }: { day: string; label: string; enabled: boolean }) {
  return (
    <span><b>{day}</b> {label} <span className={enabled ? 'is-on' : 'is-off'}>{enabled ? 'On' : 'Off'}</span></span>
  )
}

export default function ConnectionsSummary({ overview, spending }: {
  overview: ConnectionsOverviewOut
  spending?: SpendingFeedOverview | null
}) {
  const { counts, last_run, scheduler_running, next_run_at } = overview
  const own = automaticCount(counts)
  return (
    <>
      <p className="connections-sentence">
        <Clock3 size={15} aria-hidden="true" />
        <span>{last_run ? <>Last read <strong>{whenWords(last_run.at)}</strong></> : 'Not read yet'}</span>
        <span aria-hidden="true">·</span>
        <span>{scheduler_running && next_run_at
          ? <>Next read <strong>{whenWords(next_run_at)}</strong></>
          : 'No daily read is scheduled'}</span>
      </p>
      <nav className="connections-summary" aria-label="Connections summary">
        <a className="connections-shortcut connections-automatic" href="#coverage">
          <CoverageRing own={own} total={counts.accounts} />
          {counts.accounts === 0 ? (
            <span><strong>0 accounts</strong>No active balances to update</span>
          ) : (
            <span>
              <strong>{own} <span>of</span> {counts.accounts}</strong>
              {counts.accounts === 1 ? 'account updates on its own' : 'accounts update on their own'}
            </span>
          )}
          <ChevronRight size={16} aria-hidden="true" />
        </a>
        <SpendingShortcut card={spending} />
        <a className="connections-shortcut connections-schedule" href="#recording">
          <span>
            <strong><CalendarDays size={17} aria-hidden="true" /> Monthly recording</strong>
            <span className="connections-dates">
              <Schedule day="1st" label="Balances" enabled={overview.auto_record} />
              <Schedule day="5th" label="Spending" enabled={overview.auto_record_spending} />
            </span>
          </span>
          <ChevronRight size={16} aria-hidden="true" />
        </a>
      </nav>
    </>
  )
}
