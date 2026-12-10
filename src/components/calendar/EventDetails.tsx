import { useRef, useState } from 'react'
import BusyButton from '../feedback/BusyButton'
import { FIELDS } from '../feedback/reveal'
import Dialog from '../dialog/Dialog'
import { NavLink } from 'react-router-dom'
import type { CalendarEvent, CalendarOverrideBody } from '../../types/api'
import { canonicalAmount, isAmount } from '../../utils/amount'
import { formatCurrency, formatDate } from '../../utils/format'
import AmountInput from '../AmountInput'
import { EVENT_TYPE_LABELS, SOURCE_COLORS, hrefLabel, isDeadline } from './calendarView'

interface Props {
  event: CalendarEvent
  onEdit: (event: CalendarEvent) => void
  onDelete: (event: CalendarEvent) => void
  deleting: boolean
  /** Generated events only: the FULL override body (spec §13 — PUT is a full replace). */
  onOverride: (event: CalendarEvent, body: CalendarOverrideBody) => void | Promise<boolean>
  saving: boolean
}

/** What the server currently holds for this event — every button edits ONE field of it. */
function overlayOf(event: CalendarEvent): CalendarOverrideBody {
  return {
    done: event.done,
    hidden: event.hidden,
    note: event.note,
    amount: event.amount_overridden ? event.amount : null,
  }
}

/** What Your figure's boxes open on: the stored figure (none while the estimate stands) and the note. */
function figureSeedOf(event: CalendarEvent): { figure: string; note: string } {
  return { figure: event.amount_overridden ? (event.amount ?? '') : '', note: event.note ?? '' }
}

