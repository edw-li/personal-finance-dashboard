/**
 * A wheel over the dim scrolls the page (2026-12-09 dialog polish spec §2.1, D31).
 *
 * The lock stays: `lockDocumentScroll` keeps the document `overflow: hidden` while a dialog is open, so
 * the keyboard and touch cannot scroll the page, and a wheel over the dialog itself ends its chain at a
 * document that is not user-scrollable. Only a wheel over the dim (`.dialog-backdrop`) is handed on, and
 * by script: programmatic scrolling works under `overflow: hidden`. The page stays inert and dimmed; it
 * scrolls, and nothing in it can be clicked, hovered or focused.
 *
 * - Deltas are normalized: lines × 16px, pages × the window (its height down, its width across).
 * - `ctrlKey` is a pinch or browser zoom: left alone.
 * - Small deltas (under 50px: the stream a touchpad sends) scroll at once, while no smooth scroll is
 *   under way.
 * - Larger ones (a wheel notch) scroll smoothly toward an accumulated target, so notches that arrive
 *   mid-scroll add up instead of restarting from wherever the smooth scroll had got to. While that
 *   target stands, every delta joins it, small ones too: an instant scroll would abort the smooth one
 *   (CSSOM View) and count from wherever it had got to, so a wheel spinning free, or a touchpad mixing
 *   both sizes, would stop short and hitch. The target resets when the scroll ends (`scrollend`, or
 *   300ms without a wheel).
 * - Under reduced motion every wheel scrolls at once.
 * - Both axes: `deltaX` scrolls the page sideways where it can.
 *
 * Bound as the backdrop's `onWheel`. React binds wheel listeners as passive, which is right: this scrolls
 * the page and never needs `preventDefault`.
 */
import { prefersReducedMotion } from '../useReducedMotion'

/** The fields read: a DOM WheelEvent and React's synthetic one both carry them. */
export type WheelLike = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey'>

const LINE_PX = 16
const SMOOTH_FROM_PX = 50
const QUIET_MS = 300

/** The event's deltas in pixels. */
export function wheelDelta(event: WheelLike): { left: number; top: number } {
  // WheelEvent.DOM_DELTA_LINE = 1, DOM_DELTA_PAGE = 2: a page across is the window's width.
  if (event.deltaMode === 1) return { left: event.deltaX * LINE_PX, top: event.deltaY * LINE_PX }
  if (event.deltaMode === 2) return { left: event.deltaX * window.innerWidth, top: event.deltaY * window.innerHeight }
  return { left: event.deltaX, top: event.deltaY }
}

/** Within the document's scroll range: a target past either end would have to be wheeled back first. */
function clamp(value: number, scrollSize: number, clientSize: number): number {
  return Math.min(Math.max(0, scrollSize - clientSize), Math.max(0, value))
}

/** A handler with its own accumulated target. The app shares one (`wheelThrough`); tests make their own. */
export function createWheelThrough(): (event: WheelLike) => void {
  let target: { left: number; top: number } | null = null
  let quiet: number | undefined
  const settle = () => {
    target = null
    window.clearTimeout(quiet)
    quiet = undefined
    document.removeEventListener('scrollend', settle)
  }
  return (event) => {
    if (event.ctrlKey) return
    const { left, top } = wheelDelta(event)
    if (left === 0 && top === 0) return
    if (prefersReducedMotion()) {
      // At once, from wherever the page is: a smooth target left from before is stale.
      settle()
      window.scrollBy({ left, top, behavior: 'instant' })
      return
    }
    if (target === null && Math.max(Math.abs(left), Math.abs(top)) < SMOOTH_FROM_PX) {
      window.scrollBy({ left, top, behavior: 'instant' })
      return
    }
    // A notch, or any delta while a smooth scroll is under way: it joins the target.
    const root = document.documentElement
    const from = target ?? { left: window.scrollX, top: window.scrollY }
    target = {
      left: clamp(from.left + left, root.scrollWidth, root.clientWidth),
      top: clamp(from.top + top, root.scrollHeight, root.clientHeight),
    }
    window.scrollTo({ left: target.left, top: target.top, behavior: 'smooth' })
    window.clearTimeout(quiet)
    quiet = window.setTimeout(settle, QUIET_MS)
    // The root scroller's scrollend is fired at the document. Adding the same listener again is a no-op.
    document.addEventListener('scrollend', settle, { once: true })
  }
}

/** The dim's handler (DetailPanelProvider's `.dialog-backdrop`). */
export const wheelThrough = createWheelThrough()
