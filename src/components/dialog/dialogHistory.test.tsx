import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, useLayoutEffect, useState } from 'react'
import { BrowserRouter, Link, MemoryRouter, Outlet, Route, Routes, useLocation, useSearchParams } from 'react-router-dom'
import type { Location } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DetailPanelProvider, { useDetailPanel } from '../details/DetailPanelProvider'
import { ConfirmProvider, useConfirm } from '../feedback/confirm'
import Dialog from './Dialog'
import { createDialogHistory, isDialogEntry, trustInputForTests } from './dialogHistory'

// 2026-12-09 dialog polish spec §4.3 (D36): Back closes the top dialog. jsdom implements pushState,
// replaceState, and an asynchronous history.back()/go() that fires popstate two tasks later — so every
// traversal below is awaited, and the router is a real BrowserRouter.

interface Added {
  type: string
  listener: unknown
  options: unknown
}

// In place before this file's imports load dialogHistory, whose popstate listener is added as it loads.
const listening = vi.hoisted(() => {
  // On window, Chromium runs an event's listeners in the order they were added, whatever their capture
  // flag (verified in Edge 158); jsdom, as the DOM standard has it, runs the capture listeners first.
  // Every popstate listener is made a capture listener here, so that jsdom too runs them in the order
  // they were added: the router's, added as it mounts, after the module's. A listener added late (as a
  // provider's own would be, behind the sign-in splash) cannot hide behind its capture flag.
  const asCapture = <T extends boolean | EventListenerOptions | undefined>(type: string, options: T) =>
    type !== 'popstate' ? options : typeof options === 'object' ? { ...options, capture: true } : true
  const add = window.addEventListener.bind(window)
  const remove = window.removeEventListener.bind(window)
  const added: Added[] = []
  const removed: Added[] = []
  window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    added.push({ type, listener, options })
    add(type, listener, asCapture(type, options))
  }) as typeof window.addEventListener
  window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
    removed.push({ type, listener, options })
    remove(type, listener, asCapture(type, options))
  }) as typeof window.removeEventListener
  // Every pop, heard first: added before the module's listener.
  const pops = new Set<unknown[]>()
  const recorder = (event: Event) => {
    for (const sink of pops) sink.push((event as PopStateEvent).state)
  }
  window.addEventListener('popstate', recorder, true)
  return { added, removed, pops, recorder }
})

/** Every listener added on window while this file's imports loaded (dialogHistory's among them). */
const addedAtLoad = listening.added.slice()

/** Every location the router rendered, in order. A pop the provider swallows adds none. */
let rendered: Location[] = []
const undo: (() => void)[] = []

function Where() {
  const location = useLocation()
  useLayoutEffect(() => {
    rendered.push(location)
  }, [location])
  return <p data-testid="where">{location.pathname + location.search}</p>
}

/** Dialog content that asks a question of its own, as the year dialog's Delete does. */
function AskingBody() {
  const confirm = useConfirm()
  return <button type="button" onClick={(event) => { void confirm({ anchor: event.currentTarget, title: 'Delete item?', confirmLabel: 'Delete' }) }}>Delete item</button>
}

/** A page with provider-owned dialogs (the explain dialog's kind), as the app's routes render them. */
function Home() {
  const panel = useDetailPanel()!
  const [, setSearchParams] = useSearchParams()
  const openFirst = () => panel.open({
    id: 'first', title: 'First dialog', content: <>
      <button type="button" onClick={() => panel.open({ id: 'second', title: 'Second dialog', content: <p>Second body</p> })}>Open second</button>
      {/* Spending's ‹ › writes ?month= with replace (§4.3 step 5). */}
      <button type="button" onClick={() => setSearchParams({ month: '2026-10' }, { replace: true })}>Step month</button>
      {/* A source link: the dialog goes, and the router pushes (§4.3 step 4). */}
      <Link to="/other" onClick={() => panel.close()}>Open source</Link>
      {/* A quick close and reopen within one task (§4.3 step 1). */}
      <button type="button" onClick={() => { panel.close(); openFirst() }}>Reopen</button>
    </>,
  })
  return <>
    <h1>Home page</h1>
    <button type="button" onClick={openFirst}>Open first</button>
    <button type="button" onClick={() => panel.open({ id: 'busy', title: 'Busy dialog', busy: true, content: <p>Saving</p> })}>Open busy</button>
    <button type="button" onClick={() => panel.open({ id: 'asking', title: 'Asking dialog', content: <AskingBody /> })}>Open asking</button>
    {/* The page's own ‹ ›, with no dialog open: a replace of the page's entry. */}
    <button type="button" onClick={() => setSearchParams({ month: '2026-11' }, { replace: true })}>Next month</button>
    <Link to="/other">Go to other</Link>
  </>
}

/** A page-owned <Dialog> (a form's kind): the provider only asks it to close. */
function FormPage() {
  const [open, setOpen] = useState(false)
  return <>
    <h1>Form page</h1>
    <button type="button" onClick={() => setOpen(true)}>New record</button>
    <Dialog id="record" open={open} title="New record" onClose={() => setOpen(false)}>
      <button type="button" onClick={() => setOpen(false)}>Save record</button>
    </Dialog>
  </>
}

/** A page-owned form with typed input (2026-12-09 dialog polish spec D35): the reader's closes, the browser's
 *  Back among them, ask "Discard your changes?" first. */
function UnsavedPage() {
  const [open, setOpen] = useState(false)
  return <>
    <h1>Unsaved page</h1>
    <button type="button" onClick={() => setOpen(true)}>Edit record</button>
    <Dialog id="edit-record" open={open} title="Edit record" unsaved onClose={() => setOpen(false)}>
      <input aria-label="Record name" defaultValue="Typed" />
    </Dialog>
  </>
}

/** The provider as the app mounts it: a layout route's element, inside the BrowserRouter, opted in. A
 *  page test's provider does not opt in. */
function Shell({ optIn }: { optIn: boolean }) {
  return <DetailPanelProvider backClosesDialogs={optIn}><Where /><Outlet /></DetailPanelProvider>
}

function routesWith(optIn: boolean) {
  return (
    <Routes>
      <Route element={<Shell optIn={optIn} />}>
        <Route path="/" element={<Home />} />
        <Route path="/form" element={<FormPage />} />
        <Route path="/unsaved" element={<UnsavedPage />} />
        <Route path="/other" element={<><h1>Other page</h1><Link to="/">Go home</Link></>} />
      </Route>
    </Routes>
  )
}

const routes = routesWith(true)

function renderApp() {
  return render(<BrowserRouter>{routes}</BrowserRouter>)
}

const state = () => window.history.state as { idx?: number; key?: string; usr?: unknown } | null
const idx = () => state()?.idx
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const dialog = () => screen.queryByRole('dialog')
const closeX = () => fireEvent.click(within(dialog()!).getByRole('button', { name: 'Close details' }))

/** Real time passes inside act: timers fire, a traversal lands, and any React update it causes is
 *  flushed before the assertions that follow — so "nothing changed" is a real observation. */
const ticks = (ms = 30) => act(() => new Promise<void>((resolve) => { window.setTimeout(resolve, ms) }))

/** Every pop from here on, the swallowed ones included: the recorder was added before the module's
 *  listener. */
function watchPops() {
  const pops: unknown[] = []
  listening.pops.add(pops)
  undo.push(() => listening.pops.delete(pops))
  return pops
}

/** A listener on window added after the module's, as React Router's own is: it must never hear a
 *  swallowed pop. */
function routerSideSpy() {
  const spy = vi.fn()
  window.addEventListener('popstate', spy)
  undo.push(() => window.removeEventListener('popstate', spy))
  return spy
}

