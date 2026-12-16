import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import StatTile from '../StatTile'
import { formatCurrency } from '../../utils/format'
import {
  TRAVEL_ATTRIBUTE,
  TRAVELLING_ATTRIBUTE,
  TRAVELLING_FIGURE,
  useFigureLanding,
  useFigureTravel,
} from './figureTravel'

// The travelling figure (2026-12-15 design idea 5, step 2). jsdom has no View Transitions, so a
// fake stands in that records which elements carry the name at each of the browser's two
// captures: the old page's, before the update callback, and the new page's, after it.

const named = () => Array.from(document.querySelectorAll(`[${TRAVELLING_ATTRIBUTE}]`))

function Shell({ destinationValue }: { destinationValue: string }) {
  const { pathname } = useLocation()
  useFigureLanding(pathname)
  const travel = useFigureTravel()
  return (
    <Routes>
      <Route
        path="/"
        // Two different pages, as in the app: a shared position would let React reuse one tile's
        // DOM for the other, which the app's separate page components never do.
        element={
          <main className="overview">
            <StatTile hero travel="net-worth" label="Net worth" value="$1,234.00" />
            <NavLink to="/net-worth" onClick={(event) => travel(event, '/net-worth')}>
              Open net worth
            </NavLink>
          </main>
        }
      />
      <Route
        path="/net-worth"
        element={
          <section className="net-worth">
            <StatTile
              hero
              travel="net-worth"
              label="Net worth here"
              value={destinationValue}
              countUp={{ value: Number(destinationValue.replace(/[$,]/g, '')), format: formatCurrency }}
            />
          </section>
        }
      />
    </Routes>
  )
}

function renderShell(destinationValue = '$1,234.00') {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Shell destinationValue={destinationValue} />
    </MemoryRouter>,
  )
}

interface Fake {
  start: ReturnType<typeof vi.fn>
  captures: Element[][]
  finish: () => void
}

function installViewTransitions(): Fake {
  const fake: Fake = { start: vi.fn(), captures: [], finish: () => {} }
  fake.start.mockImplementation((update: () => Promise<void>) => {
    fake.captures.push(named())
    const done = Promise.resolve()
      .then(() => update())
      .then(() => {
        fake.captures.push(named())
      })
    const finished = done.then(() => new Promise<void>((resolve) => (fake.finish = resolve)))
    return { ready: done, updateCallbackDone: done, finished, skipTransition: () => {} }
  })
  Object.defineProperty(document, 'startViewTransition', { value: fake.start, configurable: true, writable: true })
  return fake
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  // jsdom lays nothing out; the figure has to be on screen to travel.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    top: 10, bottom: 40, left: 0, right: 100, width: 100, height: 30, x: 0, y: 10, toJSON: () => ({}),
  } as DOMRect)
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(document, 'startViewTransition')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('is switched on', () => {
  expect(TRAVELLING_FIGURE).toBe(true)
})

describe('with View Transitions', () => {
  it('names exactly one figure at each capture, the old page’s then the new page’s, and none after', async () => {
    const fake = installViewTransitions()
    // A count-up that would hold its first frame, so a tile that counted would show $0.00.
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    const { container } = renderShell()
    // At rest the figures carry their id, never the name.
    expect(container.querySelectorAll(`[${TRAVEL_ATTRIBUTE}="net-worth"]`)).toHaveLength(1)
    expect(named()).toHaveLength(0)
    const source = container.querySelector('.stat-value-figure')!

    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Open net worth' }))
    })
    await act(async () => {})

    expect(fake.start).toHaveBeenCalledTimes(1)
    expect(fake.captures).toHaveLength(2)
    expect(fake.captures[0]).toEqual([source])
    expect(fake.captures[1]).toHaveLength(1)
    const target = fake.captures[1][0]
    expect(target).not.toBe(source)
    expect(target.closest('.stat-tile')?.textContent).toContain('Net worth here')
    // The figure arrived as itself: no count-up from zero under it.
    expect(target.textContent).toBe('$1,234.00')

    await act(async () => {
      fake.finish()
    })
    expect(named()).toHaveLength(0)
  })

  it('lets a different figure arrive on its own: nothing is named on the new page and the tile counts up', async () => {
    const fake = installViewTransitions()
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    renderShell('$9,999.00')
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Open net worth' }))
    })
    await act(async () => {})
    expect(fake.captures[1]).toEqual([])
    // Its count-up starts from zero, as on any fresh arrival.
    expect(screen.getByText('Net worth here').closest('.stat-tile')?.querySelector('.figure-text')?.textContent).toBe('$0.00')
    await act(async () => {
      fake.finish()
    })
  })

  it('leaves a modified click to the link', async () => {
    const fake = installViewTransitions()
    renderShell()
    // jsdom cannot open a new tab: the document stops the browser's own default after React has run.
    const stop = (event: Event) => event.preventDefault()
    document.addEventListener('click', stop)
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Open net worth' }), { ctrlKey: true })
    })
    document.removeEventListener('click', stop)
    expect(fake.start).not.toHaveBeenCalled()
  })
})

describe('without the travel', () => {
  it('navigates plainly and names nothing when the browser has no View Transitions', async () => {
    renderShell()
    expect('startViewTransition' in document).toBe(false)
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Open net worth' }))
    })
    expect(screen.getByText('Net worth here')).toBeTruthy()
    expect(named()).toHaveLength(0)
  })

  it('navigates plainly and names nothing under reduced motion', async () => {
    const fake = installViewTransitions()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    renderShell()
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Open net worth' }))
    })
    expect(fake.start).not.toHaveBeenCalled()
    expect(screen.getByText('Net worth here')).toBeTruthy()
    expect(named()).toHaveLength(0)
  })

  it('does not start when the figure is scrolled out of view', async () => {
    const fake = installViewTransitions()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: -200, bottom: -170, left: 0, right: 100, width: 100, height: 30, x: 0, y: -200, toJSON: () => ({}),
    } as DOMRect)
    renderShell()
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: 'Open net worth' }))
    })
    expect(fake.start).not.toHaveBeenCalled()
    expect(screen.getByText('Net worth here')).toBeTruthy()
  })
})
