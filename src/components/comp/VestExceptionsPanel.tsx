import { useEffect, useRef, useState } from 'react'
import { ApiError, describeError } from '../../api/client'
import { createVestException, deleteVestException, fetchVestExceptions } from '../../api/comp'
import { undoBatch } from '../../api/lifecycle'
import BusyButton from '../feedback/BusyButton'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useDeleteWithUndo } from '../feedback/useDeleteWithUndo'
import InfoHint from '../InfoHint'
import { useRecordFeedback } from '../portfolio/useRecordFeedback'
import { useLatest } from '../reorder/useLatest'
import { FeedBanner } from '../shell/Feed'
import { useToast } from '../ToastProvider'
import type { VestDateExceptionCreate, VestDateExceptionOut } from '../../types/api'
import { formatDate } from '../../utils/format'

interface ExceptionForm {
  scheduled_date: string
  actual_date: string
  note: string
}

const EMPTY: ExceptionForm = { scheduled_date: '', actual_date: '', note: '' }

// One empty list for "nothing loaded yet", so the record feedback compares the same array
// across renders rather than a fresh [] each time.
const NONE: VestDateExceptionOut[] = []

/**
 * The company's moved vest days (2026-12-06 spec §2.4, §8.4). A vest day is shared by every
 * grant, so one row here moves every grant's tranche on it — which is why each write reloads the
 * page's feeds as well as this list: the schedule's dates, and the unvested count a review's
 * statement is checked against on its own day. The card loads its own list; the schedule only
 * marks what it moved ("moved from").
 */
