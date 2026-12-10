import { useCallback, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { DialogProps } from '../dialog/Dialog'
import { useLatest } from '../reorder/useLatest'
import { FIELDS } from './reveal'
import type { SaveStatusKind } from './useSaveState'

// The batch-2 inset contract, as a dialog (2026-12-09 dialog surfaces spec §3.3, amended §10.1). A
// manage card's add/edit <form> renders inside <Dialog {...dialogProps}> and opens from the same
// "+ New …" slot under its list. The form never unmounts: closed, it waits in the provider's hidden
// holder (keepMounted), still drawn with its own `hidden={!shown}` (review decision C7), so its state,
// its refs, its ids and the listeners bound to it stay exactly where the page keeps them.

export interface FormDialogOptions {
  /** The provider entry's id: "cards:card-form". */
  id: string
  formRef: RefObject<HTMLFormElement | null>
  /** A row is in edit (the page's editingId is set): the dialog shows, in edit mode. When the edit
   *  ends — saved, cancelled — the dialog closes. */
  editing: boolean
  /** Mount open (Paycheck's Apply mount). */
  initiallyOpen?: boolean
  /** The form's OWN save status (`saveState.status`; review decision C1, D15). An add that goes
   *  'saving' → 'saved' closes the dialog — the saved row's reveal, flash and focus are the
   *  confirmation; 'error' keeps it open with its refusal in the foot. */
  status: SaveStatusKind
  /** The form's own save is in flight: ×, Escape, the dim and Close hold. Default `status === 'saving'` —
   *  never a card-wide request count that deletes and reorders also raise. */
  busy?: boolean
  /** The form differs from what is stored: the same boolean the page's useSaveState reads. Default
   *  `status === 'dirty' || status === 'error'`. It counts during an edit only: a reader's close of an
   *  edit throws its changes away, so ×, Escape, the dim and Back ask "Discard your changes?" first
   *  (2026-12-09 dialog polish spec §4.2, D34, D35); an add's close keeps its draft (D9, "· draft kept"). */
  dirty?: boolean
  /** An add's save keeps the dialog open for the next entry (Vest exceptions). */
  stayOpenAfterAdd?: boolean
  /** The page's current words: "New card" / "Edit card". */
  title: string
  /** The mode words the inset head showed. */
  subtitle?: string
  size?: 's' | 'm' | 'l'
  /** ×, Escape and the dim during an edit: the page's own Cancel, which ends the edit (and with it the
   *  dialog) — once Discard answers the question, if the edit is unsaved. A page that declines keeps the
   *  dialog open (the entry is controlled, review decision I5). Without one, × goes quiet and Escape and
   *  the dim hold during an edit (review M-2): only the page's Save or Cancel ends it. */
  onCancelEdit?: () => void
  /** The field that takes the caret on open, '#card-name'; default the form's first field. Its text is
   *  selected, as revealEditor did inline (round 2, B): an Edit's loaded name, a kept draft. */
  focusOnOpen?: string
}

export interface FormDialog {
  /** Opened for adding, or a row in edit: the form's `hidden` is `!shown`. */
  shown: boolean
  /** Add mode: the foot offers Close (FormInsetClose). */
  closable: boolean
  /** A save is in flight: Close, × and Escape go quiet. */
  busy: boolean
  /** Open for adding, committed before it returns: the dialog is up and its field holds the caret. */
  open: () => void
  /** Put it away — the draft stays as typed — and put focus on the slot. */
  close: () => void
  /** The slot's button: the dialog returns the caret to it. */
  slotRef: RefObject<HTMLButtonElement | null>
  formRef: RefObject<HTMLFormElement | null>
  /** Spread onto <Dialog> around the form (keepMounted, unsaved during a changed edit, returnTo the slot).
   *  The dim closes it as Escape does (D33, replacing D6). */
  dialogProps: DialogProps
}

export function useFormDialog({
  id,
  formRef,
  editing,
  initiallyOpen = false,
  status,
  busy = status === 'saving',
  dirty,
  stayOpenAfterAdd = false,
  title,
  subtitle,
  size,
  onCancelEdit,
  focusOnOpen,
}: FormDialogOptions): FormDialog {
  const [opened, setOpened] = useState(initiallyOpen)
  // The two ends that close the dialog (review decision C1): an add's save going 'saving' → 'saved',
  // and an edit ending. Seen in the render that brings them — React's adjust-state-while-rendering
  // idiom — so the dialog lets go in the SAME commit: its <Dialog>'s close runs in that commit's
  // mutation phase, ahead of every layout and passive effect of it, and a page's own landing on the
  // saved row (declared before this hook or after it) finds the page live, not inert.
  const [seen, setSeen] = useState({ status, editing })
  if (seen.status !== status || seen.editing !== editing) {
    setSeen({ status, editing })
    const added = seen.status === 'saving' && status === 'saved' && !editing && !stayOpenAfterAdd
    const ended = seen.editing && !editing
    if (opened && (added || ended)) setOpened(false)
  }
  const slotRef = useRef<HTMLButtonElement | null>(null)
  const shown = opened || editing
  const closable = shown && !editing
  const open = useCallback(() => {
    flushSync(() => setOpened(true))
  }, [])
  const close = useCallback(() => {
    flushSync(() => setOpened(false))
    slotRef.current?.focus()
  }, [])
  // The provider asked — ×, Escape, the dim, Back, or the assistant's dock opening; after Discard, when an
  // edit was unsaved. Not flushed: the ask can come from inside a commit, and the provider hands the caret
  // to the slot once the dialog has left.
  const latest = useLatest({ editing, busy, onCancelEdit })
  const onClose = useCallback(() => {
    const now = latest.current
    if (now.busy) return
    if (now.editing) now.onCancelEdit?.()
    else setOpened(false)
  }, [latest])
  // An edit its page gives no cancel to (review M-2): × could only be ignored, so it goes quiet the house
  // way — aria-disabled, the press swallowed, Escape held — as it does while the save is in flight.
  const held = busy || (editing && onCancelEdit === undefined)
  // What a reader's close would throw away (D34): an edit's changes. An add's draft waits in the holder.
  const unsaved = editing && (dirty ?? (status === 'dirty' || status === 'error'))
  return {
    shown,
    closable,
    busy,
    open,
    close,
    slotRef,
    formRef,
    dialogProps: {
      id,
      open: shown,
      title,
      subtitle,
      size,
      keepMounted: true,
      busy: held,
      unsaved,
      returnTo: slotRef,
      onClose,
      initialFocus: focusOnOpen ?? FIELDS,
    },
  }
}
