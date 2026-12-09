import { revealEditor } from './reveal'
import type { FormInset } from './useFormInset'

interface FormAddSlotProps {
  inset: FormInset
  /** What a press adds: the slot reads "+ New {thing}". "New", never "Add": every "Add …" name is
   *  already a submit button's. */
  thing: string
  /** The add form holds an unsaved draft, kept while the inset is closed: the slot says so. */
  draftKept?: boolean
  /** The page's own reveal, run once the inset is on screen. Without one, the form's first field
   *  takes focus and the form scrolls into view (revealEditor). */
  onOpen?: () => void
}

/** The dashed "+ New …" slot under a manage card's list (2026-12-08 manage tabs redesign spec §1.1).
 *  Its row hides while the inset shows: the inset stands in its place. */
export function FormAddSlot({ inset, thing, draftKept = false, onOpen }: FormAddSlotProps) {
  // Taken apart first: the hooks lint reads every member of an object that carries a ref as a ref.
  const { shown, open, slotRef, formRef } = inset
  return (
    <div className="form-add-row" hidden={shown}>
      <button
        ref={slotRef}
        type="button"
        className="button form-add"
        onClick={() => {
          open()
          if (onOpen) onOpen()
          else revealEditor(formRef.current)
        }}
      >
        + New {thing}
        {draftKept ? ' · draft kept' : ''}
      </button>
    </div>
  )
}
