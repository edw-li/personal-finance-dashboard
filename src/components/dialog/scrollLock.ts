/**
 * The page holds still under a dialog (2026-12-09 dialog surfaces spec D7): the document scroller goes
 * `overflow: hidden` while any dialog is open. Nothing else: `html { scrollbar-gutter: stable }`
 * (index.css) keeps the gutter reserved under the lock, so nothing behind the scrim moves sideways,
 * and a padding to make up for the scrollbar would double the gutter (Firefox) — lane F1 decision C10.
 *
 * Returns the release, which puts the inline overflow back as it was. Calling it twice is harmless.
 */
export function lockDocumentScroll(): () => void {
  const root = document.documentElement
  const before = root.style.overflow
  root.style.overflow = 'hidden'
  let released = false
  return () => {
    if (released) return
    released = true
    root.style.overflow = before
  }
}