// The one details body (spec §7, §13), shared by the grid popover, the day dialog and the
// list expansion: type · date, label, amount with its basis, items, detail, the series, the
// note, then the verbs — Open, Edit/Delete for custom rows, Mark done / Hide / Your figure
// for generated ones.
export default function EventDetails({
  event,
  onEdit,
  onDelete,
  deleting,
  onOverride,
  saving,
}: Props) {
  const [figureOpen, setFigureOpen] = useState(false)
  const [figureBox, setFigureBox] = useState(event.amount_overridden ? (event.amount ?? '') : '')
  const [noteBox, setNoteBox] = useState(event.note ?? '')
  const figureButtonRef = useRef<HTMLButtonElement>(null)
  // Your figure is a dialog (2026-12-09 dialog surfaces spec §4 #12). Its close is the page's word —
  // Cancel, a confirmed save, or the dialog asking (×, Escape, Back to the day) — and the caret goes
  // back to the trigger as the dialog leaves (its returnTo): in the popover, which stays open under it
  // (D17), in the list's expansion, or in the day dialog once that is uncovered.
  const closeFigure = () => setFigureOpen(false)
  const generated = event.id === null
  const overlay = overlayOf(event)
  // Items that carry no money at all — the monthly reminder's pending parts (2026-09-23 spec §T6)
  // — list without an amount column: a column of dashes says nothing. A dash still marks ONE
  // unknown figure among known ones.
  const priced = event.items.some((item) => item.amount !== null)
  const figureValid = figureBox.trim() === '' || isAmount(figureBox, { expressions: false })
  // What Your figure's boxes held as it opened, kept from that open. A close keeps nothing — the next open
  // seeds them again — so what was typed over these is what a close loses. Kept, not read off the event: an
  // event that changes under the open dialog (the toast's Undo sits above the dim and reloads it) is no
  // typing of the reader's.
  const [openedOn, setOpenedOn] = useState(() => figureSeedOf(event))
  /** Closing Your figure now would lose typed input (2026-12-09 dialog polish spec §4.2, §5): its figure or its
   *  note differs from what the dialog opened on. Never while its save is on the wire. Its foot says
   *  "Unsaved changes" while this holds, and the dialog's `unsaved` is this same word. */
  const unsaved = figureOpen && !saving && (figureBox !== openedOn.figure || noteBox !== openedOn.note)

  const saveFigure = () => {
    if (!figureValid) return
    const amount = figureBox.trim() === '' ? null : canonicalAmount(figureBox, { expressions: false })
    const note = noteBox.trim() === '' ? null : noteBox.trim()
    const saved = onOverride(event, { ...overlay, amount, note })
    if (saved === undefined) closeFigure()
    else void saved.then((ok) => { if (ok) closeFigure() })
  }

  return (
    <div className="cal-event-details">
      <div className="cal-event-type">
        <span
          className="cal-legend-dot"
          style={{ backgroundColor: SOURCE_COLORS[event.source] }}
          aria-hidden="true"
        />
        {EVENT_TYPE_LABELS[event.type]} · {formatDate(event.date)}
      </div>
      <div className={`cal-event-label${event.done ? ' is-done' : ''}`}>{event.label}</div>
      <div className="cal-event-amount">
        {event.amount === null ? (
          <span className="cal-event-unknown">Amount unknown</span>
        ) : (
          <>
            <span className="num">
              {formatCurrency(event.amount)}
              {event.direction === 'neutral' ? '' : ` ${event.direction}`}
            </span>{' '}
            <span className="badge">{event.amount_overridden ? 'your figure' : event.basis}</span>
          </>
        )}
      </div>
      {event.items.length > 0 && (
        <ul className="cal-event-items">
          {event.items.map((item, index) => (
            // The INDEX leads the key: two grants can legitimately share a label and an
            // owner (the same refresh granted twice in a year), and a duplicate key would
            // drop one of the rows.
            <li key={`${index}-${item.label}-${item.person_id ?? ''}`}>
              {item.label}
              {priced && <span className="num">{item.amount === null ? '—' : formatCurrency(item.amount)}</span>}
              {item.detail !== null && ` · ${item.detail}`}
            </li>
          ))}
        </ul>
      )}
      {event.detail !== null && event.detail !== event.label && (
        <div className="cal-event-detail">{event.detail}</div>
      )}
      {/* 'none' is a real wire value, not an absence — only a real series says how it repeats. */}
      {event.recurrence !== null && event.recurrence !== 'none' && (
        <div className="cal-event-detail">
          Repeats {event.recurrence}
          {event.until !== null ? ` until ${formatDate(event.until)}` : ''}
        </div>
      )}
      {event.note !== null && <div className="cal-event-note">Note: {event.note}</div>}
      <div className="cal-event-actions">
        {event.href !== null && (
          <NavLink to={event.href} className="cal-event-open">
            Open {hrefLabel(event.href)} →
          </NavLink>
        )}
        {!generated && (
          <>
            <BusyButton type="button" className="button" aria-haspopup="dialog" onClick={() => onEdit(event)}>
              Edit
            </BusyButton>
            <BusyButton
              type="button"
              className="button"
              busy={deleting}
              onClick={() => onDelete(event)}
            >
              Delete
            </BusyButton>
          </>
        )}
        {generated && isDeadline(event) && (
          <BusyButton
            type="button"
            className="button"
            inert={saving}
            onClick={() => onOverride(event, { ...overlay, done: !event.done })}
          >
            {event.done ? 'Reopen' : 'Mark done'}
          </BusyButton>
        )}
        {generated && (
          <BusyButton
            type="button"
            className="button"
            inert={saving}
            onClick={() => onOverride(event, { ...overlay, hidden: !event.hidden })}
          >
            {event.hidden ? 'Unhide' : 'Hide'}
          </BusyButton>
        )}
        {/* Standing while its dialog is open: the caret comes back to it. Rendered BEFORE the dialog,
            whose returnTo it is (a ref is read as the dialog opens). */}
        {generated && (
          <BusyButton
            type="button"
            className="button"
            inert={saving}
            ref={figureButtonRef}
            aria-haspopup="dialog"
            onClick={() => {
              const seed = figureSeedOf(event)
              setFigureBox(seed.figure)
              setNoteBox(seed.note)
              setOpenedOn(seed)
              setFigureOpen(true)
            }}
          >
            Your figure
          </BusyButton>
        )}
        {generated && event.amount_overridden && (
          <BusyButton
            type="button"
            className="button"
            inert={saving}
            onClick={() => onOverride(event, { ...overlay, amount: null })}
          >
            Use the estimate
          </BusyButton>
        )}
      </div>
      {/* Mounted on open, small, a form: a click outside closes it as Escape does (D33, replacing D6),
          asking first when a typed figure or note would be lost (D35). The event's override in flight —
          this figure's save — holds it (busy). Its first field takes the caret (the amount box selects
          its figure on focus). Generated events only. Its Cancel stays live while an override is on the
          wire (this save, or a toast's Undo): a close made then is no save, so only a close that finds the
          override settled says "Saved" — the save's own, which commits with the page's `saving` going
          false (2026-12-09 dialog polish spec §6.1). */}
      {generated && (
        <Dialog
          id={`calendar-figure:${event.key}`}
          open={figureOpen}
          title={`Your figure — ${event.label}`}
          size="s"
          unsaved={unsaved}
          busy={saving}
          beat={!saving}
          returnTo={figureButtonRef}
          initialFocus={FIELDS}
          onClose={closeFigure}
        >
          <form
            className="cal-figure-form"
            onSubmit={(e) => {
              e.preventDefault()
              saveFigure()
            }}
          >
            <label>
              Amount you paid
              <AmountInput
                kind="money"
                value={figureBox}
                onValueChange={setFigureBox}
                aria-label="Amount you paid"
                placeholder="$0.00"
              />
            </label>
            <label>
              Note
              <input
                className="field-input cal-form-input"
                aria-label="Note"
                maxLength={300}
                value={noteBox}
                onChange={(e) => setNoteBox(e.target.value)}
              />
            </label>
            <BusyButton type="submit" className="button button-primary" busy={saving} inert={!figureValid}>
              Save figure
            </BusyButton>
            <BusyButton type="button" className="button" onClick={closeFigure}>
              Cancel
            </BusyButton>
            {/* SaveStatus's dirty line, beside Save (2026-12-09 dialog polish spec §5): this form has no save
                state of its own to say it. */}
            {unsaved && <span className="save-status save-status-dirty">Unsaved changes</span>}
          </form>
        </Dialog>
      )}
    </div>
  )
}