/** Every new history entry from here on, the router's and the provider's. */
function watchPushes() {
  const push = vi.spyOn(window.history, 'pushState')
  undo.push(() => push.mockRestore())
  return push
}

/** navigator.userActivation, as a browser that has it answers; jsdom has none. */
function stubActivation(hasBeenActive: boolean) {
  Object.defineProperty(window.navigator, 'userActivation', { configurable: true, value: { hasBeenActive, isActive: hasBeenActive } })
  undo.push(() => { delete (window.navigator as { userActivation?: unknown }).userActivation })
}

/** The Navigation API's canGoForward, as Chromium answers it; jsdom has no Navigation API. */
function stubNavigation(canGoForward: boolean) {
  Object.defineProperty(window, 'navigation', { configurable: true, value: { canGoForward } })
  undo.push(() => { delete (window as { navigation?: unknown }).navigation })
}

/** jsdom's events are all a script's (isTrusted false): from here on they count as the reader's input. */
function trustInput() {
  trustInputForTests(true)
  undo.push(() => trustInputForTests(false))
}

beforeEach(() => {
  rendered = []
  // A push, not a replace: each test starts on the LAST entry (the entries an earlier test left ahead are
  // dropped, so history.length counts only this test's), with no router state yet. jsdom's push also
  // cancels any traversal still queued.
  window.history.pushState(null, '', '/')
  // No activation heard yet: the module's, kept across tests.
  trustInputForTests(false)
})

afterEach(async () => {
  cleanup()
  undo.splice(0).forEach((run) => run())
  // A traversal still in flight lands now, with no app left to hear it, instead of in the next test.
  await new Promise((resolve) => setTimeout(resolve, 30))
})

describe('the platform rules §4.3 relies on', () => {
  it("runs window's popstate listeners in the order they were added, whatever their capture flag, as Chromium does (emulated here); stopImmediatePropagation keeps the later ones from running", () => {
    const order: string[] = []
    const bubble = () => order.push('bubble, added first')
    const capture = (event: Event) => {
      order.push('capture, added second')
      event.stopImmediatePropagation()
    }
    const later = () => order.push('capture, added third')
    window.addEventListener('popstate', bubble)
    window.addEventListener('popstate', capture, true)
    window.addEventListener('popstate', later, true)
    try {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
    } finally {
      window.removeEventListener('popstate', bubble)
      window.removeEventListener('popstate', capture, true)
      window.removeEventListener('popstate', later, true)
    }
    expect(order).toEqual(['bubble, added first', 'capture, added second'])
  })

  it("numbers on from the dialog entry: the router's push reads idx from history.state, and its replace keeps idx but drops the mark", async () => {
    renderApp()
    const base = idx()!
    click('Open first')
    expect(idx()).toBe(base + 1)
    expect(isDialogEntry(state())).toBe(true)

    click('Step month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10'))
    expect(idx()).toBe(base + 1)
    expect(isDialogEntry(state())).toBe(false)

    fireEvent.click(screen.getByRole('link', { name: 'Open source' }))
    await screen.findByRole('heading', { name: 'Other page' })
    expect(idx()).toBe(base + 2)
  })
})

describe('listening: one popstate listener, the module\'s, added before any router (spec §4.3 step 2)', () => {
  it('adds its popstate listener as the module loads, before anything renders: one, in the capture phase', () => {
    const popstate = addedAtLoad.filter((entry) => entry.type === 'popstate' && entry.listener !== listening.recorder)
    expect(popstate).toEqual([{ type: 'popstate', listener: expect.any(Function), options: true }])
  })

  it('attach and detach add and remove no listener: they point the module\'s at a history, or away', () => {
    const added = listening.added.length
    const removed = listening.removed.length
    const history = createDialogHistory()
    const detach = history.attach({ onBack: () => {}, hasDialogs: () => false, topBusy: () => false })
    detach()
    expect(listening.added.length).toBe(added)
    expect(listening.removed.length).toBe(removed)
  })

  it('leaves the router as the only popstate listener a mount adds and an unmount removes', () => {
    const added = listening.added.length
    const removed = listening.removed.length
    const view = renderApp()
    view.unmount()
    expect(listening.added.slice(added).filter((entry) => entry.type === 'popstate')).toHaveLength(1)
    expect(listening.removed.slice(removed).filter((entry) => entry.type === 'popstate')).toHaveLength(1)
  })
})

