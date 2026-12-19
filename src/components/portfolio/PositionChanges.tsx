import type { PositionChangeOut } from '../../api/positions'
import { formatInstantDate } from '../../utils/format'
import TableScroll from '../TableScroll'
import './positions.css'

/**
 * What the last reads changed (2026-12-18 portfolio positions spec §10.3): newest first, as the server
 * lists them. A record to read, not a queue to approve: each read is applied on its own.
 */
export default function PositionChanges({ changes }: { changes: PositionChangeOut[] }) {
  return (
    <section className="card position-changes" aria-labelledby="position-changes-title">
      <h2 className="eyebrow" id="position-changes-title">What the last reads changed</h2>
      <p className="drill-hint">
        Each read is applied on its own. This is the record of what it changed, including a figure of yours
        lapsing on the 1st; nothing here needs confirming.
      </p>
      {changes.length === 0 ? (
        <p className="empty-note">No read has changed anything yet.</p>
      ) : (
        <TableScroll label="Changes table">
          <table className="port-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Account</th>
                <th scope="col">Ticker</th>
                <th scope="col">Change</th>
                <th scope="col">How</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((change) => (
                <tr key={change.id}>
                  <td>{formatInstantDate(change.at)}</td>
                  <td>{change.account}</td>
                  <td>{change.ticker ?? '—'}</td>
                  <td>{change.text}</td>
                  <td>{change.detail ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </section>
  )
}
