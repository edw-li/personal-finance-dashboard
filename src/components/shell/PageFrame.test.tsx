import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PageFrame, { usePageFrame } from './PageFrame'
import { framePartSelector } from './pageFrameParts'
import { CASCADE_WINDOW_MS } from '../useStagger'
import { MOTION_MS } from '../../theme/motion'

afterEach(() => {
  cleanup()
  // Every test here stubs IntersectionObserver; restore it so a stub can never leak.
  vi.unstubAllGlobals()
  // …and one test spies on HTMLElement.prototype.offsetHeight, which every later file in the
  // same worker would otherwise inherit.
  vi.restoreAllMocks()
})

// jsdom has no IntersectionObserver; PageFrame must degrade to "never stuck".
type IOCallback = (entries: { isIntersecting: boolean }[]) => void
let observers: IOCallback[] = []
let disconnects: ReturnType<typeof vi.fn>[] = []
beforeEach(() => {
  observers = []
  disconnects = []
  vi.stubGlobal(
    'IntersectionObserver',
    vi.fn((cb: IOCallback) => {
      // One disconnect spy per constructed observer, so tests can count teardowns.
      const disconnect = vi.fn()
      disconnects.push(disconnect)
      return { observe: () => observers.push(cb), disconnect, unobserve: () => {} }
    }),
  )
})

function CacheProbe() {
  const { fromCache, mountedAt } = usePageFrame()
  return (
    <>
      <span data-testid="cache">{String(fromCache)}</span>
      <span data-testid="mounted">{String(mountedAt)}</span>
    </>
  )
}

