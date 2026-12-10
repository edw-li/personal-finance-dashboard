import { useEffect, type RefObject } from 'react'

// One dismissal contract for every anchored popover (2026-09-13 polish §11 — the pattern
// ChartExportMenu hand-rolled): a pointerdown outside BOTH the surface and its trigger closes,
// Escape closes and hands focus back to the trigger, and nothing is listening while the popover is
// shut. Escape is caught in the CAPTURE phase on document: DetailPanelProvider's own Escape handler
// is a bubble-phase document listener registered long before any page popover mounts, and it yields
// only to an event that is already defaultPrevented — capture is what puts this handler in front of
// it regardless of mount order. The trigger is exempt from "outside" so a click on it while open
// runs the caller's own toggle once, instead of a close here and a re-open there.

// The popovers open right now, whoever opened them: up as one starts listening, down as it stops.
let openPopovers = 0

/** Whether any popover that dismisses this way is open right now — read at the moment it matters, never
 *  rendered from. The dialog layer reads it as a press begins (2026-12-09 dialog polish spec §4.1): a press
 *  outside an open popover closes that popover, as Escape does, and nothing more — it is never also a press
 *  on the dim. It is still up when the layer reads it: React's handler on the portal's container (<body>)
 *  runs before this hook's listener on the document closes the popover. */
export function popoverOpen(): boolean {
  return openPopovers > 0
}

export function usePopoverDismiss(
  open: boolean,
  onClose: () => void,
  triggerRef: RefObject<HTMLElement | null>,
  surfaceRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!open) return
    openPopovers += 1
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
      openPopovers -= 1
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, onClose, triggerRef, surfaceRef])
}