describe('Back closes the top dialog (spec §4.3, D36)', () => {
  it('arms one entry with the same URL when the layer fills; a stacked dialog arms nothing new', () => {
    renderApp()
    const length = window.history.length
    const base = idx()!
    const href = window.location.href
    const before = state()

    click('Open first')
    expect(window.history.length).toBe(length + 1)
    expect(idx()).toBe(base + 1)
    expect(isDialogEntry(state())).toBe(true)
    expect(window.location.href).toBe(href)
    // The router reads the same location from it: its usr and key are the page entry's.
    expect(state()?.key).toBe(before?.key)
    expect(state()?.usr).toBe(before?.usr)

    click('Open second')
    expect(screen.getByRole('dialog', { name: 'Second dialog' })).toBeTruthy()
    expect(window.history.length).toBe(length + 1)
    expect(idx()).toBe(base + 1)
  })

  it('× closes the layer and steps back over its entry; the router never sees that pop', async () => {
    const routerSide = routerSideSpy()
    renderApp()
    const base = idx()!
    const href = window.location.href
    click('Open first')
    const seen = rendered.length

    closeX()
    expect(dialog()).toBeNull()
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    expect(isDialogEntry(state())).toBe(false)
    expect(window.location.href).toBe(href)
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)
  })

  it('Back closes the top dialog and stays on the page, with the same URL', async () => {
    const routerSide = routerSideSpy()
    renderApp()
    const base = idx()!
    const href = window.location.href
    click('Open first')
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(isDialogEntry(state())).toBe(false)
    expect(window.location.href).toBe(href)
    expect(screen.getByRole('heading', { name: 'Home page' })).toBeTruthy()
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)
  })

  it('steps one level per Back when dialogs are stacked: the dialog below takes the entry back by stepping forward onto it, never by a new push', async () => {
    const pops = watchPops()
    const routerSide = routerSideSpy()
    renderApp()
    const length = window.history.length
    const base = idx()!
    click('Open first')
    click('Open second')
    const pushes = watchPushes()
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'First dialog' })).toBeTruthy())
    expect(screen.queryByRole('dialog', { name: 'Second dialog' })).toBeNull()
    // The reader's Back, then the step forward onto the entry it left: the same entry, armed again.
    await waitFor(() => expect(pops).toHaveLength(2))
    await ticks()
    expect(pops.map(isDialogEntry)).toEqual([false, true])
    expect(isDialogEntry(state())).toBe(true)
    expect(idx()).toBe(base + 1)
    expect(window.history.length).toBe(length + 1)

    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(pops).toHaveLength(3)
    expect(idx()).toBe(base)
    expect(isDialogEntry(state())).toBe(false)
    expect(screen.getByRole('heading', { name: 'Home page' })).toBeTruthy()
    // No entry was made after a Back (Chromium's intervention would let the next Back skip the app).
    expect(pushes).not.toHaveBeenCalled()
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)
  })

  it('swallows a Back while the top dialog is busy, and steps forward onto the entry again: nothing closes, nothing is pushed (§4.4)', async () => {
    const pops = watchPops()
    const routerSide = routerSideSpy()
    renderApp()
    const length = window.history.length
    const base = idx()!
    click('Open busy')
    const pushes = watchPushes()
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(2))
    await ticks()
    expect(pops.map(isDialogEntry)).toEqual([false, true])
    expect(screen.getByRole('dialog', { name: 'Busy dialog' })).toBeTruthy()
    expect(isDialogEntry(state())).toBe(true)
    expect(idx()).toBe(base + 1)
    expect(window.history.length).toBe(length + 1)
    expect(pushes).not.toHaveBeenCalled()
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)

    // And it is armed: the next Back is swallowed again.
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(4))
    await ticks()
    expect(screen.getByRole('dialog', { name: 'Busy dialog' })).toBeTruthy()
    expect(idx()).toBe(base + 1)
    expect(routerSide).not.toHaveBeenCalled()
  })

  it('keeps the entry when the layer empties and fills again within one task', async () => {
    const pops = watchPops()
    renderApp()
    const length = window.history.length
    const base = idx()!
    click('Open first')

    click('Reopen')
    expect(screen.getByRole('dialog', { name: 'First dialog' })).toBeTruthy()
    await ticks()
    expect(pops).toHaveLength(0)
    expect(window.history.length).toBe(length + 1)
    expect(idx()).toBe(base + 1)
    expect(isDialogEntry(state())).toBe(true)
  })

  it('asks a page-owned dialog to close; and a page closing its own dialog steps back over the entry', async () => {
    window.history.replaceState(null, '', '/form')
    const routerSide = routerSideSpy()
    renderApp()
    const length = window.history.length
    const base = idx()!

    click('New record')
    expect(screen.getByRole('dialog', { name: 'New record' })).toBeTruthy()
    expect(idx()).toBe(base + 1)
    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(isDialogEntry(state())).toBe(false)

    // Opened again right below the entry that Back left, the layer steps forward onto it.
    click('New record')
    await waitFor(() => expect(isDialogEntry(state())).toBe(true))
    expect(idx()).toBe(base + 1)
    expect(window.history.length).toBe(length + 1)
    // The page's own close, as after a save: the dialog entry is consumed, not left for Back to find.
    click('Save record')
    expect(dialog()).toBeNull()
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    expect(isDialogEntry(state())).toBe(false)
    expect(window.location.pathname).toBe('/form')
    expect(routerSide).not.toHaveBeenCalled()
  })

  it('asks "Discard your changes?" before a Back throws typed input away (D35): the dialog stays on its entry, taken back by a step forward; Keep editing keeps it armed; Discard closes it and steps back over the entry', async () => {
    window.history.replaceState(null, '', '/unsaved')
    const pops = watchPops()
    const routerSide = routerSideSpy()
    render(<ConfirmProvider><BrowserRouter>{routes}</BrowserRouter></ConfirmProvider>)
    const length = window.history.length
    const base = idx()!
    const question = () => screen.queryByRole('alertdialog', { name: 'Discard your changes?' })
    click('Edit record')
    expect(idx()).toBe(base + 1)
    const pushes = watchPushes()
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(question()).toBeTruthy())
    await waitFor(() => expect(pops).toHaveLength(2))
    await ticks()
    expect(screen.getByRole('dialog', { name: 'Edit record' })).toBeTruthy()
    expect(isDialogEntry(state())).toBe(true)
    expect(idx()).toBe(base + 1)

    // Keep editing closes nothing, and the entry is still the layer's: the next Back asks again.
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    await act(async () => {})
    expect(question()).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Edit record' })).toBeTruthy()
    window.history.back()
    await waitFor(() => expect(question()).toBeTruthy())
    await waitFor(() => expect(pops).toHaveLength(4))
    await ticks()
    expect(isDialogEntry(state())).toBe(true)

    // Discard: the page lets its dialog go, and the layer steps back over its entry, the address as it was.
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(dialog()).toBeNull())
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    expect(isDialogEntry(state())).toBe(false)
    expect(window.location.pathname).toBe('/unsaved')
    expect(window.history.length).toBe(length + 1)
    expect(pushes).not.toHaveBeenCalled()
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)
  })

  it("closes nothing on a Back while a question the dialog's content asked is open: the question and the dialog stay, on their entry", async () => {
    const pops = watchPops()
    const routerSide = routerSideSpy()
    render(<ConfirmProvider><BrowserRouter>{routes}</BrowserRouter></ConfirmProvider>)
    const base = idx()!
    const question = () => screen.queryByRole('alertdialog', { name: 'Delete item?' })
    click('Open asking')
    click('Delete item')
    expect(question()).toBeTruthy()
    const pushes = watchPushes()
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(2))
    await ticks()
    expect(question()).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Asking dialog' })).toBeTruthy()
    expect(isDialogEntry(state())).toBe(true)
    expect(idx()).toBe(base + 1)
    expect(pushes).not.toHaveBeenCalled()
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)

    // Answered, the question goes, and the next Back closes the dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(async () => {})
    expect(question()).toBeNull()
    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(isDialogEntry(state())).toBe(false)
  })
})

describe('carrying the URL down (spec §4.3 step 5)', () => {
  it('a replace made while a dialog was open stays a replace once × steps back: the address matches the router, with no extra entry', async () => {
    renderApp()
    const length = window.history.length
    const base = idx()!
    click('Open first')
    click('Step month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10'))
    const routerKey = rendered.at(-1)?.key

    closeX()
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    expect(window.location.pathname + window.location.search).toBe('/?month=2026-10')
    expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10')
    // The base entry is the router's location now: its key, its own idx, and no mark.
    expect(state()?.key).toBe(routerKey)
    expect(isDialogEntry(state())).toBe(false)
    // The dialog entry is still ahead (a stale copy); the next push takes its place.
    expect(window.history.length).toBe(length + 1)
    fireEvent.click(screen.getByRole('link', { name: 'Go to other' }))
    await screen.findByRole('heading', { name: 'Other page' })
    expect(window.history.length).toBe(length + 1)
    expect(idx()).toBe(base + 1)

    // Back from there lands on the month the reader left, never on the URL from before the replace.
    window.history.back()
    await screen.findByRole('heading', { name: 'Home page' })
    expect(window.location.search).toBe('?month=2026-10')
    expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10')
  })

  it('carries a replaced URL down on Back too', async () => {
    renderApp()
    const base = idx()!
    click('Open first')
    click('Step month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10'))
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(window.location.search).toBe('?month=2026-10')
    expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10')
    expect(rendered.length).toBe(seen)
  })

  it('carries down a replace the router made while its own step back was in flight', async () => {
    renderApp()
    const base = idx()!
    click('Open first')
    closeX()
    // The release task has run history.back(); the page replaces its entry before that pop lands.
    await new Promise((resolve) => setTimeout(resolve, 0))
    click('Next month')
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    expect(window.location.search).toBe('?month=2026-11')
    expect(screen.getByTestId('where').textContent).toBe('/?month=2026-11')
    expect(state()?.key).toBe(rendered.at(-1)?.key)
    expect(isDialogEntry(state())).toBe(false)
  })
})