export default function VestExceptionsPanel({ onChanged }: { onChanged: () => void | Promise<void> }) {
  const [list, setList] = useState<VestDateExceptionOut[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [form, setForm] = useState<ExceptionForm>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  // Single-flight across the card: an add, a delete or an Undo at a time.
  const [busy, setBusy] = useState(false)
  const rows = list ?? NONE
  const { formRef, state: saveState, ...feedback } = useRecordFeedback(form, rows, 'data-exception-id')
  const current = useLatest({ onChanged })
  const deleteWithUndo = useDeleteWithUndo()
  const toast = useToast()
  // Two writes in a row are two loads in flight; only the newest may land (the seqRef recipe).
  const seqRef = useRef(0)

  const load = () => {
    const seq = ++seqRef.current
    return fetchVestExceptions()
      .then((data) => {
        if (seq !== seqRef.current) return
        setList(data)
        setLoadError(null)
      })
      .catch((err: unknown) => {
        // The list on screen is kept: a failed reload describes the same days.
        if (seq === seqRef.current) setLoadError(describeError(err, 'the vest-date exceptions'))
      })
  }
  useEffect(() => {
    void load()
  }, [])

  /** This list and the page's feeds, together: every grant's vest on the day just moved. */
  const refresh = () => Promise.all([load(), current.current.onChanged()]).then(() => {})

  const set = (field: keyof ExceptionForm) => (value: string) => setForm((f) => ({ ...f, [field]: value }))

  /** The add's toast: what moved, and an Undo that takes the row back through its batch. */
  const offerUndo = (added: VestDateExceptionOut, batchId: string | null) =>
    toast.success(
      `Moved the ${formatDate(added.scheduled_date)} vest day to ${formatDate(added.actual_date)}`,
      batchId === null
        ? undefined
        : {
            action: {
              label: 'Undo',
              onAction: () =>
                undoBatch(batchId)
                  .then(refresh)
                  .then(() => toast.success(`Undone — the ${formatDate(added.scheduled_date)} exception is gone`)),
            },
          },
    )

  const submit = () => {
    if (busy) return
    if (form.scheduled_date === '' || form.actual_date === '') {
      // Whether the scheduled day is a company vest day, and the actual one near it, is the
      // server's to say — its sentences name the rule. Two blank dates would only 422 opaquely.
      setError('The scheduled and actual dates are both required')
      feedback.reveal(form.scheduled_date === '' ? '#comp-exception-scheduled' : '#comp-exception-actual')
      return
    }
    setBusy(true)
    setError(null)
    const body: VestDateExceptionCreate = {
      scheduled_date: form.scheduled_date,
      actual_date: form.actual_date,
      note: form.note.trim() || null,
    }
    void saveState
      .run(() =>
        createVestException(body).then(
          ({ data, batchId }) => {
            // The caret waits in the first box for the next one — moved there before the reset,
            // the house order for a form that empties itself.
            document.getElementById('comp-exception-scheduled')?.focus()
            setForm(EMPTY)
            feedback.saved(EMPTY, data.id, false)
            offerUndo(data, batchId)
            return refresh()
          },
          (err: unknown) => {
            // The unique day, in words: the server's 409 names the date in ISO, and the box
            // already shows which day it is.
            throw err instanceof ApiError && err.status === 409
              ? new ApiError('That vest day already has an exception', 409)
              : err
          },
        ),
      )
      .finally(() => setBusy(false))
  }

  const remove = (exception: VestDateExceptionOut) => {
    if (busy) return
    setBusy(true)
    void deleteWithUndo({
      name: `the exception for ${formatDate(exception.scheduled_date)}`,
      row: feedback.row(exception.id),
      request: () => deleteVestException(exception.id),
      onDeleted: refresh,
      onRestored: refresh,
      restoredRow: () => feedback.row(exception.id),
      focusAfter: feedback.focusAfterDelete(exception.id),
    }).finally(() => setBusy(false))
  }

  return (
    <section className="card">
      <h2 className="eyebrow">
        Vest-date exceptions
        <InfoHint text="Company vest days are the 3rd Wednesday of March, June and September, and the 2nd Wednesday of December. If your broker shows a different real date for one, record it here; every grant's vest that day moves with it." />
      </h2>
      <FeedBanner error={loadError} retry={() => void load()} retryLabel="Retry loading the vest-date exceptions" />
      {list === null ? (
        loadError === null && (
          <p className="hint" role="status">
            Loading the vest-date exceptions…
          </p>
        )
      ) : list.length === 0 ? (
        <p className="empty-note">
          None — every vest follows the company grid: the 3rd Wednesday of March, June and September, and the 2nd
          Wednesday of December.
        </p>
      ) : (
        <div className="comp-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Scheduled</th>
                <th>Actual</th>
                <th>Note</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((exception) => (
                <tr key={exception.id} data-exception-id={exception.id}>
                  <td>{formatDate(exception.scheduled_date)}</td>
                  <td>{formatDate(exception.actual_date)}</td>
                  {/* `undefined`, never null, or React would render a literal title="null". */}
                  <td className="comp-notes-cell" title={exception.note ?? undefined}>
                    {exception.note ?? '—'}
                  </td>
                  <td className="row-actions">
                    <BusyButton
                      type="button"
                      className="button"
                      aria-label={`Delete the exception for ${formatDate(exception.scheduled_date)}`}
                      disabled={busy}
                      data-delete
                      onClick={() => remove(exception)}
                    >
                      Delete
                    </BusyButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form
        ref={formRef}
        className="comp-form"
        onChangeCapture={() => {
          setError(null)
          saveState.clearError()
        }}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <label>
          Scheduled date
          <input
            id="comp-exception-scheduled"
            className="field-input"
            type="date"
            value={form.scheduled_date}
            onChange={(e) => set('scheduled_date')(e.target.value)}
          />
        </label>
        <label>
          Actual date
          <input
            id="comp-exception-actual"
            className="field-input"
            type="date"
            value={form.actual_date}
            onChange={(e) => set('actual_date')(e.target.value)}
          />
        </label>
        <label className="span-2">
          Exception note
          <input
            id="comp-exception-note"
            className="field-input"
            // The column's own width (the router's max_length).
            maxLength={200}
            value={form.note}
            onChange={(e) => set('note')(e.target.value)}
          />
        </label>
        <div className="comp-form-actions">
          <SaveButton type="submit" className="button button-primary" state={saveState} inert={busy && saveState.status !== 'saving'}>
            Add exception
          </SaveButton>
          <SaveStatus state={saveState} />
          <FeedBanner error={error} />
        </div>
      </form>
    </section>
  )
}
