import type { RefObject } from 'react'

/**
 * A delete's caret destination once its form is an inset (2026-12-08 manage tabs redesign spec
 * §1.2). useRecordFeedback's last fallback is the form's submit button; while the inset is closed
 * that button is hidden and cannot take the caret, so the "+ New …" slot — shown exactly then —
 * stands in. A list the delete emptied shows the inset (useFormInset's `empty`), so there the
 * submit stays the destination it is today. Evaluated when useDeleteWithUndo asks — after the
 * reload has committed — like `next` itself.
 */
export function insetFocusAfter(
  next: () => HTMLElement | null,
  formRef: RefObject<HTMLElement | null>,
  slotRef: RefObject<HTMLElement | null>,
): () => HTMLElement | null {
  return () => {
    const target = next()
    const form = formRef.current
    return target !== null && form !== null && form.hidden && form.contains(target) ? slotRef.current : target
  }
}