describe('taking the entry back: a step forward, never a new push (Chromium history manipulation intervention)', () => {
  it("steps forward onto the entry × left ahead when a dialog opens again, with the router's latest URL written into it", async () => {
    const routerSide = routerSideSpy()
    renderApp()
    const length = window.history.length
    const base = idx()!
    click('Open first')
    closeX()
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    // The page's own replace, with the old dialog entry still ahead: a copy of the URL before it.
    click('Next month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-11'))
    const routerKey = rendered.at(-1)?.key
    const seen = rendered.length
    const pushes = watchPushes()

    click('Open first')
    await waitFor(() => expect(isDialogEntry(state())).toBe(true))
    expect(idx()).toBe(base + 1)
    expect(window.history.length).toBe(length + 1)
    expect(pushes).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?month=2026-11')
    expect(state()?.key).toBe(routerKey)

    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(window.location.search).toBe('?month=2026-11')
    expect(state()?.key).toBe(routerKey)
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)
  })

  it('marks again a dialog entry the router replaced, when it steps forward onto it: left behind later, it is skipped', async () => {
    renderApp()
    const base = idx()!
    click('Open first')
    // The router's replace drops the mark.
    click('Step month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10'))
    expect(isDialogEntry(state())).toBe(false)
    click('Open second')

    window.history.back()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Second dialog' })).toBeNull())
    await waitFor(() => expect(isDialogEntry(state())).toBe(true))
    expect(idx()).toBe(base + 1)
    expect(window.location.search).toBe('?month=2026-10')

    // A source link leaves it behind; Back from there skips it in one step.
    fireEvent.click(screen.getByRole('link', { name: 'Open source' }))
    await screen.findByRole('heading', { name: 'Other page' })
    window.history.back()
    await screen.findByRole('heading', { name: 'Home page' })
    await ticks()
    expect(idx()).toBe(base)
    expect(window.location.search).toBe('?month=2026-10')
  })

  it('gives a dialog that opens on a page reached by Back or Forward no entry until the reader presses something', async () => {
    stubActivation(true)
    trustInput()
    let reopen: (() => void) | null = null
    function Arrive() {
      const [open, setOpen] = useState(true)
      useLayoutEffect(() => {
        reopen = () => setOpen(true)
      })
      return <>
        <h1>Arrival page</h1>
        <button type="button" onClick={() => setOpen(true)}>Open again</button>
        <Dialog id="arrival" open={open} title="Arrival dialog" onClose={() => setOpen(false)}><p>Arrived</p></Dialog>
      </>
    }
    render(<BrowserRouter><Routes><Route element={<Shell optIn />}>
      <Route path="/" element={<Link to="/arrive">Go arrive</Link>} />
      <Route path="/arrive" element={<Arrive />} />
    </Route></Routes></BrowserRouter>)
    const base = idx()!

    // A press: the router's push, then the arrival's own entry.
    fireEvent.click(screen.getByRole('link', { name: 'Go arrive' }))
    await screen.findByRole('dialog', { name: 'Arrival dialog' })
    expect(idx()).toBe(base + 2)
    expect(isDialogEntry(state())).toBe(true)

    // Back closes it, Back goes home, and Forward comes back to the arrival.
    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    window.history.back()
    await screen.findByRole('link', { name: 'Go arrive' })
    const length = window.history.length
    window.history.forward()
    await screen.findByRole('dialog', { name: 'Arrival dialog' })
    await ticks()
    expect(idx()).toBe(base + 1)
    expect(isDialogEntry(state())).toBe(false)
    expect(window.history.length).toBe(length)

    // Esc is no activation, and neither is a script's open.
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(dialog()).toBeNull())
    act(() => reopen!())
    expect(screen.getByRole('dialog', { name: 'Arrival dialog' })).toBeTruthy()
    await ticks()
    expect(isDialogEntry(state())).toBe(false)
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(dialog()).toBeNull())

    // A press is.
    click('Open again')
    expect(idx()).toBe(base + 2)
    expect(isDialogEntry(state())).toBe(true)
  })

  it('gives a dialog that opens on a cold load no entry: the document was never activated', async () => {
    stubActivation(false)
    window.history.replaceState(null, '', '/form')
    const length = window.history.length
    renderApp()
    click('New record')
    expect(dialog()).toBeTruthy()
    await ticks()
    expect(window.history.length).toBe(length)
    expect(isDialogEntry(state())).toBe(false)
  })
})

