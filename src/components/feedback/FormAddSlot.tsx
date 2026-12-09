import BusyButton from './BusyButton'
import type { FormDialog } from './useFormDialog'

interface FormAddSlotProps {
  /** The form's contract: its dialog (useFormDialog). */
  inset: FormDialog
  /** The slot's words, written out where the page uses it — "+ New card" — so the guide's label fence
   *  finds them in the source. "New", never "Add": every "Add …" name is already a submit button's. */
  label: string
  /** The add form holds an unsaved draft, kept while the inset is closed: the slot says so. */
  draftKept?: boolean
  /** The page's own reveal, run once the form is on screen. Without one, the dialog's own opening
   *  focus is the whole landing. */
  onOpen?: () => void
}

/** The dashed "+ New …" slot under a manage card's list (2026-12-08 manage tabs redesign spec §1.1).
 *  It always stays (2026-12-09 dialog surfaces spec §3.3): the form opens in its dialog, and the caret
 *  comes back to the slot when the dialog closes. */
export function FormAddSlot({ inset, label, draftKept = false, onOpen }: FormAddSlotProps) {
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { open, slotRef } = inset
  return (
    <div className="form-add-row">
      <button
        ref={slotRef}
        type="button"
        className="button form-add"
        aria-haspopup="dialog"
        onClick={() => {
          open()
          if (onOpen) onOpen()
        }}
      >
        {label}
        {draftKept ? ' · draft kept' : ''}
      </button>
    </div>
  )
}

interface FormInsetCloseProps {
  inset: FormDialog
  /** What the form is, for its accessible name: "new card" → "Close the new card form". A page can
   *  hold several insets, and a bare "Close" would not say which one it shuts. */
  what: string
}

/** The form's Close, in its foot (spec §1.2): only in add mode. It closes the dialog, keeps the
 *  draft, and puts focus on the slot. While a
 *  save runs it goes quiet the house way — BusyButton's `aria-disabled`, the press swallowed — never
 *  natively disabled, which would drop a caret left on it to <body>. */
export function FormInsetClose({ inset, what }: FormInsetCloseProps) {
  const { closable, busy, close } = inset
  if (!closable) return null
  return (
    <BusyButton type="button" className="button" aria-label={`Close the ${what} form`} inert={busy} onClick={close}>
      Close
    </BusyButton>
  )
}
