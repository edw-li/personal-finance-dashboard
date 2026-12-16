import { useCallback, useLayoutEffect } from 'react'
import type { MouseEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { MOTION_MS } from '../../theme/motion'
import { prefersReducedMotion } from '../useReducedMotion'
import './figureTravel.css'

// The travelling figure (2026-12-15 design idea 5, step 2). Going from Overview to Net worth,
// Portfolio or Spending, the headline figure the reader was looking at moves to its place on the
// new page, so the page reads as a closer look at the same thing. The browser's View Transitions
// do the moving; nothing else about the navigation changes, and without them (or under reduced
// motion) the link is a plain one.
//
// Driven here rather than through React Router's `viewTransition` prop: that prop only acts under
// a data router (RouterProvider), and the app mounts a BrowserRouter, where it is accepted and
// ignored. Moving the app to a data router is a restructuring of its own; this module does the
// same thing for the few links that need it, and nothing else.

/** The switch for the whole of step 2. Off, every link is a plain navigation again (step 1's
 *  instant paint stays), no transition starts and no tile skips its count-up. */
export const TRAVELLING_FIGURE = true

/** Which page a headline figure belongs to. Overview's tile for it and the destination's first
 *  tile carry the same id (StatTile's `travel`). */
export type TravelId = 'net-worth' | 'portfolio' | 'spending'

const DESTINATIONS: Record<string, TravelId> = {
  '/net-worth': 'net-worth',
  '/portfolio': 'portfolio',
  '/spending': 'spending',
}

/** The attribute a tile's figure carries while it can travel (figureTravel.css never reads it). */
export const TRAVEL_ATTRIBUTE = 'data-figure-travel'
/** The attribute that gives the one captured figure its view-transition-name (figureTravel.css). */
export const TRAVELLING_ATTRIBUTE = 'data-figure-travelling'

/** How long the new page may take to commit before the browser stops holding the old picture.
 *  The chunk is fetched on pointer-down and the payload is seeded, so this is the rare slow case:
 *  past it the transition runs to whatever is on screen, and the page lands when it lands. */
const LANDING_WAIT_MS = MOTION_MS.page

/** The figure in flight: which tile it is for and the exact string it showed. A tile mounting
 *  under it with the same string is the figure arriving, and does not count up from zero. */
let arriving: { id: TravelId; text: string } | null = null
/** Called by the shell once the new location has committed (useFigureLanding). */
let landing: (() => void) | null = null

export function travelSupported(): boolean {
  return (
    TRAVELLING_FIGURE &&
    typeof document !== 'undefined' &&
    typeof document.startViewTransition === 'function' &&
    !prefersReducedMotion()
  )
}

/** StatTile's question at mount: is this tile's figure the one arriving, with this very string?
 *  A pure read, so it can sit in a useState initializer. */
export function figureArriving(id: TravelId | undefined, text: string): boolean {
  return id !== undefined && arriving !== null && arriving.id === id && arriving.text === text
}

function figuresFor(id: TravelId): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[${TRAVEL_ATTRIBUTE}="${id}"]`))
}

function inViewport(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect()
  return box.bottom > 0 && box.top < window.innerHeight && box.width > 0
}

/** Start the travel for a click on a link to `to`, if there is a figure to carry; otherwise leave
 *  the click to the link. Returns whether it took the navigation over. */
export function startFigureTravel(
  event: MouseEvent<HTMLAnchorElement>,
  to: string,
  navigate: (to: string) => void,
): boolean {
  // A modified or non-primary click opens elsewhere, and a handler before this one may already
  // have taken the click: either way it is the link's.
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return false
  if (!travelSupported()) return false
  const url = new URL(to, window.location.href)
  const id = DESTINATIONS[url.pathname]
  if (id === undefined || url.pathname === window.location.pathname) return false
  // Exactly one figure to name, and on screen: a figure scrolled out of view would fly in from
  // off the page, and two would make the name ambiguous at capture.
  const sources = figuresFor(id)
  if (sources.length !== 1 || !inViewport(sources[0])) return false
  const from = sources[0]
  const text = from.textContent ?? ''

  event.preventDefault()
  arriving = { id, text }
  // The old picture is captured on the browser's next frame, with this one element named.
  from.setAttribute(TRAVELLING_ATTRIBUTE, '')
  let named: HTMLElement | null = null
  const transition = document.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        let timer = 0
        let done = false
        const land = () => {
          if (done) return
          done = true
          window.clearTimeout(timer)
          // The old figure gives the name up before the new one takes it: one element at a time.
          from.removeAttribute(TRAVELLING_ATTRIBUTE)
          // A later click took over (its transition skips this one): resolve, and name nothing.
          if (landing !== land) return resolve()
          landing = null
          // The new figure travels only when it IS the figure: the same string, so a page opening
          // on another owner, month or a count-up never morphs one number into a different one.
          const target = figuresFor(id).find((element) => element !== from && element.textContent === text)
          if (target !== undefined) {
            target.setAttribute(TRAVELLING_ATTRIBUTE, '')
            named = target
          }
          resolve()
        }
        landing = land
        timer = window.setTimeout(land, LANDING_WAIT_MS)
        navigate(to)
      }),
  )
  const settle = () => {
    from.removeAttribute(TRAVELLING_ATTRIBUTE)
    named?.removeAttribute(TRAVELLING_ATTRIBUTE)
    if (arriving?.id === id && arriving.text === text) arriving = null
  }
  // A skipped transition (a second click mid-flight) rejects `ready`; the navigation still lands.
  transition.ready.catch(() => {})
  transition.finished.then(settle, settle)
  return true
}

/** The click handler for a link that may carry the headline figure: `onClick={(e) => travel(e, to)}`. */
export function useFigureTravel(): (event: MouseEvent<HTMLAnchorElement>, to: string) => void {
  const navigate = useNavigate()
  return useCallback(
    (event: MouseEvent<HTMLAnchorElement>, to: string) => {
      startFigureTravel(event, to, (path) => navigate(path))
    },
    [navigate],
  )
}

/** The shell's half: once the new location has committed (a layout effect, so the page's tiles
 *  are in the DOM and the browser has not painted), the new picture can be taken. */
export function useFigureLanding(pathname: string): void {
  useLayoutEffect(() => {
    landing?.()
  }, [pathname])
}