describe('stale dialog entries (spec §4.3 steps 4 and 6)', () => {
  it('a router push from inside a dialog leaves its entry behind; Back from the new page skips it, and so does Forward', async () => {
    renderApp()
    const base = idx()!
    click('Open first')
    fireEvent.click(screen.getByRole('link', { name: 'Open source' }))
    await screen.findByRole('heading', { name: 'Other page' })
    expect(dialog()).toBeNull()
    await ticks()
    // Never stepped back over: that would undo the navigation.
    expect(screen.getByRole('heading', { name: 'Other page' })).toBeTruthy()
    expect(idx()).toBe(base + 2)

    window.history.back()
    await screen.findByRole('heading', { name: 'Home page' })
    expect(idx()).toBe(base)
    expect(dialog()).toBeNull()

    window.history.forward()
    await screen.findByRole('heading', { name: 'Other page' })
    expect(idx()).toBe(base + 2)
  })

  it("Forward onto a stale entry at the end of history takes the router's location: where the skip goes nowhere, the address still matches the page", async () => {
    const routerSide = routerSideSpy()
    renderApp()
    const base = idx()!
    click('Open first')
    closeX()
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    // The page's own month step replaces its entry; the old dialog entry, ahead, keeps the month before.
    click('Next month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-11'))
    const routerKey = rendered.at(-1)?.key
    const seen = rendered.length

    // jsdom has no Navigation API: the skip forward goes nowhere, and the reader stays on the stale entry.
    window.history.forward()
    await waitFor(() => expect(idx()).toBe(base + 1))
    await ticks()
    expect(window.location.pathname + window.location.search).toBe('/?month=2026-11')
    expect(state()?.key).toBe(routerKey)
    expect(isDialogEntry(state())).toBe(true)
    expect(rendered.length).toBe(seen)
    expect(routerSide).not.toHaveBeenCalled()

    // A dialog opened there arms on top of it, and Back still closes it.
    click('Open first')
    expect(idx()).toBe(base + 2)
    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base + 1)
    expect(window.location.search).toBe('?month=2026-11')
    expect(rendered.length).toBe(seen)
  })

  it('Forward onto a stale entry at the end of history steps back to the page where the Navigation API knows nothing is ahead: no Back is wasted on it', async () => {
    stubNavigation(false)
    const routerSide = routerSideSpy()
    renderApp()
    // A page before this one, for the Back at the end.
    fireEvent.click(screen.getByRole('link', { name: 'Go to other' }))
    fireEvent.click(await screen.findByRole('link', { name: 'Go home' }))
    await screen.findByRole('heading', { name: 'Home page' })
    const base = idx()!
    const length = window.history.length
    click('Open first')
    closeX()
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    click('Next month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-11'))
    const routerKey = rendered.at(-1)?.key
    const seen = rendered.length
    const pops = watchPops()

    window.history.forward()
    // The reader's Forward onto the stale entry, and the step back off it: both swallowed.
    await waitFor(() => expect(pops).toHaveLength(2))
    await ticks()
    expect(idx()).toBe(base)
    expect(window.location.pathname + window.location.search).toBe('/?month=2026-11')
    expect(state()?.key).toBe(routerKey)
    expect(isDialogEntry(state())).toBe(false)
    expect(window.history.length).toBe(length + 1)
    expect(rendered.length).toBe(seen)
    expect(routerSide).not.toHaveBeenCalled()

    // The next Back is the router's, to the page before.
    window.history.back()
    await screen.findByRole('heading', { name: 'Other page' })
    expect(idx()).toBe(base - 1)
  })

  it.each([
    ['×', () => closeX()],
    ['Back', () => window.history.back()],
  ])("skips the entry a closed layer left ahead on a Forward even when a replace in its dialog took its mark (%s): no Forward lands on a copy of the page", async (_, close) => {
    stubNavigation(false)
    const routerSide = routerSideSpy()
    renderApp()
    const base = idx()!
    click('Open first')
    click('Step month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10'))
    // The router's replace took the mark.
    expect(isDialogEntry(state())).toBe(false)
    close()
    await waitFor(() => expect(dialog()).toBeNull())
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    const routerKey = rendered.at(-1)?.key
    const seen = rendered.length
    const pops = watchPops()

    window.history.forward()
    // The reader's Forward onto it, and the step back off it: both swallowed.
    await waitFor(() => expect(pops).toHaveLength(2))
    await ticks()
    expect(idx()).toBe(base)
    expect(window.location.pathname + window.location.search).toBe('/?month=2026-10')
    expect(state()?.key).toBe(routerKey)
    expect(isDialogEntry(state())).toBe(false)
    expect(rendered.length).toBe(seen)
    expect(routerSide).not.toHaveBeenCalled()

    // Still the layer's to step onto: a dialog opened now takes it back, and Back closes it again.
    click('Open first')
    await waitFor(() => expect(isDialogEntry(state())).toBe(true))
    expect(idx()).toBe(base + 1)
    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(routerSide).not.toHaveBeenCalled()
  })

  it("leaves to the router a Forward onto an entry the router pushed where the closed layer's entry was", async () => {
    stubNavigation(false)
    renderApp()
    const base = idx()!
    click('Open first')
    closeX()
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    // The router's push discards the entry left ahead and puts its own at that idx.
    fireEvent.click(screen.getByRole('link', { name: 'Go to other' }))
    await screen.findByRole('heading', { name: 'Other page' })
    expect(idx()).toBe(base + 1)
    window.history.back()
    await screen.findByRole('heading', { name: 'Home page' })

    window.history.forward()
    await screen.findByRole('heading', { name: 'Other page' })
    await ticks()
    expect(idx()).toBe(base + 1)
    expect(window.location.pathname).toBe('/other')
  })

  it('skips forward, never steps back from, a stale entry at the end of history that a jump of more than one reached: the entry below it is not where the reader was', async () => {
    stubNavigation(false)
    renderApp()
    const start = idx()!
    const startKey = state()?.key
    fireEvent.click(screen.getByRole('link', { name: 'Go to other' }))
    fireEvent.click(await screen.findByRole('link', { name: 'Go home' }))
    await screen.findByRole('heading', { name: 'Home page' })
    const base = idx()!
    click('Open first')
    closeX()
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()

    // The history menu's jump back to the first page, then its jump forward onto the stale entry.
    window.history.go(-2)
    await waitFor(() => expect(idx()).toBe(start))
    await ticks()
    const seen = rendered.length
    window.history.go(3)
    await waitFor(() => expect(isDialogEntry(state())).toBe(true))
    await ticks()
    // The skip goes nowhere, and the reader stays on it, with the router's location (the first page's).
    expect(idx()).toBe(base + 1)
    expect(state()?.key).toBe(startKey)
    expect(rendered.length).toBe(seen)
  })

  it('gives a multi-step jump below the dialog entry to the router, and never mistakes a later entry at its idx for it', async () => {
    renderApp()
    const base = idx()!
    fireEvent.click(screen.getByRole('link', { name: 'Go to other' }))
    fireEvent.click(await screen.findByRole('link', { name: 'Go home' }))
    await screen.findByRole('heading', { name: 'Home page' })
    click('Open first')
    expect(idx()).toBe(base + 3)

    // The history menu's jump of two: the router's pop. The provider-owned dialog stays open over it.
    window.history.go(-2)
    await screen.findByRole('heading', { name: 'Other page' })
    expect(idx()).toBe(base + 1)
    // Two pushes put a NEW entry where the dialog entry was.
    fireEvent.click(screen.getByRole('link', { name: 'Go home' }))
    await screen.findByRole('heading', { name: 'Home page' })
    fireEvent.click(screen.getByRole('link', { name: 'Go to other' }))
    await screen.findByRole('heading', { name: 'Other page' })
    expect(idx()).toBe(base + 3)

    // Back from it is the router's: it goes home, and the address and the router agree.
    window.history.back()
    await screen.findByRole('heading', { name: 'Home page' })
    expect(idx()).toBe(base + 2)
    expect(window.location.pathname).toBe('/')
    expect(screen.getByTestId('where').textContent).toBe('/')
  })

  it('leaves alone an entry another document marked (a reload): the router has it', async () => {
    renderApp()
    const base = idx()!
    // As a reload on a dialog entry leaves it: marked by the document before this one.
    window.history.replaceState({ ...state(), dialogEntry: 'dialog-another-document' }, '', window.location.href)
    expect(isDialogEntry(state())).toBe(false)
    fireEvent.click(screen.getByRole('link', { name: 'Go to other' }))
    await screen.findByRole('heading', { name: 'Other page' })

    window.history.back()
    await screen.findByRole('heading', { name: 'Home page' })
    await ticks()
    // Not skipped: a skip would step onto the previous document's entry and reload the page.
    expect(idx()).toBe(base)
  })
})

describe('where the feature is off', () => {
  it("pushes nothing for a provider that has not opted in, as a page test renders it: under a MemoryRouter on a BrowserRouter's first entry ({ idx: 0 }, no key)", async () => {
    // As BrowserRouter writes its first entry: an idx and no key. A MemoryRouter's first location has the
    // key "default" too, so the router-key latch alone would take its location for the entry's.
    window.history.replaceState({ idx: 0 }, '', '/')
    const length = window.history.length
    render(<MemoryRouter>{routesWith(false)}</MemoryRouter>)
    click('Open first')
    expect(dialog()).toBeTruthy()
    await ticks()
    expect(window.history.length).toBe(length)
    expect(state()).toEqual({ idx: 0 })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog()).toBeNull()
    await ticks()
    expect(window.history.length).toBe(length)
    expect(state()).toEqual({ idx: 0 })
  })

  it('pushes nothing for a provider that has not opted in, even under a BrowserRouter', async () => {
    renderBrowserWithoutOptIn()
    const length = window.history.length
    const before = state()
    click('Open first')
    expect(dialog()).toBeTruthy()
    await ticks()
    expect(window.history.length).toBe(length)
    expect(state()).toEqual(before)
  })

  it('leaves every pop to the router when not opted in, even one onto an entry an earlier provider marked', async () => {
    const routerSide = routerSideSpy()
    function Opener() {
      const panel = useDetailPanel()!
      return <button type="button" onClick={() => panel.open({ id: 'opened', title: 'Opened dialog', content: <p>Body</p> })}>Open it</button>
    }
    function Session() {
      const [first, setFirst] = useState(true)
      return first
        ? <DetailPanelProvider key="first" backClosesDialogs><Opener /><button type="button" onClick={() => setFirst(false)}>Next provider</button></DetailPanelProvider>
        : <DetailPanelProvider key="second"><Where /></DetailPanelProvider>
    }
    render(<BrowserRouter><Session /></BrowserRouter>)
    const base = idx()!
    click('Open it')
    expect(idx()).toBe(base + 1)
    // The first provider goes with its dialog open, leaving its entry; the next one has not opted in.
    click('Next provider')
    await ticks()

    window.history.back()
    await waitFor(() => expect(routerSide).toHaveBeenCalledTimes(1))
    window.history.forward()
    await waitFor(() => expect(routerSide).toHaveBeenCalledTimes(2))
    await ticks()
    expect(idx()).toBe(base + 1)
  })

  it('pushes nothing under a MemoryRouter even opted in, with a BrowserRouter entry left in history.state: the router-key latch', async () => {
    window.history.replaceState({ usr: null, key: 'left-behind', idx: 3 }, '', '/')
    const length = window.history.length
    render(<MemoryRouter>{routes}</MemoryRouter>)
    click('Open first')
    expect(dialog()).toBeTruthy()
    await ticks()
    expect(window.history.length).toBe(length)
    expect(state()).toEqual({ usr: null, key: 'left-behind', idx: 3 })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog()).toBeNull()
    await ticks()
    expect(window.history.length).toBe(length)
  })

  it('pushes nothing under a fresh MemoryRouter, opted in', async () => {
    const length = window.history.length
    render(<MemoryRouter>{routes}</MemoryRouter>)
    click('Open first')
    await ticks()
    expect(window.history.length).toBe(length)
    expect(state()).toBeNull()
  })

  it('pushes nothing without a router, opted in', async () => {
    window.history.replaceState({ usr: null, key: 'default', idx: 0 }, '', '/')
    const length = window.history.length
    function Bare() {
      const panel = useDetailPanel()!
      return <button type="button" onClick={() => panel.open({ id: 'bare', title: 'Bare dialog', content: <p>Body</p> })}>Open bare</button>
    }
    render(<DetailPanelProvider backClosesDialogs><Bare /></DetailPanelProvider>)
    click('Open bare')
    expect(dialog()).toBeTruthy()
    await ticks()
    expect(window.history.length).toBe(length)
    expect(isDialogEntry(state())).toBe(false)
  })
})

