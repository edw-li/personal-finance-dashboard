import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import type { CalendarEvent } from '../../types/api'
import { formatDate } from '../../utils/format'
import Dialog from '../dialog/Dialog'
import { caretLost } from '../feedback/focusable'
import { SOURCE_COLORS, chipAmount } from './calendarView'
import { cashLine, summarize, toCents } from './cashflow'

export interface DayDrawerProps {
  day: string
  /** That day's VISIBLE events in cell order (the page sorts them). */
  events: CalendarEvent[]
  onClose: () => void
  onAddOnDay: (day: string) => void
  renderDetails: (event: CalendarEvent) => ReactNode
  /** Where the caret goes when the day closes — the page passes the day's cell, whichever opener was
   *  pressed. Read as the day opens. Default: the element focused then (the Dialog's). */
  returnTo?: RefObject<HTMLElement | null>
}

/** The dialog layer's entry for the day: one day is open at a time. */
const DAY_DIALOG_ID = 'calendar-day'

// The "+N more" / day-number surface (2026-09-03 calendar spec §7) as the day dialog (2026-12-09 dialog
// surfaces §8 P5): titled with the date, its count beneath, a cash line, every event as a row expanding
// to EventDetails, and "Add event on {date}" in the dialog's foot. A dialog of details: Escape, its ×
// ("Close the day") and a click outside all ask the PAGE to close it, and the page returns the caret to
// the grid cell. It mounts with the day and leaves with it.
export default function DayDrawer({
  day,
  events,
  onClose,
  onAddOnDay,
  renderDetails,
  returnTo,
}: DayDrawerProps) {
  const [open, setOpen] = useState<string | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  // A row's own verb can take its row away (Hide: the event leaves the day) or take itself away (Use the
  // estimate), and the caret with it. Under the modal dialog the page's own landing — the day's cell — is
  // out of reach, so the caret would rest on <body>: it comes back to the day dialog, as on open. Only
  // while this is the dialog on screen: covered by Your figure, its content waits in the hidden holder
  // and the caret is the provider's. A DOM call after each commit, no state.
  useLayoutEffect(() => {
    const dialog = contentRef.current?.closest<HTMLElement>('.dialog') ?? null
    if (dialog !== null && caretLost()) dialog.focus({ preventScroll: true })
  })

  return (
    <Dialog
      id={DAY_DIALOG_ID}
      open
      title={formatDate(day)}
      subtitle={`${events.length} ${events.length === 1 ? 'event' : 'events'}`}
      size="m"
      closeLabel="Close the day"
      returnTo={returnTo}
      onClose={onClose}
    >
      <div ref={contentRef} className="cal-day-dialog">
        <p className="cal-drawer-cash">{cashLine(summarize(events))}</p>
        <div className="cal-drawer-rows">
          {events.length === 0 && <p className="empty-note">Nothing on this day.</p>}
          {events.map((event) => {
            const isOpen = open === event.key
            return (
              <div key={event.key} className="cal-drawer-item">
                <button
                  type="button"
                  data-event-key={event.key}
                  data-custom-event-id={event.id ?? undefined}
                  className={`cal-drawer-row${event.done ? ' is-done' : ''}`}
                  aria-expanded={isOpen}
                  onClick={() => setOpen(isOpen ? null : event.key)}
                >
                  <span
                    className="cal-drawer-bar"
                    aria-hidden="true"
                    style={{ backgroundColor: SOURCE_COLORS[event.source] }}
                  />
                  <span className="cal-drawer-label">{event.label}</span>
                  <span className="cal-drawer-amount num">{chipAmount(event) ?? '—'}</span>
                  {event.basis === 'estimated' && event.amount !== null && toCents(event.amount) !== 0 && (
                    <span className="badge">est.</span>
                  )}
                </button>
                {isOpen && <div className="cal-drawer-expansion">{renderDetails(event)}</div>}
              </div>
            )
          })}
        </div>
        {/* The dialog's sticky foot: always on screen however many events the day holds. */}
        <div className="dialog-foot">
          <button type="button" className="button" aria-haspopup="dialog" onClick={() => onAddOnDay(day)}>
            Add event on {formatDate(day)}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
