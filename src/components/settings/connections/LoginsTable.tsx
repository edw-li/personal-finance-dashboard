import { useRef, useState } from 'react'
import { ArrowRight, ChartNoAxesCombined, CircleAlert, CircleCheck, Landmark } from 'lucide-react'
import { errorDetail } from '../../../api/client'
import {
  patchConnection,
  removeConnection,
  type ConnectionAccountOut,
  type ConnectionOut,
  type CoverageRowOut,
} from '../../../api/connections'
import type { AccountOut, PersonOut } from '../../../types/api'
import { formatCurrency } from '../../../utils/format'
import RowActions from '../../RowActions'
import BusyButton from '../../feedback/BusyButton'
import { useConfirm } from '../../feedback/confirm'
import { useToast } from '../../ToastProvider'
import FillsControl from './FillsControl'
import PortfolioControl from './PortfolioControl'
import { keptBy } from './portfolioWords'
import { directTargets, splitTargets } from './targets'
import { consentWords, failureWords, statusWords, whenWords } from './words'

const PROVIDER_LABELS = { plaid: 'Plaid', snaptrade: 'SnapTrade' } as const

/** "checking", "credit card": the provider's own type, as it names it. */
function typeWords(external: ConnectionAccountOut): string {
  return (external.subtype ?? external.kind).replace(/_/g, ' ')
}

/** What the Portfolio cell asks the page for: the link dialog on an account (null for a new one), or the
 *  unlink dialog. */
export type PortfolioChoice = { mode: 'link'; account: string | null } | { mode: 'unlink' }

/** The row's kebab, which stays on screen when its menu closes; the item itself if there is none. */
function kebabOf(item: HTMLElement): HTMLElement {
  return item.closest('.row-actions-group')?.querySelector<HTMLElement>('[data-row-more]') ?? item
}

/**
 * The logins (2026-12-17 account connections spec §11.2): one row group per login — the institution,
 * its provider, whose login, its status and its last read, with Reconnect and Remove — and under it
 * the accounts the provider lists, each with its "Fills" control and, beside it, which Portfolio account
 * it keeps up to date (portfolio positions spec §9.1). The figures are the server's, as read.
 */
