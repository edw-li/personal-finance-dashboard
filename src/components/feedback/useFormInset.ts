import { useCallback, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useEscapeCancel } from './reveal'

// The list first, the form on demand (2026-12-08 manage tabs redesign spec §1.2): a manage card's
// add/edit <form>, drawn as a .form-inset under its list, opens from a "+ New …" slot (FormAddSlot).
// The form never unmounts — closed is the `hidden` attribute on it — so its state, its refs and the
// listeners bound to it stay exactly where the page keeps them.

export interface FormInsetOptions {
  /** The form element. In add mode Escape inside it closes the inset; an edit keeps the page's own
   *  Escape-cancel, so the two never both run. */
  formRef: RefObject<HTMLElement | null>
  /** A row is in edit (the page's editingId is set). The inset shows for as long as it lasts, so an
   *  Edit that commits its flag in a flushSync finds the form on screen for its reveal. */
  editing: boolean
  /** The list has LOADED and holds no rows: the form is the view's empty state, so it shows — and
   *  stays open once the first row lands. Pass false while the list is still loading. */
  empty: boolean
  /** Mount open (Paycheck's Apply mount). */
  initiallyOpen?: boolean
}

export interface FormInset {
  /** The inset shows: opened for adding, a row in edit, or an empty list. The form's `hidden` is
   *  `!shown`, and the slot's row hides while it is true. */
  shown: boolean
  /** Add mode with a list to go back to: the foot offers Close, and Escape closes. */
  closable: boolean
  /** Open for adding, committed before it returns, so a reveal or a focus right after it finds the
   *  form on screen. */
  open: () => void
  /** Hide the inset — its draft stays as typed — and put focus on the slot. */
  close: () => void
  /** The slot's button: Close and the delete fallbacks focus it. */
  slotRef: RefObject<HTMLButtonElement | null>
  formRef: RefObject<HTMLElement | null>
}

export function useFormInset({ formRef, editing, empty, initiallyOpen = false }: FormInsetOptions): FormInset {
  const [opened, setOpened] = useState(initiallyOpen || empty)
  // An empty list latches the inset open (React's adjust-state-while-rendering idiom), so the first
  // add does not close the form under the caret when the list stops being empty.
  if (empty && !opened) setOpened(true)
  const slotRef = useRef<HTMLButtonElement | null>(null)
  const shown = opened || editing || empty
  const closable = shown && !editing && !empty
  const open = useCallback(() => {
    flushSync(() => setOpened(true))
  }, [])
  const close = useCallback(() => {
    flushSync(() => setOpened(false))
    slotRef.current?.focus()
  }, [])
  useEscapeCancel(formRef, close, closable)
  return { shown, closable, open, close, slotRef, formRef }
}
