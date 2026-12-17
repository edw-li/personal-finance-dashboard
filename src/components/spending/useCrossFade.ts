import { useLayoutEffect, useRef } from 'react'
import { prefersReducedMotion } from '../useReducedMotion'

const FADING = 'is-crossfading'

/** Fades an element's new content in whenever `key` changes (the old content is not faded out: it is
 *  replaced, and the new one rises from transparent). 2026-12-16 secondary tabs §6.2: the
 *  inspector's title and notes as the selection moves. It restarts a CSS animation (budgets.css
 *  `.is-crossfading`, on --t-xfade) rather than queueing one, so the latest content always wins; first
 *  paint and reduced motion change at once. The class stays on after the fade: it is inert once played. */
export function useCrossFade<T extends HTMLElement>(key: string) {
  const ref = useRef<T>(null)
  const shown = useRef(key)
  useLayoutEffect(() => {
    if (shown.current === key) return
    shown.current = key
    const element = ref.current
    if (element === null || prefersReducedMotion()) return
    element.classList.remove(FADING)
    // A reflow between off and on, so the browser starts the animation over instead of ignoring the toggle.
    void element.offsetWidth
    element.classList.add(FADING)
  }, [key])
  return ref
}
