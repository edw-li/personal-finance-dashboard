import { useLayoutEffect, useRef } from 'react'
import { SaveButton } from '../feedback/SaveButton'
import { SaveStatus } from '../feedback/SaveStatus'
import type { SaveState } from '../feedback/useSaveState'
import { revealEditor, useEscapeCancel } from '../feedback/reveal'
import type { CalendarDirection, CalendarRecurrence, PersonOut } from '../../types/api'
import AmountInput from '../AmountInput'
import { FeedBanner } from '../shell/Feed'

/** The custom-event form's boxes. The form IS the body a save sends, so every field the PATCH
 *  replaces has a box here even when the form does not show it (a one-off's `until`). '' = unset. */
export interface EventFields {
  date: string
  label: string
  detail: string
  person: string // '' = Household; a tag is always deliberate
  amount: string
  direction: CalendarDirection
  recurrence: CalendarRecurrence
  until: string
}

export interface AddEventFormProps {
  mode: 'add' | 'edit'
  fields: EventFields
  onField: <K extends keyof EventFields>(key: K) => (value: EventFields[K]) => void
  /** Primary first, then by id — the page orders them. One person → no picker. */
  people: PersonOut[]
  error: string | null
  saveState: SaveState
  onSave: () => void
  onCancel: () => void
  /** Bumped by the page each time it opens the form: the caret lands in it again, even in a form
   *  that was already standing. */
  focusTick: number
  /** Where the form stands: the event dialog (fluid columns, its verbs the dialog's sticky foot) or
   *  the page's card (tests and embeds, where the shell provides no dialog layer). */
  hosted: 'dialog' | 'card'
}

// The add/edit form (2026-09-03 calendar spec §8), lifted out of the page so the SAME element can
// stand in the event dialog (2026-12-09 dialog surfaces §4 #11) or in the fallback card. It owns no
// state: the fields, the error and every verb are the page's; this is the boxes and two buttons.
export default function AddEventForm({
  mode,
  fields,
  onField,
  people,
  error,
  saveState,
  onSave,
  onCancel,
  focusTick,
  hosted,
}: AddEventFormProps) {
  const formRef = useRef<HTMLFormElement>(null)
  // In the card, Escape inside the form cancels it. In the dialog the provider's Escape is the only
  // one: it asks the page to cancel, and holds while the save is in flight.
  useEscapeCancel(formRef, onCancel, hosted === 'card')
  // The caret lands in the form each time the page opens it: the date box to add, the title to edit
  // (selected, ready to retype). On mount — in the dialog the form mounts only once its host stands in
  // the dialog body, so the caret lands there — and on every reopen while it stands. A DOM call, no state.
  useLayoutEffect(() => {
    revealEditor(formRef.current, mode === 'edit' ? '#cal-event-title' : '#cal-event-date')
  }, [mode, focusTick])
  return (
      <form ref={formRef} className={`cal-form${hosted === 'dialog' ? ' cal-form-dialog' : ''}`} onSubmit={(event) => { event.preventDefault(); onSave() }}>
        <label className="cal-form-field">
          Date
          <input
            type="date"
            id="cal-event-date"
            className="field-input cal-form-input"
            value={fields.date}
            onChange={(e) => onField('date')(e.target.value)}
          />
        </label>
        <label className="cal-form-field">
          Title
          <input
            className="field-input cal-form-input"
            id="cal-event-title"
            value={fields.label}
            maxLength={120}
            onChange={(e) => onField('label')(e.target.value)}
          />
        </label>
        <label className="cal-form-field cal-form-note">
          Note (optional)
          <input
            className="field-input cal-form-input"
            value={fields.detail}
            maxLength={300}
            onChange={(e) => onField('detail')(e.target.value)}
          />
        </label>
        {people.length > 1 && (
          <label className="cal-form-field">
            Person
            <select
              className="field-input cal-form-input"
              value={fields.person}
              onChange={(e) => onField('person')(e.target.value)}
            >
              <option value="">Household</option>
              {people.map((person) => (
                <option key={person.id} value={String(person.id)}>
                  {person.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="cal-form-field">
          Amount (optional)
          <AmountInput
            id="cal-event-amount"
            kind="money"
            className="cal-form-input"
            value={fields.amount}
            onValueChange={onField('amount')}
            aria-label="Amount (optional)"
            placeholder="$0.00"
          />
        </label>
        <label className="cal-form-field">
          Direction
          <select
            className="field-input cal-form-input"
            value={fields.direction}
            onChange={(e) => onField('direction')(e.target.value as CalendarDirection)}
          >
            <option value="neutral">No direction</option>
            <option value="in">Money in</option>
            <option value="out">Money out</option>
          </select>
        </label>
        <label className="cal-form-field">
          Repeats
          <select
            className="field-input cal-form-input"
            value={fields.recurrence}
            onChange={(e) => onField('recurrence')(e.target.value as CalendarRecurrence)}
          >
            <option value="none">Never</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="yearly">Yearly</option>
          </select>
        </label>
        {fields.recurrence !== 'none' && (
          <label className="cal-form-field">
            Until (optional)
            <input
              id="cal-event-until"
              type="date"
              className="field-input cal-form-input"
              value={fields.until}
              onChange={(e) => onField('until')(e.target.value)}
            />
          </label>
        )}
        {/* In the dialog, its sticky foot: Save and its status always on screen. */}
        <div className={`cal-form-actions${hosted === 'dialog' ? ' dialog-foot' : ''}`}>
        <FeedBanner error={error} />
        <SaveButton type="submit" className="button button-primary" state={saveState}
          aria-disabled={fields.label.trim() === '' || fields.date === '' || undefined}>
          {mode === 'add' ? 'Save event' : 'Save changes'}
        </SaveButton>
        {error === null && <SaveStatus state={saveState} />}
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
        </div>
      </form>
  )
}
