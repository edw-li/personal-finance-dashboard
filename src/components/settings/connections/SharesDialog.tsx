import { useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { errorDetail } from '../../../api/client'
import { putAccountMapping, type ConnectionAccountOut, type SharesPreviewOut } from '../../../api/connections'
import type { AccountOut } from '../../../types/api'
import { formatCurrency, formatDate, formatShares } from '../../../utils/format'
import Dialog from '../../dialog/Dialog'
import BusyButton from '../../feedback/BusyButton'
import { isShareSplit, sharesRefusal } from './split'
import type { TargetGroup } from './targets'

/** One of the dialog's two choices: an account id or '', and the name of a stored member the list no
 *  longer offers, until it is chosen again. */
interface Choice {
  account: string
  stale?: string
}

/** The last reading's arithmetic, every figure as the server sent it: formatted, never worked out. */
function previewWords(shares: SharesPreviewOut): string {
  const held = `${formatShares(shares.units)} ${shares.symbol} shares`
  // An account that holds none of the stock has no price to say.
  const reading = shares.price === null ? `${held}.` : `${held} at ${formatCurrency(shares.price)}.`
  return [
    `Last read ${formatDate(shares.read_on)}: ${reading}`,
    `Unsold ESPP lots: ${formatShares(shares.lot_units)} shares.`,
    `ESPP account: ${formatCurrency(shares.espp_value)}.`,
    `Everything else: ${formatCurrency(shares.rest_value)}.`,
  ].join(' ')
}

/**
 * Split by ESPP shares: one stock-plan account at a brokerage that holds two dashboard rows' worth —
 * the shares bought through the ESPP, and everything else (vested shares and cash). The server counts
 * the reader's unsold ESPP lots, values them at the share price the provider reports, and puts that in
 * the first account; the rest of the total goes to the second. It is a reading, not an estimate, and
 * nothing here works out money: every figure is the server's. The choices open as they are stored, or
 * empty — never a guess, since a wrong guess writes money into the wrong row.
 */
export default function SharesDialog({
  open,
  external,
  targets,
  accountsById,
  employerTicker,
  returnTo,
  onClose,
  onSaved,
}: {
  open: boolean
  external: ConnectionAccountOut
  targets: TargetGroup[]
  /** Names a stored member the list no longer offers. */
  accountsById: ReadonlyMap<number, AccountOut>
  /** The ESPP ticker from Settings: the split counts that stock's shares, so without it nothing saves. */
  employerTicker: string | null
  returnTo: RefObject<HTMLElement | null>
  onClose: () => void
  onSaved: (saved: ConnectionAccountOut) => void
}) {
  const seed = (): { espp: Choice; rest: Choice } => {
    const { mode, members } = external.mapping
    const stored = mode === 'split' && isShareSplit(members) ? members : []
    const offered = new Set(targets.flatMap((group) => group.accounts.map((account) => account.id)))
    // A stored member the list no longer offers is shown as what it is — a choice to make again — and
    // never kept as a hidden id the select cannot show.
    const choice = (kind: 'espp' | 'rest'): Choice => {
      const member = stored.find((entry) => entry.kind === kind)
      if (member === undefined) return { account: '' }
      if (offered.has(member.account_id)) return { account: String(member.account_id) }
      return { account: '', stale: accountsById.get(member.account_id)?.name ?? 'The account' }
    }
    return { espp: choice('espp'), rest: choice('rest') }
  }
  const [choices, setChoices] = useState(seed)
  // The choices as the dialog opened on them: anything else is input a close would throw away.
  const [openedOn, setOpenedOn] = useState(choices)
  const changed = choices.espp.account !== openedOn.espp.account || choices.rest.account !== openedOn.rest.account
  const stale = choices.espp.stale !== undefined || choices.rest.stale !== undefined
  // Without the ticker the server would refuse every save: Save stays quiet and the note says why.
  const quiet = stale || employerTicker === null
  // Choices that could not be saved are nothing to lose: closing, or following the note's link to
  // Settings, asks nothing.
  const unsaved = changed && employerTicker !== null
  const [refusal, setRefusal] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Each open starts from what is stored, not from an earlier visit's choices.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      const seeded = seed()
      setChoices(seeded)
      setOpenedOn(seeded)
      setRefusal(null)
    }
  }

  const choose = (which: 'espp' | 'rest', account: string) => {
    setChoices((current) => ({ ...current, [which]: { account } }))
    setRefusal(null)
  }

  const save = () => {
    if (quiet) return
    const refused = sharesRefusal(choices.espp.account, choices.rest.account)
    if (refused !== null) {
      setRefusal(refused)
      return
    }
    setSaving(true)
    putAccountMapping(external.id, {
      mode: 'split',
      invert_sign: external.mapping.invert_sign,
      members: [
        { account_id: Number(choices.espp.account), kind: 'espp' },
        { account_id: Number(choices.rest.account), kind: 'rest' },
      ],
    })
      .then((saved) => {
        onSaved(saved)
        onClose()
      })
      .catch((err: unknown) => setRefusal(errorDetail(err)))
      .finally(() => setSaving(false))
  }

  const field = (which: 'espp' | 'rest', label: string) => {
    const choice = choices[which]
    const staleId = `shares-stale-${external.id}-${which}`
    return (
      <>
        <label className="form-field">
          {label}
          <select
            className="field-input"
            aria-label={label}
            value={choice.account}
            aria-describedby={choice.stale !== undefined ? staleId : undefined}
            onChange={(event) => choose(which, event.target.value)}
          >
            <option value="">Choose an account</option>
            {targets.map((group) => (
              <optgroup key={group.group} label={group.label}>
                {group.accounts.map((account) => (
                  <option key={account.id} value={String(account.id)}>{account.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {choice.stale !== undefined && (
          <p id={staleId} className="settings-note connections-split-stale">
            {`${choice.stale}, saved here, can no longer be chosen. Choose another account.`}
          </p>
        )}
      </>
    )
  }

  const { shares } = external

  return (
    <Dialog
      id={`settings:shares-${external.id}`}
      open={open}
      title="Split by ESPP shares"
      subtitle={external.name}
      size="m"
      busy={saving}
      unsaved={unsaved}
      returnTo={returnTo}
      onClose={onClose}
    >
      <form
        className="connections-split connections-shares"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <p className="form-rules">
          One total is read from {external.name}. Each month the dashboard counts your unsold ESPP lots, values
          them at the share price the brokerage reports, and puts that in the ESPP account. Everything else in
          the account, other shares and cash, goes to the second account, so the two always add up to the
          total. The brokerage reports one share count, not which shares are which: keep the lots on the ESPP
          page current, and mark a lot sold when you sell it.
        </p>
        {employerTicker === null ? (
          <p className="settings-note connections-shares-note">
            Set the ESPP ticker in <Link to="/settings?section=planning#plan-assumptions">Settings</Link> first: the
            split counts that stock’s shares.
          </p>
        ) : shares === null ? (
          <p className="settings-note connections-shares-note">
            The last reading of this account came with no share count that can be used. It is read with
            the balances: choose Read balances now, or wait for the next daily read.
          </p>
        ) : (
          <>
            <p className="settings-note connections-shares-note">{previewWords(shares)}</p>
            {shares.short && (
              <p className="settings-note connections-shares-short">
                Your unsold ESPP lots hold more shares than this account does. Check the lots on
                the <Link to="/espp">ESPP page</Link> and mark any you sold; until they match, every share
                here counts as ESPP.
              </p>
            )}
          </>
        )}
        {field('espp', 'ESPP shares go to')}
        {field('rest', 'Everything else goes to')}
        <div className="dialog-foot">
          {/* Quiet until a choice the server no longer accepts is made again, and while there is no
              ticker to count. */}
          <BusyButton type="submit" className="button button-primary" busy={saving} inert={quiet}>
            Save split
          </BusyButton>
          {/* Quiet while the save runs, never disabled: it keeps its place in the tab order. */}
          <BusyButton type="button" className="button" inert={saving} onClick={onClose}>
            Cancel
          </BusyButton>
          {refusal !== null && <span role="alert" className="save-status save-status-error">{refusal}</span>}
        </div>
      </form>
    </Dialog>
  )
}
