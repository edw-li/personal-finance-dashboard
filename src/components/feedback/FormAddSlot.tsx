import { flushSync } from 'react-dom'
import BusyButton from './BusyButton'
import { blurActiveInside, revealEditor } from './reveal'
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

interface FormInsetDiscardProps {
  inset: FormDialog
  /** The add form holds a draft: the very condition the page passes its slot's `draftKept`. */
  draft: boolean
  /** What the form is, for its accessible name: "new card" → "Discard draft — new card" (BracketForm's
   *  idiom). A page holds several forms, and the bare words would not say whose draft goes. */
  what: string
  /** The page's own empty-form reset — the one its successful add runs — which also clears the form's
   *  refusal and its save state's. */
  onDiscard: () => void
}

/** The comp review's "Discard draft", in an add form's foot after Close (2026-12-09 dialog polish spec §5):
 *  only in add mode, and only while the form holds a draft its slot would call kept. A press throws the
 *  draft away with the page's own reset — no confirm, as it is an explicit button — keeps the dialog open,
 *  and puts the caret where the dialog opens it (its focusOnOpen, else the first field). While a save runs
 *  it goes quiet, as Close does, and stays put: an add that lands empties its form while the reload still
 *  runs (Accounts, Settings categories, Household), and a button holding the caret must not take it to
 *  <body> as it goes (BusyButton's rule). It leaves with the dialog's close, or once the save is done. */
export function FormInsetDiscard({ inset, draft, what, onDiscard }: FormInsetDiscardProps) {
  const { closable, busy, formRef } = inset
  if (!closable || (!draft && !busy)) return null
  const discard = () => {
    const field = inset.dialogProps.initialFocus
    // The caret leaves first: a box holding it writes its text into the draft that is ending (an
    // AmountInput commits as it blurs, D16), and this button, gone with the draft, never holds it as it goes.
    blurActiveInside(formRef)
    // The reset lands before the caret moves back in: the field takes it already emptied (an AmountInput
    // keeps the value it was focused on, for Escape to restore), and the reset has the last word.
    flushSync(onDiscard)
    // A page's reset may put the caret in a field itself, before its own state lands (the credit cards'
    // resetForm does): that field lets go of it here, its emptied value committing nothing, so the focus
    // below arrives afresh, after the reset.
    blurActiveInside(formRef)
    revealEditor(formRef.current, typeof field === 'string' ? field : undefined)
  }
  return (
    <BusyButton type="button" className="button" inert={busy} onClick={discard}>
      Discard draft<span className="visually-hidden"> — {what}</span>
    </BusyButton>
  )
}
