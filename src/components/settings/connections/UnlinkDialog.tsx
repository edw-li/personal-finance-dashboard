import { useId, useState } from 'react'
import { deletePortfolioLink, type ConnectionAccountOut, type PortfolioLinkOut } from '../../../api/connections'
import Dialog from '../../dialog/Dialog'
import BusyButton from '../../feedback/BusyButton'
import { failureWords } from './words'
import { unlinkTitle } from './portfolioWords'

type Rows = 'keep' | 'restore'

const CHOICES: { rows: Rows; label: string; note: string }[] = [
  {
    rows: 'keep',
    label: 'Keep the rows as typed rows',
    note: 'The holdings stay on Portfolio as they are now, and you keep them up to date yourself.',
  },
  {
    rows: 'restore',
    label: 'Put back the rows from before the link',
    note: 'The rows the link replaced come back as they were typed; what the reads wrote since goes.',
  },
]

/**
 * Stop keeping a Portfolio account up to date (portfolio positions spec §7.4, §9.3): the link goes, and
 * the reader chooses what stays on Portfolio. Keeping the rows is the default; putting back the rows
 * from before the link is the way back from a link made by mistake.
 */
export default function UnlinkDialog({
  open,
  external,
  link,
  onClose,
  onSaved,
}: {
  open: boolean
  external: ConnectionAccountOut
  /** The link as the dialog opened on it: kept while it closes, after the save has taken it away. */
  link: PortfolioLinkOut
  onClose: () => void
  onSaved: (saved: ConnectionAccountOut) => void
}) {
  const [rows, setRows] = useState<Rows>('keep')
  const [saving, setSaving] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const ids = useId()

  // Each open starts from the default.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setRows('keep')
      setRefusal(null)
    }
  }

  const save = () => {
    if (saving) return
    setSaving(true)
    setRefusal(null)
    deletePortfolioLink(external.id, rows)
      .then((saved) => {
        onSaved(saved)
        onClose()
      })
      .catch((err: unknown) => setRefusal(failureWords(err)))
      .finally(() => setSaving(false))
  }

  return (
    <Dialog
      id={`settings:portfolio-unlink-${external.id}`}
      open={open}
      title={unlinkTitle(link)}
      subtitle={external.name}
      size="s"
      busy={saving}
      unsaved={rows !== 'keep'}
      onClose={onClose}
    >
      <form
        className="connections-link connections-unlink"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <fieldset className="connections-choices">
          <legend className="visually-hidden">What stays on Portfolio</legend>
          {CHOICES.map((choice) => (
            <label key={choice.rows} className="connections-choice">
              <input
                type="radio"
                name={`portfolio-unlink-${external.id}`}
                value={choice.rows}
                checked={rows === choice.rows}
                aria-label={choice.label}
                aria-describedby={`${ids}-${choice.rows}`}
                onChange={() => setRows(choice.rows)}
              />
              <span className="connections-choice-text">
                <span>{choice.label}</span>
                <span id={`${ids}-${choice.rows}`} className="settings-note">{choice.note}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="dialog-foot">
          <BusyButton type="submit" className="button button-primary" busy={saving}>
            Stop keeping it up to date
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
