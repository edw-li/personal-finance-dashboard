import { useRef, useState } from 'react'
import { errorDetail } from '../../../api/client'
import {
  putAccountMapping,
  type AccountMappingIn,
  type ConnectionAccountOut,
} from '../../../api/connections'
import type { AccountOut } from '../../../types/api'
import SplitDialog from './SplitDialog'
import { splitKindLabel } from './split'
import type { TargetGroup } from './targets'

/** The select's value for a stored mapping. */
function valueOf(mapping: ConnectionAccountOut['mapping']): string {
  if (mapping.mode === 'direct' && mapping.account_id !== null) return String(mapping.account_id)
  if (mapping.mode === 'direct') return 'unmapped'
  return mapping.mode
}

/**
 * "Fills" (2026-12-17 account connections spec §11.2): which dashboard account an external account
 * fills — nothing yet, ignored, one account, or a split. Saved on change. A refusal is the server's own
 * sentence, said beside the control, and the control goes back to what is stored.
 */
export default function FillsControl({
  external,
  directTargets,
  splitTargets,
  accountsById,
  onSaved,
}: {
  external: ConnectionAccountOut
  directTargets: TargetGroup[]
  splitTargets: TargetGroup[]
  accountsById: ReadonlyMap<number, AccountOut>
  onSaved: (saved: ConnectionAccountOut) => void
}) {
  const [pending, setPending] = useState<string | null>(null)
  const [pendingInvert, setPendingInvert] = useState<boolean | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [splitOpen, setSplitOpen] = useState(false)
  const selectRef = useRef<HTMLSelectElement>(null)
  const { mapping } = external
  const stored = valueOf(mapping)
  const busy = pending !== null || pendingInvert !== null
  const name = `${external.name}${external.mask ? ` ··${external.mask}` : ''}`

  const save = (body: AccountMappingIn, after: () => void) => {
    setRefusal(null)
    putAccountMapping(external.id, body)
      .then(onSaved)
      .catch((err: unknown) => setRefusal(errorDetail(err)))
      .finally(after)
  }

  const choose = (value: string) => {
    if (value === 'split') {
      setSplitOpen(true)
      return
    }
    setPending(value)
    // invert_sign is left out of a direct mapping, so the stored flag stays (spec §10.3).
    const body: AccountMappingIn =
      value === 'unmapped' || value === 'ignored' ? { mode: value } : { mode: 'direct', account_id: Number(value) }
    save(body, () => setPending(null))
  }

  const invert = (checked: boolean) => {
    setPendingInvert(checked)
    const body: AccountMappingIn =
      mapping.mode === 'split'
        ? { mode: 'split', invert_sign: checked, members: mapping.members }
        : { mode: 'direct', account_id: mapping.account_id as number, invert_sign: checked }
    save(body, () => setPendingInvert(null))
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
        value={pending ?? stored}
        disabled={busy}
        aria-invalid={refusal !== null || undefined}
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
          {mapping.mode === 'split' ? `Split across ${mapping.members.length} accounts` : 'Split across accounts…'}
        </option>
      </select>
      {mapping.mode === 'split' && (
        <button type="button" className="button" aria-haspopup="dialog" disabled={busy} onClick={() => setSplitOpen(true)}>
          Edit split…
        </button>
      )}
      {linked && (
        <label className="connections-invert">
          <input
            type="checkbox"
            checked={pendingInvert ?? mapping.invert_sign}
            disabled={busy}
            onChange={(event) => invert(event.target.checked)}
          />
          Stored as negative
        </label>
      )}
      {mapping.mode === 'split' && (
        <span className="settings-note connections-members">
          {mapping.members
            .map((member) => `${accountsById.get(member.account_id)?.name ?? 'An account no longer listed'} (${splitKindLabel(member.kind)})`)
            .join(', ')}
        </span>
      )}
      {refusal !== null && <span role="alert" className="save-status save-status-error">{refusal}</span>}
      <SplitDialog
        open={splitOpen}
        external={external}
        targets={splitTargets}
        returnTo={selectRef}
        onClose={() => setSplitOpen(false)}
        onSaved={onSaved}
      />
    </div>
  )
}
