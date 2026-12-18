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
import { SPLIT_KINDS, isHoldingSplit, isShareSplit, splitRefusal, type SplitRow as Row } from './split'
import type { AccountOut } from '../../../types/api'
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
  accountsById,
  returnTo,
  onClose,
  onSaved,
}: {
  open: boolean
  external: ConnectionAccountOut
  targets: TargetGroup[]
  /** Names a stored member the list no longer offers. */
  accountsById: ReadonlyMap<number, AccountOut>
  returnTo: RefObject<HTMLElement | null>
  onClose: () => void
  onSaved: (saved: ConnectionAccountOut) => void
}) {
  const seed = (): Row[] => {
    // A split by ESPP shares or by a holding opens this dialog on two empty rows: its kinds are not in
    // this list, and saving its members back from here would turn an exact reading into an estimate by
    // accident.
    const { mode, members } = external.mapping
    const stored = mode === 'split' && !isShareSplit(members) && !isHoldingSplit(members) ? members : []
    const offered = new Set(targets.flatMap((group) => group.accounts.map((account) => account.id)))
    // A stored member the list no longer offers is shown as what it is — a row to choose again — and
    // never kept as a hidden id the select cannot show.
    const rows: Row[] = stored.map((member, index) =>
      offered.has(member.account_id)
        ? { key: index, account: String(member.account_id), kind: member.kind }
        : { key: index, account: '', kind: member.kind, stale: accountsById.get(member.account_id)?.name ?? 'The account' },
    )
    while (rows.length < 2) rows.push({ key: rows.length, account: '', kind: '' })
    return rows
  }
  const [rows, setRows] = useState<Row[]>(seed)
  // The rows as the dialog opened on them: anything else is input a close would throw away.
  const [openedOn, setOpenedOn] = useState<Row[]>(rows)
  const sameRows = (a: readonly Row[], b: readonly Row[]) =>
    a.length === b.length && a.every((row, index) => row.account === b[index].account && row.kind === b[index].kind)
  const unsaved = !sameRows(rows, openedOn)
  const stale = rows.some((row) => row.stale !== undefined)
  const [nextKey, setNextKey] = useState(100)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Each open starts from what is stored, not from an earlier visit's rows.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      const seeded = seed()
      setRows(seeded)
      setOpenedOn(seeded)
      setRefusal(null)
    }
  }

  const edit = (key: number, patch: Partial<Row>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)))
    setRefusal(null)
  }

  const save = () => {
    if (stale) return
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
      unsaved={unsaved}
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
                  aria-describedby={row.stale !== undefined ? `split-stale-${external.id}-${row.key}` : undefined}
                  onChange={(event) => edit(row.key, { account: event.target.value, stale: undefined })}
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
              {row.stale !== undefined && (
                <p id={`split-stale-${external.id}-${row.key}`} className="settings-note connections-split-stale">
                  {`${row.stale}, saved on this row, can no longer be chosen. Choose another account.`}
                </p>
              )}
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
          {/* Quiet until every row the server no longer accepts has been chosen again. */}
          <BusyButton type="submit" className="button button-primary" busy={saving} inert={stale}>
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