describe('PageFrame', () => {
  it('renders the title row with actions, the subheader and children when ready', () => {
    render(
      <PageFrame
        title="Net worth"
        actions={<button>Enter month</button>}
        subheader={<p>as of Sep 2026</p>}
        resource={{ status: 'ready' }}
      >
        <p>body</p>
      </PageFrame>,
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Net worth' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Enter month' })).toBeTruthy()
    expect(screen.getByText('as of Sep 2026')).toBeTruthy()
    expect(screen.getByText('body')).toBeTruthy()
    expect(document.querySelector('.page-frame-scope')).toBeNull()
    // The entrance animates the content region ONLY: the title row and the scope row
    // appear at once, so neither may sit inside the wrapper (2026-09-05 spec §2).
    const body = document.querySelector('.page-frame-body')
    expect(body?.textContent).toContain('body')
    expect(document.querySelector('.page-frame-body .page-frame-header')).toBeNull()
  })

  it('loading with no data: header, scope row and the skeleton — no children', () => {
    render(
      <PageFrame
        title="Portfolio"
        scopeRow={<span>scope</span>}
        resource={{ status: 'loading' }}
        skeleton={{ tiles: 3, strip: true, cards: [{ span: 12, height: 200 }] }}
      >
        <p>body</p>
      </PageFrame>,
    )
    expect(screen.getByText('scope')).toBeTruthy()
    expect(screen.getByRole('status', { name: '' }).textContent).toBe('Loading…')
    expect(document.querySelectorAll('.stat-tile')).toHaveLength(3)
    // The whole spec reaches PageSkeleton: a prop the frame forgets to forward is a ghost the
    // page asked for and never gets — the owner strip's box would go missing on net worth.
    expect(document.querySelector('.skeleton-strip')).toBeTruthy()
    expect(screen.queryByText('body')).toBeNull()
  })

  it('error with no data: an alert with the message and Retry', () => {
    const retry = vi.fn()
    render(
      <PageFrame title="Taxes" resource={{ status: 'error', error: 'boom', retry }}>
        <p>body</p>
      </PageFrame>,
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('boom')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('body')).toBeNull()
  })

  it('error with data on screen: children stay and a stale line names it', () => {
    render(
      <PageFrame title="Spending" resource={{ status: 'ready', error: 'offline', retry: () => {} }}>
        <p>body</p>
      </PageFrame>,
    )
    expect(screen.getByText('body')).toBeTruthy()
    expect(screen.getByText(/Showing earlier data — offline/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('busy dims the body and fromCache reaches the context', () => {
    render(
      <PageFrame title="Overview" resource={{ status: 'ready', busy: true, fromCache: true }}>
        <CacheProbe />
      </PageFrame>,
    )
    expect(document.querySelector('.loading-dim.is-loading')).toBeTruthy()
    expect(screen.getByTestId('cache').textContent).toBe('true')
  })

  // Code review 11: other shell code finds the scope row and the body by a named data attribute —
  // a contract — never by the class names the stylesheet owns.
  it('names its scope row and its body for the shell code that has to find them', () => {
    render(
      <PageFrame title="Net worth" scopeRow={<span>scope</span>} resource={{ status: 'ready' }}>
        <p>body</p>
      </PageFrame>,
    )
    expect(document.querySelector(framePartSelector('scope'))).toBe(document.querySelector('.page-frame-scope'))
    expect(document.querySelector(framePartSelector('body'))).toBe(document.querySelector('.page-frame-body'))
  })

  it('the scope row gains is-stuck when its sentinel leaves the viewport', () => {
    render(
      <PageFrame title="Net worth" scopeRow={<span>scope</span>} resource={{ status: 'ready' }}>
        <p>body</p>
      </PageFrame>,
    )
    const row = document.querySelector('.page-frame-scope') as HTMLElement
    expect(row.classList.contains('is-stuck')).toBe(false)
    // act(): the observer callback is not a React event, so its setState is only flushed here.
    act(() => observers.forEach((cb) => cb([{ isIntersecting: false }])))
    expect(row.classList.contains('is-stuck')).toBe(true)
    act(() => observers.forEach((cb) => cb([{ isIntersecting: true }])))
    expect(row.classList.contains('is-stuck')).toBe(false)
  })

  it('a batched observer callback reads the newest entry, not the oldest', () => {
    render(
      <PageFrame title="Net worth" scopeRow={<span>scope</span>} resource={{ status: 'ready' }}>
        <p>body</p>
      </PageFrame>,
    )
    const row = document.querySelector('.page-frame-scope') as HTMLElement
    act(() => observers.forEach((cb) => cb([{ isIntersecting: true }, { isIntersecting: false }])))
    expect(row.classList.contains('is-stuck')).toBe(true)
  })

  it('observes the sentinel once per scope row and disconnects on unmount', () => {
    const view = render(
      <PageFrame title="Net worth" scopeRow={<span>scope</span>} resource={{ status: 'ready' }}>
        <p>body</p>
      </PageFrame>,
    )
    expect(disconnects).toHaveLength(1)
    // scopeRow is inline JSX — a new object on every parent render. Keying the effect on
    // its presence keeps one observer alive instead of churning one per render.
    view.rerender(
      <PageFrame
        title="Net worth"
        scopeRow={<span>scope</span>}
        resource={{ status: 'ready', busy: true }}
      >
        <p>body</p>
      </PageFrame>,
    )
    expect(disconnects).toHaveLength(1)
    expect(disconnects[0]).not.toHaveBeenCalled()
    view.unmount()
    expect(disconnects[0]).toHaveBeenCalledTimes(1)
  })

  it('without IntersectionObserver the scope row still renders and is never stuck', () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    expect(() =>
      render(
        <PageFrame title="Net worth" scopeRow={<span>scope</span>} resource={{ status: 'ready' }}>
          <p>body</p>
        </PageFrame>,
      ),
    ).not.toThrow()
    expect(screen.getByText('scope')).toBeTruthy()
    // The only casualty is the hairline; the row itself is still there.
    expect(document.querySelector('.page-frame-scope')).toBeTruthy()
    expect(document.querySelector('.page-frame-scope.is-stuck')).toBeNull()
  })

  // The scroll-linked reveal's view() timelines measure against the viewport, whose top is
  // covered by this very row: without the inset a card scrolled back into view is already
  // fully bright when it emerges from under it (2026-09-05 spec §4).
  it('writes the sticky row height onto the body, and re-reads it when the row reflows', () => {
    let notify: (() => void) | null = null
    vi.stubGlobal(
      'ResizeObserver',
      vi.fn((cb: () => void) => ({
        observe: () => { notify = cb },
        disconnect: () => {},
        unobserve: () => {},
      })),
    )
    // jsdom lays nothing out, so the row's box is the one thing that has to be faked.
    let rowHeight = 57
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains('page-frame-scope') ? rowHeight : 0
    })
    render(
      <PageFrame title="Net worth" scopeRow={<span>scope</span>} resource={{ status: 'ready' }}>
        <p>body</p>
      </PageFrame>,
    )
    const body = document.querySelector<HTMLElement>('.page-frame-body')
    expect(body?.style.getPropertyValue('--sticky-inset')).toBe('57px')
    // The density toggle rescales the root font and the row grows with no re-render at all.
    rowHeight = 71
    act(() => notify?.())
    expect(body?.style.getPropertyValue('--sticky-inset')).toBe('71px')
  })

  it('leaves the inset unset when the page declares no scope row', () => {
    vi.stubGlobal('ResizeObserver', vi.fn(() => ({ observe: () => {}, disconnect: () => {}, unobserve: () => {} })))
    render(
      <PageFrame title="Overview" resource={{ status: 'ready' }}>
        <p>body</p>
      </PageFrame>,
    )
    // Absent, not '0px': the CSS fallback in view(var(--sticky-inset, 0px) 0px) is the same
    // answer, and one source for it means one place to be wrong.
    expect(
      document.querySelector<HTMLElement>('.page-frame-body')?.style.getPropertyValue('--sticky-inset'),
    ).toBe('')
  })

  it('without ResizeObserver the body still renders and simply carries no inset', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    expect(() =>
      render(
        <PageFrame title="Net worth" scopeRow={<span>scope</span>} resource={{ status: 'ready' }}>
          <p>body</p>
        </PageFrame>,
      ),
    ).not.toThrow()
    expect(
      document.querySelector<HTMLElement>('.page-frame-body')?.style.getPropertyValue('--sticky-inset'),
    ).toBe('')
  })

  it('the stale line is a status region, so it is announced without stealing focus', () => {
    render(
      <PageFrame title="Spending" resource={{ status: 'ready', error: 'offline' }}>
        <p>body</p>
      </PageFrame>,
    )
    expect(screen.getByText(/Showing earlier data — offline/).getAttribute('role')).toBe('status')
  })

  // One sticky place for the view switcher (2026-09-13 polish §3): the strip renders INSIDE the
  // element the sentinel, the is-stuck hairline and the --sticky-inset measurement already
  // describe, as its first row, so every reveal timeline and InfoHint flip keeps working.
  it('renders the sections slot inside the sticky block, ahead of the scope row', () => {
    render(
      <PageFrame
        title="Net worth"
        sections={<nav aria-label="Net worth views">tabs</nav>}
        scopeRow={<span>scope</span>}
        resource={{ status: 'ready' }}
      >
        <p>body</p>
      </PageFrame>,
    )
    const block = document.querySelector('.page-frame-scope') as HTMLElement
    expect(block.children).toHaveLength(2)
    expect(block.children[0].className).toBe('page-frame-sections')
    expect(block.children[0].textContent).toBe('tabs')
    expect(block.children[1].className).toBe('page-frame-scope-row')
    expect(block.children[1].textContent).toBe('scope')
    expect(document.querySelector('.page-frame-sentinel')).toBeTruthy()
    // Still outside the animated content region.
    expect(document.querySelector('.page-frame-body .page-frame-scope')).toBeNull()
  })

  it('a page with only a sections strip still gets the sticky block, its sentinel and its inset', () => {
    let notify: (() => void) | null = null
    vi.stubGlobal(
      'ResizeObserver',
      vi.fn((cb: () => void) => ({ observe: () => { notify = cb }, disconnect: () => {}, unobserve: () => {} })),
    )
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('page-frame-scope') ? 43 : 0
    })
    render(
      <PageFrame title="Taxes" sections={<nav>tabs</nav>} resource={{ status: 'ready' }}>
        <p>body</p>
      </PageFrame>,
    )
    expect(document.querySelector('.page-frame-scope > .page-frame-sections')).toBeTruthy()
    expect(document.querySelector('.page-frame-scope-row')).toBeNull()
    expect(document.querySelector('.page-frame-sentinel')).toBeTruthy()
    expect(document.querySelector<HTMLElement>('.page-frame-body')?.style.getPropertyValue('--sticky-inset')).toBe('43px')
    expect(notify).not.toBeNull()
  })

  it('the sections strip is sticky-tracked like the scope row: is-stuck follows the sentinel', () => {
    render(
      <PageFrame title="Taxes" sections={<nav>tabs</nav>} resource={{ status: 'ready' }}>
        <p>body</p>
      </PageFrame>,
    )
    const block = document.querySelector('.page-frame-scope') as HTMLElement
    act(() => observers.forEach((cb) => cb([{ isIntersecting: false }])))
    expect(block.classList.contains('is-stuck')).toBe(true)
  })

  it('records performance.now() at mount in its context; outside a frame it is -Infinity', () => {
    vi.spyOn(performance, 'now').mockReturnValue(4321)
    render(
      <PageFrame title="Comp" resource={{ status: 'ready' }}>
        <CacheProbe />
      </PageFrame>,
    )
    expect(screen.getByTestId('mounted').textContent).toBe('4321')
    cleanup()
    render(<CacheProbe />)
    expect(screen.getByTestId('mounted').textContent).toBe('-Infinity')
  })

  // The meters beside a chart sweep in with it (meters.css) — once, for a payload the reader has
  // not seen. The body says so with an attribute, and stops saying so when the cascade window is
  // over, because a CSS animation would otherwise replay every time a tab showed its meters again.
  describe('data-arrival', () => {
    const body = () => document.querySelector<HTMLElement>(framePartSelector('body'))
    const frame = (resource: Parameters<typeof PageFrame>[0]['resource']) => (
      <PageFrame title="Paycheck" resource={resource}><p>body</p></PageFrame>
    )

    it('marks a fresh payload, and lets the mark lapse once the cascade window has passed', () => {
      vi.useFakeTimers()
      try {
        render(frame({ status: 'ready' }))
        expect(body()?.dataset.arrival).toBe('fresh')
        // Still fresh at the end of the window: a feed that joins the cascade last gets its sweep.
        act(() => { vi.advanceTimersByTime(CASCADE_WINDOW_MS) })
        expect(body()?.dataset.arrival).toBe('fresh')
        act(() => { vi.advanceTimersByTime(MOTION_MS.arrive * 1.5) })
        expect(body()?.hasAttribute('data-arrival')).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it('never marks a payload painted from cache — not even when it is revalidated fresh', () => {
      const { rerender } = render(frame({ status: 'ready', fromCache: true }))
      expect(body()?.hasAttribute('data-arrival')).toBe(false)
      rerender(frame({ status: 'ready', fromCache: false }))
      expect(body()?.hasAttribute('data-arrival')).toBe(false)
    })

    // A first visit painted from another page's answer is revalidating as it arrives (busy, not
    // from cache). The dim would veil the charts drawing themselves in, so it waits for the arrival
    // to lapse; a refresh still out by then dims as any other does.
    it('holds the busy dim back for the refresh the page arrived with, and applies it if that refresh outlasts the arrival', () => {
      vi.useFakeTimers()
      try {
        render(frame({ status: 'ready', busy: true }))
        expect(body()?.dataset.arrival).toBe('fresh')
        expect(document.querySelector('.loading-dim.is-loading')).toBeNull()
        act(() => { vi.advanceTimersByTime(CASCADE_WINDOW_MS + MOTION_MS.arrive * 1.5) })
        expect(body()?.hasAttribute('data-arrival')).toBe(false)
        expect(document.querySelector('.loading-dim.is-loading')).toBeTruthy()
      } finally {
        vi.useRealTimers()
      }
    })

    it('dims at once for a refresh that starts after the page arrived, even inside the arrival window', () => {
      // The arriving refresh is answered…
      const { rerender } = render(frame({ status: 'ready', busy: true }))
      rerender(frame({ status: 'ready', busy: false }))
      expect(body()?.dataset.arrival).toBe('fresh')
      expect(document.querySelector('.loading-dim.is-loading')).toBeNull()
      // …and the reader picks another month straight away: that refresh is theirs, and it dims.
      rerender(frame({ status: 'ready', busy: true }))
      expect(body()?.dataset.arrival).toBe('fresh')
      expect(document.querySelector('.loading-dim.is-loading')).toBeTruthy()
    })

    it('dims a page that arrived idle as soon as it refreshes, and a cached paint that is revalidating', () => {
      const { rerender, unmount } = render(frame({ status: 'ready' }))
      rerender(frame({ status: 'ready', busy: true }))
      expect(document.querySelector('.loading-dim.is-loading')).toBeTruthy()
      unmount()
      render(frame({ status: 'ready', fromCache: true, busy: true }))
      expect(document.querySelector('.loading-dim.is-loading')).toBeTruthy()
    })

    it('waits through the skeleton and marks the render that first has the payload', () => {
      const { rerender } = render(frame({ status: 'loading' }))
      // The skeleton is drawn in the same body; it is not an arrival.
      expect(body()?.hasAttribute('data-arrival')).toBe(false)
      rerender(frame({ status: 'ready' }))
      expect(body()?.dataset.arrival).toBe('fresh')
      // A background refresh that is answered from cache later does not take the mark back early.
      rerender(frame({ status: 'ready', fromCache: true, busy: true }))
      expect(body()?.dataset.arrival).toBe('fresh')
    })
  })
  it('forwards a tiles object to the skeleton, so a page can reserve a delta-less row', () => {
    render(
      <PageFrame title="Credit cards" resource={{ status: 'loading' }} skeleton={{ tiles: { count: 4, delta: false } }}>
        <p>body</p>
      </PageFrame>,
    )
    expect(document.querySelectorAll('.stat-tile.skeleton-tile-bare')).toHaveLength(4)
    expect(document.querySelector('.skeleton-delta')).toBeNull()
  })
})
