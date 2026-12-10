/**
 * Return focus brings its target into view (2026-12-09 dialog polish spec §2.2, D32).
 *
 * When a dialog closes, the provider hands the caret back with `preventScroll` — a focus that scrolled
 * would yank the page by the browser's own rule. But the page may have scrolled under the dialog (§2.1),
 * or a save may have reflowed it, so the target can now be off screen (batch 3's §10.8). Once the caret
 * is on it, a target not fully inside the visible band is brought in by the least distance
 * (`block: 'nearest'`): the viewport less the sticky band `html { scroll-padding-top }` already describes.
 * A target already in view never moves the page. Smooth, or instant under reduced motion.
 */
import { prefersReducedMotion } from '../useReducedMotion'

export function bringIntoView(target: Element): void {
  // jsdom has no scrollIntoView.
  if (typeof target.scrollIntoView !== 'function') return
  const rect = target.getBoundingClientRect()
  // Not rendered (display: none): there is nothing to show.
  if (rect.width === 0 && rect.height === 0) return
  const band = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
  if (rect.top >= band && rect.bottom <= window.innerHeight) return
  target.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
}