function renderBrowserWithoutOptIn() {
  return render(<BrowserRouter>{routesWith(false)}</BrowserRouter>)
}

/** The app's order: the provider mounts behind the sign-in splash, after the router has listened. A
 *  listener added in between, after the module's and before the provider attaches (as the router's own
 *  is), must never hear a swallowed pop. */
function renderBehindSplash() {
  function Splash() {
    const [ready, setReady] = useState(false)
    return ready ? routes : <button type="button" onClick={() => setReady(true)}>Sign in</button>
  }
  render(<BrowserRouter><Splash /></BrowserRouter>)
  const routerSide = routerSideSpy()
  click('Sign in')
  return routerSide
}

describe('a provider mounted after the router, as the app mounts it behind its splash (Chromium runs the listeners in the order added)', () => {
  it('Back closes the dialog: the router, and a listener added before the provider attached, never hear it', async () => {
    const routerSide = renderBehindSplash()
    const base = idx()!
    click('Open first')
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(isDialogEntry(state())).toBe(false)
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)
  })

  it('stacked: each Back closes one dialog, and the next one is the router\'s', async () => {
    const routerSide = renderBehindSplash()
    fireEvent.click(screen.getByRole('link', { name: 'Go to other' }))
    fireEvent.click(await screen.findByRole('link', { name: 'Go home' }))
    await screen.findByRole('heading', { name: 'Home page' })
    const base = idx()!
    click('Open first')
    click('Open second')
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Second dialog' })).toBeNull())
    await waitFor(() => expect(isDialogEntry(state())).toBe(true))
    await ticks()
    expect(screen.getByRole('dialog', { name: 'First dialog' })).toBeTruthy()
    expect(idx()).toBe(base + 1)

    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)

    window.history.back()
    await screen.findByRole('heading', { name: 'Other page' })
    expect(routerSide).toHaveBeenCalledTimes(1)
  })

  it('busy: two Backs are swallowed, nothing closes, and nothing is pushed', async () => {
    const routerSide = renderBehindSplash()
    const pops = watchPops()
    const base = idx()!
    click('Open busy')
    const pushes = watchPushes()
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(2))
    await ticks()
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(4))
    await ticks()
    expect(screen.getByRole('dialog', { name: 'Busy dialog' })).toBeTruthy()
    expect(idx()).toBe(base + 1)
    expect(isDialogEntry(state())).toBe(true)
    expect(pushes).not.toHaveBeenCalled()
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)
  })

  it('a replace made in the dialog stays once × closes it: the router never hears the step back', async () => {
    const routerSide = renderBehindSplash()
    const base = idx()!
    click('Open first')
    click('Step month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10'))
    const seen = rendered.length

    closeX()
    await waitFor(() => expect(idx()).toBe(base))
    await ticks()
    expect(window.location.search).toBe('?month=2026-10')
    expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10')
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)
  })

  it('a replace made in the dialog stays once Back closes it', async () => {
    const routerSide = renderBehindSplash()
    const base = idx()!
    click('Open first')
    click('Step month')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10'))
    const seen = rendered.length

    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(window.location.search).toBe('?month=2026-10')
    expect(screen.getByTestId('where').textContent).toBe('/?month=2026-10')
    expect(routerSide).not.toHaveBeenCalled()
    expect(rendered.length).toBe(seen)
  })
})

describe('mounting', () => {
  it('arms once under StrictMode, whose rehearsal detaches and attaches again', async () => {
    render(<StrictMode><BrowserRouter>{routes}</BrowserRouter></StrictMode>)
    const length = window.history.length
    const base = idx()!
    click('Open first')
    expect(window.history.length).toBe(length + 1)

    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
  })

  it('arms a <Dialog> open on mount, from its own layout effect before the provider has attached', async () => {
    function OpenOnMount() {
      const [open, setOpen] = useState(true)
      return <Dialog id="arrival" open={open} title="Arrival dialog" onClose={() => setOpen(false)}><p>Arrived</p></Dialog>
    }
    window.history.replaceState(null, '', '/arrive')
    render(<BrowserRouter><Routes><Route element={<Shell optIn />}><Route path="/arrive" element={<OpenOnMount />} /></Route></Routes></BrowserRouter>)
    const base = idx()! - 1
    expect(screen.getByRole('dialog', { name: 'Arrival dialog' })).toBeTruthy()
    expect(isDialogEntry(state())).toBe(true)

    window.history.back()
    await waitFor(() => expect(dialog()).toBeNull())
    await ticks()
    expect(idx()).toBe(base)
    expect(window.location.pathname).toBe('/arrive')
  })

  it('never steps back for a layer that emptied in the task its provider unmounted (a close, then a sign-out)', async () => {
    const pops = watchPops()
    function Page({ onSignOut }: { onSignOut: () => void }) {
      const panel = useDetailPanel()!
      return <button type="button" onClick={() => panel.open({ id: 'last', title: 'Last dialog', content:
        <button type="button" onClick={() => { panel.close(); onSignOut() }}>Close and sign out</button> })}>Open last</button>
    }
    function Session() {
      const [signedIn, setSignedIn] = useState(true)
      return signedIn ? <DetailPanelProvider backClosesDialogs><Page onSignOut={() => setSignedIn(false)} /></DetailPanelProvider> : <p>Signed out</p>
    }
    render(<BrowserRouter><Session /></BrowserRouter>)
    const base = idx()!
    click('Open last')
    expect(idx()).toBe(base + 1)

    click('Close and sign out')
    expect(screen.getByText('Signed out')).toBeTruthy()
    await ticks()
    expect(pops).toHaveLength(0)
    expect(idx()).toBe(base + 1)
  })

  it('leaves history alone when the provider unmounts with a dialog open (a sign-out)', async () => {
    const pops = watchPops()
    const view = renderApp()
    const base = idx()!
    click('Open first')
    view.unmount()
    await ticks()
    expect(pops).toHaveLength(0)
    expect(idx()).toBe(base + 1)
  })
})

