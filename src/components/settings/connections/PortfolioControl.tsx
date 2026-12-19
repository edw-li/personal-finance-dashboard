import type { ConnectionAccountOut } from '../../../api/connections'
import { accountName, optionLabel, pairLabel, portfolioNote } from './portfolioWords'

/** The select's value for a stored link. */
function valueOf(external: ConnectionAccountOut): string {
  const link = external.portfolio
  if (link === null) return 'none'
  return link.rest_account !== null ? 'pair' : `account:${link.account}`
}

/**
 * "Portfolio" (portfolio positions spec §9.1): which Portfolio account a brokerage account keeps up to
 * date. It never saves on its own: choosing an account, or a new one, opens the link dialog with it, and
 * choosing Not on Portfolio on a linked account opens the unlink dialog. The select stays on what the
 * server holds until one of those saves. An account that cannot keep Portfolio shows a dash.
 */
export default function PortfolioControl({
  external,
  labels,
  keptBy,
  onLink,
  onUnlink,
}: {
  external: ConnectionAccountOut
  /** The Portfolio account labels, in the roster's order. */
  labels: readonly string[]
  /** Each label another brokerage account keeps, to that account's name. */
  keptBy: ReadonlyMap<string, string>
  /** Opens the link dialog on this account; null for a new Portfolio account. */
  onLink: (account: string | null) => void
  onUnlink: () => void
}) {
  if (!external.portfolio_eligible) return <span className="connections-portfolio-none">—</span>
  const link = external.portfolio
  const name = accountName(external)
  const note = portfolioNote(external)
  // A label the link keeps is always offered, so the select never claims a link the server does not hold.
  const offered = link === null || labels.includes(link.account) ? labels : [link.account, ...labels]

  const choose = (value: string) => {
    if (value === 'none') {
      if (link !== null) onUnlink()
      return
    }
    if (value === 'pair' && link !== null) onLink(link.account)
    else if (value === 'new') onLink(null)
    else if (value.startsWith('account:')) onLink(value.slice('account:'.length))
  }

  return (
    <div className="connections-fills connections-portfolio-control">
      <select
        className="field-input"
        aria-label={`Which Portfolio account ${name} keeps up to date`}
        value={valueOf(external)}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="none">Not on Portfolio</option>
        {link !== null && link.rest_account !== null && <option value="pair">{pairLabel(link)}</option>}
        {offered.map((label) => (
          <option key={label} value={`account:${label}`} disabled={keptBy.has(label)}>
            {optionLabel(label, keptBy.get(label))}
          </option>
        ))}
        <option value="new">New Portfolio account…</option>
      </select>
      {link !== null && (
        <button
          type="button"
          className="button"
          aria-haspopup="dialog"
          aria-label={`Review the Portfolio link of ${name}`}
          onClick={() => onLink(link.account)}
        >
          Review
        </button>
      )}
      {note !== null && (
        <span className={link?.status === 'paused' ? 'settings-note connections-members is-paused' : 'settings-note connections-members'}>
          {note}
        </span>
      )}
    </div>
  )
}
