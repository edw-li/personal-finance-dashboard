import { CircleAlert, CircleCheck, History } from 'lucide-react'
import Disclosure from '../../Disclosure'
import type { SyncRunOut } from '../../../api/connections'
import { formatDateTime } from '../../../utils/format'

// What started a run. The scheduler's daily read and the page's button have names of their own; a
// trigger this page does not know yet is shown as the server wrote it.
const TRIGGERS: Record<string, string> = {
  scheduled: 'Daily read',
  scheduler: 'Daily read',
  manual: 'Read now',
  catch_up: 'Catch-up read after a restart',
  catchup: 'Catch-up read after a restart',
}

/**
 * Recent reads (2026-12-17 account connections spec §11.6): the stored runs, newest first — when, what
 * started it, how many logins read, what failed and why, what it did to the month and to last month's
 * spending. Folded away: the sentence under the page's title already says the last read.
 */
export default function RecentReads({ runs }: { runs: SyncRunOut[] }) {
  return (
    <Disclosure className="connections-runs" summary={<><History size={17} aria-hidden="true" /> Recent reads</>}>
      {runs.length === 0 ? (
        <p className="empty-note">No reads yet.</p>
      ) : (
        <ul className="system-fact-list">
          {runs.map((run, index) => {
            const read = run.connections.filter((entry) => entry.ok).length
            const total = run.connections.length
            const failures = run.connections.filter((entry) => !entry.ok)
            const problem = failures.length > 0 || run.error || !run.ok
            const Outcome = problem ? CircleAlert : CircleCheck
            return (
              <li key={`${run.at}:${index}`} className="connections-run">
                <span className="connections-run-summary">
                  <Outcome size={16} aria-hidden="true" className={problem ? 'is-warning' : undefined} />
                  <time dateTime={run.at}>{formatDateTime(run.at)}</time>
                  <span>{TRIGGERS[run.trigger] ?? run.trigger}</span>
                  <strong>{total === 0 ? 'no logins to read' : `${read} of ${total} login${total === 1 ? '' : 's'} read`}</strong>
                </span>
                {failures.map((entry) => (
                  <span key={entry.connection_id} className="connections-run-failure">
                    {entry.institution_name}: {entry.error ?? 'could not be read'}
                  </span>
                ))}
                {run.error && <span className="connections-run-failure">{run.error}</span>}
                {run.month?.detail && <span className="settings-note">{run.month.detail}</span>}
                {/* The spending recorder's own sentence (spending-from-transactions spec §10.6): the
                    month's two parts are recorded on different days, so each says its own line. */}
                {run.spending?.detail && <span className="settings-note">{run.spending.detail}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </Disclosure>
  )
}
