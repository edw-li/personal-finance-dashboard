import { useState, type RefObject } from 'react'
import { errorDetail } from '../../../api/client'
import {
  putAccountMapping,
  type ConnectionAccountOut,
  type SplitKind,
  type SplitMember,
} from '../../../api/connections'
import Dialog from '../../dialog/Dialog'
import BusyButton from '../../feedback/BusyButton'
import { SPLIT_KINDS, splitRefusal, type SplitRow as Row } from './split'
import type { TargetGroup } from './targets'

/**
 * Split across accounts (2026-12-17 account connections spec §11.2, §10.3): one plan total spread over
 * the dashboard accounts that hold it by source. The rows open as they are stored, or as two empty
 * rows — never a guess, since a wrong guess writes money into the wrong row.
 */
export default function SplitDialog({
  open,
  external,
  targets,
  returnTo,
  onClose,
  onSaved,
}: {
  open: boolean
  external: ConnectionAccountOut
  targets: TargetGroup[]
  returnTo: RefObject<HTMLElement | null>
  onClose: () => void
  onSaved: (saved: ConnectionAccountOut) => void
}) {
  const seed = (): Row[] => {
    const stored = external.mapping.mode === 'split' ? external.mapping.members : []
    const rows: Row[] = stored.map((member, index) => ({ key: index, account: String(member.account_id), kind: member.kind }))
    while (rows.length < 2) rows.push({ key: rows.length, account: '', kind: '' })
    return rows
  }
  const [rows, setRows] = useState<Row[]>(seed)
  const [nextKey, setNextKey] = useState(100)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Each open starts from what is stored, not from an earlier visit's rows.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setRows(seed())
      setRefusal(null)
    }
  }

  const edit = (key: number, patch: Partial<Row>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)))
    setRefusal(null)
  }

  const save = () => {
    const refused = splitRefusal(rows)
    if (refused !== null) {
      setRefusal(refused)
      return
    }
    const members: SplitMember[] = rows.map((row) => ({ account_id: Number(row.account), kind: row.kind as SplitKind }))
    setSaving(true)
    putAccountMapping(external.id, { mode: 'split', invert_sign: external.mapping.invert_sign, members })
      .then((saved) => {
        onSaved(saved)
        onClose()
      })
      .catch((err: unknown) => setRefusal(errorDetail(err)))
      .finally(() => setSaving(false))
  }

  return (
    <Dialog
      id={`settings:split-${external.id}`}
      open={open}
      title="Split across accounts"
      subtitle={external.name}
      size="m"
      busy={saving}
      returnTo={returnTo}
      onClose={onClose}
    >
      <form
        className="connections-split"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <p className="form-rules">
          Each month’s split is an estimate: the plan total read from {external.name}, divided by what your
          paycheck put into each source since the month before.
        </p>
        <ol className="connections-split-rows">
          {rows.map((row, index) => (
            <li key={row.key} className="connections-split-row">
              <label className="form-field">
                Dashboard account
                <select
                  className="field-input"
                  aria-label={`Dashboard account, row ${index + 1}`}
                  value={row.account}
                  onChange={(event) => edit(row.key, { account: event.target.value })}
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
              <label className="form-field">
                What goes in
                <select
                  className="field-input"
                  aria-label={`What goes in, row ${index + 1}`}
                  value={row.kind}
                  onChange={(event) => edit(row.key, { kind: event.target.value as SplitKind | '' })}
                >
                  <option value="">Choose</option>
                  {SPLIT_KINDS.map((kind) => (
                    <option key={kind.value} value={kind.value}>{kind.label}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="button"
                aria-label={`Remove row ${index + 1}`}
                onClick={() => {
                  setRows((current) => current.filter((entry) => entry.key !== row.key))
                  setRefusal(null)
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ol>
        <button
          type="button"
          className="button form-add"
          onClick={() => {
            setRows((current) => [...current, { key: nextKey, account: '', kind: '' }])
            setNextKey((key) => key + 1)
            setRefusal(null)
          }}
        >
          + Add an account
        </button>
        <div className="dialog-foot">
          <BusyButton type="submit" className="button button-primary" busy={saving}>
            Save split
          </BusyButton>
          <button type="button" className="button" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          {refusal !== null && <span role="alert" className="save-status save-status-error">{refusal}</span>}
        </div>
      </form>
    </Dialog>
  )
}