describe('createDialogHistory, alone', () => {
  // React Router's entry shape, written by hand: { usr, key, idx }.
  const at = (index: number, key: string, url = '/') => window.history.replaceState({ usr: null, key, idx: index }, '', url)

  function make(options: { dialogs?: () => boolean; busy?: () => boolean } = {}) {
    const history = createDialogHistory()
    const onBack = vi.fn()
    const detach = history.attach({ onBack, hasDialogs: options.dialogs ?? (() => true), topBusy: options.busy ?? (() => false) })
    undo.push(detach)
    return { history, onBack, detach }
  }

  it('stays off until the router says its location is the entry: no key match, no entry', () => {
    at(0, 'k-page')
    const length = window.history.length
    const { history } = make()
    history.arm()
    history.noteLocation('k-memory')
    history.arm()
    expect(window.history.length).toBe(length)
    history.noteLocation('k-page')
    history.arm()
    expect(window.history.length).toBe(length + 1)
    expect(idx()).toBe(1)
  })

  it('never pushes while its own step back is in flight: a dialog that opens then steps forward onto the entry once that pop lands', async () => {
    at(4, 'k-page')
    const pops = watchPops()
    let dialogs = true
    const { history } = make({ dialogs: () => dialogs })
    history.noteLocation('k-page')
    history.arm()
    expect(idx()).toBe(5)
    const length = window.history.length
    dialogs = false
    history.release()
    // The release task has run history.back(); a dialog opens before that pop lands.
    await new Promise((resolve) => setTimeout(resolve, 0))
    const pushes = watchPushes()
    dialogs = true
    history.arm()
    expect(pops).toHaveLength(0)

    // Our step back, then our step forward onto the same entry.
    await waitFor(() => expect(pops).toHaveLength(2))
    expect(pops.map(isDialogEntry)).toEqual([false, true])
    expect(isDialogEntry(state())).toBe(true)
    expect(idx()).toBe(5)
    expect(window.history.length).toBe(length)
    expect(pushes).not.toHaveBeenCalled()
  })

  it('lets a router push that lands before its step back win: nothing is consumed, and the entry is left behind, stale', async () => {
    at(2, 'k-page')
    let dialogs = true
    const { history, onBack } = make({ dialogs: () => dialogs })
    history.noteLocation('k-page')
    history.arm()
    dialogs = false
    history.release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The router pushes in between (jsdom cancels the pending back; a browser may run it after).
    window.history.pushState({ usr: null, key: 'k-next', idx: 4 }, '', '/next')
    history.noteLocation('k-next')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(window.location.pathname).toBe('/next')
    expect(idx()).toBe(4)

    // Back from the new page skips the stale entry to the page below it.
    window.history.back()
    await waitFor(() => expect(idx()).toBe(2))
    expect(window.location.pathname).toBe('/')
    expect(onBack).not.toHaveBeenCalled()
  })

  it('drops its own step back once the router has moved on, so a dialog on the new page gets its entry at once', async () => {
    at(2, 'k-page')
    let dialogs = true
    const { history } = make({ dialogs: () => dialogs })
    history.noteLocation('k-page')
    history.arm()
    dialogs = false
    history.release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    window.history.pushState({ usr: null, key: 'k-next', idx: 4 }, '', '/next')
    history.noteLocation('k-next')
    await new Promise((resolve) => setTimeout(resolve, 20))
    dialogs = true
    history.arm()
    expect(idx()).toBe(5)
    expect(isDialogEntry(state())).toBe(true)
    expect(window.location.pathname).toBe('/next')
  })

  it('takes the entry back after a detach that came between a Back and its step forward', async () => {
    at(0, 'k-page')
    const pops = watchPops()
    const { history, onBack, detach } = make()
    // An effect run again in that task: the detach cancels the pending step, the attach schedules it anew.
    onBack.mockImplementation(() => {
      detach()
      undo.push(history.attach({ onBack: () => {}, hasDialogs: () => true, topBusy: () => false }))
    })
    history.noteLocation('k-page')
    history.arm()
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(2))
    expect(idx()).toBe(1)
    expect(isDialogEntry(state())).toBe(true)
  })

  it('swallows a Back while busy without asking, and steps forward onto the entry again', async () => {
    at(0, 'k-page')
    const pops = watchPops()
    const { history, onBack } = make({ busy: () => true })
    history.noteLocation('k-page')
    history.arm()
    const pushes = watchPushes()
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(2))
    expect(isDialogEntry(state())).toBe(true)
    expect(idx()).toBe(1)
    expect(onBack).not.toHaveBeenCalled()
    expect(pushes).not.toHaveBeenCalled()
  })

  it("steps forward with the router's latest entry: a replace made as the top dialog closed is written into the entry stepped onto", async () => {
    at(0, 'k-page')
    const pops = watchPops()
    const { history, onBack } = make()
    // As the provider's close of a stacked dialog does: the one below arms at once, and the closed
    // dialog's onClose then replaces the page's entry. The router's own commit comes later.
    onBack.mockImplementation(() => {
      history.arm()
      window.history.replaceState({ usr: null, key: 'k-month', idx: 0 }, '', '/?month=2026-11')
    })
    history.noteLocation('k-page')
    history.arm()
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(2))
    expect(idx()).toBe(1)
    expect(isDialogEntry(state())).toBe(true)
    expect(window.location.search).toBe('?month=2026-11')
    expect(state()?.key).toBe('k-month')
  })

  it("steps forward with the router's latest entry: a replace committed while the step is in flight is written in too", async () => {
    at(0, 'k-page')
    const pops = watchPops()
    const { history, onBack } = make()
    onBack.mockImplementation(() => {
      // A task later, after the step forward has started.
      window.setTimeout(() => {
        window.history.replaceState({ usr: null, key: 'k-month', idx: 0 }, '', '/?month=2026-11')
        history.noteLocation('k-month')
      }, 0)
    })
    history.noteLocation('k-page')
    history.arm()
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(2))
    expect(idx()).toBe(1)
    expect(isDialogEntry(state())).toBe(true)
    expect(window.location.search).toBe('?month=2026-11')
    expect(state()?.key).toBe('k-month')
  })

  it('steps back over the entry it stepped forward onto when the layer emptied while that step was in flight', async () => {
    at(0, 'k-page')
    const pops = watchPops()
    let dialogs = true
    const { history, onBack } = make({ dialogs: () => dialogs })
    history.noteLocation('k-page')
    history.arm()
    const forward = vi.spyOn(window.history, 'forward')
    undo.push(() => forward.mockRestore())
    // The last dialog closes right after the step forward starts.
    forward.mockImplementation(function (this: History) {
      History.prototype.forward.call(this)
      dialogs = false
      history.release()
    })
    window.history.back()
    // The reader's Back, our step forward, and our step back again.
    await waitFor(() => expect(pops).toHaveLength(3))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(pops.map(isDialogEntry)).toEqual([false, true, false])
    expect(idx()).toBe(0)
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('pushes again once the router has pushed from below the entry it left: that push discarded it', async () => {
    at(0, 'k-page')
    const pops = watchPops()
    let dialogs = true
    const { history, onBack } = make({ dialogs: () => dialogs })
    onBack.mockImplementation(() => { dialogs = false })
    history.noteLocation('k-page')
    history.arm()
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    // The router's push takes the place of the entry left ahead; a dialog opens on the new page.
    window.history.pushState({ usr: null, key: 'k-next', idx: 1 }, '', '/next')
    dialogs = true
    history.arm()
    expect(idx()).toBe(2)
    expect(isDialogEntry(state())).toBe(true)
    expect(window.location.pathname).toBe('/next')
  })

  it("writes the router's latest location into a stale entry before skipping it, mark kept", async () => {
    at(0, 'k-page')
    const pops = watchPops()
    let dialogs = true
    const { history, onBack } = make({ dialogs: () => dialogs })
    onBack.mockImplementation(() => { dialogs = false })
    history.noteLocation('k-page')
    history.arm()
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    // The router replaces the page's entry; the dialog entry ahead keeps the URL before.
    window.history.replaceState({ usr: null, key: 'k-month', idx: 0 }, '', '/?month=2026-11')
    history.noteLocation('k-month')

    window.history.forward()
    await waitFor(() => expect(pops).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(idx()).toBe(1)
    expect(isDialogEntry(state())).toBe(true)
    expect(window.location.search).toBe('?month=2026-11')
    expect(state()?.key).toBe('k-month')
  })

  it.each([
    ['a key', () => fireEvent.keyDown(document, { key: 'Enter' })],
    ['a mouse press', () => fireEvent.mouseDown(document.body)],
    ["a touch's end", () => fireEvent.touchEnd(document.body)],
    ['a click', () => fireEvent.click(document.body)],
  ])('pushes after a back or forward only once %s activates the page again; Esc does not', async (_, activate) => {
    stubActivation(true)
    trustInput()
    at(0, 'k-page')
    const pops = watchPops()
    let dialogs = false
    const { history } = make({ dialogs: () => dialogs })
    history.noteLocation('k-page')
    // An activation, then a pop (the reader's Back between two pages): that activation no longer counts.
    fireEvent.click(document.body)
    window.history.pushState({ usr: null, key: 'k-next', idx: 1 }, '', '/next')
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(1))
    history.noteLocation('k-page')
    dialogs = true
    history.arm()
    expect(isDialogEntry(state())).toBe(false)
    fireEvent.keyDown(document, { key: 'Escape' })
    history.arm()
    expect(isDialogEntry(state())).toBe(false)

    activate()
    history.arm()
    expect(isDialogEntry(state())).toBe(true)
    expect(idx()).toBe(1)
  })

  it.each([
    ['a key', () => fireEvent.keyDown(document, { key: 'Enter' })],
    ['a mouse press', () => fireEvent.mouseDown(document.body)],
    ["a touch's end", () => fireEvent.touchEnd(document.body)],
    ['a click', () => fireEvent.click(document.body)],
  ])("takes no script's event for the reader's: %s a script sends activates nothing", (_, activate) => {
    stubActivation(true)
    at(0, 'k-page')
    const { history } = make()
    history.noteLocation('k-page')
    activate()
    history.arm()
    expect(isDialogEntry(state())).toBe(false)
    expect(idx()).toBe(0)
  })

  it('pushes nothing on a document the reader never activated, whatever the input', () => {
    stubActivation(false)
    trustInput()
    at(0, 'k-page')
    const { history } = make()
    history.noteLocation('k-page')
    fireEvent.click(document.body)
    history.arm()
    expect(isDialogEntry(state())).toBe(false)
    expect(idx()).toBe(0)
  })

  it("counts a press made before any history attached: activation is the document's (the sign-in splash's press)", () => {
    stubActivation(true)
    trustInput()
    at(0, 'k-page')
    fireEvent.click(document.body)
    const history = createDialogHistory()
    history.noteLocation('k-page')
    history.arm()
    expect(isDialogEntry(state())).toBe(true)
    expect(idx()).toBe(1)
  })

  it('forgets the reader\'s activation at a pop even with no history attached', async () => {
    stubActivation(true)
    trustInput()
    at(0, 'k-page')
    fireEvent.click(document.body)
    const pops = watchPops()
    window.history.pushState({ usr: null, key: 'k-next', idx: 1 }, '', '/next')
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(1))
    const history = createDialogHistory()
    history.noteLocation('k-page')
    history.arm()
    expect(isDialogEntry(state())).toBe(false)
    fireEvent.click(document.body)
    history.arm()
    expect(isDialogEntry(state())).toBe(true)
  })

  it('asks onBack once per Back off the armed entry, and not when the layer is gone by then', async () => {
    at(0, 'k-page')
    const pops = watchPops()
    let dialogs = true
    const { history, onBack } = make({ dialogs: () => dialogs })
    onBack.mockImplementation(() => { dialogs = false })
    history.noteLocation('k-page')
    history.arm()
    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(idx()).toBe(0)
    expect(isDialogEntry(state())).toBe(false)
  })

  it('keeps the armed entry across a detach and takes a release the detach cancelled', async () => {
    at(0, 'k-page')
    let dialogs = true
    const { history, detach } = make({ dialogs: () => dialogs })
    history.noteLocation('k-page')
    history.arm()
    detach()
    dialogs = false
    history.release()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(idx()).toBe(1)
    undo.push(history.attach({ onBack: () => {}, hasDialogs: () => dialogs, topBusy: () => false }))
    await waitFor(() => expect(idx()).toBe(0))
    expect(isDialogEntry(state())).toBe(false)
  })

  it("never takes an entry the router pushed where the entry left ahead was for it: a Back while two pushes are still loading is the router's", async () => {
    at(0, 'k-page')
    const pops = watchPops()
    const routerSide = routerSideSpy()
    let dialogs = true
    const { history, onBack } = make({ dialogs: () => dialogs })
    history.noteLocation('k-page')
    history.arm()
    dialogs = false
    history.release()
    // The step back lands, swallowed: the dialog entry is left ahead, at idx 1.
    await waitFor(() => expect(pops).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(idx()).toBe(0)
    // Two router pushes whose routes are still loading: their commits are pending, so the history has heard of
    // neither, and the idx it tracked is still the page's.
    window.history.pushState({ usr: null, key: 'k-a', idx: 1 }, '', '/a')
    window.history.pushState({ usr: null, key: 'k-b', idx: 2 }, '', '/b')
    window.history.back()
    await waitFor(() => expect(routerSide).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(idx()).toBe(1)
    expect(window.location.pathname).toBe('/a')
    expect(state()?.key).toBe('k-a')
    expect(isDialogEntry(state())).toBe(false)
    expect(pops).toHaveLength(2)
    expect(onBack).not.toHaveBeenCalled()
  })

  it('arms nothing between a detach and the next attach, which then takes the entry: no entry is pushed that nothing would release', async () => {
    at(0, 'k-page')
    const length = window.history.length
    const { history, detach } = make()
    history.noteLocation('k-page')
    detach()
    history.arm()
    expect(window.history.length).toBe(length)
    expect(isDialogEntry(state())).toBe(false)
    undo.push(history.attach({ onBack: () => {}, hasDialogs: () => true, topBusy: () => false }))
    await waitFor(() => expect(isDialogEntry(state())).toBe(true))
    expect(idx()).toBe(1)
    expect(window.history.length).toBe(length + 1)
  })

  it('hears no pop once detached: the router has it', async () => {
    at(0, 'k-page')
    const routerSide = routerSideSpy()
    const { history, onBack, detach } = make()
    history.noteLocation('k-page')
    history.arm()
    detach()
    window.history.back()
    await waitFor(() => expect(routerSide).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(onBack).not.toHaveBeenCalled()
    expect(idx()).toBe(0)
  })

  it('lets only the history attached last hear a pop, and an earlier one\'s late detach leaves it so', async () => {
    at(0, 'k-page')
    const pops = watchPops()
    // A first history with no dialog of its own: it arms nothing.
    const first = make({ dialogs: () => false })
    first.history.noteLocation('k-page')
    let dialogs = true
    const second = make({ dialogs: () => dialogs })
    second.onBack.mockImplementation(() => { dialogs = false })
    second.history.noteLocation('k-page')
    second.history.arm()
    expect(idx()).toBe(1)
    // As a provider that unmounts after the next one has mounted.
    first.detach()

    window.history.back()
    await waitFor(() => expect(pops).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(second.onBack).toHaveBeenCalledTimes(1)
    expect(first.onBack).not.toHaveBeenCalled()
    expect(idx()).toBe(0)
  })
})
