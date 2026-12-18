import { useId, useState } from 'react'
import { errorDetail } from '../../../api/client'
import { putConnectionSettings, type ConnectionSettingsOut } from '../../../api/connections'
import { useToast } from '../../ToastProvider'

/** Which of the overview's recording switches a control moves. */
export type RecordingSetting = keyof ConnectionSettingsOut

/**
 * Recording (2026-12-17 account connections spec §11.5; spending-from-transactions spec §10.6): one
 * switch of the Recording card — the 1st's balances, or last month's spending on the 5th — recorded
 * by the dashboard itself. Saved on change, and only its own setting is sent; the switch shows the
 * new state while it saves and goes back if the save is refused.
 */
export default function RecordingSwitch({
  setting,
  day,
  value,
  label,
  note,
  onSaved,
}: {
  setting: RecordingSetting
  day: string
  value: boolean
  /** The switch's name. */
  label: string
  /** What the switch does, said under it and describing it. */
  note: string
  onSaved: (value: boolean) => void
}) {
  const [pending, setPending] = useState<boolean | null>(null)
  const noteId = useId()
  const toast = useToast()

  const change = (next: boolean) => {
    setPending(next)
    putConnectionSettings({ [setting]: next })
      .then((saved) => onSaved(saved[setting]))
      .catch((err: unknown) => toast.error(errorDetail(err)))
      .finally(() => setPending(null))
  }

  return (
    <div className="connections-recording">
      <label className="connections-switch">
        <span className="connections-day" aria-hidden="true">{day}</span>
        <span>{label}<span className="visually-hidden"> on the {day}</span></span>
        <input
          type="checkbox"
          role="switch"
          checked={pending ?? value}
          disabled={pending !== null}
          aria-describedby={noteId}
          onChange={(event) => change(event.target.checked)}
        />
      </label>
      <p className="settings-note" id={noteId}>{note}</p>
    </div>
  )
}
