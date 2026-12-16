// The height of a page's FIRST chart row on a tall window (2026-12-15 design idea 9). Charts had
// one fixed height, so on a 2560×1440 display a page such as Net worth ended near 840px and left
// close to half the screen blank. A chart that opts in keeps its configured height as the floor and
// grows with the window, by three rules at once:
//   - about 46% of the window's height, for a chart of the standard 360px (a shorter or taller
//     chart grows by the same number of pixels, so every opted-in page starts growing at the same
//     window height, about 783px, and a laptop-size window sees no change at all);
//   - never more than the page has blank: `reserve` is what the rest of the page needs, so growing
//     the chart can never be what makes a page that fitted the window start to scroll;
//   - never past the cap. Beyond it a time series turns steep and a handful of bars drift apart, and
//     the picture stops looking like itself.
// And only on a window at least 1280px wide. Under that the pages lay their cards out in one column
// and each needs more room than its reserve says (the reserves were measured from 1280px up), so a
// tall, narrow window, a tablet held upright, keeps the configured height.
//
// A number in pixels, not a CSS rule, on purpose: the page's skeleton reserves the very box the
// loaded card stands in (skeletonMetrics.ts), and both read this one figure.
// Only for a page that does not fill a tall window; a page that scrolls anyway keeps its heights.
import { useSyncExternalStore } from 'react'

/** The share of the window's height a 360px chart's plot takes between its floor and the cap. */
export const ROOMY_SHARE = 0.46
/** The chart height the share is measured against. */
export const ROOMY_BASE = 360
/** Where the plot stops growing. */
export const ROOMY_CAP = 660
/** The narrowest window a chart grows on. */
export const ROOMY_MIN_WIDTH = 1280

/** The plot height for a chart configured at `floor` px, on a page whose other content needs
 *  `reserve` px of the window (everything above and below the plot, with the page's bottom margin).
 *  `viewportWidth` is the window's width, where the caller knows it. */
export function roomyHeight(floor: number, reserve: number, viewportHeight: number, viewportWidth = ROOMY_MIN_WIDTH): number {
  if (!Number.isFinite(viewportHeight) || !(viewportWidth >= ROOMY_MIN_WIDTH)) return floor
  const growth = Math.min(
    viewportHeight * ROOMY_SHARE - ROOMY_BASE,
    viewportHeight - reserve - floor,
    ROOMY_CAP - floor,
  )
  return floor + Math.max(0, Math.round(growth))
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

/** `roomyHeight` kept in step with the window. The store's value is the HEIGHT, not the window's
 *  size: a resize that does not move it (a change of width on one side of 1280px, any height under
 *  the range where the chart grows or over the one where it has stopped) renders nothing. */
export function useRoomyHeight(floor: number, reserve: number): number {
  return useSyncExternalStore(
    subscribe,
    () => roomyHeight(floor, reserve, window.innerHeight, window.innerWidth),
    () => floor,
  )
}
