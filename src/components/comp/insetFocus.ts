import type { RefObject } from 'react'

/**
 * A delete's caret destination once its form opens on demand (2026-12-08 manage tabs redesign spec
 * §1.2; 2026-12-09 dialog surfaces spec D10). useRecordFeedback's last fallback is the form's submit
 * button. A closed form is hidden — parked in the dialog layer's holder, where it cannot take the
 * caret — so the "+ New …" slot, always under the list, stands in for it; an empty list no longer opens
 * the form either (D10). A form that shows is inside its open dialog, the page under it inert, so its
 * submit stays the destination: the one place the caret can go when a refused Undo is pressed on a
 * toast over the dialog, or a reload lands with the caret lost. The form's own `hidden` tells the two
 * apart (spec §10.1, C7). Evaluated when useDeleteWithUndo asks — after the reload has committed —
 * like `next` itself.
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
