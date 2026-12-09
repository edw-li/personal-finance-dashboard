import type { RefObject } from 'react'

/**
 * A delete's caret destination once its form opens on demand (2026-12-08 manage tabs redesign spec
 * §1.2; 2026-12-09 dialog surfaces spec D10). useRecordFeedback's last fallback is the form's submit
 * button, and a delete never lands there: closed, the form is parked out of the page where it cannot
 * take the caret; and it never shows when a delete runs — an empty list no longer opens it (D10), and
 * a delete cannot be pressed under an open dialog (the page is inert). So the "+ New …" slot, always
 * under the list, stands in for any destination inside the form. Evaluated when useDeleteWithUndo
 * asks — after the reload has committed — like `next` itself.
 */
export function insetFocusAfter(
  next: () => HTMLElement | null,
  formRef: RefObject<HTMLElement | null>,
  slotRef: RefObject<HTMLElement | null>,
): () => HTMLElement | null {
  return () => {
    const target = next()
    const form = formRef.current
    return target !== null && form !== null && form.contains(target) ? slotRef.current : target
  }
}
