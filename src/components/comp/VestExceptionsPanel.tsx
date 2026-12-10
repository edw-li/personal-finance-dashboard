import { useEffect, useRef, useState } from 'react'
import { ApiError, describeError } from '../../api/client'
import { createVestException, deleteVestException, fetchVestExceptions } from '../../api/comp'
import { undoBatch } from '../../api/lifecycle'
import Dialog from '../dialog/Dialog'
import BusyButton from '../feedback/BusyButton'
import { FormAddSlot, FormInsetClose, FormInsetDiscard } from '../feedback/FormAddSlot'
import { blurActiveInside } from '../feedback/reveal'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import { useDeleteWithUndo } from '../feedback/useDeleteWithUndo'
import { useFormDialog } from '../feedback/useFormDialog'
import InfoHint from '../InfoHint'
import { useRecordFeedback } from '../portfolio/useRecordFeedback'
import { useLatest } from '../reorder/useLatest'
import { FeedBanner } from '../shell/Feed'
import { useToast } from '../ToastProvider'
import type { VestDateExceptionCreate, VestDateExceptionOut } from '../../types/api'
import { formatDate } from '../../utils/format'
import { insetFocusAfter } from './insetFocus'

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
  // The list first, the form on demand in its own small dialog (2026-12-08 manage tabs redesign spec
  // §3.2; 2026-12-09 dialog surfaces spec §4 #2). It opens only from its slot — an empty list waits
  // behind the slot too (D10). This card adds and deletes only, so there is never an edit to show it;
  // Close, Escape and the dialog's × put it away with the draft kept. An add keeps it open for the
  // next entry, emptied (stayOpenAfterAdd). A save in flight holds Close, × and Escape, so its status
  // or refusal is never put away unread — the form's own save status, not the card's busy, which a
  // delete sets too.
  const dialog = useFormDialog({
    id: 'comp:exception-form',
    formRef,
    editing: false,
    status: saveState.status,
    stayOpenAfterAdd: true,
    title: 'New exception',
    size: 's',
  })
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown, slotRef } = dialog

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
      feedback.refuse(form.scheduled_date === '' ? '#comp-exception-scheduled' : '#comp-exception-actual')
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
            // the house order for a form that empties itself. The box it leaves is blurred first, as
            // every handler that moves the caret out of a field in a dialog does (spec D16).
            blurActiveInside(formRef)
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
      focusAfter: insetFocusAfter(feedback.focusAfterDelete(exception.id), formRef, slotRef),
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
                    {/* The buttons' flex row, as in the page's other tables: the cell stays a table
                        cell as tall as its row (CompPage.css). */}
                    <div className="comp-row-actions">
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
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {/* The slot under the list (2026-12-08 manage tabs redesign spec §3.2), rendered before the
          dialog whose caret comes back to it; the dialog's own opening puts the caret in the first box. */}
      <FormAddSlot inset={dialog} label="+ New exception" draftKept={feedback.dirty} />
      {/* The form in its dialog (2026-12-09 dialog surfaces spec §4 #2): kept mounted, so closed it
          waits in the dialog layer's holder with its draft, its ids and its own `hidden`. */}
      <Dialog {...dialog.dialogProps}>
        <form
          ref={formRef}
          className="form-inset comp-exception-form"
          hidden={!shown}
          onChangeCapture={() => {
            setError(null)
            saveState.clearError()
          }}
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          {/* The form grammar (spec §1.1, §1.3): a title row — hidden in the dialog, whose header
              carries its words — then the three boxes straight in the grid (one group needs no
              legend, the title names them), then the foot. */}
          <div className="form-inset-head">
            <h3 className="form-inset-title">New exception</h3>
          </div>
          <div className="form-fields">
            <label className="form-field">
              Scheduled date
              <input
                id="comp-exception-scheduled"
                className="field-input"
                type="date"
                value={form.scheduled_date}
                onChange={(e) => set('scheduled_date')(e.target.value)}
              />
            </label>
            <label className="form-field">
              Actual date
              <input
                id="comp-exception-actual"
                className="field-input"
                type="date"
                value={form.actual_date}
                onChange={(e) => set('actual_date')(e.target.value)}
              />
            </label>
            <label className="form-field form-field-wide">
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
          </div>
          {/* Every form's foot order (spec §1.4): the submit, Close in add mode, then the status
              text and any refusal. Each element is today's, unchanged. */}
          <div className="form-inset-foot">
            {/* The form stays open after an add (stayOpenAfterAdd): its Save says it saved itself, for the beat
                (2026-12-09 dialog polish spec §6.2). */}
            <SaveButton type="submit" className="button button-primary" state={saveState} beat inert={busy && saveState.status !== 'saving'}>
              Add exception
            </SaveButton>
            {/* Add mode's Close (spec §1.2), named for the form it shuts — "Close the new exception
                form". It puts the dialog away with the draft kept, the caret on the slot. */}
            <FormInsetClose inset={dialog} what="new exception" />
            {/* Discard draft (2026-12-09 dialog polish spec §5): for the draft the slot calls kept. The
                add's own empty form, its refusals cleared — a saved row's landing still waits for Close. */}
            <FormInsetDiscard
              inset={dialog}
              draft={feedback.dirty}
              what="new exception"
              onDiscard={() => {
                setForm(EMPTY)
                setError(null)
                saveState.clearError()
              }}
            />
            <SaveStatus state={saveState} />
            <FeedBanner error={error} />
          </div>
        </form>
      </Dialog>
    </section>
  )
}
