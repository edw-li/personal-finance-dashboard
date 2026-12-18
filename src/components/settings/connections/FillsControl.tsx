import { useId, useRef, useState } from 'react'
import { errorDetail } from '../../../api/client'
import {
  putAccountMapping,
  type AccountMappingIn,
  type ConnectionAccountOut,
  type ConnectionProvider,
} from '../../../api/connections'
import type { AccountOut } from '../../../types/api'
import BusyButton from '../../feedback/BusyButton'
import { useConfirm } from '../../feedback/confirm'
import { useLatest } from '../../reorder/useLatest'
import HoldingDialog from './HoldingDialog'
import SharesDialog from './SharesDialog'
import SplitDialog from './SplitDialog'
import { isHoldingSplit, isShareSplit, splitKindLabel } from './split'
import type { TargetGroup } from './targets'

/** The select's value for a stored mapping. */
function valueOf(mapping: ConnectionAccountOut['mapping']): string {
  if (mapping.mode === 'direct' && mapping.account_id !== null) return String(mapping.account_id)
  if (mapping.mode === 'direct') return 'unmapped'
  if (mapping.mode === 'split' && isShareSplit(mapping.members)) return 'shares'
  if (mapping.mode === 'split' && isHoldingSplit(mapping.members)) return 'holding'
  return mapping.mode
}

/**
 * "Fills" (2026-12-17 account connections spec §11.2): which dashboard account an external account
 * fills — nothing yet, ignored, one account, a split across accounts by contribution source, or (for a
 * brokerage account) a split by ESPP shares or by a holding (§8.5, §8.6). Saved on change, one save at a time with the
 * latest choice winning. A refusal is the server's own sentence, said beside the control and tied to
 * it, and the control goes back to the last value the server accepted.
 */
