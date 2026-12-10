import { useEffect, type RefObject } from 'react'

// One dismissal contract for every anchored popover (2026-09-13 polish §11 — the pattern
// ChartExportMenu hand-rolled): a pointerdown outside BOTH the surface and its trigger closes,
// Escape closes and hands focus back to the trigger, and nothing is listening while the popover is
// shut. Escape is caught in the CAPTURE phase on document: DetailPanelProvider's own Escape handler
// is a bubble-phase document listener registered long before any page popover mounts, and it yields
// only to an event that is already defaultPrevented — capture is what puts this handler in front of
// it regardless of mount order. The trigger is exempt from "outside" so a click on it while open
// runs the caller's own toggle once, instead of a close here and a re-open there.

// The popovers open right now, by their triggers: one entry added as a popover starts listening, removed as it stops.
const openPopovers = new Set<{ trigger: RefObject<HTMLElement | null> }>()

/** Whether a popover that dismisses this way is open in a dialog right now — its trigger inside the dialog layer —
 *  read at the moment it matters, never rendered from. The dialog layer reads it as a press begins (2026-12-09
 *  dialog polish spec §4.1): a press outside such a popover closes that popover, as Escape does, and nothing more
 *  — it is never also a press on the dim, nor on the dialog's ‹ or ×. A popover the page left open under the dim
 *  does not count: the press closes it too, and still reaches the dialog. It is still open when the layer reads
 *  it: React's handler on the portal's container (<body>) runs before this hook's listener on the document. */
export function popoverOpen(): boolean {
  for (const popover of openPopovers) if (popover.trigger.current?.closest('.dialog-layer')) return true
  return false
}

export function usePopoverDismiss(
  open: boolean,
  onClose: () => void,
  triggerRef: RefObject<HTMLElement | null>,
  surfaceRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!open) return
    const popover = { trigger: triggerRef }
    openPopovers.add(popover)
    const onPointerDown = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (surfaceRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      onClose()
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      openPopovers.delete(popover)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, onClose, triggerRef, surfaceRef])
}
