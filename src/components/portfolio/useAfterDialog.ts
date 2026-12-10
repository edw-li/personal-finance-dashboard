import { useCallback, useLayoutEffect, useRef } from 'react'
import { useDetailPanel } from '../details/DetailPanelProvider'

/** Hold each `land` while `up`, and run them in the layout effects of the commit in which it goes false — at once
 *  when it is not up. `dropOn` going true drops what is held: the reader has moved on. */
function useHeldWhile(up: boolean, dropOn = false): (land: () => void) => void {
  // The layer as of the last commit, for the handlers that ask.
  const upNow = useRef(up)
  const held = useRef<Array<() => void>>([])
  const dropNow = useRef(dropOn)

  // Declared first, so it runs first: a commit that drops never lands what it drops.
  useLayoutEffect(() => {
    if (dropOn && !dropNow.current) held.current = []
    dropNow.current = dropOn
  }, [dropOn])

  // The layer let go: what waited for it lands now, ahead of the provider's own layout effect.
  useLayoutEffect(() => {
    upNow.current = up
    if (up) return
    const waiting = held.current
    held.current = []
    for (const land of waiting) land()
  }, [up])

  return useCallback((land: () => void) => {
    if (upNow.current) held.current.push(land)
    else land()
  }, [])
}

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
  return useHeldWhile(useDetailPanel()?.dialogOpen ?? false)
}

/**
 * What the reader should SEE land — a row brought into view, its flash — waits longer than the caret (2026-12-09
 * dialog polish spec §2.2): until nothing of the dialog layer is on screen, the closed dialog's exit copy included
 * while it fades or holds its success beat (`dialogShown`). A flash under that copy would play unseen, and a
 * reveal would move the page behind its scrim. The caret never waits for it: it lands on `dialogOpen`, once, in
 * the commit that closes the layer (useAfterDialog). Run in the layout effects of the commit the copy goes in; at
 * once when nothing of the layer is shown, or with no provider.
 */
export function useAfterDialogShown(): (show: () => void) => void {
  const panel = useDetailPanel()
  // A dialog that opens while a show waits — the reader pressed Enter on the row's Edit during the beat — drops it:
  // a reveal or a flash played once that dialog has gone would belong to nothing the reader just did.
  return useHeldWhile(panel?.dialogShown ?? false, panel?.dialogOpen ?? false)
}
