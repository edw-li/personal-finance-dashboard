/**
 * Return focus brings its target into view (2026-12-09 dialog polish spec §2.2, D32).
 *
 * When a dialog closes, the provider hands the caret back with `preventScroll` — a focus that scrolled
 * would yank the page by the browser's own rule. But the page may have scrolled under the dialog (§2.1),
 * or a save may have reflowed it, so the target can now be off screen (batch 3's §10.8), or under what
 * stands over the page's edges. Once the caret is on it, a target not fully inside the visible band is
 * brought in by the least distance (`block: 'nearest'`; smooth, or instant under reduced motion). A
 * target already inside the band never moves the page.
 *
 * The visible band is the window less what covers the page:
 * - at the top, the larger of html's `scroll-padding-top` (the scrim's band, panels.css; none under reduced
 *   motion) and the bottom of a pinned scope row (shell.css `.page-frame-scope`: sticky at the top, opaque,
 *   `--sticky-inset` tall), measured as InfoHint measures it;
 * - at the bottom, the top of the guide companion where it stands fixed over the target's column (its
 *   bottom sheet at ≤ 1250px, guideCompanion.css, or its paused card).
 *
 * The one scroll borrows reveal.ts's idiom (`revealEditor`): a target that states no scroll margin of its
 * own takes `calc(var(--sticky-inset, 0px) + 0.75rem)` above, and the covered bottom plus 0.75rem below,
 * for the call only.
 *
 * A target inside a dialog is left alone: its dialog's body is its scroller, and scrollIntoView would
 * scroll every scrolling ancestor, the page under the scrim included (reveal.ts's rule).
 */
import { prefersReducedMotion } from '../useReducedMotion'

/** The sticky scope row (shell.css), pinned over the page's top while the page scrolls. */
const SCOPE_ROW = '.page-frame-scope'
/** The guide's follow-along panel: a fixed bottom sheet at ≤ 1250px, a fixed card when paused. */
const COMPANION = '.guide-companion'
/** reveal.ts's FALLBACK_MARGIN_TOP: clear of the scope row, which PageFrame measures into --sticky-inset. */
const MARGIN_TOP = 'calc(var(--sticky-inset, 0px) + 0.75rem)'
/** The air reveal.ts keeps below a revealed form. */
const AIR = '0.75rem'

const unset = (margin: string | undefined) => margin === undefined || margin === '' || margin === '0px'

/** Where the page shows from: html's scroll-padding-top, or lower, the bottom of a pinned scope row. */
function bandTop(target: HTMLElement): number {
  let top = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
  for (const row of document.querySelectorAll(SCOPE_ROW)) {
    // A target in the row itself is on it, not under it.
    if (row.contains(target)) continue
    const box = row.getBoundingClientRect()
    // Pinned: stuck at the window's top, or pushed past it at its page's end. A row still in the flow
    // covers nothing, and an empty one (not rendered) neither.
    if (box.height > 0 && box.top <= 1 && box.bottom > top) top = box.bottom
  }
  return top
}

/** Where the page shows to: the window's bottom, or the top of the guide companion standing fixed over
 *  the target's column. Its wide-window column stands beside the page, never over it. */
function bandBottom(target: HTMLElement, rect: DOMRect): number {
  let bottom = window.innerHeight
  for (const panel of document.querySelectorAll(COMPANION)) {
    if (panel.contains(target) || getComputedStyle(panel).position !== 'fixed') continue
    const box = panel.getBoundingClientRect()
    if (box.height > 0 && box.left < rect.right && box.right > rect.left && box.top < bottom) bottom = box.top
  }
  return bottom
}

export function bringIntoView(target: HTMLElement): void {
  // jsdom has no scrollIntoView.
  if (typeof target.scrollIntoView !== 'function') return
  if (target.closest('.dialog-layer') !== null) return
  const rect = target.getBoundingClientRect()
  // Not rendered (display: none): there is nothing to show.
  if (rect.width === 0 && rect.height === 0) return
  const bottom = bandBottom(target, rect)
  if (rect.top >= bandTop(target) && rect.bottom <= bottom) return
  const computed = getComputedStyle(target)
  const own = { top: target.style.scrollMarginTop, bottom: target.style.scrollMarginBottom }
  if (unset(computed.scrollMarginTop)) target.style.scrollMarginTop = MARGIN_TOP
  if (unset(computed.scrollMarginBottom)) {
    const covered = Math.max(0, Math.round(window.innerHeight - bottom))
    target.style.scrollMarginBottom = covered > 0 ? `calc(${covered}px + ${AIR})` : AIR
  }
  target.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
  // The scroll's end is fixed at the call, so the borrowed margins go straight back (reveal.ts).
  target.style.scrollMarginTop = own.top
  target.style.scrollMarginBottom = own.bottom
}
