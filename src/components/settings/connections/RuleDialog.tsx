import { useRef, useState, type RefObject } from 'react'
import Dialog from '../../dialog/Dialog'
import BusyButton from '../../feedback/BusyButton'
import { readStep } from './rules'

/**
 * "Change it by an amount each month…" (2026-12-17 account connections spec §11.4): one signed amount,
 * a minus for an account that goes down. The caller sends it and closes the dialog on success.
 */
export default function RuleDialog({
  open,
  accountName,
  initial,
  saving,
  refusal: serverRefusal,
  returnTo,
  onClose,
  onSave,
}: {
  open: boolean
  accountName: string
  /** The stored step, when the account already follows one. */
  initial: string | null
  saving: boolean
  refusal: string | null
  returnTo: RefObject<HTMLElement | null>
  onClose: () => void
  onSave: (amount: string) => void
}) {
  const [box, setBox] = useState(initial ?? '')
  const [refusal, setRefusal] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setBox(initial ?? '')
      setRefusal(null)
    }
  }
  const shown = refusal ?? serverRefusal

  return (
    <Dialog
      id="settings:connections-rule"
      open={open}
      title="Change it by an amount each month"
      subtitle={accountName}
      size="s"
      busy={saving}
      // A typed amount that differs from the stored one is asked about before a close throws it away.
      unsaved={box.trim() !== (initial ?? '')}
      returnTo={returnTo}
      initialFocus={inputRef}
      onClose={onClose}
    >
      <form
        className="connections-rule"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          const read = readStep(box)
          if ('refusal' in read) {
            setRefusal(read.refusal)
            return
          }
          onSave(read.amount)
        }}
      >
        <label className="form-field">
          Change each month
          <input
            ref={inputRef}
            className="field-input"
            inputMode="decimal"
            value={box}
            aria-invalid={shown !== null || undefined}
            onChange={(event) => {
              setBox(event.target.value)
              setRefusal(null)
            }}
          />
        </label>
        <p className="settings-note">
          Each month’s balance is last month’s plus this amount. Use a minus sign for one that goes down, such
          as a loan being paid off.
        </p>
        <div className="dialog-foot">
          <BusyButton type="submit" className="button button-primary" busy={saving}>
            Save rule
          </BusyButton>
          {/* Quiet while the save runs, never disabled: it keeps its place in the tab order. */}
          <BusyButton type="button" className="button" inert={saving} onClick={onClose}>
            Cancel
          </BusyButton>
          {shown !== null && <span role="alert" className="save-status save-status-error">{shown}</span>}
        </div>
      </form>
    </Dialog>
  )
}
