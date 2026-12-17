import { useState } from 'react'
import { errorDetail } from '../../../api/client'
import { putConnectionSettings } from '../../../api/connections'
import { useToast } from '../../ToastProvider'

/**
 * Recording (2026-12-17 account connections spec §11.5): whether the 1st's balances are recorded by the
 * dashboard itself. Saved on change; the switch shows the new state while it saves and goes back if
 * the save is refused.
 */
export default function RecordingSwitch({
  autoRecord,
  onSaved,
}: {
  autoRecord: boolean
  onSaved: (autoRecord: boolean) => void
}) {
  const [pending, setPending] = useState<boolean | null>(null)
  const toast = useToast()

  const change = (next: boolean) => {
    setPending(next)
    putConnectionSettings({ auto_record: next })
      .then((saved) => onSaved(saved.auto_record))
      .catch((err: unknown) => toast.error(errorDetail(err)))
      .finally(() => setPending(null))
  }

  return (
    <div className="connections-recording">
      <label className="connections-switch">
        <input
          type="checkbox"
          role="switch"
          checked={pending ?? autoRecord}
          disabled={pending !== null}
          aria-describedby="connections-recording-note"
          onChange={(event) => change(event.target.checked)}
        />
        Record each month’s balances on the 1st
      </label>
      <p className="settings-note" id="connections-recording-note">
        The dashboard fills in what it read and carries the rest forward. You still review and confirm the
        month. It never changes a month you have typed in or closed.
      </p>
    </div>
  )
}