export default function FillsControl({
  external,
  provider,
  employerTicker,
  directTargets,
  splitTargets,
  accountsById,
  onSaved,
}: {
  external: ConnectionAccountOut
  /** The login's provider: only a brokerage login reports the share count a split by ESPP shares needs,
   *  and the holdings a split by a holding needs. */
  provider: ConnectionProvider
  /** The ESPP ticker from Settings, or null when it is not set. */
  employerTicker: string | null
  directTargets: TargetGroup[]
  splitTargets: TargetGroup[]
  accountsById: ReadonlyMap<number, AccountOut>
  onSaved: (saved: ConnectionAccountOut) => void
}) {
  // What the select shows while a save is in flight or waiting: the reader's latest choice.
  const [shown, setShown] = useState<string | null>(null)
  const [pendingInvert, setPendingInvert] = useState<boolean | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [splitOpen, setSplitOpen] = useState(false)
  const [sharesOpen, setSharesOpen] = useState(false)
  const [holdingOpen, setHoldingOpen] = useState(false)
  const selectRef = useRef<HTMLSelectElement>(null)
  const refusalId = useId()
  const ask = useConfirm()
  const question = useRef(0)
  // Single flight: one save on the wire, and the latest choice made meanwhile waits for it. Windows
  // fires change on every arrow key and typed letter in a closed select, and each is not a save.
  const inFlight = useRef(false)
  const waiting = useRef<string | null>(null)
  const { mapping } = external
  const stored = valueOf(mapping)
  const latestStored = useLatest(stored)
  const busy = shown !== null || pendingInvert !== null
  const name = `${external.name}${external.mask ? ` ··${external.mask}` : ''}`
  const storedShares = stored === 'shares'
  const storedHolding = stored === 'holding'
  // The symbol a stored split by a holding divides by, as the select and the members summary name it.
  const holdingSymbol = storedHolding ? (mapping.holding_symbol ?? 'a holding') : null

  const save = (body: AccountMappingIn): Promise<ConnectionAccountOut | null> => {
    setRefusal(null)
    return putAccountMapping(external.id, body)
      .then((saved) => {
        onSaved(saved)
        return saved
      })
      .catch((err: unknown) => {
        setRefusal(errorDetail(err))
        return null
      })
  }

  const send = (value: string) => {
    inFlight.current = true
    // invert_sign is left out of a direct mapping, so the stored flag stays (spec §10.3).
    const body: AccountMappingIn =
      value === 'unmapped' || value === 'ignored' ? { mode: value } : { mode: 'direct', account_id: Number(value) }
    void save(body).then((saved) => {
      inFlight.current = false
      // What the server holds now: its answer, or — refused — what it held before.
      const held = saved === null ? latestStored.current : valueOf(saved.mapping)
      const next = waiting.current
      waiting.current = null
      if (next !== null && next !== held) {
        send(next)
        return
      }
      // Done: the select shows the server's value again (the overview has the answer by now).
      setShown(null)
    })
  }

  const choose = (value: string) => {
    if (value === 'split') {
      setSplitOpen(true)
      return
    }
    if (value === 'shares') {
      setSharesOpen(true)
      return
    }
    if (value === 'holding') {
      setHoldingOpen(true)
      return
    }
    // One account in place of a stored split drops every member: asked first, beside the select. A no
    // puts the select back on the split.
    if (mapping.mode === 'split' && !inFlight.current && selectRef.current !== null) {
      const anchor = selectRef.current
      const asked = ++question.current
      setShown(value)
      void ask({
        anchor,
        title: storedShares
          ? 'Replace the split by ESPP shares?'
          : holdingSymbol !== null
            ? `Replace the split by ${holdingSymbol}?`
            : `Replace the split across ${mapping.members.length} accounts?`,
        body: 'Its accounts stop being filled from this one.',
        confirmLabel: 'Replace the split',
      }).then((replace) => {
        // A newer choice asked its own question, which answered this one: that one decides.
        if (asked !== question.current) return
        if (!replace) {
          setShown(null)
          return
        }
        send(value)
      })
      return
    }
    setShown(value)
    if (inFlight.current) {
      waiting.current = value
      return
    }
    if (value === stored) {
      setShown(null)
      return
    }
    send(value)
  }

  const invert = (checked: boolean) => {
    if (busy) return
    setPendingInvert(checked)
    // A split by a holding is sent whole: without its symbol the server would refuse it.
    const body: AccountMappingIn =
      mapping.mode === 'split'
        ? storedHolding
          ? {
              mode: 'split',
              invert_sign: checked,
              members: mapping.members,
              holding_symbol: mapping.holding_symbol ?? '',
              holding_less_loan: mapping.holding_less_loan,
            }
          : { mode: 'split', invert_sign: checked, members: mapping.members }
        : { mode: 'direct', account_id: mapping.account_id as number, invert_sign: checked }
    void save(body).then(() => setPendingInvert(null))
  }

  // A stored target the list no longer offers (it became a derived parent, or was retired) still shows
  // as what it is, so the select never claims a mapping the server does not hold.
  const offered = directTargets.some((group) => group.accounts.some((account) => String(account.id) === stored))
  const strayTarget = mapping.mode === 'direct' && mapping.account_id !== null && !offered
    ? accountsById.get(mapping.account_id)
    : undefined
  const linked = mapping.mode === 'direct' || mapping.mode === 'split'

  return (
    <div className="connections-fills">
      <select
        ref={selectRef}
        className="field-input"
        aria-label={`What ${name} fills`}
        value={shown ?? stored}
        // Never disabled: a save in flight keeps the select in the tab order and under the caret, and a
        // change made meanwhile waits its turn.
        aria-busy={shown !== null || undefined}
        aria-invalid={refusal !== null || undefined}
        aria-describedby={refusal !== null ? refusalId : undefined}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="unmapped">Nothing yet</option>
        <option value="ignored">Ignore this account</option>
        {strayTarget !== undefined && <option value={String(strayTarget.id)}>{strayTarget.name}</option>}
        {directTargets.map((group) => (
          <optgroup key={group.group} label={group.label}>
            {group.accounts.map((account) => (
              <option key={account.id} value={String(account.id)}>{account.name}</option>
            ))}
          </optgroup>
        ))}
        <option value="split">
          {stored === 'split' ? `Split across ${mapping.members.length} accounts` : 'Split across accounts…'}
        </option>
        {/* Only a brokerage login reports the share count; a stored share split is always shown, so the
            select never claims a mapping the server does not hold. */}
        {(provider === 'snaptrade' || storedShares) && (
          <option value="shares">{storedShares ? 'Split by ESPP shares' : 'Split by ESPP shares…'}</option>
        )}
        {/* Only a brokerage login reports its holdings; a stored split by a holding is always shown, for
            the same reason. */}
        {(provider === 'snaptrade' || storedHolding) && (
          <option value="holding">{holdingSymbol !== null ? `Split by ${holdingSymbol}` : 'Split by a holding…'}</option>
        )}
      </select>
      {mapping.mode === 'split' && (
        <BusyButton
          type="button"
          className="button"
          aria-haspopup="dialog"
          aria-label={`Edit split for ${name}`}
          inert={busy}
          onClick={() => (storedShares ? setSharesOpen(true) : storedHolding ? setHoldingOpen(true) : setSplitOpen(true))}
        >
          Edit split…
        </BusyButton>
      )}
      {linked && (
        <label className="connections-invert">
          <input
            type="checkbox"
            aria-label={`${name} stored as negative`}
            checked={pendingInvert ?? mapping.invert_sign}
            // Quiet, not disabled, while a save runs: it keeps its place in the tab order.
            aria-disabled={busy || undefined}
            onClick={(event) => {
              if (busy) event.preventDefault()
            }}
            onChange={(event) => invert(event.target.checked)}
          />
          Stored as negative
        </label>
      )}
      {mapping.mode === 'split' && (
        <span className="settings-note connections-members">
          {mapping.members
            .map((member) => {
              const named = accountsById.get(member.account_id)?.name ?? 'An account no longer listed'
              // The holding's half is named by its symbol.
              const kind = member.kind === 'holding' && holdingSymbol !== null ? holdingSymbol : splitKindLabel(member.kind)
              return `${named} (${kind})`
            })
            .join(', ')}
        </span>
      )}
      {refusal !== null && (
        <span id={refusalId} role="alert" className="save-status save-status-error">{refusal}</span>
      )}
      <SplitDialog
        open={splitOpen}
        external={external}
        targets={splitTargets}
        accountsById={accountsById}
        returnTo={selectRef}
        onClose={() => setSplitOpen(false)}
        onSaved={onSaved}
      />
      <SharesDialog
        open={sharesOpen}
        external={external}
        targets={splitTargets}
        accountsById={accountsById}
        employerTicker={employerTicker}
        returnTo={selectRef}
        onClose={() => setSharesOpen(false)}
        onSaved={onSaved}
      />
      <HoldingDialog
        open={holdingOpen}
        external={external}
        targets={splitTargets}
        accountsById={accountsById}
        returnTo={selectRef}
        onClose={() => setHoldingOpen(false)}
        onSaved={onSaved}
      />
    </div>
  )
}
