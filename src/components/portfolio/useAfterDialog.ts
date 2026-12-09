import { useCallback, useLayoutEffect, useRef } from 'react'
import { useDetailPanel } from '../details/DetailPanelProvider'

/**
 * A landing on the page that waits for the dialog layer (2026-12-09 dialog surfaces spec §10.1, I1): the
 * caret back on a row's toggle, a row's Set price, a card's trigger. While a dialog is open the page
 * under it is inert and refuses the caret, and a page-owned dialog's `onClose`, Cancel and Save all
 * run while it still is — so `afterDialog(land)` holds `land` until the commit in which the provider
 * reports no dialog open, and runs it in that commit's layout effects. They run before the provider's
 * own (a child's first), so its hand-back to the dialog's `returnTo` finds the caret already settled
 * on the page and leaves it there. With no dialog open — or no provider (tests, embeds) — `land` runs
 * at once, as the inline editors' handlers always did.
 *
 * useRecordFeedback.focusRow keeps the same rule for a saved row's Edit; this is it for any element.
 */
export function useAfterDialog(): (land: () => void) => void {
  const dialogOpen = useDetailPanel()?.dialogOpen ?? false
  // The layer as of the last commit, for the handlers that ask.
  const openNow = useRef(dialogOpen)
  const held = useRef<Array<() => void>>([])

  // The dialog layer closed: what waited for it lands now, ahead of the provider's own layout effect.
  useLayoutEffect(() => {
    openNow.current = dialogOpen
    if (dialogOpen) return
    const waiting = held.current
    held.current = []
    for (const land of waiting) land()
  }, [dialogOpen])

  return useCallback((land: () => void) => {
    if (openNow.current) held.current.push(land)
    else land()
  }, [])
}
