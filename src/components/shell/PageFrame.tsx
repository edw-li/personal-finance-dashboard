import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import PageSkeleton from '../PageSkeleton'
import { CASCADE_WINDOW_MS, useStagger } from '../useStagger'
import { MOTION_MS } from '../../theme/motion'
import '../panels.css'
import '../meters.css'
import './shell.css'
import { framePartProps } from './pageFrameParts'

// One component owns the top of every page and its lifecycle states (2026-09-03 shell
// spec §5). Pages keep their own state and hand a `resource` summary here; the frame
// decides what that means on screen, identically everywhere:
//   loading, no data   → header · scope row · skeleton
//   error, no data     → header · scope row · alert with Retry
//   ready              → children (dimmed while `busy`)
//   ready + error      → children + one stale line with Retry
// The sticky block (view strip over the scope row) pins; the hairline appears only while it is stuck.
export interface PageResource {
  status: 'loading' | 'ready' | 'error'
  error?: string | null
  /** Revalidating while data is on screen. */
  busy?: boolean
  /** Painted from the snapshot cache — charts read it to skip the entrance animation. */
  fromCache?: boolean
  retry?: () => void
}

/** Derived from the skeleton itself, so the two can never drift apart. */
export type PageSkeletonSpec = ComponentProps<typeof PageSkeleton>

interface PageFrameContextValue {
  fromCache: boolean
  /** performance.now() at the frame's first render. Feed gates its card cascade on it (2026-09-13
   *  polish §2.5): a payload landing within CASCADE_WINDOW_MS of this is the page's arrival, a
   *  later one is a revisit. -Infinity outside a frame, so nothing ever cascades there. */
  mountedAt: number
}

const PageFrameContext = createContext<PageFrameContextValue>({
  fromCache: false,
  mountedAt: Number.NEGATIVE_INFINITY,
})

/** `fromCache` for charts rendered inside a frame; false outside one. */
export function usePageFrame(): PageFrameContextValue {
  return useContext(PageFrameContext)
}

const DEFAULT_SKELETON: PageSkeletonSpec = { tiles: 4, cards: [{ span: 12, height: 320 }] }