export default function LoginsTable({
  logins,
  people,
  accounts,
  coverage,
  employerTicker,
  busyLogin,
  portfolioLabels,
  onReconnect,
  onAccountSaved,
  onPortfolio,
  onChanged,
}: {
  logins: ConnectionOut[]
  people: PersonOut[]
  accounts: AccountOut[]
  coverage: CoverageRowOut[]
  /** The ESPP ticker from Settings, which a split by ESPP shares counts: null when it is not set. */
  employerTicker: string | null
  /** The login a reconnect is running for. */
  busyLogin: number | null
  /** The Portfolio account labels the Portfolio column offers, in the roster's order. */
  portfolioLabels: readonly string[]
  onReconnect: (login: ConnectionOut) => void
  onAccountSaved: (saved: ConnectionAccountOut) => void
  /** The Portfolio cell of `external` asked for a dialog: the page owns them, so an arrival can open one. */
  onPortfolio: (external: ConnectionAccountOut, choice: PortfolioChoice) => void
  /** A login changed or went: read the overview again. */
  onChanged: () => Promise<void>
}) {
  const [pendingPerson, setPendingPerson] = useState<Record<number, string>>({})
  const [removing, setRemoving] = useState<number | null>(null)
  const ask = useConfirm()
  const toast = useToast()
  const accountsById = new Map(accounts.map((account) => [account.id, account]))

  // One save per login at a time, the latest choice winning: a closed select on Windows fires change on
  // every arrow key. `waiting` holds the choice made while a save was on the wire.
  const inFlight = useRef(new Set<number>())
  const waiting = useRef(new Map<number, string>())

  const changePerson = (login: ConnectionOut, value: string) => {
    setPendingPerson((current) => ({ ...current, [login.id]: value }))
    if (inFlight.current.has(login.id)) {
      waiting.current.set(login.id, value)
      return
    }
    sendPerson(login, value)
  }

  const sendPerson = (login: ConnectionOut, value: string) => {
    inFlight.current.add(login.id)
    patchConnection(login.id, { person_id: value === '' ? null : Number(value) })
      .then((saved) => String(saved.person_id ?? ''))
      .catch((err: unknown) => {
        toast.error(errorDetail(err))
        return null
      })
      .then(async (held) => {
        inFlight.current.delete(login.id)
        const next = waiting.current.get(login.id)
        waiting.current.delete(login.id)
        if (next !== undefined && next !== held) {
          sendPerson(login, next)
          return
        }
        await onChanged()
        setPendingPerson((current) => {
          const rest = { ...current }
          delete rest[login.id]
          return rest
        })
      })
  }

  const remove = async (login: ConnectionOut, anchor: HTMLElement) => {
    const accepted = await ask({
      anchor,
      title: `Remove the ${login.institution_name} login?`,
      body:
        login.provider === 'plaid'
          ? 'Its accounts stop updating; balances already recorded stay. Removing does not give the login back: Plaid counts it for good.'
          : 'Its accounts stop updating; balances already recorded stay.',
      confirmLabel: 'Remove login',
    })
    if (!accepted) return
    setRemoving(login.id)
    try {
      await removeConnection(login.id)
      toast.success(`Removed the ${login.institution_name} login`)
      await onChanged()
    } catch (err) {
      // A 502: the provider could not be reached, and the login was kept (spec §10.2). A timeout or a
      // lost answer may hide a remove the server finished: show what it has.
      toast.error(failureWords(err))
      await onChanged()
    } finally {
      setRemoving(null)
    }
  }

  return (
    <div className="settings-scroll connections-logins" role="region" aria-label="Logins" tabIndex={0}>
      <table className="data-table connections-table" aria-label="Logins and their accounts">
        <thead>
          <tr>
            <th scope="col">Linked account</th>
            <th scope="col">Fills</th>
            <th scope="col">Portfolio</th>
            <th scope="col" className="num">Balance read</th>
            <th scope="col">Last read</th>
          </tr>
        </thead>
        {logins.map((login) => {
          const status = statusWords(login)
          const Institution = login.provider === 'snaptrade' ? ChartNoAxesCombined : Landmark
          const StatusIcon = status.attention ? CircleAlert : CircleCheck
          const consent = consentWords(login)
          const locked = busyLogin !== null || removing !== null
          const needsReconnect = login.status === 'needs_reconnect'
          const unchosen = login.accounts.some((external) => !external.is_gone && external.mapping.mode === 'unmapped')
          const reconnectButton = (label: string) => (
            <BusyButton
              type="button"
              className="button"
              aria-label={`Reconnect ${login.institution_name}`}
              busy={busyLogin === login.id}
              inert={locked && busyLogin !== login.id}
              onClick={() => onReconnect(login)}
            >
              {label}
            </BusyButton>
          )
          return (
            <tbody key={login.id} data-login={login.id}>
              <tr className="connections-login-row">
                <th scope="rowgroup" colSpan={5} aria-label={login.institution_name}>
                  <div
                    id={`connection-login-${login.id}`}
                    className="connections-institution"
                    tabIndex={-1}
                    data-provider={login.provider}
                    data-reconnect={needsReconnect || undefined}
                  >
                    <div className="connections-bank">
                      <span className="connections-bank-icon"><Institution size={18} aria-hidden="true" /></span>
                      <strong>{login.institution_name}</strong>
                      <span className="connections-provider">{PROVIDER_LABELS[login.provider]}</span>
                      {login.environment === 'sandbox' && <span className="badge">Sandbox</span>}
                    </div>
                    <div className="connections-owner">
                      <span>Owner</span>
                      <select
                        className="field-input"
                        aria-label={`Whose login is ${login.institution_name}`}
                        value={pendingPerson[login.id] ?? (login.person_id === null ? '' : String(login.person_id))}
                        // Never disabled: it keeps the caret while it saves, and a change made meanwhile waits.
                        aria-busy={pendingPerson[login.id] !== undefined || undefined}
                        onChange={(event) => changePerson(login, event.target.value)}
                      >
                        <option value="">Joint</option>
                        {people.map((person) => (
                          <option key={person.id} value={String(person.id)}>{person.name}</option>
                        ))}
                      </select>
                    </div>
                    <div className="connections-health">
                      <span className={status.attention ? 'connections-status needs-attention' : 'connections-status'}>
                        <StatusIcon size={15} aria-hidden="true" /> {status.text}
                      </span>
                      {consent !== null && <span className="connections-consent">{consent}</span>}
                    </div>
                    <span className="connections-last-read">
                      {login.last_synced_at === null ? 'Not read yet' : `Last read ${whenWords(login.last_synced_at)}`}
                    </span>
                    <RowActions
                      name={login.institution_name}
                      locked={locked}
                      busy={removing === login.id}
                      primary={needsReconnect ? reconnectButton('Reconnect') : undefined}
                      danger={
                        <BusyButton
                          type="button"
                          className="button"
                          aria-label={`Remove ${login.institution_name}`}
                          inert={locked}
                          // The menu hides its items before this runs, so the question is asked beside the
                          // row's kebab, which stays on screen and takes the caret back (as CoverageTable's).
                          onClick={(event) => void remove(login, kebabOf(event.currentTarget))}
                        >
                          Remove
                        </BusyButton>
                      }
                    >
                      <BusyButton
                        type="button"
                        className="button"
                        aria-label={`Sign in to ${login.institution_name} again`}
                        inert={locked}
                        onClick={() => onReconnect(login)}
                      >
                        Reconnect
                      </BusyButton>
                    </RowActions>
                  </div>
                </th>
              </tr>
              {unchosen && (
                <tr className="connections-note-row">
                  <td colSpan={5} className="drill-hint">Choose what each account fills.</td>
                </tr>
              )}
              {login.accounts.map((external) => (
                <tr key={external.id} data-external={external.id} className="connections-account-row">
                  <td className="connections-account">
                    <div className="connections-account-stack">
                      <span>
                        {external.name}
                        {external.mask && <span className="connections-mask"> ··{external.mask}</span>}
                      </span>
                      {external.is_gone && <span className="badge">No longer listed</span>}
                      <span className="settings-note">{typeWords(external)}</span>
                    </div>
                  </td>
                  <td className="connections-destination">
                    <ArrowRight aria-hidden="true" size={16} />
                    <span className="connections-phone-label" aria-hidden="true">Fills</span>
                    <FillsControl
                      external={external}
                      provider={login.provider}
                      employerTicker={employerTicker}
                      directTargets={directTargets(accounts, coverage, logins, external.id)}
                      splitTargets={splitTargets(accounts, coverage, logins, external.id)}
                      accountsById={accountsById}
                      onSaved={onAccountSaved}
                    />
                  </td>
                  <td className="connections-portfolio">
                    <span className="connections-phone-label" aria-hidden="true">Portfolio</span>
                    <PortfolioControl
                      external={external}
                      labels={portfolioLabels}
                      keptBy={keptBy(logins, external.id)}
                      onLink={(account) => onPortfolio(external, { mode: 'link', account })}
                      onUnlink={() => onPortfolio(external, { mode: 'unlink' })}
                    />
                  </td>
                  <td className="num">
                    {formatCurrency(external.last_balance)}
                    {external.currency !== null && external.currency !== 'USD' && ` ${external.currency}`}
                  </td>
                  <td className="connections-last-read">{external.last_balance_at === null ? '—' : whenWords(external.last_balance_at)}</td>
                </tr>
              ))}
            </tbody>
          )
        })}
      </table>
    </div>
  )
}