export default function PageFrame({
  title,
  actions,
  subheader,
  scopeRow,
  sections,
  resource,
  skeleton = DEFAULT_SKELETON,
  children,
}: {
  title: ReactNode
  /** Right side of the title row — the page's primary action lives here, never in the scope row. */
  actions?: ReactNode
  /** Under the title row: page-local status lines (Portfolio's refresh result). */
  subheader?: ReactNode
  /** The sticky row's content — a ScopeBar (Plan 1b) or any page-specific controls. Absent → no row. */
  scopeRow?: ReactNode
  /** The page's view switcher (a LocalSectionNav), rendered INSIDE the sticky block as its first
   *  row — strip first (which view), scope row second (for which period/owner). One placement
   *  for all ten tabbed pages (2026-09-13 polish §3). */
  sections?: ReactNode
  resource: PageResource
  /** Ghost layout while loading with no data. */
  skeleton?: PageSkeletonSpec
  children: ReactNode
}) {
  const sentinelRef = useRef<HTMLDivElement>(null)
  const scopeRef = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)
  // Inline JSX is a new object on every parent render; keying the effects on mere presence
  // avoids a disconnect/observe cycle per render. Either slot makes the sticky block exist.
  const hasScopeBlock = sections !== undefined || scopeRow !== undefined

  // The sentinel sits one pixel above the sticky row; once it scrolls out, the row is
  // pinned. Guarded for jsdom and old browsers: without the observer the row simply never
  // shows its hairline.
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || !hasScopeBlock || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      // A batched callback carries several entries; only the newest describes now.
      const last = entries[entries.length - 1]
      if (last) setStuck(!last.isIntersecting)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasScopeBlock])

  // Fixed at mount through a lazy initializer: a bare performance.now() in render is impure (the
  // react-hooks purity rule rejects it as a useRef argument), and a ref written from an effect
  // could not be read into the context value without a render-time ref read.
  const [mountedAt] = useState(() => performance.now())

  const hasData = resource.status === 'ready'
  // Whether this mount is an arrival: a payload the reader has not seen, on a page they have
  // just come to. Decided once, in the render that first has the payload, so the attribute is
  // on the body for that payload's first paint and a later revalidation cannot turn a cached
  // paint into one. meters.css reads it: the bars beside a chart sweep in while the chart draws,
  // and never again. It lapses with the cascade window (a feed landing inside it still joins),
  // because a CSS animation restarts whenever its element is shown again, and a meter that
  // swept on every tab switch would be a tic, not an entrance.
  const [arrival, setArrival] = useState<'waiting' | 'fresh' | 'over'>('waiting')
  // Whether the refresh in flight is the one the page ARRIVED with: a first visit painted from
  // another page's answer (api/pageSnapshots) is revalidating as its charts draw themselves in.
  // The busy dim over that entrance would veil the arrival and then lift partway through it, so it
  // is held for that one refresh, until it is answered or the arrival has lapsed. A refresh the
  // reader starts afterwards (a month, a scope) dims at once, arrival window or not.
  const [arrivedBusy, setArrivedBusy] = useState(false)
  if (hasData && arrival === 'waiting') {
    setArrival(resource.fromCache === true ? 'over' : 'fresh')
    setArrivedBusy(resource.fromCache !== true && resource.busy === true)
  }
  if (arrivedBusy && (resource.busy !== true || arrival === 'over')) setArrivedBusy(false)
  useEffect(() => {
    if (arrival !== 'fresh') return
    // A feed may join the cascade until the window closes; one that lands at its very end still
    // gets its whole sweep.
    const timer = window.setTimeout(() => setArrival('over'), CASCADE_WINDOW_MS + MOTION_MS.arrive * 1.5)
    return () => window.clearTimeout(timer)
  }, [arrival])
  // The cascade is the PAYLOAD's, not the skeleton's: tagging waits for `ready`, so the
  // groups measured are the real cards at the positions they actually occupy.
  const bodyRef = useStagger<HTMLDivElement>(hasData)

  // How far down the viewport the content actually becomes visible (2026-09-05 spec §4). The
  // reveal's view() timelines measure against the scrollport, but this row is pinned over its
  // top edge, so a card scrolled back up was already fully bright by the time it emerged from
  // under the row and the top-edge mirror was never seen. panels.css insets both timelines by
  // this variable; the value is MEASURED, never assumed, because the row's height is the sum
  // of the density setting, the chips the page put in it and whether they wrapped.
  // A ref write in an effect, not state: nothing renders from it, and a setState here would
  // re-render every page on every reflow of a row that only CSS reads.
  useEffect(() => {
    const body = bodyRef.current
    const row = scopeRef.current
    // No row (or no ResizeObserver — jsdom, old browsers) leaves the property unset, and the
    // `var(--sticky-inset, 0px)` fallback in panels.css is exactly the right answer for both.
    if (body === null || row === null || typeof ResizeObserver === 'undefined') return
    const write = () => body.style.setProperty('--sticky-inset', `${row.offsetHeight}px`)
    write()
    const observer = new ResizeObserver(write)
    observer.observe(row)
    return () => {
      observer.disconnect()
      // The next page's row is a different height and its effect has not run yet; clearing on
      // the way out means a stale inset can never outlive the row it was measured from.
      body.style.removeProperty('--sticky-inset')
    }
  }, [hasScopeBlock, bodyRef])
  const showSkeleton = resource.status === 'loading'
  const showErrorOnly = resource.status === 'error'
  const staleError = hasData && resource.error ? resource.error : null
  // A fresh object here would re-render every chart reading the context on each render.
  const context = useMemo(
    () => ({ fromCache: resource.fromCache === true, mountedAt }),
    [resource.fromCache, mountedAt],
  )

  return (
    <PageFrameContext.Provider value={context}>
      <header className="page-frame-header">
        <h1>{title}</h1>
        {actions !== undefined && <div className="page-frame-actions">{actions}</div>}
      </header>
      {subheader !== undefined && <div className="page-frame-subheader">{subheader}</div>}
      {hasScopeBlock && (
        <>
          <div ref={sentinelRef} className="page-frame-sentinel" aria-hidden="true" />
          {/* The sentinel, the is-stuck hairline and the --sticky-inset measurement all describe
              THIS element, so the strip lives inside it (2026-09-13 polish §3) and every reveal
              timeline, scrim and InfoHint flip keeps measuring the right box. */}
          <div ref={scopeRef} className={`page-frame-scope${stuck ? ' is-stuck' : ''}`} {...framePartProps('scope')}>
            {sections !== undefined && <div className="page-frame-sections">{sections}</div>}
            {scopeRow !== undefined && <div className="page-frame-scope-row">{scopeRow}</div>}
          </div>
        </>
      )}
      {/* The content region, and the only part of the page that animates in (2026-09-05
          spec §2): the title row and the scope row above are identical on every page and the
          eye is already on them, so they appear at once. ONE wrapper around all three
          lifecycle branches, not one per branch — the entrance then runs once per page mount
          instead of replaying when the skeleton gives way to the payload. */}
      <div className="page-frame-body" ref={bodyRef} data-arrival={arrival === 'fresh' ? 'fresh' : undefined} {...framePartProps('body')}>
        {/* The whole spec, spread: PageSkeleton owns the defaults, so a prop added there reaches
            every page without a second forwarding list to keep in step. */}
        {showSkeleton && <PageSkeleton {...skeleton} />}
        {showErrorOnly && (
          <div className="error-banner" role="alert">
            {resource.error ?? 'Something went wrong.'}{' '}
            {resource.retry !== undefined && (
              <button type="button" className="button" onClick={resource.retry}>
                Retry
              </button>
            )}
          </div>
        )}
        {hasData && (
          <>
            {staleError !== null && (
              <p className="page-frame-stale" role="status">
                Showing earlier data — {staleError}
                {resource.retry !== undefined && (
                  <button type="button" className="button" onClick={resource.retry}>
                    Retry
                  </button>
                )}
              </p>
            )}
            {/* Dimmed while its figures are being refreshed, except for the refresh the page
                arrived with (arrivedBusy, above). */}
            <div className={`loading-dim${resource.busy && !arrivedBusy ? ' is-loading' : ''}`}>{children}</div>
          </>
        )}
      </div>
    </PageFrameContext.Provider>
  )
}
